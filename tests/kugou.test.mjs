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
