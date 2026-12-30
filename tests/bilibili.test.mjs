import assert from "node:assert/strict";
import test from "node:test";
import activate from "../plugins/bilibili/index.js";

function makeMockAPI() {
  const registered = { sources: [], sidebar: [], pages: [] };
  const api = {
    storage: new Map(),
    sources: {
      register(src) {
        registered.sources.push(src);
        return () => {};
      },
      async search() {
        return [];
      },
    },
    player: { playTracks() {} },
    ui: {
      addSidebarItem(item) {
        registered.sidebar.push(item);
        return () => {};
      },
      addPage(page) {
        registered.pages.push(page);
        return () => {};
      },
      text: (t) => ({ type: "text", text: t }),
      heading: (t) => ({ type: "heading", text: t }),
      button: (label, onClick) => ({ type: "button", label, onClick }),
      row: (children) => ({ type: "row", children }),
      column: (children) => ({ type: "column", children }),
      input: (opts) => ({ type: "input", ...opts }),
      spacer: (size) => ({ type: "spacer", size }),
    },
  };
  return { api, registered };
}

test("bilibili plugin searches videos and resolves DASH audio with Referer", async () => {
  const origFetch = globalThis.fetch;
  const bvid = "BV1xx411c7mD";
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("web-interface/search/all/v2")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            code: 0,
            data: {
              result: [
                {
                  result_type: "video",
                  data: [
                    {
                      bvid,
                      title: '<em class="keyword">晴天</em> Live',
                      author: "音乐现场",
                      pic: "//i0.hdslb.com/bfs/archive/cover.jpg",
                      duration: "4:29",
                    },
                  ],
                },
              ],
            },
          };
        },
      };
    }
    if (s.includes("web-interface/view")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            code: 0,
            data: { bvid, cid: 12345, pages: [{ cid: 12345, part: "P1", duration: 269 }] },
          };
        },
      };
    }
    if (s.includes("player/playurl")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            code: 0,
            data: {
              timelength: 269000,
              dash: {
                audio: [
                  { codecs: "mp4a.40.2", bandwidth: 64000, baseUrl: "https://upos-sz.bilivideo.com/low.m4s" },
                  { codecs: "mp4a.40.2", bandwidth: 192000, baseUrl: "https://upos-sz.bilivideo.com/high.m4s" },
                ],
              },
            },
          };
        },
      };
    }
    throw new Error(`unexpected url: ${s}`);
  };

  try {
    const { api, registered } = makeMockAPI();
    const cleanup = activate(api);
    assert.equal(registered.pages.length, 0);
    assert.equal(registered.sidebar.length, 0);
    assert.equal(registered.sources.length, 1);
    const src = registered.sources[0];

    const tracks = await src.search("晴天");
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].id, bvid);
    assert.equal(tracks[0].title, "晴天 Live");
    assert.equal(tracks[0].durationMs, 269000);
    assert.equal(tracks[0].artwork[0].url, "https://i0.hdslb.com/bfs/archive/cover.jpg");

    const best = await src.resolve({ id: `pl:bilibili/bilibili:${bvid}`, title: "晴天 Live" }, { quality: "best" });
    assert.equal(best.url, "https://upos-sz.bilivideo.com/high.m4s");
    assert.equal(best.mimeType, "audio/mp4");
    assert.equal(best.qualityReport.kbps, 192);
    assert.equal(best.headers.Referer, "https://www.bilibili.com/");

    const saver = await src.resolve({ id: `pl:bilibili/bilibili:${bvid}`, title: "晴天 Live" }, { quality: "saver" });
    assert.equal(saver.url, "https://upos-sz.bilivideo.com/low.m4s");
    assert.equal(saver.qualityReport.kbps, 64);

    cleanup();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("native QR login keeps the session for Bilibili API requests until sign-out", async (t) => {
  const { api, registered } = makeMockAPI();
  activate(api);
  const source = registered.sources[0];
  const { auth } = source;
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  const qrURL = "https://account.bilibili.com/h5/account-h5/auth/scan-web?test";
  let code = 86101;
  let cookie = "";
  globalThis.fetch = async (url, options) => {
    const headers = { getSetCookie: () => cookie ? [cookie] : [] };
    let data;
    if (url.startsWith("https://passport.bilibili.com/")) {
      assert.equal(options.headers.Cookie, undefined);
      data = url.endsWith("generate") ? { url: qrURL, qrcode_key: "key" } : { code };
    } else {
      assert.equal(options.headers.Cookie, "SESSDATA=test%2Csession");
      data = { isLogin: true, mid: 42, uname: "Listener" };
    }
    return { ok: true, headers, json: async () => ({ code: 0, data }) };
  };
  assert.equal((await auth.status()).signedIn, false);
  assert.deepEqual(await auth.qr.start(), { url: qrURL, key: "key" });
  for (const [value, expected] of [[86101, "waiting"], [86090, "confirm"], [86038, "expired"]]) {
    code = value;
    assert.equal((await auth.qr.poll("key")).status, expected);
  }
  await auth.qr.start();
  code = 0;
  await assert.rejects(auth.qr.poll("key"), /会话/);
  cookie = "SESSDATA=test%2Csession; Path=/; HttpOnly";
  assert.equal((await auth.qr.poll("key")).status, "signedIn");
  assert.equal((await auth.status()).name, "Listener");
  await source.search("music");
  await auth.signOut();
  assert.equal((await auth.status()).signedIn, false);
});

test("favorites keep folder order, filter unavailable videos and reject account changes", async (t) => {
  const { api, registered } = makeMockAPI();
  activate(api);
  const source = registered.sources[0];
  assert.deepEqual(await source.library.playlists(), []);
  api.storage.set("session", "one");
  const video = { type: 2, title: "Live", bvid: "BV1xx411c7mD", duration: 25, cover: "//i0.hdslb.com/live.jpg" };
  let switchAccount = false;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.headers.Cookie, "SESSDATA=one");
    const page = Number(new URL(url).searchParams.get("pn"));
    let data;
    if (url.endsWith("/nav")) data = { isLogin: true, mid: 42, uname: "Listener" };
    else if (url.includes("folder/created/list")) {
      data = { list: [{ id: page === 3 ? 9 : 8, title: "Music" }], has_more: page < 3 };
    } else if (url.includes("folder/collected/list")) {
      data = { list: null, count: 0, has_more: false };
    } else {
      assert.match(url, /media_id=8/);
      data = { info: { id: 8, title: "Music" }, medias: [video, { ...video, attr: 1, bvid: "BV1xx411c7mE" }], has_more: page < 2 };
      if (switchAccount) api.storage.set("session", "two");
    }
    return { ok: true, json: async () => ({ code: 0, data }) };
  });
  const lists = await source.library.playlists();
  assert.deepEqual(lists.map((p) => p.id), ["fav.42.8", "fav.42.9"]);
  const detail = await source.playlist(lists[0].id);
  assert.deepEqual(detail.tracks.map((track) => track.id), [video.bvid]);
  assert.equal(detail.artwork[0].url, "https://i0.hdslb.com/live.jpg");
  await assert.rejects(source.playlist("fav.43.8"), /账号/);
  switchAccount = true;
  await assert.rejects(source.playlist(lists[0].id), /切换/);
});

test("followed seasons and folders keep subscription order and distinct account-scoped IDs", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", "sample");
  t.after(activate(api));
  const src = registered.sources[0];
  const season = { type: 21, id: 8, title: "Set &amp; Live", upper: { mid: 77, name: "Band" }, media_count: 123 };
  const folder = { ...season, type: 11, title: "Saved", media_count: 1 };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.headers.Cookie, "SESSDATA=sample");
    const { pathname, searchParams: q } = new URL(url);
    calls.push(pathname);
    const ok = data => Response.json({ code: 0, data });
    if (pathname.endsWith("/nav")) return ok({ isLogin: true, mid: 42, uname: "Listener" });
    if (pathname.endsWith("/created/list")) return ok({ list: [{ id: 8, title: "Mine" }] });
    if (pathname.endsWith("/collected/list")) {
      assert.equal(q.get("up_mid"), "42");
      assert.equal(q.get("ps"), "20");
      if (q.get("pn") === "1") return ok({ list: [season, { ...season, id: 9, state: 1 }, { ...season, type: 99, id: 10 }], has_more: true });
      assert.equal(q.get("pn"), "2");
      return ok({ list: [{ ...season, cover: "//archive.biliimg.com/bfs/archive/cover.jpg" }, folder], has_more: false });
    }
    if (pathname.endsWith("/resource/list")) {
      assert.equal(q.get("media_id"), "8");
      return ok({ info: folder, medias: [{ type: 2, bvid: "BV1xx411c7mD", title: "From a folder" }] });
    }
    assert.equal(pathname, "/x/space/fav/season/list");
    assert.equal(q.get("season_id"), "8");
    assert.equal(q.get("pn"), "1");
    const medias = Array.from({ length: 123 }, (_, i) => ({ bvid: "BV" + String(i).padStart(10, "0"), title: `Clip ${i}`,
      upper: { name: "Performer" }, duration: 31, cover: "//i0.hdslb.com/video.jpg" }));
    medias.push(medias[0], { ...medias[1], bvid: "BV1xx411c7mD", attr: 1 }, { ...medias[2], bvid: "bad" });
    return ok({ info: season, medias });
  });
  const lists = await src.library.playlists();
  assert.deepEqual(lists.map(p => p.id), ["fav.42.8", "follow.42.8", "saved.42.8"]);
  assert.equal(calls.length, 4); // Summary loading does not fetch each collection.
  assert.equal(lists[0].mine, true);
  assert.equal(lists[1].mine, false);
  assert.equal(lists[1].saved, true);
  assert.equal(lists[1].owner, "我追的合集 · Band");
  assert.equal(lists[1].title, "Set & Live");
  assert.equal(lists[1].artwork[0].url, "https://archive.biliimg.com/bfs/archive/cover.jpg");
  assert.ok(src.hosts.includes(new URL(lists[1].artwork[0].url).hostname));
  const first = await src.playlistPage(lists[1].id, { limit: 100 });
  assert.equal(first.id, lists[1].id);
  assert.equal(first.tracks.length, 100);
  assert.equal(first.tracks[0].durationMs, 31000);
  assert.equal(first.tracks[0].artists[0].name, "Performer");
  assert.equal(first.artwork[0].url, first.tracks[0].artwork[0].url);
  const rest = await src.playlistPage(first.id, { limit: 100, cursor: first.nextCursor });
  assert.equal(rest.tracks.length, 23);
  assert.equal(rest.tracks[0].title, "Clip 100");
  assert.equal(rest.nextCursor, undefined);
  assert.equal(calls.filter(p => p.endsWith("/season/list")).length, 1);
  const saved = await src.playlist(lists[2].id);
  assert.equal(saved.owner, "我追的收藏夹 · Band");
  assert.equal(saved.tracks[0].id, "BV1xx411c7mD");
  for (const id of ["follow.77.8", "saved.77.8"]) await assert.rejects(src.playlist(id), { code: "PERMISSION_DENIED" });
  await src.auth.signOut();
  await assert.rejects(src.playlistPage(first.id, { limit: 100, cursor: first.nextCursor }), { code: "UNAVAILABLE" });
  await assert.rejects(src.playlist(first.id), { code: "AUTH_REQUIRED" });
});

test("followed seasons use a video thumbnail for Bilibili's default artwork", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", "sample");
  t.after(activate(api));
  const src = registered.sources[0];
  const season = { type: 21, id: 8, title: "Set", media_count: 3,
    cover: "https://s1.hdslb.com/bfs/templar/york-static/viedeo_material_default.png" };
  const video = { bvid: "BV1xx411c7mD", title: "Live", cover: "//i0.hdslb.com/live.jpg" };
  const requests = [];
  t.mock.method(globalThis, "fetch", async url => {
    const ok = data => Response.json({ code: 0, data });
    if (url.endsWith("/nav")) return ok({ isLogin: true, mid: 42 });
    if (url.includes("/created/list")) return ok({ list: [] });
    if (url.includes("/collected/list")) return ok({ list: [season, { ...season, id: 9, cover: "" }, { ...season, id: 10, media_count: 0 }] });
    const id = new URL(url).searchParams.get("season_id");
    requests.push(id);
    if (id === "9") return Response.json({ code: -404 });
    return ok({ info: season, medias: [
      { ...video, attr: 1, cover: "//i0.hdslb.com/gone.jpg" }, { ...video, bvid: "BV1xx411c7mE", cover: "" }, video,
    ] });
  });
  const lists = await src.library.playlists();
  assert.deepEqual(requests, ["8", "9"]);
  assert.deepEqual(lists.map(p => p.artwork[0]?.url), ["https://i0.hdslb.com/live.jpg", undefined, undefined]);
  assert.deepEqual(lists[0].tracks, []);
  const detail = await src.playlist(lists[0].id);
  assert.deepEqual(detail.artwork, lists[0].artwork);
});

test("season artwork probes are bounded and respect throttling and login changes", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", "sample");
  t.after(activate(api));
  const src = registered.sources[0];
  const list = Array.from({ length: 5 }, (_, i) => ({ type: 21, id: i + 1, title: "Set", media_count: 1 }));
  let calls = 0, code = -404;
  t.mock.method(globalThis, "fetch", async url => {
    const ok = data => Response.json({ code: 0, data });
    if (url.endsWith("/nav")) return ok({ isLogin: true, mid: 42 });
    if (url.includes("/created/list")) return ok({ list: [] });
    if (url.includes("/collected/list")) return ok({ list });
    calls++;
    if (!code) api.storage.set("session", "other");
    return Response.json({ code });
  });
  assert.equal((await src.library.playlists()).length, 5);
  assert.equal(calls, 3);
  code = -412;
  assert.equal((await src.library.playlists()).length, 5);
  assert.equal(calls, 4);
  code = -101;
  await assert.rejects(src.library.playlists(), { code: "AUTH_EXPIRED" });
  code = 0;
  await assert.rejects(src.library.playlists(), { code: "UNAVAILABLE" });
});

test("Bilibili follows paginated seasons, checks the response ID and isolates login changes", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", "sample");
  t.after(activate(api));
  const src = registered.sources[0];
  let fail = -412, id = 9, change = false;
  t.mock.method(globalThis, "fetch", async url => {
    const ok = data => Response.json({ code: 0, data });
    if (url.endsWith("/nav")) return ok({ isLogin: true, mid: 42 });
    if (url.includes("/created/list")) return ok({ list: [{ id: 1, title: "Mine" }] });
    if (url.includes("/collected/list")) {
      if (change) api.storage.set("session", "other");
      return Response.json({ code: fail });
    }
    const pn = Number(new URL(url).searchParams.get("pn"));
    const medias = Array.from({ length: pn === 1 ? 20 : 1 }, (_, i) => ({ bvid: `BV${pn}${String(i).padStart(9, "0")}`, title: "Video" }));
    return ok({ info: { id, title: "Series", media_count: 21 }, medias });
  });
  assert.deepEqual((await src.library.playlists()).map(p => p.id), ["fav.42.1"]);
  fail = -101;
  await assert.rejects(src.library.playlists(), { code: "AUTH_EXPIRED" });
  await assert.rejects(src.playlist("follow.42.8"), { code: "INVALID_RESPONSE" });
  id = 8;
  const list = await src.playlist("follow.42.8");
  assert.equal(list.tracks.length, 21);
  assert.equal(list.tracks[20].id, "BV2000000000");
  fail = -412;
  change = true;
  await assert.rejects(src.library.playlists(), { code: "UNAVAILABLE" });
});

test("mirrorhw prefers a same-quality alternative and remains usable alone", async (t) => {
  const primary = "https://upos-sz-mirrorhw.bilivideo.com/high.m4s";
  const backup = "https://upos-sz-mirrorhwb.bilivideo.com/high.m4s?token=example";
  const audio = {
    codecs: "mp4a.40.2",
    bandwidth: 187743,
    baseUrl: primary,
    backup_url: [primary, "https://example.org/path.bilivideo.com/high.m4s", backup],
  };
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.includes("player/playurl")) return { ok: true, json: async () => ({ code: 0, data: { dash: { audio: [audio] } } }) };
    assert.equal(opts.headers.Cookie, undefined);
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.headers.Range, "bytes=0-31");
    return { status: url === primary ? 302 : 206, headers: { get: () => "audio/mp4" } };
  });
  const { api, registered } = makeMockAPI();
  activate(api);
  const src = registered.sources[0];
  const track = { id: "pl:bilibili/bilibili:BV1zQq5BeEJm.34798701411" };
  assert.equal((await src.resolve(track)).url, backup);
  audio.backup_url = [];
  assert.equal((await src.resolve(track)).url, primary);
});

test("single uploads stay songs; large multipart uploads open and play beyond the search limit", async (t) => {
  const bvid = "BV19P4y1P75w", single = "BV1xx411c7mD";
  const pages = Array.from({ length: 120 }, (_, i) => ({ cid: 1000 + i, part: `曲目${i + 1}`, duration: 90 + i }));
  const video = { bvid, title: "合集", owner: { name: "作者" }, pages };
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname, searchParams } = new URL(url);
    const multi = searchParams.get("bvid") === bvid;
    let data;
    if (pathname.endsWith("/search/all/v2")) {
      data = { result: [{ result_type: "video", data: [video, { bvid: single, title: "单曲" }] }] };
    } else if (pathname.endsWith("/pagelist")) data = multi ? [] : [pages[0]]; // Fall back to view.
    else if (pathname.endsWith("/view")) data = multi ? video : { bvid: single, title: "单曲", pages: [pages[0]] };
    else {
      assert.equal(pathname, "/x/player/playurl");
      assert.ok(multi);
      assert.equal(searchParams.get("cid"), "1119");
      data = { timelength: 209000, dash: { audio: [{ codecs: "mp4a.40.2", bandwidth: 96000, baseUrl: "https://upos.bilivideo.com/song.m4s" }] } };
    }
    return { ok: true, json: async () => ({ code: 0, data }) };
  });
  const { api, registered } = makeMockAPI();
  api.sources.searchPlaylists = true;
  t.after(activate(api));
  const src = registered.sources[0];
  const result = await src.search("合集");
  assert.deepEqual(result.tracks.map(t => t.id), [single]);
  assert.equal((await src.search(single))[0].title, "单曲");
  assert.equal(result.playlists.length, 1);
  const [list] = result.playlists;
  assert.equal(list.trackCount, 120);
  for (const query of [bvid, `https://www.bilibili.com/video/${bvid}/?p=3`]) {
    const direct = await src.search(query);
    assert.deepEqual(direct.tracks, []);
    assert.equal(direct.playlists[0].id, list.id);
  }
  const detail = await src.playlist(list.id);
  assert.equal(detail.tracks.length, 120);
  const last = detail.tracks[119];
  assert.equal(last.title, "曲目120");
  assert.equal(last.durationMs, 209000);
  assert.equal(last.url, `https://www.bilibili.com/video/${bvid}/?p=120`);
  assert.equal((await src.resolve(last, { availabilityOnly: true })).durationMs, 209000);
});

test("legacy hosts use P1 and legacy uploads verify its duration before playback", async (t) => {
  const bvid = "BV19P4y1P75w";
  const pages = [{ cid: 491779332, part: "黑色幽默", duration: 271 }, { cid: 42, duration: 21987 }];
  const direct = "https://upos-sz-mirrorcos.bilivideo.com/medium.m4s";
  const audio = [
    { codecs: "mp4a.40.2", bandwidth: 192000, baseUrl: "https://upos-sz-mirrorhwo1.bilivideo.com/high.m4s",
      backupUrl: ["https://badtype.bilivideo.com/high.m4s"] },
    { codecs: "mp4a.40.2", bandwidth: 96000, baseUrl: direct },
  ];
  let timelength = 270372;
  t.mock.method(globalThis, "fetch", async (url) => {
    let data;
    if (url.includes("mirrorhwo1")) return { status: 302 };
    if (url.includes("badtype")) return { status: 206, headers: { get: () => "video/mp4" } };
    if (url === direct) return { status: 206, headers: { get: () => "application/octet-stream" } };
    if (url.includes("search/all")) {
      data = { result: [{ result_type: "video", data: [{ bvid, title: "合集", duration: "370:58" }] }] };
    } else if (url.includes("player/pagelist")) data = pages;
    else if (url.includes("web-interface/view")) data = { bvid, duration: 22258, pages };
    else {
      assert.equal(new URL(url).searchParams.get("cid"), "491779332");
      data = { timelength, dash: { audio } };
    }
    return { ok: true, json: async () => ({ code: 0, data }) };
  });
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const src = registered.sources[0];
  const [track] = await src.search("阿梓");
  assert.equal(track.id, `${bvid}.491779332`);
  assert.equal(track.durationMs, 271000);
  assert.equal(track.title, "合集 — 黑色幽默");
  assert.equal((await src.search(bvid)).length, 2);
  const stream = await src.resolve(track);
  assert.equal(stream.url, direct);
  assert.deepEqual(stream.qualityReport, { kbps: 96 });
  assert.equal(stream.durationMs, timelength);
  const legacy = { id: bvid, durationMs: 22258000 };
  assert.equal((await src.resolve(legacy)).durationMs, undefined);
  assert.equal((await src.resolve({ ...legacy, durationMs: 123000 })).durationMs, timelength);
  audio.pop(); // Only the redirect and a mislabeled MP4 audio representation remain.
  assert.equal((await src.resolve(track)).url, audio[0].backupUrl[0]);
  timelength = 90000;
  await assert.rejects(src.resolve(legacy), /不匹配/);
});

test("music radio uses the seed BV and skips commentary, clips, duplicates and collections", async (t) => {
  const { api, registered } = makeMockAPI();
  activate(api);
  const seed = "BV1JHLUz4EUy";
  const song = { bvid: "BV1xx411c7mD", cid: 42, videos: 1, title: "春日影", duration: 254, tname: "综合", tnamev2: "MV", owner: { name: "Band" } };
  const data = [
    { ...song, bvid: seed },
    { ...song, tname: "原创音乐", tnamev2: "乐评盘点" },
    { ...song, duration: 20 },
    { ...song, videos: 2 },
    song, song,
    { ...song, bvid: "BV1zQq5BeEJm", tname: "翻唱", tnamev2: undefined },
  ];
  t.mock.method(globalThis, "fetch", async (url) => {
    const request = new URL(url);
    assert.equal(request.pathname, "/x/web-interface/archive/related");
    assert.equal(request.searchParams.get("bvid"), seed);
    return { ok: true, status: 200, json: async () => ({ code: 0, data }) };
  });
  const tracks = await registered.sources[0].radio({ id: `pl:bilibili/bilibili:${seed}.123` });
  assert.deepEqual(tracks.map(track => track.id), ["BV1xx411c7mD.42", "BV1zQq5BeEJm.42"]);
  assert.equal(tracks[0].durationMs, 254000);
});

test("DASH keeps the requested bitrate when the CDN labels MP4 audio as video", async (t) => {
  const low = "https://upos-sz.bilivideo.com/low.m4s";
  const high = "https://upos-sz.bilivideo.com/high.m4s";
  const audio = [
    { codecs: "mp4a.40.2", bandwidth: 96000, baseUrl: low },
    { codecs: "mp4a.40.2", bandwidth: 192000, baseUrl: high },
  ];
  let labelled = low;
  let header = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("player/playurl")) return { ok: true, json: async () => ({ code: 0, data: { dash: { audio } } }) };
    if (url === labelled) return { status: 206, headers: { get: () => "video/mp4" }, arrayBuffer: async () => header.buffer };
    return { status: 206, headers: { get: () => "application/octet-stream" } };
  });
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const source = registered.sources[0];
  const track = { id: "pl:bilibili/bilibili:BV1zQq5BeEJm.34798701411" };
  assert.equal((await source.resolve(track, { quality: "saver" })).url, low);
  labelled = high;
  assert.equal((await source.resolve(track)).url, high);
  header = header.slice(0, 8);
  assert.equal((await source.resolve(track)).url, low);
  header = new Uint8Array(32);
  assert.equal((await source.resolve(track)).url, low);
});

test("Bilibili favorites load immediately, preserve carryover on retry and invalidate continuations", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", "sample");
  t.after(activate(api));
  const { playlistPage, auth } = registered.sources[0];
  let failed = false;
  const pages = [];
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/nav")) return Response.json({ code: 0, data: { isLogin: true, mid: 42 } });
    const page = Number(new URL(url).searchParams.get("pn"));
    pages.push(page);
    if (page === 2 && !failed) { failed = true; return Response.json({ code: -412 }); }
    const ids = page === 1 ? [1, 2, 3] : [3, 4, 5];
    return Response.json({ code: 0, data: { info: { id: 8, title: "Folder", upper: { mid: 42 } }, has_more: page === 1,
      medias: ids.map(i => ({ type: 2, bvid: "BV" + String(i).repeat(10), title: String(i) })) } });
  });
  const id = "fav.42.8";
  const first = await playlistPage(id, { limit: 2 });
  assert.deepEqual(pages, [1]);
  const next = { limit: 2, cursor: first.nextCursor };
  await assert.rejects(playlistPage("fav.42.9", next), { code: "UNAVAILABLE" });
  await assert.rejects(playlistPage(id, next), { code: "RATE_LIMITED" });
  const second = await playlistPage(id, next);
  const third = await playlistPage(id, { limit: 2, cursor: second.nextCursor });
  assert.deepEqual([...first.tracks, ...second.tracks, ...third.tracks].map(row => row.title), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(pages, [1, 2, 2]);
  assert.equal(third.nextCursor, undefined);
  await auth.signOut();
  await assert.rejects(playlistPage(id, next), { code: "UNAVAILABLE" });
});

test("Bilibili distinguishes seasons and parts, reuses detail across pages and verifies video comments", async t => {
  const { api, registered } = makeMockAPI();
  api.sources.searchPlaylists = true;
  t.after(activate(api));
  const source = registered.sources[0];
  const bvid = "BV1xx411c7mD";
  let views = 0, empty = false;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(opts.headers.Cookie, undefined);
    if (url.includes("/view?")) {
      views++;
      const pages = [1, 2].map(cid => ({ cid, part: "Part " + cid, duration: 210 }));
      const episodes = [bvid, "BV19P4y1P75w"].map((bv, i) => ({ bvid: bv, cid: i + 1, title: "Film " + i }));
      return Response.json({ code: 0, data: { bvid, aid: 71, pages, stat: { reply: 2 }, ugc_season: { title: "Season", sections: [{ episodes }] } } });
    }
    const params = new URL(url).searchParams;
    assert.equal(params.get("oid"), "71");
    if (empty) return Response.json({ code: 0, data: { page: { size: 0, num: 0 }, replies: null } });
    return Response.json({ code: 0, data: { page: { num: 1, count: 2 }, replies: [
      { rpid_str: "999999999999999999", oid: 71, member: { uname: "A", mid: 8 }, ctime: 100, content: { message: "One" } },
    ] } });
  });
  const result = await source.search(bvid);
  assert.deepEqual(result.playlists.map(p => p.id), ["parts." + bvid, "season." + bvid]);
  const first = await source.playlistPage(result.playlists[1].id, { limit: 1 });
  const last = await source.playlistPage(first.id, { limit: 1, cursor: first.nextCursor });
  assert.equal(last.tracks[0].id, "BV19P4y1P75w.2");
  assert.equal(views, 2);
  await assert.rejects(source.comments(bvid + ".10", { limit: 1 }), { code: "INVALID_RESPONSE" });
  const page = await source.comments(bvid + ".2", { limit: 1 });
  assert.deepEqual(page, { items: [{ id: "999999999999999999", author: "A", text: "One", likes: 0, timeMs: 100000 }], nextCursor: "2" });
  empty = true;
  await assert.rejects(source.comments(bvid, { limit: 20 }), { code: "AUTH_REQUIRED" });
});

test("Bilibili search advances by video page, stops probing on throttle and avoids unrelated recommendations", async t => {
  const { api, registered } = makeMockAPI();
  api.sources.searchPlaylists = true;
  t.after(activate(api));
  const source = registered.sources[0];
  let probes = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("/pagelist")) { probes++; return Response.json({ code: -352 }); }
    const page = Number(new URL(url).searchParams.get("page"));
    const data = Array.from({ length: 6 }, (_, i) => ({ bvid: "BV" + String(page * 10 + i).padStart(10, "0"), title: "Track" }));
    return Response.json({ code: 0, data: { page, numPages: 2, result: [{ result_type: "video", data }] } });
  });
  const first = await source.search("Demo", { limit: 20 });
  assert.equal(first.nextCursor, "2");
  assert.equal(first.tracks.length, 6);
  assert.equal(probes, 4);
  const next = await source.search("Demo", { limit: 20, cursor: first.nextCursor });
  assert.equal(next.nextCursor, undefined);
  assert.notEqual(first.tracks[0].id, next.tracks[0].id);
  await assert.rejects(source.search("Demo", { limit: 20, cursor: "0" }), { code: "INVALID_RESPONSE" });
});

test("Bilibili continuation pages keep the first playable part when the host only accepts tracks", async t => {
  const { api, registered } = makeMockAPI();
  api.sources.searchPlaylists = true;
  t.after(activate(api));
  const bvid = "BV1xx411c7mD";
  t.mock.method(globalThis, "fetch", async url => {
    const data = url.includes("/pagelist") ? [{ cid: 1, part: "First", duration: 150 }, { cid: 2 }]
      : { page: 2, numPages: 3, result: [{ result_type: "video", data: [{ bvid, title: "Demo" }] }] };
    return Response.json({ code: 0, data });
  });
  const page = await registered.sources[0].search("Demo", { limit: 50, cursor: "2" });
  assert.equal(page.playlists, undefined);
  assert.equal(page.tracks[0].id, bvid + ".1");
  assert.equal(page.tracks[0].durationMs, 150000);
  assert.equal(page.nextCursor, "3");
});

test("QR approval arriving after logout or refresh cannot restore the previous session", async (t) => {
  const { api, registered } = makeMockAPI();
  const store = api.storage;
  activate(api);
  const { auth } = registered.sources[0];
  let started, release;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("generate")) return Response.json({ code: 0, data: { qrcode_key: "key", url: "https://account.bilibili.com/" } });
    started();
    await new Promise(resolve => { release = resolve; });
    return Response.json({ code: 0, data: { code: 0 } }, { headers: { "Set-Cookie": "SESSDATA=stale; Path=/" } });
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
