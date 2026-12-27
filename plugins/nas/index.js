export default function activate(api) {
  return api.sources.registerProvider("nas", (method, input) => {
    switch (method) {
      case "search": {
        const terms = input.query.trim().split(/\s+/).filter(Boolean);
        return { query: terms.join(" "), limit: input.limit, kinds: ["tracks"] };
      }
      case "resolve": {
        const [account, path] = input.id.slice(4).split(".");
        if (!input.id.startsWith("nas:") || !account || !path) throw new Error("Invalid WebDAV recording");
        return "nas";
      }
      case "browse":
        return input.flatMap((entry, index) =>
          entry.directory || /^(flac|mp3|m4a|mp4|ogg|oga|opus|wav|wave)$/i.test(entry.extension) ? [index] : []);
      default: throw new Error("Unsupported WebDAV operation");
    }
  });
}
