import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import activate from "../plugins/qqmusic/index.js";

function makeMockAPI() {
  const registered = { sources: [], lyrics: [], sidebar: [], pages: [] };
  const api = {
    storage: new Map(),
    crypto: { sha256: (value) => createHash("sha256").update(value).digest("hex") },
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

test("qqmusic plugin searches, resolves playback and decodes lyrics", async () => {
  const origFetch = globalThis.fetch;
  let searches = 0;
  const mid = "0039MnYb0qxYhV";
  const lrcB64 = Buffer.from("[00:01.50]故事的小黄花\n[00:05.00]从出生那年就飘着", "utf8").toString("base64");

  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.req && body.req.method === "DoSearchForQQMusicMobile") {
      searches++;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            code: 0,
            req: {
              code: 0,
              data: {
                body: {
                  item_song: [
                    {
                      mid,
                      name: "晴天",
                      singer: [{ name: "周杰伦" }],
                      album: { name: "叶惠美", pmid: "000MkMni19ClKG" },
                      interval: 269,
                    },
                  ],
                },
              },
            },
          };
        },
      };
    }
    if (body.req_1 && body.req_1.method === "CgiGetVkey") {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            code: 0,
            req_0: { data: { track_info: { name: "晴天", interval: 269 } } },
            req_1: {
              data: {
                sip: ["https://ws.stream.qqmusic.qq.com/"],
                midurlinfo: [{ purl: `M800${mid}.mp3?vkey=test` }],
              },
            },
          };
        },
      };
    }
    if (body.req_0 && body.req_0.method === "GetPlayLyricInfo") {
      assert.equal(body.req_0.param.songMID, mid);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            code: 0,
            req_0: { code: 0, data: { lyric: lrcB64, trans: "" } },
          };
        },
      };
    }
    throw new Error(`unexpected body: ${init.body}`);
  };

  try {
    const { api, registered } = makeMockAPI();
    const cleanup = activate(api);
    assert.equal(registered.pages.length, 0);
    assert.equal(registered.sidebar.length, 0);
    assert.equal(registered.sources.length, 1);
    assert.equal(registered.lyrics.length, 1);

    const src = registered.sources[0];
    const tracks = await src.search("晴天");
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].id, mid);
    assert.equal(tracks[0].artwork[0].url, "https://y.gtimg.cn/music/photo_new/T002R300x300M000000MkMni19ClKG.jpg");

    const audio = await src.resolve({ id: `pl:qqmusic/qqmusic:${mid}`, title: "晴天" }, { quality: "best" });
    assert.deepEqual(audio.qualityReport, { tier: "high" });
    assert.equal(audio.url, `https://ws.stream.qqmusic.qq.com/M800${mid}.mp3?vkey=test`);
    assert.equal(audio.mimeType, "audio/mpeg");
    assert.equal(audio.headers.Referer, "https://y.qq.com/");

    const lyrics = await src.lyrics({ id: `pl:qqmusic/qqmusic:${mid}` });
    assert.equal(lyrics.synced, true);
    assert.equal(lyrics.lines.length, 2);
    assert.equal(lyrics.lines[0].timeMs, 1500);
    assert.equal(lyrics.lines[0].text, "故事的小黄花");

    const provider = registered.lyrics[0];
    const foreign = await provider.query({ id: "pl:other/other:12345678901234" }, { title: "晴天", artist: "周杰伦" });
    assert.equal(foreign.lines[0].text, lyrics.lines[0].text);
    const restarted = makeMockAPI();
    restarted.api.storage = new Map(api.storage);
    activate(restarted.api);
    const restored = await restarted.registered.lyrics[0].query({ id: "pl:other/other:12345678901234" }, { title: "晴天", artist: "周杰伦" });
    assert.equal(restored.lines[0].text, lyrics.lines[0].text);
    assert.equal(searches, 2);
    const video = { id: "pl:bilibili/bilibili:BV19P4y1P75w.42" };
    const parsed = { parsedTitle: true, title: "晴天", artist: "周杰伦", durationMs: 269000 };
    assert.equal((await provider.query(video, parsed)).lines[0].text, "故事的小黄花");
    assert.equal(await provider.query(video, { ...parsed, title: "晴天 (Live)" }), null);
    assert.equal(await provider.query(video, { ...parsed, durationMs: 120000 }), null);
    assert.equal(await provider.query(video, { ...parsed, artist: "另一位歌手" }), null);
    let ranked = 0;
    const rankedQuery = { ...parsed, rankSongs(rows) {
      assert.equal(rows[0].title, "晴天");
      return ++ranked === 1 ? [] : [0];
    } };
    assert.equal((await provider.query(video, rankedQuery)).lines[0].text, "故事的小黄花");
    assert.equal(ranked, 2);
    assert.equal((await provider.query({ id: `pl:qqmusic/qqmusic:${mid}` }, {})).lines.length, 2);
    cleanup();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("QQ login verifies the account before saving, loads liked songs and keeps credentials off the CDN", async (t) => {
  const { api, registered } = makeMockAPI();
  const events = [];
  globalThis.qqMusicQR = (op, key) => {
    if (op !== "close") assert.equal(key, "qr-id");
    if (op === "poll") return events.shift();
  };
  t.after(() => { delete globalThis.qqMusicQR; });
  activate(api);
  const source = registered.sources[0];
  const { auth } = source;
  const mid = "00000000000001";
  let verified = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.redirect, "manual");
    assert.equal(url, "https://u.y.qq.com/cgi-bin/musicu.fcg");
    const body = JSON.parse(options.body);
    const reply = (data) => Response.json({ code: 0, req: { code: 0, data } });
    if (body.req?.method === "GetSession") return reply({ session: { uid: "uid", sid: "sid" } });
    if (body.req?.method === "CreateQRCode") return reply({ qrcodeID: "qr-id", qrcode: "data:image/png;base64,iVBORw0KGgo=" });
    if (body.req?.method === "Login") {
      assert.equal(body.comm.sid, "sid");
      assert.equal(body.comm.tmeLoginType, 6);
      assert.deepEqual(body.req.param, { musicid: 42, qrCodeID: "qr-id", token: "temporary" });
      return reply({ musicid: 42, musickey: "sample" });
    }
    assert.equal(body.comm.authst, "sample");
    if (body.req_1) {
      assert.equal(body.req_1.param.loginflag, 1);
      return Response.json({ req_1: { data: { midurlinfo: [{ purl: "test.mp3" }] } } });
    }
    switch (body.req.method) {
      case "GetLoginUserInfo": return reply({ uin: verified ? 42 : 43, nick: "Listener" });
      case "GetPlaylistByUin": return reply({ v_playlist: [{ tid: 9, dirId: 201, dirName: "Liked" }] });
      case "CgiGetDiss": {
        assert.equal(body.req.param.disstid, 9);
        const offset = body.req.param.song_begin;
        return reply({ total_song_num: 2, songlist: [{ mid: offset ? "00000000000002" : mid, name: "Song" }] });
      }
      default: assert.fail(body.req.method);
    }
  });
  for (const type of ["canceled", "timeout"]) {
    const qr = await auth.qr.start();
    events.push({ type });
    assert.equal((await auth.qr.poll(qr.key)).status, "expired");
    assert.equal(api.storage.size, 0);
  }
  const qr = await auth.qr.start();
  assert.equal(qr.png, "iVBORw0KGgo=");
  assert.match((await auth.qr.poll(qr.key)).message, /QQ 音乐 App/);
  events.push({ type: "scanned" });
  assert.equal((await auth.qr.poll(qr.key)).status, "confirm");
  assert.equal((await auth.qr.poll(qr.key)).status, "confirm");
  const approved = { type: "cookies", payload: JSON.stringify({ cookies: { qqmusic_uin: { value: "42" }, qqmusic_key: { value: "temporary" } } }) };
  events.push(approved);
  await assert.rejects(auth.qr.poll(qr.key), /验证失败/);
  assert.equal(api.storage.size, 0);
  verified = true;
  await auth.qr.start();
  events.push(approved);
  assert.equal((await auth.qr.poll(qr.key)).status, "signedIn");
  assert.equal((await auth.status()).name, "Listener");
  assert.equal((await auth.status()).id, "42");
  const [list] = await source.library.playlists();
  const liked = await source.library.liked();
  assert.equal(liked.length, 2);
  assert.deepEqual((await source.playlist(list.id)).tracks, liked);
  const audio = await source.resolve(liked[0]);
  assert.deepEqual(audio.headers, { Referer: "https://y.qq.com/" });
  await auth.signOut();
  assert.equal((await auth.status()).signedIn, false);
  await assert.rejects(source.playlist(list.id), /登录/);
});

test("QQ Music preserves WeChat IDs through QR login, account verification and storage", async (t) => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const { auth } = registered.sources[0];
  const id = "1234567890123456789";
  const neighbor = "1234567890123456788";
  assert.equal(Number(id), Number(neighbor)); // A rounded comparison would accept the wrong account.
  let payload, loginID = id, profileID = id, logins = 0;
  globalThis.qqMusicQR = op => op === "poll" ? { type: "cookies", payload } : undefined;
  t.after(() => { delete globalThis.qqMusicQR; });
  t.mock.method(globalThis, "fetch", async (_, { body, headers }) => {
    const { req, comm } = JSON.parse(body);
    const reply = raw => new Response(`{"code":0,"req":{"code":0,"data":${raw}}}`);
    switch (req.method) {
      case "GetSession": return reply('{"session":{"uid":"uid","sid":"sid"}}');
      case "CreateQRCode": return reply('{"qrcodeID":"qr-id","qrcode":"iVBORw0KGgo="}');
      case "Login":
        logins++;
        assert.ok(body.includes(`"musicid":${id},`));
        assert.equal(req.param.token, `test-"${id}"`);
        return reply(`{"musicid":${loginID},"musickey":"W_X_sample"}`);
      case "GetLoginUserInfo":
        assert.equal(comm.uin, id);
        assert.equal(comm.tmeLoginType, 1);
        assert.ok(headers.Cookie.includes(`qqmusic_uin=${id};`));
        return reply(`{"uin":${profileID},"nick":"Listener ${id}"}`);
      default: assert.fail(req.method);
    }
  });
  const poll = async raw => {
    payload = raw;
    const { key } = await auth.qr.start();
    return auth.qr.poll(key);
  };
  const approved = uin => `{"cookies":{"qqmusic_uin":{"value":${uin}},"qqmusic_key":{"value":${JSON.stringify(`test-"${id}"`)}}}}`;
  const invalid = [
    ["{", /授权格式/], ['{"cookies":{}}', /账号 ID 缺失/],
    ['{"cookies":{"qqmusic_uin":"42"}}', /密钥缺失/],
    ...['"1e18"', '"-42"', '"0"', '"12345678901234567890"', '"42,0"', '[42]'].map(v => [approved(v), /账号 ID 格式/]),
  ];
  for (const [raw, message] of invalid) await assert.rejects(poll(raw), message);
  assert.equal(logins, 0);
  profileID = neighbor;
  await assert.rejects(poll(approved(id)), /验证失败/);
  profileID = id;
  loginID = neighbor;
  await assert.rejects(poll(approved(id)), /验证失败/);
  assert.equal(api.storage.size, 0);
  loginID = id;
  for (const raw of [id, JSON.stringify(id)]) {
    assert.equal((await poll(approved(raw))).status, "signedIn");
    assert.equal(JSON.parse(api.storage.get("session")).uin, id);
    assert.deepEqual(await auth.status(), { signedIn: true, id, name: `Listener ${id}`, avatar: "" });
    await auth.signOut();
  }
});

test("QQ verifies nested login profiles without relying on a second top-level UIN", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const { auth } = registered.sources[0];
  const id = "1234567890123456789";
  const other = "1234567890123456788";
  const info = { nick: "Listener", logo: "https://y.qq.com/avatar.jpg" };
  const login = { str_musicid: id, musickey: "W_X_sample" };
  let credentials = login, profile = { info }, profileCode = 0;
  globalThis.qqMusicQR = op => op === "poll" ? {
    type: "cookies", payload: JSON.stringify({ cookies: { qqmusic_uin: id, qqmusic_key: "temporary" } }),
  } : undefined;
  t.after(() => { delete globalThis.qqMusicQR; });
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    const { req, comm } = JSON.parse(body);
    const reply = (data, code = 0) => Response.json({ code: 0, req: { code, data } });
    switch (req.method) {
      case "GetSession": return reply({ session: { uid: "uid", sid: "sid" } });
      case "CreateQRCode": return reply({ qrcodeID: "qr-id", qrcode: "iVBORw0KGgo=" });
      case "Login": return reply(credentials);
      case "GetLoginUserInfo":
        assert.equal(comm.authst, login.musickey);
        assert.equal(comm.tmeLoginType, 1);
        return reply(profile, profileCode);
      default: assert.fail(req.method);
    }
  });
  const scan = async () => auth.qr.poll((await auth.qr.start()).key);
  const expected = { signedIn: true, id, name: info.nick, avatar: info.logo };
  assert.equal((await scan()).status, "signedIn");
  assert.deepEqual(await auth.status(), expected);
  profile = { userInfo: { ...info, uin: id } };
  assert.deepEqual(await auth.status(), expected);
  profileCode = 1000;
  assert.deepEqual(await auth.status(), { signedIn: false });
  await auth.signOut();
  await assert.rejects(scan(), /资料请求失败.*1000/);
  profileCode = 0;
  for (profile of [{}, { info: {} }, { info: { nick: "" } }, { nick: "anonymous" }]) {
    await assert.rejects(scan(), /资料不完整/);
  }
  for (profile of [{ uin: other, info }, { uin: id, info: { ...info, uin: other } },
    { userInfo: { ...info, musicid: other } }, { info: { ...info, uin: 0 } }]) {
    await assert.rejects(scan(), /资料账号不一致/);
  }
  profile = { info };
  credentials = { ...login, str_musicid: other };
  await assert.rejects(scan(), /扫码账号不一致/);
  credentials = { ...login, musickey: "" };
  await assert.rejects(scan(), /登录凭证无效/);
  assert.equal(api.storage.size, 0);
});

test("batch metadata uses labeled details and checks each returned MID", async (t) => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const id = "0039MnYb0qxYhV";
  const song = { code: 0, data: {
    track_info: { mid: id, genre: 1, language: 0, time_public: "2003-07-31" },
    info: { genre: { content: [{ value: "Pop" }] }, lan: { content: [{ value: "国语" }] } },
  } };
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.req_0.param.song_mid, id);
    assert.equal(body.req_1.param.song_mid, "001Qu4I30eVFYb");
    return { ok: true, json: async () => ({ code: 0, req_0: song, req_1: song }) };
  });
  assert.deepEqual(await registered.sources[0].metadataBatch([id, id, "001Qu4I30eVFYb"]), [
    { id, genres: ["Pop"], language: "国语", releaseYear: 2003 },
  ]);
});

test("QQ availability matches returned MIDs and rejects trial audio", async (t) => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const ids = ["A".repeat(14), "B".repeat(14)];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    assert.deepEqual(JSON.parse(init.body).req_1.param.songmid, ids);
    return Response.json({ req_1: { data: { midurlinfo: [
      { songmid: ids[1], purl: "RS02trial.mp3" }, { songmid: ids[0], purl: "M500full.mp3" },
      { songmid: "other", purl: "other.mp3" },
    ] } } });
  });
  assert.deepEqual(await registered.sources[0].availabilityBatch(ids), [
    { id: ids[1], state: "preview" }, { id: ids[0], state: "playable" },
  ]);
});

test("qqmusic reports gateway and account errors separately", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const source = registered.sources[0];
  let response;
  t.mock.method(globalThis, "fetch", async () => response);
  await assert.rejects(source.playlist("list.1.2"), { code: "AUTH_REQUIRED" });
  for (const [status, code] of [[401, "AUTH_REQUIRED"], [429, "RATE_LIMITED"], [403, "PERMISSION_DENIED"], [503, "UNAVAILABLE"]]) {
    response = { ok: false, status };
    await assert.rejects(source.search("test"), { code });
  }
  response = { ok: true, json: async () => { throw new SyntaxError("invalid"); } };
  await assert.rejects(source.search("test"), { code: "INVALID_RESPONSE" });
  response = { ok: true, json: async () => ({ code: 0 }) };
  await assert.rejects(source.search("test"), { code: "INVALID_RESPONSE" });
  response = { ok: true, json: async () => ({ code: 0, req: { code: 0 } }) };
  assert.deepEqual(await source.search("test"), []);
});

test("QQ Music continues by page number with a fixed request size", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const source = registered.sources[0];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { query, page_num, num_per_page } = JSON.parse(init.body).req.param;
    requests.push([query, page_num, num_per_page]);
    const items = Array.from({ length: page_num === 1 ? 2 : 1 }, (_, i) => ({ mid: String(10 * page_num + i).padStart(14, "0"), name: "Song" }));
    return { ok: true, json: async () => ({ code: 0, req: { code: 0, data: { body: { item_song: items } } } }) };
  });
  const first = await source.search("test", { limit: 2 });
  assert.equal(first.nextCursor, "2");
  const last = await source.search("test", { limit: 2, cursor: first.nextCursor });
  assert.equal(last.tracks.length, 1);
  assert.equal(last.nextCursor, undefined);
  await assert.rejects(source.search("test", { cursor: "oops" }), { code: "INVALID_RESPONSE" });
  assert.deepEqual(requests, [["test", 1, 2], ["test", 2, 2]]);
});

test("QQ Music binds comments to the exact recording and continues by sequence", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const { comments } = registered.sources[0];
  const mid = "0039MnYb0qxYhV";
  let wrong = false, calls = 0;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    assert.equal(init.headers.Cookie, undefined);
    const { req } = JSON.parse(init.body);
    const reply = data => ({ ok: true, json: async () => ({ code: 0, req: { code: 0, data } }) });
    if (req.method === "get_song_detail_yqq") {
      assert.equal(req.param.song_mid, mid);
      return reply({ track_info: { mid: wrong ? "other" : mid, id: 123 } });
    }
    assert.equal(req.method, "GetNewCommentList");
    assert.equal(req.param.BizId, "123");
    assert.equal(req.param.PageNum, calls);
    assert.equal(req.param.LastCommentSeqNo, calls ? "00025" : "");
    calls++;
    return reply({ CommentList: { HasMore: 1, Comments: [
      { CmId: "A", Nick: "N", Content: "Test", SeqNo: "00025", PubTime: 1700000000, PraiseNum: 12, EncryptUin: "private" },
    ] } });
  });
  const page = await comments(mid, { limit: 20 });
  assert.deepEqual(page, { items: [{ id: "A", author: "N", text: "Test", timeMs: 1700000000000, likes: 12 }], nextCursor: "1:00025" });
  assert.equal((await comments(mid, { limit: 20, cursor: page.nextCursor })).nextCursor, undefined);
  wrong = true;
  await assert.rejects(comments(mid, { limit: 20 }), { code: "INVALID_RESPONSE" });
  assert.equal(calls, 2);
});

test("QQ Music continues by page number when public comments omit the sequence", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const mid = "0039MnYb0qxYhV";
  const { comments } = registered.sources[0];
  let page = 0;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { req } = JSON.parse(init.body);
    const reply = data => ({ ok: true, json: async () => ({ code: 0, req: { code: 0, data } }) });
    if (req.method === "get_song_detail_yqq") return reply({ track_info: { mid, id: 123 } });
    assert.equal(req.param.PageNum, page);
    assert.equal(req.param.LastCommentSeqNo, "");
    page++;
    return reply({ CommentList: { HasMore: page === 1 ? 1 : 0, Comments: [
      { CmId: String(page), Content: "Text", SeqNo: "" },
    ] } });
  });
  const first = await comments(mid, { limit: 20 });
  assert.equal(first.nextCursor, "1:");
  const second = await comments(mid, { limit: 20, cursor: first.nextCursor });
  assert.equal(second.items[0].id, "2");
  assert.equal(second.nextCursor, undefined);
  await assert.rejects(comments(mid, { limit: 20, cursor: "bad" }), { code: "INVALID_RESPONSE" });
});

test("QQ likes advance by raw rows, reuse the playlist and isolate failed refresh and sign-out", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", JSON.stringify({ uin: "42", key: "sample" }));
  t.after(activate(api));
  const { library, auth } = registered.sources[0];
  let lists = 0, fail = false;
  const offsets = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { req, comm } = JSON.parse(init.body);
    assert.equal(comm.authst, "sample");
    const reply = data => Response.json({ code: 0, req: { code: 0, data } });
    if (req.method === "GetPlaylistByUin") {
      lists++;
      return reply({ v_playlist: [{ tid: 9, dirId: 201, dirName: "Liked" }] });
    }
    assert.equal(req.method, "CgiGetDiss");
    assert.equal(req.param.disstid, 9);
    assert.equal(req.param.song_num, 2);
    offsets.push(req.param.song_begin);
    if (fail) return reply({ hasmore: 1, songlist: [] });
    const songlist = req.param.song_begin ? [{ mid: "00000000000002", name: "Second" }]
      : [{ mid: "00000000000001", name: "First" }, { mid: "bad", name: "Bad" }];
    return reply({ total_song_num: 3, songlist });
  });
  const first = await library.likedPage({ limit: 2 });
  assert.deepEqual(first.tracks.map(t => t.title), ["First"]);
  assert.match(first.nextCursor, /^\d+:2$/);
  assert.deepEqual(offsets, [0]);
  fail = true;
  await assert.rejects(library.likedPage({ limit: 2 }), { code: "INVALID_RESPONSE" });
  fail = false;
  const second = await library.likedPage({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.tracks.map(t => t.title), ["Second"]);
  assert.equal(second.nextCursor, undefined);
  assert.equal(lists, 2);
  assert.deepEqual(offsets, [0, 0, 2]);
  api.storage.set("session", JSON.stringify({ uin: "43", key: "other" }));
  await assert.rejects(library.likedPage({ limit: 2, cursor: first.nextCursor }), { code: "UNAVAILABLE" });
  await auth.signOut();
  await assert.rejects(library.likedPage({ limit: 2, cursor: first.nextCursor }), { code: "AUTH_REQUIRED" });
});

test("QQ playlist pages preserve repeats, use the raw offset and pin the verified owner", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", JSON.stringify({ uin: "42", key: "sample" }));
  t.after(activate(api));
  const { playlistPage } = registered.sources[0];
  const offsets = [];
  let lists = 0;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { req } = JSON.parse(init.body);
    const reply = data => Response.json({ code: 0, req: { code: 0, data } });
    if (req.method === "GetPlaylistByUin") {
      lists++;
      return reply({ v_playlist: [{ tid: 9, dirId: 8, dirName: "List" }] });
    }
    assert.equal(req.param.disstid, 9);
    assert.equal(req.param.dirid, 8);
    assert.equal(req.param.song_num, 3);
    offsets.push(req.param.song_begin);
    const row = { mid: "00000000000001", name: "Repeat" };
    if (!req.param.song_begin) return reply({ total_song_num: 4, songlist: [row, {}, row] });
    if (offsets.length === 2) return reply({ hasmore: 1, songlist: [] });
    return reply({ total_song_num: 4, songlist: [row] });
  });
  const first = await playlistPage("list.42.9", { limit: 3 });
  assert.equal(first.trackCount, 4);
  assert.equal(first.tracks.length, 2);
  const next = { limit: 3, cursor: first.nextCursor };
  await assert.rejects(playlistPage("list.42.8", next), { code: "UNAVAILABLE" });
  await assert.rejects(playlistPage("list.42.9", next), { code: "INVALID_RESPONSE" });
  const last = await playlistPage("list.42.9", next);
  assert.equal(last.tracks.length, 1);
  assert.equal(last.nextCursor, undefined);
  api.storage.set("session", JSON.stringify({ uin: "43", key: "other" }));
  await assert.rejects(playlistPage("list.42.9", next), { code: "UNAVAILABLE" });
  assert.deepEqual(offsets, [0, 3, 3]);
  assert.equal(lists, 1);
});


test("QQ Music keeps account recommendations separate from public radio", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const { home, radio, auth } = registered.sources[0];
  const mid = "00000000000001";
  const seed = { mid, name: "Seed" };
  const next = { mid: "00000000000002", name: "Next" };
  const session = JSON.stringify({ uin: "42", key: "sample" });
  let mode = "ok", feed = 0, related = 0;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { req, comm } = JSON.parse(init.body);
    const reply = data => ({ ok: true, json: async () => ({ code: 0, req: { code: 0, data } }) });
    if (req.method === "get_radio_track") {
      feed++;
      assert.equal(comm.uin, "42");
      assert.equal(req.param.id, 99);
      assert.match(init.headers.Cookie, /qqmusic_key=sample/);
      if (mode === "switch") await auth.signOut();
      if (mode === "bad") return reply({ tracks: {} });
      if (mode === "empty") return reply({ tracks: [] });
      return reply({ tracks: [seed, seed, {}, next] });
    }
    assert.equal(init.headers.Cookie, undefined);
    assert.equal(comm.authst, undefined);
    if (req.method === "get_song_detail_yqq") {
      assert.equal(req.param.song_mid, mid);
      return reply({ track_info: { mid: mode === "wrong" ? next.mid : mid, id: 123 } });
    }
    assert.equal(req.method, "GetSimilarSongs");
    assert.equal(req.param.songid, 123);
    related++;
    return reply({ retcode: 0, vecSong: [seed, next, next, null].map(track => ({ track })) });
  });
  assert.deepEqual(await home(), []);
  assert.equal(feed, 0);
  api.storage.set("session", session);
  const [shelf] = await home();
  assert.equal(shelf.key, "for-you");
  assert.deepEqual(shelf.tracks.map(t => t.id), [mid, next.mid]);
  const track = { id: "pl:qqmusic/qqmusic:" + mid };
  assert.deepEqual((await radio(track)).map(t => t.id), [next.mid]);
  mode = "wrong";
  await assert.rejects(radio(track), { code: "INVALID_RESPONSE" });
  assert.equal(related, 1);
  mode = "empty";
  assert.deepEqual(await home(), []);
  mode = "bad";
  await assert.rejects(home(), { code: "INVALID_RESPONSE" });
  mode = "switch";
  await assert.rejects(home(), /已切换/);
  assert.deepEqual(await home(), []);
});

test("QQ public catalog links songs to albums, artist releases and paged artist tracks", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", JSON.stringify({ uin: "42", key: "private" }));
  t.after(activate(api));
  const source = registered.sources[0];
  const singerMid = "A".repeat(14), albumMid = "B".repeat(14);
  const singer = { mid: singerMid, name: "Singer" };
  const album = { albumMid, albumName: "Record", albumType: "EP", publishDate: "2020-01-01" };
  const songs = [1, 2, 3].map(i => ({ songInfo: { mid: String(i).repeat(14), name: "Track " + i,
    singer: [singer], album: { mid: albumMid, name: "Record", pmid: albumMid + "_2" } } }));
  const offsets = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { req, comm } = JSON.parse(init.body);
    assert.equal(init.headers.Cookie, undefined);
    assert.equal(comm.authst, undefined);
    const reply = data => Response.json({ code: 0, req: { code: 0, data } });
    switch (req.method) {
      case "DoSearchForQQMusicMobile": return reply({ body: { item_song: [songs[0].songInfo] } });
      case "GetSingerDetail": return reply({ singer_list: [{ basic_info: { singer_mid: singerMid, name: "Singer" } }] });
      case "GetAlbumList": return reply({ singerMid, albumList: [album, album], total: 2 });
      case "GetSingerSongList": return reply({ singerMid, songList: songs.slice(req.param.begin), totalNum: 3 });
      case "GetAlbumDetail":
        assert.equal(req.param.albumMId, albumMid);
        return reply({ basicInfo: album, singer: { singerList: [singer] } });
      case "GetAlbumSongList":
        offsets.push(req.param.begin);
        return reply({ albumMid, totalNum: 3, songList: songs.slice(req.param.begin, req.param.begin + 2) });
      default: assert.fail(req.method);
    }
  });
  const [track] = await source.search("Demo");
  assert.ok(track.artwork[0].url.endsWith("_2.jpg"));
  const detail = await source.album(track.album.id);
  assert.equal(detail.year, "2020");
  assert.deepEqual(offsets, [0, 2]);
  assert.deepEqual(detail.tracks.map(t => t.id), songs.map(s => s.songInfo.mid));
  const artist = await source.artist(track.artists[0].id);
  assert.equal(artist.topTracks.length, 3);
  assert.equal(artist.singles.length, 1);
  assert.equal(artist.singles[0].id, albumMid);
  const first = await source.playlistPage(artist.songsId, { limit: 2 });
  assert.equal(first.nextCursor, "2");
  const last = await source.playlistPage(artist.songsId, { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(last.tracks.map(t => t.id), [songs[2].songInfo.mid]);
  assert.deepEqual((await source.playlist(artist.songsId)).tracks, detail.tracks);
});

test("QQ rejects unrelated catalog and resolve responses and skips mismatched lyrics", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const source = registered.sources[0];
  const mid = "A".repeat(14), other = "B".repeat(14);
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { req, req_1 } = JSON.parse(init.body);
    if (req_1) return Response.json({ req_0: { data: { track_info: { mid: other } } } });
    const data = { basicInfo: { albumMid: other, albumName: "Other" }, singerMid: other, songList: [],
      body: { item_song: [{ mid, name: "Demo (Live)" }] } };
    assert.ok(req);
    return Response.json({ code: 0, req: { code: 0, data } });
  });
  await assert.rejects(source.album(mid), { code: "INVALID_RESPONSE" });
  await assert.rejects(source.artist(mid), { code: "INVALID_RESPONSE" });
  await assert.rejects(source.playlistPage("artist." + mid, { limit: 10 }), { code: "INVALID_RESPONSE" });
  await assert.rejects(source.resolve({ id: mid }), { code: "INVALID_RESPONSE" });
  assert.equal(await registered.lyrics[0].query({ id: "other:1" }, { title: "Demo" }), null);
});

test("QQ one-shot collections preserve playlist repeats but deduplicate likes and reject missing pages", async t => {
  const { api, registered } = makeMockAPI();
  api.storage.set("session", JSON.stringify({ uin: "42", key: "test" }));
  t.after(activate(api));
  const source = registered.sources[0];
  let invalid = false;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { req } = JSON.parse(init.body);
    const song = { mid: "A".repeat(14), name: "Song" };
    const data = req.method === "GetPlaylistByUin" ? { v_playlist: [{ tid: 9, dirId: 201, dirName: "Liked" }] }
      : invalid ? { hasmore: 1, songlist: [] } : { songlist: [song, song], total_song_num: 2 };
    return Response.json({ code: 0, req: { code: 0, data } });
  });
  assert.equal((await source.playlist("list.42.9")).tracks.length, 2);
  assert.equal((await source.library.liked()).length, 1);
  invalid = true;
  await assert.rejects(source.library.liked(), { code: "INVALID_RESPONSE" });
});

test("QQ artist pages fill the host limit even when the gateway caps each request at 30", async t => {
  const { api, registered } = makeMockAPI();
  t.after(activate(api));
  const singerMid = "A".repeat(14), offsets = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { begin } = JSON.parse(init.body).req.param;
    offsets.push(begin);
    const songList = Array.from({ length: Math.min(30, 101 - begin) }, (_, i) => ({
      songInfo: { mid: String(begin + i).padStart(14, "0"), name: "Song " + (begin + i) },
    }));
    return Response.json({ code: 0, req: { code: 0, data: { singerMid, songList, totalNum: 101 } } });
  });
  const { playlistPage } = registered.sources[0];
  const first = await playlistPage("artist." + singerMid, { limit: 100 });
  assert.equal(first.tracks.length, 100);
  assert.equal(first.nextCursor, "100");
  const last = await playlistPage(first.id, { limit: 100, cursor: first.nextCursor });
  assert.deepEqual(last.tracks.map(t => t.title), ["Song 100"]);
  assert.deepEqual(offsets, [0, 30, 60, 90, 100]);
});
