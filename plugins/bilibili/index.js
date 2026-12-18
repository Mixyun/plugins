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

async function apiGet(path, params) {
  const qs = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  const res = await fetch(`${API_BASE}${path}?${qs}`, {
    headers: {
      "User-Agent": USER_AGENT,
      Referer: SITE_URL,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`哔哩哔哩接口请求失败 (HTTP ${res.status})`);
  }
  const payload = await res.json();
  if (!payload || Number(payload.code) !== 0) {
    throw new Error(payload && payload.message ? String(payload.message) : "哔哩哔哩接口返回异常");
  }
  return payload.data;
}

async function lookupBV(bvid) {
  const data = await apiGet("web-interface/view", { bvid });
  if (!data || !data.bvid) return [];
  const author = (data.owner && data.owner.name) || "";
  const art = normalizeArtwork(data.pic);
  const pages = Array.isArray(data.pages) && data.pages.length > 0 ? data.pages : null;
  if (!pages || pages.length === 1) {
    const cid = pages && pages[0] && pages[0].cid ? pages[0].cid : data.cid;
    const id = cid ? `${data.bvid}.${cid}` : data.bvid;
    return [
      {
        id,
        title: stripHighlight(data.title),
        artists: author ? [{ name: author }] : [],
        durationMs: (Number(data.duration) || 0) * 1000,
        artwork: art,
        url: `${SITE_URL}video/${data.bvid}/`,
      },
    ];
  }
  return pages.map((p, idx) => {
    const partTitle = stripHighlight(p.part || `P${idx + 1}`);
    return {
      id: `${data.bvid}.${p.cid}`,
      title: `${stripHighlight(data.title)} — ${partTitle}`,
      artists: author ? [{ name: author }] : [],
      durationMs: (Number(p.duration) || 0) * 1000,
      artwork: art,
      url: `${SITE_URL}video/${data.bvid}/`,
    };
  });
}

async function searchBilibili(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  if (BV_RE.test(q)) {
    return lookupBV(q);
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
      tracks.push({
        id: bvid,
        title,
        artists: author ? [{ name: author }] : [],
        durationMs: parseDurationText(v && v.duration),
        artwork: normalizeArtwork(v && v.pic),
        url: `${SITE_URL}video/${bvid}/`,
      });
    }
  }
  return tracks;
}

function pickAudioURL(rep) {
  const candidates = [
    rep && rep.baseUrl,
    rep && rep.base_url,
    ...((rep && Array.isArray(rep.backupUrl) ? rep.backupUrl : []) || []),
    ...((rep && Array.isArray(rep.backup_url) ? rep.backup_url : []) || []),
  ];
  for (const raw of candidates) {
    const u = String(raw || "").trim();
    if (!u.startsWith("https://")) continue;
    if (u.includes(".bilivideo.com/") || u.includes(".bilivideo.cn/") || u.includes(".mountaintoys.cn/")) {
      return u;
    }
  }
  return "";
}

async function resolveBilibili(track, options) {
  const idStr = String((track && track.id) || "");
  const parts = idStr.split(":");
  const parsed = splitBiliID(parts[parts.length - 1]);
  if (!parsed) {
    throw new Error("无效的哔哩哔哩视频 ID");
  }
  let { bvid, cid } = parsed;
  if (!cid) {
    const view = await apiGet("web-interface/view", { bvid });
    cid = view && Array.isArray(view.pages) && view.pages[0] ? Number(view.pages[0].cid) : Number(view && view.cid);
  }
  if (!cid) {
    throw new Error("无法获取视频分 P 信息");
  }
  const data = await apiGet("player/playurl", { bvid, cid, fnval: 16 });
  const reps = data && data.dash && Array.isArray(data.dash.audio) ? data.dash.audio : [];
  const saver = Boolean(options && options.quality === "saver");
  let chosen = null;
  for (const r of reps) {
    if (!r || r.codecs !== "mp4a.40.2" || !(Number(r.bandwidth) > 0)) continue;
    const url = pickAudioURL(r);
    if (!url) continue;
    if (!chosen || (saver ? r.bandwidth < chosen.bandwidth : r.bandwidth > chosen.bandwidth)) {
      chosen = { url, bandwidth: Number(r.bandwidth) };
    }
  }
  if (!chosen) {
    throw new Error("哔哩哔哩暂无可播放的音频流");
  }
  const durMs = Number(data && data.timelength) || 0;
  return {
    url: chosen.url,
    mimeType: "audio/mp4",
    headers: { Referer: SITE_URL, "User-Agent": USER_AGENT },
    trackId: idStr,
    title: (track && track.title) || undefined,
    durationMs: durMs > 0 ? durMs : undefined,
  };
}

export default function activate(api) {
  const offSource = api.sources.register({
    id: "bilibili",
    name: "哔哩哔哩",
    hosts: ["*.bilivideo.com", "*.bilivideo.cn", "*.mountaintoys.cn", "*.hdslb.com", "www.bilibili.com"],
    selectQuality: true,
    search: searchBilibili,
    resolve: resolveBilibili,
  });

  return () => {
    offSource();
  };
}
