import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readdir, writeFile, symlink, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectRuntimeDependencies } from "@molis-ai/molis-work-service-installer/testing";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";

test("T405-FULL-10: the rich-text parsers ship inside the SDK, so neither Feed nor the SDK leaves one for a release to collect", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url)), parsers = ["micromark", "micromark-extension-gfm", "sanitize-html"];
  for (const path of ["plugins/native/feed", "packages/plugin-sdk"]) {
    const { name, extraDependencies: dependencies } = WORKSPACE_PACKAGES.find(entry => entry.path === path)!;
    const collected = (await collectRuntimeDependencies(join(root, path, "package.json"), { name, dependencies })).map(entry => entry.name);
    assert.deepEqual(parsers.filter(parser => collected.includes(parser)), [], path);
  }
  assert.ok((await readdir(join(root, "packages/plugin-sdk/dist/parsers"))).some(file => file.endsWith(".js")));
});

test("release collection resolves children of linked ESM packages from their real package location", async t => {
  const root = await mkdtemp(join(tmpdir(), "jelly-release-deps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = join(root, "store", "outer", "node_modules");
  await mkdir(join(root, "node_modules"), { recursive: true });
  await mkdir(join(store, "outer"), { recursive: true });
  await mkdir(join(store, "inner"), { recursive: true });
  await writeFile(join(store, "outer", "package.json"), JSON.stringify({ name: "outer", version: "1.0.0", type: "module", exports: { import: "./index.js" }, dependencies: { inner: "1.0.0" } }));
  await writeFile(join(store, "outer", "index.js"), "export {};\n");
  await writeFile(join(store, "inner", "package.json"), JSON.stringify({ name: "inner", version: "1.0.0" }));
  await symlink(join(store, "outer"), join(root, "node_modules", "outer"));
  const packages = await collectRuntimeDependencies(join(root, "package.json"), { dependencies: { outer: "1.0.0" } });
  assert.deepEqual(packages.map(value => value.name), ["inner", "outer"]);
  assert.equal(packages.find(value => value.name === "inner")?.directory, await realpath(join(store, "inner")));
});

test("a wildcard exports entry cannot replace a dependency's own manifest with a nested module-type file", async t => {
  // Shape of @modelcontextprotocol/sdk: "./*" maps package.json to dist/cjs/package.json ({ "type": "commonjs" }).
  const root = await mkdtemp(join(tmpdir(), "wildcard-release-deps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sdk = join(root, "node_modules", "@scope", "sdk");
  await mkdir(join(sdk, "dist", "cjs"), { recursive: true });
  await mkdir(join(sdk, "dist", "esm"), { recursive: true });
  await writeFile(join(sdk, "package.json"), JSON.stringify({ name: "@scope/sdk", version: "1.30.1", type: "module",
    exports: { ".": { import: "./dist/esm/index.js", require: "./dist/cjs/index.js" }, "./*": { import: "./dist/esm/*", require: "./dist/cjs/*" } } }));
  await writeFile(join(sdk, "dist", "cjs", "package.json"), JSON.stringify({ type: "commonjs" }));
  await writeFile(join(sdk, "dist", "cjs", "index.js"), "module.exports = {};\n");
  await writeFile(join(sdk, "dist", "esm", "index.js"), "export {};\n");
  const packages = await collectRuntimeDependencies(join(root, "package.json"), { dependencies: { "@scope/sdk": "1.30.1" } });
  assert.deepEqual(packages.map(value => [value.name, value.version, value.directory]), [["@scope/sdk", "1.30.1", await realpath(sdk)]]);
});

test("PR-07 / P1-02: createRelease rejects two-hop relative, broken, and nested symlink escapes via realpath (C-03)", async t => {
  const { createRelease } = await import("@molis-ai/molis-work-service-installer/testing");
  const root = await mkdtemp(join(tmpdir(), "release-symlink-escape-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outsideSecret = join(root, "outside-secret.txt");
  await writeFile(outsideSecret, "TOP_SECRET");

  const makeSource = async (name: string, files: string[]) => {
    const src = join(root, name, "app");
    const depDir = join(root, name, "dep");
    await mkdir(join(src, "dist"), { recursive: true });
    await mkdir(join(src, "skills"), { recursive: true });
    await writeFile(join(src, "package.json"), JSON.stringify({ name: "app", version: "1.0.0" }));
    await mkdir(join(depDir, "node_modules"), { recursive: true });
    await writeFile(join(depDir, "package.json"), JSON.stringify({ name: "dep", version: "1.0.0", files }));
    return {
      src,
      depDir,
      staging: join(root, name, "staging"),
      source: {
        directory: src,
        version: "1.0.0",
        license: "MIT",
        contentDigest: "sha256:test",
        bundledNodePath: null,
        removedDependencies: [],
        runtimeDependencies: [{ name: "dep", version: "1.0.0", directory: depDir }],
      },
    };
  };

  // 1. Two-hop relative symlink escape (passes lexical path.resolve, fails realpath).
  const twoHop = await makeSource("two-hop", ["node_modules", "leak.txt"]);
  await symlink("../..", join(twoHop.depDir, "node_modules", "up"));
  await symlink("node_modules/up/../outside-secret.txt", join(twoHop.depDir, "leak.txt"));
  await assert.rejects(() => createRelease(twoHop.staging, twoHop.source, "1.0.0"), /escapes|resolved|external-link/iu);

  // 2. Broken / dangling symlink.
  const broken = await makeSource("broken", ["dangling.txt"]);
  await symlink("does-not-exist.txt", join(broken.depDir, "dangling.txt"));
  await assert.rejects(() => createRelease(broken.staging, broken.source, "1.0.0"), /resolved|escapes|external-link/iu);

  // 3. Legitimate internal relative symlink succeeds.
  const valid = await makeSource("valid", ["real.js", "alias.js"]);
  await writeFile(join(valid.depDir, "real.js"), "export {};\n");
  await symlink("real.js", join(valid.depDir, "alias.js"));
  await createRelease(valid.staging, valid.source, "1.0.0");
});
