#!/usr/bin/env node
// Checks registry.json against the plugin folders and their manifests.
// No dependencies: run with `node scripts/validate.mjs`.

import { createHash } from "node:crypto";
import { lstat, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SOURCE_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PERMISSIONS = new Set(["network", "notifications", "storage", "playback", "library.likes.write", "sources.provider"]);
const MAX_FILES = 64;
const MAX_FILE_SIZE = 8 * 1024 * 1024;
const errors = [];

function fail(message) {
  errors.push(message);
}

function validFile(name) {
  return typeof name === "string" && FILE_RE.test(name) && path.posix.normalize(name) === name && !name.includes("..");
}

async function fileSHA256(file) {
  const data = await readFile(file);
  return createHash("sha256").update(data).digest("hex");
}

function sameSet(a, b) {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size !== right.size) return false;
  for (const item of left) if (!right.has(item)) return false;
  return true;
}

async function readJSON(file, label) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    fail(`${label}: cannot read (${err.code ?? err.message})`);
    return null;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    fail(`${label}: invalid JSON (${err.message})`);
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label}: must be a non-empty JSON object`);
    return null;
  }
  return value;
}

async function checkEntry(kind, entry, folder, seen) {
  const where = `${kind} entry ${JSON.stringify(entry?.id ?? "?")}`;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    fail(`${where}: must be an object`);
    return;
  }
  if (typeof entry.id !== "string" || !ID_RE.test(entry.id)) {
    fail(`${where}: id must match ${ID_RE}`);
    return;
  }
  if (seen.has(entry.id)) fail(`${where}: duplicate id`);
  seen.add(entry.id);

  if (
    typeof entry.name !== "string" ||
    !entry.name.trim() ||
    Buffer.byteLength(entry.name, "utf8") > 60
  ) {
    fail(`${where}: name is required and at most 60 UTF-8 bytes`);
  }
  if (typeof entry.version !== "string" || !VERSION_RE.test(entry.version)) {
    fail(`${where}: version must be a semantic version`);
  }
  if (typeof entry.author !== "string" || !entry.author.trim()) {
    fail(`${where}: author is required`);
  }
  if (entry.description !== undefined && typeof entry.description !== "string") {
    fail(`${where}: description must be a string`);
  }
  if (
    entry.source !== undefined &&
    entry.source !== "" &&
    (typeof entry.source !== "string" || !SOURCE_RE.test(entry.source))
  ) {
    fail(`${where}: source must be lowercase letters, digits and dashes`);
  }
  if (entry.path !== `${folder}/${entry.id}`) {
    fail(`${where}: path must be ${folder}/${entry.id}`);
  }
  if (!Array.isArray(entry.files) || entry.files.length === 0 || entry.files.length > MAX_FILES) {
    fail(`${where}: files must list 1 to ${MAX_FILES} files`);
    return;
  }
  for (const file of entry.files) {
    if (!validFile(file)) fail(`${where}: invalid file path ${JSON.stringify(file)}`);
  }
  const manifestName = kind === "plugins" ? "plugin.json" : "theme.json";
  if (!entry.files.includes(manifestName)) fail(`${where}: files must list ${manifestName}`);

  const dir = path.join(root, folder, entry.id);
  let info;
  try {
    info = await lstat(dir);
  } catch {
    fail(`${where}: folder ${folder}/${entry.id} does not exist`);
    return;
  }
  if (!info.isDirectory()) {
    fail(`${where}: ${folder}/${entry.id} is not a directory`);
    return;
  }

  const existingFiles = new Set();
  for (const file of entry.files) {
    if (!validFile(file)) continue;
    const full = path.join(dir, ...file.split("/"));
    if (!full.startsWith(dir + path.sep)) {
      fail(`${where}: file ${file} escapes the plugin folder`);
      continue;
    }
    try {
      const st = await lstat(full);
      if (!st.isFile()) fail(`${where}: ${file} is not a regular file`);
      else if (st.size > MAX_FILE_SIZE) fail(`${where}: ${file} is larger than 8 MB`);
      else existingFiles.add(file);
    } catch {
      fail(`${where}: listed file ${file} does not exist`);
    }
  }

  const checksums = entry.checksums;
  if (!checksums || typeof checksums !== "object" || Array.isArray(checksums)) {
    fail(`${where}: checksums must map each file to its SHA-256`);
  } else {
    for (const file of entry.files) {
      if (!validFile(file)) continue;
      if (!Object.prototype.hasOwnProperty.call(checksums, file)) {
        fail(`${where}: checksums is missing ${file}`);
        continue;
      }
      const expected = checksums[file];
      if (typeof expected !== "string" || !SHA256_RE.test(expected)) {
        fail(`${where}: checksums for ${file} must be 64 lowercase hex characters`);
        continue;
      }
      if (!existingFiles.has(file)) continue;
      const full = path.join(dir, ...file.split("/"));
      try {
        const actual = await fileSHA256(full);
        if (actual !== expected) {
          fail(`${where}: checksums for ${file} is ${expected}, actual ${actual}`);
        }
      } catch (err) {
        fail(`${where}: cannot hash ${file} (${err.code ?? err.message})`);
      }
    }
    for (const file of Object.keys(checksums)) {
      if (!entry.files.includes(file)) {
        fail(`${where}: checksums lists ${JSON.stringify(file)}, which is not in files`);
      }
    }
  }

  const manifest = await readJSON(path.join(dir, manifestName), `${folder}/${entry.id}/${manifestName}`);
  if (!manifest) return;
  if (manifest.id !== entry.id) fail(`${where}: ${manifestName} id is ${JSON.stringify(manifest.id)}`);
  for (const key of ["name", "version", "author"]) {
    if (manifest[key] !== entry[key]) fail(`${where}: ${manifestName} ${key} does not match registry`);
  }
  if ((manifest.description ?? "") !== (entry.description ?? "")) {
    fail(`${where}: ${manifestName} description does not match registry`);
  }
  if (
    manifest.source !== undefined &&
    manifest.source !== "" &&
    (typeof manifest.source !== "string" || !SOURCE_RE.test(manifest.source))
  ) {
    fail(`${where}: ${manifestName} source must be lowercase letters, digits and dashes`);
  }
  if ((manifest.source ?? "") !== (entry.source ?? "")) {
    fail(`${where}: ${manifestName} source does not match registry`);
  }
  if (manifest.api !== 2 || entry.api !== 2) {
    fail(`${where}: api must be 2 in both registry and ${manifestName}`);
  }
  const manifestPermissionsOk =
    manifest.permissions === undefined || Array.isArray(manifest.permissions);
  const entryPermissionsOk =
    entry.permissions === undefined || Array.isArray(entry.permissions);
  if (!manifestPermissionsOk) fail(`${where}: ${manifestName} permissions must be an array`);
  if (!entryPermissionsOk) fail(`${where}: permissions must be an array`);
  if (manifestPermissionsOk && entryPermissionsOk) {
    const manifestPermissions = manifest.permissions ?? [];
    const entryPermissions = entry.permissions ?? [];
    if (manifestPermissions.includes("sources.provider")) {
      if (manifest.source !== manifest.id) fail(`${where}: provider source must match its plugin ID`);
      if (manifestPermissions.includes("network")) fail(`${where}: providers cannot request network access`);
    }
    for (const perm of manifestPermissions) {
      if (typeof perm !== "string" || !PERMISSIONS.has(perm)) {
        fail(`${where}: ${manifestName} has unknown permission ${JSON.stringify(perm)}`);
      }
    }
    for (const perm of entryPermissions) {
      if (typeof perm !== "string" || !PERMISSIONS.has(perm)) {
        fail(`${where}: registry has unknown permission ${JSON.stringify(perm)}`);
      }
    }
    if (!sameSet(manifestPermissions, entryPermissions)) {
      fail(`${where}: permissions in registry and ${manifestName} differ`);
    }
  }
  if (kind === "plugins") {
    if (entry.icon !== undefined && entry.icon !== "" &&
        (!validFile(entry.icon) || !/\.(png|jpe?g|webp)$/i.test(entry.icon) || !entry.files.includes(entry.icon))) {
      fail(`${where}: icon must be a relative PNG, JPEG or WebP path listed in files`);
    }
    if ((manifest.icon ?? "") !== (entry.icon ?? "")) {
      fail(`${where}: ${manifestName} icon does not match registry`);
    }
    if (typeof manifest.main !== "string" || !validFile(manifest.main) || !manifest.main.endsWith(".js")) {
      fail(`${where}: ${manifestName} main must be a .js file in the plugin`);
    } else if (!entry.files.includes(manifest.main)) {
      fail(`${where}: files must list main ${manifest.main}`);
    }
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
      fail(`${where}: ${manifestName} must list its files`);
    } else {
      for (const file of manifest.files) {
        if (!validFile(file)) fail(`${where}: ${manifestName} has invalid file path ${JSON.stringify(file)}`);
      }
      if (!sameSet(manifest.files, entry.files)) {
        fail(`${where}: files in registry and ${manifestName} differ`);
      }
    }
  }
}

async function checkFolderIndex(folder, ids) {
  let entries = [];
  try {
    entries = await readdir(path.join(root, folder), { withFileTypes: true });
  } catch (err) {
    if (err.code !== "ENOENT") fail(`${folder}/: cannot read (${err.message})`);
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (!ids.has(entry.name)) fail(`${folder}/${entry.name}: folder is not listed in registry.json`);
  }
}

// Keep the published order and any registry-only metadata. Only the plugin
// named by the contributor is refreshed, so unrelated changes stay visible.
async function syncPlugin(registry, id) {
  if (!ID_RE.test(id)) throw new Error("expected a plugin directory name");
  const dir = path.join(root, "plugins", id);
  if (!(await lstat(dir)).isDirectory()) throw new Error(`invalid plugin directory: ${id}`);
  const file = path.join(dir, "plugin.json");
  if (!(await lstat(file)).isFile()) throw new Error(`invalid manifest: ${file}`);
  const manifest = await readJSON(file, `${id}/plugin.json`);
  if (!manifest) return;
  if (manifest.id !== id || !Array.isArray(manifest.files)) {
    throw new Error(`${id}/plugin.json: expected matching id and a files array`);
  }
  const checksums = Object.create(null);
  for (const name of manifest.files) {
    if (!validFile(name)) throw new Error(`${id}: invalid file path ${name}`);
    const full = path.join(dir, name);
    const info = await lstat(full);
    if (!info.isFile() || info.size > MAX_FILE_SIZE) throw new Error(`${id}: invalid file ${name}`);
    checksums[name] = await fileSHA256(full);
  }
  let entry = registry.plugins.find(item => item.id === id);
  if (!entry) {
    entry = {};
    registry.plugins.push(entry);
  }
  for (const field of ["id", "name", "version", "author", "description", "source", "icon"]) {
    if (manifest[field] === undefined) delete entry[field];
    else entry[field] = manifest[field];
  }
  entry.path = `plugins/${id}`;
  entry.files = manifest.files;
  entry.checksums = checksums;
  entry.permissions = manifest.permissions ?? [];
  entry.api = manifest.api;
}

const registryPath = path.join(root, "registry.json");
const registry = await readJSON(registryPath, "registry.json");
const sync = process.argv[2] === "--sync";
if (sync && process.argv.length !== 4) {
  console.error("Usage: node scripts/validate.mjs --sync <plugin-id>");
  process.exit(1);
}
if (sync && Array.isArray(registry?.plugins)) {
  try {
    await syncPlugin(registry, process.argv[3]);
  } catch (error) {
    fail(error.message);
  }
}
if (registry) {
  if (typeof registry !== "object" || Array.isArray(registry)) {
    fail("registry.json: must be an object");
  } else {
    if (registry.version !== 2) fail("registry.json: version must be 2");
    if (Object.prototype.hasOwnProperty.call(registry, "baseUrl")) {
      fail("registry.json: baseUrl must be omitted so paths resolve next to this registry");
    }
    if (!Array.isArray(registry.themes)) fail("registry.json: themes must be an array");
    if (!Array.isArray(registry.plugins)) fail("registry.json: plugins must be an array");
    for (const [folder, entries] of [
      ["themes", registry.themes],
      ["plugins", registry.plugins],
    ]) {
      if (!Array.isArray(entries)) continue;
      const seen = new Set();
      for (const entry of entries) {
        await checkEntry(folder === "themes" ? "themes" : "plugins", entry, folder, seen);
      }
      await checkFolderIndex(folder, seen);
    }
  }
}

if (errors.length) {
  console.error(`registry check failed with ${errors.length} problem(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
if (sync) {
  const temp = `${registryPath}.${process.pid}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(registry, null, 2) + "\n", { flag: "wx" });
    await rename(temp, registryPath);
  } finally {
    await rm(temp, { force: true });
  }
}
const pluginCount = Array.isArray(registry?.plugins) ? registry.plugins.length : 0;
const themeCount = Array.isArray(registry?.themes) ? registry.themes.length : 0;
console.log(`registry check passed: ${pluginCount} plugin(s), ${themeCount} theme(s)`);
