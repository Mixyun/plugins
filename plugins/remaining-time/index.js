// Remaining Time: shows how much of the current track and of the queue after
// it is left. It reads only the player state: no network, notifications or
// stored data.

const icon =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';

function formatMs(ms, round = Math.round) {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.max(0, round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return hours + ":" + String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
  }
  return minutes + ":" + String(seconds).padStart(2, "0");
}

function summary(api) {
  const state = api.player.state();
  const speed = state.speed > 0 ? state.speed : 1;
  const position = Number.isFinite(state.positionMs) ? state.positionMs : 0;
  const trackLeft =
    state.track && Number.isFinite(state.durationMs) && state.durationMs > 0
      ? Math.max(0, (state.durationMs - position) / speed)
      : null;
  let queueLeft = 0;
  let queueUnknown = false;
  const hasNext =
    state.index >= 0 && Array.isArray(state.queue) && state.queue.length > state.index + 1;
  if (hasNext) {
    for (let i = state.index + 1; i < state.queue.length; i++) {
      const duration = state.queue[i] && state.queue[i].durationMs;
      if (Number.isFinite(duration) && duration > 0) queueLeft += duration;
      else queueUnknown = true;
    }
  }
  const track = state.track;
  const artists =
    track && Array.isArray(track.artists)
      ? track.artists
          .map((artist) => artist && artist.name)
          .filter(Boolean)
          .join(", ")
      : "";
  return {
    state,
    trackLeft,
    queueLeft,
    queueUnknown,
    hasNext,
    title: track ? track.title : "",
    artists,
  };
}

function trackLeftLine(info) {
  return info.trackLeft === null ? "Duration unknown" : formatMs(info.trackLeft) + " left";
}

function queueLine(info) {
  if (!info.hasNext) return "Last track in the queue";
  if (!info.queueUnknown) return "Queue after this track: " + formatMs(info.queueLeft);
  if (info.queueLeft > 0) {
    return (
      "Queue after this track: at least " + formatMs(info.queueLeft, Math.floor)
    );
  }
  return "Queue after this track: unknown";
}

function mount(api, view, build) {
  let lastKey = "";
  const draw = () => {
    const next = build();
    if (next.key === lastKey) return;
    lastKey = next.key;
    view.set.apply(view, next.elements);
  };
  const offs = [
    api.player.on("progress", draw),
    api.player.on("trackchange", draw),
    api.player.on("statechange", draw),
    api.player.on("queuechange", draw),
  ];
  const timer = setInterval(draw, 1000);
  draw();
  return () => {
    clearInterval(timer);
    for (const off of offs) off();
  };
}

export default function activate(api) {
  api.commands.register({
    id: "announce",
    title: "Remaining time: announce",
    run: () => {
      const info = summary(api);
      if (!info.state.track) {
        api.ui.toast("Nothing is playing.");
        return;
      }
      api.ui.toast(
        "Current track: " + trackLeftLine(info) + ". " + queueLine(info) + ".",
      );
    },
  });

  api.ui.addSidebarItem({
    id: "page",
    label: "remaining time",
    icon,
    page: "remaining",
  });

  api.ui.addPage({
    name: "remaining",
    title: "remaining time",
    render(view) {
      const { text, heading, column } = api.ui;
      return mount(api, view, () => {
        const info = summary(api);
        if (!info.state.track) {
          return {
            key: "empty",
            elements: [text("Nothing is playing.", { size: "subtitle", tone: "muted" })],
          };
        }
        const current = trackLeftLine(info);
        const queue = queueLine(info);
        return {
          key: info.title + "|" + info.artists + "|" + current + "|" + queue,
          elements: [
            column([
              text(info.title || "Unknown track", { size: "subtitle" }),
              info.artists ? text(info.artists, { tone: "muted" }) : null,
              heading("Remaining"),
              text(
                current === "Duration unknown"
                  ? current
                  : current + " in this track",
                { size: "title", tone: "accent" },
              ),
              text(queue),
            ]),
          ],
        };
      });
    },
  });

  api.ui.addWidget({
    id: "remaining",
    title: "remaining time",
    render(view) {
      const { text } = api.ui;
      return mount(api, view, () => {
        const info = summary(api);
        if (!info.state.track) {
          return {
            key: "empty",
            elements: [text("Nothing is playing.", { size: "small", tone: "muted" })],
          };
        }
        const current = trackLeftLine(info);
        const queue = queueLine(info);
        return {
          key: current + "|" + queue,
          elements: [
            text(current, { size: "subtitle", tone: "accent" }),
            text(queue, { size: "small", tone: "muted" }),
          ],
        };
      });
    },
  });
}
