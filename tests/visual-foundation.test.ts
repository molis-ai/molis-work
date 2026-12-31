import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import {
  BASELINE_SKIN,
  COSS_CONTROL_STYLES,
  DEVICE_PREFERENCES_CLIENT_SCRIPT,
  PRIMITIVE_STYLES,
  INTERACTION_TEXTURE_STYLES,
  MICRO_INTERACTION_CLIENT_SCRIPT,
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

test("search selection follows the same hit across resizing and a late font load", () => {
  const window = new EventTarget(), fonts = new EventTarget();
  const frames: (() => void)[] = [], painted = new Map<string, string>();
  const draw = () => { while (frames.length) frames.shift()!(); };
  const rect = { left: 120, top: 310, width: 460, height: 36 };
  const list = {
    scrollLeft: 0, scrollTop: 12, style: { setProperty: (key: string, value: string) => painted.set(key, value) },
    getBoundingClientRect: () => ({ top: 100, left: 110, height: 360 }),
    querySelector: () => ({ getBoundingClientRect: () => rect }),
    setAttribute() {}, removeAttribute() {},
  };
  const dialog = { open: true, querySelector: () => list };
  const document = {
    fonts, addEventListener() {},
    querySelectorAll: (selector: string) => selector.includes(".global-search-dialog") ? [dialog] : [],
  };
  runInNewContext(MICRO_INTERACTION_CLIENT_SCRIPT, {
    addEventListener: window.addEventListener.bind(window), document, MutationObserver: class { observe() {} },
    requestAnimationFrame: (frame: () => void) => frames.push(frame),
    getComputedStyle: () => ({ borderLeftWidth: "1px", borderTopWidth: "1px" }),
  });
  const highlight = () => { draw(); return ["--hit-x", "--hit-y", "--hit-w", "--hit-h"].map(key => painted.get(key)); };
  assert.deepEqual(highlight(), ["9px", "221px", "460px", "36px"]);
  Object.assign(rect, { left: 117, top: 352, width: 294, height: 44 });
  window.dispatchEvent(new Event("resize"));
  assert.deepEqual(highlight(), ["6px", "263px", "294px", "44px"]);
  rect.top = 376;
  fonts.dispatchEvent(new Event("loadingdone"));
  assert.equal(highlight()[1], "287px");
});
