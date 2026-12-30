import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import activate from "../plugins/netease/index.js";

function toBuf(data) {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  throw new TypeError("bad bytes");
}

function modPow(base, exp, mod) {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

const cryptoAPI = {
  md5(data) {
    return crypto.createHash("md5").update(toBuf(data)).digest("hex");
  },
  sha256(data) {
    return crypto.createHash("sha256").update(toBuf(data)).digest("hex");
  },
  randomBytes(n) {
    return new Uint8Array(crypto.randomBytes(n));
  },
  aesEncrypt(data, key, iv, options = {}) {
    const mode = options.mode || "cbc";
    const cipher = crypto.createCipheriv(`aes-${toBuf(key).length * 8}-${mode}`, toBuf(key), mode === "cbc" ? toBuf(iv) : null);
    cipher.setAutoPadding(options.padding !== false);
    return new Uint8Array(Buffer.concat([cipher.update(toBuf(data)), cipher.final()]));
  },
  aesDecrypt(data, key, iv, options = {}) {
    const mode = options.mode || "cbc";
    const decipher = crypto.createDecipheriv(`aes-${toBuf(key).length * 8}-${mode}`, toBuf(key), mode === "cbc" ? toBuf(iv) : null);
    decipher.setAutoPadding(options.padding !== false);
    return new Uint8Array(Buffer.concat([decipher.update(toBuf(data)), decipher.final()]));
  },
  modPow(base, exp, mod) {
    return modPow(BigInt("0x" + base), BigInt("0x" + exp), BigInt("0x" + mod)).toString(16);
  },
  rsaEncryptNoPadding(data, modulus, exponent) {
    const n = BigInt("0x" + modulus);
    const m = BigInt("0x" + modulus);
    const e = BigInt("0x" + exponent);
    const value = BigInt("0x" + (Buffer.from(toBuf(data)).toString("hex") || "0")) % m;
    const outLen = (m.toString(2).length + 7) >> 3;
    return new Uint8Array(Buffer.from(modPow(value, e, n).toString(16).padStart(outLen * 2, "0"), "hex"));
  },
};

function makeMockAPI() {
  const store = new Map();
  const registered = { sources: [], lyrics: [], sidebar: [], pages: [] };
  const elements = {
    text: (text, options) => ({ ...options, type: "text", text: String(text) }),
    heading: (text) => ({ type: "heading", text: String(text) }),
    button: (label, onClick, options) => ({ ...options, type: "button", label: String(label), onClick }),
    row: (children, options) => ({ ...options, type: "row", children }),
    column: (children, options) => ({ ...options, type: "column", children }),
    canvas: (options) => ({ ...options, type: "canvas" }),
    image: (url, options) => ({ ...options, type: "image", url: String(url) }),
    spacer: (size) => ({ type: "spacer", size }),
    input: (options) => ({ ...options, type: "input" }),
  };
  const api = {
    crypto: cryptoAPI,
    sources: {
      register(src) {
        registered.sources.push(src);
        return () => {};
      },
      async search() {
        return [];
      },
    },
    lyrics: {
      registerProvider(p) {
        registered.lyrics.push(p);
        return () => {};
      },
    },
    player: { playTracks() {} },
    storage: {
      async get(key) {
        return store.get(key);
      },
      async set(key, value) {
        store.set(key, value);
      },
      async delete(key) {
        store.delete(key);
      },
    },
    ui: {
      toast() {},
      ...elements,
      addSidebarItem(item) {
        registered.sidebar.push(item);
        return () => {};
      },
      addPage(page) {
        registered.pages.push(page);
        return () => {};
      },
    },
  };
  return { api, registered, store };
}

const SONG = {
  id: 186016,
  name: "晴天",
  ar: [{ id: 6452, name: "周杰伦" }],
  al: { id: 18900, name: "叶惠美", picUrl: "https://p1.music.126.net/cover.jpg" },
  dt: 269000,
};

function jsonResponse(obj, headers = {}) {
  return {
    ok: true,
    status: 200,
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        for (const k of Object.keys(headers)) if (k.toLowerCase() === key) return headers[k];
        return null;
      },
      getSetCookie() {
        return headers["Set-Cookie"] || [];
      },
    },
    async text() {
      return JSON.stringify(obj);
    },
  };
}

test("netease plugin searches, resolves, exposes metadata and lyrics", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith("/weapi/cloudsearch/get/web")) {
      return jsonResponse({ code: 200, result: { songs: [SONG] } });
    }
    if (u.endsWith("/eapi/song/enhance/player/url/v1")) {
      return jsonResponse({
        code: 200,
        data: [{ id: SONG.id, code: 200, url: "http://m7.music.126.net/audio.flac", type: "flac", level: "hires", br: 999000, expi: 1200 }],
      });
    }
    if (u.endsWith("/weapi/song/lyric/v1")) {
      return jsonResponse({
        code: 200,
        lrc: { lyric: "[00:01.00]故事的小黄花\n[00:05.00]从出生那年就飘着" },
        tlyric: { lyric: "[00:01.00]The little yellow flower" },
        yrc: { lyric: "" },
      });
    }
    if (u.endsWith("/weapi/v1/album/18900")) {
      return jsonResponse({ code: 200, album: { id: 18900, name: "叶惠美", picUrl: "https://p1.music.126.net/cover.jpg", size: 1, artists: [{ id: 6452, name: "周杰伦" }] }, songs: [SONG] });
    }
    if (u.endsWith("/weapi/v1/artist/6452")) {
      return jsonResponse({ code: 200, artist: { id: 6452, name: "周杰伦", picUrl: "https://p1.music.126.net/artist.jpg" }, hotSongs: [SONG] });
    }
    if (u.endsWith("/weapi/artist/albums/6452")) {
      return jsonResponse({ code: 200, hotAlbums: [{ id: 18900, name: "叶惠美", picUrl: "https://p1.music.126.net/cover.jpg", size: 1 }] });
    }
    if (u.endsWith("/weapi/v6/playlist/detail")) {
      return jsonResponse({ code: 200, playlist: { id: 100, name: "歌单", coverImgUrl: "https://p1.music.126.net/pl.jpg", trackCount: 1, trackIds: [{ id: SONG.id }] } });
    }
    if (u.endsWith("/weapi/v3/song/detail")) {
      return jsonResponse({ code: 200, songs: [SONG], privileges: [{ id: SONG.id, pl: 320000 }] });
    }
    if (u.endsWith("/weapi/v1/discovery/simiSong")) {
      return jsonResponse({ code: 200, songs: [SONG, { ...SONG, id: 186017 }] });
    }
    if (u.endsWith("/weapi/search/suggest/keyword")) {
      return jsonResponse({ code: 200, result: { allMatch: [{ keyword: "晴天" }, { keyword: "晴天 周杰伦" }] } });
    }
    if (u.endsWith("/weapi/search/suggest/web")) {
      return jsonResponse({ code: 200, result: { order: ["songs"], songs: [SONG] } });
    }
    throw new Error("unexpected fetch " + u + " " + String(init && init.body).slice(0, 80));
  };

  try {
    const { api, registered } = makeMockAPI();
    const cleanup = activate(api);
    assert.equal(registered.sources.length, 1);
    assert.equal(registered.lyrics.length, 1);
    assert.equal(registered.pages.length, 0);
    assert.equal(registered.sidebar.length, 0);
    const src = registered.sources[0];
    assert.equal(src.id, "netease");
    assert.equal(src.selectQuality, true);
    for (const name of ["album", "artist", "playlist", "radio", "suggestions"]) {
      assert.equal(typeof src[name], "function", name);
    }

    const tracks = await src.search("晴天");
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].id, String(SONG.id));
    assert.equal(tracks[0].title, "晴天");
    assert.equal(tracks[0].artists[0].name, "周杰伦");
    assert.equal(tracks[0].album.id, "18900");
    assert.equal(tracks[0].artwork[0].url, "https://p1.music.126.net/cover.jpg?param=120y120");
    const firstCall = calls[0];
    assert.match(firstCall, /^https:\/\/music\.163\.com\/weapi\/cloudsearch\/get\/web$/);

    const audio = await src.resolve({ id: `pl:netease/netease:${SONG.id}`, title: "晴天", durationMs: SONG.dt }, { quality: "best" });
    assert.equal(audio.url, "https://m7.music.126.net/audio.flac");
    assert.equal(audio.mimeType, "audio/flac");
    assert.deepEqual(audio.qualityReport, { tier: "hires", kbps: 999 });
    assert.equal(audio.trackId, `pl:netease/netease:${SONG.id}`);

    const lyrics = await src.lyrics({ id: `pl:netease/netease:${SONG.id}` });
    assert.equal(lyrics.synced, true);
    assert.equal(lyrics.source, "网易云音乐");
    assert.equal(lyrics.lines.length, 2);
    assert.equal(lyrics.lines[0].timeMs, 1000);
    assert.equal(lyrics.lines[0].text, "故事的小黄花");
    assert.equal(lyrics.lines[0].translation, "The little yellow flower");

    const provider = await registered.lyrics[0].query({ id: `pl:netease/netease:${SONG.id}` }, { title: "晴天", artist: "周杰伦" });
    assert.equal(provider.lines[1].text, "从出生那年就飘着");

    const start = calls.length;
    await registered.lyrics[0].query({ id: "pl:other/other:123456" }, { title: "晴天", artist: "周杰伦" });
    assert.match(calls[start], /cloudsearch\/get\/web$/);

    const album = await src.album("18900");
    assert.equal(album.id, "18900");
    assert.equal(album.tracks[0].id, String(SONG.id));
    assert.equal(album.tracks[0].artwork[0].url, "https://p1.music.126.net/cover.jpg?param=120y120");

    const artist = await src.artist("6452");
    assert.equal(artist.name, "周杰伦");
    assert.equal(artist.topTracks.length, 1);
    assert.equal(artist.albums.length, 1);

    const playlist = await src.playlist("100");
    assert.equal(playlist.title, "歌单");
    assert.equal(playlist.tracks.length, 1);

    const radio = await src.radio({ id: `pl:netease/netease:${SONG.id}` });
    assert.equal(radio.length, 1);

    const suggestions = await src.suggestions("晴天");
    assert.deepEqual(suggestions.searches, ["晴天", "晴天 周杰伦"]);
    assert.equal(suggestions.tracks.length, 1);

    cleanup();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("netease native slots handle QR login, personal collections and roam", async () => {
  const origFetch = globalThis.fetch;
  const { api, registered, store } = makeMockAPI();
  let qrPayload;
  api.crypto = {
    ...api.crypto,
    aesEncrypt(data, key, iv, options) {
      if (options.mode === "ecb") qrPayload = JSON.parse(data.split("-36cd479b6b5-")[1]);
      return cryptoAPI.aesEncrypt(data, key, iv, options);
    },
  };
  const owned = { id: 100, name: "我的喜欢", coverImgUrl: "http://p1.music.126.net/my-likes.jpg", trackCount: 1, creator: { userId: 7, nickname: "歌迷" } };
  const saved = { id: 101, name: "收藏歌单", subscribed: true, creator: { userId: 8, nickname: "朋友" } };
  const pollCodes = [801, 802, 803, 800];
  globalThis.fetch = async (url, init) => {
    const { hostname, pathname: path } = new URL(url);
    switch (path) {
      case "/eapi/login/qrcode/unikey":
        assert.equal(hostname, "interfacepc.music.163.com");
        assert.equal(JSON.parse(qrPayload.header).os, "pc");
        assert.equal(qrPayload.type, 3);
        assert.doesNotMatch(init.headers.Cookie, /MUSIC_U=/);
        return jsonResponse({ code: 200, unikey: "key+test" });
      case "/eapi/login/qrcode/client/login": {
        const code = pollCodes.shift();
        assert.equal(hostname, "interfacepc.music.163.com");
        assert.equal(JSON.parse(qrPayload.header).os, "pc");
        assert.equal(qrPayload.type, 3);
        assert.equal(qrPayload.key, "key+test");
        assert.doesNotMatch(init.headers.Cookie, /MUSIC_U=/);
        return jsonResponse({ code }, code === 803 ? { "Set-Cookie": ["MUSIC_U=mock-session; Path=/"] } : {});
      }
      case "/weapi/w/nuser/account/get":
        assert.match(init.headers.Cookie, /MUSIC_U=mock-session/);
        return jsonResponse({ code: 200, profile: { userId: 7, nickname: "歌迷", vipType: 1, avatarUrl: "http://p1.music.126.net/avatar.jpg" } });
      case "/weapi/user/playlist":
        return jsonResponse({ code: 200, playlist: [saved, owned] });
      case "/weapi/playlist/list":
        return jsonResponse({ code: 200, playlists: [owned] });
      case "/weapi/toplist":
        return jsonResponse({ code: 200, list: [owned] });
      case "/weapi/v3/discovery/recommend/songs":
        assert.match(init.headers.Cookie, /MUSIC_U=mock-session/);
        return jsonResponse({ code: 200, data: { dailySongs: [SONG] } });
      case "/weapi/v1/discovery/recommend/resource":
        assert.match(init.headers.Cookie, /MUSIC_U=mock-session/);
        return jsonResponse({ code: 200, recommend: [saved] });
      case "/weapi/v6/playlist/detail":
        return jsonResponse({ code: 200, playlist: { ...owned, trackIds: [{ id: SONG.id }] } });
      case "/weapi/v3/song/detail":
        return jsonResponse({ code: 200, songs: [SONG], privileges: [{ id: SONG.id, pl: 320000 }] });
      default:
        throw new Error("unexpected fetch " + path);
    }
  };
  try {
    const cleanup = activate(api);
    const { auth, home, library, roamTags, roam } = registered.sources[0];
    assert.deepEqual(await auth.status(), { signedIn: false });
    assert.deepEqual(await library.playlists(), []);
    assert.deepEqual(await roam("liked"), []);
    assert.deepEqual((await home()).map(({ key }) => key), ["charts"]);
    const { key, url } = await auth.qr.start();
    assert.equal(key, "key+test");
    assert.equal(new URL(url).searchParams.get("codekey"), key);
    for (const status of ["waiting", "confirm", "signedIn"]) {
      assert.deepEqual(await auth.qr.poll(key), { status });
    }
    assert.equal(store.get("musicU"), "mock-session");
    assert.deepEqual(await auth.status(), {
      signedIn: true, id: "7", name: "歌迷", avatar: "https://p1.music.126.net/avatar.jpg", benefit: "VIP",
    });
    const lists = await library.playlists();
    assert.deepEqual(lists.map(({ id, saved, mine }) => [id, saved, mine]), [["101", true, false], ["100", false, true]]);
    assert.deepEqual(lists[1].artwork, [
      { url: "https://p1.music.126.net/my-likes.jpg?param=120y120", width: 120, height: 120 },
      { url: "https://p1.music.126.net/my-likes.jpg?param=544y544", width: 544, height: 544 },
    ]);
    assert.equal((await library.liked())[0].id, String(SONG.id));
    const [recommend, daily, charts] = await home();
    assert.equal(daily.tracks[0].id, String(SONG.id));
    assert.equal(recommend.key, "recommend");
    assert.equal(recommend.playlists[0].title, "每日推荐");
    assert.equal(recommend.playlists[1].id, String(saved.id));
    assert.equal(charts.playlists[0].id, String(owned.id));
    assert.equal((await roam("liked"))[0].id, String(SONG.id));
    assert.ok((await roamTags()).includes("摇滚"));
    assert.equal((await roam("摇滚"))[0].id, String(SONG.id));
    assert.deepEqual(await auth.qr.poll(key), { status: "expired" });
    await auth.signOut();
    assert.equal(store.has("musicU"), false);
    assert.deepEqual(await auth.status(), { signedIn: false });
    cleanup();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("NetEase groups daily songs into one playlist and preserves their order", async (t) => {
  const { api, registered, store } = makeMockAPI();
  store.set("musicU", "test-session");
  t.after(activate(api));
  const { auth, home, playlist } = registered.sources[0];
  const songs = [{ id: 42, name: "Intro" }, null, SONG];
  let dailyRequests = 0;
  let failRecommendations = false;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/recommend/songs")) {
      dailyRequests++;
      return jsonResponse({ code: 200, data: { dailySongs: songs } });
    }
    if (url.endsWith("/recommend/resource")) {
      if (failRecommendations) throw new Error("recommendations unavailable");
      return jsonResponse({ code: 200, recommend: [{ id: 99, name: "Mix" }] });
    }
    assert.ok(url.endsWith("/toplist"));
    return jsonResponse({ code: 200, list: [{ id: 77, name: "Chart" }] });
  });

  const shelves = await home();
  assert.deepEqual(shelves.map(s => s.key), ["recommend", "for-you", "charts"]);
  assert.deepEqual(shelves[0].playlists.map(p => p.title), ["每日推荐", "Mix"]);
  assert.equal(shelves[0].tracks, undefined);
  assert.deepEqual(shelves[1].tracks.map(t => t.id), ["42", String(SONG.id)]);
  const card = shelves[0].playlists[0];
  assert.equal(card.trackCount, 2);
  assert.equal(card.tracks.length, 0);
  assert.match(card.artwork[0].url, /cover.jpg/);
  const detail = await playlist(card.id);
  assert.equal(detail.id, card.id);
  assert.deepEqual(detail.tracks.map(t => t.id), ["42", String(SONG.id)]);
  assert.equal(dailyRequests, 1);

  failRecommendations = true;
  songs.reverse();
  const [updated] = await home();
  assert.equal(updated.key, "recommend");
  assert.equal(updated.playlists.length, 1);
  const next = updated.playlists[0];
  assert.notEqual(next.id, card.id);
  await assert.rejects(playlist(card.id), /已更新/);
  assert.deepEqual((await playlist(next.id)).tracks.map(t => t.id), [String(SONG.id), "42"]);
  await auth.signOut();
  await assert.rejects(playlist(next.id), /登录/);
});

test("missing daily songs leave the other NetEase shelves intact", async (t) => {
  const { api, registered, store } = makeMockAPI();
  store.set("musicU", "test-session");
  t.after(activate(api));
  let fail = false;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/recommend/songs")) {
      if (fail) throw new Error("daily unavailable");
      return jsonResponse({ code: 200, data: { dailySongs: [] } });
    }
    if (url.endsWith("/recommend/resource")) return jsonResponse({ code: 200, recommend: [{ id: 99, name: "Mix" }] });
    return jsonResponse({ code: 200, list: [{ id: 77, name: "Chart" }] });
  });
  for (const offline of [false, true]) {
    fail = offline;
    const shelves = await registered.sources[0].home();
    assert.deepEqual(shelves.map(s => s.playlists.map(p => p.id)), [["99"], ["77"]]);
  }
});

test("NetEase structured credits stay out of lyrics and translations", async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  const credit = '{"t":0,"c":[{"tx":"作词: "},{"tx":"作者"}]}';
  const publisher = '{"t":220177,"c":[{"tx":"OP: "},{"tx":"公司"}]}';
  const data = {
    code: 200,
    lrc: { lyric: `${credit}\n[00:00.00]开头\n[00:03.00]下一句\n${publisher}` },
    tlyric: { lyric: `[00:00.00]${credit}\n[00:03.00]Next` },
  };
  globalThis.fetch = async () => jsonResponse(data);
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const track = { id: `pl:netease/netease:${SONG.id}` };
  const result = await registered.sources[0].lyrics(track);
  assert.deepEqual(result.lines, [
    { timeMs: 0, text: "开头" },
    { timeMs: 3000, text: "下一句", translation: "Next" },
  ]);
  data.yrc = { lyric: `${credit}\n[0,500](0,500,0)开头` };
  data.ytlrc = { lyric: `${publisher}\n[00:03.00]Next` };
  const timed = await registered.sources[0].lyrics(track);
  assert.equal(timed.lines[0].translation, undefined);
  assert.equal(timed.lines[0].words[0].text, "开头");
  data.yrc = null;
  data.lrc.lyric = `${credit}\n{"c":[{"tx":"作词: "},{"tx":"无"}]}\n{合唱}\n普通歌词`;
  const plain = await registered.sources[0].lyrics(track);
  assert.deepEqual(plain.lines.map(line => line.text), ["{合唱}", "普通歌词"]);
});

test("recording metadata separates song styles, mood labels and language", async (t) => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok(String(url).endsWith("/weapi/song/play/about/block/page"));
    const resource = (title) => ({ uiElement: { mainTitle: { title } } });
    return jsonResponse({ code: 200, data: { blocks: [{
      code: "SONG_PLAY_ABOUT_SONG_BASIC",
      creatives: [
        { creativeType: "songBizTag", resources: ["治愈", "KTV", "治愈", "学习", "思念"].map(resource) },
        { creativeType: "songTag", resources: [resource("摇滚-日系摇滚"), resource("二次元-动漫原声")] },
        { creativeType: "language", uiElement: { textLinks: [{ text: "日语" }] } },
      ],
    }] } });
  });
  assert.deepEqual(await registered.sources[0].metadata("123"), {
    genres: ["摇滚-日系摇滚", "二次元-动漫原声"], language: "日语", tags: ["治愈", "KTV", "治愈", "学习", "思念"],
    moods: ["comforting", "longing"],
  });
});

test("NetEase distinguishes trial playback from full access", async (t) => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ code: 200, data: [
    { id: 1, code: 200, fee: 1, url: "https://music.126.net/full" },
    { id: 2, code: 200, url: "https://music.126.net/trial", freeTrialInfo: { end: 30 } },
    { id: 3, code: 403 },
  ] }));
  assert.deepEqual(await registered.sources[0].availabilityBatch(["1", "2", "3"]), [
    { id: "1", state: "playable" }, { id: "2", state: "preview" }, { id: "3", state: "restricted" },
  ]);
});

test("Bilibili lyrics match the current part by title and duration, not the uploader", async (t) => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const songs = [
    { ...SONG, id: 1, name: "呼吸决定", dt: 255000 },
    { ...SONG, id: 2, name: "Departures〜あなたにおくるアイの歌〜", dt: 95000 },
  ];
  let requests = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/cloudsearch/get/web")) return jsonResponse({ code: 200, result: { songs } });
    assert.ok(url.endsWith("/song/lyric/v1"));
    requests++;
    return jsonResponse({ code: 200, lrc: { lyric: "[00:01.00]Matched" } });
  });
  const provider = registered.lyrics[0];
  const track = {
    id: "pl:bilibili/bilibili:BV1zQq5BeEJm",
    title: "【阿梓】Departures~あなたにおくるあいの歌~",
    durationMs: 255000,
  };
  const query = { title: track.title, artist: "阿梓从小就很可爱" };
  assert.equal(await provider.query(track, query), null);
  assert.equal(requests, 0);
  songs.push({ ...songs[1], id: 3, dt: 255013 });
  assert.equal((await provider.query(track, query)).lines[0].text, "Matched");
  const part = { ...track, id: `${track.id}.42`, title: "合集 — 晴天", durationMs: SONG.dt };
  assert.equal(await provider.query(part, query), null);
  songs.push(SONG);
  assert.equal((await provider.query(part, query)).lines[0].text, "Matched");
  assert.equal(requests, 2);
  const upload = { ...part, title: "【4K】周杰伦《晴天》【高音质】" };
  assert.equal((await provider.query(upload, query)).lines[0].text, "Matched");
  const parsed = { parsedTitle: true, title: "晴天", artist: "周杰伦" };
  assert.equal((await provider.query({ ...part, title: "P03 周杰伦-晴天 歌词版" }, parsed)).lines[0].text, "Matched");
  assert.equal(await provider.query(part, { ...parsed, artist: "另一位歌手" }), null);
  let ranked = 0;
  const rankedQuery = { ...parsed, rankSongs(rows) {
    ranked++;
    return ranked === 1 ? [] : [rows.findIndex(song => song.title === "晴天")];
  } };
  assert.equal((await provider.query(part, rankedQuery)).lines[0].text, "Matched");
  assert.equal(ranked, 2);
});

test("Bilibili official MV credits retain the recording version and artist", async (t) => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const track = {
    id: "pl:bilibili/bilibili:BV1zQq5BeEJm",
    title: "【Official Music Video】春日影(MyGO!!!!! ver.) / MyGO!!!!!【原创歌曲】",
    durationMs: 260000,
  };
  const songs = [
    { ...SONG, id: 1, name: "春日影", ar: [{ name: "CRYCHIC" }], dt: 257840 },
    { ...SONG, id: 2, name: "春日影 (MyGO!!!!! ver.)", ar: [{ name: "Cover" }], dt: 260000 },
  ];
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/cloudsearch/get/web")) return jsonResponse({ code: 200, result: { songs } });
    assert.ok(url.endsWith("/song/lyric/v1"));
    return jsonResponse({ code: 200, lrc: { lyric: "[00:01.00]Matched" } });
  });
  const provider = registered.lyrics[0];
  assert.equal(await provider.query(track, {}), null);
  songs.push({ ...songs[1], id: 3, ar: [{ name: "MyGO!!!!!" }], dt: 256613 });
  assert.equal((await provider.query(track, {})).lines[0].text, "Matched");
});

test("NetEase changes one favorite only for the confirmed account and session", async (t) => {
  const { api, registered, store } = makeMockAPI();
  store.set("musicU", "mock-session");
  let body;
  api.crypto = {
    ...cryptoAPI,
    aesEncrypt(data, ...args) {
      if (typeof data === "string" && data.startsWith("{")) body = JSON.parse(data);
      return cryptoAPI.aesEncrypt(data, ...args);
    },
  };
  const cleanup = activate(api);
  t.after(cleanup);
  const { library, auth } = registered.sources[0];
  const writes = [];
  const reads = [];
  let userId = 7, code = 200, logout = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "POST");
    assert.match(init.headers.Cookie, /MUSIC_U=mock-session/);
    if (url.endsWith("/weapi/w/nuser/account/get")) {
      if (logout) await auth.signOut();
      return jsonResponse(userId ? { code: 200, profile: { userId } } : { code: 301 });
    }
    if (url.endsWith("/weapi/song/like/get")) {
      reads.push(body.uid);
      return jsonResponse({ code: 200, ids: writes.at(-1)[1] ? [123] : [] });
    }
    assert.equal(new URL(url).pathname, "/weapi/radio/like");
    writes.push([body.trackId, body.like]);
    return jsonResponse({ code });
  });
  const set = (liked) => library.setLiked("123", liked, "7");
  await set(true);
  await set(false);
  assert.deepEqual(writes, [["123", true], ["123", false]]);
  code = 403;
  await assert.rejects(set(true), /403/);
  await assert.rejects(set("false"), /无效/);
  await assert.rejects(library.setLiked("../123", true, "7"), /无效/);
  for (userId of [8, 0, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(set(true), /账号已变更/);
  }
  userId = 7;
  logout = true;
  await assert.rejects(set(true), /账号已变更/);
  await assert.rejects(set(true), /扫码登录/);
  assert.equal(writes.length, 3);
  assert.deepEqual(reads, ["7", "7"]);
});

test("NetEase never repeats a write when its confirmation is inconclusive", async (t) => {
  const { api, registered, store } = makeMockAPI();
  store.set("musicU", "mock-session");
  t.after(activate(api));
  const { library, auth } = registered.sources[0];
  let writes = 0;
  let read;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(init.headers.Cookie, /MUSIC_U=mock-session/);
    if (url.endsWith("/weapi/w/nuser/account/get")) return jsonResponse({ code: 200, profile: { userId: 7 } });
    if (url.endsWith("/weapi/radio/like")) {
      writes++;
      return jsonResponse({ code: 200 });
    }
    assert.equal(new URL(url).pathname, "/weapi/song/like/get");
    return read();
  });
  const set = liked => library.setLiked("123", liked, "7");
  read = () => jsonResponse({ code: 200, ids: [...Array(5000).fill(456), "123"] });
  await set(true);
  await assert.rejects(set(false), /无法确认/);
  read = () => jsonResponse({ code: 200, ids: [] });
  await assert.rejects(set(true), /无法确认/);
  for (const ids of [undefined, [null], [Number.MAX_SAFE_INTEGER + 1]]) {
    read = () => jsonResponse({ code: 200, ids });
    await assert.rejects(set(false), /无法确认/);
  }
  read = () => jsonResponse({ code: 301 });
  await assert.rejects(set(false), /已过期/);
  read = () => ({ ...jsonResponse({ code: 200, ids: [] }), ok: false, status: 503 });
  await assert.rejects(set(false), { code: "UNAVAILABLE", message: /无法确认/ });
  read = () => { throw new Error("offline"); };
  await assert.rejects(set(false), /offline/);
  read = async () => {
    await auth.signOut();
    return jsonResponse({ code: 200, ids: [] });
  };
  await assert.rejects(set(false), /无法确认/);
  assert.equal(writes, 10);
});

test("netease reports authentication, throttling and invalid responses", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const source = registered.sources[0];
  let calls = 0;
  let response = jsonResponse({ code: 301 });
  t.mock.method(globalThis, "fetch", async () => { calls++; return response; });
  await assert.rejects(source.search("test"), { code: "AUTH_EXPIRED" });
  response = { status: 429 };
  await assert.rejects(source.search("test"), { code: "RATE_LIMITED" });
  response = { status: 401 };
  await assert.rejects(source.search("test"), { code: "AUTH_REQUIRED" });
  response = { status: 403 };
  await assert.rejects(source.search("test"), { code: "PERMISSION_DENIED" });
  assert.equal(calls, 4, "don't retry a second endpoint after authentication errors or throttling");
  response = { status: 200, text: async () => "invalid" };
  await assert.rejects(source.search("test"), { code: "INVALID_RESPONSE" });
  response = jsonResponse({ code: 200, result: { songs: [] } });
  assert.deepEqual(await source.search("test"), []);
});

test("NetEase advances by raw search rows and stops at songCount", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const source = registered.sources[0];
  const pages = [[SONG, { ...SONG, id: null }], [{ ...SONG, id: 123 }]];
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ code: 200, result: { songs: pages.shift(), songCount: 3 } }));
  const first = await source.search("test", { limit: 2 });
  assert.equal(first.nextCursor, "2");
  assert.equal(first.tracks.length, 1);
  const last = await source.search("test", { limit: 2, cursor: first.nextCursor });
  assert.equal(last.tracks[0].id, "123");
  assert.equal(last.nextCursor, undefined);
  await assert.rejects(source.search("test", { cursor: "-1" }), { code: "INVALID_RESPONSE" });
});

test("NetEase pages public song comments without sending the saved session", async t => {
  const { api, registered, store } = makeMockAPI();
  store.set("musicU", "private");
  t.after(activate(api));
  const { comments } = registered.sources[0];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls++;
    assert.equal(new URL(url).pathname, "/weapi/v1/resource/comments/R_SO_4_123");
    assert.doesNotMatch(init.headers.Cookie, /MUSIC_U|private/);
    return jsonResponse(calls === 1 ? { code: 200, more: true, comments: [
      { commentId: "9876543210123456789", content: "Hello", user: { nickname: "A", userId: 9 }, time: 1700000000000, likedCount: 3 },
      { commentId: 2, content: "" },
    ] } : { code: 200, more: false, comments: [] });
  });
  const first = await comments("123", { limit: 20 });
  assert.deepEqual(first, { items: [{ id: "9876543210123456789", author: "A", text: "Hello", timeMs: 1700000000000, likes: 3 }], nextCursor: "2" });
  assert.deepEqual(await comments("123", { limit: 20, cursor: first.nextCursor }), { items: [] });
  await assert.rejects(comments("../123", { limit: 20 }), { code: "NOT_FOUND" });
  assert.equal(calls, 2);
});

test("NetEase likes keep ID order, fetch details on demand and survive a failed refresh", async t => {
  const { api, registered, store } = makeMockAPI();
  store.set("musicU", "test-login");
  t.after(activate(api));
  const { library, auth } = registered.sources[0];
  let lists = 0, details = 0, fail = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(init.headers.Cookie, /MUSIC_U=test-login/);
    switch (new URL(url).pathname) {
      case "/weapi/w/nuser/account/get": return jsonResponse({ code: 200, profile: { userId: 71 } });
      case "/weapi/user/playlist": return jsonResponse({ code: 200, playlist: [{ id: 9, creator: { userId: 71 } }] });
      case "/weapi/v6/playlist/detail":
        lists++;
        return jsonResponse({ code: 200, playlist: { id: 9, trackIds: [4, 2, 7].map(id => ({ id })) } });
      case "/weapi/v3/song/detail":
        details++;
        if (fail) return jsonResponse({ code: 429 });
        return jsonResponse({ code: 200, songs: [2, 7, 4, 999].map(id => ({ id, name: "Track" })) });
      default: assert.fail(url);
    }
  });
  const first = await library.likedPage({ limit: 2 });
  assert.deepEqual(first.tracks.map(t => t.id), ["4", "2"]);
  assert.equal(details, 1);
  assert.match(first.nextCursor, /^\d+:2$/);
  fail = true;
  await assert.rejects(library.likedPage({ limit: 2 }), { code: "RATE_LIMITED" });
  fail = false;
  const second = await library.likedPage({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.tracks.map(t => t.id), ["7"]);
  assert.equal(second.nextCursor, undefined);
  assert.equal(lists, 2);
  assert.equal(details, 3);
  await library.likedPage({ limit: 2 });
  await assert.rejects(library.likedPage({ limit: 2, cursor: first.nextCursor }), { code: "UNAVAILABLE" });
  await auth.signOut();
  await assert.rejects(library.likedPage({ limit: 2, cursor: first.nextCursor }), { code: "AUTH_REQUIRED" });
});

test("NetEase playlist pages reuse embedded rows, preserve repeats and isolate concurrent opens", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const { playlistPage, auth } = registered.sources[0];
  let headers = 0, details = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (new URL(url).pathname === "/weapi/v6/playlist/detail") {
      headers++;
      return jsonResponse({ code: 200, playlist: {
        id: 71, name: "Playlist", trackIds: [2, 1, 2, 4].map(id => ({ id })),
        tracks: [1, 2].map(id => ({ id, name: "Track " + id })),
      } });
    }
    assert.equal(new URL(url).pathname, "/weapi/v3/song/detail");
    details++;
    if (details === 1) return jsonResponse({ code: 429 });
    return jsonResponse({ code: 200, songs: [4, 2].map(id => ({ id, name: "Track " + id })) });
  });
  const a = await playlistPage("71", { limit: 2 });
  const b = await playlistPage("71", { limit: 2 });
  assert.equal(a.trackCount, 4);
  assert.deepEqual(a.tracks.map(t => t.id), ["2", "1"]);
  assert.notEqual(a.nextCursor, b.nextCursor);
  assert.equal(details, 0);
  const next = { limit: 2, cursor: a.nextCursor };
  await assert.rejects(playlistPage("72", next), { code: "UNAVAILABLE" });
  await assert.rejects(playlistPage("71", next), { code: "RATE_LIMITED" });
  const last = await playlistPage("71", next);
  assert.deepEqual(last.tracks.map(t => t.id), ["2", "4"]);
  assert.equal(last.nextCursor, undefined);
  assert.equal(headers, 2);
  assert.equal(details, 2);
  await auth.signOut();
  await assert.rejects(playlistPage("71", next), { code: "UNAVAILABLE" });
});

function mockLibrary(t, respond) {
  const { api, registered, store } = makeMockAPI();
  store.set("musicU", "test-login");
  let body;
  api.crypto = {
    ...cryptoAPI,
    aesEncrypt(data, ...args) {
      if (typeof data === "string" && data.startsWith("{")) body = JSON.parse(data);
      return cryptoAPI.aesEncrypt(data, ...args);
    },
  };
  t.after(activate(api));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(init.headers.Cookie, /MUSIC_U=test-login/);
    const path = new URL(url).pathname.slice("/weapi".length);
    if (path === "/w/nuser/account/get") return jsonResponse({ code: 200, profile: { userId: 71 } });
    return jsonResponse({ code: 200, ...await respond(path, body) });
  });
  return registered.sources[0];
}

test("NetEase chooses the account's special playlist and keeps likes ordered across readers", async t => {
  let lists = 0;
  const { library, roam } = mockLibrary(t, (path, body) => {
    if (path === "/user/playlist") {
      lists++;
      return { playlist: [
        { id: 1, specialType: 5, creator: { userId: 72 } },
        { id: 2, specialType: 0, name: "我喜欢的音乐", creator: { userId: 71 } },
        { id: 3, specialType: 5, name: "Favorites", creator: { userId: 71 } },
      ] };
    }
    if (path === "/v6/playlist/detail") {
      assert.equal(String(body.id), "3");
      return { playlist: { id: 3, trackIds: [6, 4, "6", 5].map(id => ({ id })) } };
    }
    assert.equal(path, "/v3/song/detail");
    const ids = JSON.parse(body.c).map(row => row.id);
    assert.equal(new Set(ids).size, ids.length);
    return { songs: [5, 6, 4, 999].map(id => ({ id, name: "Track" })), privileges: [{ id: 6, pl: 0 }] };
  });
  await library.playlists();
  const first = await library.likedPage({ limit: 2 });
  const next = await library.likedPage({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual([...first.tracks, ...next.tracks].map(t => t.id), ["6", "4", "5"]);
  assert.deepEqual((await library.liked()).map(t => t.id), ["6", "4", "5"]);
  assert.deepEqual((await roam("liked")).map(t => t.id).sort(), ["4", "5"]);
  assert.equal(lists, 1);
});

test("NetEase uses account likes when the playlist is ambiguous and rejects malformed IDs", async t => {
  let ids = [5, 2];
  const { library } = mockLibrary(t, (path, body) => {
    if (path === "/user/playlist") return { playlist: [1, 2].map(id => ({ id, creator: { userId: 71 } })) };
    if (path === "/song/like/get") {
      assert.equal(body.uid, "71");
      return { ids };
    }
    assert.equal(path, "/v3/song/detail");
    return { songs: [2, 5, 8].map(id => ({ id, name: "Track" })) };
  });
  assert.deepEqual((await library.liked()).map(t => t.id), ["5", "2"]);
  ids = [0];
  await assert.rejects(library.likedPage({ limit: 2 }), { code: "INVALID_RESPONSE" });
  ids = [];
  assert.deepEqual(await library.liked(), []);
});

test("NetEase whole playlists reuse embedded tracks and fetch only distinct missing IDs", async t => {
  let details = 0;
  const { playlist } = mockLibrary(t, (path, body) => {
    if (path === "/v6/playlist/detail") return { playlist: {
      id: 3, name: "List", trackIds: [4, 1, 2, 1, 4].map(id => ({ id })), tracks: [{ id: 4, name: "Four" }],
    } };
    assert.equal(path, "/v3/song/detail");
    assert.deepEqual(JSON.parse(body.c), [{ id: 1 }, { id: 2 }]);
    details++;
    return { songs: [2, 1, 9].map(id => ({ id, name: "Track" })) };
  });
  assert.deepEqual((await playlist("3")).tracks.map(t => t.id), ["4", "1", "2", "1", "4"]);
  assert.equal(details, 1);
});

test("NetEase stops reading the old account between batches after sign-out", async t => {
  let details = 0;
  const { library, auth } = mockLibrary(t, async path => {
    if (path === "/user/playlist") return { playlist: [{ id: 3, specialType: 5, creator: { userId: 71 } }] };
    if (path === "/v6/playlist/detail") return { playlist: { id: 3, trackIds: Array.from({ length: 501 }, (_, i) => ({ id: i + 1 })) } };
    assert.equal(path, "/v3/song/detail");
    details++;
    await auth.signOut();
    return { songs: [{ id: 1, name: "Track" }] };
  });
  await assert.rejects(library.liked(), { code: "UNAVAILABLE" });
  assert.equal(details, 1);
  assert.deepEqual(await library.liked(), []);
});

test("NetEase rechecks a stale playlist hint and never returns another owner's songs", async t => {
  let lists = 0;
  const { library } = mockLibrary(t, path => {
    if (path === "/user/playlist") return { playlist: [{ id: ++lists, specialType: 5, userId: 71 }] };
    if (path === "/v6/playlist/detail") return { playlist: {
      id: lists, creator: { userId: lists === 1 ? 72 : 71 }, trackIds: [{ id: 3 }],
    } };
    assert.equal(path, "/v3/song/detail");
    return { songs: [{ id: 3, name: "Track" }] };
  });
  await assert.rejects(library.liked(), { code: "INVALID_RESPONSE" });
  assert.deepEqual((await library.liked()).map(t => t.id), ["3"]);
  assert.equal(lists, 2);
});

test("NetEase ignores a late storage read after logout", async t => {
  const { api, registered } = makeMockAPI();
  let finish;
  api.storage.get = () => new Promise(resolve => { finish = resolve; });
  t.after(activate(api));
  const { library, auth } = registered.sources[0];
  t.mock.method(globalThis, "fetch", async () => assert.fail("used a stale session"));
  const reading = library.liked();
  await auth.signOut();
  finish("old-login");
  assert.deepEqual(await reading, []);
  assert.deepEqual(await auth.status(), { signedIn: false });
});

test("NetEase can refresh likes while roam is waiting for details", async t => {
  let resume, started;
  const pending = new Promise(resolve => { started = resolve; });
  let details = 0;
  const { library, roam } = mockLibrary(t, async path => {
    if (path === "/user/playlist") return { playlist: [{ id: 3, specialType: 5, userId: 71 }] };
    if (path === "/v6/playlist/detail") return { playlist: { id: 3, trackIds: [{ id: 9 }, { id: 8 }] } };
    assert.equal(path, "/v3/song/detail");
    if (++details === 1) {
      started();
      await new Promise(resolve => { resume = resolve; });
    }
    return { songs: [8, 9].map(id => ({ id, name: "Track" })) };
  });
  const roaming = roam("liked");
  await pending;
  const page = await library.likedPage({ limit: 1 });
  resume();
  assert.deepEqual((await roaming).map(row => row.id).sort(), ["8", "9"]);
  const rest = await library.likedPage({ limit: 1, cursor: page.nextCursor });
  assert.deepEqual(rest.tracks.map(row => row.id), ["8"]);
});

test("NetEase invalidates the page opened during a favorite write", async t => {
  let cursor;
  const { library } = mockLibrary(t, async path => {
    if (path === "/radio/like") {
      const first = await library.likedPage({ limit: 1 });
      cursor = first.nextCursor;
      return {};
    }
    if (path === "/song/like/get") return { ids: [8] };
    if (path === "/user/playlist") return { playlist: [{ id: 3, specialType: 5, userId: 71 }] };
    if (path === "/v6/playlist/detail") return { playlist: { id: 3, trackIds: [{ id: 9 }, { id: 8 }] } };
    assert.equal(path, "/v3/song/detail");
    return { songs: [8, 9].map(id => ({ id, name: "Track" })) };
  });
  await library.setLiked("9", false, "71");
  assert.ok(cursor);
  await assert.rejects(library.likedPage({ limit: 1, cursor }), { code: "UNAVAILABLE" });
});

test("NetEase merges missing detail in search order and only searches playlists on page one", async t => {
  const { api, registered } = makeMockAPI();
  api.sources.searchPlaylists = true;
  let params;
  api.crypto = { ...cryptoAPI, aesEncrypt(data, ...args) {
    if (typeof data === "string" && data.startsWith("{")) params = JSON.parse(data);
    return cryptoAPI.aesEncrypt(data, ...args);
  } };
  t.after(activate(api));
  const { search } = registered.sources[0];
  let lists = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/song/detail")) {
      assert.deepEqual(JSON.parse(params.c), [{ id: 2 }, { id: 3 }]);
      return jsonResponse({ code: 200, songs: [{ id: 99, name: "Other" }, { id: 3, name: "Full" }] });
    }
    if (params.type === 1000) {
      lists++;
      return jsonResponse({ code: 200, result: { playlists: [{ id: 7, name: "List" }] } });
    }
    const songs = params.offset ? [SONG] : [SONG, { id: 2, name: "Partial" }, { id: 3 }];
    return jsonResponse({ code: 200, result: { songs, songCount: 4 } });
  });
  const first = await search("test", { limit: 3 });
  assert.deepEqual(first.tracks.map(t => t.title), [SONG.name, "Partial", "Full"]);
  assert.equal(first.playlists[0].id, "7");
  assert.equal((await search("test", { limit: 3, cursor: first.nextCursor })).nextCursor, undefined);
  assert.equal(lists, 1);
});

test("NetEase artist pages separate releases and load songs by raw offset", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const source = registered.sources[0];
  let albums = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/v1/artist/7")) return jsonResponse({ code: 200, artist: { id: 7, name: "A" } });
    if (url.endsWith("/artist/albums/7")) return jsonResponse({ code: 200, more: !albums++, hotAlbums: albums === 1
      ? [{ id: 1, name: "Album" }] : [{ id: 1, name: "Album" }, { id: 2, name: "EP", type: "EP" }] });
    const q = new URL(url).searchParams;
    assert.equal(q.get("id"), "7");
    assert.equal(init.headers.Cookie, undefined);
    const offset = Number(q.get("offset"));
    return jsonResponse({ code: 200, total: 3, more: !offset, songs: offset ? [SONG] : [SONG, null] });
  });
  const artist = await source.artist("7");
  assert.equal(artist.albums.length, 1);
  assert.equal(artist.singles[0].kind, "ep");
  const first = await source.playlistPage(artist.songsId, { limit: 2 });
  assert.equal(first.nextCursor, "2");
  assert.equal((await source.playlistPage(artist.songsId, { limit: 2, cursor: first.nextCursor })).nextCursor, undefined);
  await assert.rejects(source.artist("../7"), { code: "NOT_FOUND" });
});

test("NetEase foreign lyrics reject another version, respect ranking and filter radio seeds", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const rows = [{ ...SONG, id: 1, name: "Demo (Live)" }, { ...SONG, id: 2, name: "Demo" }];
  let requests = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/simiSong")) return jsonResponse({ code: 200, songs: [...rows, rows[1]] });
    if (url.endsWith("/song/lyric/v1")) {
      requests++;
      return jsonResponse({ code: 200, lrc: { lyric: "[00:01.00]Fixture" } });
    }
    return jsonResponse({ code: 200, result: { songs: rows } });
  });
  const { query } = registered.lyrics[0];
  const track = { id: "other:9" };
  assert.equal(await query(track, { title: "Demo", durationMs: 10000 }), null);
  assert.equal(await query(track, { title: "Demo", rankSongs: () => [] }), null);
  assert.ok(await query(track, { title: "Demo", rankSongs: () => [1] }));
  assert.equal(requests, 1);
  assert.deepEqual((await registered.sources[0].radio({ id: "1" })).map(t => t.id), ["2"]);
});

test("NetEase quality selection verifies song identity and keeps the highest bitrate at equal tier", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const { resolve } = registered.sources[0];
  let calls = 0, wrong = false;
  t.mock.method(globalThis, "fetch", async () => {
    const br = ++calls === 1 ? 320000 : 256000;
    const row = { id: 1, code: 200, type: "mp3", level: "exhigh", br, url: "https://m7.music.126.net/fixture" };
    return jsonResponse({ code: 200, data: wrong ? [row] : [row, { ...row, id: 2 }] });
  });
  const audio = await resolve({ id: "2" });
  assert.equal(audio.qualityReport.kbps, 320);
  assert.equal(calls, 2);
  wrong = true;
  await assert.rejects(resolve({ id: "2" }, { quality: "saver" }), { code: "INVALID_RESPONSE" });
  assert.equal(calls, 3);
});

test("NetEase LRC accepts colon millisecond separators", async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  globalThis.fetch = async () => jsonResponse({
    code: 200,
    lrc: { lyric: "[00:02:92]浮つく心臓、数mm\n[00:05.44]私の気持ちを送信中..." },
    tlyric: { lyric: "[00:02:92]浮躁的心脏，数毫米\n[00:05.44]正在发送我的心意..." },
  });
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const result = await registered.sources[0].lyrics({ id: `pl:netease/netease:${SONG.id}` });
  assert.equal(result.synced, true);
  assert.deepEqual(result.lines, [
    { timeMs: 2920, text: "浮つく心臓、数mm", translation: "浮躁的心脏，数毫米" },
    { timeMs: 5440, text: "私の気持ちを送信中...", translation: "正在发送我的心意..." },
  ]);
});

test("QR approval arriving after logout or refresh cannot restore the previous session", async (t) => {
  const { api, registered, store } = makeMockAPI();
  activate(api);
  const { auth } = registered.sources[0];
  let started, release;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/unikey")) return jsonResponse({ code: 200, unikey: "key" });
    started();
    await new Promise(resolve => { release = resolve; });
    return jsonResponse({ code: 803 }, { "Set-Cookie": ["MUSIC_U=stale; Path=/"] });
  });
  for (const invalidate of [auth.signOut, auth.qr.start]) {
    const { key } = await auth.qr.start();
    const ready = new Promise(resolve => { started = resolve; });
    const pending = auth.qr.poll(key);
    await ready;
    await invalidate();
    release();
    assert.equal((await pending).status, "expired");
    assert.equal(store.size, 0);
  }
});
