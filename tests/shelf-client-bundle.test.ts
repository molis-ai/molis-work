import { assertPageWords, pageText, withPageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isProductSource, scanTree, workingTreeSnapshot } from "../scripts/gates/translations.mjs";

import { HOTKEY_OCCUPIED, HOTKEY_RECORDING, SHELF_RECIPES } from "@molis-ai/molis-work-module-shelf";
import {
  SHELF_CLIENT_FACTORY_SCRIPT,

  SHELF_SETTINGS_CLIENT_SCRIPT,
  renderShelfWorkbench,
} from "@molis-ai/molis-work-module-shelf/surface";

const SRC = "modules/shelf/src/surface";
const BROWSER = join(SRC, "browser");
const sourcesIn = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? sourcesIn(path) : [path];
});
const browserFiles = sourcesIn(BROWSER);
const SERVER_DRAWN = join(SRC, "ui.ts");
const RECIPE_TEXT = join(SRC, "recipe-text.ts");
const owns = (file: string) => file === SERVER_DRAWN || file === RECIPE_TEXT || file.startsWith(BROWSER + "/");

test("RAC-164 every word the Shelf page's client and drawn list say has a stable key with both languages", () => {
  const scan = scanTree(workingTreeSnapshot(process.cwd()), isProductSource);
  const calls = scan.calls.filter(call => owns(call.file));
  assert.ok(calls.some(call => call.file === SERVER_DRAWN), "the actual scanner sees the server-drawn words");
  assert.ok(calls.some(call => call.file.startsWith(join(BROWSER, "settings") + "/")), "the actual scanner sees the settings page's words");
  assert.ok(calls.some(call => call.file === join(BROWSER, "bar.ts")), "the actual scanner sees the browser words");
  assert.deepEqual(calls.filter(call => /\p{Script=Han}/u.test(call.key)), [], "no Chinese key: every word the page says is a stable key");
  assert.deepEqual(scan.dynamicCalls.filter(call => owns(call.file)), [], "all dynamic stable-key choices are enumerated by the real scanner");
  // Words the Host or a route wrote (a recipe's name, a reason) are shown as written: they reach the translator at one place, `said`.
  const forwarding = browserFiles.flatMap(file => readFileSync(file, "utf8").split("\n").map((text, index) => ({ file, line: index + 1, text })))
    .filter(({ text }) => /\bL\((?!["'`])/u.test(text));
  assert.deepEqual(forwarding.map(({ file, text }) => `${file}: ${text.trim()}`), [],
    "no browser code hands a word it did not choose from the table to the translator");
  const used = new Set<string>(calls.map(call => call.key));
  const recipeKeys = SHELF_RECIPES.flatMap(recipe => {
    const fields = ["title", "short-title", "description", ...recipe.choices.map(choice => `choice.${choice.id}`)];
    if (recipe.choice_label) fields.push("choice-label");
    if (recipe.choice_hint) fields.push("choice-hint");
    return fields.map(field => `shelf.recipe.${recipe.recipe.replaceAll("_", "-")}.${field}`);
  });
  assert.deepEqual([...used].filter(key => key.startsWith("shelf.recipe.")).sort(), recipeKeys.sort());
  assertPageWords("shelf", used);
  // The chord words the module's own errors and the settings page's drawn page speak are the ones the bundle shows.
  assert.equal(pageText("zh", "shelf")("shelf.settings.hotkey-occupied"), HOTKEY_OCCUPIED);
  assert.equal(pageText("zh", "shelf")("shelf.settings.hotkey-recording"), HOTKEY_RECORDING);
  const html = withPageText("en", ["shelf"], () => renderShelfWorkbench({ materials: [], results: [], clipboard: [], selected_id: null, primitives: { escape: String } }));
  assert.ok(html.includes(pageText("en", "shelf")("shelf.ui.clipboard-history")), "the server draws the shipped label");
  assert.doesNotMatch(html, /[一-鿿]/u, "no Chinese is drawn into the list directly");
});

test("RAC-1320 the Shelf package no longer declares the xterm packages it does not import", () => {
  const manifest = JSON.parse(readFileSync("modules/shelf/package.json", "utf8")) as {
    dependencies?: Record<string, string>;
    "molis-work"?: { extraDependencies?: Record<string, string> };
  };
  const xterm = (names: readonly string[]) => names.filter(name => name.startsWith("@xterm/"));
  assert.deepEqual(xterm(Object.keys(manifest.dependencies ?? {})), []);
  assert.deepEqual(xterm(Object.keys(manifest["molis-work"]?.extraDependencies ?? {})), []);
  assert.throws(() => statSync(join(SRC, "xterm-css.d.ts")), /ENOENT/);
});

test("RAC-165 the Shelf page's client is typed browser code bundled by esbuild, asks the Host only through the shared request helper and names no plugin", () => {
  for (const file of browserFiles) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\bfetch\(/u, `${file} calls fetch directly`);
    assert.doesNotMatch(source, /:\s*any\b|as any\b|as unknown as|catch\s*(\([^)]*\))?\s*\{\s*\}/u, `${file} has an untyped escape or an empty catch`);
    assert.doesNotMatch(source, /window\.(confirm|alert|prompt)\(/u, `${file} opens a browser dialog`);
    assert.doesNotMatch(source, /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|molisWorkControlHeaders/u, `${file} writes a plugin id or builds the control headers`);
  }
  assert.match(readFileSync(join(BROWSER, "request.ts"), "utf8"), /molisWorkRequest/);
  const pkg = JSON.parse(readFileSync("modules/shelf/package.json", "utf8")) as { scripts: Record<string, string>; devDependencies?: Record<string, string> };
  assert.match(pkg.scripts.build, /tsc -p tsconfig\.browser\.json/, "the build type-checks the browser code");
  assert.match(pkg.scripts.build, /esbuild src\/surface\/browser\/factory\.ts --bundle/, "and bundles the page's client");
  assert.match(pkg.scripts.build, /esbuild src\/surface\/browser\/settings\/factory\.ts --bundle/, "and the settings page's");
  assert.match(pkg.scripts.typecheck, /tsc -p tsconfig\.browser\.json/, "and so does the type check");
  const root = JSON.parse(readFileSync("package.json", "utf8")) as { devDependencies: Record<string, string> };
  assert.equal(pkg.devDependencies?.esbuild, root.devDependencies.esbuild, "esbuild is the package's own dev dependency, at the root's version");
  assert.doesNotThrow(() => new Function(`return ${SHELF_CLIENT_FACTORY_SCRIPT}`), "the bundle is a function expression");
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /^\(host\) => \{/u);
  for (const mark of ["data-assistant-context", "application/x-molis-shelf", "data-shelf-act-rule", "molis:shelf-refresh", "molis:shelf-send-tui", "molis:placement-request", "shelf.request.shelf-request-failed"]) {
    assert.ok(SHELF_CLIENT_FACTORY_SCRIPT.includes(mark), `the bundle carries ${mark}`);
  }
  assert.doesNotMatch(SHELF_CLIENT_FACTORY_SCRIPT, /molisWorkControlHeaders|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/u, "requests go through molisWorkRequest and the plugin id comes from the host");
});

test("RAC-166 the Shelf settings page's client is bundled the same way, with the chord tables and the route put in front of it", () => {
  assert.doesNotThrow(() => new Function(SHELF_SETTINGS_CLIENT_SCRIPT), "the settings client is a script");
  assert.match(SHELF_SETTINGS_CLIENT_SCRIPT, /^\(\(\) => \{\nconst SHELF_HOTKEY_TABLES = \{"codes":\{/u);
  assert.match(SHELF_SETTINGS_CLIENT_SCRIPT, /const SHELF_SETTINGS_API = "\/api\/platform\/shelf";/u);
  assert.match(SHELF_SETTINGS_CLIENT_SCRIPT, /molisWorkRefreshShelfPreferences/u);
  assert.doesNotMatch(SHELF_SETTINGS_CLIENT_SCRIPT, /shelf_apply_hotkeys|shelf_sync_device_preferences/u);
  assert.match(SHELF_SETTINGS_CLIENT_SCRIPT, /shelf\.settings\.hotkey-recording/u);
  assert.doesNotMatch(SHELF_SETTINGS_CLIENT_SCRIPT, /molisWorkControlHeaders|data-shelf-settings-tab/u, "requests go through molisWorkRequest");
  const tables = /const SHELF_HOTKEY_TABLES = (\{.*\});/u.exec(SHELF_SETTINGS_CLIENT_SCRIPT)?.[1];
  assert.ok(tables, "the tables are put in front as JSON");
  const parsed = JSON.parse(tables) as { codes: Record<string, number>; defaults: Record<string, { key_code: number; carbon_modifiers: number }>; control: number; cmd: number };
  assert.equal(parsed.codes.KeyD, 2, "the tables are the module's own");
  assert.deepEqual(Object.keys(parsed.defaults).sort(), ["capture", "files", "toggle"]);
  assert.ok(parsed.control > 0 && parsed.cmd > 0);
});
