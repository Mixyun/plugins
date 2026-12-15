// Regression tests for the remaining-time plugin. No dependencies:
// run with `node --test tests/*.test.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL("../plugins/remaining-time/index.js", import.meta.url),
  "utf8",
);
const { default: activate } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

function harness() {
  let state;
  let page;
  let widget;
  let command;
  const toasts = [];
  const api = {
    player: {
      state: () => state,
      on: () => () => {},
    },
    commands: {
      register: (registered) => {
        command = registered;
      },
    },
    ui: {
      toast: (message) => toasts.push(message),
      text: (value, options = {}) => ({ text: value, options }),
      heading: (value) => ({ heading: value }),
      column: (children) => ({ column: children }),
      addSidebarItem: () => {},
      addPage: (registered) => {
        page = registered;
      },
      addWidget: (registered) => {
        widget = registered;
      },
    },
  };
  activate(api);

  function render(component) {
    let elements;
    const cleanup = component.render({
      set: (...args) => {
        elements = args;
      },
    });
    if (typeof cleanup === "function") cleanup();
    return JSON.stringify(elements);
  }

  return {
    setState(next) {
      state = next;
    },
    renderPage: () => render(page),
    renderWidget: () => render(widget),
    announce() {
      toasts.length = 0;
      command.run();
      return toasts.at(-1);
    },
  };
}

test("unknown current duration is shown as unknown, not 0:00", () => {
  const app = harness();
  app.setState({
    track: { title: "Podcast", artists: [] },
    durationMs: 0,
    positionMs: 0,
    speed: 1,
    index: 0,
    queue: [{ durationMs: 0 }],
  });
  for (const output of [app.renderPage(), app.renderWidget()]) {
    assert.match(output, /Duration unknown/);
    assert.doesNotMatch(output, /0:00/);
  }
  assert.equal(
    app.announce(),
    "Current track: Duration unknown. Last track in the queue.",
  );
});

test("unknown next duration is not reported as a zero queue", () => {
  const app = harness();
  app.setState({
    track: { title: "A", artists: [] },
    durationMs: 60000,
    positionMs: 10000,
    speed: 1,
    index: 0,
    queue: [{ durationMs: 60000 }, { durationMs: 0 }],
  });
  assert.match(app.renderPage(), /Queue after this track: unknown/);
  assert.doesNotMatch(app.renderWidget(), /0:00/);
});

test("mixed queue shows a known lower bound", () => {
  const app = harness();
  app.setState({
    track: { title: "A", artists: [] },
    durationMs: 60000,
    positionMs: 10000,
    speed: 1,
    index: 0,
    queue: [{ durationMs: 60000 }, { durationMs: 0 }, { durationMs: 61900 }],
  });
  assert.match(app.renderPage(), /Queue after this track: at least 1:01/);
  assert.match(app.announce(), /Queue after this track: at least 1:01\.$/);
});

test("known durations keep the remaining-time display", () => {
  const app = harness();
  app.setState({
    track: { title: "A", artists: [{ name: "X" }] },
    durationMs: 60000,
    positionMs: 15000,
    speed: 1,
    index: 0,
    queue: [{ durationMs: 60000 }, { durationMs: 30000 }],
  });
  assert.match(app.renderPage(), /0:45 left in this track/);
  assert.match(app.renderPage(), /Queue after this track: 0:30/);
  assert.match(app.renderWidget(), /0:45 left/);
});
