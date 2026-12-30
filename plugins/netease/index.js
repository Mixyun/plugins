const ORIGIN = "https://music.163.com";
const EAPI_ORIGIN = "https://interface.music.163.com";
const DESKTOP_LOGIN_ORIGIN = "https://interfacepc.music.163.com";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const PRESET_KEY = "0CoJUm6Qyw8W8jud";
const WEAPI_IV = "0102030405060708";
const PUB_MOD_HEX = "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7";
const BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const EAPI_KEY = "e82ckenh8dichen8";
const EAPI_COOKIE = "os=pc; appver=3.0.18.203152; osver=Microsoft-Windows-10; channel=netease";
const PIC_KEY = "3go8&$8*3*3h0k(2)2";
const COOKIE_NAME = "MUSIC_U";
const ROAM_TAGS = [
  ["70后", "80后", "90后", "00后"],
  ["华语", "欧美", "日语", "韩语", "粤语"],
  ["流行", "摇滚", "民谣", "电子", "说唱", "R&B/Soul", "爵士", "古典", "轻音乐", "古风", "金属", "后摇"],
];

let api = null;
let deviceId = "";
let sessionCache = undefined;
let dailyPlaylist = null;
let sessionRevision = 0;

function bytesToBinary(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function bytesToB64(bytes) {
  return btoa(bytesToBinary(bytes));
}

function bytesToHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function randomDeviceId() {
  const b = api.crypto.randomBytes(16);
  return bytesToHex(b).toUpperCase();
}

async function session() {
  if (sessionCache === undefined) {
    const revision = sessionRevision;
    let stored;
    try {
      stored = await api.storage.get("musicU");
    } catch {
      stored = "";
    }
    // A delayed storage read must not restore credentials after sign-out.
    if (revision === sessionRevision && sessionCache === undefined) sessionCache = stored || "";
  }
  return sessionCache;
}

function checkSession(pinned, revision) {
  if (revision !== sessionRevision || pinned !== sessionCache) throw sourceError("UNAVAILABLE", "账号已变更，请刷新");
}

async function signIn(musicU) {
  await api.storage.set("musicU", musicU);
  sessionCache = musicU;
  dailyPlaylist = null;
  clearLiked();
  clearPlaylists();
}

async function signOut() {
  pendingQR = null;
  return writeSession(clearSession);
}

async function clearSession() {
  await api.storage.delete("musicU");
  sessionCache = "";
  dailyPlaylist = null;
  clearLiked();
  clearPlaylists();
}

function aesCBC(text, key) {
  const out = api.crypto.aesEncrypt(text, key, WEAPI_IV, { mode: "cbc" });
  return bytesToB64(new Uint8Array(out));
}

function weapiForm(body) {
  const secBytes = api.crypto.randomBytes(16);
  let secKey = "";
  for (let i = 0; i < secBytes.length; i++) secKey += BASE62[secBytes[i] % BASE62.length];
  const params = aesCBC(aesCBC(body, PRESET_KEY), secKey);
  const reversed = new Uint8Array(16);
  for (let i = 0; i < 16; i++) reversed[i] = secKey.charCodeAt(15 - i);
  const enc = new Uint8Array(api.crypto.rsaEncryptNoPadding(reversed, PUB_MOD_HEX, "10001"));
  const encSecKey = bytesToHex(enc).padStart(256, "0");
  return "params=" + encodeURIComponent(params) + "&encSecKey=" + encSecKey;
}

function eapiForm(path, body) {
  const sum = api.crypto.md5("nobody" + path + "use" + body + "md5forencrypt");
  const data = path + "-36cd479b6b5-" + body + "-36cd479b6b5-" + sum;
  const out = api.crypto.aesEncrypt(data, EAPI_KEY, null, { mode: "ecb" });
  return "params=" + bytesToHex(new Uint8Array(out)).toUpperCase();
}

function sourceError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function readResponse(res, sess) {
  if (res.status === 401) throw sess
    ? sourceError("AUTH_EXPIRED", "登录状态已过期，请重新扫码登录网易云音乐")
    : sourceError("AUTH_REQUIRED", "请先登录网易云音乐");
  if (res.status === 403) throw sourceError("PERMISSION_DENIED", "网易云音乐拒绝了访问请求");
  if (res.status === 429) throw sourceError("RATE_LIMITED", "网易云音乐请求过于频繁，请稍后再试");
  if (res.status >= 500) throw sourceError("UNAVAILABLE", "网易云音乐服务暂时不可用 (HTTP " + res.status + ")");
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw sourceError("INVALID_RESPONSE", "网易云音乐返回了无法解析的响应 (HTTP " + res.status + ")");
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw sourceError("INVALID_RESPONSE", "网易云音乐响应格式异常");
  return { json, res };
}

async function postWeapi(path, params, options = {}) {
  const bodyObj = { ...(params || {}), csrf_token: "" };
  const form = weapiForm(JSON.stringify(bodyObj));
  const sess = options.noSession ? "" : (options.pinned ?? await session());
  let cookie = "os=pc; appver=2.13.0";
  if (sess) cookie += "; " + COOKIE_NAME + "=" + sess;
  const res = await fetch((options.baseUrl || ORIGIN) + "/weapi" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: ORIGIN + "/",
      "User-Agent": UA,
      Cookie: cookie,
    },
    body: form,
  });
  return readResponse(res, sess);
}

async function postEapi(path, params, options = {}) {
  let header = JSON.stringify({ os: "pc", appver: "3.0.18.203152", osver: "10.13.4", deviceId });
  const bodyObj = { ...(params || {}), header };
  const body = JSON.stringify(bodyObj);
  const form = eapiForm("/api" + path, body);
  const sess = options.noSession ? "" : await session();
  let cookie = EAPI_COOKIE + "; deviceId=" + deviceId;
  if (sess) cookie += "; " + COOKIE_NAME + "=" + sess;
  const res = await fetch((options.origin || EAPI_ORIGIN) + "/eapi" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: ORIGIN + "/",
      "User-Agent": UA,
      Cookie: cookie,
    },
    body: form,
  });
  return readResponse(res, sess);
}

function checkCode(json, path) {
  const code = Number(json && json.code);
  if (code === 200) return json;
  if (code === 429) throw sourceError("RATE_LIMITED", "网易云音乐请求过于频繁，请稍后再试");
  if (code === 301) throw sourceError("AUTH_EXPIRED", "登录状态已过期，请重新扫码登录网易云音乐");
  const msg = (json && (json.message || json.msg)) || ("code " + code);
  throw new Error("网易云音乐拒绝了请求 " + path + ": " + msg);
}

async function callWeapi(path, params) {
  const { json } = await postWeapi(path, params);
  return checkCode(json, path);
}

async function callEapi(path, params, options) {
  const { json } = await postEapi(path, params, options);
  return checkCode(json, path);
}

function picURL(id) {
  let digits = [];
  for (const ch of String(id)) digits.push(ch.charCodeAt(0));
  for (let i = 0; i < digits.length; i++) digits[i] ^= PIC_KEY.charCodeAt(i % PIC_KEY.length);
  const sum = hexToBytes(api.crypto.md5(new Uint8Array(digits)));
  const b64 = bytesToB64(sum).replace(/\+/g, "-").replace(/\//g, "_");
  return "https://p1.music.126.net/" + b64 + "/" + id + ".jpg";
}

function artwork(pic) {
  if (!pic) return [];
  // The personal playlist API returns HTTP artwork, which the host rejects.
  const url = pic.replace(/^http:/i, "https:");
  return [
    { url: url + "?param=120y120", width: 120, height: 120 },
    { url: url + "?param=544y544", width: 544, height: 544 },
  ];
}

function refs(list) {
  const out = [];
  for (const item of list || []) {
    if (!item || !item.name) continue;
    const ref = { name: String(item.name) };
    if (item.id) ref.id = String(item.id);
    out.push(ref);
  }
  return out;
}

function toTrack(s) {
  if (!s || !validSongID(s.id)) return null;
  const ar = s.ar && s.ar.length ? s.ar : s.artists || [];
  const al = s.al || s.album;
  const dt = s.dt || s.duration || 0;
  const t = {
    id: String(s.id),
    title: String(s.name || ""),
    artists: refs(ar),
    durationMs: Number(dt) || 0,
    artwork: [],
    url: ORIGIN + "/#/song?id=" + s.id,
  };
  if (Number(s.publishTime) > 0) {
    const year = new Date(Number(s.publishTime) + 8 * 3600000).getUTCFullYear();
    if (year >= 1000 && year <= 9999) t.releaseYear = year;
  }
  if (typeof s.isrc === "string" && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(s.isrc)) t.isrc = s.isrc.toUpperCase();
  if (al) {
    if (al.name) t.album = { id: String(al.id || ""), name: String(al.name) };
    t.artwork = artwork(al.picUrl);
  }
  return t;
}

function toTracks(list) {
  const out = [];
  for (const s of list || []) {
    const t = toTrack(s);
    if (t) out.push(t);
  }
  return out;
}

function toAlbum(a) {
  if (!a) return null;
  let artists = a.artists && a.artists.length ? a.artists : a.artist ? [a.artist] : [];
  let pic = a.picUrl || "";
  if (!pic && a.picId) pic = picURL(a.picId);
  let kind = "album";
  if (a.type === "Single") kind = "single";
  else if (a.type === "EP/Single" || a.type === "EP") kind = "ep";
  const out = {
    id: String(a.id),
    title: String(a.name || ""),
    artists: refs(artists),
    kind,
    artwork: artwork(pic),
    trackCount: Number(a.size) || 0,
    tracks: [],
    url: ORIGIN + "/#/album?id=" + a.id,
  };
  if (a.publishTime > 0) out.year = String(new Date(Number(a.publishTime)).getFullYear());
  return out;
}

function toArtist(a) {
  if (!a) return null;
  const pic = a.picUrl || a.img1v1Url || "";
  return {
    id: String(a.id),
    name: String(a.name || ""),
    artwork: artwork(pic),
    description: a.briefDesc || "",
    topTracks: [],
    albums: [],
    singles: [],
    related: [],
    url: ORIGIN + "/#/artist?id=" + a.id,
  };
}

function toPlaylist(p, userId = "") {
  if (!p) return null;
  const pic = p.coverImgUrl || p.picUrl || "";
  const out = {
    id: String(p.id),
    title: String(p.name || ""),
    description: p.description || "",
    artwork: artwork(pic),
    trackCount: Number(p.trackCount) || 0,
    tracks: [],
    saved: Boolean(p.subscribed),
    url: ORIGIN + "/#/playlist?id=" + p.id,
  };
  if (p.creator?.nickname) out.owner = String(p.creator.nickname);
  if (userId) out.mine = String(ownerID(p)) === String(userId);
  return out;
}

// Detail rows may be unordered, duplicated or unrelated to the request.
// Fetch each missing ID once, then replay the original playlist positions.
async function orderedTracks(ids, pinned, embedded = [], roam = false) {
  const byID = new Map(embedded.filter(t => t.title).map(t => [t.id, t]));
  const keys = ids.map(String);
  const missing = [...new Set(keys.filter(id => !byID.has(id)))];
  for (const track of await songDetails(missing, roam, pinned)) {
    if (track.title && !byID.has(track.id)) byID.set(track.id, track);
  }
  const tracks = keys.map(id => byID.get(id)).filter(Boolean);
  if (ids.length && !tracks.length && !roam) throw sourceError("INVALID_RESPONSE", "网易云音乐未返回歌曲详情");
  return tracks;
}

async function songDetails(ids, roam = false, pinned) {
  const revision = sessionRevision;
  const out = [];
  for (let start = 0; start < ids.length; start += 500) {
    const batch = ids.slice(start, start + 500);
    const c = JSON.stringify(batch.map((id) => ({ id: Number(id) })));
    const path = "/v3/song/detail";
    const r = checkCode((await postWeapi(path, { c }, { pinned })).json, path);
    if (pinned !== undefined) checkSession(pinned, revision);
    if (!Array.isArray(r.songs)) throw sourceError("INVALID_RESPONSE", "网易云音乐歌曲详情异常");
    let songs = r.songs;
    if (roam) {
      const unavailable = new Set();
      for (const p of r.privileges || []) {
        if (p && p.pl !== undefined && p.pl !== null && Number(p.pl) === 0) unavailable.add(String(p.id));
      }
      songs = songs.filter((s) => !unavailable.has(String(s.id)));
    }
    out.push(...toTracks(songs));
  }
  return out;
}

async function comments(id, { limit, cursor }) {
  if (!validSongID(id)) throw sourceError("NOT_FOUND", "无效的网易云歌曲 ID");
  const offset = Number(cursor ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw sourceError("INVALID_RESPONSE", "评论分页参数异常");
  const path = "/v1/resource/comments/R_SO_4_" + id;
  const { json } = await postWeapi(path, { rid: id, offset, limit, beforeTime: 0 }, { noSession: true });
  const { comments: rows, more } = checkCode(json, path);
  if (!Array.isArray(rows)) throw sourceError("INVALID_RESPONSE", "网易云音乐评论格式异常");
  const items = [];
  for (const row of rows.slice(0, limit)) {
    if (!validSongID(row?.commentIdStr ?? row?.commentId) || typeof row.content !== "string" || !row.content.trim()) continue;
    items.push({
      id: String(row.commentIdStr ?? row.commentId), author: String(row.user?.nickname ?? ""), text: row.content,
      timeMs: Number.isSafeInteger(row.time) ? row.time : 0,
      likes: Number.isSafeInteger(row.likedCount) ? row.likedCount : 0,
    });
  }
  const next = offset + Math.min(limit, rows.length);
  return more && items.length ? { items, nextCursor: String(next) } : { items };
}

async function searchKind(query, kind, limit, offset) {
  const params = { s: query, type: kind, limit, offset };
  try {
    return await callWeapi("/cloudsearch/get/web", params);
  } catch (err) {
    if (["RATE_LIMITED", "AUTH_EXPIRED", "AUTH_REQUIRED", "PERMISSION_DENIED"].includes(err?.code)) throw err;
    return await callWeapi("/search/get", params);
  }
}

async function searchSongs(query, options) {
  const limit = Math.min(options?.limit ?? 30, 30);
  const offset = Number(options?.cursor ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1) {
    throw sourceError("INVALID_RESPONSE", "网易云音乐搜索分页参数异常");
  }
  const r = await searchKind(query, 1, limit, offset);
  const songs = r.result?.songs ?? [];
  if (!Array.isArray(songs)) throw sourceError("INVALID_RESPONSE", "网易云音乐搜索结果格式异常");
  // Keep provider ranking even when the detail service returns shuffled,
  // missing or extra rows. Partial search records are a useful fallback.
  const rows = songs.filter(s => validSongID(s?.id));
  const missing = [...new Set(rows.filter(s => !s.al || !s.name).map(s => String(s.id)))];
  const full = missing.length ? await songDetails(missing).catch(() => []) : [];
  const details = new Map(full.filter(t => t.title).map(t => [t.id, t]));
  const tracks = rows.map(s => details.get(String(s.id)) || toTrack(s)).filter(t => t?.title);
  if (!options) return tracks;
  const next = offset + songs.length;
  const total = r.result?.songCount;
  const more = total != null ? next < Number(total) : songs.length === limit;
  const page = more && tracks.length ? { tracks, nextCursor: String(next) } : { tracks };
  if (offset === 0 && api.sources.searchPlaylists) {
    const lists = await callWeapi("/cloudsearch/get/web", { s: query, type: 1000, limit: 10, offset: 0 }).catch(() => null);
    if (Array.isArray(lists?.result?.playlists)) {
      page.playlists = lists.result.playlists.filter(p => validSongID(p?.id) && p.name).slice(0, 10).map(p => toPlaylist(p));
    }
  }
  return page;
}

async function suggestions(input) {
  const [kw, r] = await Promise.all([
    callWeapi("/search/suggest/keyword", { s: input }).catch(() => null),
    callWeapi("/search/suggest/web", { s: input }).catch(() => null),
  ]);
  if (!kw && !r) throw new Error("网易云音乐搜索建议不可用");
  const out = { searches: [], tracks: [] };
  for (const m of (kw && kw.result && kw.result.allMatch) || []) {
    if (m && m.keyword) out.searches.push(String(m.keyword));
  }
  const found = (r && r.result) || {};
  const songs = (found.songs || []).slice(0, 2);
  if (songs.length > 0) {
    out.tracks = toTracks(songs);
    if (!songs[0].al) {
      try {
        const full = await songDetails(songs.map((s) => s.id));
        if (full.length) out.tracks = full;
      } catch {}
    }
  }
  return out;
}

async function openAlbum(id) {
  if (!validSongID(id)) throw sourceError("NOT_FOUND", "无效的网易云专辑 ID");
  const r = await callWeapi("/v1/album/" + id, {});
  const a = toAlbum(r.album);
  if (!a) throw sourceError("NOT_FOUND", "网易云音乐未找到该专辑");
  if (a.id !== id) throw sourceError("INVALID_RESPONSE", "网易云音乐专辑不匹配");
  a.tracks = toTracks(r.songs || []);
  for (const t of a.tracks) {
    if (a.artwork.length) t.artwork = a.artwork;
  }
  a.trackCount = a.trackCount || a.tracks.length;
  return a;
}

async function openArtist(id) {
  if (!validSongID(id)) throw sourceError("NOT_FOUND", "无效的网易云歌手 ID");
  const r = await callWeapi("/v1/artist/" + id, {});
  const a = toArtist(r.artist);
  if (!a) throw sourceError("NOT_FOUND", "网易云音乐未找到该歌手");
  if (a.id !== id) throw sourceError("INVALID_RESPONSE", "网易云音乐歌手不匹配");
  a.songsId = "artist." + id;
  a.topTracks = toTracks(r.hotSongs || []).slice(0, 50);
  const seen = new Set();
  // The host displays at most 100 albums and 100 singles. A missing
  // discography should not hide an otherwise usable artist page.
  for (let offset = 0; offset < 200;) {
    const data = await callWeapi("/artist/albums/" + id, { limit: 50, offset, total: true }).catch(() => null);
    if (!Array.isArray(data?.hotAlbums) || (data.artist?.id && String(data.artist.id) !== id)) break;
    const before = seen.size;
    for (const row of data.hotAlbums.slice(0, 50)) {
      if (!validSongID(row?.id) || !row.name || seen.has(String(row.id))) continue;
      seen.add(String(row.id));
      const album = toAlbum(row);
      const dest = album.kind === "album" ? a.albums : a.singles;
      if (dest.length < 100) dest.push(album);
    }
    if (!data.more || before === seen.size) break;
    offset += data.hotAlbums.length;
  }
  return a;
}

// The artist's songs use a public, offset-based list. Do not send a login.
async function artistSongs(id, { limit, cursor }) {
  const artist = id.slice(7);
  const offset = Number(cursor ?? 0);
  if (!validSongID(artist) || !Number.isSafeInteger(offset) || offset < 0 || offset >= 5000 ||
      !Number.isInteger(limit) || limit < 1) throw sourceError("INVALID_RESPONSE", "歌手作品分页参数异常");
  const size = Math.min(limit, 100, 5000 - offset);
  const url = `${ORIGIN}/api/v1/artist/songs?id=${artist}&order=hot&offset=${offset}&limit=${size}`;
  const { json } = await readResponse(await fetch(url, { redirect: "manual", headers: { Referer: ORIGIN + "/", "User-Agent": UA } }));
  const { songs, more, total } = checkCode(json, "/v1/artist/songs");
  if (!Array.isArray(songs) || songs.length > size) throw sourceError("INVALID_RESPONSE", "歌手作品格式异常");
  const tracks = toTracks(songs.filter(s => validSongID(s?.id) && s.name));
  const next = offset + songs.length;
  const hasMore = more ?? (next < Number(total));
  if (!tracks.length && (hasMore || songs.length)) throw sourceError("INVALID_RESPONSE", "歌手作品列表不完整");
  const name = tracks.flatMap(t => t.artists).find(a => a.id === artist)?.name;
  const result = offset ? { tracks } : { id, title: name ? name + " · 全部歌曲" : "全部歌曲", trackCount: Number(total) || 0, tracks };
  if (hasMore && next < 5000) result.nextCursor = String(next);
  return result;
}

// Each open playlist has its own ID order. Keep a small number of recent
// snapshots for retries and overlapping reads; never retain credentials.
const playlistSnapshots = new Map();
let playlistSerial = 0;

function clearPlaylists() {
  playlistSnapshots.clear();
  likedList = undefined;
  sessionRevision++;
}

async function playlistPage(id, { limit, cursor }) {
  if (id.startsWith("artist.")) return artistSongs(id, { limit, cursor });
  const revision = sessionRevision;
  const pinned = await session();
  checkSession(pinned, revision);
  let header, snapshot, serial, offset = 0;
  let embedded = [];
  if (cursor === undefined) {
    if (id.startsWith("daily-")) {
      const daily = dailyPlaylist || await loadDailyPlaylist();
      if (daily?.id !== id) throw new Error("每日推荐已更新，请刷新首页");
      header = { ...daily, tracks: [] };
      snapshot = { id, rows: daily.tracks.slice(0, 5000) };
    } else {
      if (!validSongID(id)) throw sourceError("NOT_FOUND", "无效的网易云歌单 ID");
      const path = "/v6/playlist/detail";
      const { json } = await postWeapi(path, { id, n: Math.min(limit, 100), s: 0 }, { pinned });
      const { playlist } = checkCode(json, path);
      header = toPlaylist(playlist);
      if (!header) throw sourceError("NOT_FOUND", "网易云音乐未找到该歌单");
      if (header.id !== id) throw sourceError("INVALID_RESPONSE", "网易云音乐歌单不匹配");
      if ((playlist.trackIds != null && !Array.isArray(playlist.trackIds)) ||
          (playlist.tracks != null && !Array.isArray(playlist.tracks))) {
        throw sourceError("INVALID_RESPONSE", "网易云音乐歌单格式异常");
      }
      const ids = playlist.trackIds?.slice(0, 5000).map(row => row?.id);
      if (ids?.length) {
        if (!ids.every(validSongID)) throw sourceError("INVALID_RESPONSE", "网易云音乐歌单歌曲 ID 异常");
        snapshot = { id, ids };
        embedded = toTracks(playlist.tracks || []);
      } else {
        const rows = toTracks(playlist.tracks || []);
        if (header.trackCount > rows.length) throw sourceError("INVALID_RESPONSE", "网易云音乐歌单不完整");
        snapshot = { id, rows: rows.slice(0, 5000) };
      }
    }
    serial = ++playlistSerial;
  } else {
    const match = /^(\d+):([1-9]\d*)$/.exec(cursor);
    serial = match && Number(match[1]);
    snapshot = playlistSnapshots.get(serial);
    if (!snapshot || snapshot.id !== id) throw sourceError("UNAVAILABLE", "请刷新歌单");
    offset = Number(match[2]);
  }
  const count = (snapshot.ids || snapshot.rows).length;
  if (offset && offset >= count) throw sourceError("UNAVAILABLE", "请刷新歌单");
  checkSession(pinned, revision);
  const next = Math.min(offset + limit, count);
  let tracks;
  if (snapshot.ids) {
    tracks = await orderedTracks(snapshot.ids.slice(offset, next), pinned, embedded);
  } else {
    tracks = snapshot.rows.slice(offset, next);
  }
  checkSession(pinned, revision);
  if (header) header.trackCount = Math.max(header.trackCount, count);
  if (next >= count) return { ...header, tracks };
  playlistSnapshots.delete(serial);
  playlistSnapshots.set(serial, snapshot);
  if (playlistSnapshots.size > 8) playlistSnapshots.delete(playlistSnapshots.keys().next().value);
  return { ...header, tracks, nextCursor: `${serial}:${next}` };
}

async function openPlaylist(id) {
  if (!id.startsWith("artist.")) return playlistPage(id, { limit: 5000 });
  const result = await artistSongs(id, { limit: 100 });
  let cursor = result.nextCursor;
  delete result.nextCursor;
  for (let page = 1; cursor && page < 50; page++) {
    const part = await artistSongs(id, { limit: 100, cursor });
    result.tracks.push(...part.tracks);
    cursor = part.nextCursor;
  }
  return result;
}

// songBizTag mixes moods with activities and editorial labels.
const moodKeys = new Map([
  ["平静", "calm"], ["放松", "relaxed"], ["治愈", "comforting"],
  ["浪漫", "romantic"], ["甜蜜", "sweet"], ["欢快", "upbeat"],
  ["活力", "energetic"], ["悲伤", "sad"], ["怀旧", "nostalgic"],
  ["思念", "longing"], ["孤独", "lonely"], ["感动", "moving"],
]);

async function metadata(id) {
  if (!/^\d+$/.test(id)) return {};
  const r = await callWeapi("/song/play/about/block/page", { songId: id });
  const basic = r.data?.blocks?.find((b) => b.code === "SONG_PLAY_ABOUT_SONG_BASIC");
  const field = (type) => basic?.creatives?.find((c) => c.creativeType === type);
  const names = (type) => (field(type)?.resources || [])
    .map((item) => item.uiElement?.mainTitle?.title).filter(Boolean);
  const tags = names("songBizTag");
  return {
    genres: names("songTag"),
    tags,
    moods: [...new Set(tags.map((tag) => moodKeys.get(tag)).filter(Boolean))],
    language: field("language")?.uiElement?.textLinks?.[0]?.text,
  };
}

async function similar(native) {
  const r = await callWeapi("/v1/discovery/simiSong", { songid: native, limit: 50, offset: 0 });
  const seen = new Set([String(native)]);
  return toTracks(r.songs || []).filter(t => {
    if (!t.title || seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  }).slice(0, 50);
}

function nativeID(track) {
  const parts = String((track && track.id) || "").split(":");
  return parts[parts.length - 1];
}

async function account() {
  return accountForSession(await session());
}

async function accountForSession(pinned) {
  if (!pinned) return { signedIn: false };
  const { json, res } = await postWeapi("/w/nuser/account/get", {}, { pinned });
  if (!res.ok) throw new Error("网易云音乐账号查询失败 (HTTP " + res.status + ")");
  if (Number(json.code) === 301 || (Number(json.code) === 200 && !json.profile)) {
    return { signedIn: false };
  }
  const { profile } = checkCode(json, "/w/nuser/account/get");
  return {
    signedIn: true,
    id: (Number.isSafeInteger(profile.userId) || typeof profile.userId === "string") && /^[1-9][0-9]*$/.test(String(profile.userId)) ? String(profile.userId) : "",
    name: String(profile.nickname || ""),
    avatar: String(profile.avatarUrl || "").replace(/^http:/, "https:"),
    benefit: Number(profile.vipType) > 0 ? "VIP" : "",
  };
}

async function personalPlaylists() {
  const revision = sessionRevision;
  const pinned = await session();
  checkSession(pinned, revision);
  const me = await accountForSession(pinned);
  if (!me.signedIn) return [];
  if (!me.id) throw sourceError("INVALID_RESPONSE", "网易云音乐账号 ID 异常");
  const lists = [];
  const limit = 100;
  for (let offset = 0; offset < 1000; offset += limit) {
    checkSession(pinned, revision);
    const path = "/user/playlist";
    const { json } = await postWeapi(path, { uid: me.id, limit, offset, includeVideo: true }, { pinned });
    const { playlist, more } = checkCode(json, path);
    if (!Array.isArray(playlist)) throw sourceError("INVALID_RESPONSE", "网易云音乐歌单列表异常");
    lists.push(...playlist);
    if (!more || !playlist.length) break;
  }
  checkSession(pinned, revision);
  rememberLikedList(lists, me.id);
  return lists.filter((p) => p && p.id).map((p) => toPlaylist(p, me.id));
}

async function loadDailyPlaylist() {
  const pinned = await session();
  if (!pinned) throw sourceError("AUTH_REQUIRED", "请先登录网易云音乐");
  const path = "/v3/discovery/recommend/songs";
  const { json } = await postWeapi(path, {}, { pinned });
  if (sessionCache !== pinned) throw new Error("网易云音乐账号已变更，请刷新首页");
  const tracks = toTracks(checkCode(json, path).data?.dailySongs);
  // The host caches playlist pages by ID. A new order needs a new page.
  dailyPlaylist = tracks.length ? {
    id: "daily-" + api.crypto.sha256(JSON.stringify(tracks.map(t => t.id))),
    title: "每日推荐",
    artwork: tracks.find(t => t.artwork.length)?.artwork || [],
    trackCount: tracks.length,
    tracks,
  } : null;
  return dailyPlaylist;
}

async function recommendedShelf() {
  const [daily, lists] = await Promise.allSettled([
    loadDailyPlaylist(),
    callWeapi("/v1/discovery/recommend/resource", {}).then(r =>
      (r.recommend || []).filter(p => p?.id).map(p => toPlaylist(p))),
  ]);
  if (daily.status === "rejected" && lists.status === "rejected") throw daily.reason;
  const playlists = lists.value || [];
  if (daily.value) playlists.unshift({ ...daily.value, tracks: [] });
  const shelves = [{ key: "recommend", title: "推荐歌单", playlists }];
  if (daily.value) shelves.push({ key: "for-you", title: "每日推荐", tracks: daily.value.tracks.slice(0, 40) });
  return shelves;
}

async function home() {
  const signedIn = Boolean(await session());
  const shelves = [];
  if (signedIn) shelves.push(recommendedShelf());
  shelves.push(callWeapi("/toplist", {}).then((r) => ({
    key: "charts", title: "排行榜", playlists: (r.list || []).filter((p) => p?.id).map((p) => toPlaylist(p)),
  })));
  const results = await Promise.allSettled(shelves);
  const available = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
  if (available.length === 0) throw results[0].reason;
  return available.flat();
}

// Use the exact session checked here for the write. Never retry a mutation
// after a provider error or silently adopt credentials from a later login.
async function setLiked(id, liked, expectedAccount) {
  if (typeof id !== "string" || !/^[1-9][0-9]{0,19}$/.test(id) || typeof liked !== "boolean") {
    throw new Error("无效的网易云歌曲或收藏状态");
  }
  const revision = sessionRevision;
  const pinned = await session();
  if (!pinned) throw sourceError("AUTH_REQUIRED", "请重新扫码登录网易云音乐");
  checkSession(pinned, revision);
  const me = await accountForSession(pinned);
  if (!me.signedIn || !me.id || me.id !== expectedAccount || sessionCache !== pinned || revision !== sessionRevision) {
    throw new Error("网易云音乐账号已变更，请重新确认收藏操作");
  }
  clearLiked();
  const path = "/radio/like";
  const { json, res } = await postWeapi(path, { trackId: id, like: liked, alg: "itembased", time: 3 }, { pinned });
  // A refresh during the write may have captured the previous order.
  if (sessionCache === pinned && revision === sessionRevision) clearLiked();
  if (!res.ok) throw new Error("网易云音乐收藏请求失败 (HTTP " + res.status + ")");
  checkCode(json, path);

  // Read the account's IDs directly. The library view resolves only the
  // first 5,000 tracks and cannot establish that a song is absent.
  checkSession(pinned, revision);
  const readPath = "/song/like/get";
  // A failed read leaves the write outcome unknown. Preserve the transport
  // category without encouraging another write.
  let result;
  try {
    result = await postWeapi(readPath, { uid: me.id }, { pinned });
  } catch (err) {
    if (err?.code) throw sourceError(err.code, "无法确认网易云音乐收藏状态，请刷新收藏");
    throw err;
  }
  if (!result.res.ok || sessionCache !== pinned || revision !== sessionRevision) throw new Error("无法确认网易云音乐收藏状态，请刷新收藏");
  const { ids } = checkCode(result.json, readPath);
  if (!Array.isArray(ids) || !ids.every(validSongID) || ids.some(value => String(value) === id) !== liked) {
    throw new Error("无法确认网易云音乐收藏状态，请刷新收藏");
  }
}

function validSongID(value) {
  return Number.isSafeInteger(value) ? value > 0 : typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
}

// Cache only an explicitly identified built-in playlist, never the tracks or
// credentials. A library refresh always reads the current track order.
let likedList;

function ownerID(playlist) {
  return playlist?.creator?.userId ?? playlist?.userId;
}

function rememberLikedList(lists, userId) {
  const owned = lists.filter(p => p && String(ownerID(p)) === userId && validSongID(p.id));
  const marked = owned.find(p => Number(p.specialType) === 5);
  likedList = marked ? { userId, id: marked.id } : undefined;
  return owned;
}

async function likedIDs(pinned, revision) {
  const read = async (path, params) => {
    checkLikes(pinned, revision);
    const { json, res } = await postWeapi(path, params, { pinned });
    checkLikes(pinned, revision);
    const data = checkCode(json, path);
    if (!res.ok) throw sourceError("UNAVAILABLE", "网易云音乐收藏查询失败");
    return data;
  };
  const me = await accountForSession(pinned);
  checkLikes(pinned, revision);
  if (!me.signedIn || !me.id) throw sourceError("AUTH_EXPIRED", "请重新登录网易云音乐");
  let id = likedList?.userId === me.id ? likedList.id : undefined;
  if (!id) {
    const lists = await read("/user/playlist", { uid: me.id, limit: 100, offset: 0, includeVideo: true });
    if (!Array.isArray(lists.playlist)) throw sourceError("INVALID_RESPONSE", "网易云音乐收藏歌单异常");
    checkLikes(pinned, revision);
    const owned = rememberLikedList(lists.playlist, me.id);
    id = likedList?.id;
    // Older responses can omit specialType. Only use a sole unmarked list
    // when the provider returned the complete collection. Never cache it.
    if (!lists.more && owned.length === 1 && owned[0].specialType == null) id = owned[0].id;
  }
  let ids;
  if (id) {
    const hint = likedList;
    try {
      const { playlist } = await read("/v6/playlist/detail", { id, n: 0, s: 0 });
      const owner = ownerID(playlist);
      if (String(playlist?.id) !== String(id) || (owner != null && String(owner) !== me.id) ||
          (playlist.specialType != null && Number(playlist.specialType) !== 5) || !Array.isArray(playlist.trackIds)) {
        throw sourceError("INVALID_RESPONSE", "网易云音乐收藏歌单不匹配");
      }
      ids = playlist.trackIds.map(row => row?.id);
    } catch (err) {
      if (likedList === hint) likedList = undefined;
      throw err;
    }
  } else {
    // The account endpoint can disambiguate without opening an arbitrary list.
    ({ ids } = await read("/song/like/get", { uid: me.id }));
  }
  if (!Array.isArray(ids) || !ids.every(validSongID)) throw sourceError("INVALID_RESPONSE", "网易云音乐收藏列表异常");
  return [...new Set(ids.map(String))];
}

// Writes and account changes invalidate all reads. A successful refresh only
// replaces the page cursor; it must not cancel a concurrent roam request.
let likedSnapshot;
let likedRevision = 0;
let likedSerial = 0;

function clearLiked() {
  likedSnapshot = undefined;
  likedRevision++;
}

function checkLikes(pinned, revision) {
  if (revision !== likedRevision || pinned !== sessionCache) throw sourceError("UNAVAILABLE", "收藏已更新，请刷新");
}

async function likedPage({ limit, cursor }) {
  const revision = likedRevision;
  const pinned = await session();
  if (!pinned) throw sourceError("AUTH_REQUIRED", "请先登录网易云音乐");
  checkLikes(pinned, revision);
  const serial = likedSerial;
  let ids = likedSnapshot, offset = 0;
  if (cursor === undefined) {
    ids = (await likedIDs(pinned, revision)).slice(0, 5000);
    checkLikes(pinned, revision);
  } else {
    const match = /^(\d+):([1-9]\d*)$/.exec(cursor);
    if (!match || !ids || Number(match[1]) !== serial || Number(match[2]) >= ids.length) {
      throw sourceError("UNAVAILABLE", "收藏已更新，请刷新");
    }
    offset = Number(match[2]);
  }
  const batch = ids.slice(offset, offset + limit);
  const tracks = await orderedTracks(batch, pinned);
  checkLikes(pinned, revision);
  if (serial !== likedSerial) throw sourceError("UNAVAILABLE", "收藏已更新，请刷新");
  // A failed refresh must leave the previous continuation usable.
  const next = offset + batch.length;
  if (cursor === undefined) {
    likedSnapshot = next < ids.length ? ids : undefined;
    likedSerial++;
  }
  return next < ids.length ? { tracks, nextCursor: `${likedSerial}:${next}` } : { tracks };
}

async function likedSongs(roam = false) {
  const revision = likedRevision;
  const pinned = await session();
  if (!pinned) return [];
  checkLikes(pinned, revision);
  const ids = await likedIDs(pinned, revision);
  checkLikes(pinned, revision);
  const batch = roam ? shuffle(ids).slice(0, 100) : ids.slice(0, 5000);
  const tracks = await orderedTracks(batch, pinned, [], roam);
  checkLikes(pinned, revision);
  return tracks;
}

async function roamTags() {
  const out = [];
  for (const group of ROAM_TAGS) for (const tag of group) out.push(tag);
  return out;
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

async function roam(tag) {
  if (tag === "liked") return likedSongs(true);
  const list = await callWeapi("/playlist/list", { cat: tag, order: "hot", limit: 50, offset: 0, total: true });
  const picked = shuffle((list.playlists || []).slice()).slice(0, 3);
  const seen = new Set();
  const ids = [];
  const pages = await Promise.allSettled(picked.map((p) => callWeapi("/v6/playlist/detail", { id: p.id, n: 0, s: 0 })));
  if (pages.length && pages.every((page) => page.status === "rejected")) throw pages[0].reason;
  for (const page of pages) {
    if (page.status !== "fulfilled") continue;
    const playlist = page.value.playlist;
    for (const t of (playlist && playlist.trackIds) || []) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        ids.push(t.id);
      }
    }
  }
  shuffle(ids);
  const tracks = await songDetails(ids.slice(0, 200), true);
  return tracks.slice(0, 100);
}

// NetEase interleaves structured credits with LRC lines. They have their
// own timestamps and must not enter the untimed lyrics or translation map.
function isCreditLine(text) {
  if (!text.startsWith("{")) return false;
  try {
    const record = JSON.parse(text);
    return Array.isArray(record?.c) &&
      record.c.some(part => part && typeof part.tx === "string");
  } catch {
    return false;
  }
}

function parseLRC(lrcText, transText) {
  const parseTimed = (raw) => {
    const map = new Map();
    const lines = [];
    let hasTime = false;
    for (const rawLine of String(raw || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const tags = [];
      let rest = line;
      const re = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/;
      while (true) {
        const m = re.exec(rest);
        if (!m) break;
        const mins = Number(m[1]);
        const secs = Number(m[2]);
        const frac = m[3] || "0";
        const ms = frac.length === 1 ? Number(frac) * 100 : frac.length === 2 ? Number(frac) * 10 : Number(frac);
        tags.push(mins * 60000 + secs * 1000 + ms);
        rest = rest.slice(m[0].length);
      }
      const text = rest.trim();
      if (isCreditLine(text)) continue;
      if (tags.length > 0) {
        hasTime = true;
        if (!text) continue;
        for (const t of tags) {
          lines.push({ timeMs: t, text });
          if (!map.has(t)) map.set(t, text);
        }
      } else if (!/^\[[a-zA-Z]+:.*\]$/.test(line)) {
        lines.push({ timeMs: 0, text: line });
      }
    }
    if (hasTime) lines.sort((a, b) => a.timeMs - b.timeMs);
    return { synced: hasTime, lines, map };
  };
  const main = parseTimed(lrcText);
  if (main.lines.length === 0) return null;
  if (transText) {
    const trans = parseTimed(transText);
    if (trans.synced) {
      for (const line of main.lines) {
        const tr = trans.map.get(line.timeMs);
        if (tr && tr !== "//") line.translation = tr;
      }
    }
  }
  return { synced: main.synced, source: "网易云音乐", lines: main.lines };
}

function parseYRC(yrcText, transText) {
  let transMap = new Map();
  if (transText) {
    const trans = parseLRC(transText, "");
    if (trans) for (const line of trans.lines) transMap.set(line.timeMs, line.text);
  }
  const lines = [];
  for (const rawLine of String(yrcText || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = /^\[(\d+),(\d+)\](.*)$/.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const body = m[3];
    const words = [];
    const re = /\((\d+),(\d+),\d+\)([^(]*)/g;
    let text = "";
    let wm;
    while ((wm = re.exec(body))) {
      const wordText = wm[3];
      if (!wordText) continue;
      text += wordText;
      const s = Number(wm[1]);
      const d = Number(wm[2]);
      words.push({ text: wordText, startMs: s, endMs: s + d });
    }
    const clean = text.trim();
    if (!clean) continue;
    const out = { timeMs: start, text: clean };
    if (words.length) out.words = words;
    const tr = transMap.get(start);
    if (tr && tr !== "//") out.translation = tr;
    lines.push(out);
  }
  if (!lines.length) return null;
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return { synced: true, source: "网易云音乐", lines };
}

async function fetchLyrics(native) {
  const r = await callWeapi("/song/lyric/v1", { id: native, cp: false, lv: 0, tv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 });
  if (r.pureMusic) return { synced: false, instrumental: true, source: "网易云音乐", lines: [] };
  const lrc = (r.lrc && r.lrc.lyric) || "";
  const trans = (r.tlyric && r.tlyric.lyric) || "";
  const yrc = (r.yrc && r.yrc.lyric) || "";
  const ytrans = (r.ytlrc && r.ytlrc.lyric) || "";
  let parsed = null;
  if (yrc) parsed = parseYRC(yrc, ytrans || trans);
  if (!parsed) parsed = parseLRC(lrc, trans);
  if (!parsed || !parsed.lines.length) return null;
  return parsed;
}

const LEVELS = {
  best: ["hires", "lossless", "exhigh", "higher", "standard"],
  saver: ["standard"],
};
const LEVEL_RANK = { standard: 1, higher: 2, exhigh: 3, lossless: 4, hires: 5 };

function mimeFor(type) {
  switch (type) {
    case "mp3":
      return "audio/mpeg";
    case "flac":
      return "audio/flac";
    case "m4a":
    case "mp4":
      return "audio/mp4";
    case "aac":
      return "audio/aac";
    default:
      return "";
  }
}

async function availabilityBatch(ids) {
  const requested = [...new Set(ids.filter((id) => /^\d+$/.test(id)))].slice(0, 60);
  if (!requested.length) return [];
  const { json } = await postEapi("/song/enhance/player/url/v1", {
    ids: `[${requested.join(",")}]`, level: "standard", encodeType: "flac",
  });
  if (Number(json.code) !== 200) return [];
  const result = [];
  for (const row of json.data || []) {
    const id = String(row?.id);
    if (!requested.includes(id)) continue;
    let state = "unknown";
    if (row.freeTrialInfo && String(row.freeTrialInfo) !== "null") state = "preview";
    else if (row.code === 404) state = "unavailable";
    else if (row.code === 403) state = "restricted";
    else if ([0, 200].includes(row.code) && /^https?:\/\//i.test(row.url)) {
      state = row.fee === 0 ? "free" : "playable";
    }
    result.push({ id, state });
  }
  return result;
}

async function songAudio(native, level) {
  const r = await postEapi("/song/enhance/player/url/v1", { ids: "[" + native + "]", level, encodeType: "flac" });
  const json = r.json;
  if (Number(json.code) !== 200) {
    if (Number(json.code) === 301) throw sourceError("AUTH_EXPIRED", "登录状态已过期，请重新扫码登录网易云音乐");
    const msg = json.message || json.msg || ("code " + json.code);
    throw new Error("网易云音乐拒绝了请求: " + msg);
  }
  if (!Array.isArray(json.data) || !json.data.length) throw sourceError("UNAVAILABLE", "unavailable");
  const d = json.data.find(row => String(row?.id) === native);
  if (!d) throw sourceError("INVALID_RESPONSE", "网易云音乐播放曲目不匹配");
  if (Number(d.code) !== 0 && Number(d.code) !== 200) throw new Error("refused: code " + d.code);
  if (d.freeTrialInfo && d.freeTrialInfo !== null && String(d.freeTrialInfo).trim() !== "" && String(d.freeTrialInfo) !== "null") {
    throw sourceError("UNAVAILABLE", "unavailable");
  }
  const url = String(d.url || "").trim().replace(/^http:\/\//i, "https://");
  if (!url) throw sourceError("UNAVAILABLE", "unavailable");
  if (!url.startsWith("https://")) throw sourceError("INVALID_RESPONSE", "网易云音乐播放地址异常");
  let typ = String(d.type || d.encodeType || "").trim().toLowerCase();
  if (!mimeFor(typ)) throw new Error("unknown-audio-format");
  const reported = String(d.level || "").trim().toLowerCase();
  let actual = reported;
  if (!actual) {
    if (typ === "flac") actual = "lossless";
    else if (d.br >= 320000) actual = "exhigh";
    else if (d.br >= 160000) actual = "higher";
    else actual = "standard";
  }
  if (!LEVEL_RANK[actual]) throw new Error("unknown-audio-level");
  if ((actual === "lossless" || actual === "hires") && typ !== "flac") throw sourceError("UNAVAILABLE", "unavailable");
  return { url, mimeType: mimeFor(typ), level: actual, reported, bitrate: Number(d.br) || 0, size: Number(d.size) || 0, expiresIn: Number(d.expi) || 1200 };
}

async function resolveTrack(track, options) {
  const native = nativeID(track);
  if (!/^\d+$/.test(native)) throw new Error("无效的网易云音乐歌曲 ID");
  const requested = options && options.quality === "saver" ? "saver" : "best";
  const levels = LEVELS[requested];
  let best = null;
  let bestRank = 0;
  let lastErr = null;
  for (let i = 0; i < levels.length; i++) {
    const want = levels[i];
    let au;
    try {
      au = await songAudio(native, want);
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (msg === "unavailable") {
        lastErr = err;
        continue;
      }
      if (best && !["INVALID_RESPONSE", "AUTH_REQUIRED", "AUTH_EXPIRED"].includes(err?.code)) break;
      throw err;
    }
    const rank = LEVEL_RANK[au.level] || 0;
    if (rank > bestRank || (rank === bestRank && au.bitrate > best.bitrate)) {
      best = au;
      bestRank = rank;
    }
    const nextRank = i + 1 < levels.length ? LEVEL_RANK[levels[i + 1]] : 0;
    if (i + 1 === levels.length || rank >= nextRank) break;
  }
  if (!best) throw lastErr || sourceError("UNAVAILABLE", "网易云音乐暂无可播放的音频流");
  // The ranking fallback above may infer a level. Only report explicit metadata.
  const tier = { standard: "standard", higher: "high", exhigh: "high", lossless: "lossless", hires: "hires" }[best.reported];
  const kbps = Math.round(best.bitrate / 1000);
  return {
    url: best.url,
    qualityReport: { tier, kbps: kbps > 0 ? kbps : undefined },
    mimeType: best.mimeType,
    trackId: track.id,
    title: track.title,
    durationMs: track.durationMs,
  };
}

// The QR URL is shared with Web. The PC endpoint and type identify desktop sign-in.
const QR_OPTIONS = { origin: DESKTOP_LOGIN_ORIGIN, noSession: true };
const DESKTOP_QR_TYPE = 3;

async function qrKey() {
  const r = await callEapi("/login/qrcode/unikey", { type: DESKTOP_QR_TYPE }, QR_OPTIONS);
  if (!r.unikey) throw new Error("网易云音乐未返回二维码 key");
  return String(r.unikey);
}

async function qrCheck(key) {
  const { json, res } = await postEapi("/login/qrcode/client/login", { key, type: DESKTOP_QR_TYPE }, QR_OPTIONS);
  let musicU = "";
  try {
    for (const c of res.headers.getSetCookie()) {
      const m = /(?:^|;\s*)MUSIC_U=([^;]+)/.exec(c);
      if (m) musicU = m[1];
    }
  } catch {}
  if (!musicU && json.cookie) {
    const m = /(?:^|;\s*)MUSIC_U=([^;]+)/.exec(String(json.cookie));
    if (m) musicU = m[1];
  }
  return { code: Number(json.code), musicU };
}

// Only the latest challenge can commit a session. Order storage writes so
// signing out while a previous write is in flight always wins.
let pendingQR;
let sessionWrite = Promise.resolve();

function writeSession(change) {
  const next = sessionWrite.then(change);
  sessionWrite = next.catch(() => {});
  return next;
}

async function startQR() {
  const attempt = pendingQR = {};
  const key = await qrKey();
  if (attempt !== pendingQR) throw new Error("二维码已更新");
  attempt.key = key;
  return { key, url: ORIGIN + "/login?codekey=" + encodeURIComponent(key) };
}

async function pollQR(key) {
  const attempt = pendingQR;
  if (!key || attempt?.key !== key) return { status: "expired" };
  const result = await qrCheck(key);
  if (pendingQR !== attempt) return { status: "expired" };
  switch (result.code) {
    case 800: pendingQR = null; return { status: "expired" };
    case 801: return { status: "waiting" };
    case 802: return { status: "confirm" };
    case 803:
      if (!result.musicU) throw new Error("网易云音乐未返回登录会话");
      pendingQR = null;
      await writeSession(() => signIn(result.musicU));
      return { status: "signedIn" };
    default: throw new Error("网易云音乐扫码登录返回了未知状态 (" + result.code + ")");
  }
}

// Bilibili names parts as "upload — part" and credits the uploader.
// Search the song title without the channel label or uploader name.
function biliSongInfo(track, q) {
  if (q.parsedTitle && q.title) return { title: q.title, artist: q.artist };
  let title = track.title || q.title || "";
  if (/\.\d+$/.test(track.id)) {
    const split = title.indexOf(" — ");
    if (split >= 0) title = title.slice(split + 3);
  }
  const official = /^\s*【Official (?:Music Video|MV)】/i.test(title);
  title = title.replace(/^(?:\s*【[^】]+】)+\s*/, "").replace(/[~～〜]+/g, " ").trim();
  // Keep version labels in the title. Only split explicit official MV credits.
  const credit = official && title.match(/^(.+?)\s+\/\s+([^【]+?)(?:\s*【原创歌曲】)?$/);
  if (credit) return { title: credit[1].trim(), artist: credit[2].trim() };
  // Older hosts only send the upload title and channel name.
  title = title.replace(/^(?:P\d+|\d{1,3})[ .、:：_]+/i, "").replace(/【(?:高音质|歌词版|4K|MV)】$/i, "").trim();
  const quoted = title.match(/^([^《》]*)《([^《》]+)》$/);
  if (quoted) return { title: quoted[2], artist: quoted[1].replace(/[\s-]+$/, "") };
  const pair = title.match(/^(.+?)\s+-\s+(.+)$/);
  if (pair && !/^(live|remix|cover)\b/i.test(pair[2])) return { title: pair[2], artist: pair[1] };
  return { title };
}

function songKey(title) {
  return title.toLowerCase().replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 96))
    .replace(/[\s~～〜・.,，。!！?？'’“”「」《》\-]+/g, "");
}

async function biliLyrics(track, q) {
  const { title, artist } = biliSongInfo(track, q);
  const key = songKey(title);
  if (!key) return null;
  const duration = track.durationMs || q.durationMs;
  const songs = await searchSongs(artist ? `${title} ${artist}` : title);
  let matches = q.rankSongs ? q.rankSongs(songs).map(i => songs[i]) : songs.filter(song => {
    if (songKey(song.title) !== key) return false;
    if (artist && !song.artists.some(ref => songKey(ref.name) === songKey(artist))) return false;
    return !duration || (song.durationMs > 0 && Math.abs(song.durationMs - duration) <= 10000);
  });
  if (q.rankSongs && !matches.length && artist) {
    const more = await searchSongs(title);
    matches = q.rankSongs(more).map(i => more[i]);
  }
  if (duration && !q.rankSongs) {
    matches.sort((a, b) => Math.abs(a.durationMs - duration) - Math.abs(b.durationMs - duration));
  }
  for (const song of matches.slice(0, 2)) {
    const result = await fetchLyrics(nativeID(song));
    if (result && !result.instrumental) return result;
  }
  return null;
}

export default function activate(pluginAPI) {
  pendingQR = null;
  api = pluginAPI;
  deviceId = randomDeviceId();
  sessionCache = undefined;
  dailyPlaylist = null;
  clearLiked();
  clearPlaylists();
  const offSource = api.sources.register({
    id: "netease",
    name: "网易云音乐",
    hosts: ["*.163.com", "*.126.net", "*.music.126.net"],
    selectQuality: true,
    comments,
    search: searchSongs,
    resolve: resolveTrack,
    async lyrics(track) {
      return fetchLyrics(nativeID(track));
    },
    metadata,
    availabilityBatch,
    album: openAlbum,
    artist: openArtist,
    playlist: openPlaylist,
    playlistPage,
    async radio(track) {
      return similar(nativeID(track));
    },
    suggestions,
    auth: { status: account, signOut, qr: { start: startQR, poll: pollQR } },
    library: { playlists: personalPlaylists, liked: likedSongs, likedPage, setLiked },
    home,
    roamTags,
    roam,
  });
  const offLyricsProvider = api.lyrics.registerProvider({
    id: "netease",
    name: "网易云音乐",
    async query(track, q) {
      const own = /^pl:netease\/netease:(\d+)$/.exec(track && track.id);
      if (own) {
        const lyrics = await fetchLyrics(own[1]);
        if (lyrics) return lyrics;
      }
      if (track?.id?.startsWith("pl:bilibili/bilibili:")) return biliLyrics(track, q || {});
      const keyword = [q && q.title, q && q.artist].filter(Boolean).join(" ").trim();
      if (!keyword) return null;
      const songs = await searchSongs(keyword);
      const duration = q.durationMs || track?.durationMs;
      const matches = q.rankSongs ? q.rankSongs(songs).map(i => songs[i]).filter(Boolean) : songs.filter(song =>
        songKey(song.title) === songKey(q.title || "") &&
        (!q.artist || song.artists.some(ref => songKey(ref.name) === songKey(q.artist))) &&
        (!duration || (song.durationMs > 0 && Math.abs(duration - song.durationMs) <= 10000)));
      if (!q.rankSongs && duration) matches.sort((a, b) => Math.abs(a.durationMs - duration) - Math.abs(b.durationMs - duration));
      for (const song of matches.slice(0, 2)) {
        const lyrics = await fetchLyrics(song.id);
        if (lyrics) return lyrics;
      }
      return null;
    },
  });
  return () => {
    clearLiked();
    clearPlaylists();
    offSource();
    offLyricsProvider();
  };
}
