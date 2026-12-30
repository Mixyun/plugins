const API_BASE = "https://api.bilibili.com/x/";
const SITE_URL = "https://www.bilibili.com/";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const BV_RE = /^BV[0-9A-Za-z]{10}$/;

function splitBiliID(raw) {
  const s = String(raw || "").trim();
  const dot = s.indexOf(".");
  if (dot < 0) {
    return BV_RE.test(s) ? { bvid: s, cid: 0 } : null;
  }
  const bvid = s.slice(0, dot);
  const cidStr = s.slice(dot + 1);
  if (!BV_RE.test(bvid) || !/^[1-9][0-9]*$/.test(cidStr)) return null;
  return Number.isSafeInteger(Number(cidStr)) ? { bvid, cid: Number(cidStr) } : null;
}

function stripHighlight(title) {
  return String(title || "")
    .replace(/<\/?em(?: class="keyword")?>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function parseDurationText(text) {
  const parts = String(text || "").trim().split(":");
  if (parts.length === 0) return 0;
  let seconds = 0;
  for (let i = 0; i < parts.length; i++) {
    const n = Number(parts[i]);
    if (!Number.isFinite(n) || n < 0 || (i > 0 && n >= 60)) return 0;
    seconds = seconds * 60 + Math.floor(n);
  }
  return seconds * 1000;
}

function normalizeArtwork(pic) {
  let u = String(pic || "").trim();
  // This is the literal spelling of Bilibili's placeholder filename.
  if (!u || /\/viedeo_material_default\.png(?:[?@]|$)/.test(u)) return [];
  if (u.startsWith("//")) u = "https:" + u;
  else if (u.startsWith("http://")) u = "https://" + u.slice(7);
  if (!u.startsWith("https://")) return [];
  return [{ url: u, width: 640, height: 400 }];
}

const QR_BASE = "https://passport.bilibili.com/x/passport-login/web/qrcode/";
let storage;

async function requestJSON(url, session) {
  const headers = { "User-Agent": USER_AGENT, Referer: SITE_URL, Accept: "application/json" };
  if (session) headers.Cookie = "SESSDATA=" + session;
  const res = await fetch(url, { headers, redirect: "manual" });
  if (!res.ok) {
    const code = [412, 429].includes(res.status) ? "RATE_LIMITED" : res.status === 403 ? "PERMISSION_DENIED" : "UNAVAILABLE";
    throw sourceError(code, "哔哩哔哩接口请求失败 (HTTP " + res.status + ")");
  }
  const payload = await res.json().catch(() => { throw sourceError("INVALID_RESPONSE", "哔哩哔哩响应格式异常"); });
  if (!payload || payload.code !== 0) {
    if (payload && payload.code === -101 && url === API_BASE + "web-interface/nav") return { data: { isLogin: false } };
    const code = ({ "-101": "AUTH_EXPIRED", "-412": "RATE_LIMITED", "-352": "RATE_LIMITED", "-404": "NOT_FOUND", "-403": "PERMISSION_DENIED" })[payload?.code];
    throw sourceError(code || "UNAVAILABLE", "哔哩哔哩接口返回异常");
  }
  return { data: payload.data, headers: res.headers };
}

async function apiGet(path, params) {
  const qs = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  const session = await storage.get("session");
  const { data } = await requestJSON(`${API_BASE}${path}?${qs}`, session);
  return data;
}

async function profile(session) {
  if (!session) return { signedIn: false };
  const { data } = await requestJSON(API_BASE + "web-interface/nav", session);
  if (!data.isLogin) return { signedIn: false };
  return {
    signedIn: true,
    id: String(data.mid),
    name: data.uname || "",
    avatar: String(data.face || "").replace(/^http:/, "https:"),
  };
}

async function account() {
  return profile(await storage.get("session"));
}

// Bilibili puts followed UGC seasons (21) and other people's folders (11)
// in one list. Their IDs can overlap with each other and with our folders.
function folderSummary(folder, me, kind) {
  const mine = kind === "fav";
  const label = kind === "follow" ? "我追的合集" : "我追的收藏夹";
  return {
    id: `${kind}.${me.id}.${folder.id}`,
    title: stripHighlight(folder.title),
    owner: mine ? me.name : [label, folder.upper?.name].filter(Boolean).join(" · "),
    mine,
    saved: !mine,
    artwork: normalizeArtwork(folder.cover),
    trackCount: Number(folder.media_count) || 0,
    tracks: [],
  };
}

function sourceError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function favoriteOwner(id) {
  const session = await storage.get("session");
  const me = await profile(session);
  if (!me.signedIn && id === undefined) return {};
  const match = /^(fav|follow|saved)\.([1-9]\d*)\.([1-9]\d*)$/.exec(id);
  if (!me.signedIn || (id !== undefined && (!match || match[2] !== me.id))) {
    throw sourceError(me.signedIn ? "PERMISSION_DENIED" : "AUTH_REQUIRED", "请使用收藏夹或合集所属的哔哩哔哩账号登录");
  }
  await checkLogin(session);
  return { session, me, kind: match?.[1], folder: match?.[3] };
}

async function checkLogin(session) {
  if (session !== await storage.get("session")) throw sourceError("UNAVAILABLE", "哔哩哔哩账号已切换");
}

async function folders() {
  const revision = loginRevision;
  const { session, me } = await favoriteOwner();
  if (!me) return [];
  const created = await folderList(session, me, false);
  let followed = [];
  try {
    if (created.length < 1000) followed = await folderList(session, me, true);
  } catch (err) {
    // A temporary failure of the subscription endpoint must not hide
    // existing folders. Never turn an expired login into a partial success.
    if (!created.length || err.code === "AUTH_EXPIRED") throw err;
  }
  const lists = created.concat(followed).slice(0, 1000);
  // A season can return all its videos at once. Only probe a few missing
  // covers, after deduplication, and never walk continuation pages here.
  const missing = lists.filter(p => p.id.startsWith("follow.") && p.trackCount > 0 && !p.artwork.length);
  for (const item of missing.slice(0, 3)) {
    await checkLogin(session);
    const folder = item.id.split(".")[2];
    try {
      const { header } = await readFavoriteBatch({ session, me, folder, kind: "follow" }, undefined, 100, 1);
      item.artwork = header.artwork;
    } catch (err) {
      if (err.code === "AUTH_EXPIRED") throw err;
      if (err.code === "RATE_LIMITED") break;
    }
  }
  await checkLogin(session);
  if (revision !== loginRevision) throw sourceError("UNAVAILABLE", "哔哩哔哩账号已切换");
  return lists;
}

async function folderList(session, me, collected) {
  const path = collected ? `collected/list?up_mid=${me.id}&platform=web` : `created/list?up_mid=${me.id}&type=2`;
  const items = new Map();
  const seen = new Set();
  let repeats = 0;
  for (let page = 1; page <= 50; page++) {
    const { data } = await requestJSON(`${API_BASE}v3/fav/folder/${path}&ps=20&pn=${page}`, session);
    await checkLogin(session);
    if (!data || (data.list != null && !Array.isArray(data.list))) throw sourceError("INVALID_RESPONSE", "哔哩哔哩收藏列表异常");
    const before = seen.size;
    for (const entry of data.list || []) {
      if (!entry || !/^[1-9]\d*$/.test(entry.id)) continue;
      seen.add(`${entry.type}.${entry.id}`);
      if (collected && (entry.state || ![11, 21].includes(entry.type) || !stripHighlight(entry.title))) continue;
      const kind = !collected ? "fav" : entry.type === 21 ? "follow" : "saved";
      const summary = folderSummary(entry, me, kind);
      const previous = items.get(summary.id);
      if (!previous) items.set(summary.id, summary);
      else if (!previous.artwork.length) previous.artwork = summary.artwork;
    }
    if (!data.has_more) return [...items.values()];
    repeats = seen.size === before ? repeats + 1 : 0;
    if (repeats >= 2) break;
  }
  throw sourceError("INVALID_RESPONSE", "哔哩哔哩收藏夹分页异常");
}

// Folders return pages of 20. Seasons can return the whole collection in
// one response, without has_more or a type on the videos. Keep no cookies.
// Mutate a copy so retrying a failed continuation starts at the same page.
async function readFavoriteBatch({ session, me, folder, kind }, state, limit, maxCalls = 5) {
  const season = kind === "follow";
  const path = season ? `space/fav/season/list?season_id=${folder}` : `v3/fav/resource/list?media_id=${folder}&order=mtime`;
  const seen = new Set(state?.seen);
  const pending = state?.pending.slice() || [];
  let page = state?.page || 1, more = state?.more ?? true;
  let header;
  for (let calls = 0; more && pending.length < limit && calls < maxCalls; calls++) {
    const url = `${API_BASE}${path}&platform=web&ps=20&pn=${page}`;
    const { data } = await requestJSON(url, session);
    await checkLogin(session);
    const info = data?.info;
    if (String(info?.id) !== folder || (kind === "fav" && info.upper && String(info.upper.mid) !== me.id)) {
      throw sourceError("INVALID_RESPONSE", "哔哩哔哩收藏夹或合集信息不匹配");
    }
    header ??= folderSummary(info, me, kind);
    const videos = data.medias ?? [];
    if (!Array.isArray(videos) || (!season && videos.length > 20) || (data.medias == null && (data.has_more || info.media_count > 0))) {
      throw sourceError("INVALID_RESPONSE", "哔哩哔哩收藏夹或合集内容异常");
    }
    for (const video of videos) {
      if (seen.size >= 5000) break;
      if (!video || (video.attr & 1) || !BV_RE.test(video.bvid) || seen.has(video.bvid)) continue;
      if (video.type !== 2 && !(season && video.type == null)) continue;
      const title = stripHighlight(video.title);
      if (!title) continue;
      seen.add(video.bvid);
      pending.push({
        id: video.bvid, title, artists: video.upper?.name ? [{ name: video.upper.name }] : [],
        artwork: normalizeArtwork(video.cover), durationMs: (Number(video.duration) || 0) * 1000,
        url: `${SITE_URL}video/${video.bvid}/`,
      });
    }
    const hasMore = data.has_more ?? (season && videos.length === 20 && page * 20 < info.media_count);
    more = Boolean(hasMore) && page < 250 && seen.size < 5000;
    page++;
    // Large folders need all 50 host pages to fit 5,000 videos.
    if (!state && pending.length && !(info.media_count > 4900)) break;
  }
  const tracks = pending.splice(0, limit);
  if (more && !tracks.length) throw sourceError("INVALID_RESPONSE", "哔哩哔哩收藏夹分页没有可用视频");
  if (header && !header.artwork.length) header.artwork = tracks.find(t => t.artwork.length)?.artwork || [];
  const next = more || pending.length ? { page, more, seen, pending } : undefined;
  return { header, tracks, next };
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
  const { data } = await requestJSON(QR_BASE + "generate");
  if (!data || !data.qrcode_key || !data.url) throw new Error("哔哩哔哩未返回登录二维码");
  if (attempt !== pendingQR) throw new Error("二维码已更新");
  attempt.key = data.qrcode_key;
  return { key: attempt.key, url: data.url };
}

async function pollQR(key) {
  const attempt = pendingQR;
  if (!key || attempt?.key !== key) return { status: "expired" };
  const { data, headers } = await requestJSON(QR_BASE + "poll?qrcode_key=" + encodeURIComponent(key));
  if (pendingQR !== attempt) return { status: "expired" };
  switch (data.code) {
    case 86101: return { status: "waiting" };
    case 86090: return { status: "confirm" };
    case 86038: pendingQR = null; return { status: "expired" };
    case 0: {
      for (const cookie of headers.getSetCookie()) {
        const match = /^SESSDATA=([^;\s]+)/.exec(cookie);
        if (match) {
          pendingQR = null;
          await writeSession(() => storage.set("session", match[1]));
          resetLists();
          return { status: "signedIn" };
        }
      }
      throw new Error("哔哩哔哩未返回登录会话");
    }
    default: throw new Error("哔哩哔哩扫码状态异常");
  }
}

function summary(video, count) {
  return {
    id: `parts.${video.id}`, title: video.title, owner: video.artists[0]?.name || "",
    artwork: video.artwork, url: video.url, trackCount: count, tracks: [],
  };
}

function partTrack(video, page, index) {
  const number = Number.isSafeInteger(page.page) && page.page > 0 ? page.page : index + 1;
  return {
    ...video, id: `${video.id}.${page.cid}`,
    title: stripHighlight(page.part) || `P${number}`,
    durationMs: (Number(page.duration) || 0) * 1000,
    url: `${video.url}?p=${number}`,
  };
}

async function lookupBV(bvid, mode) {
  const data = await apiGet("web-interface/view", { bvid });
  if (data?.bvid !== bvid) throw new Error("哔哩哔哩视频信息不匹配");
  const author = (data.owner && data.owner.name) || "";
  const video = {
    id: bvid, title: stripHighlight(data.title) || bvid,
    artists: author ? [{ name: author }] : [], artwork: normalizeArtwork(data.pic),
    url: `${SITE_URL}video/${bvid}/`, durationMs: (Number(data.duration) || 0) * 1000,
  };
  const pages = Array.isArray(data.pages) ? data.pages : [];
  const season = (mode === "summary" || mode === "season") && seasonList(data);
  if (mode === "season") {
    if (!season) throw sourceError("NOT_FOUND", "未找到哔哩哔哩合集");
    return season;
  }
  if (season) {
    const playlists = [{ ...season, tracks: [] }];
    if (pages.length > 1) playlists.unshift(summary(video, pages.length));
    const cid = pages[0]?.cid || data.cid;
    return { tracks: pages.length > 1 ? [] : [{ ...video, id: cid ? bvid + "." + cid : bvid }], playlists };
  }
  if (mode === "summary" && pages.length > 1) {
    return { tracks: [], playlists: [summary(video, pages.length)] };
  }
  if (mode !== "detail" && pages.length <= 1) {
    const cid = pages[0]?.cid || data.cid;
    return [{ ...video, id: cid ? `${bvid}.${cid}` : bvid }];
  }
  const tracks = [];
  const seen = new Set();
  for (const [index, page] of pages.entries()) {
    if (!Number.isSafeInteger(page?.cid) || page.cid <= 0 || seen.has(page.cid)) continue;
    seen.add(page.cid);
    tracks.push(partTrack(video, page, index));
    if (tracks.length >= 5000) break;
  }
  if (!tracks.length) throw new Error("无法获取视频分 P 信息");
  return mode === "detail" ? { ...summary(video, tracks.length), tracks } : tracks;
}

// A multi-part upload and a season are separate collections. A season can
// contain several distinct BVs, each with its own artwork and duration.
function seasonList(data) {
  const season = data?.ugc_season;
  if (!season?.title || !Array.isArray(season.sections)) return null;
  const tracks = [], seen = new Set();
  for (const section of season.sections) {
    for (const ep of section?.episodes || []) {
      const bv = ep?.bvid || ep?.arc?.bvid;
      const cid = ep?.cid ?? ep?.page?.cid;
      const title = stripHighlight(ep?.title || ep?.arc?.title);
      if (!title || !BV_RE.test(bv) || !Number.isSafeInteger(cid) || cid < 1 || seen.has(cid)) continue;
      seen.add(cid);
      tracks.push({ id: `${bv}.${cid}`, title,
        artists: data.owner?.name ? [{ name: data.owner.name }] : [],
        artwork: normalizeArtwork(ep.arc?.pic || season.cover),
        durationMs: (Number(ep.page?.duration ?? ep.arc?.duration) || 0) * 1000,
        url: `${SITE_URL}video/${bv}/`,
      });
      if (tracks.length >= 5000) break;
    }
    if (tracks.length >= 5000) break;
  }
  if (!tracks.length) return null;
  return { id: `season.${data.bvid}`, title: stripHighlight(season.title), tracks,
    trackCount: tracks.length, artwork: normalizeArtwork(season.cover), owner: data.owner?.name || "" };
}

const snapshots = new Map();
let serial = 0, loginRevision = 0;
function resetLists() {
  snapshots.clear();
  loginRevision++;
}

async function readPage(id, limit, state) {
  if (/^(fav|follow|saved)\./.test(id)) return readFavoriteBatch(await favoriteOwner(id), state, limit);
  const match = /^(parts|season)\.(BV[0-9A-Za-z]{10})$/.exec(id);
  if (!match) throw sourceError("NOT_FOUND", "无效的哔哩哔哩歌单");
  const list = state?.list || await lookupBV(match[2], match[1] === "parts" ? "detail" : "season");
  const offset = state?.offset || 0;
  const tracks = list.tracks.slice(offset, offset + limit);
  const end = offset + tracks.length;
  return { header: list, tracks, next: end < list.tracks.length ? { list, offset: end } : undefined };
}

async function playlistPage(id, { limit, cursor }) {
  const revision = loginRevision;
  const saved = snapshots.get(cursor);
  if (cursor !== undefined && saved?.id !== id) throw sourceError("UNAVAILABLE", "请刷新哔哩哔哩歌单");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw sourceError("INVALID_RESPONSE", "歌单分页参数异常");
  const { header, tracks, next } = await readPage(id, limit, saved?.state);
  if (revision !== loginRevision) throw sourceError("UNAVAILABLE", "哔哩哔哩账号已切换");
  const result = saved ? { tracks } : { ...header, tracks };
  if (next) {
    result.nextCursor = String(++serial);
    snapshots.set(result.nextCursor, { id, state: next });
    if (snapshots.size > 12) snapshots.delete(snapshots.keys().next().value);
  }
  return result;
}

async function playlist(id) {
  const revision = loginRevision;
  const { header, tracks, next } = await readPage(id, 100, undefined);
  let state = next;
  while (state && tracks.length < 5000) {
    if (revision !== loginRevision) throw sourceError("UNAVAILABLE", "哔哩哔哩账号已切换");
    const part = await readPage(id, Math.min(100, 5000 - tracks.length), state);
    tracks.push(...part.tracks);
    state = part.next;
  }
  if (revision !== loginRevision) throw sourceError("UNAVAILABLE", "哔哩哔哩账号已切换");
  return { ...header, tracks, trackCount: tracks.length };
}

// Replies belong to the upload, not a specific part. Verify the part before
// looking up the upload's own aid and never include user IDs in the result.
async function comments(id, { limit, cursor }) {
  const video = splitBiliID(id);
  if (!video) throw sourceError("NOT_FOUND", "无效的视频 ID");
  const page = Number(cursor ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 20 || !Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw sourceError("INVALID_RESPONSE", "评论分页参数异常");
  }
  const session = await storage.get("session");
  const { data: view } = await requestJSON(`${API_BASE}web-interface/view?bvid=${video.bvid}`, session);
  if (view?.bvid !== video.bvid || !Number.isSafeInteger(view.aid) || view.aid < 1 ||
      (video.cid && view.cid !== video.cid && !view.pages?.some(p => p?.cid === video.cid))) {
    throw sourceError("INVALID_RESPONSE", "视频分 P 不匹配");
  }
  await checkLogin(session);
  const { data } = await requestJSON(`${API_BASE}v2/reply?type=1&oid=${view.aid}&sort=0&nohot=1&ps=${limit}&pn=${page}`, session);
  await checkLogin(session);
  if (!data?.page || (data.page.num && Number(data.page.num) !== page)) throw sourceError("INVALID_RESPONSE", "视频评论分页异常");
  if ((data.replies == null || data.replies.length === 0) && !data.page.size && !data.page.num && view.stat?.reply > 0) {
    throw sourceError(session ? "UNAVAILABLE" : "AUTH_REQUIRED", session ? "视频评论暂不可用" : "请登录哔哩哔哩查看视频评论");
  }
  if (data.replies == null && !data.page.count) return { items: [] };
  if (!Array.isArray(data.replies)) throw sourceError("INVALID_RESPONSE", "视频评论格式异常");
  const items = [];
  for (const row of data.replies.slice(0, limit)) {
    const key = row?.rpid_str ?? row?.rpid;
    const text = row?.content?.message;
    if ((row?.oid != null && String(row.oid) !== String(view.aid)) || (typeof key !== "string" && !Number.isSafeInteger(key)) ||
        !/^[1-9]\d*$/.test(key) || typeof text !== "string" || !text.trim()) continue;
    items.push({ id: String(key), author: String(row.member?.uname || ""), text,
      timeMs: Number.isSafeInteger(row.ctime) ? row.ctime * 1000 : 0, likes: Number.isSafeInteger(row.like) ? row.like : 0 });
  }
  return items.length && page < 20 && page * limit < data.page.count ? { items, nextCursor: String(page + 1) } : { items };
}

// The uploader is often a channel, not a performer. Use the seed video's
// related feed and prefer the newer subcategory over the legacy upload zone.
const musicCategories = new Set([
  "MV", "原创音乐", "翻唱", "演奏", "音乐现场", "音乐Live", "VOCALOID", "VOCALOID·UTAU", "电音",
]);

async function musicRadio(track) {
  const seed = splitBiliID(String(track?.id || "").replace(/^pl:bilibili\/bilibili:/, ""));
  if (!seed) return [];
  const related = await apiGet("web-interface/archive/related", { bvid: seed.bvid });
  const seen = new Set([seed.bvid]);
  const tracks = [];
  for (const video of Array.isArray(related) ? related : []) {
    if (!video || !musicCategories.has(video.tnamev2 || video.tname)) continue;
    const { bvid, cid, duration } = video;
    // Only a single part has a reliable per-song duration in this feed.
    if (video.videos !== 1 || !(duration >= 60 && duration <= 900)) continue;
    if (!BV_RE.test(bvid) || seen.has(bvid) || !Number.isSafeInteger(cid) || cid <= 0) continue;
    const title = stripHighlight(video.title).trim();
    if (!title || /解说|乐评|盘点|reaction|教程|纯聊天/i.test(title)) continue;
    seen.add(bvid);
    tracks.push({
      id: `${bvid}.${cid}`,
      title,
      artists: video.owner?.name ? [{ name: video.owner.name }] : [],
      durationMs: duration * 1000,
      artwork: normalizeArtwork(video.pic),
      url: `${SITE_URL}video/${bvid}/`,
    });
  }
  return tracks;
}

async function searchBilibili(query, supportsLists, options) {
  const q = String(query || "").trim();
  if (!q) return [];
  const bv = q.match(/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(BV[0-9A-Za-z]{10})(?:[/?#]|$)/)?.[1] || q;
  if (BV_RE.test(bv)) {
    return lookupBV(bv, supportsLists ? "summary" : "legacy");
  }
  const page = Number(options?.cursor ?? 1);
  const limit = options?.limit ?? 50;
  if (!Number.isInteger(page) || page < 1 || page > 20 || !Number.isInteger(limit) || limit < 1) {
    throw sourceError("INVALID_RESPONSE", "哔哩哔哩搜索分页参数异常");
  }
  const data = await apiGet("web-interface/search/all/v2", { keyword: q, page });
  if (data?.page != null && Number(data.page) !== page) throw sourceError("INVALID_RESPONSE", "哔哩哔哩搜索页码不匹配");
  const groups = data && Array.isArray(data.result) ? data.result : [];
  const seen = new Set();
  const tracks = [];
  for (const group of groups) {
    if (!group || group.result_type !== "video" || !Array.isArray(group.data)) continue;
    for (const v of group.data) {
      const bvid = String((v && v.bvid) || "").trim();
      const title = stripHighlight(v && v.title);
      if (!BV_RE.test(bvid) || !title || seen.has(bvid)) continue;
      seen.add(bvid);
      const author = String((v && v.author) || "").trim();
      const tags = typeof v.tag === "string" ? v.tag.split(",").map((t) => t.trim()).filter(Boolean) : [];
      tracks.push({
        id: bvid,
        ...(tags.length ? { tags: tags.slice(0, 16) } : {}),
        title,
        artists: author ? [{ name: author }] : [],
        durationMs: parseDurationText(v && v.duration),
        artwork: normalizeArtwork(v && v.pic),
        url: `${SITE_URL}video/${bvid}/`,
      });
    }
  }
  // Collect by BV so concurrent requests cannot reorder the results.
  const lists = new Map();
  let throttled = false;
  for (let i = 0; i < tracks.length && !throttled; i += 4) {
    await Promise.all(tracks.slice(i, i + 4).map(async (track) => {
      let pages;
      try {
        pages = await apiGet("player/pagelist", { bvid: track.id });
      } catch (err) {
        // Avoid doubling traffic when Bilibili is rate limiting requests.
        if (err.code === "RATE_LIMITED") throttled = true;
        if (!supportsLists || throttled) return;
      }
      if (supportsLists && (!Array.isArray(pages) || !pages.length)) {
        try {
          const view = await apiGet("web-interface/view", { bvid: track.id });
          if (view?.bvid === track.id) pages = view.pages;
        } catch (err) {
          if (err.code === "RATE_LIMITED") throttled = true;
          // Keep the existing BV resolver available for unclassified videos.
          return;
        }
      }
      if (!Array.isArray(pages) || pages.length < 2) return;
      // Only the first search page can carry playlist summaries.
      if (supportsLists && page === 1) {
        lists.set(track.id, summary(track, pages.length));
        return;
      }
      const first = pages[0];
      if (!Number.isSafeInteger(first?.cid) || first.cid < 1) return;
      track.id += `.${first.cid}`;
      track.title += ` — ${stripHighlight(first.part || "P1")}`;
      track.durationMs = (Number(first.duration) || 0) * 1000;
    }));
  }
  if (!lists.size && !options) return tracks;
  const result = { tracks: tracks.filter(track => !lists.has(track.id)).slice(0, limit) };
  if (lists.size && page === 1) result.playlists = tracks.map(track => lists.get(track.id)).filter(Boolean);
  const pages = Number(data?.pageinfo?.video?.pages ?? data?.numPages);
  if (options && result.tracks.length && page < Math.min(20, pages)) result.nextCursor = String(page + 1);
  return result;
}

function audioURLs(rep) {
  const candidates = [
    rep && rep.baseUrl,
    rep && rep.base_url,
    ...((rep && Array.isArray(rep.backupUrl) ? rep.backupUrl : []) || []),
    ...((rep && Array.isArray(rep.backup_url) ? rep.backup_url : []) || []),
  ];
  const urls = [];
  for (const raw of candidates) {
    const url = String(raw || "").trim();
    if (/^https:\/\/[a-z0-9.-]+\.(?:bilivideo\.com|bilivideo\.cn|mountaintoys\.cn)\//i.test(url)) {
      urls.push(url);
    }
  }
  return urls;
}

// Some signed DASH URLs redirect to undeclared hosts or label audio as
// video/mp4. Probe a small range without sending the account cookie.
async function chooseAudioURL(urls) {
  if (urls.length === 1) return urls[0];
  let mp4Fallback;
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        headers: { Referer: SITE_URL, "User-Agent": USER_AGENT, Range: "bytes=0-31" },
        redirect: "manual",
      });
      if (response.status !== 206) continue;
      const type = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
      // The host accepts DASH audio labelled video/mp4 with an MP4 header.
      // Check it in quality order before trying a different representation.
      if (type === "video/mp4") {
        if (!mp4Fallback) mp4Fallback = url;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") return url;
      }
      if (!type || type === "application/octet-stream" || type.startsWith("audio/")) return url;
    } catch {
      // Try the next signed URL, including other bitrates if necessary.
    }
  }
  // Let the host retry and report its precise error if probing failed.
  return mp4Fallback || urls[0];
}

async function resolveBilibili(track, options) {
  const idStr = String((track && track.id) || "");
  const parts = idStr.split(":");
  const parsed = splitBiliID(parts[parts.length - 1]);
  if (!parsed) {
    throw new Error("无效的哔哩哔哩视频 ID");
  }
  let { bvid, cid } = parsed;
  let firstPartDuration = 0;
  if (!cid) {
    const view = await apiGet("web-interface/view", { bvid });
    if (view?.bvid !== bvid) throw sourceError("INVALID_RESPONSE", "哔哩哔哩视频信息不匹配");
    const pages = view?.pages;
    cid = Number(pages?.[0]?.cid || view?.cid);
    // Old queue entries and favorites can carry the full upload duration.
    if (view?.bvid === bvid && pages?.length > 1 && track.durationMs > 0 &&
        track.durationMs === Number(view.duration) * 1000) {
      firstPartDuration = Number(pages[0].duration) * 1000;
    }
  }
  if (!Number.isSafeInteger(cid) || cid < 1) {
    throw new Error("无法获取视频分 P 信息");
  }
  const data = await apiGet("player/playurl", { bvid, cid, fnval: 16 });
  if (Number(data?.is_preview) === 1) {
    const error = new Error("哔哩哔哩仅提供试看");
    error.preview = true;
    throw error;
  }
  const reps = data && data.dash && Array.isArray(data.dash.audio) ? data.dash.audio : [];
  const saver = Boolean(options && options.quality === "saver");
  const candidates = reps
    .filter(r => r?.codecs === "mp4a.40.2" && Number(r.bandwidth) > 0)
    .sort((a, b) => saver ? a.bandwidth - b.bandwidth : b.bandwidth - a.bandwidth);
  const rates = new Map();
  for (const rep of candidates) {
    for (const url of audioURLs(rep)) {
      if (!rates.has(url)) rates.set(url, Math.round(rep.bandwidth / 1000));
    }
  }
  const urls = [...rates.keys()];
  if (!urls.length) {
    throw new Error("哔哩哔哩暂无可播放的音频流");
  }
  const url = options?.availabilityOnly ? urls[0] : await chooseAudioURL(urls);
  const durMs = Number(data && data.timelength) || 0;
  if (firstPartDuration > 0 && (!durMs || Math.abs(durMs - firstPartDuration) > 3000)) {
    throw new Error("哔哩哔哩返回的音频时长与第一分 P 不匹配");
  }
  return {
    url,
    mimeType: "audio/mp4",
    qualityReport: { kbps: rates.get(url) },
    headers: { Referer: SITE_URL, "User-Agent": USER_AGENT },
    trackId: idStr,
    title: (track && track.title) || undefined,
    // An aggregate queue duration cannot describe this individual stream.
    durationMs: firstPartDuration > 0 ? undefined : durMs || undefined,
  };
}

export default function activate(api) {
  pendingQR = null;
  storage = api.storage;
  resetLists();
  const offSource = api.sources.register({
    id: "bilibili",
    name: "哔哩哔哩",
    hosts: ["*.bilivideo.com", "*.bilivideo.cn", "*.mountaintoys.cn", "*.hdslb.com", "archive.biliimg.com", "www.bilibili.com", "account.bilibili.com"],
    selectQuality: true,
    auth: {
      status: account,
      signOut: () => {
        pendingQR = null;
        resetLists();
        return writeSession(() => storage.delete("session"));
      },
      qr: { start: startQR, poll: pollQR },
    },
    library: { playlists: folders },
    playlist, playlistPage, comments,
    search: (query, options) => searchBilibili(query, api.sources.searchPlaylists, options),
    radio: musicRadio,
    // Each part needs a separate playurl query. Bound speculative traffic.
    availabilityBatch: (ids) => Promise.all(ids.slice(0, 3).map(async (id) => {
      try {
        const audio = await resolveBilibili({ id }, { availabilityOnly: true });
        return { id, state: audio.durationMs > 0 ? "playable" : "unknown" };
      } catch (error) {
        if (error.preview) return { id, state: "preview" };
        if (error.code === "NOT_FOUND") return { id, state: "unavailable" };
        if (error.code === "PERMISSION_DENIED") return { id, state: "restricted" };
        return { id, state: "unknown" };
      }
    })),
    resolve: resolveBilibili,
  });

  return () => {
    resetLists();
    offSource();
  };
}
