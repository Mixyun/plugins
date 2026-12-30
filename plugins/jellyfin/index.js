function track(item, library, server) {
  const artists = Array.isArray(item.Artists) ? item.Artists : [];
  const names = artists.filter(name => typeof name === "string").map(name => name.trim()).filter(Boolean);
  if (!names.length && typeof item.AlbumArtist === "string" && item.AlbumArtist.trim()) names.push(item.AlbumArtist.trim());
  return {
    id: "jf:" + [server, library, item.Id].filter(Boolean).join("."),
    source: "jellyfin",
    title: item.Name,
    artists: names.map(name => ({ name })),
    album: item.Album ? { name: item.Album } : undefined,
    durationMs: Math.floor((item.RunTimeTicks || 0) / 10000),
    genre: item.Genres?.[0],
    genres: item.Genres || [],
    releaseYear: item.ProductionYear,
  };
}

export default function activate(api) {
  return api.sources.registerProvider("jellyfin", (method, input) => {
    switch (method) {
      case "search":
        return { searchTerm: input.trim(), limit: 50, offset: 0 };
      case "browse":
        return { limit: Math.min(input.limit || 100, 100) };
      case "results":
        return { tracks: (input.items || []).filter(item => item?.Id && item.Name)
          .map(item => track(item, input.library, input.server)) };
      case "resolve":
        if (!/^jf:[^.]+[.](?:[^.]+[.])?[^.]+$/.test(input.id)) throw new Error("Invalid Jellyfin item");
        return "jf";
      default:
        throw new Error("Unsupported Jellyfin operation");
    }
  });
}
