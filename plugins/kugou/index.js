const SEARCH_URL = "https://songsearch.kugou.com/song_search_v2";
const PLAY_URL = "https://m.kugou.com/app/i/getSongInfo.php";
const KUGOU_REFERER = "https://www.kugou.com/";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

let api;
let pendingQR;
const restricted = new Set();

function signedQuery(params, web) {
  const salt = web ? "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt" : "OIlwieks28dk2k092lksi2UIkp";
  const keys = Object.keys(params).sort();
  const fields = keys.map((key) => `${key}=${params[key]}`);
  if (web) fields.sort();
  const signature = api.crypto.md5(salt + fields.join("") + salt);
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

async function startQR() {
  const mid = Array.from(api.crypto.randomBytes(19), (byte) => String(byte % 100).padStart(2, "0")).join("");
  const data = await qrRequest("qrcode", mid, {
    appid: 1001, type: 1, qrcode_txt: "https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&",
  });
  const key = String(data.qrcode || "");
  if (!key) throw new Error("酷狗未返回二维码");
  pendingQR = { key, mid };
  return { key, url: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&qrcode=${encodeURIComponent(key)}` };
}

async function pollQR(key) {
  const attempt = pendingQR;
  if (!attempt || attempt.key !== key) return { status: "expired" };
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
      await api.storage.set("session", JSON.stringify(session));
      pendingQR = null;
      return { status: "signedIn" };
    }
    default: return { status: "expired" };
  }
}

async function getSession() {
  const raw = await api.storage?.get("session");
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    if (session?.token && session.mid && /^[1-9]\d*$/.test(session.userid)) return session;
  } catch {}
  return null;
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
      const name = String(s && s.name ? s.name : "").trim();
      if (name) names.push({ name });
    }
  }
  if (names.length === 0 && item.SingerName) {
    for (const part of String(item.SingerName).split(/[、,，/]/)) {
      const name = part.trim();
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

async function searchKugou(query, roam = false) {
  const q = String(query || "").trim();
  if (!q) return [];
  const url =
    `${SEARCH_URL}?keyword=${encodeURIComponent(q)}` +
    `&page=1&pagesize=${roam ? 50 : 10}&platform=WebFilter&userid=0&clientver=2000&iscorrection=1&privilege_filter=0&filter=10`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json, text/plain, */*",
      Referer: KUGOU_REFERER,
    },
  });
  if (!res.ok) {
    throw new Error(`酷狗搜索请求失败 (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (!data || Number(data.status) !== 1) {
    throw new Error(data && data.error_msg ? String(data.error_msg) : "酷狗搜索返回异常");
  }
  const lists = data.data && Array.isArray(data.data.lists) ? data.data.lists : [];
  const seen = new Set();
  const tracks = [];
  const session = await getSession();
  for (const item of lists) {
    if (!item || typeof item !== "object") continue;
    // The anonymous playback endpoint accepts privilege 8 even when
    // PayType is nonzero. Privilege 10 requires payment.
    const hash = normalizeHash(item.FileHash);
    const title = String(item.SongName || "").trim();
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
    const art = artworkURL(item.Image);
    const albumName = String(item.AlbumName || "").trim();
    const track = {
      id: hash,
      title,
      artists: parseSingers(item),
      durationMs: durSec > 0 ? Math.round(durSec * 1000) : 0,
      artwork: art ? [{ url: art, width: 480, height: 480 }] : [],
    };
    const published = /^([1-9]\d{3})-/.exec(item.PublishDate || "");
    if (published) track.releaseYear = Number(published[1]);
    if (albumName) {
      track.album = { name: albumName };
    }
    tracks.push(track);
  }
  return tracks;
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
  return {
    url: audioUrl,
    mimeType: mimeForExt(data.extName, audioUrl),
    headers: { Referer: KUGOU_REFERER },
    trackId: idStr,
    title: String(data.songName || (track && track.title) || "").trim() || undefined,
    durationMs: durSec > 0 ? Math.round(durSec * 1000) : undefined,
  };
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
      status: async () => {
        const session = await getSession();
        if (!session) return { signedIn: false };
        return { signedIn: true, name: session.name, benefit: session.vip ? "VIP" : "" };
      },
      signOut: async () => {
        pendingQR = null;
        await api.storage.delete("session");
      },
      qr: { start: startQR, poll: pollQR },
    },
    availabilityBatch,
    search: (query) => searchKugou(query),
    async radio(track) {
      const artist = track?.artists?.[0]?.name?.trim();
      if (!artist) return [];
      const seed = normalizeHash(String(track.id || "").split(":").pop());
      const songs = await searchKugou(artist, true);
      return songs.filter(song => song.id !== seed &&
        song.artists.some(singer => singer.name.toLowerCase() === artist.toLowerCase()));
    },
    roam: (tag) => tag === "liked" ? [] : searchKugou(tag, true),
    resolve: resolveKugou,
  });

  return () => {
    offSource();
  };
}
