const ORIGIN = "https://music.163.com";
const EAPI_ORIGIN = "https://interface.music.163.com";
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
const SIDEBAR_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9 15V7l6-1v8"/><circle cx="7.5" cy="15" r="1.5"/><circle cx="13.5" cy="14" r="1.5"/></svg>';

let api = null;
let deviceId = "";
let sessionCache = undefined;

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
    try {
      sessionCache = (await api.storage.get("musicU")) || "";
    } catch {
      sessionCache = "";
    }
  }
  return sessionCache;
}

async function signIn(musicU) {
  sessionCache = String(musicU || "");
  await api.storage.set("musicU", sessionCache);
}

async function signOut() {
  sessionCache = "";
  await api.storage.delete("musicU");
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

async function postWeapi(path, params, options = {}) {
  const bodyObj = { ...(params || {}), csrf_token: "" };
  const form = weapiForm(JSON.stringify(bodyObj));
  const sess = options.noSession ? "" : await session();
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
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("网易云音乐返回了无法解析的响应 (HTTP " + res.status + ")");
  }
  return { json, res };
}

async function postEapi(path, params) {
  let header = JSON.stringify({ os: "pc", appver: "3.0.18.203152", osver: "10.13.4", deviceId });
  const bodyObj = { ...(params || {}), header };
  const body = JSON.stringify(bodyObj);
  const form = eapiForm("/api" + path, body);
  const sess = await session();
  let cookie = EAPI_COOKIE + "; deviceId=" + deviceId;
  if (sess) cookie += "; " + COOKIE_NAME + "=" + sess;
  const res = await fetch(EAPI_ORIGIN + "/eapi" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: ORIGIN + "/",
      "User-Agent": UA,
      Cookie: cookie,
    },
    body: form,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("网易云音乐返回了无法解析的响应 (HTTP " + res.status + ")");
  }
  return { json, res };
}

function checkCode(json, path) {
  const code = Number(json && json.code);
  if (code === 200) return json;
  if (code === 301) throw new Error("登录状态已过期，请重新扫码登录网易云音乐");
  const msg = (json && (json.message || json.msg)) || ("code " + code);
  throw new Error("网易云音乐拒绝了请求 " + path + ": " + msg);
}

async function callWeapi(path, params) {
  const { json } = await postWeapi(path, params);
  return checkCode(json, path);
}

async function callEapi(path, params) {
  const { json } = await postEapi(path, params);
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
  return [
    { url: pic + "?param=120y120", width: 120, height: 120 },
    { url: pic + "?param=544y544", width: 544, height: 544 },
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
  if (!s || !s.id) return null;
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
  if (p.creator && p.creator.nickname) {
    out.owner = String(p.creator.nickname);
    out.mine = Boolean(userId) && String(p.creator.userId) === String(userId);
  }
  return out;
}

async function songDetails(ids, roam = false) {
  const out = [];
  for (let start = 0; start < ids.length; start += 500) {
    const batch = ids.slice(start, start + 500);
    const c = JSON.stringify(batch.map((id) => ({ id: Number(id) })));
    const r = await callWeapi("/v3/song/detail", { c });
    let songs = r.songs || [];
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

async function searchKind(query, kind, limit) {
  const params = { s: query, type: kind, limit, offset: 0 };
  try {
    return await callWeapi("/cloudsearch/get/web", params);
  } catch {
    return await callWeapi("/search/get", params);
  }
}

async function searchSongs(query) {
  const r = await searchKind(query, 1, 30);
  const songs = (r.result && r.result.songs) || [];
  if (songs.length > 0 && !songs[0].al) {
    try {
      return await songDetails(songs.map((s) => s.id));
    } catch {
      // fall back to the partial search rows
    }
  }
  return toTracks(songs);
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
  const r = await callWeapi("/v1/album/" + id, {});
  const a = toAlbum(r.album);
  if (!a) throw new Error("网易云音乐未找到该专辑");
  a.tracks = toTracks(r.songs || []);
  for (const t of a.tracks) {
    if (a.artwork.length) t.artwork = a.artwork;
  }
  a.trackCount = a.trackCount || a.tracks.length;
  return a;
}

async function openArtist(id) {
  const r = await callWeapi("/v1/artist/" + id, {});
  const a = toArtist(r.artist);
  if (!a) throw new Error("网易云音乐未找到该歌手");
  a.topTracks = toTracks(r.hotSongs || []);
  try {
    const al = await callWeapi("/artist/albums/" + id, { limit: 50, offset: 0, total: true });
    for (const x of al.hotAlbums || []) {
      const alb = toAlbum(x);
      if (!alb) continue;
      if (alb.kind === "album") a.albums.push(alb);
      else a.singles.push(alb);
    }
  } catch {}
  return a;
}

async function openPlaylist(id) {
  const r = await callWeapi("/v6/playlist/detail", { id, n: 100000, s: 8 });
  const p = toPlaylist(r.playlist);
  if (!p) throw new Error("网易云音乐未找到该歌单");
  const ids = ((r.playlist && r.playlist.trackIds) || []).map((t) => t.id);
  if (ids.length > 5000) ids.length = 5000;
  if (ids.length > 0) p.tracks = await songDetails(ids);
  else p.tracks = toTracks((r.playlist && r.playlist.tracks) || []);
  p.trackCount = p.trackCount || p.tracks.length;
  return p;
}

async function similar(native) {
  const r = await callWeapi("/v1/discovery/simiSong", { songid: native, limit: 50, offset: 0 });
  return toTracks(r.songs || []);
}

function nativeID(track) {
  const parts = String((track && track.id) || "").split(":");
  return parts[parts.length - 1];
}

async function account() {
  if (!(await session())) throw new Error("尚未登录网易云音乐");
  const r = await callWeapi("/w/nuser/account/get", {});
  if (!r.profile) throw new Error("网易云音乐登录状态已过期");
  return { id: String(r.profile.userId), name: String(r.profile.nickname || ""), vip: Number(r.profile.vipType) > 0 };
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
  if (tag === "liked") {
    const me = await account();
    const lists = await callWeapi("/user/playlist", { uid: me.id, limit: 1000, offset: 0, includeVideo: true });
    const mine = (lists.playlist || []).find((p) => p.creator && String(p.creator.userId) === me.id);
    if (!mine) return [];
    const r = await callWeapi("/v6/playlist/detail", { id: mine.id, n: 0, s: 0 });
    const ids = ((r.playlist && r.playlist.trackIds) || []).map((t) => t.id);
    if (!ids.length) return [];
    shuffle(ids);
    return await songDetails(ids.slice(0, 100));
  }
  const list = await callWeapi("/playlist/list", { cat: tag, order: "hot", limit: 50, offset: 0, total: true });
  const picked = shuffle((list.playlists || []).slice()).slice(0, 3);
  const seen = new Set();
  const ids = [];
  for (const p of picked) {
    const r = await callWeapi("/v6/playlist/detail", { id: p.id, n: 0, s: 0 });
    for (const t of (r.playlist && r.playlist.trackIds) || []) {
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
      const re = /^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/;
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

async function songAudio(native, level) {
  const r = await postEapi("/song/enhance/player/url/v1", { ids: "[" + native + "]", level, encodeType: "flac" });
  const json = r.json;
  if (Number(json.code) !== 200) {
    if (Number(json.code) === 301) throw new Error("登录状态已过期，请重新扫码登录网易云音乐");
    const msg = json.message || json.msg || ("code " + json.code);
    throw new Error("网易云音乐拒绝了请求: " + msg);
  }
  const d = json.data && json.data[0];
  if (!d) throw new Error("unavailable");
  if (Number(d.code) !== 0 && Number(d.code) !== 200) throw new Error("refused: code " + d.code);
  if (d.id && String(d.id) !== String(native)) throw new Error("other-recording");
  if (d.freeTrialInfo && d.freeTrialInfo !== null && String(d.freeTrialInfo).trim() !== "" && String(d.freeTrialInfo) !== "null") {
    throw new Error("unavailable");
  }
  const url = String(d.url || "").trim();
  if (!url) throw new Error("unavailable");
  let typ = String(d.type || d.encodeType || "").trim().toLowerCase();
  if (!mimeFor(typ)) throw new Error("unknown-audio-format");
  let actual = String(d.level || "").trim().toLowerCase();
  if (!actual) {
    if (typ === "flac") actual = "lossless";
    else if (d.br >= 320000) actual = "exhigh";
    else if (d.br >= 160000) actual = "higher";
    else actual = "standard";
  }
  if (!LEVEL_RANK[actual]) throw new Error("unknown-audio-level");
  if ((actual === "lossless" || actual === "hires") && typ !== "flac") throw new Error("unavailable");
  return { url, mimeType: mimeFor(typ), level: actual, bitrate: Number(d.br) || 0, size: Number(d.size) || 0, expiresIn: Number(d.expi) || 1200 };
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
      if (best) return best;
      throw err;
    }
    const rank = LEVEL_RANK[au.level] || 0;
    if (rank >= bestRank) {
      best = au;
      bestRank = rank;
    }
    const nextRank = i + 1 < levels.length ? LEVEL_RANK[levels[i + 1]] : 0;
    if (i + 1 === levels.length || rank >= nextRank) break;
  }
  if (!best) throw lastErr || new Error("网易云音乐暂无可播放的音频流");
  return {
    url: best.url,
    mimeType: best.mimeType,
    trackId: track.id,
    title: track.title,
    durationMs: track.durationMs,
  };
}

async function qrKey() {
  const r = await callWeapi("/login/qrcode/unikey", { type: 1 });
  if (!r.unikey) throw new Error("网易云音乐未返回二维码 key");
  return String(r.unikey);
}

async function qrCheck(key) {
  const { json, res } = await postWeapi("/login/qrcode/client/login", { key, type: 1 }, { noSession: true });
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

// --- QR code encoder (ISO/IEC 18004, byte mode, EC level L, versions 1..6) ---
function rsECC(data, eccLen) {
  const gfMul = (a, b) => {
    let p = 0;
    for (let i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      const hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1d;
      b >>= 1;
    }
    return p;
  };
  let gen = [1];
  let alpha = 1;
  for (let i = 0; i < eccLen; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], alpha);
    }
    gen = next;
    alpha = gfMul(alpha, 2);
  }
  const rem = data.slice().concat(new Array(eccLen).fill(0));
  for (let i = 0; i < data.length; i++) {
    const coef = rem[i];
    if (!coef) continue;
    for (let j = 0; j < gen.length; j++) rem[i + j] ^= gfMul(gen[j], coef);
  }
  return rem.slice(data.length);
}

function qrMaskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
  return false;
}

function applyFormat(g, mask) {
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0b10100110111 << (i - 10);
  const fmt = ((data << 10) | rem) ^ 0b101010000010010;
  const n = g.length;
  const bit = (i) => ((fmt >> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) g[8][i] = bit(14 - i);
  g[8][7] = bit(8);
  g[8][8] = bit(7);
  g[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) g[5 - i][8] = bit(5 - i);
  for (let i = 0; i <= 6; i++) g[n - 1 - i][8] = bit(14 - i);
  for (let i = 0; i <= 7; i++) g[8][n - 8 + i] = bit(7 - i);
}

function qrPenalty(g) {
  const n = g.length;
  let score = 0;
  const countRuns = (get) => {
    let run = 0;
    let prev = false;
    for (let i = 0; i < n; i++) {
      const v = get(i);
      if (i === 0 || v !== prev) {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
        prev = v;
      } else run++;
    }
    if (run >= 5) score += 3 + (run - 5);
  };
  for (let r = 0; r < n; r++) countRuns((c) => g[r][c]);
  for (let c = 0; c < n; c++) countRuns((r) => g[r][c]);
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = g[r][c];
      if (g[r][c + 1] === v && g[r + 1][c] === v && g[r + 1][c + 1] === v) score += 3;
    }
  }
  return score;
}

function qrMatrix(text) {
  const data = Array.from(String(text), (ch) => ch.charCodeAt(0) & 0xff);
  const specs = [
    { ver: 1, size: 21, dataBytes: 19, eccBytes: 7, blocks: 1, align: [] },
    { ver: 2, size: 25, dataBytes: 34, eccBytes: 10, blocks: 1, align: [6, 18] },
    { ver: 3, size: 29, dataBytes: 55, eccBytes: 15, blocks: 1, align: [6, 22] },
    { ver: 4, size: 33, dataBytes: 80, eccBytes: 20, blocks: 1, align: [6, 26] },
    { ver: 5, size: 37, dataBytes: 108, eccBytes: 26, blocks: 1, align: [6, 30] },
    { ver: 6, size: 41, dataBytes: 136, eccBytes: 18, blocks: 2, align: [6, 34] },
  ];
  const sp = specs.find((s) => 12 + 8 * data.length <= s.dataBytes * 8);
  if (!sp) throw new Error("二维码内容过长");
  const bits = [];
  const push = (v, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push(((v >> i) & 1) === 1);
  };
  push(0b0100, 4);
  push(data.length, 8);
  for (const b of data) push(b, 8);
  for (let i = 0; i < 4 && bits.length < sp.dataBytes * 8; i++) bits.push(false);
  while (bits.length % 8 !== 0) bits.push(false);
  const codewords = new Array(sp.dataBytes).fill(0);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) if (bits[i * 8 + j]) b |= 1 << (7 - j);
    codewords[i] = b;
  }
  for (let i = bits.length / 8, pad = 0; i < sp.dataBytes; i++, pad++) codewords[i] = pad % 2 === 0 ? 0xec : 0x11;
  const blockSize = sp.dataBytes / sp.blocks;
  const dataBlocks = [];
  const eccBlocks = [];
  for (let b = 0; b < sp.blocks; b++) {
    const block = codewords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(block);
    eccBlocks.push(rsECC(block, sp.eccBytes));
  }
  const stream = [];
  for (let i = 0; i < blockSize; i++) for (let b = 0; b < sp.blocks; b++) stream.push(dataBlocks[b][i]);
  for (let i = 0; i < sp.eccBytes; i++) for (let b = 0; b < sp.blocks; b++) stream.push(eccBlocks[b][i]);
  const n = sp.size;
  const grid = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const setFixed = (r, c, v) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    grid[r][c] = v;
    fixed[r][c] = true;
  };
  const finder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(r0 + dr, c0 + dc, dark);
      }
    }
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }
  for (const r0 of sp.align) {
    for (const c0 of sp.align) {
      if (fixed[r0][c0]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = dr === -2 || dr === 2 || dc === -2 || dc === 2 || (dr === 0 && dc === 0);
          setFixed(r0 + dr, c0 + dc, dark);
        }
      }
    }
  }
  setFixed(4 * sp.ver + 9, 8, true);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      fixed[8][i] = true;
      fixed[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    fixed[8][n - 1 - i] = true;
    fixed[n - 1 - i][8] = true;
  }
  let bitIdx = 0;
  const totalBits = stream.length * 8;
  let up = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = up ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (fixed[r][c]) continue;
        let v = false;
        if (bitIdx < totalBits) {
          v = ((stream[Math.floor(bitIdx / 8)] >> (7 - (bitIdx % 8))) & 1) === 1;
          bitIdx++;
        }
        grid[r][c] = v;
      }
    }
    up = !up;
  }
  let bestScore = Infinity;
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const cand = Array.from({ length: n }, (_, r) =>
      Array.from({ length: n }, (_, c) => (!fixed[r][c] && qrMaskBit(mask, r, c) ? !grid[r][c] : grid[r][c])));
    applyFormat(cand, mask);
    const sc = qrPenalty(cand);
    if (sc < bestScore) {
      bestScore = sc;
      best = cand;
    }
  }
  return best;
}

async function startLoginLoop(draw, disposedRef) {
  const key = await qrKey();
  const url = ORIGIN + "/login?codekey=" + encodeURIComponent(key);
  const matrix = qrMatrix(url);
  let status = "请使用网易云音乐 App 扫码登录";
  let failed = false;
  draw({ matrix, status, failed });
  while (!disposedRef.disposed) {
    await new Promise((r) => setTimeout(r, 2000));
    if (disposedRef.disposed) return;
    let res;
    try {
      res = await qrCheck(key);
    } catch (err) {
      status = "检查登录状态失败：" + String((err && err.message) || err);
      draw({ matrix, status, failed: true });
      continue;
    }
    if (res.code === 803) {
      if (!res.musicU) {
        status = "网易云音乐未返回登录会话";
        draw({ matrix, status, failed: true });
        return;
      }
      await signIn(res.musicU);
      status = "登录成功";
      draw({ matrix, status, failed: false, done: true });
      api.ui.toast("已登录网易云音乐", { tone: "success" });
      return;
    }
    if (res.code === 802) status = "已扫码，请在手机上确认登录";
    else if (res.code === 800) {
      status = "二维码已过期，请重新生成";
      draw({ matrix, status, failed: true });
      return;
    } else status = "请使用网易云音乐 App 扫码登录";
    draw({ matrix, status, failed: false });
  }
}

function installSearchPage() {
  return api.ui.addPage({
    name: "search",
    title: "网易云音乐",
    render(view) {
      const { text, heading, button, row, column, input, spacer } = api.ui;
      let query = "";
      let loading = false;
      let errorMsg = "";
      let results = [];
      let loginOpen = false;
      let loginInfo = null;
      let loginAbort = { disposed: false };
      let disposed = false;
      let signedInText = "正在读取登录状态...";

      const refreshSession = async () => {
        const me = await session();
        if (!me) signedInText = "未登录（搜索和部分歌曲可匿名使用，扫码登录可解锁收藏与更高音质）";
        else {
          try {
            const a = await account();
            signedInText = "已登录：" + a.name + (a.vip ? "（VIP）" : "");
          } catch {
            signedInText = "登录状态已过期，请重新扫码";
          }
        }
        draw();
      };

      const draw = () => {
        if (disposed) return;
        const nodes = [
          heading("网易云音乐"),
          text(signedInText, { tone: "muted" }),
          spacer(6),
          row(
            [
              button(loginOpen ? "收起扫码" : "扫码登录", () => {
                loginOpen = !loginOpen;
                if (!loginOpen && loginAbort) loginAbort.disposed = true;
                if (loginOpen) {
                  loginInfo = null;
                  loginAbort = { disposed: false };
                  const abort = loginAbort;
                  startLoginLoop(
                    (info) => {
                      if (aborted(abort)) return;
                      loginInfo = info;
                      if (info.done) refreshSession();
                      else draw();
                    },
                    abort,
                  ).catch((err) => {
                    if (aborted(abort)) return;
                    loginInfo = { status: "获取二维码失败：" + String((err && err.message) || err), failed: true };
                    draw();
                  });
                }
                draw();
              }),
              button("退出登录", async () => {
                await signOut();
                loginOpen = false;
                if (loginAbort) loginAbort.disposed = true;
                api.ui.toast("已退出网易云音乐");
                refreshSession();
              }),
              button("刷新状态", refreshSession),
            ],
            { gap: 8 },
          ),
          spacer(8),
        ];
        if (loginOpen && loginInfo) {
          if (loginInfo.matrix) {
            const matrix = loginInfo.matrix;
            nodes.push(
              column(
                [
                  api.ui.canvas({
                    width: 240,
                    height: 240,
                    draw(ctx, w, h) {
                      const n = matrix.length;
                      const quiet = 4;
                      const mod = w / (n + quiet * 2);
                      ctx.fillStyle = "#ffffff";
                      ctx.fillRect(0, 0, w, h);
                      ctx.fillStyle = "#000000";
                      for (let r = 0; r < n; r++) {
                        for (let c = 0; c < n; c++) {
                          if (matrix[r][c]) ctx.fillRect((c + quiet) * mod, (r + quiet) * mod, Math.ceil(mod), Math.ceil(mod));
                        }
                      }
                    },
                  }),
                ],
                { gap: 4 },
              ),
            );
          }
          nodes.push(text(loginInfo.status || "", { tone: loginInfo.failed ? "danger" : "muted" }));
          nodes.push(spacer(8));
        }
        nodes.push(
          input({
            placeholder: "搜索网易云音乐歌曲、歌手、专辑...",
            value: query,
            onSubmit: async (q) => {
              query = String(q || "").trim();
              if (!query) return;
              loading = true;
              errorMsg = "";
              draw();
              try {
                const found = await api.sources.search("netease", query);
                results = found || [];
              } catch (err) {
                results = [];
                errorMsg = (err && err.message) || String(err);
              } finally {
                loading = false;
                draw();
              }
            },
          }),
          spacer(10),
        );
        if (loading) nodes.push(text("正在搜索网易云音乐...", { tone: "muted" }));
        else if (errorMsg) nodes.push(text(errorMsg, { tone: "danger" }));
        else if (results.length) {
          nodes.push(heading("搜索结果（" + results.length + "）"));
          nodes.push(
            column(
              results.map((t, idx) => {
                const artist = (t.artists || []).map((a) => a.name).join(" / ") || "未知歌手";
                const dur = formatDuration(t.durationMs);
                return row(
                  [
                    button("播放", () => api.player.playTracks(results, idx), { primary: idx === 0 }),
                    text(t.title + " — " + artist + " (" + dur + ")"),
                  ],
                  { gap: 10 },
                );
              }),
              { gap: 6 },
            ),
          );
        } else if (query) {
          nodes.push(text("未找到匹配的歌曲。", { tone: "muted" }));
        } else {
          nodes.push(text("输入关键词并按回车搜索网易云音乐。", { tone: "muted" }));
        }
        view.set(...nodes);
      };

      refreshSession();
      draw();
      return () => {
        disposed = true;
        if (loginAbort) loginAbort.disposed = true;
      };
    },
  });
}

function aborted(state) {
  return Boolean(state && state.disposed);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ":" + String(s).padStart(2, "0");
}

function installRoamPage() {
  return api.ui.addPage({
    name: "roam",
    title: "网易云漫游",
    render(view) {
      const { text, heading, button, row, column, spacer } = api.ui;
      let loading = false;
      let errorMsg = "";
      let lastTracks = [];
      let disposed = false;
      const draw = () => {
        if (disposed) return;
        const nodes = [heading("网易云漫游"), text("选择分类，播放一组随机推荐歌曲。", { tone: "muted" }), spacer(8)];
        const play = async (tag) => {
          loading = true;
          errorMsg = "";
          draw();
          try {
            const tracks = await roam(tag);
            lastTracks = tracks || [];
            if (lastTracks.length === 0) errorMsg = "这个分类暂时没有可播放的歌曲";
            else api.player.playTracks(lastTracks, 0);
          } catch (err) {
            errorMsg = (err && err.message) || String(err);
          } finally {
            loading = false;
            draw();
          }
        };
        nodes.push(row([button("我喜欢的漫游", () => play("liked"))], { gap: 8 }));
        for (const group of ROAM_TAGS) {
          nodes.push(
            row(
              group.map((tag) => button(tag, () => play(tag))),
              { gap: 6 },
            ),
          );
        }
        nodes.push(spacer(8));
        if (loading) nodes.push(text("正在准备漫游...", { tone: "muted" }));
        if (errorMsg) nodes.push(text(errorMsg, { tone: "danger" }));
        if (lastTracks.length) nodes.push(text("已载入 " + lastTracks.length + " 首歌曲", { tone: "muted" }));
        view.set(...nodes);
      };
      draw();
      return () => {
        disposed = true;
      };
    },
  });
}

export default function activate(pluginAPI) {
  api = pluginAPI;
  deviceId = randomDeviceId();
  sessionCache = undefined;
  const offSource = api.sources.register({
    id: "netease",
    name: "网易云音乐",
    hosts: ["*.163.com", "*.126.net", "*.music.126.net"],
    selectQuality: true,
    search: searchSongs,
    resolve: resolveTrack,
    async lyrics(track) {
      return fetchLyrics(nativeID(track));
    },
    album: openAlbum,
    artist: openArtist,
    playlist: openPlaylist,
    async radio(track) {
      return similar(nativeID(track));
    },
    suggestions,
  });
  const offLyricsProvider = api.lyrics.registerProvider({
    id: "netease",
    name: "网易云音乐",
    async query(track, q) {
      const idStr = String((track && track.id) || "");
      const parts = idStr.split(":");
      const maybeId = parts[parts.length - 1];
      if (/^\d+$/.test(maybeId)) {
        const l = await fetchLyrics(maybeId);
        if (l) return l;
      }
      const keyword = [q && q.title, q && q.artist].filter(Boolean).join(" ").trim();
      if (!keyword) return null;
      const tracks = await searchSongs(keyword);
      if (!tracks.length) return null;
      return fetchLyrics(nativeID(tracks[0]));
    },
  });
  const offSidebar = api.ui.addSidebarItem({
    id: "netease-search",
    label: "网易云音乐",
    page: "search",
    icon: SIDEBAR_ICON,
  });
  const offRoamSidebar = api.ui.addSidebarItem({
    id: "netease-roam",
    label: "网易云漫游",
    page: "roam",
    icon: SIDEBAR_ICON,
  });
  const offSearchPage = installSearchPage();
  const offRoamPage = installRoamPage();
  return () => {
    offSearchPage();
    offRoamPage();
    offSidebar();
    offRoamSidebar();
    offSource();
    offLyricsProvider();
  };
}
