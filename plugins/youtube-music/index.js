// Music search returns a shelf per filter. A video shelf also contains
// track-shaped entries, which need to stay separate from songs.
const filters = {
  songs: "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D",
  videos: "EgWKAQIQAWoKEAkQChAFEAMQBA%3D%3D",
  albums: "EgWKAQIYAWoKEAkQChAFEAMQBA%3D%3D",
  artists: "EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D",
  playlists: "EgeKAQQoAEABagoQCRAKEAUQAxAE",
};

function collect(pages) {
  const results = { tracks: [], videos: [], albums: [], artists: [], playlists: [] };
  for (const [filter, items] of Object.entries(pages)) {
    for (const item of items || []) {
      if (item.track) results[filter === "videos" ? "videos" : "tracks"].push(item.track);
      if (item.album) results.albums.push(item.album);
      if (item.artist) results.artists.push(item.artist);
      if (item.playlist) results.playlists.push(item.playlist);
    }
  }
  return results;
}

export default function activate(api) {
  return api.sources.registerProvider("youtube-music", (method, input) => {
    switch (method) {
      case "search": return { query: input.trim(), filters };
      case "results": return collect(input);
      case "home": return { pages: 6 };
      case "resolve":
        if (!input.id.startsWith("yt:")) throw new Error("Invalid music recording");
        return "yt";
      default: throw new Error("Unsupported music operation");
    }
  });
}
