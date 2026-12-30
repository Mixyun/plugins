import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("marketplace providers ship their own icons", () => {
  const registry = JSON.parse(readFileSync(new URL("../registry.json", import.meta.url), "utf8"));
  for (const entry of registry.plugins) {
    if (!entry.permissions?.includes("sources.provider")) continue;
    assert.ok(entry.icon && entry.files.includes(entry.icon), entry.id + " is missing a marketplace icon");
  }
});

async function provider(id) {
  const code = readFileSync(new URL("../plugins/" + id + "/index.js", import.meta.url));
  const module = await import("data:text/javascript;base64," + code.toString("base64"));
  let handler;
  module.default({ sources: { registerProvider(key, callback) {
    assert.equal(key, id);
    handler = callback;
  } } });
  assert.equal(typeof handler, "function");
  return handler;
}

test("Spotify keeps playable tracks and accessible playlists, and routes episodes to devices", async () => {
  const call = await provider("spotify");
  assert.equal(call("search", " song ").q, "song");
  const result = call("results", { user: "me", page: {
    tracks: { items: [null, { id: "1", name: "Song" }, { id: "2", name: "Local", is_local: true }] },
    playlists: { items: ["me", "other"].map(id => ({ id, name: id, owner: { id } })) },
  } });
  assert.deepEqual(result.tracks.map(t => t.id), ["sp:1"]);
  assert.deepEqual(result.playlists.map(p => p.id), ["sp:me"]);
  assert.equal(call("resolve", { mode: "connect", episode: true }), "connect");
  assert.equal(call("resolve", { mode: "here" }), "here");
  assert.equal(call("resolve", { matching: true, streamOnly: true }), "match");
  assert.throws(() => call("resolve", { episode: true, matching: true }));
  assert.throws(() => call("resolve", { mode: "match" }));
});

test("YouTube Music keeps video shelves distinct from songs", async () => {
  const call = await provider("youtube-music");
  const { filters } = call("search", "music");
  assert.notEqual(filters.songs, filters.videos);
  const result = call("results", { songs: [{ track: { id: "yt:s" } }], videos: [{ track: { id: "yt:v" } }] });
  assert.deepEqual(result.tracks, [{ id: "yt:s" }]);
  assert.deepEqual(result.videos, [{ id: "yt:v" }]);
  assert.equal(call("resolve", result.tracks[0]), "yt");
});

test("YouTube reads web video renderers and rejects audio-only IDs", async () => {
  const call = await provider("youtube");
  const videoRenderer = { videoId: "a", title: { runs: [{ text: "Title" }] }, lengthText: { simpleText: "1:02:03" } };
  const { videos } = call("results", [{ itemSectionRenderer: { contents: [{}, { videoRenderer }] } }]);
  assert.equal(videos[0].durationMs, 3723000);
  assert.equal(call("resolve", videos[0]), "yt");
  assert.throws(() => call("resolve", { id: "yt:a" }));
});

test("Navidrome returns albums and artists without song hits and orders album discs", async () => {
  const call = await provider("navidrome");
  const album = { id: "a", name: "Album", song: [{ id: "b", discNumber: 2, track: 1 }, { id: "c", discNumber: 1, track: 2 }, { id: "d", discNumber: 1, track: 1 }] };
  const artist = { id: "u", name: "Artist", album: [album] };
  const result = call("results", { searchResult3: { album: [album], artist: [artist] } });
  assert.equal(result.artists[0].id, "nd:u");
  assert.deepEqual(result.albums[0].tracks.map(t => t.id), ["nd:d", "nd:c", "nd:b"]);
  assert.equal(call("browse", { kind: "artist" }).method, "getArtist");
  assert.equal(call("library", { artist }).artists[0].albums[0].id, "nd:a");
  assert.equal(call("resolve", result.albums[0].tracks[0]), "nd");
});

test("Jellyfin scopes item IDs to the selected library", async () => {
  const call = await provider("jellyfin");
  const { tracks } = call("results", { server: "s", library: "l", items: [{ Id: "t", Name: "Title", RunTimeTicks: 12500000 }] });
  assert.equal(tracks[0].id, "jf:s.l.t");
  assert.equal(tracks[0].durationMs, 1250);
  assert.equal(call("browse", { limit: 999 }).limit, 100);
  assert.equal(call("resolve", tracks[0]), "jf");
});

test("WebDAV selects directories and supported recordings by index", async () => {
  const call = await provider("nas");
  assert.deepEqual(call("browse", [{ directory: true }, { extension: "txt" }, { extension: "FLAC" }]), [0, 2]);
  assert.equal(call("resolve", { id: "nas:server.path" }), "nas");
  assert.throws(() => call("resolve", { id: "nas:server" }));
});

test("Local music normalizes queries and chooses index views", async () => {
  const call = await provider("files");
  const plan = call("search", { query: "  song\t   singer ", limit: 200 });
  assert.equal(plan.query, "song singer");
  assert.equal(plan.limit, 100);
  assert.deepEqual(plan.kinds, call("browse").views.map(view => view === "songs" ? "tracks" : view));
  assert.equal(call("resolve", { id: "file:track" }), "file");
});

test("Podcasts queries available services and removes duplicate episodes", async () => {
  const call = await provider("podcasts");
  assert.deepEqual(call("search", {}), []);
  assert.deepEqual(call("search", { youtube: true }), ["youtube-music"]);
  const ep = { id: "sp:e", episode: {} };
  assert.deepEqual(call("results", { episodes: [ep, ep, { id: "sp:t" }] }).episodes, [ep]);
  assert.equal(call("resolve", ep), "spotify");
});

test("public Spotify playlists appear without granting write access", async () => {
  const call = await provider("spotify");
  const items = [true, false, null].map((value, i) => ({ id: String(i), name: "List", public: value, owner: { id: "other" } }));
  const page = { playlists: { items } };
  for (const user of ["me", ""]) {
    const { playlists } = call("results", { page, user });
    assert.deepEqual(playlists.map(p => [p.id, p.editable, p.mine]), [["sp:0", false, false]]);
  }
});

test("YouTube parses abbreviated, grouped and localized view counts", async () => {
  const call = await provider("youtube");
  const counts = ["905M views", "1.2K views", "1,234,567 views", "1.5B views", "3.2万次观看", "39 watching", "No views"];
  const contents = counts.map((simpleText, i) => ({ videoRenderer: {
    videoId: String(i), title: { simpleText: "Sample" }, viewCountText: { simpleText },
  } }));
  const { videos } = call("results", [{ itemSectionRenderer: { contents } }]);
  assert.deepEqual(videos.map(v => v.plays), [905000000, 1200, 1234567, 1500000000, 32000, 0, 0]);
});

test("Jellyfin skips malformed artists and uses the album artist if needed", async () => {
  const call = await provider("jellyfin");
  const items = [null, { Id: "a", Name: "A", Artists: [null, " X ", 2] },
    { Id: "b", Name: "B", Artists: [null], AlbumArtist: " Y " }];
  assert.deepEqual(call("results", { items }).tracks.map(t => t.artists), [[{ name: "X" }], [{ name: "Y" }]]);
});

test("invalid episodes and shows cannot hide a valid episode with the same ID", async () => {
  const call = await provider("podcasts");
  const show = { id: "sp:e" };
  const episode = { ...show, episode: {} };
  assert.deepEqual(call("results", { podcasts: [show], episodes: [null, show, episode, episode] }),
    { podcasts: [show], episodes: [episode] });
});
