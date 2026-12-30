const SEARCH_URL = "https://songsearch.kugou.com/song_search_v2";
const PLAY_URL = "https://m.kugou.com/app/i/getSongInfo.php";
const KUGOU_REFERER = "https://www.kugou.com/";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

let api;
const restricted = new Set();

function signedQuery(params, web, body = "") {
  const salt = web ? "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt" : "OIlwieks28dk2k092lksi2UIkp";
  const keys = Object.keys(params).sort();
  const fields = keys.map((key) => `${key}=${params[key]}`);
  if (web) fields.sort();
  const signature = api.crypto.md5(salt + fields.join("") + body + salt);
  const query = keys.map((key) => `${key}=${encodeURIComponent(params[key])}`).join("&");
  return `${query}&signature=${signature}`;
}

async function qrRequest(path, mid, fields) {
  const query = signedQuery({
    mid, srcappid: 2919, plat: 4, dfid: "-", uuid: "-", clientver: 20489,
    clienttime: Math.floor(Date.now() / 1000), ...fields,
  }, true);
  const response = await fetch(`https://login-user.kugou.com/v2/${path}?${query}`, {
    redirect: "manual", headers: { "User-Agent": USER_AGENT },
  });
  if (!response.ok) throw new Error("酷狗登录服务暂时不可用");
  const result = await response.json();
  if (!result.data) throw new Error("酷狗登录请求失败");
  return result.data;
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
  const mid = Array.from(api.crypto.randomBytes(19), (byte) => String(byte % 100).padStart(2, "0")).join("");
  const data = await qrRequest("qrcode", mid, {
    appid: 1001, type: 1, qrcode_txt: "https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&",
  });
  const key = String(data.qrcode || "");
  if (!key) throw new Error("酷狗未返回二维码");
  if (attempt !== pendingQR) throw new Error("二维码已更新");
  Object.assign(attempt, { key, mid });
  return { key, url: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&qrcode=${encodeURIComponent(key)}` };
}

async function pollQR(key) {
  const attempt = pendingQR;
  if (!key || attempt?.key !== key) return { status: "expired" };
  const data = await qrRequest("get_userinfo_qrcode", attempt.mid, { appid: 1005, qrcode: key, dev: "" });
  if (pendingQR !== attempt) return { status: "expired" };
  switch (Number(data.status)) {
    case 1: return { status: "waiting" };
    case 2: return { status: "confirm" };
    case 4: {
      const userid = String(data.userid || "");
      if (!/^[1-9]\d*$/.test(userid) || typeof data.token !== "string" || !data.token) {
        throw new Error("酷狗未返回有效账号");
      }
      const session = { userid, token: data.token, mid: attempt.mid, name: data.nickname || userid, vip: Number(data.vip_type) > 0 };
      pendingQR = null;
      await writeSession(() => api.storage.set("session", JSON.stringify(session)));
      return { status: "signedIn" };
    }
    default: pendingQR = null; return { status: "expired" };
  }
}

async function getSession() {
  const raw = await api.storage?.get("session");
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    if (typeof session?.token === "string" && session.token && typeof session.mid === "string" && session.mid &&
        /^[1-9]\d*$/.test(session.userid) && Number.isSafeInteger(Number(session.userid))) return session;
  } catch {}
  return null;
}

function sameSession(a, b) {
  return a && b && a.userid === b.userid && a.token === b.token && a.mid === b.mid;
}

function expired(result) {
  return [result?.error_code, result?.errcode].some(code => [20017, 20018].includes(Number(code)));
}

async function forgetExpired(session) {
  return writeSession(async () => {
    if (!sameSession(session, await getSession())) return false;
    await api.storage.delete("session");
    return true;
  });
}

async function account() {
  const session = await getSession();
  if (!session) return { signedIn: false };
  // Check a single private library row. Keep the token out of the URL and
  // discard the result contents; only explicit expiry invalidates a session.
  const { mid, userid, token } = session;
  const clienttime = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ userid: Number(userid), token, total_ver: 979, type: 2, page: 1, pagesize: 1 });
  const query = signedQuery({ appid: 1005, clientver: 11430, clienttime, mid, userid, dfid: "-", uuid: "-", plat: 1 }, false, body);
  const response = await fetch(`https://gateway.kugou.com/v7/get_all_list?${query}`, {
    method: "POST", redirect: "manual", body,
    headers: { "x-router": "cloudlist.service.kugou.com", "Content-Type": "application/json", mid,
      clienttime: String(clienttime), dfid: "-", "User-Agent": USER_AGENT },
  });
  const result = await readJSON(response);
  if (expired(result)) {
    if (!await forgetExpired(session)) throw sourceError("UNAVAILABLE", "酷狗账号已切换，请刷新");
    return { signedIn: false };
  }
  if (Number(result?.status) !== 1) throw sourceError("UNAVAILABLE", "暂时无法验证酷狗登录状态");
  if (!sameSession(session, await getSession())) throw sourceError("UNAVAILABLE", "酷狗账号已切换，请刷新");
  return { signedIn: true, id: String(userid), name: session.name, benefit: session.vip ? "VIP" : "" };
}

// Ask the provider for the signed-in user's full stream. Membership alone
// never grants access to an individual recording.
async function accountAudio(hash, session) {
  const { mid, userid, token } = session;
  const clienttime = Math.floor(Date.now() / 1000);
  const key = api.crypto.md5(`${hash.toLowerCase()}57ae12eb6890223e355ccfcb74edf70d1005${mid}${userid}`);
  const query = signedQuery({
    appid: 1005, clientver: 11430, clienttime, mid, userid, token, dfid: "-", uuid: "-",
    key, hash: hash.toLowerCase(), cmd: 26, behavior: "play", quality: "128", IsFreePart: 0,
    pid: 2, pidversion: 3001, version: 11430, album_id: 0, album_audio_id: 0, cdnBackup: 1,
  }, false);
  const response = await fetch(`https://gateway.kugou.com/v5/url?${query}`, {
    redirect: "manual", headers: { "x-router": "trackercdn.kugou.com", mid, clienttime: String(clienttime), dfid: "-", "User-Agent": USER_AGENT },
  });
  if (!response.ok) return null;
  const result = await response.json();
  if (expired(result)) await forgetExpired(session);
  if (Number(result.status) !== 1) return null;
  const row = Array.isArray(result.data) ? result.data[0] : result.data || result;
  if (!row || (row.hash && normalizeHash(row.hash) !== hash) || Number(row.is_free_part) === 1 || Number(row.is_freepart) === 1) return null;
  const url = upgradeHttps(Array.isArray(row.url) ? row.url[0] : row.url);
  if (!url.startsWith("https://")) return null;
  return { url, mimeType: mimeForExt(row.extName, url), headers: { Referer: KUGOU_REFERER }, durationMs: Number(row.timeLength) * 1000 || undefined };
}

async function availabilityBatch(ids) {
  const session = await getSession();
  if (!session) return ids.filter((id) => restricted.has(id)).map((id) => ({ id, state: "restricted" }));
  const checks = ids.filter((id) => normalizeHash(id) && restricted.has(id)).slice(0, 3);
  return Promise.all(checks.map(async (id) => {
    const audio = await accountAudio(id, session).catch(() => null);
    return { id, state: audio ? "playable" : "unknown" };
  }));
}

function normalizeHash(raw) {
  const s = String(raw || "").trim().toUpperCase();
  return /^[0-9A-F]{32}$/.test(s) ? s : "";
}

function artworkURL(raw) {
  let u = String(raw || "").trim();
  if (!u) return "";
  u = u.replace(/\{size\}/g, "480");
  if (u.startsWith("http://")) {
    u = "https://" + u.slice(7);
  }
  return u.startsWith("https://") ? u : "";
}

function parseSingers(item) {
  const names = [];
  if (Array.isArray(item.Singers)) {
    for (const s of item.Singers) {
      const name = plain(s?.name);
      if (name) names.push({ name });
    }
  }
  if (names.length === 0 && item.SingerName) {
    for (const part of String(item.SingerName).split(/[、,，/]/)) {
      const name = plain(part);
      if (name) names.push({ name });
    }
  }
  return names;
}

function mimeForExt(ext, urlStr) {
  const e = String(ext || "").trim().toLowerCase();
  if (e === "flac") return "audio/flac";
  if (e === "m4a" || e === "mp4") return "audio/mp4";
  if (e === "aac") return "audio/aac";
  if (e === "ogg") return "audio/ogg";
  if (e === "wav") return "audio/wav";
  if (e === "mp3") return "audio/mpeg";
  const lower = String(urlStr || "").toLowerCase();
  if (lower.includes(".flac")) return "audio/flac";
  if (lower.includes(".m4a")) return "audio/mp4";
  return "audio/mpeg";
}

function upgradeHttps(raw) {
  const u = String(raw || "").trim();
  if (!u) return "";
  if (u.startsWith("http://")) return "https://" + u.slice(7);
  return u;
}

function sourceError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function readJSON(response) {
  if (!response.ok) {
    const code = response.status === 429 ? "RATE_LIMITED" : response.status === 403 ? "PERMISSION_DENIED" : "UNAVAILABLE";
    throw sourceError(code, `酷狗请求失败 (HTTP ${response.status})`);
  }
  try {
    const data = await response.json();
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  throw sourceError("INVALID_RESPONSE", "酷狗响应格式异常");
}

function plain(value) {
  return String(value || "").replace(/<\/?(?:em|emphasis|b|font)(?:\s[^>]*)?>/gi, "").replace(/&amp;/g, "&").trim();
}

function recordingMetadata(item) {
  const info = {};
  const published = /^([1-9]\d{3})[-/]/.exec(item.PublishDate || "");
  if (published) info.releaseYear = Number(published[1]);
  const isrc = item.ISRC || item.Isrc;
  if (typeof isrc === "string" && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(isrc)) info.isrc = isrc.toUpperCase();
  const language = item.Language || item.trans_param?.language;
  if (typeof language === "string" && language.trim()) info.language = language.trim();
  if (typeof item.Genre === "string" && item.Genre.trim()) info.genre = item.Genre.trim();
  return info;
}

// Public discussion is bound to a file hash, including after restart. Never
// use an album or a same-title search result as the recording identity.
async function comments(id, { limit, cursor }) {
  const hash = normalizeHash(id);
  if (!hash) throw sourceError("NOT_FOUND", "无效的酷狗歌曲 ID");
  const page = Number(cursor ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 20 || !Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw sourceError("INVALID_RESPONSE", "酷狗评论分页参数异常");
  }
  const clienttime = Math.floor(Date.now() / 1000);
  const mid = Array.from(api.crypto.randomBytes(19), b => String(b % 100).padStart(2, "0")).join("");
  const params = signedQuery({
    appid: 1005, clientver: 11430, clienttime, mid, uuid: "-", dfid: "-", ver: 10,
    code: "fc4be23b4e972707f36b8a828a93ba8a", mixsongid: 0, extdata: hash, schash: hash,
    p: page, pagesize: limit, ret_images: 0, reply_version: 3,
  }, false);
  const result = await readJSON(await fetch(`https://gateway.kugou.com/r/v1/rank/newest?${params}`, {
    redirect: "manual", headers: { "x-router": "m.comment.service.kugou.com", mid, clienttime: String(clienttime), dfid: "-" },
  }));
  if (Number(result.status) !== 1) throw sourceError("UNAVAILABLE", "酷狗评论暂不可用");
  if (!Array.isArray(result.list) || (result.current_page != null && Number(result.current_page) !== page)) {
    throw sourceError("INVALID_RESPONSE", "酷狗评论分页异常");
  }
  const items = [];
  for (const row of result.list.slice(0, limit)) {
    if (normalizeHash(row?.hash) !== hash || typeof row.content !== "string" || !row.content.trim()) continue;
    if (!(typeof row.id === "string" || Number.isSafeInteger(row.id)) || !/^[1-9]\d*$/.test(row.id)) continue;
    const time = Date.parse(String(row.addtime || "").replace(" ", "T") + "+08:00");
    const likes = Number(row.like?.likenum ?? row.like?.count);
    items.push({ id: String(row.id), author: String(row.user_name || ""), text: row.content,
      timeMs: Number.isSafeInteger(time) ? time : 0, likes: Number.isSafeInteger(likes) && likes > 0 ? likes : 0 });
  }
  if (!items.length && result.list.length) throw sourceError("INVALID_RESPONSE", "无法确认酷狗评论所属曲目");
  return items.length && page < 20 && page * limit < Number(result.count) ? { items, nextCursor: String(page + 1) } : { items };
}

// The plugin runtime has no guaranteed atob/TextDecoder. Bound the decoded
// payload before parsing, and reject invalid UTF-8 instead of guessing.
function parseLyrics(content) {
  if (typeof content !== "string" || content.length > 262144) throw sourceError("INVALID_RESPONSE", "酷狗歌词内容异常");
  const data = content.replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 === 1) throw sourceError("INVALID_RESPONSE", "酷狗歌词编码异常");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let bits = 0, value = 0, encoded = "";
  for (const c of data) {
    if (c === "=") break;
    value = (value << 6) | alphabet.indexOf(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      encoded += "%" + ((value >> bits) & 255).toString(16).padStart(2, "0");
    }
  }
  let text;
  try { text = decodeURIComponent(encoded); } catch { throw sourceError("INVALID_RESPONSE", "酷狗歌词编码异常"); }
  const timed = [], plain = [];
  const offset = Number(text.match(/\[offset:([+-]?\d+)\]/i)?.[1]) || 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^\[[a-z]+:/i.test(line)) continue;
    const times = [];
    const words = line.replace(/\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g, (_, minutes, seconds, fraction = "") => {
      times.push(Number(minutes) * 60000 + Number(seconds) * 1000 + Number(fraction.padEnd(3, "0")));
      return "";
    }).trim();
    if (!words) continue;
    if (!times.length) plain.push({ timeMs: 0, text: words });
    for (const time of times) timed.push({ timeMs: Math.max(0, time - offset), text: words });
    if (timed.length + plain.length > 5000) throw sourceError("INVALID_RESPONSE", "酷狗歌词行数异常");
  }
  const lines = timed.length ? timed.sort((a, b) => a.timeMs - b.timeMs) : plain;
  return lines.length ? { source: "酷狗音乐", synced: !!timed.length, lines } : null;
}

async function lyrics(track) {
  const hash = normalizeHash(String(track?.id || "").split(":").pop());
  if (!hash) return null;
  const duration = Number.isSafeInteger(track.durationMs) && track.durationMs > 0 ? track.durationMs : 0;
  const request = async path => readJSON(await fetch("https://lyrics.kugou.com" + path, {
    redirect: "manual", headers: { "User-Agent": USER_AGENT, Referer: KUGOU_REFERER },
  }));
  const data = await request(`/v1/search?hash=${hash}&duration=${duration}&appid=1005&clientver=11430&lrctxt=1&man=no&keyword=`);
  if (!Array.isArray(data.candidates)) {
    if (Number(data.status) === 0) return null;
    throw sourceError("INVALID_RESPONSE", "酷狗歌词列表异常");
  }
  const rows = data.candidates.filter(row => row && (!row.hash || normalizeHash(row.hash) === hash) &&
    /^[1-9]\d*$/.test(row.id) && typeof row.accesskey === "string" && row.accesskey &&
    (!duration || !Number(row.duration) || Math.abs(Number(row.duration) - duration) <= 10000));
  const gap = row => row.duration && duration ? Math.abs(Number(row.duration) - duration) : Infinity;
  const chosen = rows.sort((a, b) => gap(a) - gap(b))[0];
  if (!chosen) return null;
  const result = await request(`/download?ver=1&client=android&fmt=lrc&charset=utf8&id=${chosen.id}&accesskey=${encodeURIComponent(chosen.accesskey)}`);
  if (result.id != null && String(result.id) !== String(chosen.id)) throw sourceError("INVALID_RESPONSE", "酷狗歌词不匹配");
  if (!result.content && Number(result.status) === 0) return null;
  return parseLyrics(result.content);
}

async function searchKugou(query, roam = false, options) {
  const q = String(query || "").trim();
  if (!q) return [];
  const page = Number(options?.cursor ?? 1);
  const size = roam ? 50 : Math.min(options?.limit ?? 10, 10);
  if (!Number.isInteger(page) || page < 1 || page > 20 || !Number.isInteger(size) || size < 1) {
    throw sourceError("INVALID_RESPONSE", "酷狗搜索分页参数异常");
  }
  const url =
    `${SEARCH_URL}?keyword=${encodeURIComponent(q)}` +
    `&page=${page}&pagesize=${size}&platform=WebFilter&userid=0&clientver=2000&iscorrection=1&privilege_filter=0&filter=10`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json, text/plain, */*",
      Referer: KUGOU_REFERER,
    },
  });
  const data = await readJSON(res);
  if (Number(data.status) !== 1) throw sourceError("UNAVAILABLE", "酷狗搜索暂不可用");
  if (!Array.isArray(data.data?.lists)) throw sourceError("INVALID_RESPONSE", "酷狗搜索结果格式异常");
  const lists = data.data.lists;
  const seen = new Set();
  const tracks = [];
  const session = await getSession();
  for (const item of lists.slice(0, size)) {
    if (!item || typeof item !== "object") continue;
    // The anonymous playback endpoint accepts privilege 8 even when
    // PayType is nonzero. Privilege 10 requires payment.
    const hash = normalizeHash(item.FileHash);
    const title = plain(item.SongName);
    if (!hash || !title || seen.has(hash)) continue;
    if (Number(item.Privilege) === 10) {
      if (restricted.size >= 1024) restricted.delete(restricted.values().next().value);
      restricted.add(hash);
      if (roam && !session) continue;
    } else if (item.Privilege != null) {
      restricted.delete(hash);
    }
    seen.add(hash);
    const durSec = Number(item.Duration) || 0;
    const art = artworkURL(item.Image || item.AlbumImage);
    const albumName = plain(item.AlbumName);
    const track = {
      id: hash,
      title,
      artists: parseSingers(item),
      durationMs: durSec > 0 ? Math.round(durSec * 1000) : 0,
      artwork: art ? [{ url: art, width: 480, height: 480 }] : [],
    };
    Object.assign(track, recordingMetadata(item));
    if (albumName) {
      track.album = { name: albumName };
    }
    tracks.push(track);
  }
  if (!options) return tracks;
  const more = data.data.total == null ? lists.length === size : page * size < Number(data.data.total);
  return more && page < 20 && tracks.length ? { tracks, nextCursor: String(page + 1) } : { tracks };
}

async function resolveKugou(track) {
  const idStr = String((track && track.id) || "");
  const parts = idStr.split(":");
  const hash = normalizeHash(parts[parts.length - 1]);
  if (!hash) {
    throw new Error("无效的酷狗曲目 Hash");
  }
  const session = await getSession();
  if (session) {
    const audio = await accountAudio(hash, session).catch(() => null);
    if (audio) return { ...audio, trackId: track.id, title: track.title };
  }
  const url = `${PLAY_URL}?cmd=playInfo&hash=${encodeURIComponent(hash)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json, text/plain, */*",
      Referer: KUGOU_REFERER,
    },
  });
  if (!res.ok) {
    throw new Error(`酷狗播放解析失败 (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (!data || Number(data.is_free_part) === 1 || Number(data.is_freepart) === 1) {
    throw new Error("酷狗未提供完整音频");
  }
  const reqEcho = data.req_hash ? normalizeHash(data.req_hash) : "";
  const hashEcho = data.hash ? normalizeHash(data.hash) : "";
  if ((data.req_hash && !reqEcho) || (data.hash && !hashEcho)) {
    throw new Error("酷狗返回的曲目标识格式异常");
  }
  if ((reqEcho && reqEcho !== hash) || (hashEcho && hashEcho !== hash)) {
    throw new Error("酷狗返回了其他曲目的音频");
  }
  let audioUrl = upgradeHttps(data.url);
  if (!audioUrl.startsWith("https://")) audioUrl = "";
  if (!audioUrl && Array.isArray(data.backup_url)) {
    for (const candidate of data.backup_url) {
      const u = upgradeHttps(candidate);
      if (u.startsWith("https://")) {
        audioUrl = u;
        break;
      }
    }
  }
  if (!audioUrl) {
    const reason = data.error ? String(data.error) : "酷狗暂无可公开播放的音频（可能需要付费或受限）";
    throw new Error(reason);
  }
  const durSec = Number(data.timeLength) || 0;
  const kbps = Number(data.bitRate);
  return {
    url: audioUrl,
    mimeType: mimeForExt(data.extName, audioUrl),
    ...(Number.isInteger(kbps) && kbps > 0 && kbps <= 10000 ? { qualityReport: { kbps } } : {}),
    headers: { Referer: KUGOU_REFERER },
    trackId: idStr,
    title: String(data.songName || (track && track.title) || "").trim() || undefined,
    durationMs: durSec > 0 ? Math.round(durSec * 1000) : undefined,
  };
}

function recordingKey(value) {
  return String(value || "").toLowerCase().replace(/[\s《》「」!！,.，。?？'’]+/g, "");
}

async function providerLyrics(track, query) {
  if (/^pl:kugou\/kugou:[a-f0-9]{32}$/i.test(track?.id)) return lyrics(track);
  const title = query?.title?.trim();
  if (!title) return null;
  const artist = query.artist?.trim();
  const duration = query.durationMs || track?.durationMs;
  const songs = await searchKugou(artist ? `${title} ${artist}` : title);
  let matches;
  if (query.rankSongs) {
    // Video titles are parsed by the host. An uploader is not a song credit.
    matches = query.rankSongs(songs).map(i => songs[i]).filter(Boolean);
    if (!matches.length && artist) {
      const more = await searchKugou(title);
      matches = query.rankSongs(more).map(i => more[i]).filter(Boolean);
    }
  } else {
    matches = songs.filter(song => recordingKey(song.title) === recordingKey(title) &&
      (!artist || song.artists.some(ref => recordingKey(ref.name) === recordingKey(artist))) &&
      (!duration || (song.durationMs > 0 && Math.abs(song.durationMs - duration) <= 10000)));
    if (duration) matches.sort((a, b) => Math.abs(a.durationMs - duration) - Math.abs(b.durationMs - duration));
  }
  for (const candidate of matches.slice(0, 2)) {
    const result = await lyrics(candidate);
    if (result) return result;
  }
  return null;
}

export default function activate(host) {
  api = host;
  pendingQR = null;
  restricted.clear();
  const offSource = api.sources.register({
    id: "kugou",
    name: "酷狗音乐",
    hosts: ["h5.kugou.com", "*.kugou.com", "*.kugou.net"],
    auth: {
      status: account,
      signOut: async () => {
        pendingQR = null;
        await writeSession(() => api.storage.delete("session"));
      },
      qr: { start: startQR, poll: pollQR },
    },
    availabilityBatch,
    search: (query, options) => searchKugou(query, false, options),
    lyrics, comments,
    async radio(track) {
      const artist = track?.artists?.[0]?.name?.trim();
      if (!artist) return [];
      const seed = normalizeHash(String(track.id || "").split(":").pop());
      const songs = await searchKugou(artist, true);
      return songs.filter(song => song.id !== seed &&
        (!track.title || recordingKey(song.title) !== recordingKey(track.title)) &&
        song.artists.some(singer => singer.name.toLowerCase() === artist.toLowerCase()));
    },
    roam: (tag) => tag === "liked" ? [] : searchKugou(tag, true),
    resolve: resolveKugou,
  });

  const offLyrics = api.lyrics?.registerProvider({ id: "kugou", name: "酷狗音乐", query: providerLyrics });
  return () => {
    offLyrics?.();
    offSource();
  };
}
