// Only ship registry-listed files. A relative registry keeps downloads on the same host.
import "./validate.mjs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = path.join(root, "dist");
const index = await readFile(path.join(root, "registry.json"));
const registry = JSON.parse(index);
if (registry.baseUrl) throw new Error("Market files must resolve relative to registry.json");

await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const entry of [...registry.plugins, ...registry.themes]) {
  for (const file of entry.files) {
    const name = path.join(entry.path, file);
    const target = path.join(out, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await readFile(path.join(root, name)));
  }
}
await writeFile(path.join(out, "registry.json"), index);
await writeFile(path.join(out, "_headers"), `/*
  Cache-Control: public, no-cache, must-revalidate
  X-Content-Type-Options: nosniff
  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'
`);
await writeFile(path.join(out, "_redirects"), "/ /registry.json 302\n");
