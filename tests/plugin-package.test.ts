import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, symlinkSync, rmSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parsePluginPackage, pluginPackageDigest } from "@molis-ai/molis-work-plugin-runtime";
import { codeBundle } from "./fixtures/code-package.js";

test("UUID-01 differently ordered files describe the same package and a byte change describes a replacement", () => {
  const bundle = codeBundle(), reversed = structuredClone(bundle);
  reversed.payload.files.reverse();
  const original = pluginPackageDigest(parsePluginPackage(bundle).payload);
  assert.equal(pluginPackageDigest(parsePluginPackage(reversed).payload), original);
  const entry = reversed.payload.files.find(file => file.path === "index.mjs")!;
  entry.content_base64 = Buffer.from("export default {};").toString("base64");
  assert.notEqual(pluginPackageDigest(parsePluginPackage(reversed).payload), original);
});

test("UUID-01 the CLI packs a plugin and refuses inconsistent manifests, traversal, symlinks and overwrites", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-package-"));
  try {
    const cli = fileURLToPath(new URL("../tooling/plugin-cli/dist/main.js", import.meta.url));
    const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: directory, encoding: "utf8" });
    const project = join(directory, "plugin");
    assert.equal(invoke("create", project).status, 0);
    // BLIND-13: with no output named, `pack` writes `<directory-name>.json` in the current directory.
    const byDefault = invoke("pack", project);
    assert.equal(byDefault.status, 0, byDefault.stderr);
    assert.equal(JSON.parse(byDefault.stdout).output, join(realpathSync(directory), "plugin.json"));
    const output = join(directory, "package.json");
    const packed = invoke("pack", project, output);
    assert.equal(packed.status, 0, packed.stderr);
    const data = JSON.parse(readFileSync(output, "utf8"));
    const verified = parsePluginPackage(data);
    // P0-07: CLI `pack` bundles `index.mjs` with esbuild into a self-contained ESM module (no bare workspace SDK/contracts imports).
    const bundledEntry = Buffer.from(verified.payload.files.find(file => file.path === "index.mjs")!.content_base64, "base64").toString("utf8");
    assert.ok(bundledEntry.includes("Local sample is ready"), "bundled entrypoint preserves the plugin's own source");
    assert.equal(bundledEntry.includes('from "@molis-ai/molis-work-plugin-sdk"'), false, "SDK imports are bundled into index.mjs");
    assert.equal(bundledEntry.includes('from "@molis-ai/molis-work-contracts"'), false, "contracts imports are bundled into index.mjs");
    assert.deepEqual(verified.payload.files.filter(file => file.path.startsWith("locales/")).map(file => file.path).sort(), ["locales/en.json", "locales/ja.json", "locales/zh.json"]);
    const untouched = readFileSync(output, "utf8");
    assert.equal(invoke("pack", project, output).status, 1);
    assert.equal(readFileSync(output, "utf8"), untouched);
    const changedManifest = structuredClone(data);
    changedManifest.payload.manifest.name = "Changed outer manifest";
    assert.throws(() => parsePluginPackage(changedManifest), (error: unknown) => (error instanceof ActionError && error.code === "plugin.package_invalid" && error.kind === "invalid"), "outer Manifest cannot differ from imported manifest.json");
    const traversing = structuredClone(data);
    traversing.payload.files[0].path = "../outside";
    assert.throws(() => parsePluginPackage(traversing), (error: unknown) => (error instanceof ActionError && error.code === "plugin.package_invalid" && error.kind === "invalid"));

    assert.ok(verified.payload.files.some(file => file.path === "client.mjs"));
    // Keep the generated module's bytes identical. Only its location and the link change.
    const client = join(project, "client.mjs");
    const outside = join(directory, "outside.mjs");
    renameSync(client, outside);
    symlinkSync(outside, client);
    const leaked = join(directory, "leaked.json");
    assert.equal(invoke("pack", project, leaked).status, 1);
    assert.equal(existsSync(leaked), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
