import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import {
  BASELINE_SKIN,
  COSS_CONTROL_STYLES,
  DEVICE_PREFERENCES_CLIENT_SCRIPT,
  HIDDEN_SCROLLBAR_STYLES,
  PRIMITIVE_STYLES,
  INTERACTION_TEXTURE_STYLES,
  MOLIS_WORK_DENSITY_STORAGE_KEY,
  MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY,
  MOLIS_WORK_THEME_STORAGE_KEY,
  VISUAL_FOUNDATION_STYLES,
  renderSkinScope,
} from "@molis-ai/molis-work-design-system";
import { pluginWorkbenchClientAsset, pluginWorkbenchPacks } from "@molis-ai/molis-work-app-workbench";
import { STYLES } from "@molis-ai/molis-work-app-workbench/testing";
import { createLocalWebAssets } from "@molis-ai/molis-work-app-local-host/testing";
import {
  renderMolisWorkArrivalStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
} from "./workbench-renderer-fixture.js";

// Soft Workbench (specs/archive/soft-workbench-rollout): every layer takes its base tokens from one helper.
test("PAS-14 page styles apply each shared control overlay once and standalone foundation retains both", () => {
  for (const render of [renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchStylesheet]) {
    const sheet = render();
    for (const overlay of [COSS_CONTROL_STYLES, PRIMITIVE_STYLES]) {
      assert.equal(sheet.split(overlay).length - 1, 1, "only the final control overlay remains");
      assert.ok(VISUAL_FOUNDATION_STYLES.includes(overlay), "standalone consumers keep controls");
    }
    assert.ok(sheet.indexOf(COSS_CONTROL_STYLES) < sheet.indexOf(PRIMITIVE_STYLES), "overlay precedence stays unchanged");
  }
});

test("FSS-58 the baseline skin defines the shell colors once before the component styles", () => {
  const baseline = renderSkinScope(BASELINE_SKIN, true);
  for (const sheet of [VISUAL_FOUNDATION_STYLES, renderMolisWorkArrivalStylesheet(), renderMolisWorkSettingsStylesheet(), renderMolisWorkWorkbenchStylesheet()]) {
    assert.equal(sheet.split(baseline).length - 1, 1);
  }
  for (const sheet of [STYLES, COSS_CONTROL_STYLES, INTERACTION_TEXTURE_STYLES]) {
    assert.doesNotMatch(sheet, /--(?:page|paper|ink):\s*#/u);
  }
});

const serveStatus = (pathname: string): Promise<number> => new Promise((resolve, reject) => {
  const assets = createLocalWebAssets({ ptyClientFilePath: () => "/missing-pty-client.js", renderer: {
    renderMolisWorkWorkbenchClientScript: () => "", renderMolisWorkWorkbenchStylesheet: () => "", renderMolisWorkArrivalStylesheet: () => "", renderMolisWorkSettingsStylesheet: () => "" } });
  const server = createServer((request, response) => { if (!assets.serveWorkbenchAsset(request, response, pathname)) { response.statusCode = 404; response.end(); } });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; }
    fetch(`http://127.0.0.1:${address.port}/`).then(async (response) => { await response.arrayBuffer(); server.close(() => resolve(response.status)); })
      .catch((error) => server.close(() => reject(error)));
  });
});

test("RAC-412: the same-origin plugin client route sends only bundles in the host build, never a directory entry", async () => {
  const built = new Set(pluginWorkbenchPacks().map((pack) => pack.plugin_uuid));
  for (const id of ["not-built-in", "installed-elsewhere", "..", "__proto__", "constructor", "toString"]) {
    assert.ok(!built.has(id));
    assert.equal(pluginWorkbenchClientAsset(id), null, `${id} is not served`);
  }
  const served = pluginWorkbenchPacks().filter((pack) => pack.platformClient).map((pack) => pack.plugin_uuid);
  assert.ok(served.length > 0 && served.every((id) => pluginWorkbenchClientAsset(id) !== null));
  assert.equal(await serveStatus(`/assets/molis-work-plugins/${served[0]}.js`), 200, "a bundle in the host build is served");
  for (const pathname of ["/assets/molis-work-plugins/not-built-in.js", "/assets/molis-work-plugins/../../package.js", "/assets/molis-work-plugins/%2E%2E%2Fpackage.js", "/assets/molis-work-plugins/__proto__.js"]) {
    assert.equal(await serveStatus(pathname), 404, `${pathname} is not served`);
  }
});

test("a denied appearance write is retained for this document and announced until a successful save", () => {
  const data: Record<string, string> = {}, note = { hidden: true }, values = new Map<string, string>();
  let denied = true, click!: (event: { target: Choice }) => void;
  class Choice {
    constructor(readonly kind: string, readonly option: string) {}
    closest(selector: string) { return selector === "[data-" + this.kind + "-option]" ? this : null; }
    getAttribute() { return this.option; }
  }
  const context = {
    document: {
      documentElement: { dataset: data },
      querySelectorAll: (selector: string) => selector === "[data-appearance-session-only]" ? [note] : [],
      addEventListener: (type: string, handler: typeof click) => { if (type === "click") click = handler; },
    },
    window: { matchMedia: () => ({ matches: false }), addEventListener() {}, dispatchEvent() {} },
    localStorage: { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => { if (denied) throw new Error("denied"); values.set(key, value); } },
    Element: Choice, CustomEvent: class {},
    molisWorkPreferences: undefined as { sync(): void; theme(): string; density(): string } | undefined,
  };
  runInNewContext(DEVICE_PREFERENCES_CLIENT_SCRIPT, context);
  assert.ok(context.molisWorkPreferences);
  const selections = [new Choice("theme", "dark"), new Choice("density", "compact"), new Choice("terminal-theme", "light")];
  for (const target of selections) click({ target });
  assert.equal(values.size, 0);
  context.molisWorkPreferences.sync();
  assert.equal(context.molisWorkPreferences.theme(), "dark");
  assert.equal(context.molisWorkPreferences.density(), "compact");
  assert.equal(data.terminalTheme, "light");
  assert.equal(note.hidden, false);
  denied = false;
  for (const target of selections) {
    assert.equal(note.hidden, false, "the notice stays while any preference is unsaved");
    click({ target });
  }
  assert.equal(note.hidden, true);
  assert.equal(values.get(MOLIS_WORK_THEME_STORAGE_KEY), "dark");
  assert.equal(values.get(MOLIS_WORK_DENSITY_STORAGE_KEY), "compact");
  assert.equal(values.get(MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY), "light");
});

test("HIDDEN_SCROLLBAR_STYLES hides scrollbars outside forced colours only and ships in every product stylesheet", () => {
  assert.match(HIDDEN_SCROLLBAR_STYLES, /^@media not \(forced-colors:active\)\{/);
  assert.match(HIDDEN_SCROLLBAR_STYLES, /\*\{scrollbar-width:none\}/);
  assert.match(HIDDEN_SCROLLBAR_STYLES, /\*::-webkit-scrollbar\{display:none/);
  const documents: Record<string, string> = {
    "workbench.css": renderMolisWorkWorkbenchStylesheet(),
    "arrival.css": renderMolisWorkArrivalStylesheet(),
    "settings.css": renderMolisWorkSettingsStylesheet(),
  };
  for (const [name, css] of Object.entries(documents)) {
    assert.ok(css.includes(HIDDEN_SCROLLBAR_STYLES), `${name} hides scrollbars`);
  }
});
