import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { actionContractCycleProblems } from "../scripts/gates/action-contract-cycle.mjs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkMigratedIntegrationOwnership } from "../scripts/check-package-boundaries.mjs";
import { checkPluginPackageIntegrity } from "../scripts/gates/plugin-package-integrity.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const read = file => readFileSync(path.join(repository, file), "utf8");
const errorsOf = result => Array.isArray(result) ? result : result.errors;

const realReadFileSync = fs.readFileSync;
const repoUtf8Cache = new Map();
function cachedRepoRead(candidate, ...rest) {
  if (rest.length === 1 && rest[0] === "utf8") {
    const key = String(candidate);
    let cached = repoUtf8Cache.get(key);
    if (cached === undefined) {
      cached = realReadFileSync(candidate, "utf8");
      repoUtf8Cache.set(key, cached);
    }
    return cached;
  }
  return realReadFileSync(candidate, ...rest);
}

/** Runs one section's check on the real tree with one file's text replaced (the check is synchronous, so the swap lasts one call). */
function checkWith(check, file, text) {
  const previous = fs.readFileSync, target = path.join(repository, file);
  fs.readFileSync = (candidate, ...rest) => String(candidate) === target ? text : cachedRepoRead(candidate, ...rest);
  try { return errorsOf(check(repository)); } finally { fs.readFileSync = previous; }
}

const INTEGRATION = checkMigratedIntegrationOwnership;

/** A throwaway tree holding one plugin package (decision ②: the same install-package check for every plugin, none named). */
function pluginPackage(t, { manifest, files = ["dist", "manifest.json"], index } = {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "plugin-package-integrity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "plugins/any-group/sample");
  fs.mkdirSync(path.join(folder, "src"), { recursive: true });
  fs.writeFileSync(path.join(folder, "manifest.json"), typeof manifest === "string" ? manifest
    : JSON.stringify({ plugin_uuid: "0b6f5a52-4c1e-4f39-9d55-2f3f7c1d8a10", entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }], ...manifest }));
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "sample", files }));
  if (index !== undefined) fs.writeFileSync(path.join(folder, "src/index.ts"), index);
  return root;
}

test("QEA-67 every plugin package that ships a manifest.json passes the same install-package check, and the tree as it is passes", t => {
  assert.deepEqual(checkPluginPackageIntegrity(repository), []);
  assert.deepEqual(checkPluginPackageIntegrity(pluginPackage(t, { index: 'export const manifest = { plugin_uuid: "0b6f5a52-4c1e-4f39-9d55-2f3f7c1d8a10" };' })), []);
  const refused = (options, pattern) => assert.match(checkPluginPackageIntegrity(pluginPackage(t, options)).join("\n"), pattern);
  refused({ manifest: "{ not json" }, /manifest\.json: does not parse/u);
  refused({ manifest: { plugin_uuid: "" } }, /plugin_uuid must be a UUID/u);
  refused({ manifest: { plugin_uuid: "sample-plugin" } }, /plugin_uuid must be a UUID/u);
  refused({ manifest: { entrypoints: [] } }, /entrypoints must not be empty/u);
  refused({ files: ["dist"] }, /package\.json: files must include manifest\.json/u);
  refused({ index: 'export const manifest = { plugin_uuid: "5d0d8f3e-0f6b-4b7e-9a51-6c2b1f0e4d22" };' }, /src\/index\.ts: plugin_uuid differs from manifest\.json/u);
});
test("QEA-67 a folder whose packages are all one kind of plugin: each package ships a manifest.json of that kind", t => {
  const kinds = { "plugins/any-group": "integration" };
  const check = (root) => checkPluginPackageIntegrity(root, { kinds }).join("\n");
  assert.equal(check(pluginPackage(t, { manifest: { kind: "integration" } })), "");
  assert.match(check(pluginPackage(t, { manifest: { kind: "native" } })), /plugins\/any-group\/sample\/manifest\.json: kind must be "integration"/u);
  assert.match(check(pluginPackage(t, { manifest: {} })), /plugins\/any-group\/sample\/manifest\.json: kind must be "integration"/u);
  const missing = pluginPackage(t, { manifest: { kind: "integration" } });
  fs.rmSync(path.join(missing, "plugins/any-group/sample/manifest.json"));
  assert.match(check(missing), /plugins\/any-group\/sample: missing manifest\.json/u);
});
test("44C-2 PSD-08 the Host names no integration package outside the generated driver registry, and keeps no file of its own for one", () => {
  // A file the Host reads that names an integration package, in code or only in a comment, is refused; the generated registry is not.
  const file = "apps/local-host/src/connector-directory.ts";
  for (const line of ['import { drivers } from "@molis-ai/molis-work-integration-github/drivers";', "// see @molis-ai/molis-work-integration-gmail"]) {
    assert.ok(checkWith(INTEGRATION, file, `${read(file)}\n${line}\n`).some(error => error.startsWith(`${file}: the Host names an integration package`)), line);
  }
  assert.ok(checkWith(INTEGRATION, file, `${read(file)}\nconst u = "https://gmail.googleapis.com/gmail/v1";\n`).some(error => error.includes("provider's endpoint")));
  assert.match(read("apps/local-host/src/plugin-registry.generated.ts"), /@molis-ai\/molis-work-integration-github\/drivers/u);
  // The retired per-provider files cannot come back.
  for (const retired of ["apps/local-host/src/github-connector.ts", "apps/local-host/src/gmail-connector.ts"]) {
    const original = fs.existsSync, target = path.join(repository, retired);
    fs.existsSync = candidate => String(candidate) === target || original(candidate);
    try { assert.ok(errorsOf(INTEGRATION(repository)).some(error => error.startsWith(retired)), retired); }
    finally { fs.existsSync = original; }
  }
});

test("AC-07: an action protocol may import types from its public entry, but a static value cycle reports the path", t => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "action-contract-cycle-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "packages/contracts");
  const source = path.join(dir, "src/platform");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { module: "NodeNext", target: "ES2022", types: [] } }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@example/contracts", type: "module", exports: {
    "./platform/actions": { import: "./dist/platform/actions.js" },
  } }));
  fs.writeFileSync(path.join(source, "actions.ts"), 'export const identity = 1; export { read } from "./protocol.js"; export interface Context { id: string }');
  fs.writeFileSync(path.join(source, "protocol.ts"), 'export { read } from "./reader.js"; export { Context } from "./actions.js";');
  const reader = path.join(source, "reader.ts");
  // An unrelated cycle reachable from the entry, a lazy import and an erased type all stay admissible.
  fs.writeFileSync(path.join(source, "other.ts"), 'export { read } from "./reader.js";');
  fs.writeFileSync(reader, 'import { Context } from "@example/contracts/platform/actions"; export * from "./other.js"; export const read = (v: Context) => v.id; export const later = () => import("./actions.js");');
  assert.deepEqual(actionContractCycleProblems(root), []);
  for (const target of ["./actions.js", "@example/contracts/platform/actions"]) {
    fs.writeFileSync(reader, 'import { identity } from "' + target + '"; export const read = () => identity;');
    const [error] = actionContractCycleProblems(root);
    assert.match(error, /actions\.ts -> .*protocol\.ts -> .*reader\.ts -> .*actions\.ts$/u, target);
  }
});
