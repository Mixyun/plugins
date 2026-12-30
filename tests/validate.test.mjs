// Regression tests for scripts/validate.mjs. No dependencies:
// run with `node --test tests/*.test.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const firstPlugin = readJSON(path.join(root, "registry.json")).plugins[0].path;

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "mixyun-registry-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(path.join(root, "registry.json"), path.join(dir, "registry.json"));
  cpSync(path.join(root, "scripts"), path.join(dir, "scripts"), { recursive: true });
  cpSync(path.join(root, "plugins"), path.join(dir, "plugins"), { recursive: true });
  return dir;
}

function validate(dir, ...args) {
  return spawnSync(process.execPath, ["scripts/validate.mjs", ...args], {
    cwd: dir,
    encoding: "utf8",
  });
}

function readJSON(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJSON(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2));
}

function syncChecksum(dir, relativeFile) {
  const registryPath = path.join(dir, "registry.json");
  const registry = readJSON(registryPath);
  const digest = createHash("sha256")
    .update(readFileSync(path.join(dir, relativeFile)))
    .digest("hex");
  registry.plugins[0].checksums[path.posix.basename(relativeFile)] = digest;
  writeJSON(registryPath, registry);
}

test("sync adds the example and updates just its entry and checksums", (t) => {
  const dir = fixture(t);
  const file = path.join(dir, "registry.json");
  const before = readJSON(file);
  const id = "hello-mixyun";
  const plugin = path.join(dir, "plugins", id);
  cpSync(path.join(root, "examples", id), plugin, { recursive: true });
  const added = validate(dir, "--sync", id);
  assert.equal(added.status, 0, added.stderr);
  const first = readJSON(file).plugins.at(-1);
  assert.equal(first.path, `plugins/${id}`);
  const manifest = path.join(plugin, "plugin.json");
  writeJSON(manifest, { ...readJSON(manifest), version: "1.0.1" });
  const updated = validate(dir, "--sync", id);
  assert.equal(updated.status, 0, updated.stderr);
  const after = readJSON(file);
  const last = after.plugins.pop();
  assert.deepEqual(after, before);
  assert.equal(last.version, "1.0.1");
  assert.notEqual(first.checksums["plugin.json"], last.checksums["plugin.json"]);
  assert.equal(validate(dir).status, 0);
});

test("sync leaves the index intact if validation fails", (t) => {
  const dir = fixture(t);
  const file = path.join(dir, "registry.json");
  const before = readFileSync(file);
  const manifest = path.join(dir, "plugins/netease/plugin.json");
  writeJSON(manifest, { ...readJSON(manifest), permissions: ["unknown"] });
  assert.notEqual(validate(dir, "--sync", "netease").status, 0);
  assert.deepEqual(readFileSync(file), before);
});

test("accepts the current registry", (t) => {
  const result = validate(fixture(t));
  assert.equal(result.status, 0, result.stderr);
});

test("requires registry version 2", (t) => {
  const dir = fixture(t);
  const registryPath = path.join(dir, "registry.json");
  const registry = readJSON(registryPath);
  registry.version = 1;
  writeJSON(registryPath, registry);
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /registry\.json: version must be 2/);
});

test("rejects falsy registry JSON values", (t) => {
  for (const value of ["null", "false", "0", '""', "[]"]) {
    const dir = fixture(t);
    writeFileSync(path.join(dir, "registry.json"), value);
    const result = validate(dir);
    assert.notEqual(result.status, 0, value);
    assert.match(result.stderr, /registry\.json: must be a non-empty JSON object/);
  }
});

test("rejects a falsy manifest even when its checksum matches", (t) => {
  const dir = fixture(t);
  writeFileSync(path.join(dir, `${firstPlugin}/plugin.json`), "null");
  syncChecksum(dir, `${firstPlugin}/plugin.json`);
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /plugin\.json: must be a non-empty JSON object/);
});

test("rejects string permissions even when both sides match", (t) => {
  const dir = fixture(t);
  const manifestPath = path.join(dir, `${firstPlugin}/plugin.json`);
  const manifest = readJSON(manifestPath);
  manifest.permissions = "playback";
  writeJSON(manifestPath, manifest);
  syncChecksum(dir, `${firstPlugin}/plugin.json`);
  const registryPath = path.join(dir, "registry.json");
  const registry = readJSON(registryPath);
  registry.plugins[0].permissions = "playback";
  writeJSON(registryPath, registry);
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /permissions must be an array/);
});

test("requires registry and manifest source to match", (t) => {
  const dir = fixture(t);
  const registryPath = path.join(dir, "registry.json");
  const registry = readJSON(registryPath);
  registry.plugins.find((plugin) => plugin.id === "netease").source = "kugou";
  writeJSON(registryPath, registry);
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /source does not match registry/);
});

test("counts the name limit in UTF-8 bytes", (t) => {
  for (const [count, accepted] of [
    [20, true],
    [21, false],
  ]) {
    const dir = fixture(t);
    const name = "糖".repeat(count);
    const manifestPath = path.join(dir, `${firstPlugin}/plugin.json`);
    const manifest = readJSON(manifestPath);
    manifest.name = name;
    writeJSON(manifestPath, manifest);
    syncChecksum(dir, `${firstPlugin}/plugin.json`);
    const registryPath = path.join(dir, "registry.json");
    const registry = readJSON(registryPath);
    registry.plugins[0].name = name;
    writeJSON(registryPath, registry);
    const result = validate(dir);
    if (accepted) {
      assert.equal(result.status, 0, result.stderr);
    } else {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /name is required and at most 60 UTF-8 bytes/);
    }
  }
});

test("rejects files larger than 8 MB", (t) => {
  const dir = fixture(t);
  writeFileSync(
    path.join(dir, `${firstPlugin}/index.js`),
    Buffer.alloc(8 * 1024 * 1024 + 1),
  );
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /index\.js is larger than 8 MB/);
});

test("rejects a checksum mismatch", (t) => {
  const dir = fixture(t);
  const registryPath = path.join(dir, "registry.json");
  const registry = readJSON(registryPath);
  registry.plugins[0].checksums["index.js"] = "0".repeat(64);
  writeJSON(registryPath, registry);
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksums for index\.js is/);
});

test("plugin icons must be listed images and match the manifest", (t) => {
  const dir = fixture(t);
  const file = path.join(dir, "registry.json");
  const registry = readJSON(file);
  const entry = registry.plugins.find(plugin => plugin.id === "kugou");
  entry.icon = "index.js";
  writeJSON(file, registry);
  const invalid = validate(dir);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /icon must be a relative/);
  delete entry.icon;
  writeJSON(file, registry);
  const missing = validate(dir);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /icon does not match registry/);
});
