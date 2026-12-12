import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
// W5-02 (PG-053): the platform's terminal program (`dist/web/pty-client.js`) is the renderer and the platform's own terminals. It does
// not import a plugin package. Shelf has no terminal of its own any more: it stages materials and runs recipes through the AI model.
// The terminal that stays with Goals is named in slices/pg053-terminal-clients.md §3.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildSync } from "esbuild";
import { pluginSurfaceClients } from "@molis-ai/molis-work-app-workbench";

const root = new URL("../", import.meta.url);
const at = (path: string) => fileURLToPath(new URL(path, root));
const bundle = (entry: string) => buildSync({ entryPoints: [at(entry)], bundle: true, write: false, metafile: true, format: "iife", platform: "browser",
  target: "es2022", loader: { ".css": "text" }, logLevel: "silent" });

test("RAC-715 the platform's terminal entry takes in no plugin package, and Shelf no longer exports a terminal client", () => {
  const { metafile } = bundle("apps/workbench/src/terminal-client.ts");
  const taken = Object.keys(metafile.inputs).filter(path => /(^|\/)plugins\/native\/|molis-work-plugin-/u.test(path));
  assert.deepEqual(taken, [], "a plugin's client code is the plugin's own bundle");
  const shelf = JSON.parse(readFileSync(at("modules/shelf/package.json"), "utf8")) as { exports: Record<string, unknown> };
  assert.equal("./terminal-client" in shelf.exports, false);
  assert.equal(existsSync(at("modules/shelf/src/surface/terminal-client.ts")), false);
});

test("RAC-716 Shelf mounts no terminal: its bundle has no terminal well and its frame preloads no terminal renderer", () => {
  const shelf = pluginSurfaceClients().find(entry => entry.id === SHELF_PLUGIN_ID);
  assert.ok(shelf);
  assert.ok(!shelf.assets.includes("/desktop/pty-client.js"));
  const own = bundle("modules/shelf/src/surface/browser/factory.ts").outputFiles[0]!.text;
  assert.doesNotMatch(own, /data-shelf-tty|molisWorkShelfTui|molisWorkPty/);
});
