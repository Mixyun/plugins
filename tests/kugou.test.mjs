import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";
import activate from "../plugins/kugou/index.js";

function makeMockAPI() {
  const registered = { sources: [], sidebar: [], pages: [] };
  const api = {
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

test("kugou plugin registers source, searches and resolves playback", async () => {
  const origFetch = globalThis.fetch;
  const hash = "ABCDEF0123456789ABCDEF0123456789";
  globalThis.fetch = async (url) => {
    if (String(url).includes("song_search_v2")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            status: 1,
            data: {
              lists: [
                {
                  SongName: "晴天",
                  SingerName: "周杰伦",
                  Singers: [{ name: "周杰伦" }],
                  AlbumName: "叶惠美",
                  FileHash: hash.toLowerCase(),
                  Duration: 269,
                  Image: "http://imge.kugou.com/{size}/cover.jpg",
                },
              ],
            },
          };
        },
      };
    }
    if (String(url).includes("getSongInfo.php")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            status: 1,
            url: "https://audio.kugou.com/song.mp3?sign=temp",
            extName: "mp3",
            timeLength: 269,
            hash,
            req_hash: hash,
            songName: "晴天",
          };
        },
      };
    }
    throw new Error(`unexpected url: ${url}`);
  };

  try {
    const { api, registered } = makeMockAPI();
    const cleanup = activate(api);
    assert.equal(registered.pages.length, 0);
    assert.equal(registered.sidebar.length, 0);
    assert.equal(registered.sources.length, 1);
    const src = registered.sources[0];
    assert.equal(src.id, "kugou");

    const tracks = await src.search("晴天");
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].id, hash);
    assert.equal(tracks[0].durationMs, 269000);
    assert.equal(tracks[0].artwork[0].url, "https://imge.kugou.com/480/cover.jpg");

    const audio = await src.resolve({ id: `pl:kugou/kugou:${hash}`, title: "晴天" });
    assert.equal(audio.url, "https://audio.kugou.com/song.mp3?sign=temp");
    assert.equal(audio.mimeType, "audio/mpeg");
    assert.equal(audio.headers.Referer, "https://www.kugou.com/");

    cleanup();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("roam skips paywalled tracks but keeps playable songs with nonzero PayType", async (t) => {
  const { api, registered } = makeMockAPI();
  activate(api);
  const source = registered.sources[0];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(new URL(url).searchParams.get("pagesize"));
    const lists = [10, 8, 0].map((privilege, i) => ({
      SingerName: "Band", SongName: `Song ${i}`, FileHash: String(i).repeat(32), Privilege: privilege, PayType: privilege ? 3 : 0,
    }));
    return Response.json({ status: 1, data: { lists } });
  });
  assert.equal((await source.search("摇滚")).length, 3);
  assert.deepEqual((await source.roam("摇滚")).map((track) => track.title), ["Song 1", "Song 2"]);
  assert.deepEqual(await source.roam("liked"), []);
  const seed = { id: `pl:kugou/kugou:${"1".repeat(32)}`, artists: [{ name: "Band" }] };
  assert.deepEqual((await source.radio(seed)).map(track => track.title), ["Song 2"]);
  assert.deepEqual(await source.radio({ artists: [{ name: "Another" }] }), []);
  assert.deepEqual(await source.radio({}), []);
  assert.deepEqual(requests, ["10", "50", "50", "50"]);
});

test("QR session checks paid recordings and never forwards credentials to audio hosts", async (t) => {
  const { api, registered } = makeMockAPI();
  api.storage = new Map();
  api.crypto = { randomBytes, md5: (text) => createHash("md5").update(text).digest("hex") };
  t.after(activate(api));
  const source = registered.sources[0];
  const id = "A".repeat(32);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const request = new URL(url);
    if (request.pathname.endsWith("/qrcode")) return Response.json({ data: { qrcode: "demo" } });
    if (request.pathname.endsWith("/get_userinfo_qrcode")) {
      return Response.json({ data: { status: 4, userid: 42, token: "test-session", vip_type: 1 } });
    }
    if (request.pathname === "/v7/get_all_list") {
      assert.equal(request.searchParams.has("token"), false);
      assert.equal(JSON.parse(options.body).token, "test-session");
      assert.equal(options.redirect, "manual");
      return Response.json({ status: 1 });
    }
    if (request.hostname === "gateway.kugou.com") {
      assert.equal(options.redirect, "manual");
      assert.equal(request.searchParams.get("token"), "test-session");
      return Response.json({ status: 1, hash: id, url: ["https://audio.kugou.com/full.mp3"] });
    }
    return Response.json({ status: 1, data: { lists: [{ FileHash: id, Privilege: 10, SongName: "Member" }] } });
  });
  assert.equal((await source.roam("pop")).length, 0);
  const { key } = await source.auth.qr.start();
  assert.equal((await source.auth.qr.poll(key)).status, "signedIn");
  assert.equal((await source.auth.status()).benefit, "VIP");
  assert.equal((await source.roam("pop")).length, 1);
  assert.deepEqual(await source.availabilityBatch([id]), [{ id, state: "playable" }]);
  assert.deepEqual((await source.resolve({ id })).headers, { Referer: "https://www.kugou.com/" });
  await source.auth.signOut();
  assert.deepEqual(await source.availabilityBatch([id]), [{ id, state: "restricted" }]);
});

test("Kugou search keeps metadata, advances by raw page and reports throttling", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const { search } = registered.sources[0];
  const pages = [];
  t.mock.method(globalThis, "fetch", async url => {
    const q = new URL(url).searchParams;
    const page = Number(q.get("page"));
    pages.push(page);
    if (page === 3) return new Response(null, { status: 429 });
    assert.equal(q.get("pagesize"), "2");
    const item = { FileHash: String(page).repeat(32), SongName: "<em>Demo</em>", SingerName: "A、B", AlbumName: "D",
      trans_param: { language: "国语" }, Genre: "Pop", ISRC: "abxyz1234567", PublishDate: "2021-01-01", AlbumImage: "http://img.kugou.com/{size}/test" };
    return Response.json({ status: 1, data: { total: 3, lists: page === 1 ? [item, item] : [item] } });
  });
  const first = await search("test", { limit: 2 });
  assert.equal(first.tracks.length, 1);
  const [track] = first.tracks;
  assert.equal(track.title, "Demo");
  assert.equal(track.isrc, "ABXYZ1234567");
  assert.equal(track.releaseYear, 2021);
  assert.equal(track.genre, "Pop");
  assert.equal(track.language, "国语");
  assert.equal(track.artwork[0].url, "https://img.kugou.com/480/test");
  assert.equal(first.nextCursor, "2");
  assert.equal((await search("test", { limit: 2, cursor: first.nextCursor })).nextCursor, undefined);
  await assert.rejects(search("demo", { limit: 2, cursor: "3" }), { code: "RATE_LIMITED" });
  await assert.rejects(search("demo", { limit: 2, cursor: "bad" }), { code: "INVALID_RESPONSE" });
  assert.deepEqual(pages, [1, 2, 3]);
});

test("Kugou LRC chooses the same hash and closest duration, converts timed UTF-8 and rejects malformed data", async t => {
  const { api, registered } = makeMockAPI();
  api.storage = new Map([["session", "private"]]);
  t.after(activate(api));
  const { lyrics } = registered.sources[0];
  const hash = "A".repeat(32);
  const track = { id: "pl:kugou/kugou:" + hash, durationMs: 180000 };
  let mode = "ok", downloads = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = new URL(url);
    assert.equal(u.hostname, "lyrics.kugou.com");
    assert.equal(opts.headers.Cookie, undefined);
    assert.equal(opts.redirect, "manual");
    if (u.pathname === "/v1/search") {
      assert.equal(u.searchParams.get("hash"), hash);
      const row = { id: "12", hash, duration: 180000, accesskey: "test+key" };
      return Response.json({ candidates: mode === "empty" ? [] : [
        { ...row, id: "10", hash: "B".repeat(32) }, { ...row, id: "11", duration: 186000 }, row,
      ] });
    }
    downloads++;
    assert.equal(u.searchParams.get("id"), "12");
    assert.equal(u.searchParams.get("accesskey"), "test+key");
    const fixture = "[ti:Demo]\n[offset:50]\n[00:01.25][00:03]测试 🎵\n[00:02.001]Sample";
    return Response.json({ id: 12, content: mode === "ok" ? Buffer.from(fixture).toString("base64") : "!!!!" });
  });
  const result = await lyrics(track);
  assert.ok(result.synced);
  assert.deepEqual(result.lines.map(l => l.timeMs), [1200, 1951, 2950]);
  assert.equal(result.lines[0].text, "测试 🎵");
  mode = "bad";
  await assert.rejects(lyrics(track), { code: "INVALID_RESPONSE" });
  mode = "empty";
  assert.equal(await lyrics(track), null);
  assert.equal(downloads, 2);
});

test("Kugou newest comments bind to the requested hash without sending account data", async t => {
  const { api, registered } = makeMockAPI();
  api.crypto = { randomBytes, md5: text => createHash("md5").update(text).digest("hex") };
  api.storage = new Map([["session", "private"]]);
  t.after(activate(api));
  const { comments } = registered.sources[0];
  const hash = "B".repeat(32);
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = new URL(url);
    assert.equal(u.pathname, "/r/v1/rank/newest");
    assert.equal(opts.headers.Cookie, undefined);
    assert.equal(u.searchParams.get("schash"), hash);
    assert.equal(u.searchParams.has("token"), false);
    const page = Number(u.searchParams.get("p"));
    const row = { id: "9876543210123456789", user_name: "A", content: "Test", user_id: 8, hash,
      addtime: "2026-01-01 08:00:00", like: { likenum: 3 } };
    return Response.json({ status: 1, current_page: page, count: 3, list: page === 1 ? [row, { ...row, hash: "C".repeat(32) }] : [] });
  });
  const first = await comments(hash, { limit: 2 });
  assert.deepEqual(first, { nextCursor: "2", items: [{ id: "9876543210123456789", author: "A", text: "Test", timeMs: 1767225600000, likes: 3 }] });
  assert.deepEqual(await comments(hash, { limit: 2, cursor: first.nextCursor }), { items: [] });
  await assert.rejects(comments("../", { limit: 2 }), { code: "NOT_FOUND" });
});

test("Kugou follows host video ranking, retries the title alone and excludes unrelated recordings", async t => {
  const { api } = makeMockAPI();
  let provider;
  api.lyrics = { registerProvider(value) { provider = value; return () => { provider = null; }; } };
  const stop = activate(api);
  assert.equal(provider.id, "kugou");
  const requests = [];
  const video = { id: "pl:bilibili/bilibili:BV1xx411c7mD.2", durationMs: 180000 };
  const query = { title: "Fixture", artist: "Band" };
  t.mock.method(globalThis, "fetch", async url => {
    const u = new URL(url);
    if (u.pathname === "/song_search_v2") {
      const keyword = u.searchParams.get("keyword");
      requests.push(keyword);
      const item = { SongName: "Fixture", SingerName: "Band", FileHash: "A".repeat(32), Duration: 180 };
      const lists = [{ ...item, SongName: "Fixture (Live)" }, { ...item, FileHash: "B".repeat(32), Duration: 240 }];
      if (keyword === "Fixture") lists.push({ ...item, FileHash: "C".repeat(32) });
      return Response.json({ status: 1, data: { lists } });
    }
    if (u.pathname === "/v1/search") {
      requests.push(u.searchParams.get("hash"));
      return Response.json({ candidates: [{ id: 1, accesskey: "test" }] });
    }
    assert.equal(u.pathname, "/download");
    return Response.json({ content: Buffer.from("[00:00]Fixture").toString("base64") });
  });
  const result = await provider.query(video, { ...query, rankSongs: songs => songs.length === 3 ? [2] : [] });
  assert.equal(result.lines[0].text, "Fixture");
  assert.equal(await provider.query({ id: "other:1", durationMs: 180000 }, query), null);
  assert.deepEqual(requests, ["Fixture Band", "Fixture", "C".repeat(32), "Fixture Band"]);
  stop();
  assert.equal(provider, null);
});

test("QR approval arriving after logout or refresh cannot restore the previous session", async (t) => {
  const { api, registered } = makeMockAPI();
  const store = api.storage = new Map();
  api.crypto = { randomBytes, md5: text => createHash("md5").update(text).digest("hex") };
  activate(api);
  const { auth } = registered.sources[0];
  let started, release;
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("/v2/qrcode?")) return Response.json({ data: { qrcode: "key" } });
    started();
    await new Promise(resolve => { release = resolve; });
    return Response.json({ data: { status: 4, userid: 42, token: "stale" } });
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

test("Kugou clears only explicitly expired credentials for the checked account", async (t) => {
  const { api, registered } = makeMockAPI();
  const session = JSON.stringify({ userid: "42", mid: "1", token: "test" });
  api.storage = new Map([["session", session]]);
  api.crypto = { randomBytes, md5: text => createHash("md5").update(text).digest("hex") };
  t.after(activate(api));
  const { auth } = registered.sources[0];
  let response;
  t.mock.method(globalThis, "fetch", async () => response());
  for (const fail of [() => { throw new Error("offline"); }, () => Response.json({ status: 0, error_code: 20006 })]) {
    response = fail;
    await assert.rejects(auth.status());
    assert.equal(api.storage.get("session"), session);
  }
  for (const error of [{ error_code: 20017 }, { errcode: "20018" }]) {
    api.storage.set("session", session);
    response = () => Response.json({ status: 0, ...error });
    assert.equal((await auth.status()).signedIn, false);
    assert.equal(api.storage.size, 0);
  }
  api.storage.set("session", session);
  const newer = JSON.stringify({ userid: "42", mid: "1", token: "new" });
  response = () => {
    api.storage.set("session", newer);
    return Response.json({ status: 0, error_code: 20017 });
  };
  await assert.rejects(auth.status(), /账号已切换/);
  assert.equal(api.storage.get("session"), newer);
});
