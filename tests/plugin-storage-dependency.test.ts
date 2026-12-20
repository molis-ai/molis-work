import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";
import { openCogniaStore, openDatasetStore, openFormStore, openJellyStore, openLingguangStore, openPagesStore, openPptStore, openTodoStore, openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { tmpdir } from "node:os";

// specs/archive/repository-anti-corruption/slices/plugin-packages-drop-storage.md, PG-023: a plugin gets its library from the Runtime
// (`services.database`); it does not depend on the private storage package or open a file of the Home by path.

const PLUGINS = WORKSPACE_PACKAGES.filter(entry => entry.kind === "plugin");

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    if (name === "node_modules" || name === "dist") return [];
    const path = join(directory, name);
    return statSync(path).isDirectory() ? sources(path) : /\.[cm]?[jt]sx?$/u.test(name) && !/\.d\.ts$/u.test(name) ? [path] : [];
  });
}

test("RAC-746 workspace plugins do not depend on, import or export a way to open a Home file by path", async () => {
  assert.ok(PLUGINS.length > 15, "the scan sees all workspace plugin packages");
  for (const entry of PLUGINS) {
    const manifest = JSON.parse(readFileSync(join(entry.path, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; exports?: Record<string, unknown> };
    assert.equal("@molis-ai/molis-work-storage" in { ...manifest.dependencies, ...manifest.devDependencies }, false, `${entry.name}: package.json`);
    assert.equal("./testing" in (manifest.exports ?? {}), false, `${entry.name}: a testing entry that opens the library`);
    for (const file of sources(join(entry.path, "src"))) assert.doesNotMatch(readFileSync(file, "utf8"), /molis-work-storage/u, file);
    const loaded = await import(entry.name) as Record<string, unknown>;
    assert.deepEqual(Object.keys(loaded).filter(key => /^open\w*Store$/u.test(key)), [], `${entry.name}: exports`);
  }
});

test("RAC-747 the test fixture opens each plugin's library at its declared baseline, outside the plugin packages", t => {
  const home = mkdtempSync(join(tmpdir(), "plugin-home-stores-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const open of [openTodoStore, openJellyStore, openCogniaStore]) open(home).close();
  // A plugin with a library in each partition (U2) is opened in one partition: the personal space and a project alike.
  for (const partition of ["personal", "p1"]) for (const open of [openFormStore, openLingguangStore, openDatasetStore, openPptStore, openWorkflowsStore, openPagesStore]) open(home, partition).close();
});
