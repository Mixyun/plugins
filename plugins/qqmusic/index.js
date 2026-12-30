const GATEWAY_URL = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const QQ_REFERER = "https://y.qq.com/";
const USER_AGENT = "Mixyun/0.9.2";

function validMID(mid) {
  return typeof mid === "string" && /^[A-Za-z0-9]{14}$/.test(mid);
}

function artworkForAlbumPMID(pmid) {
  const id = String(pmid || "").trim();
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return [];
  return [
    {
      url: `https://y.gtimg.cn/music/photo_new/T002R300x300M000${id}.jpg`,
      width: 300,
      height: 300,
    },
  ];
}

function mimeForURL(link) {
  const lower = String(link || "").toLowerCase();
  if (lower.includes(".flac")) return "audio/flac";
  if (lower.includes(".mp3")) return "audio/mpeg";
  if (lower.includes(".ogg")) return "audio/ogg";
  if (lower.includes(".aac")) return "audio/aac";
  return "audio/mp4";
}

function decodeBase64UTF8(b64) {
  const clean = String(b64 || "").replace(/[\s]/g, "");
  if (!clean) return "";
  let bytes;
  if (typeof atob === "function") {
    const bin = atob(clean);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i) & 0xff;
    }
  } else {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const out = [];
    let buffer = 0;
    let bits = 0;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (ch === "=") break;
      const val = alphabet.indexOf(ch);
      if (val < 0) continue;
      buffer = (buffer << 6) | val;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((buffer >> bits) & 0xff);
      }
    }
    bytes = new Uint8Array(out);
  }
  let result = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      result += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      result += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      result += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      let cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      cp -= 0x10000;
      result += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return result;
}

function unescapeHTML(str) {
  return String(str || "")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseLRC(lrcText, transText) {
  const parseTimed = (raw) => {
    const map = new Map();
    const lines = [];
    let hasTime = false;
    for (const rawLine of unescapeHTML(raw).split(/\r?\n/)) {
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
        const fracStr = m[3] || "0";
        const ms =
          fracStr.length === 1
            ? Number(fracStr) * 100
            : fracStr.length === 2
              ? Number(fracStr) * 10
              : Number(fracStr);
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
    if (hasTime) {
      lines.sort((a, b) => a.timeMs - b.timeMs);
    }
    return { synced: hasTime, lines, map };
  };

  const main = parseTimed(lrcText);
  if (main.lines.length === 0) return null;
  if (transText) {
    const trans = parseTimed(transText);
    if (trans.synced) {
      for (const line of main.lines) {
        const tr = trans.map.get(line.timeMs);
        if (tr && tr !== "//") {
          line.translation = tr;
        }
      }
    }
  }
  return {
    synced: main.synced,
    source: "QQ 音乐",
    lines: main.lines,
  };
}

let storage;
let pendingQR;

function closeQR() {
  pendingQR = undefined;
  if (typeof qqMusicQR === "function") qqMusicQR("close");
}

async function loginRequest(comm, method, param) {
  const module = method === "GetSession" ? "music.getSession.session" : "music.login.LoginServer";
  const result = await postGateway({ comm, req: { module, method, param } });
  if (result.code !== 0 || result.req?.code !== 0 || !result.req.data) {
    throw new Error(`QQ 音乐扫码登录失败 (${method})`);
  }
  return result.req.data;
}

async function startQR() {
  if (typeof qqMusicQR !== "function") throw new Error("请更新 Mixyun 以使用 QQ 音乐 App 扫码登录");
  closeQR();
  const comm = { format: "json", ct: 11, cv: 14090008, v: 14090008, chid: "10003505", tmeAppID: "qqmusic", tmeLoginType: 2, qq: "0", authst: "" };
  const attempt = pendingQR = { comm, scanned: false };
  const { session } = await loginRequest(comm, "GetSession", { uid: "", vkey: 0, caller: 0 });
  if (!session?.uid || !session.sid) throw new Error("QQ 音乐登录会话获取失败");
  Object.assign(comm, { uid: session.uid, sid: session.sid });
  const { qrcodeID: key, qrcode } = await loginRequest({ ...comm, ct: 23, cv: 0 }, "CreateQRCode", {
    tmeAppID: comm.tmeAppID, ct: comm.ct, cv: comm.cv,
  });
  const png = String(qrcode || "").replace(/^data:image\/png;base64,/, "");
  if (!key || png.length > 43692 || !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(png)) {
    throw sourceError("INVALID_RESPONSE", "QQ 音乐二维码格式异常");
  }
  if (pendingQR !== attempt) throw new Error("二维码已更新");
  await qqMusicQR("start", key);
  if (pendingQR !== attempt) throw new Error("二维码已更新");
  attempt.key = key;
  return { key, png };
}

// WeChat IDs can be 19 digits. Preserve integer literals before JSON.parse
// rounds them. Match entire strings first so quoted text stays untouched.
function parseAccountJSON(text) {
  const tokens = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  return JSON.parse(text.replace(tokens, token => /^[1-9]\d{15,}$/.test(token) ? `"${token}"` : token));
}

function qrCredentials(payload) {
  let cookies;
  try { cookies = parseAccountJSON(payload)?.cookies; }
  catch { throw new Error("QQ 音乐授权格式异常"); }
  if (!cookies || typeof cookies !== "object" || Array.isArray(cookies)) throw new Error("QQ 音乐授权格式异常");
  const value = name => cookies[name]?.value ?? cookies[name];
  const raw = value("qqmusic_uin");
  if (raw == null || raw === "") throw new Error("QQ 音乐授权账号 ID 缺失");
  const musicid = accountID(raw);
  if (!musicid) throw new Error("QQ 音乐授权账号 ID 格式异常");
  const token = value("qqmusic_key");
  if (typeof token !== "string" || !token.trim()) throw new Error("QQ 音乐授权密钥缺失");
  return { musicid, token };
}

async function pollQR(key) {
  const attempt = pendingQR;
  if (!key || key !== attempt?.key) return { status: "expired" };
  const event = qqMusicQR("poll", key);
  if (event?.type === "scanned") attempt.scanned = true;
  if (event === undefined || event?.type === "scanned") {
    return attempt.scanned ? { status: "confirm", message: "请在 QQ 音乐 App 中确认登录" }
      : { status: "waiting", message: "请使用 QQ 音乐 App 扫码" };
  }
  if (event?.type !== "cookies") {
    closeQR();
    return { status: "expired", message: event?.type === "canceled" ? "已取消登录" : "二维码已失效，请刷新" };
  }
  const { musicid, token } = qrCredentials(event.payload);
  const data = await loginRequest({ ...attempt.comm, tmeLoginType: 6 }, "Login", { musicid, qrCodeID: key, token });
  const session = { uin: accountID(data.str_musicid || data.musicid), key: data.musickey || data.qm_keyst, euin: data.encryptUin };
  if (!validSession(session)) throw new Error("QQ 音乐账号验证失败：登录凭证无效");
  if (session.uin !== musicid) throw new Error("QQ 音乐账号验证失败：登录账号与扫码账号不一致");
  session.loginType = Number(data.loginType ?? data.tmeLoginType) === 1 || session.key.startsWith("W_X") ? 1 : 2;
  await profile(session, true);
  if (pendingQR !== attempt) return { status: "expired" };
  closeQR();
  clearLiked();
  clearPlaylists();
  await storage.set("session", JSON.stringify(session));
  return { status: "signedIn" };
}

function accountID(value) {
  if (Number.isSafeInteger(value)) value = String(value);
  return typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) ? value : "";
}

function validSession(session) {
  return session && typeof session.uin === "string" && !!accountID(session.uin) && typeof session.key === "string" && /^[^;\s]+$/.test(session.key);
}

async function currentSession() {
  const raw = await storage.get("session");
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    return validSession(session) ? session : null;
  } catch { return null; }
}

async function profile(session, signingIn = false) {
  if (!session) return { signedIn: false };
  const reject = reason => {
    if (signingIn) throw new Error(`QQ 音乐账号验证失败：${reason}`);
    return { signedIn: false };
  };
  const result = await postGateway({
    comm: { format: "json", tmeAppID: "qqmusic", qq: session.uin },
    req: { module: "music.UserInfo.userInfoServer", method: "GetLoginUserInfo", param: {} },
  }, session);
  const code = result.code !== 0 ? result.code : result.req?.code;
  if (code !== 0) return reject(`资料请求失败 (${Number.isSafeInteger(code) ? code : "未知状态"})`);
  const data = result.req.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return reject("资料不完整");
  // GetLoginUserInfo may return only info.nick and info.logo. The account ID
  // was bound to the QR by Login; check every ID the profile does supply.
  const nested = data.info ?? data.userInfo;
  const ids = [data, data.info, data.userInfo].flatMap(user => [user?.uin, user?.musicid, user?.str_musicid])
    .filter(id => id !== undefined);
  if (ids.some(id => accountID(id) !== session.uin)) return reject("资料账号不一致");
  const nick = nested?.nick || nested?.nickname;
  if (!ids.length && (typeof nick !== "string" || !nick.trim())) return reject("资料不完整");
  return { signedIn: true, id: session.uin, name: nick || data.nick || data.nickname || session.uin,
    avatar: nested?.logo || nested?.headurl || data.headurl || data.logo || "" };
}

async function gatewayRequest(module, method, param, session) {
  const result = await postGateway({ comm: { format: "json", tmeLoginType: 2 }, req: { module, method, param } }, session);
  if (result.code !== 0 || !result.req || result.req.code !== 0 || !result.req.data) {
    throw new Error(`QQ 音乐请求失败 (${method})`);
  }
  if (session) {
    const current = await currentSession();
    if (!current || current.uin !== session.uin || current.key !== session.key) throw new Error("QQ 音乐账号已切换");
  }
  return result.req.data;
}

async function playlists(session) {
  if (!session) return [];
  const data = await gatewayRequest("music.musicasset.PlaylistBaseRead", "GetPlaylistByUin", { uin: session.uin }, session);
  if (data.bFinish === false || data.bFinish === 0) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌单列表返回不完整");
  const lists = [];
  for (const item of data.v_playlist || []) {
    const tid = String(item.tid || item.dissid || item.id || "");
    const title = item.dirName || item.title || item.dissname || item.name;
    if (item.invalid || !title || !/^[1-9]\d*$/.test(tid)) continue;
    const cover = String(item.picUrl || item.picurl || item.bigpicUrl || item.albumPicUrl || "").replace(/^http:/, "https:");
    lists.push({
      id: `list.${session.uin}.${tid}`, title, mine: true, owner: item.nick || "",
      artwork: cover ? [{ url: cover, width: 300, height: 300 }] : [],
      trackCount: Number(item.songNum || item.songnum || item.song_cnt) || 0, tracks: [],
      dirid: Number(item.dirId || item.dirid) || 0,
    });
  }
  return lists;
}

async function playlistTarget(session, id) {
  const lists = await playlists(session);
  const liked = id === undefined;
  const list = lists.find((entry) => liked ? entry.dirid === 201 : entry.id === id);
  if (!list && !(liked && session.euin)) throw sourceError("NOT_FOUND", "QQ 音乐当前账号找不到该歌单");
  const target = list ? { disstid: Number(list.id.split(".")[2]), dirid: list.dirid }
    : { disstid: 0, dirid: 201, enc_host_uin: session.euin };
  return { list, target };
}

function playlistRows(session, target, offset, size) {
  return gatewayRequest("music.srfDissInfo.DissInfo", "CgiGetDiss", {
    ...target, song_begin: offset, song_num: size, tag: true, userinfo: true, orderlist: true,
  }, session);
}

// One on-demand view reuses the target resolved for this login. Credentials
// stay in the existing session store and are never part of the cursor.
let likedTarget;
let likedRevision = 0;

function clearLiked() {
  likedTarget = undefined;
  likedRevision++;
}

async function likedPage({ limit, cursor }) {
  const session = await currentSession();
  if (!session) throw sourceError("AUTH_REQUIRED", "请先登录 QQ 音乐");
  const revision = likedRevision;
  let target, offset = 0;
  if (cursor === undefined) {
    ({ target } = await playlistTarget(session));
    if (revision !== likedRevision) throw sourceError("UNAVAILABLE", "收藏已更新，请刷新");
  } else {
    const match = /^(\d+):([1-9]\d*)$/.exec(cursor);
    if (!match || !likedTarget || likedTarget.uin !== session.uin || Number(match[1]) !== revision || Number(match[2]) >= 5000) {
      throw sourceError("UNAVAILABLE", "收藏已更新，请刷新");
    }
    target = likedTarget.target;
    offset = Number(match[2]);
  }
  const size = Math.min(100, limit, 5000 - offset);
  const data = await playlistRows(session, target, offset, size);
  if (revision !== likedRevision) throw sourceError("UNAVAILABLE", "收藏已更新，请刷新");
  const rows = data.songlist;
  if (!Array.isArray(rows) || rows.length > size) throw sourceError("INVALID_RESPONSE", "QQ 音乐收藏分页异常");
  const tracks = toTracks(rows);
  const next = offset + rows.length;
  const more = next < 5000 && (Number(data.hasmore) || next < Number(data.total_song_num));
  if ((more || rows.length) && !tracks.length) throw sourceError("INVALID_RESPONSE", "QQ 音乐收藏分页异常");
  if (cursor === undefined) {
    likedTarget = more ? { target, uin: session.uin } : undefined;
    likedRevision++;
  }
  return more ? { tracks, nextCursor: `${likedRevision}:${next}` } : { tracks };
}

// Keep the verified target from the first page. Each read belongs to a
// specific playlist and login; the cursor contains only a serial and offset.
const playlistTargets = new Map();
let playlistSerial = 0;
let playlistSession = 0;

function clearPlaylists() {
  playlistTargets.clear();
  playlistSession++;
}

async function playlistPage(id, { limit, cursor }) {
  if (id.startsWith("artist.")) return artistPage(id, { limit, cursor });
  const revision = playlistSession;
  const session = await currentSession();
  if (!session) throw sourceError("AUTH_REQUIRED", "请先登录 QQ 音乐");
  let list, target, serial, offset = 0;
  if (cursor === undefined) {
    ({ list, target } = await playlistTarget(session, id));
    serial = ++playlistSerial;
  } else {
    const match = /^(\d+):([1-9]\d*)$/.exec(cursor);
    serial = match && Number(match[1]);
    const saved = playlistTargets.get(serial);
    if (!saved || saved.id !== id || saved.uin !== session.uin || Number(match[2]) >= 5000) {
      throw sourceError("UNAVAILABLE", "请刷新歌单");
    }
    target = saved.target;
    offset = Number(match[2]);
  }
  if (revision !== playlistSession) throw sourceError("UNAVAILABLE", "请刷新歌单");
  const size = Math.min(limit, 100, 5000 - offset);
  const data = await playlistRows(session, target, offset, size);
  if (revision !== playlistSession) throw sourceError("UNAVAILABLE", "请刷新歌单");
  const rows = data.songlist;
  if (!Array.isArray(rows) || rows.length > size) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌单分页异常");
  const tracks = toTracks(rows, true);
  const next = offset + rows.length;
  const total = Number(data.total_song_num) || 0;
  const more = next < 5000 && (Number(data.hasmore) || next < total);
  if ((more || rows.length) && !tracks.length) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌单分页异常");
  if (list && total) list.trackCount = total;
  if (!more) return { ...list, tracks };
  playlistTargets.delete(serial);
  playlistTargets.set(serial, { id, target, uin: session.uin });
  if (playlistTargets.size > 8) playlistTargets.delete(playlistTargets.keys().next().value);
  return { ...list, tracks, nextCursor: `${serial}:${next}` };
}

async function openPlaylist(id) {
  if (id?.startsWith("artist.")) {
    const list = await artistPage(id, { limit: 100 });
    let cursor = list.nextCursor;
    delete list.nextCursor;
    for (let page = 1; cursor && page < 50; page++) {
      const part = await artistPage(id, { limit: 100, cursor });
      list.tracks.push(...part.tracks);
      cursor = part.nextCursor;
    }
    if (cursor) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌手作品分页不完整");
    return list;
  }
  const revision = playlistSession;
  const session = await currentSession();
  const liked = id === undefined;
  if (!session) {
    if (liked) return [];
    throw sourceError("AUTH_REQUIRED", "请先登录 QQ 音乐");
  }
  const { list, target } = await playlistTarget(session, id);
  const songs = [];
  let total = 0;
  for (let page = 0; page < 50 && songs.length < 5000; page++) {
    if (revision !== playlistSession) throw sourceError("UNAVAILABLE", "请刷新 QQ 音乐歌单");
    const size = Math.min(100, 5000 - songs.length);
    const data = await playlistRows(session, target, songs.length, size);
    if (revision !== playlistSession) throw sourceError("UNAVAILABLE", "请刷新 QQ 音乐歌单");
    const rows = data.songlist;
    total = Number(data.total_song_num) || 0;
    if (!Array.isArray(rows) || rows.length > size || (!rows.length && (Number(data.hasmore) || songs.length < total))) {
      throw sourceError("INVALID_RESPONSE", "QQ 音乐歌单分页异常");
    }
    songs.push(...rows);
    if (!Number(data.hasmore) && songs.length >= total) break;
    if (page === 49 && songs.length < 5000) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌单分页不完整");
  }
  const tracks = toTracks(songs, !liked);
  if (songs.length && !tracks.length) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌单歌曲无效");
  return liked ? tracks : { ...list, tracks, trackCount: total || tracks.length };
}

function sourceError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function postGateway(body, session) {
  const headers = {};
  if (session) {
    Object.assign(body.comm, { uin: session.uin, authst: session.key, tmeLoginType: session.loginType === 1 ? 1 : 2 });
    headers.Cookie = `uin=${session.uin}; qqmusic_uin=${session.uin}; qqmusic_key=${session.key}`;
  }
  const method = body.req?.method;
  let encoded = JSON.stringify(body);
  // Login expects a JSON integer. Only unquote the validated decimal ID.
  if (method === "Login") encoded = encoded.replace(/"musicid":"([1-9]\d{0,18})"/, '"musicid":$1');
  const res = await fetch(GATEWAY_URL, {
    method: "POST",
    redirect: "manual",
    headers: {
      ...headers,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      Referer: QQ_REFERER,
    },
    body: encoded,
  });
  if (!res.ok) {
    const code = res.status === 429 ? "RATE_LIMITED"
      : res.status === 401 ? (session ? "AUTH_EXPIRED" : "AUTH_REQUIRED")
      : res.status === 403 ? "PERMISSION_DENIED" : "UNAVAILABLE";
    throw sourceError(code, `QQ 音乐网关请求失败 (HTTP ${res.status})`);
  }
  try {
    const data = method === "Login" || method === "GetLoginUserInfo"
      ? parseAccountJSON(await res.text()) : await res.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw sourceError("INVALID_RESPONSE", "QQ 音乐网关返回了无法解析的响应");
  }
}

function releaseYear(date) {
  const match = /^([1-9]\d{3})-/.exec(date || "");
  return match ? Number(match[1]) : undefined;
}

async function metadataBatch(ids) {
  const mids = [...new Set(ids.filter(validMID))].slice(0, 5);
  if (!mids.length) return [];
  const body = { comm: { uin: 0, format: "json" } };
  mids.forEach((mid, i) => {
    body[`req_${i}`] = {
      module: "music.pf_song_detail_svr",
      method: "get_song_detail_yqq",
      param: { song_mid: mid },
    };
  });
  const response = await postGateway(body);
  if (response.code !== 0) throw new Error("QQ 音乐歌曲详情请求失败");
  const rows = [];
  mids.forEach((id, i) => {
    const row = response[`req_${i}`];
    const song = row?.data?.track_info;
    if (row?.code !== 0 || song?.mid !== id) return;
    const info = row.data.info;
    rows.push({
      id,
      genres: (info?.genre?.content || []).map((g) => g.value).filter(Boolean),
      language: info?.lan?.content?.[0]?.value,
      releaseYear: releaseYear(song.time_public),
    });
  });
  return rows;
}

async function numericSongID(mid) {
  // The reader uses a numeric song ID. Only use a detail row for this MID.
  const detail = await gatewayRequest("music.pf_song_detail_svr", "get_song_detail_yqq", { song_mid: mid });
  const song = detail.track_info;
  if (song?.mid !== mid || !/^[1-9]\d{0,19}$/.test(String(song.id)) ||
      (typeof song.id !== "string" && !Number.isSafeInteger(song.id))) {
    throw sourceError("INVALID_RESPONSE", "无法确认 QQ 音乐歌曲 ID");
  }
  return song.id;
}

// Only the private feed needs a session. Similar songs use public metadata.
async function home() {
  const session = await currentSession();
  if (!session) return [];
  const data = await gatewayRequest("music.radioProxy.MbTrackRadioSvr", "get_radio_track", {
    id: 99, num: 5, from: 0, scene: 0, song_ids: [],
  }, session);
  if (!Array.isArray(data.tracks)) throw sourceError("INVALID_RESPONSE", "QQ 音乐推荐格式异常");
  const tracks = toTracks(data.tracks.map(row => row?.track || row?.songInfo || row)).slice(0, 40);
  if (data.tracks.length && !tracks.length) throw sourceError("INVALID_RESPONSE", "QQ 音乐推荐歌曲无效");
  return tracks.length ? [{ key: "for-you", title: "猜你喜欢", tracks }] : [];
}

async function radio(track) {
  const mid = String(track?.id || "").split(":").pop();
  if (!validMID(mid)) throw sourceError("NOT_FOUND", "无效的 QQ 音乐曲目 MID");
  const songid = Number(await numericSongID(mid));
  if (!Number.isSafeInteger(songid)) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌曲 ID 越界");
  const data = await gatewayRequest("music.recommend.TrackRelationServer", "GetSimilarSongs", { songid });
  if (data.retcode || !Array.isArray(data.vecSong)) throw sourceError("INVALID_RESPONSE", "QQ 音乐相似歌曲格式异常");
  return toTracks(data.vecSong.map(row => row?.track || row?.songInfo || row)).filter(song => song.id !== mid).slice(0, 50);
}

async function comments(mid, { limit, cursor }) {
  if (!validMID(mid)) throw sourceError("NOT_FOUND", "无效的 QQ 音乐曲目 MID");
  let page = 0, seq = "";
  if (cursor !== undefined) {
    const match = /^(\d+):(.*)$/.exec(cursor);
    if (!match || !Number.isSafeInteger(Number(match[1]))) throw sourceError("INVALID_RESPONSE", "评论分页参数异常");
    page = Number(match[1]);
    seq = match[2];
  }
  const songID = await numericSongID(mid);
  const result = await gatewayRequest("music.globalComment.CommentRead", "GetNewCommentList", {
    BizType: 1, BizId: String(songID), PageNum: page, PageSize: limit,
    LastCommentSeqNo: seq, HashTagID: "", PicEnable: 0, AudioEnable: 0, SelfSeeEnable: 0,
  });
  const list = result.CommentList;
  if (!Array.isArray(list?.Comments)) throw sourceError("INVALID_RESPONSE", "QQ 音乐评论格式异常");
  const rows = list.Comments.slice(0, limit);
  const items = [];
  for (const row of rows) {
    if (!row?.CmId || (typeof row.CmId !== "string" && !Number.isSafeInteger(row.CmId)) ||
        typeof row.Content !== "string" || !row.Content.trim()) continue;
    items.push({
      id: String(row.CmId), author: String(row.Nick ?? ""), text: row.Content,
      timeMs: Number.isSafeInteger(row.PubTime) ? row.PubTime * 1000 : 0,
      likes: Number.isSafeInteger(row.PraiseNum) ? row.PraiseNum : 0,
    });
  }
  // Public responses can set HasMore while every SeqNo is empty. In that
  // case PageNum alone advances the reader.
  const raw = rows[rows.length - 1]?.SeqNo ?? "";
  const last = Number.isSafeInteger(raw) ? String(raw) : raw;
  if (Number(list.HasMore) === 1 && items.length && typeof last === "string" && last.length <= 480 && !/[\r\n\0]/.test(last) && (!last || last !== seq)) {
    return { items, nextCursor: `${page + 1}:${last}` };
  }
  return { items };
}

async function searchQQMusic(query, options) {
  const limit = Math.min(options?.limit ?? 25, 25);
  const page = Number(options?.cursor ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1) {
    throw sourceError("INVALID_RESPONSE", "QQ 音乐搜索分页参数异常");
  }
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await postGateway({
    comm: { ct: "11", cv: "1003006", uin: "0" },
    req: {
      module: "music.search.SearchCgiService",
      method: "DoSearchForQQMusicMobile",
      param: {
        query: q,
        num_per_page: limit,
        page_num: page,
        search_type: 0,
      },
    },
  });
  if (data.code == null || (Number(data.code) === 0 && data.req?.code == null)) {
    throw sourceError("INVALID_RESPONSE", "QQ 音乐搜索响应格式异常");
  }
  if (Number(data.code) !== 0 || Number(data.req.code) !== 0) {
    throw new Error("QQ 音乐搜索被拒绝或返回异常");
  }
  const items =
    data.req.data && data.req.data.body && Array.isArray(data.req.data.body.item_song)
      ? data.req.data.body.item_song
      : [];
  const tracks = toTracks(items);
  if (!options) return tracks;
  const total = data.req.data?.meta?.sum;
  const more = total != null ? page * limit < Number(total) : items.length === limit;
  return more && tracks.length ? { tracks, nextCursor: String(page + 1) } : { tracks };
}

function artistRefs(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(row => {
    const name = String(row?.name || "").trim();
    return validMID(row?.mid) ? { id: row.mid, name } : { name };
  }).filter(ref => ref.name);
}

function albumSummary(row, artists) {
  if (!validMID(row?.albumMid) || !row.albumName) return null;
  const year = releaseYear(row.publishDate);
  return {
    id: row.albumMid, title: row.albumName, artists,
    kind: /single|单曲/i.test(row.albumType) ? "single" : /\bEP\b/i.test(row.albumType) ? "ep" : "album",
    artwork: artworkForAlbumPMID(row.pmid || row.albumMid),
    ...(year ? { year: String(year) } : {}),
    trackCount: Number(row.totalNum) || 0, tracks: [],
  };
}

async function openAlbum(id) {
  if (!validMID(id)) throw sourceError("NOT_FOUND", "无效的 QQ 音乐专辑 MID");
  const info = await gatewayRequest("music.musichallAlbum.AlbumInfoServer", "GetAlbumDetail", { albumMId: id });
  const album = albumSummary(info.basicInfo, artistRefs(info.singer?.singerList));
  if (album?.id !== id) throw sourceError("INVALID_RESPONSE", "QQ 音乐专辑不匹配");
  // Some responses cap num server-side; advance by the actual row count.
  for (let begin = 0, page = 0; begin < 500 && page < 20; page++) {
    const data = await gatewayRequest("music.musichallAlbum.AlbumSongList", "GetAlbumSongList", {
      albumMid: id, begin, num: Math.min(100, 500 - begin),
    });
    if (data.albumMid !== id || !Array.isArray(data.songList) || (data.curBegin != null && Number(data.curBegin) !== begin)) {
      throw sourceError("INVALID_RESPONSE", "QQ 音乐专辑曲目不匹配");
    }
    const rows = data.songList.map(row => row?.songInfo);
    const tracks = toTracks(rows, true);
    if (!tracks.length && (rows.length || begin < Number(data.totalNum))) throw sourceError("INVALID_RESPONSE", "QQ 音乐专辑曲目不完整");
    album.tracks.push(...tracks.slice(0, 500 - begin));
    begin += rows.length;
    album.trackCount = Number(data.totalNum) || begin;
    if (begin >= album.trackCount) break;
  }
  return album;
}

async function singerSongs(mid, begin) {
  const data = await gatewayRequest("musichall.song_list_server", "GetSingerSongList", {
    singerMid: mid, order: 1, number: 30, begin,
  });
  if (data.singerMid !== mid || !Array.isArray(data.songList)) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌手歌曲不匹配");
  return data;
}

async function singerAlbums(mid, ref) {
  const albums = new Map();
  for (let begin = 0, page = 0; page < 4; page++) {
    const data = await gatewayRequest("music.musichallAlbum.AlbumListServer", "GetAlbumList", {
      singerMid: mid, order: 0, number: 30, begin,
    }).catch(() => null);
    if (data?.singerMid !== mid || !Array.isArray(data.albumList)) break;
    const before = albums.size;
    for (const row of data.albumList) {
      const album = albumSummary(row, [ref]);
      if (album) albums.set(album.id, album);
    }
    begin += data.albumList.length;
    if (albums.size === before || !(begin < Number(data.total))) break;
  }
  return [...albums.values()];
}

async function openArtist(id) {
  if (!validMID(id)) throw sourceError("NOT_FOUND", "无效的 QQ 音乐歌手 MID");
  const detail = await gatewayRequest("music.musichallSinger.SingerInfoInter", "GetSingerDetail", {
    singer_mids: [id], ex_singer: 1, wiki_singer: 0,
  });
  const row = detail.singer_list?.find(s => s?.basic_info?.singer_mid === id);
  const name = row?.basic_info?.name;
  if (!name) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌手不匹配");
  const [songs, albums] = await Promise.all([singerSongs(id, 0).catch(() => null), singerAlbums(id, { id, name })]);
  return {
    id, name, description: String(row.ex_info?.desc || ""),
    artwork: [{ url: `https://y.gtimg.cn/music/photo_new/T001R300x300M000${id}.jpg`, width: 300, height: 300 }],
    songsId: "artist." + id,
    topTracks: toTracks((songs?.songList || []).map(s => s?.songInfo)).slice(0, 50),
    albums: albums.filter(a => a.kind === "album").slice(0, 100),
    singles: albums.filter(a => a.kind !== "album").slice(0, 100), related: [],
  };
}

async function artistPage(id, { limit, cursor }) {
  const mid = id.slice(7);
  let offset = Number(cursor ?? 0);
  if (!validMID(mid) || !Number.isSafeInteger(offset) || offset < 0 || offset >= 5000 || !Number.isInteger(limit) || limit < 1) {
    throw sourceError("INVALID_RESPONSE", "QQ 音乐歌手分页参数异常");
  }
  limit = Math.min(100, limit);
  const tracks = [];
  let total, more;
  // The gateway may return 30 rows regardless of the requested number.
  // Keep the raw offset, even when a host requests fewer than 30 tracks.
  for (let page = 0; page < 4; page++) {
    const data = await singerSongs(mid, offset);
    const rows = data.songList.slice(0, Math.min(limit - tracks.length, 5000 - offset));
    total = Number(data.totalNum) || 0;
    const part = toTracks(rows.map(row => row?.songInfo));
    if (!part.length && (rows.length || offset < total)) throw sourceError("INVALID_RESPONSE", "QQ 音乐歌手作品不完整");
    tracks.push(...part);
    offset += rows.length;
    more = offset < total && offset < 5000;
    if (!more || tracks.length >= limit) break;
  }
  const name = tracks.flatMap(t => t.artists).find(a => a.id === mid)?.name;
  const result = cursor ? { tracks } : { id, title: name ? name + " · 全部歌曲" : "全部歌曲", trackCount: total, tracks };
  if (more) result.nextCursor = String(offset);
  return result;
}

function toTracks(items, keepRepeats = false) {
  const seen = new Set();
  const tracks = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const mid = String(item.mid || "").trim();
    const title = String(item.name || item.title || "").trim();
    if (!validMID(mid) || !title || (!keepRepeats && seen.has(mid))) continue;
    seen.add(mid);
    const artists = artistRefs(item.singer);
    const albumName = item.album && item.album.name ? String(item.album.name).trim() : "";
    const albumPMID = item.album?.pmid || item.album?.mid;
    const durSec = Number(item.interval) || 0;
    const track = {
      id: mid,
      title,
      artists,
      durationMs: durSec > 0 ? Math.round(durSec * 1000) : 0,
      artwork: artworkForAlbumPMID(albumPMID),
    };
    if (typeof item.isrc === "string" && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(item.isrc)) track.isrc = item.isrc.toUpperCase();
    if (releaseYear(item.time_public)) track.releaseYear = releaseYear(item.time_public);
    if (albumName) {
      track.album = validMID(item.album.mid) ? { id: item.album.mid, name: albumName } : { name: albumName };
    }
    tracks.push(track);
  }
  return tracks;
}

function buildAudioURL(sipList, purl) {
  const pathPart = String(purl || "").trim();
  if (!pathPart) return "";
  if (pathPart.startsWith("https://")) return pathPart;
  if (pathPart.startsWith("http://")) return "https://" + pathPart.slice(7);
  const sips = Array.isArray(sipList) ? sipList : [];
  let base = "";
  for (const s of sips) {
    const str = String(s || "").trim();
    if (str.startsWith("https://")) {
      base = str;
      break;
    }
  }
  if (!base) {
    for (const s of sips) {
      const str = String(s || "").trim();
      if (str.startsWith("http://")) {
        base = "https://" + str.slice(7);
        break;
      }
    }
  }
  if (!base) base = "https://ws.stream.qqmusic.qq.com/";
  if (!base.endsWith("/")) base += "/";
  return base + pathPart.replace(/^\/+/, "");
}

function isTrial(info) {
  return Boolean(Number(info?.is_trial) === 1 || /^\/?RS/i.test(info?.purl || ""));
}

async function availabilityBatch(ids) {
  const mids = [...new Set(ids.filter(validMID))].slice(0, 60);
  if (!mids.length) return [];
  const session = await currentSession();
  const response = await postGateway({
    comm: { uin: 0, format: "json" },
    req_1: {
      module: "vkey.GetVkeyServer", method: "CgiGetVkey",
      param: {
        guid: "10000", songmid: mids, songtype: mids.map(() => 0),
        uin: session?.uin || "0", loginflag: session ? 1 : 0, platform: "20",
      },
    },
  }, session);
  const data = response?.req_1?.data;
  const result = [];
  for (const info of data?.midurlinfo || []) {
    const id = info?.songmid;
    if (!mids.includes(id)) continue;
    let state = "unknown";
    if (isTrial(info)) state = "preview";
    else if (buildAudioURL(data.sip, info.purl)) state = "playable";
    else if (Number(info.result) === 104003) state = "restricted";
    result.push({ id, state });
  }
  return result;
}

async function resolveOnce(mid, filename, session) {
  const param = {
    guid: "10000",
    songmid: [mid],
    songtype: [0],
    uin: session ? session.uin : "0",
    loginflag: session ? 1 : 0,
    platform: "20",
  };
  if (filename) {
    param.filename = [filename];
  }
  const data = await postGateway({
    comm: { uin: 0, format: "json" },
    req_0: {
      module: "music.pf_song_detail_svr",
      method: "get_song_detail_yqq",
      param: { song_mid: mid },
    },
    req_1: {
      module: "vkey.GetVkeyServer",
      method: "CgiGetVkey",
      param,
    },
  }, session);
  const detail = data && data.req_0 && data.req_0.data && data.req_0.data.track_info;
  const vkeyData = data && data.req_1 && data.req_1.data;
  const infoList = vkeyData && Array.isArray(vkeyData.midurlinfo) ? vkeyData.midurlinfo : [];
  if (detail?.mid && detail.mid !== mid) throw sourceError("INVALID_RESPONSE", "QQ 音乐播放曲目不匹配");
  const info = infoList.find(row => row?.songmid === mid) || infoList[0] || {};
  const url = isTrial(info) || (info.songmid && info.songmid !== mid) ? "" : buildAudioURL(vkeyData && vkeyData.sip, info.purl);
  return {
    url,
    title: detail && (detail.name || detail.title) ? String(detail.name || detail.title).trim() : "",
    durationMs: detail && Number(detail.interval) > 0 ? Math.round(Number(detail.interval) * 1000) : 0,
  };
}

function qualityOf(url) {
  const path = url.split(/[?#]/)[0].split("/").pop();
  if (/^M800[A-Za-z0-9]+\.mp3$/i.test(path)) return { tier: "high" };
  if (/^(?:M500[A-Za-z0-9]+\.mp3|C400[A-Za-z0-9]+\.m4a)$/i.test(path)) return { tier: "standard" };
}

async function resolveQQMusic(track, options) {
  const idStr = String((track && track.id) || "");
  const parts = idStr.split(":");
  const mid = parts[parts.length - 1];
  if (!validMID(mid)) {
    throw new Error("无效的 QQ 音乐曲目 MID");
  }
  const saver = options && options.quality === "saver";
  const candidates = saver
    ? [`C400${mid}.m4a`, `M500${mid}.mp3`, ""]
    : [`M800${mid}.mp3`, `C400${mid}.m4a`, `M500${mid}.mp3`, ""];

  const session = await currentSession();
  let found = null;
  for (const filename of candidates) {
    const res = await resolveOnce(mid, filename, session);
    if (res.url) {
      found = res;
      break;
    }
  }
  if (!found || !found.url) {
    throw sourceError("UNAVAILABLE", "QQ 音乐暂无可播放的完整音频（可能需要付费或登录）");
  }
  return {
    url: found.url,
    // Report only the variant actually returned by the gateway, since it
    // can differ from the filename we asked for.
    qualityReport: qualityOf(found.url),
    mimeType: mimeForURL(found.url),
    headers: { Referer: QQ_REFERER },
    trackId: idStr,
    title: found.title || (track && track.title) || undefined,
    durationMs: found.durationMs > 0 ? found.durationMs : undefined,
  };
}

async function fetchLyricsByMID(mid) {
  if (!validMID(mid)) return null;
  const data = await postGateway({
    comm: { uin: 0, format: "json", ct: 11, cv: "1003006" },
    req_0: {
      module: "music.musichallSong.PlayLyricInfo",
      method: "GetPlayLyricInfo",
      param: {
        songMID: mid,
        songID: 0,
        crypt: 0,
        lrc_txt: 0,
        qrc: 0,
        trans: 1,
        roma: 0,
        format: "json",
      },
    },
  });
  const req = data && data.req_0;
  if (!req || Number(req.code) !== 0 || !req.data) return null;
  const lyricB64 = String(req.data.lyric || "").trim();
  if (!lyricB64) return null;
  const lrc = decodeBase64UTF8(lyricB64);
  const trans = req.data.trans ? decodeBase64UTF8(req.data.trans) : "";
  return parseLRC(lrc, trans);
}

export default function activate(api) {
  storage = api.storage;
  clearLiked();
  clearPlaylists();
  const offSource = api.sources.register({
    id: "qqmusic",
    name: "QQ 音乐",
    hosts: ["*.qq.com", "*.gtimg.cn"],
    selectQuality: true,
    auth: {
      status: async () => profile(await currentSession()),
      signOut: () => {
        closeQR();
        clearLiked();
        clearPlaylists();
        return storage.delete("session");
      },
      qr: { start: startQR, poll: pollQR },
    },
    library: { playlists: async () => playlists(await currentSession()), liked: () => openPlaylist(), likedPage },
    home,
    radio,
    album: openAlbum,
    artist: openArtist,
    playlist: openPlaylist,
    playlistPage,
    comments,
    search: searchQQMusic,
    metadataBatch,
    availabilityBatch,
    resolve: resolveQQMusic,
    async lyrics(track) {
      const idStr = String((track && track.id) || "");
      const parts = idStr.split(":");
      return fetchLyricsByMID(parts[parts.length - 1]);
    },
  });

  const offLyricsProvider = api.lyrics.registerProvider({
    id: "qqmusic",
    name: "QQ 音乐",
    async query(track, q) {
      const own = /^pl:qqmusic\/qqmusic:([A-Za-z0-9]{14})$/.exec(track && track.id);
      if (own) return fetchLyricsByMID(own[1]);
      const keyword = [q && q.title, q && q.artist].filter(Boolean).join(" ").trim();
      if (!keyword) return null;
      // QQ search can be unavailable even when its lyrics endpoint works.
      // Bound the index to 256 slots and verify the full recording on a hit.
      const fingerprint = api.crypto.sha256(JSON.stringify([
        "recording-v2", track && track.id, q.title, q.artist, q.album, q.durationMs,
        ...(q.parsedTitle ? [q.rankSongs ? "ranked" : "parsed"] : []),
      ]));
      const slot = "lyrics-mid-" + fingerprint.slice(0, 2);
      const cached = await api.storage.get(slot);
      if (cached && cached.startsWith(fingerprint + ":")) {
        const lyrics = await fetchLyricsByMID(cached.slice(fingerprint.length + 1));
        if (lyrics) return lyrics;
      }
      const songs = await searchQQMusic(keyword);
      let selected;
      if (q.rankSongs) {
        selected = songs[q.rankSongs(songs)[0]];
        if (!selected && q.artist) {
          const more = await searchQQMusic(q.title);
          selected = more[q.rankSongs(more)[0]];
        }
      } else {
        const key = text => String(text || "").toLowerCase().replace(/[\s《》「」!！,.，。?？'’]+/g, "");
        const matches = songs.filter(song => key(song.title) === key(q.title) &&
          (!q.artist || song.artists.some(a => key(a.name) === key(q.artist))) &&
          (!q.durationMs || (song.durationMs > 0 && Math.abs(song.durationMs - q.durationMs) <= 10000)));
        if (!matches.length) return null;
        if (q.durationMs) matches.sort((a, b) => Math.abs(a.durationMs - q.durationMs) - Math.abs(b.durationMs - q.durationMs));
        selected = matches[0];
      }
      if (!selected) return null;
      const mid = selected.id;
      const lyrics = await fetchLyricsByMID(mid);
      if (lyrics) {
        try {
          await api.storage.set(slot, fingerprint + ":" + mid);
        } catch {
          // A full plugin store must not discard the lyrics we already have.
        }
      }
      return lyrics;
    },
  });

  return () => {
    offLyricsProvider();
    clearLiked();
    clearPlaylists();
    offSource();
  };
}
