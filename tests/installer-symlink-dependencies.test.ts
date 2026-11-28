import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectRuntimeDependencies } from "../apps/local-host/src/installer/home-dependencies.js";
import { exists, lstatOrNull, readTextOrNull, statOrNull } from "../apps/local-host/src/file-reads.js";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";

test("AC-03 optional reads distinguish a missing target from its link and propagate other filesystem errors", async t => {
  const root = await mkdtemp(join(tmpdir(), "installer-entries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, "target");
  const link = join(root, "link");
  await symlink(target, link);
  assert.ok((await lstatOrNull(link))?.isSymbolicLink());
  assert.equal(await lstatOrNull(target), null);
  assert.equal(await statOrNull(link), null);
  assert.equal(await readTextOrNull(link), null);
  assert.equal(await exists(link), false);

  await writeFile(target, "内容");
  assert.ok((await statOrNull(link))?.isFile());
  assert.equal(await exists(link), true);
  assert.equal(await readTextOrNull(link), "内容");
  const invalidChild = join(target, "child");
  for (const probe of [lstatOrNull, statOrNull, readTextOrNull, exists]) {
    await assert.rejects(probe(invalidChild), { code: "ENOTDIR" });
  }
});

test("T405-FULL-10: Feed's own release dependency collection includes its rich-text runtime peers", async () => {
  const feed = WORKSPACE_PACKAGES.find(entry => entry.path === "plugins/native/feed");
  assert.ok(feed);
  const root = fileURLToPath(new URL("..", import.meta.url));
  const packages = await collectRuntimeDependencies(join(root, feed.path, "package.json"), { name: feed.name, dependencies: feed.extraDependencies });
  for (const name of ["micromark", "micromark-extension-gfm", "sanitize-html"]) {
    assert.ok(Object.hasOwn(feed.extraDependencies, name), `Feed itself must declare ${name} for release collection`);
    assert.ok(packages.some(entry => entry.name === name), `Feed's own installer metadata must collect the actual ${name} package`);
  }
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
