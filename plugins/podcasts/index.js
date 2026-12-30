export default function activate(api) {
  return api.sources.registerProvider("podcasts", (method, input) => {
    switch (method) {
      case "search": {
        const requests = [];
        if (input.youtube) requests.push("youtube-music");
        if (input.spotify) requests.push("spotify");
        return requests;
      }
      case "results": {
        function unique(entries) {
          const seen = new Set();
          return (entries || []).filter(item => {
            if (!item?.id || seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
          });
        }
        return {
          podcasts: unique(input.podcasts),
          episodes: unique(input.episodes?.filter(t => t?.episode)),
        };
      }
      case "resolve":
        if (input.id.startsWith("yt:")) return "youtube-music";
        if (input.id.startsWith("sp:")) return "spotify";
        throw new Error("Unknown episode source");
      default: throw new Error("Unsupported podcast operation");
    }
  });
}
