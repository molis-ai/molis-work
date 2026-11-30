#!/usr/bin/env node
// Release version consistency (docs/releases/POLICY.md). The product has one version, written in the root package.json: every file
// that carries it must say the same, the workspace packages stay private 0.0.0, and the current version has release notes and a
// CHANGELOG section. Plugins, actions, formats and stores carry no version that this check knows of (decision 70).
//
//   node scripts/verify-release-versions.mjs [--root <dir>] [--tag <vX.Y.Z>]
//
//   --root <dir>   check another repository root (tests/verify-release-versions.test.ts builds scratch roots)
//   --tag <tag>    also require the tag to be v<product version> (release-macos.yml passes the pushed tag)
// Exit codes: 0 consistent, 1 something disagrees (every finding is listed), 2 the command line is unusable.
// It only reads files: no build, no git.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "usage: verify-release-versions.mjs [--root <dir>] [--tag <vX.Y.Z>]";
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CHANGELOG = "docs/releases/CHANGELOG.md";

// ---- command line ---------------------------------------------------------------------------------------------------
const fail = message => { console.error(message); process.exit(2); };
const options = {};
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  const [name, inline] = args[index].split(/=(.*)/s);
  if (name !== "--root" && name !== "--tag") fail(`unknown argument ${args[index]}\n${USAGE}`);
  const value = inline ?? args[++index];
  if (!value || value.startsWith("--")) fail(`${name} needs a value\n${USAGE}`);
  options[name.slice(2)] = value;
}
const root = path.resolve(options.root ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));

// ---- reading --------------------------------------------------------------------------------------------------------
const problems = [];
const problem = message => problems.push(message);
const readOptional = file => existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : null;
function readNeeded(file) {
  const text = readOptional(file);
  if (text === null) problem(`${file}: the file is missing`);
  return text;
}
function readJson(file) {
  const text = readNeeded(file);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { problem(`${file}: not valid JSON`); return null; }
}

// ---- the product version and what carries it ------------------------------------------------------------------------
function checkProductVersion() {
  const version = readJson("package.json")?.version;
  if (typeof version !== "string" || !SEMVER.test(version)) {
    problem(`package.json: version ${JSON.stringify(version)} is not MAJOR.MINOR.PATCH`);
    return null;
  }
  if (options.tag !== undefined && options.tag !== `v${version}`) problem(`tag ${options.tag} is not v${version} (package.json)`);
  return version;
}

// The other files that carry the product version: the desktop shell's Tauri config, its Cargo package and lock entry, and the one
// constant the Host's code reads. The Tauri config is read as JSON; each other file is matched by the one line that declares it (a
// comment before the constant's literal is allowed).
const CARRIERS = [
  { file: "apps/desktop/src-tauri/Cargo.toml", pattern: /\[package\]\nname = "molis-work-desktop"\nversion = "([^"]+)"/ },
  { file: "apps/desktop/src-tauri/Cargo.lock", pattern: /name = "molis-work-desktop"\nversion = "([^"]+)"/ },
  { file: "apps/local-host/src/product-version.ts", pattern: /export const PRODUCT_VERSION = (?:\/\*[^*]*\*\/ )?"([^"]+)";/ },
];
function checkCarriers(version) {
  const tauri = readJson("apps/desktop/src-tauri/tauri.conf.json");
  if (tauri !== null && tauri.version !== version) problem(`apps/desktop/src-tauri/tauri.conf.json: product version ${JSON.stringify(tauri.version)}, but package.json is ${version}`);
  for (const { file, pattern } of CARRIERS) {
    const text = readNeeded(file);
    if (text === null) continue;
    const found = text.match(pattern)?.[1];
    if (found === undefined) problem(`${file}: the product version is not found`);
    else if (found !== version) problem(`${file}: product version ${found}, but package.json is ${version}`);
  }
}

// The `packages:` list of pnpm-workspace.yaml: `dir/*` or a single directory. Anything fancier is refused, not skipped.
function workspaceDirectories() {
  const text = readNeeded("pnpm-workspace.yaml");
  if (text === null) return [];
  const lines = text.split("\n");
  const start = lines.findIndex(line => /^packages:\s*$/.test(line));
  if (start < 0) { problem("pnpm-workspace.yaml: no `packages:` list"); return []; }
  const directories = [];
  for (const line of lines.slice(start + 1)) {
    const entry = line.match(/^\s+-\s+['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/)?.[1];
    if (entry === undefined) { if (/^\S/.test(line)) break; continue; }
    if (entry.endsWith("/*") && !entry.slice(0, -2).includes("*")) {
      const base = entry.slice(0, -2);
      if (!existsSync(path.join(root, base))) { problem(`pnpm-workspace.yaml: ${entry} names a directory that does not exist`); continue; }
      for (const child of readdirSync(path.join(root, base), { withFileTypes: true }).filter(item => item.isDirectory())) {
        if (existsSync(path.join(root, base, child.name, "package.json"))) directories.push(`${base}/${child.name}`);
      }
    } else if (entry.includes("*")) problem(`pnpm-workspace.yaml: pattern ${entry} is not supported by this check`);
    else if (existsSync(path.join(root, entry, "package.json"))) directories.push(entry);
  }
  return directories.sort();
}

function checkWorkspacePackages(directories) {
  for (const directory of directories) {
    const manifest = readJson(`${directory}/package.json`);
    if (manifest === null) continue;
    if (manifest.private !== true) problem(`${directory}/package.json: workspace packages are private`);
    if (manifest.version !== "0.0.0") problem(`${directory}/package.json: workspace packages stay 0.0.0, found ${manifest.version}`);
  }
}

function checkReleaseFiles(version) {
  if (readOptional(`docs/releases/v${version}.md`) === null) problem(`docs/releases/v${version}.md: release notes for ${version} are missing`);
  const changelog = readNeeded(CHANGELOG);
  if (changelog === null) return;
  const sections = [...changelog.matchAll(/^## \[([^\]]+)\]/gm)].map(match => match[1]);
  if (sections[0] !== "Unreleased") problem(`${CHANGELOG}: the first section must be [Unreleased], found ${sections[0] ? `[${sections[0]}]` : "none"}`);
  if (!sections.includes(version)) problem(`${CHANGELOG}: no [${version}] section`);
}

// ---- run ------------------------------------------------------------------------------------------------------------
const version = checkProductVersion();
const directories = workspaceDirectories();
checkWorkspacePackages(directories);
if (version !== null) { checkCarriers(version); checkReleaseFiles(version); }

if (problems.length > 0) {
  console.error(`Molis Work release versions are inconsistent (docs/releases/POLICY.md):\n${problems.map(item => `  - ${item}`).join("\n")}`);
  process.exit(1);
}
console.log(`Molis Work release version sources agree: ${version}`);
console.log(`${directories.length} workspace packages are private 0.0.0`);
