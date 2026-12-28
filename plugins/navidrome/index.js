function ref(id, name) {
  return id ? { id: "nd:" + id, name } : { name };
}

function track(song) {
  return {
    id: "nd:" + song.id,
    source: "navidrome",
    title: song.title,
    genre: song.genre,
    releaseYear: song.year,
    artists: [ref(song.artistId, song.artist)],
    album: song.album ? ref(song.albumId, song.album) : undefined,
    durationMs: Math.round((song.duration || 0) * 1000),
    artwork: [],
  };
}

function album(item) {
  const songs = (item.song || []).slice().sort((a, b) =>
    (a.discNumber || 0) - (b.discNumber || 0) || (a.track || 0) - (b.track || 0));
  return {
    id: "nd:" + item.id, source: "navidrome", title: item.name,
    artists: [ref(item.artistId, item.artist)], kind: "album", artwork: [],
    year: item.year ? String(item.year) : undefined,
    trackCount: item.songCount || songs.length, tracks: songs.map(track),
  };
}

function artist(item) {
  return {
    id: "nd:" + item.id, source: "navidrome", name: item.name, artwork: [],
    albums: (item.album || []).map(album), topTracks: [], singles: [], related: [],
  };
}

export default function activate(api) {
  return api.sources.registerProvider("navidrome", (method, input) => {
    switch (method) {
      case "search":
        return { query: input.trim(), songCount: 100, albumCount: 50, artistCount: 50 };
      case "results":
        return {
          tracks: (input.searchResult3?.song || []).filter(s => s?.id && s.title).map(track),
          albums: (input.searchResult3?.album || []).map(album),
          artists: (input.searchResult3?.artist || []).map(artist),
        };
      case "browse":
        switch (input.kind) {
          case "artists": return { method: "getArtists" };
          case "albums": return { method: "getAlbumList2", type: "alphabeticalByName", size: 500 };
          case "artist": return { method: "getArtist" };
          case "album": return { method: "getAlbum" };
          default: throw new Error("Invalid library request");
        }
      case "library":
        if (input.album) return { albums: [album(input.album)] };
        if (input.artist) return { artists: [artist(input.artist)] };
        if (input.albumList2) return { albums: (input.albumList2.album || []).map(album) };
        return { artists: (input.artists?.index || []).flatMap(group => (group.artist || []).map(artist)) };
      case "resolve":
        if (!input.id.startsWith("nd:")) throw new Error("Invalid Subsonic song");
        return "nd";
      default:
        throw new Error("Unsupported Navidrome operation");
    }
  });
}
