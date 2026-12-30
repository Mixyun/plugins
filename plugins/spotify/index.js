function items(page) {
  return (page?.items || []).filter(item => item?.id && item.name);
}

function ref(item) {
  return { id: "sp:" + item.id, name: item.name };
}

function entry(item) {
  return {
    id: "sp:" + item.id, source: "spotify", artwork: item.images || [],
    url: item.external_urls?.spotify,
  };
}

function track(item) {
  return {
    ...entry(item), title: item.name, artists: (item.artists || []).map(ref),
    durationMs: item.duration_ms, explicit: item.explicit,
    album: item.album ? ref(item.album) : undefined,
    artwork: item.album?.images || [], isrc: item.external_ids?.isrc,
    releaseYear: Number(item.album?.release_date?.slice(0, 4)) || 0,
  };
}

function catalog({ page, user }) {
  const mine = p => Boolean(user && p.owner?.id === user);
  const editable = p => mine(p) || Boolean(user && p.collaborative);
  return {
    tracks: items(page.tracks).filter(t => !t.is_local && (!t.type || t.type === "track")).map(track),
    albums: items(page.albums).map(a => ({
      ...entry(a), title: a.name, artists: (a.artists || []).map(ref),
      year: a.release_date?.split("-")[0], trackCount: a.total_tracks,
      kind: a.album_type === "compilation" ? "album" : a.album_type,
    })),
    artists: items(page.artists).map(a => ({
      ...entry(a), name: a.name, subtitle: (a.genres || []).join(", "),
    })),
    playlists: items(page.playlists).filter(p => p.public === true || editable(p))
      .map(p => ({
        ...entry(p), title: p.name, description: p.description, owner: p.owner?.display_name,
        editable: editable(p), mine: mine(p), collaborative: p.collaborative,
        trackCount: p.items?.total ?? p.tracks?.total ?? 0,
        privacy: p.public == null ? undefined : p.public ? "public" : "private",
      })),
  };
}

export default function activate(api) {
  return api.sources.registerProvider("spotify", (method, input) => {
    switch (method) {
      case "search": return { q: input.trim(), type: "track,album,artist,playlist", limit: 10 };
      case "results": return catalog(input);
      case "home": return [
        { key: "recent", title: "Recently played on Spotify" },
        { key: "top", title: "Your top tracks" },
        { key: "playlists", title: "Your Spotify playlists" },
        { key: "albums", title: "Saved albums" },
      ];
      case "resolve":
        if (!input.streamOnly && ["here", "connect"].includes(input.mode)) return input.mode;
        if (input.episode) throw new Error("Use a Spotify device to play episodes");
        if (!input.matching) throw new Error("Install YouTube Music for matching or select Spotify playback");
        return "match";
      default: throw new Error("Unsupported Spotify operation");
    }
  });
}
