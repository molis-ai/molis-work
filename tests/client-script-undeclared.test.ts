import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { ARRIVAL_MOTION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { CLIENT_SCRIPT, ONBOARDING_DISMISS_CLIENT_SCRIPT } from "../apps/workbench/dist/browser-assets.js";
import { CHOOSER_CLIENT_SCRIPT } from "../apps/workbench/dist/arrival/chooser-client.js";
import { CHOOSER_SEARCH_LOADER_SCRIPT, renderMolisWorkChooserSearchClientScript } from "../apps/workbench/dist/arrival/chooser-search.js";
import { CONTEXT_ONBOARDING_CLIENT } from "../apps/workbench/dist/scripts/context-onboarding.js";
import { SCENE_ONBOARDING_CLIENT } from "../apps/workbench/dist/scene-onboarding-renderer.js";
import { BUILTIN_PLUGIN_WORKBENCH, pluginWorkbenchClientAsset } from "../apps/workbench/dist/plugin-workbench.js";

/**
 * The Workbench browser program is assembled from string segments, so TypeScript never sees inside it: a variable
 * whose declaration was removed but whose use was not only fails when that branch runs (a Feed schedule failure once
 * threw `phase is not defined` and left the form disabled). Check the assembled program for names nothing declares.
 */
// Globals other scripts on the same page define before this program runs.
const PAGE_GLOBALS = new Set([
  "L", // client i18n script
  "molisWorkControlHeaders", // control client script
  "molisWorkRequest", // the request helper's page program (ui-host UI_REQUEST_CLIENT_SCRIPT), installed before any Workbench program runs
  "molisWorkSettingsReturn", // the return trips' owner (src/browser/settings-return-entry.ts, bundled to dist/settings-return-client.js), first in the program
  "__name", // keep-names helper the bundler adds to functions serialized with toString()
]);

function undeclaredNames(source: string): Map<string, number> {
  const file = "client.js";
  const options: ts.CompilerOptions = { allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2022, strict: false, noImplicitAny: false,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, language) => name === file ? ts.createSourceFile(file, source, language, true, ts.ScriptKind.JS) : read(name, language);
  const names = new Map<string, number>();
  for (const diagnostic of ts.getPreEmitDiagnostics(ts.createProgram([file], options, host))) {
    // 2304: Cannot find name. 2552: Cannot find name, did you mean …
    if (diagnostic.file?.fileName !== file || (diagnostic.code !== 2304 && diagnostic.code !== 2552)) continue;
    const name = ts.flattenDiagnosticMessageText(diagnostic.messageText, "").match(/'([^']+)'/)?.[1] ?? "?";
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return names;
}

test("the assembled Workbench browser program uses no name that nothing declares", { timeout: 120_000 }, () => {
  const unknown = [...undeclaredNames(CLIENT_SCRIPT)].filter(([name]) => !PAGE_GLOBALS.has(name));
  assert.deepEqual(unknown, [], "declare these, or list a real page global here with where it comes from");
});

// Check what actually ships on each page, including the browser bundles the chooser and the journey now load.
test("the way-in browser programs use no name that nothing declares", { timeout: 120_000 }, () => {
  for (const [name, source] of [
    ["chooser", CHOOSER_CLIENT_SCRIPT], ["chooser search loader", CHOOSER_SEARCH_LOADER_SCRIPT],
    ["chooser search", renderMolisWorkChooserSearchClientScript()], ["journey", CONTEXT_ONBOARDING_CLIENT],
    ["motion", ARRIVAL_MOTION_CLIENT_SCRIPT], ["update", ONBOARDING_DISMISS_CLIENT_SCRIPT], ["scene", SCENE_ONBOARDING_CLIENT],
  ] as const) {
    const unknown = [...undeclaredNames(source)].filter(([identifier]) => !PAGE_GLOBALS.has(identifier));
    assert.deepEqual(unknown, [], `${name}: declare these, or list a real page global here with where it comes from`);
  }
});

// The request helper is serialized from two TypeScript functions and joined with a short wiring program, so nothing checks
// it as code once it is a string: a name the wiring uses but the page does not have would only fail where it runs.
test("the request helper's page program uses no name that nothing declares", { timeout: 120_000 }, () => {
  assert.deepEqual([...undeclaredNames(UI_REQUEST_CLIENT_SCRIPT)].filter(([name]) => name !== "__name"), [],
    "the program may use the browser's own globals and the page's translator, nothing from the module around it");
});

test("the check catches a leftover reference in a branch that rarely runs", () => {
  const leftover = `document.addEventListener("click", async () => { try { await fetch("/x"); } catch { const label = phase === "out-rule" ? "a" : "b"; console.log(label); } });`;
  assert.deepEqual([...undeclaredNames(leftover).keys()], ["phase"]);
});

test("separate plugin assets do not depend on variables inside the Workbench closure", { timeout: 120_000 }, () => {
  const assets = BUILTIN_PLUGIN_WORKBENCH.map(pack => pluginWorkbenchClientAsset(pack.plugin_uuid) ?? "").join("\n");
  assert.deepEqual([...undeclaredNames(assets)].filter(([name]) => !PAGE_GLOBALS.has(name)), []);
});
