import assert from "node:assert/strict";
import test from "node:test";
import activate from "../plugins/bilibili/index.js";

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
    assert.equal(best.headers.Referer, "https://www.bilibili.com/");

    const saver = await src.resolve({ id: `pl:bilibili/bilibili:${bvid}`, title: "晴天 Live" }, { quality: "saver" });
    assert.equal(saver.url, "https://upos-sz.bilivideo.com/low.m4s");

    cleanup();
  } finally {
    globalThis.fetch = origFetch;
  }
});
