function text(field) {
  return (field?.simpleText || field?.runs?.map(r => r.text).join("") || "").trim();
}

function viewCount(value) {
  const match = /^([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s*([KMB万亿萬億]?)\s*(?:views?|次观看|次觀看|次播放)?$/i.exec(value);
  if (!match) return 0;
  const scale = { K: 1e3, M: 1e6, B: 1e9, 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
  const count = Math.round(Number(match[1].replace(/,/g, "")) * (scale[match[2].toUpperCase()] || 1));
  return Number.isSafeInteger(count) ? count : 0;
}

function video(renderer) {
  const title = text(renderer.title);
  const id = renderer.videoId;
  if (!id || !title) return null;
  const channel = renderer.ownerText?.runs?.[0];
  const artist = channel?.navigationEndpoint?.browseEndpoint?.browseId;
  const seconds = text(renderer.lengthText).split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return {
    id: "yt:" + id, title, source: "youtube", video: true,
    artists: channel?.text ? [{ name: channel.text.trim(), id: artist ? "yt:" + artist : undefined }] : [],
    artwork: renderer.thumbnail?.thumbnails || [], durationMs: (seconds || 0) * 1000,
    plays: viewCount(text(renderer.viewCountText)),
    url: "https://www.youtube.com/watch?v=" + encodeURIComponent(id),
  };
}

export default function activate(api) {
  return api.sources.registerProvider("youtube", (method, input) => {
    switch (method) {
      case "search": return { query: input.trim() };
      case "results": {
        const videos = [];
        for (const section of input) {
          for (const item of section.itemSectionRenderer?.contents || []) {
            const result = item.videoRenderer && video(item.videoRenderer);
            if (result) videos.push(result);
          }
        }
        return { videos };
      }
      case "resolve":
        if (!input.video || !input.id.startsWith("yt:")) throw new Error("Expected a YouTube video");
        return "yt";
      default: throw new Error("Unsupported YouTube operation");
    }
  });
}
