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
