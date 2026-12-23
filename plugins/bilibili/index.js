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
  return { bvid, cid: Number(cidStr) };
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
  if (!u) return [];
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
  if (!res.ok) throw new Error(`哔哩哔哩接口请求失败 (HTTP ${res.status})`);
  const payload = await res.json();
  if (!payload || payload.code !== 0) {
    if (payload && payload.code === -101 && url === API_BASE + "web-interface/nav") return { data: { isLogin: false } };
    const error = new Error((payload && payload.message) || "哔哩哔哩接口返回异常");
    error.code = payload?.code;
    throw error;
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

function folderSummary(folder, me) {
  return {
    id: `fav.${me.id}.${folder.id}`,
    title: stripHighlight(folder.title),
    owner: me.name,
    mine: true,
    artwork: normalizeArtwork(folder.cover),
    trackCount: Number(folder.media_count) || 0,
    tracks: [],
  };
}

async function favorites(id) {
  const session = await storage.get("session");
  const me = await profile(session);
  if (!me.signedIn && id === undefined) return [];
  const match = /^fav\.([1-9]\d*)\.([1-9]\d*)$/.exec(id);
  if (!me.signedIn || (id !== undefined && (!match || match[1] !== me.id))) {
    throw new Error("请使用收藏夹所属的哔哩哔哩账号登录");
  }
  const endpoint = match ? "resource/list" : "folder/created/list";
  const query = match ? `media_id=${match[2]}&platform=web&order=mtime` : `up_mid=${me.id}&type=2`;
  const items = new Map();
  let folder;
  let repeats = 0;
  for (let page = 1; page <= (match ? 250 : 50); page++) {
    const url = `${API_BASE}v3/fav/${endpoint}?${query}&ps=20&pn=${page}`;
    const { data } = await requestJSON(url, session);
    if (session !== await storage.get("session")) throw new Error("哔哩哔哩账号已切换");
    const before = items.size;
    if (match) {
      const info = data.info;
      if (!info || String(info.id) !== match[2] || (info.upper && String(info.upper.mid) !== me.id)) {
        throw new Error("哔哩哔哩收藏夹信息不匹配");
      }
      folder = folderSummary(info, me);
      for (const video of data.medias || []) {
        if (!video || video.type !== 2 || (video.attr & 1) || !BV_RE.test(video.bvid)) continue;
        const title = stripHighlight(video.title);
        if (!title || items.has(video.bvid)) continue;
        items.set(video.bvid, {
          id: video.bvid, title,
          artists: video.upper && video.upper.name ? [{ name: video.upper.name }] : [],
          artwork: normalizeArtwork(video.cover),
          durationMs: (Number(video.duration) || 0) * 1000,
          url: `${SITE_URL}video/${video.bvid}/`,
        });
      }
    } else {
      for (const entry of data.list || []) {
        if (!entry || !/^[1-9]\d*$/.test(entry.id)) continue;
        const previous = items.get(String(entry.id));
        if (!previous) items.set(String(entry.id), folderSummary(entry, me));
        else if (!previous.artwork.length) previous.artwork = normalizeArtwork(entry.cover);
      }
    }
    if (!data.has_more) {
      const result = Array.from(items.values());
      if (!match) return result;
      folder.tracks = result;
      folder.trackCount = result.length;
      if (!folder.artwork.length && result.length) folder.artwork = result[0].artwork;
      return folder;
    }
    repeats = items.size === before ? repeats + 1 : 0;
    if (!match && repeats >= 2) break;
  }
  throw new Error("哔哩哔哩收藏夹分页异常或超过曲库上限");
}

async function startQR() {
  const { data } = await requestJSON(QR_BASE + "generate");
  if (!data || !data.qrcode_key || !data.url) throw new Error("哔哩哔哩未返回登录二维码");
  return { key: data.qrcode_key, url: data.url };
}

async function pollQR(key) {
  const { data, headers } = await requestJSON(QR_BASE + "poll?qrcode_key=" + encodeURIComponent(key));
  switch (data.code) {
    case 86101: return { status: "waiting" };
    case 86090: return { status: "confirm" };
    case 86038: return { status: "expired" };
    case 0: {
      for (const cookie of headers.getSetCookie()) {
        const match = /^SESSDATA=([^;\s]+)/.exec(cookie);
        if (match) {
          await storage.set("session", match[1]);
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
  }
  if (!tracks.length) throw new Error("无法获取视频分 P 信息");
  return mode === "detail" ? { ...summary(video, tracks.length), tracks } : tracks;
}

function playlist(id) {
  if (id.startsWith("parts.") && BV_RE.test(id.slice(6))) return lookupBV(id.slice(6), "detail");
  return favorites(id);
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
    if (!title) continue;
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

async function searchBilibili(query, supportsLists) {
  const q = String(query || "").trim();
  if (!q) return [];
  const bv = q.match(/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(BV[0-9A-Za-z]{10})(?:[/?#]|$)/)?.[1] || q;
  if (BV_RE.test(bv)) {
    return lookupBV(bv, supportsLists ? "summary" : "legacy");
  }
  const data = await apiGet("web-interface/search/all/v2", { keyword: q });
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
  for (let i = 0; i < tracks.length; i += 4) {
    await Promise.all(tracks.slice(i, i + 4).map(async (track) => {
      let pages;
      try {
        pages = await apiGet("player/pagelist", { bvid: track.id });
      } catch (err) {
        // Avoid doubling traffic when Bilibili is rate limiting requests.
        if (!supportsLists || err.code === -412 || err.code === -352 || /HTTP (412|429)/.test(err.message)) return;
      }
      if (supportsLists && (!Array.isArray(pages) || !pages.length)) {
        try {
          const view = await apiGet("web-interface/view", { bvid: track.id });
          if (view?.bvid === track.id) pages = view.pages;
        } catch {
          // Keep the existing BV resolver available for unclassified videos.
          return;
        }
      }
      if (!Array.isArray(pages) || pages.length < 2) return;
      if (supportsLists) {
        lists.set(track.id, summary(track, pages.length));
        return;
      }
      const first = pages[0];
      if (!first?.cid) return;
      track.id += `.${first.cid}`;
      track.title += ` — ${stripHighlight(first.part || "P1")}`;
      track.durationMs = (Number(first.duration) || 0) * 1000;
    }));
  }
  if (!lists.size) return tracks;
  return {
    tracks: tracks.filter(track => !lists.has(track.id)),
    playlists: tracks.map(track => lists.get(track.id)).filter(Boolean),
  };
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
    const pages = view?.pages;
    cid = Number(pages?.[0]?.cid || view?.cid);
    // Old queue entries and favorites can carry the full upload duration.
    if (view?.bvid === bvid && pages?.length > 1 && track.durationMs > 0 &&
        track.durationMs === Number(view.duration) * 1000) {
      firstPartDuration = Number(pages[0].duration) * 1000;
    }
  }
  if (!cid) {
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
  storage = api.storage;
  const offSource = api.sources.register({
    id: "bilibili",
    name: "哔哩哔哩",
    hosts: ["*.bilivideo.com", "*.bilivideo.cn", "*.mountaintoys.cn", "*.hdslb.com", "www.bilibili.com", "account.bilibili.com"],
    selectQuality: true,
    auth: {
      status: account,
      signOut: () => storage.delete("session"),
      qr: { start: startQR, poll: pollQR },
    },
    library: { playlists: () => favorites() },
    playlist,
    search: query => searchBilibili(query, api.sources.searchPlaylists),
    radio: musicRadio,
    // Each part needs a separate playurl query. Bound speculative traffic.
    availabilityBatch: (ids) => Promise.all(ids.slice(0, 3).map(async (id) => {
      try {
        const audio = await resolveBilibili({ id }, { availabilityOnly: true });
        return { id, state: audio.durationMs > 0 ? "playable" : "unknown" };
      } catch (error) {
        if (error.preview) return { id, state: "preview" };
        if (error.code === -404) return { id, state: "unavailable" };
        if (error.code === -403) return { id, state: "restricted" };
        return { id, state: "unknown" };
      }
    })),
    resolve: resolveBilibili,
  });

  return () => {
    offSource();
  };
}
