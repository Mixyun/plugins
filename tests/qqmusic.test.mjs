import assert from "node:assert/strict";
import test from "node:test";
import activate from "../plugins/qqmusic/index.js";

function makeMockAPI() {
  const registered = { sources: [], lyrics: [], sidebar: [], pages: [] };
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
  const mid = "0039MnYb0qxYhV";
  const lrcB64 = Buffer.from("[00:01.50]故事的小黄花\n[00:05.00]从出生那年就飘着", "utf8").toString("base64");

  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.req && body.req.method === "DoSearchForQQMusicMobile") {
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
    assert.equal(audio.url, `https://ws.stream.qqmusic.qq.com/M800${mid}.mp3?vkey=test`);
    assert.equal(audio.mimeType, "audio/mpeg");
    assert.equal(audio.headers.Referer, "https://y.qq.com/");

    const lyrics = await src.lyrics({ id: `pl:qqmusic/qqmusic:${mid}` });
    assert.equal(lyrics.synced, true);
    assert.equal(lyrics.lines.length, 2);
    assert.equal(lyrics.lines[0].timeMs, 1500);
    assert.equal(lyrics.lines[0].text, "故事的小黄花");

    cleanup();
  } finally {
    globalThis.fetch = origFetch;
  }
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
