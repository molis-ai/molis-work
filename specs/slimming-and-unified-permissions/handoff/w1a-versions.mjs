#!/usr/bin/env node
// W1-a M-VER (contract-identity-design §4, row 11): drop the `/* @version … */` marks (the values stay), the Manifest's `schema_version`
// and `host_api_version`, and the content package's format number. `product.release` and the product version stay as they are.
// Run from the repository root after G1 (#2392), which retires tooling/versions.json and the scripts that read the marks.
// Safe to run again: every step only changes what is still there.
// Untouched: vendor/, specs/archive/, horizontal/account/src/upstream/ (synced from the Auth repository), tooling/gates/api/ (regenerated).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const SKIP = /^(?:vendor\/|specs\/archive\/|horizontal\/account\/src\/upstream\/|tooling\/gates\/api\/)|\/dist\//;
const CODE = /\.(?:ts|mts|cts|js|mjs|cjs|json)$/;
const changed = new Set();
const edit = (file, change) => {
  const before = readFileSync(file, "utf8"), after = change(before);
  if (after !== before) { writeFileSync(file, after); changed.add(file); }
};
const grepFiles = (pattern) => git("grep", "-l", "-E", pattern, "--", ".").split("\n").filter(file => file && !SKIP.test(file) && CODE.test(file));

// 1. The marks. `version: /* @version action.x */ 1` becomes `version: 1`.
const MARK = /\/\*[ \t]*@version[ \t]+[^*]*?\*\/[ \t]*/g;
for (const file of grepFiles("/\\*[[:space:]]*@version")) edit(file, text => text.replace(MARK, ""));

// 2. Exact edits where the two Manifest fields and the package format number are defined, checked or written.
const exact = [
  ["packages/contracts/src/platform/plugin-manifest.ts", "  /** The current Manifest format; all plugins declare version 1. */\n  schema_version: 1;\n", ""],
  ["packages/contracts/src/platform/plugin-manifest.ts", "  host_api_version: 1;\n", ""],
  ["packages/plugin-sdk/src/manifest.ts",
    `  if (manifest.schema_version !== 1 || manifest.host_api_version !== 1) {
    throw pluginErrors.manifest_version_invalid("Plugin Manifest 版本不受支持", {
      found: { schema_version: manifest.schema_version ?? null, host_api_version: manifest.host_api_version ?? null },
      expected: { schema_version: 1, host_api_version: 1 },
    });
  }
`, ""],
  ["packages/contracts/src/platform/plugin-errors.ts", '  manifest_version_invalid: "invalid",\n', ""],
  ["packages/plugin-sdk/src/content-plugin.ts", '  "schema_version", "plugin_id",', '  "plugin_id",'],
  ["packages/plugin-sdk/src/content-plugin.ts", ' "publisher", "host_api_version", "developer",', ' "publisher", "developer",'],
  ["packages/plugin-sdk/src/content-package.ts", "const payload = { schema_version: 1, manifest, files } as const;", "const payload = { manifest, files } as const;"],
  ["packages/plugin-sdk/src/content-package.ts",
    'if (!isRecord(payload) || payload.schema_version !== 1 || !Array.isArray(payload.files)) refuseDeclarations([{ reason: "内容包的 payload 要有现行的 schema_version 和 files 列表" }]);',
    'if (!isRecord(payload) || !Array.isArray(payload.files)) refuseDeclarations([{ reason: "内容包的 payload 要有 files 列表" }]);'],
  // The signed plugin package's format number: the contract, the check, and every place that writes one.
  ["packages/contracts/src/platform/plugin-package.ts", "export interface PluginPackagePayload {\n  schema_version: 1;\n", "export interface PluginPackagePayload {\n"],
  ["packages/plugin-runtime/src/package-verification.ts",
    'if (payload.schema_version !== 1 || !Array.isArray(payload.files)) invalid("不支持的 Plugin package schema");',
    'if (!Array.isArray(payload.files)) invalid("Plugin package 要有 files 列表");'],
  ["packages/plugin-runtime/src/package-verification.ts", "return { payload: { schema_version: 1, manifest, files }, signature,", "return { payload: { manifest, files }, signature,"],
  ["tests/fixtures/content-package.ts", "return { schema_version: 1, manifest, files:", "return { manifest, files:"],
  ["tests/fixtures/sandbox-package.ts", "return { schema_version: 1, manifest, files:", "return { manifest, files:"],
  // The settings page's line for a plugin that would not start on a Manifest version, and the test that reads that line.
  ...["apps/workbench/src/settings-plugins.ts", "tests/security-invariants-plugin-permissions-http.test.ts"].map(file => [file,
    'plugin.recovery_error === "plugin.manifest_version_invalid" ? "workbench.settings-plugins.platform-version-mismatch" : ', ""]),
  ...["zh", "en", "ja"].map(language => [`apps/workbench/resources/locales/${language}.json`,
    /\n[ \t]*"workbench\.settings-plugins\.platform-version-mismatch":[ \t]*"[^"\n]*",/, ""]),
];
for (const [file, from, to] of exact) edit(file, text => text.replace(from, to));
// Every package payload written as a literal: `payload: { schema_version: 1, manifest, files }` and a typed `PluginPackagePayload`.
const PAYLOAD = /(\bpayload["']?[ \t]*:[ \t]*\{[ \t]*|:[ \t]*PluginPackagePayload[ \t]*=[ \t]*\{[ \t]*)["']?schema_version["']?[ \t]*:[ \t]*1[ \t]*,[ \t]*(?=["']?manifest\b)/g;
for (const file of grepFiles("schema_version")) edit(file, text => text.replace(PAYLOAD, "$1"));

// 3. Every Manifest literal: the two fields sit side by side, `schema_version` first. An artifact type's or a port's `schema_version`
// never has `host_api_version` next to it, so it is left alone. Whatever is left is printed for a hand edit.
const PAIR = [
  // ..., schema_version: 1, host_api_version: 1, ...   (same line or one per line; the next key keeps this one's indentation)
  /(["']?)schema_version\1[ \t]*:[ \t]*[^,{}\n]+?[ \t]*,\s*(["']?)host_api_version\2[ \t]*:[ \t]*[^,{}\n]+?[ \t]*,\s*/g,
  // ..., schema_version: 1, host_api_version: 1 }      (last in the object)
  /,\s*(["']?)schema_version\1[ \t]*:[ \t]*[^,{}\n]+?[ \t]*,\s*(["']?)host_api_version\2[ \t]*:[ \t]*[^,{}\n]+?(?=\s*\})/g,
];
// One key per line with other keys between them (the official integrations' Manifests): drop the `host_api_version` line and the nearest
// `schema_version` line above it at the same indentation, which is the same object's.
const ownLines = (text) => {
  const lines = text.split("\n");
  for (let at = lines.length - 1; at >= 0; at--) {
    const host = /^([ \t]*)(["']?)host_api_version\2[ \t]*:[ \t]*[^,{}]+?,?[ \t]*\r?$/.exec(lines[at]);
    if (!host) continue;
    lines.splice(at, 1);
    for (let above = at - 1; above >= Math.max(0, at - 60); above--) {
      if (new RegExp(`^${host[1]}(["']?)schema_version\\1[ \\t]*:[ \\t]*\\d+,?[ \\t]*\\r?$`).test(lines[above])) { lines.splice(above, 1); at--; break; }
    }
  }
  return lines.join("\n");
};
// Written inline with other keys between them (`schema_version: 1, plugin_id: …, …, publisher: {…}, host_api_version: 1,`): `schema_version`
// comes right before `plugin_id` only in a Manifest, and `host_api_version` exists only there. Other values (a test of a refused version) are
// left for the hand edit that deletes that test.
const INLINE = [/(["']?)schema_version\1[ \t]*:[ \t]*1[ \t]*,[ \t]*(?=["']?plugin_id\b)/g, /[ \t]*(["']?)host_api_version\1[ \t]*:[ \t]*1[ \t]*,/g];
const manifestKeys = (text) => ownLines([...PAIR, ...INLINE].reduce((value, pattern) => value.replace(pattern, ""), text));
for (const file of grepFiles("host_api_version")) edit(file, manifestKeys);

// 4. The tests that only showed a version being refused, and the assertions that read the two fields; the rest of each test stays.
const testEdits = [
  ["tests/integration-registry.test.ts", "  for (const [schema_version, host_api_version] of [[2, 2], [1, 2]]) {\n    assert.throws(() => parsePluginManifest({ ...rssIntegrationManifest, schema_version, host_api_version }), {\n      code: \"plugin.manifest_version_invalid\", kind: \"invalid\",\n      details: { found: { schema_version, host_api_version }, expected: { schema_version: 1, host_api_version: 1 } },\n    });\n  }\n", ""],
  ["tests/integration-registry.test.ts", "test(\"RAC-2507 presentation declarations use schema/API 1 and the packaged JSON keeps the same unreleased plugin identity\"", "test(\"RAC-2507 the packaged JSON keeps the same unreleased plugin identity as the presentation declarations\""],
  ["tests/plugin-authoring.test.ts", "test(\"public Manifest parser preserves author declarations and rejects unsupported Host API before use\", () => {\n  const input = manifest();\n  assert.deepEqual(parsePluginManifest(input), input);\n  assert.throws(() => parsePluginManifest({ ...input, host_api_version: 2 }),\n    (error: unknown) => (error instanceof ActionError && error.kind === \"invalid\") && error.code === \"plugin.manifest_version_invalid\"\n      && error.message === \"Plugin Manifest 版本不受支持\");\n", "test(\"public Manifest parser preserves author declarations\", () => {\n  const input = manifest();\n  assert.deepEqual(parsePluginManifest(input), input);\n"],
  ["tests/plugin-authoring.test.ts", "    writeFileSync(manifestPath, JSON.stringify({ ...manifest(), host_api_version: 2 }));\n    const incompatible = invoke(\"validate\", manifestPath);\n    assert.equal(incompatible.status, 1);\n    assert.equal(JSON.parse(incompatible.stderr).code, \"plugin.manifest_version_invalid\");\n    assert.equal(incompatible.stdout, \"\");\n", ""],
  ["tests/plugin-declaration-rules.test.ts", "  { rule: \"schema_version 3\", input: declarationManifest({ schema_version: 3, host_api_version: 3 }), code: \"plugin.manifest_version_invalid\", message: \"Plugin Manifest 版本不受支持\" },\n", ""],
  ["tests/plugin-declaration-rules.test.ts", "  { rule: \"a host_api_version that differs\", input: declarationManifest({ host_api_version: 2 }), code: \"plugin.manifest_version_invalid\", message: \"Plugin Manifest 版本不受支持\" },\n", ""],
  ["tests/plugin-declaration-rules.test.ts", "  { rule: \"an app on unsupported schema_version 2\", input: declarationManifest({ kind: \"app\" }), code: \"plugin.manifest_version_invalid\", message: \"Plugin Manifest 版本不受支持\" },\n", ""],
  ["tests/plugin-declaration-rules.test.ts", "type ManifestCode = \"plugin.manifest_invalid\" | \"plugin.manifest_version_invalid\" | ", "type ManifestCode = \"plugin.manifest_invalid\" | "],
  ["tests/plugin-declaration-rules.test.ts", "[\"plugin.manifest_invalid\",\"plugin.manifest_version_invalid\",\"plugin.entrypoint_missing\"", "[\"plugin.manifest_invalid\",\"plugin.entrypoint_missing\""],
  ["tests/fixtures/declaration-manifest.ts", "[\"plugin.manifest_invalid\",\"plugin.manifest_version_invalid\",\"plugin.entrypoint_missing\"", "[\"plugin.manifest_invalid\",\"plugin.entrypoint_missing\""],
  ["tests/plugin-manifest.test.ts", "test(\"N26 D0325 SDK parsing, author assertion and Runtime share the version refusal and found/expected details\", () => {\n  const current = parsePluginManifest(currentManifest());\n  for (const [schema_version, host_api_version] of [[2, 2], [1, 2], [2, 1]]) {\n    const manifest = { ...current, schema_version, host_api_version } as typeof current;\n    for (const read of [\n      () => parsePluginManifest(manifest),\n      () => assertManifest(manifest),\n      () => new PluginRuntime(undefined, undefined, { hostIds: ISOLATED_HOST_IDS, releaseIds: HOST_STAND_IN_IDS }).install({ trust: { level: \"unsigned\" },\n        definition: { manifest, async start() { assert.fail(\"an unsupported Manifest must never start\"); } }, deployment: \"local\" }),\n    ]) assert.throws(read, (error: unknown) => {\n      if (!(error instanceof ActionError) || error.code !== \"plugin.manifest_version_invalid\" || error.kind !== \"invalid\") return false;\n      assert.equal(error.message, \"Plugin Manifest 版本不受支持\");\n      assert.deepEqual(error.details, { found: { schema_version, host_api_version }, expected: { schema_version: 1, host_api_version: 1 } });\n      return true;\n    });\n  }\n});\n\n", ""],
  ["tests/plugin-messages.test.ts", "  assert.throws(() => parsePluginManifest({ ...manifest({ locales: declared }), schema_version: 2 }), { code: \"plugin.manifest_version_invalid\", message: /Manifest 版本不受支持|Manifest version is not supported/ });\n", ""],
  ["tests/plugin-package.test.ts", "test(\"N4 fixed source signatures retain their bytes without adopting retired manifests\", () => {", "test(\"N4 fixed source signatures retain their bytes\", () => {"],
  ["tests/plugin-package.test.ts", "    assert.equal(bundle.payload.manifest.schema_version, 2, \"these are the original source materials, not current installable replay packages\");\n", ""],
  ["tests/plugin-package.test.ts", "    assert.throws(() => parsePluginPackage(bundle), invalidPackage(\"plugin.manifest_version_invalid\"), \"signature preservation must not make a retired manifest installable\");\n", ""],
  ["tests/plugin-sample.e2e.test.ts", "    assert.equal(definition.manifest.schema_version, 1);\n", ""],
  ["tests/plugin-sample.e2e.test.ts", "    const incompatibleManifest = JSON.parse(originalManifest);\n    incompatibleManifest.host_api_version = 999;\n    writeFileSync(manifestPath, JSON.stringify(incompatibleManifest));\n    const incompatible = dev(state, grants);\n    assert.equal(incompatible.status, 1, incompatible.stderr);\n    assert.match(incompatible.stderr, /version|版本/);\n", ""],
  ["tests/connectors-settings-behaviors.test.ts", "test(\"GitHub Integration Manifest is schema 1; its account check is the connector action\", () => {\n  const parsed = parsePluginManifest(githubIntegrationManifest);\n  assert.equal(parsed.schema_version, 1);\n  assert.equal(parsed.host_api_version, 1);\n", "test(\"GitHub Integration Manifest parses; its account check is the connector action\", () => {\n  parsePluginManifest(githubIntegrationManifest);\n"],
];
for (const [file, from, to] of testEdits) edit(file, text => text.replace(from, to));

const left = git("grep", "-n", "-E", "/\\*[[:space:]]*@version|host_api_version|manifest_version_invalid", "--", ".")
  .split("\n").filter(line => line && !SKIP.test(line) && /\.(?:ts|mts|cts|js|mjs|cjs|json):/.test(line));
console.log(`w1a: ${changed.size} files changed; ${left.length} code mentions left`);
for (const line of left) console.log(`  left: ${line.slice(0, 200)}`);
