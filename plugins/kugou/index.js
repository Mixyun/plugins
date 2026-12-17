const SEARCH_URL = "https://songsearch.kugou.com/song_search_v2";
const PLAY_URL = "https://m.kugou.com/app/i/getSongInfo.php";
const KUGOU_REFERER = "https://www.kugou.com/";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const SIDEBAR_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9 8v8"/><path d="M15 8l-6 4 6 4"/></svg>';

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

async function searchKugou(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const url =
    `${SEARCH_URL}?keyword=${encodeURIComponent(q)}` +
    "&page=1&pagesize=10&platform=WebFilter&userid=0&clientver=2000&iscorrection=1&privilege_filter=0&filter=10";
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
  for (const item of lists) {
    if (!item || typeof item !== "object") continue;
    const hash = normalizeHash(item.FileHash);
    const title = String(item.SongName || "").trim();
    if (!hash || !title || seen.has(hash)) continue;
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
  if (!data) {
    throw new Error("酷狗播放返回为空");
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

function formatDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function activate(api) {
  const offSource = api.sources.register({
    id: "kugou",
    name: "酷狗音乐",
    hosts: ["*.kugou.com", "*.kugou.net"],
    search: searchKugou,
    resolve: resolveKugou,
  });

  const offSidebar = api.ui.addSidebarItem({
    id: "kugou-search",
    label: "酷狗音乐",
    page: "search",
    icon: SIDEBAR_ICON,
  });

  const offPage = api.ui.addPage({
    name: "search",
    title: "酷狗音乐",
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
            placeholder: "搜索酷狗歌曲、歌手...",
            value: query,
            onSubmit: async (q) => {
              query = String(q || "").trim();
              if (!query) return;
              loading = true;
              errorMsg = "";
              draw();
              try {
                results = await api.sources.search("kugou", query);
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
          nodes.push(text("正在搜索酷狗音乐...", { tone: "muted" }));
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
          nodes.push(text("输入关键词并按回车搜索酷狗音乐公开曲库。", { tone: "muted" }));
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
    offSource();
  };
}
