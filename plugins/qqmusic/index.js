const GATEWAY_URL = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const QQ_REFERER = "https://y.qq.com/";
const USER_AGENT = "Mixyun/0.9.2";

const SIDEBAR_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9 15V9l7-1.5V14"/><circle cx="7.5" cy="15.5" r="1.5"/><circle cx="14.5" cy="14" r="1.5"/></svg>';

function validMID(mid) {
  return typeof mid === "string" && /^[A-Za-z0-9]{14}$/.test(mid);
}

function artworkForAlbumPMID(pmid) {
  const id = String(pmid || "").trim();
  if (!id || !/^[A-Za-z0-9]+$/.test(id)) return [];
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

async function postGateway(body) {
  const res = await fetch(GATEWAY_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      Referer: QQ_REFERER,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`QQ 音乐网关请求失败 (HTTP ${res.status})`);
  }
  return res.json();
}

async function searchQQMusic(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await postGateway({
    comm: { ct: "11", cv: "1003006", uin: "0" },
    req: {
      module: "music.search.SearchCgiService",
      method: "DoSearchForQQMusicMobile",
      param: {
        query: q,
        num_per_page: 25,
        page_num: 1,
        search_type: 0,
      },
    },
  });
  if (!data || Number(data.code) !== 0 || !data.req || Number(data.req.code) !== 0) {
    throw new Error("QQ 音乐搜索被拒绝或返回异常");
  }
  const items =
    data.req.data && data.req.data.body && Array.isArray(data.req.data.body.item_song)
      ? data.req.data.body.item_song
      : [];
  const seen = new Set();
  const tracks = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const mid = String(item.mid || "").trim();
    const title = String(item.name || item.title || "").trim();
    if (!validMID(mid) || !title || seen.has(mid)) continue;
    seen.add(mid);
    const artists = Array.isArray(item.singer)
      ? item.singer
          .map((s) => ({ name: String((s && s.name) || "").trim() }))
          .filter((a) => a.name)
      : [];
    const albumName = item.album && item.album.name ? String(item.album.name).trim() : "";
    const albumPMID = item.album && item.album.pmid ? String(item.album.pmid).trim() : "";
    const durSec = Number(item.interval) || 0;
    const track = {
      id: mid,
      title,
      artists,
      durationMs: durSec > 0 ? Math.round(durSec * 1000) : 0,
      artwork: artworkForAlbumPMID(albumPMID),
    };
    if (albumName) {
      track.album = { name: albumName };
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

async function resolveOnce(mid, filename) {
  const param = {
    guid: "10000",
    songmid: [mid],
    songtype: [0],
    uin: "0",
    loginflag: 0,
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
  });
  const detail = data && data.req_0 && data.req_0.data && data.req_0.data.track_info;
  const vkeyData = data && data.req_1 && data.req_1.data;
  const infoList = vkeyData && Array.isArray(vkeyData.midurlinfo) ? vkeyData.midurlinfo : [];
  const info = infoList[0] || {};
  const url = buildAudioURL(vkeyData && vkeyData.sip, info.purl);
  return {
    url,
    title: detail && (detail.name || detail.title) ? String(detail.name || detail.title).trim() : "",
    durationMs: detail && Number(detail.interval) > 0 ? Math.round(Number(detail.interval) * 1000) : 0,
  };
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

  let found = null;
  for (const filename of candidates) {
    const res = await resolveOnce(mid, filename);
    if (res.url) {
      found = res;
      break;
    }
  }
  if (!found || !found.url) {
    throw new Error("QQ 音乐暂无可公开播放的完整音频（可能需要付费或登录）");
  }
  return {
    url: found.url,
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

function formatDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function activate(api) {
  const offSource = api.sources.register({
    id: "qqmusic",
    name: "QQ 音乐",
    hosts: ["*.qq.com", "*.gtimg.cn"],
    selectQuality: true,
    search: searchQQMusic,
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
      const idStr = String((track && track.id) || "");
      const parts = idStr.split(":");
      const maybeMid = parts[parts.length - 1];
      if (validMID(maybeMid)) {
        return fetchLyricsByMID(maybeMid);
      }
      const keyword = [q && q.title, q && q.artist].filter(Boolean).join(" ").trim();
      if (!keyword) return null;
      const songs = await searchQQMusic(keyword);
      if (songs.length === 0) return null;
      return fetchLyricsByMID(songs[0].id);
    },
  });

  const offSidebar = api.ui.addSidebarItem({
    id: "qqmusic-search",
    label: "QQ 音乐",
    page: "search",
    icon: SIDEBAR_ICON,
  });

  const offPage = api.ui.addPage({
    name: "search",
    title: "QQ 音乐",
    render(view) {
      const { text, heading, button, row, column, input, spacer } = api.ui;
      let query = "";
      let loading = false;
      let errorMsg = "";
      let results = [];
      let disposed = false;

      const draw = () => {
        if (disposed) return;
        const nodes = [
          input({
            placeholder: "搜索 QQ 音乐歌曲、歌手...",
            value: query,
            onSubmit: async (q) => {
              query = String(q || "").trim();
              if (!query) return;
              loading = true;
              errorMsg = "";
              draw();
              try {
                results = await api.sources.search("qqmusic", query);
              } catch (err) {
                results = [];
                errorMsg = err && err.message ? err.message : String(err);
              } finally {
                loading = false;
                draw();
              }
            },
          }),
          spacer(12),
        ];

        if (loading) {
          nodes.push(text("正在搜索 QQ 音乐...", { tone: "muted" }));
        } else if (errorMsg) {
          nodes.push(text(errorMsg, { tone: "danger" }));
        } else if (results.length > 0) {
          nodes.push(heading(`搜索结果（${results.length}）`));
          nodes.push(
            column(
              results.map((t, idx) => {
                const artist = (t.artists || []).map((a) => a.name).join(" / ") || "未知歌手";
                const dur = formatDuration(t.durationMs);
                return row(
                  [
                    button("播放", () => api.player.playTracks(results, idx), { primary: idx === 0 }),
                    text(`${t.title} — ${artist} (${dur})`),
                  ],
                  { gap: 10 },
                );
              }),
              { gap: 8 },
            ),
          );
        } else if (query) {
          nodes.push(text("未找到匹配的歌曲。", { tone: "muted" }));
        } else {
          nodes.push(text("输入关键词并按回车搜索 QQ 音乐公开曲库。", { tone: "muted" }));
        }
        view.set(...nodes);
      };

      draw();
      return () => {
        disposed = true;
      };
    },
  });

  return () => {
    offPage();
    offSidebar();
    offLyricsProvider();
    offSource();
  };
}
