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

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "mixyun-registry-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(path.join(root, "registry.json"), path.join(dir, "registry.json"));
  cpSync(path.join(root, "scripts"), path.join(dir, "scripts"), { recursive: true });
  cpSync(path.join(root, "plugins"), path.join(dir, "plugins"), { recursive: true });
  return dir;
}

function validate(dir) {
  return spawnSync(process.execPath, ["scripts/validate.mjs"], {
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

test("accepts the current registry", (t) => {
  const result = validate(fixture(t));
  assert.equal(result.status, 0, result.stderr);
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
  writeFileSync(path.join(dir, "plugins/remaining-time/plugin.json"), "null");
  syncChecksum(dir, "plugins/remaining-time/plugin.json");
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /plugin\.json: must be a non-empty JSON object/);
});

test("rejects string permissions even when both sides match", (t) => {
  const dir = fixture(t);
  const manifestPath = path.join(dir, "plugins/remaining-time/plugin.json");
  const manifest = readJSON(manifestPath);
  manifest.permissions = "playback";
  writeJSON(manifestPath, manifest);
  syncChecksum(dir, "plugins/remaining-time/plugin.json");
  const registryPath = path.join(dir, "registry.json");
  const registry = readJSON(registryPath);
  registry.plugins[0].permissions = "playback";
  writeJSON(registryPath, registry);
  const result = validate(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /permissions must be an array/);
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
