import { takenWorkKind } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiRequest } from "@molis-ai/molis-work-ui-host";
import { createHash } from "node:crypto";
import { codeStyleKey } from "@molis-ai/molis-work-app-local-host/testing";
import { releasePage } from "./fixtures/release-pages.js";
import { frameDocumentFor } from "./fixtures/frame-documents.js";
import { renderPluginFrameSurface } from "@molis-ai/molis-work-app-workbench";
import { browserExport } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import type { PageRefreshScope, ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { durationMs } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createRefreshHandlers } from "@molis-ai/molis-work-plugin-sdk/refresh";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import test from "node:test";
import { setMaxListeners } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { inputDeliveryDetails, inputDeliveryValues, type InputDeliverySource } from "./fixtures/plugin-frame-browser.js";
import { BODY_LEAST, STEADY_MS } from "./fixtures/steady-press.js";

// RAC-2408: an input that was not delivered to a plugin frame names the browser version, the window bounds and the page
// viewport, so a small native window (R-73 on Chrome 151) reads as what it is instead of only `covered=undefined`.
test("RAC-2408 input delivery details name the browser version, the window bounds and the page viewport", () => {
  assert.equal(inputDeliveryDetails({ chrome: "Chrome/151.0.7922.47", window: "22,22 756x556", inner: "1440x960" }),
    "; chrome=Chrome/151.0.7922.47; window=22,22 756x556; inner=1440x960");
  assert.equal(inputDeliveryDetails({}), "; chrome=unavailable; window=unavailable; inner=unavailable");
  assert.equal(inputDeliveryDetails({ chrome: "Chrome/153.0.8010.12" }), "; chrome=Chrome/153.0.8010.12; window=unavailable; inner=unavailable");
  assert.equal(inputDeliveryDetails({ window: "0,0 1440x960" }), "; chrome=unavailable; window=0,0 1440x960; inner=unavailable");
});

test("RAC-2443 only the window read failing leaves the window unavailable and the version and viewport intact", async () => {
  const reads: string[] = [];
  const expressions: string[] = [];
  const browser: InputDeliverySource = {
    sessionId: "SESSION-3",
    command: async <T>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> => {
      reads.push(method + " " + JSON.stringify(params) + " " + (sessionId ?? "-"));
      if (method === "Browser.getVersion") return { product: "Chrome/153.0.8010.12" } as T;
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "TARGET-1" } } as T;
      throw new Error("Browser.getWindowForTarget closed");
    },
    evaluate: async <T>(expression: string): Promise<T> => { expressions.push(expression); return { width: 1440, height: 960 } as T; },
  };
  assert.deepEqual(await inputDeliveryValues(browser), { chrome: "Chrome/153.0.8010.12", window: undefined, inner: "1440x960" },
    "the window is unavailable, the version and the viewport are still there, and the diagnostics are not swallowed");
  // The full line, not just its method: a read of the wrong target would have been recorded under the same prefix.
  assert.deepEqual(reads, [
    "Browser.getVersion {} -",
    "Target.getTargetInfo {} SESSION-3",
    'Browser.getWindowForTarget {"targetId":"TARGET-1"} -',
  ], "exactly the version read, the target read and the window read for TARGET-1 are recorded");
  assert.deepEqual(expressions, ["({width: innerWidth, height: innerHeight})"], "the viewport is read through the inner size expression");
});

test("RAC-2408 the diagnostics read the version, the target window and the viewport, and reads that fail are left unavailable", async () => {
  const reads: string[] = [];
  const expressions: string[] = [];
  const browser: InputDeliverySource = {
    sessionId: "SESSION-1",
    command: async <T>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> => {
      reads.push(method + " " + JSON.stringify(params) + " " + (sessionId ?? "-"));
      if (method === "Browser.getVersion") return { product: "Chrome/153.0.8010.12" } as T;
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "TARGET-1" } } as T;
      return { bounds: { left: 22, top: 22, width: 756, height: 556 } } as T;
    },
    evaluate: async <T>(expression: string): Promise<T> => { expressions.push(expression); return { width: 1440, height: 960 } as T; },
  };
  assert.deepEqual(await inputDeliveryValues(browser), {
    chrome: "Chrome/153.0.8010.12", window: "22,22 756x556", inner: "1440x960",
  });
  assert.deepEqual(reads, [
    "Browser.getVersion {} -",
    "Target.getTargetInfo {} SESSION-1",
    'Browser.getWindowForTarget {"targetId":"TARGET-1"} -',
  ]);
  assert.deepEqual(expressions, ["({width: innerWidth, height: innerHeight})"], "the viewport is read through the inner size expression, once");
  const unreadable: InputDeliverySource = {
    sessionId: "SESSION-2",
    command: async () => { throw new Error("CDP connection closed"); },
    evaluate: async () => { throw new Error("CDP connection closed"); },
  };
  assert.deepEqual(await inputDeliveryValues(unreadable), { chrome: undefined, window: undefined, inner: undefined });
});

test("102-1 plugin-frame fetch handles JSON, plain text, URLSearchParams, binary, and case-sensitive multipart FormData without JSON.parse crashes", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/frame-io.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    globalName: "frameFetchMod",
    platform: "browser",
    write: false,
  }).outputFiles[0]!.text;
  const ctx: Record<string, unknown> = { Blob, TextDecoder, Object };
  runInNewContext(bundled, ctx);
  const { frameRequestPayload } = ctx.frameFetchMod as {
    frameRequestPayload(rawBody: ArrayBuffer | null | undefined, contentType: string | undefined): { body?: unknown; file?: Blob };
  };
  const buf = (text: string) => new TextEncoder().encode(text).buffer;

  assert.equal(JSON.stringify(frameRequestPayload(null, undefined)), "{}");
  assert.equal(JSON.stringify(frameRequestPayload(new ArrayBuffer(0), "application/json")), "{}");

  const json = frameRequestPayload(buf('{"ok":true}'), "application/json; charset=utf-8");
  assert.deepEqual(JSON.parse(JSON.stringify(json.body)), { ok: true });
  assert.equal(json.file, undefined);

  const multipartType = "multipart/form-data; boundary=----WebKitFormBoundaryAbCdEf123";
  const form = frameRequestPayload(buf("------WebKitFormBoundaryAbCdEf123\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\n1\r\n------WebKitFormBoundaryAbCdEf123--\r\n"), multipartType);
  assert.equal(form.body, undefined);
  assert.ok(form.file instanceof Blob);
  assert.equal(form.file.type, multipartType, "multipart boundary case must be preserved");

  const plain = frameRequestPayload(buf("hello world"), "text/plain; charset=utf-8");
  assert.equal(plain.body, undefined);
  assert.equal(plain.file?.type, "text/plain; charset=utf-8");

  const params = frameRequestPayload(buf("a=1&b=2"), "application/x-www-form-urlencoded");
  assert.equal(params.body, undefined);
  assert.equal(params.file?.type, "application/x-www-form-urlencoded");

  const untypedNonJson = frameRequestPayload(buf("not-json-plain-text"), undefined);
  assert.equal(untypedNonJson.body, undefined);
  assert.equal(untypedNonJson.file?.type, "application/octet-stream");

  // Explicit +json, parameterized JSON, and empty-body non-JSON writes preserve exact Content-Type via raw Blob slot (102-1 P2-2).
  const mergePatch = frameRequestPayload(buf('{"op":"replace"}'), "application/merge-patch+json");
  assert.equal(mergePatch.body, undefined);
  assert.equal(mergePatch.file?.type, "application/merge-patch+json");

  const profiledJson = frameRequestPayload(buf('{"v":2}'), 'application/json; profile="v2"');
  assert.equal(profiledJson.body, undefined);
  assert.equal(profiledJson.file?.type, 'application/json; profile="v2"');

  const emptyText = frameRequestPayload(new ArrayBuffer(0), "text/plain");
  assert.equal(emptyText.body, undefined);
  assert.equal(emptyText.file?.type, "text/plain");
  assert.equal(emptyText.file?.size, 0);
});

test("102-1 plugin-frame navigation normalizes and dispatches platform-aware shortcuts (⌘[/⌘], ⌘⇧T, ⌘⇧↵, ⌘.)", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/navigation.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    globalName: "frameNavMod",
    platform: "browser",
    write: false,
  }).outputFiles[0]!.text;
  const ctx: Record<string, unknown> = { navigator: { platform: "MacIntel" } };
  runInNewContext(bundled, ctx);
  const { normalizeChildShortcut, shortcutKeyboardEventInit } = ctx.frameNavMod as {
    normalizeChildShortcut(key: Partial<KeyboardEvent>, mac?: boolean): string;
    shortcutKeyboardEventInit(chord: string, mac?: boolean): KeyboardEventInit;
  };

  // macOS: Meta is Mod, Ctrl is rejected as Mod
  assert.equal(normalizeChildShortcut({ key: "[", code: "BracketLeft", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true), "Mod+BracketLeft");
  assert.equal(normalizeChildShortcut({ key: "]", code: "BracketRight", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true), "Mod+BracketRight");
  assert.equal(normalizeChildShortcut({ key: "T", code: "KeyT", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, true), "Mod+Shift+T");
  assert.equal(normalizeChildShortcut({ key: "Enter", code: "Enter", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, true), "Mod+Shift+Enter");
  assert.equal(normalizeChildShortcut({ key: ".", code: "Period", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true), "Mod+Period");
  assert.equal(normalizeChildShortcut({ key: "[", code: "BracketLeft", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }, true), "");

  // Non-Mac (Linux/Windows): Ctrl is Mod (and exclusive Meta is accepted for cross-platform chords), combined Ctrl+Meta is rejected; Alt+ArrowLeft/Right for history
  assert.equal(normalizeChildShortcut({ key: "ArrowLeft", code: "ArrowLeft", metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, false), "Alt+ArrowLeft");
  assert.equal(normalizeChildShortcut({ key: "T", code: "KeyT", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }, false), "Mod+Shift+T");
  assert.equal(normalizeChildShortcut({ key: "Enter", code: "Enter", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }, false), "Mod+Shift+Enter");
  assert.equal(normalizeChildShortcut({ key: ".", code: "Period", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }, false), "Mod+Period");
  assert.equal(normalizeChildShortcut({ key: "K", code: "KeyK", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, false), "Mod+K");
  assert.equal(normalizeChildShortcut({ key: "T", code: "KeyT", metaKey: true, ctrlKey: true, shiftKey: true, altKey: false }, false), "");

  const macBracket = shortcutKeyboardEventInit("Mod+BracketLeft", true);
  assert.equal(macBracket.key, "[");
  assert.equal(macBracket.metaKey, true);
  assert.equal(macBracket.ctrlKey, false);

  const linuxSolo = shortcutKeyboardEventInit("Mod+Shift+Enter", false);
  assert.equal(linuxSolo.key, "Enter");
  assert.equal(linuxSolo.metaKey, false);
  assert.equal(linuxSolo.ctrlKey, true);
  assert.equal(linuxSolo.shiftKey, true);

  // Reduced UA hints may report empty userAgentData.platform; fall back to navigator.platform (P2-4).
  const reducedCtx: Record<string, unknown> = { navigator: { platform: "MacIntel", userAgentData: { platform: "" } } };
  runInNewContext(bundled, reducedCtx);
  const reducedNav = reducedCtx.frameNavMod as typeof ctx.frameNavMod & {
    normalizeChildShortcut(key: Partial<KeyboardEvent>): string;
  };
  assert.equal(reducedNav.normalizeChildShortcut({ key: "[", code: "BracketLeft", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }), "Mod+BracketLeft");

  // P1-6: pageNavigation omits duplicate Mod+Period (handled exclusively by childContext) and childNavigation respects open dialogs/popovers and contenteditable="plaintext-only".
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  let openOverlay = false;
  const posted: unknown[] = [];
  class FakeElement {
    constructor(readonly editable = false) {}
    closest(sel: string) { return this.editable && sel.includes("plaintext-only") ? this : null; }
  }
  class FakeHTMLElement extends FakeElement {
    get isContentEditable() { return this.editable; }
  }
  const navCtx: Record<string, unknown> = {
    navigator: { platform: "MacIntel" },
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    window: {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn);
      },
      removeEventListener: () => {},
    },
    parent: undefined as unknown,
    document: {
      body: { hasAttribute: () => false },
      querySelectorAll: () => [],
      querySelector: (sel: string) => {
        if (sel.startsWith("dialog[open],:popover-open")) return openOverlay ? {} : null;
        if (sel.includes("[data-tab-workspace]")) return {};
        return null;
      },
      hasFocus: () => false,
    },
  };
  navCtx.parent = navCtx.window;
  runInNewContext(bundled, navCtx);
  const navApi = navCtx.frameNavMod as {
    pageNavigation(scope: unknown, port: unknown, side: boolean): { shortcuts: string[] };
    childNavigation(port: unknown, scope: unknown, config: { shortcuts: string[]; side: boolean }, itemTab: () => undefined): void;
  };
  const scope = {
    visible: true,
    listen: (_target: unknown, type: string, fn: (e: unknown) => void) => {
      (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn);
    },
    own: () => {},
  };
  const port = { postMessage: (msg: unknown) => posted.push(msg) };
  const pageNav = navApi.pageNavigation(scope, port, false);
  assert.ok(!pageNav.shortcuts.includes("Mod+Period"), "Mod+Period must not be duplicated in pageNavigation shortcuts");
  assert.ok(pageNav.shortcuts.includes("Mod+BracketLeft") && pageNav.shortcuts.includes("Mod+Shift+T"));

  navApi.childNavigation(port, scope, { shortcuts: pageNav.shortcuts, side: true }, () => undefined);
  // A press the person made: the browser marks it trusted (BLIND-23 forwards nothing else).
  const fireKey = (init: Record<string, unknown>) => {
    let prevented = false;
    const ev = { isTrusted: true, repeat: false, isComposing: false, defaultPrevented: false, preventDefault: () => { prevented = true; }, ...init };
    for (const fn of listeners.get("keydown") ?? []) fn(ev);
    return prevented;
  };

  // Open dialog/popover blocks both Escape and Mod+[.
  openOverlay = true;
  assert.equal(fireKey({ key: "Escape", code: "Escape", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }), false);
  assert.equal(fireKey({ key: "[", code: "BracketLeft", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }), false);
  assert.equal(posted.length, 0);

  // Closing overlay restores forwarding; plaintext-only contenteditable still suppresses Mod+Shift+T.
  openOverlay = false;
  assert.equal(fireKey({ key: "T", code: "KeyT", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, target: new FakeHTMLElement(true) }), false);
  assert.equal(posted.length, 0);
  assert.equal(fireKey({ key: "[", code: "BracketLeft", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: new FakeElement(false) }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: "shortcut", keys: "Mod+BracketLeft" }]);

  // 102-1 audit: childContext ignores key repeat and IME composition for Mod+. while forwarding genuine presses.
  const ctxBundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/navigation.ts", import.meta.url))],
    bundle: true, format: "iife", globalName: "frameContextChildMod", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const ctxListeners = new Map<string, Array<(e: unknown) => void>>();
  const ctxPosted: unknown[] = [];
  const ctxVm: Record<string, unknown> = {
    navigator: { platform: "MacIntel" },
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    document: { querySelector: () => null, activeElement: null, addEventListener: () => {} },
    window: { dispatchEvent: () => {}, addEventListener: () => {} },
    getSelection: () => null,
  };
  runInNewContext(ctxBundled, ctxVm);
  const { childContext } = ctxVm.frameContextChildMod as {
    childContext(port: unknown, scope: unknown, root: unknown): void;
  };
  childContext(
    { postMessage: (msg: unknown) => ctxPosted.push(msg) },
    {
      alive: true,
      own: () => {},
      listen: (_target: unknown, type: string, fn: (e: unknown) => void) => {
        (ctxListeners.get(type) ?? ctxListeners.set(type, []).get(type)!).push(fn);
      },
    },
    new FakeElement(false),
  );
  const fireContextKey = (init: Record<string, unknown>) => {
    let prevented = false;
    const ev = { key: ".", code: "Period", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false, target: new FakeElement(false), preventDefault: () => { prevented = true; }, ...init };
    for (const fn of ctxListeners.get("keydown") ?? []) fn(ev);
    return prevented;
  };
  assert.equal(fireContextKey({ repeat: true }), false, "childContext must ignore held key repeats");
  assert.equal(fireContextKey({ isComposing: true }), false, "childContext must ignore IME composition events");
  assert.equal(ctxPosted.length, 0);
  assert.equal(fireContextKey({}), true, "childContext forwards genuine Mod+.");
  assert.deepEqual(JSON.parse(JSON.stringify(ctxPosted)), [{ type: "context-key" }]);
});

// BLIND-23: a plugin frame hands ⌥[ (the work item before), ⌥L (the work bar's card), ⌘W (close the tab), ⌘1…⌘9 (show a tab) and
// ⌘, (settings) to the document that hears them, and only for a key the person pressed; a key a script made in the frame reaches no
// shell action.
test("BLIND-23 plugin frames forward a pressed ⌥[ / ⌥L / ⌘W / ⌘1…9 / ⌘, to the shell and refuse synthetic key events", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/navigation.ts", import.meta.url))],
    bundle: true, format: "iife", globalName: "frameNavMod", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  class FakeElement {
    constructor(readonly kind: "plain" | "field" | "terminal" = "plain") {}
    closest(sel: string) { return (this.kind === "terminal" && sel === ".xterm") || (this.kind === "field" && sel.startsWith("input,")) ? this : null; }
  }
  class FakeHTMLElement extends FakeElement { get isContentEditable() { return false; } }
  class FakeKeyboardEvent { constructor(readonly type: string, readonly init: KeyboardEventInit) {} }
  /** One document: the workbench page (it draws the tab strip, mainline switcher, work bar and settings entry) or a side view's (none). */
  const documentOf = (workbench: boolean) => {
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const heard: KeyboardEventInit[] = [];
    const ctx: Record<string, unknown> = {
      navigator: { platform: "MacIntel" }, Element: FakeElement, HTMLElement: FakeHTMLElement, KeyboardEvent: FakeKeyboardEvent,
      window: { addEventListener: () => {}, removeEventListener: () => {} },
      parent: undefined as unknown,
      document: {
        body: { hasAttribute: () => false },
        querySelectorAll: () => [],
        querySelector: (sel: string) => workbench && (sel.includes("[data-tab-workspace]") || sel === "[data-project-matters]" || sel === "[data-work-bar]" || sel === '[data-directory-open="settings"]') ? {} : null,
        dispatchEvent: (event: FakeKeyboardEvent) => { heard.push(event.init); return true; },
        hasFocus: () => false,
      },
    };
    ctx.parent = workbench ? ctx.window : { document: ctx.document, postMessage: () => {} };
    runInNewContext(bundled, ctx);
    const api = ctx.frameNavMod as {
      normalizeChildShortcut(key: Partial<KeyboardEvent>, mac?: boolean): string;
      pageNavigation(scope: unknown, port: unknown, side: boolean): { shortcuts: string[]; receive(message: { type: "shortcut"; keys: string }): void };
      childNavigation(port: unknown, scope: unknown, config: { shortcuts: string[]; side: boolean }, itemTab: () => undefined): void;
    };
    const scope = { visible: true, own: () => {},
      listen: (_target: unknown, type: string, fn: (e: unknown) => void) => { (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn); } };
    const sent: unknown[] = [];
    const page = api.pageNavigation(scope, { postMessage: () => {} }, false);
    // The port between the frame and its page: what the frame sends is what the page receives.
    api.childNavigation({ postMessage: (message: { type: "shortcut"; keys: string }) => { sent.push(message); page.receive(message); } }, scope,
      { shortcuts: page.shortcuts, side: false }, () => undefined);
    const press = (init: Record<string, unknown>) => {
      let prevented = false;
      const event = { isTrusted: true, repeat: false, isComposing: false, defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false,
        target: new FakeElement(), preventDefault: () => { prevented = true; }, ...init };
      for (const fn of listeners.get("keydown") ?? []) fn(event);
      return prevented;
    };
    return { api, page, sent, heard, press };
  };

  const workbench = documentOf(true);
  // Option+[ types “ and Option+L types ¬ on a Mac: the chord is read from the key's place.
  assert.equal(workbench.api.normalizeChildShortcut({ key: "“", code: "BracketLeft", metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, true), "Alt+BracketLeft");
  assert.equal(workbench.api.normalizeChildShortcut({ key: "¬", code: "KeyL", metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, true), "Alt+L");
  assert.equal(workbench.api.normalizeChildShortcut({ key: "[", code: "BracketLeft", metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, false), "Alt+BracketLeft");
  // ⌘1…⌘9 and ⌘, are read from the key's place too, so a layout that types something else there still has them.
  assert.equal(workbench.api.normalizeChildShortcut({ key: "&", code: "Digit1", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }, false), "Mod+Digit1");
  assert.equal(workbench.api.normalizeChildShortcut({ key: ",", code: "Comma", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true), "Mod+Comma");
  assert.equal(workbench.api.normalizeChildShortcut({ key: "w", code: "KeyW", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true), "Mod+W");
  for (const chord of ["Alt+BracketLeft", "Alt+L", "Mod+W", "Mod+Digit1", "Mod+Digit9", "Mod+Comma"]) assert.ok(workbench.page.shortcuts.includes(chord), chord);

  // Refused: key events a script made in the frame are not handed up and reach no shell handler, whatever the chord.
  for (const init of [
    { key: "“", code: "BracketLeft", altKey: true },
    { key: "¬", code: "KeyL", altKey: true },
    { key: "w", code: "KeyW", metaKey: true, altKey: false },
    { key: "3", code: "Digit3", metaKey: true, altKey: false },
    { key: ",", code: "Comma", metaKey: true, altKey: false },
    { key: "[", code: "BracketLeft", metaKey: true, altKey: false },
    { key: "Escape", code: "Escape", altKey: false },
  ]) assert.equal(workbench.press({ ...init, isTrusted: false }), false, `a synthetic ${init.code} is left to the frame`);
  assert.deepEqual(workbench.sent, [], "no synthetic key crosses the port");
  assert.deepEqual(workbench.heard, [] as KeyboardEventInit[], "no synthetic key reaches the shell's handlers");

  // Pressed, they are dispatched in the workbench page as the keys its mainline switcher, work bar, tab strip and settings entry
  // listen for (⌘W by the letter, ⌘1…⌘9 by the key's place, ⌘, by the comma).
  assert.equal(workbench.press({ key: "“", code: "BracketLeft", altKey: true }), true);
  assert.equal(workbench.press({ key: "¬", code: "KeyL", altKey: true }), true);
  assert.equal(workbench.press({ key: "w", code: "KeyW", metaKey: true, altKey: false }), true);
  assert.equal(workbench.press({ key: "3", code: "Digit3", metaKey: true, altKey: false }), true);
  assert.equal(workbench.press({ key: ",", code: "Comma", metaKey: true, altKey: false }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(workbench.sent)).map((message: { keys: string }) => message.keys), ["Alt+BracketLeft", "Alt+L", "Mod+W", "Mod+Digit3", "Mod+Comma"]);
  assert.deepEqual(workbench.heard.map(init => [init.key, init.code, init.altKey, init.metaKey, init.ctrlKey]), [
    ["[", "BracketLeft", true, false, false], ["L", "KeyL", true, false, false], ["W", "KeyW", false, true, false],
    ["3", "Digit3", false, true, false], [",", "Comma", false, true, false],
  ]);

  // A field keeps ⌥[ (it types a character there, as in the shell's own fields) and hands up ⌥L; a terminal keeps both.
  assert.equal(workbench.press({ key: "“", code: "BracketLeft", altKey: true, target: new FakeElement("field") }), false);
  assert.equal(workbench.press({ key: "¬", code: "KeyL", altKey: true, target: new FakeElement("field") }), true);
  assert.equal(workbench.press({ key: "“", code: "BracketLeft", altKey: true, target: new FakeElement("terminal") }), false);
  assert.equal(workbench.press({ key: "¬", code: "KeyL", altKey: true, target: new FakeElement("terminal") }), false);
  // A terminal keeps ⌘W (Ctrl+W deletes a word there), the digit chords and ⌘,; a field hands them up, as the shell's own fields do.
  for (const init of [{ key: "w", code: "KeyW" }, { key: "1", code: "Digit1" }, { key: ",", code: "Comma" }]) {
    assert.equal(workbench.press({ ...init, metaKey: true, altKey: false, target: new FakeElement("terminal") }), false, `a terminal keeps ${init.code}`);
  }
  assert.equal(workbench.press({ key: "w", code: "KeyW", metaKey: true, altKey: false, target: new FakeElement("field") }), true);
  assert.equal(workbench.heard.length, 7);

  // A side view's page draws none of them: it does not take the chords, so they stay with the plugin.
  const sideView = documentOf(false);
  for (const chord of ["Alt+BracketLeft", "Alt+L", "Mod+W", "Mod+Digit1", "Mod+Comma"]) assert.ok(!sideView.page.shortcuts.includes(chord), chord);
  assert.equal(sideView.press({ key: "¬", code: "KeyL", altKey: true }), false);
  assert.equal(sideView.press({ key: "w", code: "KeyW", metaKey: true, altKey: false }), false);
  assert.deepEqual(sideView.sent, []);
});

test("102-1 frame head takes only declared styles, including when page data contains leading links", () => {
  const origin = "http://127.0.0.1:4173";
  const id = builtinPluginUuid("feed"), page = `/projects/p/plugins/${id}`;
  const stylesheet = (owner: string) => {
    const css = releasePage(owner).style;
    assert.ok(css, owner + " ships client.css");
    const version = createHash("sha256").update(css).digest("hex");
    return `${origin}/projects/p/plugins/${owner}/client.css?v=${version}&k=${codeStyleKey(owner, version)}`;
  };
  const input = `<link rel="stylesheet" crossorigin="anonymous" href="${stylesheet(builtinPluginUuid("coding"))}">`
    + `<link rel="stylesheet" href="/assets/molis-work-plugins/${builtinPluginUuid("coding")}.css">`
    + '<link title="a>b" rel="stylesheet" href="/assets/molis-work-plugins/quoted.css">'
    + '<link title=\'rel="stylesheet" href="/assets/spoof.css"\' rel="icon" href="/favicon.ico">'
    + '<link rel="stylesheet" href="https://evil.invalid/assets/x.css">'
    + '<link rel="stylesheet" href="/api/other.css">'
    + '<link data-rel="stylesheet" data-href="/assets/fake.css" rel="stylesheet" href="https://evil.invalid/b.css">'
    + '<link rel="stylesheet" href="http://user:pass@127.0.0.1:4173/assets/cred.css">'
    + '<main><textarea><link rel="stylesheet" href="/assets/in-body.css"></textarea></main>';
  const source = renderPluginFrameSurface({ id, title: "Page", installed: { owner: id, page } }, { initial: { data: { input } } });
  const style = stylesheet(id);
  const doc = frameDocumentFor(source, id, [], style);
  assert.ok(doc.includes(`<link rel="stylesheet" crossorigin="anonymous" href="${style.replaceAll("&", "&amp;")}">`));
  assert.ok(!doc.includes(`/assets/molis-work-plugins/${id}.css`), "the shell has no sheet for the package");
  assert.ok(!frameDocumentFor(source, id).includes("/client.css"), "page data cannot supply a missing stylesheet");
  assert.ok(!doc.includes(builtinPluginUuid("coding")), "a different owner's sheet in a string cannot be loaded");
  for (const name of ["quoted", "spoof", "x", "other", "fake", "b", "cred", "in-body"]) {
    assert.ok(!doc.includes("/" + name + ".css"), `${name} did not enter head or body`);
  }
  assert.ok(!doc.includes("evil.invalid") && !doc.includes("user:pass@"));
  assert.ok(doc.includes(`<section data-ui-client-root data-work-surface="${id}" class="desktop-work-surface plugin-stage-shell"></section>`));
  const carrier = /data-plugin-initial>(.*?)<\/script>/su.exec(source);
  assert.equal(JSON.parse(carrier![1]!).initial.data.input, input, "no link or textarea text is rewritten");
});

/** Minimal DOM stub for deterministic unit testing of design-system & plugin-frame browser primitives (91-0b). */
function createMiniDom() {
  type Listener = (event: Record<string, unknown>) => void;
  class MiniNode {
    tagName: string;
    nodeType = 1;
    className = "";
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    attributes = new Map<string, string>();
    children: Array<MiniNode | { nodeType: number; textContent: string; childNodes: unknown[]; parentNode: MiniNode | null; remove(): void }> = [];
    parentNode: MiniNode | null = null;
    hidden = false;
    disabled = false;
    required = false;
    readOnly = false;
    checked = false;
    type = "";
    value = "";
    id = "";
    content?: MiniNode;
    #text = "";
    #listeners = new Map<string, { fn: Listener; once?: boolean }[]>();
    #classes = new Set<string>();
    animated: { frames: unknown; options: Record<string, unknown> }[] = [];
    scrolled: unknown[] = [];
    scrollTop = 0;
    scrollHeight = 400;
    clientHeight = 100;
    focused = false;
    modalOpen = false;
    classList = {
      add: (...names: string[]) => { for (const n of names) this.#classes.add(n); this.className = [...this.#classes].join(" "); },
      remove: (...names: string[]) => { for (const n of names) this.#classes.delete(n); this.className = [...this.#classes].join(" "); },
      toggle: (name: string, force?: boolean) => { const on = force ?? !this.#classes.has(name); if (on) this.#classes.add(name); else this.#classes.delete(name); this.className = [...this.#classes].join(" "); return on; },
      contains: (name: string) => this.#classes.has(name) || this.className.split(/\s+/).includes(name),
    };
    constructor(tag = "div") { this.tagName = tag.toUpperCase(); }
    get isConnected() { return true; }
    get childNodes() { return this.children; }
    get parentElement() { return this.parentNode; }
    get textContent() { return this.#text || this.children.map(c => c.textContent).join(""); }
    set textContent(v: string) { this.#text = v; this.children = []; }
    get outerHTML() { return `<${this.tagName.toLowerCase()}>${this.textContent}</${this.tagName.toLowerCase()}>`; }
    cloneNode() { return new MiniNode(this.tagName); }
    setAttribute(k: string, v: string) {
      this.attributes.set(k, v);
      if (k === "class") this.className = v;
      if (k.startsWith("data-")) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        this.dataset[key] = v;
      }
    }
    getAttribute(k: string) { return this.attributes.get(k) ?? null; }
    hasAttribute(k: string) {
      if (this.attributes.has(k)) return true;
      if (k.startsWith("data-")) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        return key in this.dataset;
      }
      return false;
    }
    removeAttribute(k: string) {
      this.attributes.delete(k);
      if (k.startsWith("data-")) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        delete this.dataset[key];
      }
    }
    append(...nodes: MiniNode[]) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } }
    appendChild<T extends MiniNode | { nodeType: number; textContent: string; childNodes: unknown[]; parentNode: MiniNode | null; remove(): void }>(n: T): T { n.parentNode = this; this.children.push(n); return n; }
    prepend(...nodes: MiniNode[]) { for (const n of [...nodes].reverse()) { n.parentNode = this; this.children.unshift(n); } }
    insertBefore(n: MiniNode, ref: MiniNode) { const i = this.children.indexOf(ref); n.parentNode = this; if (i >= 0) this.children.splice(i, 0, n); else this.children.push(n); }
    before(...nodes: MiniNode[]) { if (!this.parentNode) return; for (const n of nodes) this.parentNode.insertBefore(n, this); }
    replaceChildren(...nodes: MiniNode[]) { this.children = []; this.#text = ""; this.append(...nodes); }
    remove() { if (!this.parentNode) return; this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; }
    contains(target: unknown): boolean { return target === this || this.children.some(c => c instanceof MiniNode && c.contains(target)); }
    focus() { this.focused = true; }
    blur() { this.focused = false; }
    select() {}
    showModal() { this.modalOpen = true; }
    close() { this.modalOpen = false; }
    normalize() {}
    getAnimations() { return []; }
    getBoundingClientRect() { return { left: 0, top: this.children.length * 10, width: 200, height: Math.max(40, this.children.length * 40) }; }
    animate(frames: unknown, options: Record<string, unknown>) { this.animated.push({ frames, options }); return { cancel() {} }; }
    scrollTo(opts: unknown) { this.scrolled.push(opts); }
    addEventListener(type: string, fn: Listener, opts?: { once?: boolean }) {
      const list = this.#listeners.get(type) ?? [];
      list.push({ fn, once: opts?.once });
      this.#listeners.set(type, list);
    }
    removeEventListener(type: string, fn: Listener) {
      const list = this.#listeners.get(type);
      if (list) this.#listeners.set(type, list.filter(item => item.fn !== fn));
    }
    dispatchEvent(event: Record<string, unknown>) {
      const type = String(event.type);
      const list = [...(this.#listeners.get(type) ?? [])];
      for (const item of list) {
        if (item.once) this.removeEventListener(type, item.fn);
        item.fn(event);
      }
      return !event.defaultPrevented;
    }
    matches(selector: string): boolean {
      return selector.split(",").map(s => s.trim()).some(part => {
        if (part.startsWith(".")) return this.classList.contains(part.slice(1));
        if (part.startsWith("[") && part.endsWith("]")) {
          const inner = part.slice(1, -1);
          const eq = inner.indexOf("=");
          if (eq < 0) return this.hasAttribute(inner);
          const val = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
          return this.getAttribute(inner.slice(0, eq)) === val;
        }
        const tagMatch = /^([a-z]+)(?:\[type="([^"]+)"\])?(?:\[([^\]]+)\])?$/i.exec(part);
        if (tagMatch) {
          if (this.tagName !== tagMatch[1]!.toUpperCase()) return false;
          if (tagMatch[2] && this.type !== tagMatch[2]) return false;
          if (tagMatch[3] && !this.hasAttribute(tagMatch[3])) return false;
          return true;
        }
        return this.tagName === part.toUpperCase();
      });
    }
    closest(selector: string): MiniNode | null {
      let cur: MiniNode | null = this;
      while (cur) { if (cur.matches(selector)) return cur; cur = cur.parentNode; }
      return null;
    }
    querySelectorAll(selector: string): MiniNode[] {
      const found: MiniNode[] = [];
      const walk = (n: MiniNode) => {
        for (const c of n.children) {
          if (!(c instanceof MiniNode)) continue;
          if (selector.startsWith(":scope > ")) {
            const sub = selector.slice(":scope > ".length).replace(/:first-of-type$/, "");
            if (n === this && c.matches(sub)) found.push(c);
          } else {
            if (c.matches(selector)) found.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return found;
    }
    querySelector(selector: string): MiniNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  }
  const documentElement = new MiniNode("html");
  const body = new MiniNode("body");
  const docListeners = new Map<string, Listener[]>();
  const document = {
    readyState: "complete",
    documentElement,
    body,
    activeElement: null as MiniNode | null,
    createElement: (tag: string) => new MiniNode(tag),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: (type: string, fn: Listener) => { const l = docListeners.get(type) ?? []; l.push(fn); docListeners.set(type, l); },
    dispatch: (type: string, event: Record<string, unknown>) => { for (const fn of docListeners.get(type) ?? []) fn(event); },
  };
  return { MiniNode, document, documentElement, body };
}

test("91-0b molisReflow parses both .25s and 250ms duration tokens accurately for FLIP and height animations", () => {
  // One reading for every script that animates (the SDK's `motionDuration`): a plugin frame's minified sheet spells 250ms as `.25s`.
  assert.deepEqual([".25s", "250ms", " 0.42S ", "250", "", "0s", "soon"].map(raw => durationMs(raw, 7)), [250, 250, 420, 250, 7, 7, 7]);
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../packages/design-system/src/browser/reflow.ts", import.meta.url))],
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const runCase = (durToken: string) => {
    const { MiniNode, document } = createMiniDom();
    const list = new MiniNode("div");
    const first = new MiniNode("div");
    list.append(first);
    const win: Record<string, unknown> = {
      document,
      matchMedia: () => ({ matches: false }),
      getComputedStyle: () => ({ getPropertyValue: (name: string) => (name === "--dur-move" ? durToken : "cubic-bezier(.22, 1, .36, 1)") }),
    };
    win.window = win;
    runInNewContext(bundled, win);
    const second = new MiniNode("div");
    (win.molisReflow as (el: unknown, fn: () => void) => void)(list, () => { list.append(second); });
    return { boxDur: list.animated[0]?.options.duration, childDur: second.animated[0]?.options.duration };
  };
  assert.deepEqual(runCase(".25s"), { boxDur: 250, childDur: 250 }, "compressed .25s must resolve to 250ms, not 0.25ms");
  assert.deepEqual(runCase("0.42s"), { boxDur: 420, childDur: 420 });
  assert.deepEqual(runCase("250ms"), { boxDur: 250, childDur: 250 });
  assert.deepEqual(runCase("-10ms"), { boxDur: 250, childDur: 250 });
  assert.deepEqual(runCase(""), { boxDur: 250, childDur: 250 });
});

test("91-0b feedback runtime covers molisBusy Esc/icon swap, molisToast alert/undo/hover-pause, autosave, optimisticToggle lock, and date clear", async () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../packages/design-system/src/browser/feedback.ts", import.meta.url))],
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const { MiniNode, document, body } = createMiniDom();
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimer = 1;
  const win: Record<string, unknown> = {
    document,
    Node: MiniNode,
    HTMLInputElement: MiniNode,
    HTMLElement: MiniNode,
    Event: class { type: string; bubbles: boolean; defaultPrevented = false; constructor(t: string, init?: { bubbles?: boolean }) { this.type = t; this.bubbles = Boolean(init?.bubbles); } preventDefault() { this.defaultPrevented = true; } },
    t: { text: (k: string) => ({ "common.control.undo": "撤销", "common.control.clear": "清除", "common.confirm-box.action-failed": "操作失败" }[k] ?? k) },
    setTimeout: (fn: () => void, ms: number) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
    Date,
  };
  win.window = win;
  win.globalThis = win;
  runInNewContext(bundled, win);

  // 1. molisBusy: blocks dialog Esc, swaps leading SVG after delayMs, rejects concurrent calls, restores on settle
  const dialog = new MiniNode("dialog");
  const btn = new MiniNode("button");
  const svg = new MiniNode("svg");
  svg.style.display = "";
  btn.append(svg);
  dialog.append(btn);
  body.append(dialog);
  let releaseBusy!: () => void;
  const busyPromise = (win.molisBusy as (b: unknown, w: () => Promise<string>, o?: { delayMs?: number }) => Promise<string>)(
    btn,
    () => new Promise(resolve => { releaseBusy = () => resolve("ok"); }),
    { delayMs: 250 },
  );
  await assert.rejects(() => (win.molisBusy as (b: unknown, w: () => Promise<string>) => Promise<string>)(btn, async () => "dup"), /already in progress/);
  const escWhileBusy = { type: "cancel", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  dialog.dispatchEvent(escWhileBusy);
  assert.equal(escWhileBusy.defaultPrevented, true, "molisBusy blocks dialog cancel (Esc) while work is running");
  // Trigger the 250ms timer
  const busyTimer = [...timers.values()][0]!;
  assert.equal(busyTimer.ms, 250);
  busyTimer.fn();
  assert.equal(svg.style.display, "none", "leading svg hidden while spinner is shown");
  assert.ok(btn.querySelector(".mw-spinner"), "spinner inserted");
  releaseBusy();
  assert.equal(await busyPromise, "ok");
  assert.equal(svg.style.display, "", "leading svg restored after settle");
  assert.equal(btn.querySelector(".mw-spinner"), null, "spinner removed after settle");
  const escAfterBusy = { type: "cancel", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  dialog.dispatchEvent(escAfterBusy);
  assert.equal(escAfterBusy.defaultPrevented, false, "dialog Esc restored after settle");

  // 2. molisToast: never changes its role (U-S); its words are said by the page's announcer, a failure urgently. Localized Undo, preserves pause when hovered
  let undone = false;
  (win.molisToast as (m: string, o?: Record<string, unknown>) => void)("已删除", { undo: () => { undone = true; } });
  const toastNode = body.querySelector("[data-molis-host-toast]")!;
  assert.equal(toastNode.getAttribute("role"), "status");
  assert.equal(toastNode.querySelector("[data-toast-action]")?.textContent, "撤销");
  toastNode.dispatchEvent({ type: "pointerenter" });
  (win.molisToast as (m: string, o?: Record<string, unknown>) => void)("保存失败", { tone: "error", duration: Number.NaN, action: { label: "重试", onClick: () => {} } });
  assert.equal(toastNode.getAttribute("role"), "status", "a failure does not turn the toast into another kind of region");
  assert.equal(toastNode.querySelector("span")?.getAttribute("aria-hidden"), "true", "the toast's own copy of the words is not read a second time");
  assert.equal(body.querySelector('[data-mw-announce="polite"]')?.textContent, "已删除");
  assert.equal(body.querySelector('[data-mw-announce="assertive"]')?.textContent, "保存失败");
  assert.equal(body.querySelector('[data-mw-announce="assertive"]')?.getAttribute("role"), "alert");
  assert.equal(timers.size, 0, "interactive replacement toast keeps paused state while pointer is inside");
  toastNode.dispatchEvent({ type: "pointerleave" });
  assert.equal(timers.size, 1, "leaving hovered interactive toast resumes countdown");
  // Replacing a keyboard-focused interactive toast with another interactive toast must clear stale focus pause
  // (replaceChildren() removes the focused button without firing focusout) and auto-dismiss when pointer is outside.
  toastNode.dispatchEvent({ type: "focusin" });
  (win.molisToast as (m: string, o?: Record<string, unknown>) => void)("操作失败", { tone: "error", action: { label: "重试", onClick: () => {} } });
  assert.equal(timers.size, 1, "interactive replacement toast clears torn-down focus pause and schedules auto-dismiss");
  // Replacing a hovered/focused interactive toast with a passive (pointer-events: none) toast must reset pause flags and schedule auto-dismiss.
  toastNode.dispatchEvent({ type: "pointerenter" });
  toastNode.dispatchEvent({ type: "focusin" });
  (win.molisToast as (m: string, o?: Record<string, unknown>) => void)("已同步", { tone: "success" });
  assert.equal(timers.size, 1, "passive replacement toast clears stale hover/focus pause flags and auto-dismisses");
  // An expired or replaced undo must neither stay in the tab order nor fire from a late click.
  const showUndo = () => (win.molisToast as (m: string, o?: Record<string, unknown>) => void)("已记录", { undo: () => { undone = true; } });
  showUndo();
  const expired = toastNode.querySelector("[data-toast-action]")!;
  [...timers.values()][0]!.fn();
  assert.equal(toastNode.querySelector("[data-toast-action]"), null);
  expired.dispatchEvent({ type: "click" });
  assert.equal(undone, false);
  showUndo();
  const replaced = toastNode.querySelector("[data-toast-action]")!;
  showUndo();
  replaced.dispatchEvent({ type: "click" });
  assert.equal(undone, false);
  assert.ok(toastNode.classList.contains("is-visible"));
  // Verify undo click triggers callback
  (win.molisToast as (m: string, o?: Record<string, unknown>) => void)("可撤销", { undo: () => { undone = true; } });
  toastNode.querySelector("[data-toast-action]")!.dispatchEvent({ type: "click" });
  assert.equal(undone, true);

  // 3. molisOptimisticToggle: concurrency lock prevents double-click race + rollback on error
  const toggle = new MiniNode("input");
  toggle.type = "checkbox";
  toggle.checked = false;
  let calls = 0;
  let failToggle!: (err: Error) => void;
  const firstToggle = (win.molisOptimisticToggle as (c: unknown, w: (n: boolean) => Promise<void>) => Promise<boolean>)(
    toggle,
    () => { calls += 1; return new Promise((_, reject) => { failToggle = reject; }); },
  );
  assert.equal(toggle.checked, true, "flips optimistically");
  const secondToggle = await (win.molisOptimisticToggle as (c: unknown, w: (n: boolean) => Promise<void>) => Promise<boolean>)(
    toggle,
    async () => { calls += 1; },
  );
  assert.equal(calls, 1, "concurrent click ignored while first toggle is in flight");
  assert.equal(secondToggle, true);
  failToggle(new Error("boom"));
  assert.equal(await firstToggle, false, "rolls back to previous value on error");
  assert.equal(toggle.checked, false);

  // 4. molisEnhanceDateInputs: supports month + clear button
  const form = new MiniNode("form");
  const monthInput = new MiniNode("input");
  monthInput.type = "month";
  monthInput.setAttribute("data-mw-date", "");
  monthInput.value = "2026-11";
  form.append(monthInput);
  body.append(form);
  (win.molisEnhanceDateInputs as (r: unknown) => void)(form);
  const clearBtn = form.querySelector("[data-mw-date-clear-button]")!;
  assert.ok(clearBtn, "month input gets progressive clear button");
  assert.equal(clearBtn.getAttribute("aria-label"), "清除");
  assert.equal(clearBtn.hidden, false);
  clearBtn.dispatchEvent({ type: "click" });
  assert.equal(monthInput.value, "");
  assert.equal(clearBtn.hidden, true);

  // 5. molisAutosave: idle -> dirty -> saving -> saved -> idle, and error -> retry()
  const statusEl = new MiniNode("span");
  const target = new MiniNode("form");
  let shouldFail = true;
  let resolveSave!: () => void;
  const states: string[] = [];
  const auto = (win.molisAutosave as (t: unknown, s: () => Promise<void>, o: Record<string, unknown>) => {
    readonly state: string; markDirty(): void; flush(): Promise<boolean>; retry(): Promise<boolean>; dispose(): void;
  })(target, () => new Promise((resolve, reject) => {
    resolveSave = () => (shouldFail ? reject(new Error("net")) : resolve());
  }), {
    debounceMs: 100, delayMs: 50, savedHoldMs: 500, statusEl,
    labels: { idle: "", dirty: "未保存", saving: "保存中…", saved: "已保存", error: "保存失败" },
    onStateChange: (s: string) => states.push(s),
  });
  assert.equal(auto.state, "idle");
  auto.markDirty();
  assert.equal(auto.state, "dirty");
  const flushFail = auto.flush();
  // Fire delayMs timer so saving state appears
  for (const [, t] of [...timers.entries()]) { if (t.ms === 50) t.fn(); }
  assert.equal(auto.state, "saving");
  resolveSave();
  assert.equal(await flushFail, false);
  assert.equal(auto.state, "error");
  assert.equal(statusEl.textContent, "保存失败");
  shouldFail = false;
  const retryOk = auto.retry();
  resolveSave();
  assert.equal(await retryOk, true);
  assert.equal(auto.state, "saved");
  assert.equal(statusEl.textContent, "已保存");
  auto.dispose();
  assert.deepEqual(states, ["idle", "dirty", "saving", "error", "saved"]);
});

// U-S: the page's one announcer. Frames are run by hand, so what is said before a frame and what the frame writes can both be seen.
function announcerPage(options: { framed?: boolean } = {}) {
  const bundled = buildSync({
    stdin: {
      contents: `import { announce, installAnnouncer } from "./packages/design-system/src/browser/announce.ts"; globalThis.__announcer = { announce, installAnnouncer };`,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "ts",
    },
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const dom = createMiniDom();
  const frames: (() => void)[] = [];
  const win: Record<string, unknown> = {
    document: dom.document,
    t: { text: (k: string) => k },
    requestAnimationFrame: (fn: () => void) => { frames.push(fn); return frames.length; },
  };
  win.window = win;
  win.globalThis = win;
  win.parent = options.framed ? {} : win;
  runInNewContext(bundled, win);
  const api = win.__announcer as { announce(text: string, options?: { urgent?: boolean }): void; installAnnouncer(): void };
  const runFrame = () => { for (const fn of frames.splice(0)) fn(); };
  const said = (kind: "polite" | "assertive") => dom.document.querySelector(`[data-mw-announce="${kind}"]`);
  const messages = () => said("polite")!.querySelectorAll("div").map(line => line.textContent);
  return { ...dom, win, api, runFrame, said, messages, pending: () => frames.length };
}

test("U-S the announcer reads lines said before one frame together, the same line twice, urgent ones in the alert region, and only the latest few", () => {
  const page = announcerPage();
  page.api.installAnnouncer();
  assert.equal(page.said("polite")?.getAttribute("role"), "status", "both regions are there before anything is said");
  assert.equal(page.said("assertive")?.getAttribute("role"), "alert");

  page.api.announce("已复制");
  page.api.announce("已保存");
  assert.equal(page.pending(), 1, "lines said before the next frame wait for one frame");
  page.runFrame();
  assert.deepEqual(page.messages(), ["已复制", "已保存"]);

  page.api.announce("已保存");
  assert.equal(page.said("polite")?.textContent, "", "the region is emptied first, so the same words said again are a change");
  page.runFrame();
  assert.equal(page.said("polite")?.textContent, "已保存");

  page.api.announce("保存失败", { urgent: true });
  page.runFrame();
  assert.equal(page.said("assertive")?.textContent, "保存失败");
  assert.equal(page.said("polite")?.textContent, "已保存", "an urgent line goes to the alert region only");

  // A page in the background has no next frame: only the latest lines wait, and the page brought back reads those.
  const lines = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 条`);
  for (const line of lines) page.api.announce(line);
  assert.equal(page.pending(), 1);
  page.runFrame();
  assert.deepEqual(page.messages(), lines.slice(-3));
});

test("U-S a page that replaced its body gets both regions again, and words waiting for a frame reach the new one", () => {
  const page = announcerPage();
  page.api.installAnnouncer();
  page.api.announce("已删除");
  const old = page.said("polite")!;
  const fresh = new page.MiniNode("body");
  Object.defineProperty(old, "isConnected", { get: () => false });
  Object.assign(page.document, { body: fresh, querySelector: (s: string) => fresh.querySelector(s), querySelectorAll: (s: string) => fresh.querySelectorAll(s) });
  page.api.announce("已恢复");
  page.runFrame();
  assert.deepEqual(page.messages(), ["已删除", "已恢复"], "the waiting words join what the region the page has now says, and neither is lost");
  assert.notEqual(page.said("polite"), old);
  page.api.announce("出错了", { urgent: true });
  page.runFrame();
  assert.equal(page.said("assertive")?.getAttribute("role"), "alert", "the alert region is made again on the new body too");
  assert.equal(page.said("assertive")?.textContent, "出错了");
});

test("U-S a plugin frame makes no regions of its own", () => {
  const page = announcerPage({ framed: true });
  page.api.installAnnouncer();
  assert.equal(page.document.querySelectorAll("[data-mw-announce]").length, 0, "a framed page waits for its host's announcer");
  const host: { text: string; urgent?: boolean }[] = [];
  page.win.molisAnnounce = (text: string, options?: { urgent?: boolean }) => { host.push({ text, ...options }); };
  page.api.announce("已复制", { urgent: true });
  assert.deepEqual(host, [{ text: "已复制", urgent: true }], "once the frame's script hands it over, words go to the host");
  assert.equal(page.document.querySelectorAll("[data-mw-announce]").length, 0);
});

test("91-0b pageDialogs sanitizes malformed UiConfirmOptions without poisoning the dialog queue and falls back on blank labels", async () => {
  const dialogsEntry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/dialogs.ts", import.meta.url));
  const bundled = buildSync({
    stdin: {
      contents: `export { pageDialogs } from ${JSON.stringify(dialogsEntry)}; export { installUiText, t } from "@molis-ai/molis-work-plugin-sdk/ui";`,
      resolveDir: fileURLToPath(new URL("../apps/workbench", import.meta.url)),
      loader: "ts",
    },
    bundle: true, format: "iife", globalName: "frameDialogsMod", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const { document, body } = createMiniDom();
  const ctx: Record<string, unknown> = { document, crypto: { randomUUID: () => "id-1" }, HTMLElement: class {} };
  runInNewContext(bundled, ctx);
  const { pageDialogs, installUiText, t } = ctx.frameDialogsMod as {
    t: typeof globalThis.t;
    installUiText(config: Record<string, unknown>): void;
    pageDialogs(scope: { alive: boolean; visible: boolean; own(fn: () => void): () => void; whenVisible(fn: () => () => void): () => void }, L: (k: string) => string): {
      confirm(msg: unknown): Promise<boolean>;
    };
  };
  installUiText({
    locale: () => "zh",
    intlLocale: () => "zh-CN",
    noContext: () => "default",
    ownerOfPrefix: () => "workbench",
    defaultLocale: () => "zh",
    message: (_o: string, key: string) => ({ "common.control.cancel": "取消", "common.control.confirm": "确定" }[key] ?? null),
  });
  const scope = { alive: true, visible: true, own: () => () => {}, whenVisible: () => () => {} };
  // Match installLanguageText: the frame gets the SDK reader after the dialog module loads.
  ctx.t = t;
  const dialogs = pageDialogs(scope, (k) => k);
  // Malformed inputs must return false without rejecting or wedging subsequent confirms
  assert.equal(await dialogs.confirm(null), false);
  assert.equal(await dialogs.confirm(123), false);
  assert.equal(await dialogs.confirm({}), false);

  const pendingConfirm = dialogs.confirm({ title: "删除项目？", body: "此操作不可撤销", tone: "danger", confirmLabel: "  ", cancelLabel: "" });
  await Promise.resolve();
  const openDialog = body.querySelector("dialog")!;
  assert.ok(openDialog, "subsequent valid confirm still opens after malformed calls");
  assert.equal(openDialog.dataset.tone, "danger");
  const buttons = openDialog.querySelectorAll("button");
  assert.equal(buttons[0]!.textContent, "取消", "blank cancelLabel falls back to localized default");
  assert.equal(buttons[1]!.textContent, "确定", "blank confirmLabel falls back to localized default");
  assert.ok(buttons[1]!.className.includes("mw-btn--danger"));
  const form = openDialog.querySelector("form")!;
  form.dispatchEvent({ type: "submit", isTrusted: true, preventDefault() {} });
  assert.equal(await pendingConfirm, true);
});

test("91-0b scroll-follow toLatest respects data-craft-still and navigator.webdriver", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../packages/design-system/src/browser/scroll-follow.ts", import.meta.url))],
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const { MiniNode, document, documentElement } = createMiniDom();
  const scroller = new MiniNode("div");
  scroller.scrollTop = 0;
  documentElement.setAttribute("data-craft-still", "");
  const win: Record<string, unknown> = {
    document,
    navigator: { webdriver: false },
    matchMedia: () => ({ matches: false }),
    performance: { now: () => 1000 },
    AbortController,
    ResizeObserver: class { observe() {} disconnect() {} },
    addEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    getSelection: () => null,
  };
  win.window = win;
  runInNewContext(bundled, win);
  const follower = (win.molisFollow as (el: unknown) => { toLatest(): void })(scroller);
  follower.toLatest();
  assert.deepEqual(JSON.parse(JSON.stringify(scroller.scrolled[0])), { top: 300, behavior: "instant" }, "data-craft-still forces instant scroll on toLatest(), to the end: 400 of content in a view of 100");
});

test("91-0b molisStreamText pace:true coalesces burst mid-stream updates to one rAF patch and flushes immediately on final", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../packages/design-system/src/browser/stream-text.ts", import.meta.url))],
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const { MiniNode, document } = createMiniDom();
  const frames = new Map<number, () => void>();
  let nextFrame = 1;
  let innerHtmlWrites = 0;
  class MiniText {
    nodeType = 3;
    textContent: string;
    childNodes: unknown[] = [];
    parentNode: InstanceType<typeof MiniNode> | null = null;
    constructor(text: string) { this.textContent = text; }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c: unknown) => c !== this);
      this.parentNode = null;
    }
  }
  const docWithTemplate = {
    ...document,
    createElement: (tag: string) => {
      const node = new MiniNode(tag);
      if (tag === "template") {
        const content = new MiniNode("fragment");
        let raw = "";
        Object.defineProperty(node, "innerHTML", {
          get: () => raw,
          set: (html: string) => {
            innerHtmlWrites += 1;
            raw = html;
            const p = new MiniNode("p");
            const txt = new MiniText(html.replace(/<[^>]+>/g, ""));
            txt.parentNode = p;
            p.children = [txt];
            content.children = [p];
          },
        });
        node.content = content;
      }
      return node;
    },
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  const win: Record<string, unknown> = {
    document: docWithTemplate,
    Element: MiniNode,
    Text: MiniText,
    NodeFilter: { SHOW_TEXT: 4 },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb: () => void) => { const id = nextFrame++; frames.set(id, cb); return id; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
  };
  win.window = win;
  runInNewContext(bundled, win);
  const container = new MiniNode("div");
  const stream = win.molisStreamText as (el: unknown, html: string, opts?: Record<string, unknown>) => { replaced: number };
  stream(container, "<p>a</p>", { reveal: true, pace: true });
  stream(container, "<p>ab</p>", { reveal: true, pace: true });
  stream(container, "<p>abc</p>", { reveal: true, pace: true });
  assert.equal(frames.size, 1, "burst updates share a single scheduled rAF");
  assert.equal(innerHtmlWrites, 0, "DOM is not patched until rAF fires");
  const pendingCallbacks = [...frames.entries()];
  frames.clear();
  for (const [, fn] of pendingCallbacks) fn();
  assert.equal(innerHtmlWrites, 1, "single coalesced patch applied on rAF");
  assert.equal(container.textContent, "abc");
  // Final update cancels any pending paced frame and flushes synchronously
  stream(container, "<p>abcd</p>", { reveal: true, pace: true });
  assert.equal(frames.size, 1);
  stream(container, "<p>done</p>", { reveal: false, pace: true });
  assert.equal(frames.size, 0, "final reveal:false cancels pending paced frame");
  assert.equal(container.textContent, "done");
});

test("91-0b settings nav filter hides non-matching items, collapses empty groups, shows empty state, and resets on Escape", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/settings-view-height.ts", import.meta.url))],
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const { MiniNode, document, body } = createMiniDom();
  const nav = new MiniNode("nav");
  nav.className = "settings-navigation";
  const input = new MiniNode("input");
  input.setAttribute("data-settings-nav-filter", "");
  const list = new MiniNode("div");
  list.className = "settings-nav-body";
  const g1 = new MiniNode("div"); g1.className = "settings-nav-group-label"; g1.textContent = "通用";
  const a1 = new MiniNode("a"); a1.textContent = "界面与语言";
  const g2 = new MiniNode("div"); g2.className = "settings-nav-group-label"; g2.textContent = "连接";
  const a2 = new MiniNode("a"); a2.textContent = "模型与密钥";
  list.append(g1, a1, g2, a2);
  const empty = new MiniNode("p");
  empty.setAttribute("data-settings-nav-empty", "");
  empty.hidden = true;
  nav.append(input, list, empty);
  body.append(nav);
  const ctx: Record<string, unknown> = { document, HTMLInputElement: MiniNode };
  ctx.globalThis = ctx;
  runInNewContext(bundled, ctx);

  input.value = "模型";
  document.dispatch("input", { target: input });
  assert.equal(a1.hidden, true);
  assert.equal(g1.hidden, true, "empty group header hides");
  assert.equal(a2.hidden, false);
  assert.equal(g2.hidden, false);
  assert.equal(empty.hidden, true);

  input.value = "不存在的设置";
  document.dispatch("input", { target: input });
  assert.equal(empty.hidden, false, "empty state shown on 0 matches");

  document.dispatch("keydown", { key: "Escape", target: input, preventDefault() {} });
  assert.equal(input.value, "");
  assert.equal(a1.hidden, false);
  assert.equal(a2.hidden, false);
  assert.equal(empty.hidden, true);
});

test("91-0b sanitizeFrameToastOptions validates tone and rejects non-finite or negative durations while clamping upper bound", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/parent.ts", import.meta.url))],
    bundle: true, format: "iife", globalName: "frameParentMod", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const ctx: Record<string, unknown> = { TextEncoder, TextDecoder };
  runInNewContext(bundled, ctx);
  const { sanitizeFrameToastOptions } = ctx.frameParentMod as {
    sanitizeFrameToastOptions(opt: unknown): unknown;
  };
  const norm = (x: unknown) => JSON.parse(JSON.stringify(sanitizeFrameToastOptions(x)));
  assert.equal(norm(undefined), false);
  assert.equal(norm(true), true);
  assert.equal(norm(["bad"]), null);
  assert.deepEqual(norm({ tone: "error", duration: "long" }), { tone: "error", duration: "long" });
  assert.deepEqual(norm({ tone: "bogus", duration: Number.NaN }), {});
  assert.deepEqual(norm({ tone: "warning", duration: Number.POSITIVE_INFINITY }), { tone: "warning" });
  assert.deepEqual(norm({ tone: "success", duration: -50 }), { tone: "success" });
  assert.deepEqual(norm({ tone: "default", duration: 999_999 }), { tone: "default", duration: 30_000 });
});

test("BL-b112-cleanup a toast's 「撤销」 hands its token back to a live page, and says it can no longer undo once the page was reloaded or closed", t => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/parent.ts", import.meta.url))],
    bundle: true, format: "iife", globalName: "frameParentMod", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const words = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8")) as { messages: Record<string, string> };
  t.after(installTextForTest({ locale: "en", packs: [{ format_version: 1, owner: "workbench", locale: "en", messages: Object.fromEntries(Object.entries(words.messages).filter(([key]) => key.startsWith("workbench.plugin-frame."))) }] }));
  // The bundled page reads the words the way a page does, from its own global.
  const textSlot = Symbol.for("molis.work.ui-text.v1");
  const ctx: Record<PropertyKey, unknown> = { TextEncoder, TextDecoder, [textSlot]: Reflect.get(globalThis, textSlot) };
  runInNewContext(bundled, ctx);
  const { frameUi } = ctx.frameParentMod as { frameUi(...args: unknown[]): void };
  const toasts: { text: string; options: unknown }[] = [], posted: unknown[] = [];
  const host = { showToast: (text: string, options: unknown) => toasts.push({ text, options }) };
  const root = { closest: () => null };
  let closed = false;
  const port = { postMessage: (message: unknown) => { if (closed) throw new Error("closed"); posted.push(message); } };
  const scope = { alive: true };
  frameUi(host, {}, { type: "ui", name: "showToast", args: ["Moved to trash", { undo: "7" }] }, "", undefined, root, () => false, port, scope, () => true);
  const undo = (toasts[0]!.options as { undo?: () => void }).undo!;
  undo();
  assert.deepEqual(posted.map(message => ({ ...message as object })), [{ type: "toast-undo", token: "7" }], "a live page gets its token back");
  assert.equal(toasts.length, 1, "nothing more is said while the page can still undo");
  closed = true;
  undo();
  scope.alive = false;
  undo();
  assert.equal(posted.length, 1);
  assert.equal(toasts.length, 3, "a closed port and a page that is gone each say the undo did not happen");
  for (const said of toasts.slice(1)) {
    assert.equal(said.options, true, "it is said as an error");
    assert.ok(said.text && said.text !== toasts[0]!.text);
  }
});

// The browser tests work out their waits and the heights around a framed area's floor from the fixture's two numbers; read the
// module's own values so the two cannot drift apart.
test("the steady-press fixture's steady time and floor are the framed area's own", () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/framed-area.ts", import.meta.url))],
    bundle: true, format: "iife", globalName: "framedAreaMod", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const ctx: Record<string, unknown> = {};
  runInNewContext(bundled, ctx);
  const { FRAMED_AREA_STEADY_MS, FRAMED_AREA_BODY_LEAST } = ctx.framedAreaMod as { FRAMED_AREA_STEADY_MS: number; FRAMED_AREA_BODY_LEAST: number };
  assert.equal(STEADY_MS, FRAMED_AREA_STEADY_MS);
  assert.equal(BODY_LEAST, FRAMED_AREA_BODY_LEAST);
});

test("X1-03 each session shares one channel without publishing its name and stops delivering after pagehide or close", () => {
  const script = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/shell-event-stream.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "Shell" }).outputFiles[0]!.text;
  const channelNames: string[] = [], locks: string[] = [];
  const followers: Array<{ onmessage?: (message: { data: { id: string; frame: ShellEventFrame } }) => void }> = [];
  function open(session: string, cursor?: string) {
    const win = new EventTarget(), doc = Object.assign(new EventTarget(), { body: { dataset: {} },
      querySelector: (selector: string) => selector.includes("event-cursor") ? { content: cursor } : selector.startsWith("meta") ? { content: "test-proof.account." + session } : undefined });
    class Channel {
      onmessage?: (message: { data: { id: string; frame: ShellEventFrame } }) => void;
      constructor(name: string) { channelNames.push(name); followers.push(this); }
      close() {}
    }
    const subscribe: (reader: { frame(event: ShellEventFrame): void; visible?(): boolean }, fromRenderedPage?: boolean) => { close(): void } =
      runInNewContext(script + "; Shell.subscribeShellEvents", { document: doc, window: win, AbortController, clearTimeout,
        BroadcastChannel: Channel, navigator: { locks: { async request(key: string) { locks.push(key); } } } });
    return { win, subscribe };
  }
  const a = open("a".repeat(32) + "b".repeat(32)), b = open("c".repeat(32) + "d".repeat(32));
  const seen: Array<[string, number]> = [], same = { frame: (event: ShellEventFrame) => seen.push([event.kind, event.seq]) };
  const one = a.subscribe(same), two = a.subscribe({ frame: () => {} }), peer = b.subscribe({ frame: () => {} });
  assert.equal(channelNames.length, 2);
  assert.notEqual(channelNames[0], channelNames[1]);
  assert.equal(new Set(locks).size, 2);
  assert.ok(locks.every(key => !key.includes("test-proof") && !key.includes("b".repeat(32)) && !key.includes("d".repeat(32))));
  const send = (seq: number) => followers[0]!.onmessage!({ data: { id: "host:" + seq, frame: { kind: "attention", partition_id: null, seq } } });
  send(1); a.win.dispatchEvent(new Event("pagehide")); send(2);
  a.win.dispatchEvent(new Event("pageshow")); send(3);
  one.close(); two.close(); send(4); peer.close();
  assert.deepEqual(seen, [["attention", 1], ["reset", 3], ["attention", 3]], "dropped seq 2 during pagehide triggers reset before seq 3; seq 4 after close is dropped");
  // X1-13: a follower may receive its first live frame after the Host that rendered its DOM has restarted.
  const follower = open("c".repeat(64), "00000000-0000-4000-8000-000000000001:40");
  const kinds: string[] = [];
  const follow = follower.subscribe({ frame: event => kinds.push(event.kind) });
  followers.at(-1)!.onmessage?.({ data: { id: "00000000-0000-4000-8000-000000000002:1", frame: { kind: "attention", partition_id: null, seq: 1 } } });
  assert.deepEqual(kinds, ["reset", "attention"]);
  followers.at(-1)!.onmessage?.({ data: { id: "00000000-0000-4000-8000-000000000002:2",
    frame: { kind: "invalidate", plugin_uuid: builtinPluginUuid("feed"), partition_id: "p", topics: ["self"], seq: 2 } } });
  const queued: string[] = [];
  const late = follower.subscribe({ frame: event => queued.push(event.kind) }, true);
  assert.deepEqual(queued, ["reset"], "a page mounted after the gap is told once, whether or not it is shown now");
  late.close(); follow.close();
  // STF-10: a transfer hint is shown and moves no cursor, so a tab that heard one, or missed one, reads nothing again for it.
  const boot = "00000000-0000-4000-8000-000000000003:", shown = open("e".repeat(64), boot + "40"), heard: string[] = [];
  const watch = shown.subscribe({ frame: event => heard.push(event.kind + ":" + event.seq) });
  const relay = (frame: ShellEventFrame, prev: number) => followers.at(-1)!.onmessage?.({ data: { id: boot + frame.seq, frame, prev: boot + prev } as never });
  const place = { kind: "plugin", plugin_id: builtinPluginUuid("feed") } as const;
  relay({ kind: "transfer_hint", partition_id: "p", hint: { from: place, to: place }, seq: 41 }, 40);
  relay({ kind: "attention", partition_id: null, seq: 42 }, 40);
  relay({ kind: "attention", partition_id: null, seq: 44 }, 42);
  assert.deepEqual(heard, ["transfer_hint:41", "attention:42", "attention:44"]);
  watch.close();
});

test("X1-12 a change between server rendering and page subscription reaches the mounted owner", async () => {
  const script = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/shell-event-stream.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "Shell" }).outputFiles[0]!.text;
  const boot = "3f7d8a8c-c685-47a4-8830-558ed41f9f95";
  const doc = Object.assign(new EventTarget(), { body: { dataset: {} },
    querySelector: (selector: string) => selector.includes("event-cursor") ? { content: boot + ":4" } : null });
  const data = { seq: 5, kind: "invalidate", partition_id: "p", plugin_uuid: "owner", topics: ["self"],
    subjects: [{ kind: "note", id: "visible-at-publication" }] };
  const body = new TransformStream<Uint8Array, Uint8Array>(), writer = body.writable.getWriter();
  let resume: string | undefined;
  const subscribe = runInNewContext(script + "; Shell.subscribeShellEvents", { document: doc, window: new EventTarget(),
    AbortController, AbortSignal, TextDecoder, clearTimeout, setTimeout,
    molisWorkRequest: (_path: string, options: { headers: Record<string, string> }) => {
      resume = options.headers["last-event-id"]; return Promise.resolve(new Response(body.readable));
    } });
  const delivered = Promise.withResolvers<void>();
  const appearance = { seq: 6, kind: "platform", partition_id: null, topic: "appearance" };
  const shell = subscribe({ frame(event: ShellEventFrame) { if (event.seq === appearance.seq) delivered.resolve(); } });
  await writer.write(new TextEncoder().encode(`id: ${boot}:5\nevent: invalidate\ndata: ${JSON.stringify(data)}\n\n`));
  await writer.write(new TextEncoder().encode(`id: ${boot}:6\nevent: platform\ndata: ${JSON.stringify(appearance)}\n\n`));
  await delivered.promise;
  assert.equal(resume, boot + ":4");
  const hints: ShellEventFrame[] = [];
  const page = subscribe({ frame(frame: ShellEventFrame) { hints.push(frame); } }, true);
  const { subjects: _subjects, ...expected } = data;
  assert.deepEqual(JSON.parse(JSON.stringify(hints)), [expected, appearance]);
  page.close(); shell.close(); await writer.close();
});

test("X1-12b a single-tab leader whose localStorage cursor moved during SSR replays from atRender without a spurious reset, while a follower still resets", async () => {
  const script = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/shell-event-stream.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "Shell" }).outputFiles[0]!.text;
  const boot = "3f7d8a8c-c685-47a4-8830-558ed41f9f95";
  const makeEnv = (grantsLock: boolean) => {
    const session = "a".repeat(64);
    const key = JSON.stringify(["molis-work-events", session.slice(0, 32), "/api/events"]);
    const storage = new Map<string, string>([[key, `${boot}:28`]]);
    const doc = Object.assign(new EventTarget(), { hidden: false, body: { dataset: {} },
      querySelector: (selector: string) => selector.includes("event-cursor") ? { content: `${boot}:27` }
        : selector.includes("page-session") ? { content: `proof.account.${session}` } : null });
    class Channel { onmessage?: (e: { data: unknown }) => void; postMessage() {} close() {} }
    let resume: string | undefined;
    const body = new TransformStream<Uint8Array, Uint8Array>();
    const subscribe: (reader: { frame(event: ShellEventFrame): void; visible?(): boolean }, fromRenderedPage?: boolean) => { close(): void } =
      runInNewContext(script + "; Shell.subscribeShellEvents", {
        document: doc, window: new EventTarget(), AbortController, AbortSignal, TextDecoder, clearTimeout, setTimeout,
        BroadcastChannel: Channel,
        localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } },
        navigator: { locks: { async request(k: string, opts: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => Promise<void>) {
          assert.ok(!(opts?.ifAvailable && opts?.signal), "Web Locks forbids combining ifAvailable and signal");
          await new Promise<void>(resolve => setImmediate(resolve));
          if (grantsLock) await cb({ name: k, mode: "exclusive" });
          else if (opts?.ifAvailable) await cb(null);
        } } },
        molisWorkRequest: (_path: string, options: { headers: Record<string, string> }) => {
          resume = options.headers["last-event-id"];
          return Promise.resolve(new Response(body.readable));
        },
      });
    return { subscribe, resume: () => resume, closeBody: () => body.writable.close() };
  };
  const leader = makeEnv(true);
  const leaderShell = leader.subscribe({ frame() {} });
  const leaderEarlyFrames: ShellEventFrame[] = [];
  // Even when a rendered view subscribes BEFORE navigator.locks resolves, a leader must not emit a spurious reset.
  const leaderEarlyView = leader.subscribe({ visible: () => true, frame: frame => leaderEarlyFrames.push(frame) }, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  const leaderFrames: ShellEventFrame[] = [];
  const leaderView = leader.subscribe({ visible: () => true, frame: frame => leaderFrames.push(frame) }, true);
  assert.equal(leader.resume(), `${boot}:27`);
  assert.deepEqual(leaderEarlyFrames, [], "early view on leader receives no spurious reset while lock acquisition is pending");
  assert.deepEqual(leaderFrames, [], "leader resumes from atRender without emitting a spurious reset");
  leaderEarlyView.close(); leaderView.close(); leaderShell.close(); await leader.closeBody();

  const follower = makeEnv(false);
  const followerShell = follower.subscribe({ frame() {} });
  const followerEarlyFrames: ShellEventFrame[] = [];
  const followerEarlyView = follower.subscribe({ visible: () => true, frame: frame => followerEarlyFrames.push(frame) }, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  const followerFrames: ShellEventFrame[] = [];
  const followerView = follower.subscribe({ visible: () => true, frame: frame => followerFrames.push(frame) }, true);
  assert.deepEqual(followerEarlyFrames.map(frame => frame.kind), ["reset"], "early view on confirmed follower receives reset once ifAvailable probe sees lock held");
  assert.deepEqual(followerFrames.map(frame => frame.kind), ["reset"], "late view on confirmed follower receives eager reset");
  followerEarlyView.close(); followerView.close(); followerShell.close(); await follower.closeBody();
});

test("X1-04 C-11/D-13 the page port filters by installation, partition, view and originating page, and passes every reset on", () => {
  const script = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/view.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "RefreshPort" }).outputFiles[0]!.text;
  const notice: (frame: ShellEventFrame, grant: PageRefreshScope, plugin: string) => Omit<RefreshEvent, "signal"> | undefined =
    runInNewContext(script + "; RefreshPort.viewRefreshNotice");
  const grant = { origin_page: "mine", activation: "current", partition_id: "personal", view: { view_id: "list" } };
  const frame = { kind: "invalidate" as const, plugin_uuid: "owner", partition_id: "project", topics: ["self" as const], seq: 1 };
  assert.equal(notice(frame, grant, "owner"), undefined);
  assert.equal(notice({ ...frame, partition_id: "personal" }, { ...grant, partition_id: "project" }, "owner"), undefined);
  assert.equal(notice(frame, { ...grant, partition_id: null }, "owner"), undefined);
  const own = { ...frame, partition_id: "personal" };
  assert.equal(notice({ ...own, origin_page: "mine" }, grant, "owner"), undefined);
  assert.equal(notice({ ...own, origin_page: "sibling" }, grant, "owner")?.trigger, "invalidated");
  assert.equal(notice({ ...own, topics: ["view:list"] }, grant, "owner")?.trigger, "invalidated");
  assert.equal(notice({ ...own, topics: ["view:other"] }, grant, "owner"), undefined);
  assert.equal(notice({ ...own, plugin_uuid: "other" }, grant, "owner"), undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(notice({ kind: "reset", seq: 9 }, grant, "owner"))), { trigger: "invalidated" });
});

test("a page hidden when the event stream lost its place reads again once when it is shown", async () => {
  const script = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/view.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "RefreshPort" }).outputFiles[0]!.text;
  const readers = new Set<{ frame(frame: ShellEventFrame): void }>();
  const bus = { readers, rendered: new Set(), start() {}, stop() {}, reconnect() {}, catchUp() {} };
  const session = "s".repeat(32), root = new EventTarget(), life = new AbortController(), checks: string[] = [];
  const window = Object.assign(new EventTarget(), { molisShellStreams: new Map([[JSON.stringify(["molis-work-events", session, "/api/events"]), bus]]) });
  const transport = runInNewContext(script + "; RefreshPort.pageRefreshTransport", { window, AbortController, AbortSignal, CustomEvent, clearInterval, setInterval,
    document: { querySelector: () => ({ content: "a.b." + session }) },
    molisWorkRequest: async (path: string) => { checks.push(path); return {}; } });
  let shown = false;
  const posted: unknown[] = [];
  const scope = { alive: true, signal: life.signal, assertCurrent() {}, own() {}, whenVisible: () => () => {},
    listen(target: EventTarget, type: string, handler: (event: Event) => void) { target.addEventListener(type, handler); return () => target.removeEventListener(type, handler); } };
  const port = transport(root, scope, "owner", { page_id: "page", refresh: { origin_page: "mine", activation: "current", partition_id: "p", view: { view_id: "list" } } },
    (path: string) => path, () => shown, (notice: unknown) => posted.push(notice), () => {}, (error: unknown) => { throw error; });
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 5));
  try {
    port.subscribe(true);
    for (const seq of [300, 301]) for (const reader of readers) reader.frame({ kind: "reset", seq });
    await settle();
    assert.deepEqual(posted, [], "nothing is read while the page is hidden");
    shown = true; port.setVisible(true);
    await settle();
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ trigger: "invalidated" }], "both losses become one read of the whole page");
    assert.ok(checks.length > 0, "the page's authority is checked before it is told to read");
  } finally { port.subscribe(false); life.abort(); }
});

test("SLIM-17 A-12 C-11 S-composer-source-call parent-hosted picker keeps raw lists in parent DOM and returns only the single human-picked ref", async () => {
  const parentScript = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/pickers.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "ComposerSourcePicker" }).outputFiles[0]!.text;
  const childScript = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/composer-child.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "ComposerChild" }).outputFiles[0]!.text;

  // Lightweight trusted-parent DOM fixture for executing the compiled parent overlay directly.
  class FakeElement {
    readonly tagName: string;
    className = "";
    type = "";
    placeholder = "";
    value = "";
    textContent = "";
    readonly style: Record<string, string> = {};
    readonly attrs = new Map<string, string>();
    readonly children: FakeElement[] = [];
    parentNode: FakeElement | null = null;
    private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
    constructor(tagName: string) { this.tagName = tagName.toUpperCase(); }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    removeAttribute(name: string) { this.attrs.delete(name); }
    append(...nodes: FakeElement[]) {
      for (const node of nodes) {
        if (node.parentNode) node.remove();
        node.parentNode = this;
        this.children.push(node);
      }
    }
    replaceChildren(...nodes: FakeElement[]) {
      for (const child of this.children) child.parentNode = null;
      this.children.length = 0;
      this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    contains(target: unknown): boolean {
      if (target === this) return true;
      return this.children.some((child) => child.contains(target));
    }
    addEventListener(name: string, fn: (event: unknown) => void) {
      let set = this.listeners.get(name);
      if (!set) { set = new Set(); this.listeners.set(name, set); }
      set.add(fn);
    }
    removeEventListener(name: string, fn: (event: unknown) => void) { this.listeners.get(name)?.delete(fn); }
    dispatch(name: string, event: Record<string, unknown> = {}) {
      for (const fn of [...(this.listeners.get(name) ?? [])]) fn({ target: this, preventDefault() {}, ...event });
    }
    click() { this.dispatch("click"); }
    focus() {}
    matchesAttr(selector: string): boolean {
      const m = /^\[([^=\]]+)(?:=['"]?([^'"\]]+)['"]?)?\]$/.exec(selector);
      if (!m) return false;
      const [, attr, expected] = m;
      if (expected === undefined) return this.attrs.has(attr!);
      return this.attrs.get(attr!) === expected;
    }
    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const walk = (node: FakeElement) => {
        for (const child of node.children) {
          if (child.matchesAttr(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  }
  const body = new FakeElement("body");
  const docListeners = new Map<string, Set<(event: unknown) => void>>();
  const fakeDocument = {
    body,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: (name: string, fn: (event: unknown) => void) => {
      let set = docListeners.get(name);
      if (!set) { set = new Set(); docListeners.set(name, set); }
      set.add(fn);
    },
    removeEventListener: (name: string, fn: (event: unknown) => void) => { docListeners.get(name)?.delete(fn); },
    dispatch: (name: string, event: Record<string, unknown>) => {
      for (const fn of [...(docListeners.get(name) ?? [])]) fn({ preventDefault() {}, ...event });
    },
  };

  const requests: Array<{ url: string; body: unknown; headers?: Record<string, string> }> = [];
  const parentGlobal: Record<string, unknown> = {
    window: { innerWidth: 1280, innerHeight: 800 },
    t: { text: pageTextForPacks("en", [shippedPagePack("workbench", "en")]) },
    document: fakeDocument,
    setTimeout, clearTimeout,
    AbortController, AbortSignal, DOMException, Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math,
    molisWorkRequest: async (url: string, init: { body?: unknown; headers?: Record<string, string> }) => {
      requests.push({ url, body: init.body, headers: init.headers });
      if (url.endsWith("/api/host/plugin-page-check")) return { ok: true };
      if (url.endsWith("/api/composer/sources")) {
        return {
          sources: [
            { capability_id: "todo.pick", provider_id: "p-todo", provider: "Todo", title: "Tasks" },
            { capability_id: "feed.pick", provider_id: "p-feed", provider: "Feed", title: "Private Feed" },
          ],
        };
      }
      if (url.endsWith("/api/composer/pick")) {
        const q = (init.body as { query?: string })?.query ?? "";
        return {
          items: [
            { title: q ? `Filtered ${q}` : "Item 1", ref: { subject: { kind: "todo", id: "1" }, pin: { mode: "current" } } },
            { title: "Sibling Unpicked Item", ref: { subject: { kind: "todo", id: "2" }, pin: { mode: "current" } } },
          ],
        };
      }
      if (url.endsWith("/api/search/query")) {
        return {
          hits: [
            {
              partition_label: { kind: "project", partition_id: "p", title: "Editorial" }, hit_id: "h1", title: "Private Note", snippet: "TOP_SECRET_SNIPPET_NEVER_LEAK",
              plugin_id: "notes-uuid", plugin_title: "Notes", revision: "rev-1",
              subject: { kind: "note", id: "n-1" }, source: { capability_id: "notes.read", provider_id: "p-notes" },
            },
            {
              partition_label: { kind: "personal", partition_id: "personal" }, hit_id: "h2", title: "Sibling Secret Hit", snippet: "OTHER_SECRET",
              plugin_id: "feed-uuid", plugin_title: "Feed", revision: "rev-2",
              subject: { kind: "feed_item", id: "f-2" }, source: { capability_id: "feed.read", provider_id: "p-feed" },
            },
          ],
        };
      }
      throw new Error("unexpected url " + url);
    },
  };
  parentGlobal.window = parentGlobal; parentGlobal.globalThis = parentGlobal;
  const childGlobal: Record<string, unknown> = {
    window: {}, AbortController, AbortSignal, DOMException, Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean,
  };
  childGlobal.window = childGlobal; childGlobal.globalThis = childGlobal;

  const { pageComposerSourcePicker } = runInNewContext(parentScript + "; ComposerSourcePicker", parentGlobal) as {
    pageComposerSourcePicker: (
      port: MessagePort,
      scope: { alive: boolean; visible: boolean; signal: AbortSignal; assertCurrent(s?: AbortSignal): void; own(fn: () => void): void; whenVisible(fn: () => () => void): void },
      frame: { hidden: boolean; getBoundingClientRect(): { left: number; top: number; width: number; height: number } },
      pack: { plugin_id: string },
      pageId: string,
      route: (p: string) => string,
      visible: () => boolean,
      consumeGesture: (credential?: unknown) => boolean,
      options?: { debounceMs?: number },
    ) => (msg: unknown) => void;
  };
  const { childComposerSourcePicker } = runInNewContext(childScript + "; ComposerChild", childGlobal) as {
    childComposerSourcePicker: (
      port: MessagePort, scope: { alive: boolean; own(fn: () => void): void }, takeCredential: () => string | undefined,
    ) => void;
  };

  const channel = new MessageChannel();
  const parentLife = new AbortController(), parentDisposers: Array<() => void> = [], childDisposers: Array<() => void> = [];
  const hideCallbacks: Array<() => void> = [];
  const childMessages: unknown[] = [];
  let frameVisible = true, nextCredential: string | undefined;
  let gestureChecks = 0;

  const parentHandler = pageComposerSourcePicker(
    channel.port1,
    {
      alive: true, get visible() { return frameVisible; }, signal: parentLife.signal,
      assertCurrent(s) { if (s?.aborted) throw new Error("aborted"); },
      own(fn) { parentDisposers.push(fn); },
      whenVisible(fn) { hideCallbacks.push(fn()); },
    },
    { get hidden() { return !frameVisible; }, getBoundingClientRect: () => ({ left: 20, top: 40, width: 400, height: 300 }) },
    { plugin_id: "frame-own-uuid" },
    "page-1",
    (p) => "/projects/p1" + p,
    () => frameVisible,
    (cred) => { gestureChecks += 1; return typeof cred === "string" && cred.startsWith("gesture-"); },
    { debounceMs: 0 },
  );
  channel.port1.addEventListener("message", (event) => parentHandler(event.data));
  channel.port1.start();
  channel.port2.addEventListener("message", (event) => childMessages.push(event.data));
  childComposerSourcePicker(
    channel.port2,
    { alive: true, own(fn) { childDisposers.push(fn); } },
    () => { const value = nextCredential; nextCredential = undefined; return value; },
  );
  channel.port2.start();

  // Raw HTTP proxy is completely absent from child frame (C-11 / S-composer-source-call item 5).
  assert.equal(childGlobal.molisComposerSources, undefined, "untrusted child frame never gets raw source HTTP proxy");
  const openPicker = childGlobal.molisComposerSourcePicker as (
    request: { mode: "sources" | "mention"; layer: "ai" | "plain"; query?: string; near?: { kind: string; id: string; plugin_id?: string }; labels?: { title?: string } },
    signal?: AbortSignal,
  ) => Promise<{ title: string; from: string; material: Record<string, unknown> } | null>;
  assert.equal(typeof openPicker, "function");

  const tick = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 5)); };

  try {
    // 1. Negative C-11 check: without a user gesture, opening returns null with zero parent HTTP calls and zero overlays.
    const noGesture = await openPicker({ mode: "sources", layer: "ai" });
    assert.equal(noGesture, null);
    assert.equal(requests.length, 0, "zero parent requests without gesture");
    assert.equal(body.querySelector("[data-composer-frame-picker]"), null);

    // 2. Negative C-11 check: even WITH a gesture, raw source lists stay strictly in parent DOM and NEVER cross MessagePort.
    nextCredential = "gesture-1";
    const dismissed = openPicker({ mode: "sources", layer: "plain" });
    await tick();
    const overlay1 = body.querySelector("[data-composer-frame-picker='sources']");
    assert.ok(overlay1, "trusted parent mounted source picker overlay");
    assert.equal(overlay1.querySelectorAll("[data-composer-picker-source]").length, 2, "sources rendered inside parent DOM only");
    assert.equal(childMessages.length, 1, "only the prior null answer crossed to child; raw sources list stayed in parent");
    fakeDocument.dispatch("keydown", { key: "Escape" });
    assert.equal(await dismissed, null, "dismissing parent overlay returns null to child");
    assert.equal(body.querySelector("[data-composer-frame-picker]"), null);

    // 3. Positive SLIM-17 parity: parent overlay picks a source, handles debounced typing WITHOUT consuming extra child gestures,
    //    forces near.plugin_id to pack.plugin_id, re-checks plugin-page-check (C-09), and returns ONLY the single selected ref.
    const gesturesBefore = gestureChecks;
    nextCredential = "gesture-2";
    const sourceQuery = "初始  🔎".repeat(100) + "结尾";
    const pickPromise = openPicker({
      query: sourceQuery,
      mode: "sources",
      layer: "ai",
      near: { kind: "note", id: "n1", plugin_id: "spoofed-foreign-uuid" },
      labels: { title: "<img onerror=alert(1)>" },
    });
    await tick();
    assert.equal(gestureChecks, gesturesBefore + 1, "single gesture consumed on open");
    const overlay2 = body.querySelector("[data-composer-frame-picker='sources']");
    assert.ok(overlay2);
    assert.equal(overlay2.querySelector("img"), null, "SLIM-17: HTML in labels.title is escaped, never rendered as an element");
    assert.equal(overlay2.querySelector("[onerror]"), null, "SLIM-17: inline event handler attributes never reach the DOM");
    overlay2.querySelector("[data-composer-picker-source='0']")!.click();
    await tick();
    // Verify initial pick call forced near.plugin_id to frame-own-uuid (spoofed foreign id stripped).
    const firstPickReq = requests.find((r) => r.url.endsWith("/api/composer/pick"));
    assert.deepEqual(JSON.parse(JSON.stringify(firstPickReq?.body)), {
      layer: "ai", capability_id: "todo.pick", provider_id: "p-todo", query: sourceQuery, limit: 20,
      near: { kind: "note", id: "n1", plugin_id: "frame-own-uuid" },
    });
    // Human types into parent search input with NO fresh child credential (solves gesture exhaustion!).
    assert.equal(nextCredential, undefined);
    const queryInput = overlay2.querySelector("[data-composer-picker-query]")!;
    const longQuery = "原文  📝".repeat(200) + "尾";
    queryInput.value = longQuery;
    queryInput.dispatch("input");
    await tick();
    assert.ok(requests.some(call => call.url.endsWith("/api/composer/pick") && (call.body as { query?: string }).query === longQuery));
    queryInput.value = "alpha";
    queryInput.dispatch("input");
    await tick();
    assert.equal(gestureChecks, gesturesBefore + 1, "typing in parent overlay consumes zero child gestures");
    const pickReqs = requests.filter((r) => r.url.endsWith("/api/composer/pick"));
    assert.deepEqual(pickReqs.map(call => (call.body as { query: string }).query), [sourceQuery, longQuery, "alpha"]);

    // Human explicitly clicks item 0; only that single item crosses MessagePort (sibling never exposed).
    overlay2.querySelector("[data-composer-picker-item='0']")!.click();
    const picked = await pickPromise;
    assert.deepEqual(JSON.parse(JSON.stringify(picked)), {
      title: "Filtered alpha",
      from: "Todo · Tasks",
      material: {
        kind: "material",
        ref: { subject: { kind: "todo", id: "1" }, pin: { mode: "current" } },
        title: "Filtered alpha",
        source: { capability_id: "todo.pick", provider_id: "p-todo" },
      },
    });
    assert.equal(requests.at(-1)?.url, "/projects/p1/api/host/plugin-page-check", "C-09 live page check runs before returning pick");

    // 4. Positive @ mention parity + C-11 zero snippet leak: search hits stay in parent DOM; choosing hit 0 returns MaterialRef without snippet.
    nextCredential = "gesture-3";
    const boundary = "📝".repeat(200);
    const mentionPromise = openPicker({ mode: "mention", layer: "ai", query: boundary + "尾" });
    await tick();
    const overlay3 = body.querySelector("[data-composer-frame-picker='mention']");
    assert.ok(overlay3);
    const mentionInput = overlay3.querySelector("[data-composer-picker-query]")!;
    assert.equal(mentionInput.value, boundary + "尾");
    assert.ok(requests.some(call => call.url.endsWith("/api/search/query") && (call.body as { query?: string }).query === boundary + "尾"));
    mentionInput.value = boundary;
    mentionInput.dispatch("input");
    await tick();
    assert.ok(requests.some(call => call.url.endsWith("/api/search/query") && (call.body as { query?: string }).query === boundary));
    const typedMention = boundary + "本人键入";
    mentionInput.value = typedMention;
    mentionInput.dispatch("input");
    await tick();
    assert.ok(requests.some(call => call.url.endsWith("/api/search/query") && (call.body as { query?: string }).query === typedMention));
    assert.equal(overlay3.querySelectorAll("[data-composer-picker-item]").length, 2);
    assert.deepEqual(overlay3.querySelectorAll("[data-composer-picker-item]").map(button => button.children[1]?.textContent), ["Notes · Editorial", "Feed · Personal Space"]);
    overlay3.querySelector("[data-composer-picker-item='0']")!.click();
    const mentioned = await mentionPromise;
    assert.deepEqual(JSON.parse(JSON.stringify(mentioned)), {
      title: "Private Note",
      from: "Notes",
      material: {
        kind: "material",
        ref: { subject: { kind: "note", id: "n-1" }, pin: { mode: "current", read_revision: "rev-1" } },
        title: "Private Note",
        source: { capability_id: "notes.read", provider_id: "p-notes" },
      },
    });
    assert.equal(mentioned?.material.search, undefined, "private search snippet never crosses MessagePort");

    // Verify across ALL MessagePort messages ever delivered to child: ZERO raw sources, unpicked siblings, or secret snippets leaked.
    const serialized = JSON.stringify(childMessages);
    assert.equal(serialized.includes("Private Feed"), false, "unpicked foreign source never crossed MessagePort");
    assert.equal(serialized.includes("Sibling Unpicked Item"), false, "unpicked sibling item never crossed MessagePort");
    assert.equal(serialized.includes("Sibling Secret Hit"), false, "unpicked search hit never crossed MessagePort");
    assert.equal(serialized.includes("TOP_SECRET_SNIPPET_NEVER_LEAK"), false, "private snippet never crossed MessagePort");

    // 5. C-09 hide closes open overlay immediately with null.
    nextCredential = "gesture-4";
    const hiddenPromise = openPicker({ mode: "sources", layer: "ai" });
    await tick();
    assert.ok(body.querySelector("[data-composer-frame-picker='sources']"));
    frameVisible = false;
    hideCallbacks.forEach((fn) => fn());
    assert.equal(await hiddenPromise, null, "hiding frame dismisses parent overlay with null");
    assert.equal(body.querySelector("[data-composer-frame-picker]"), null);
  } finally {
    parentDisposers.forEach((fn) => fn());
    childDisposers.forEach((fn) => fn());
    channel.port1.close();
    channel.port2.close();
  }
});

test("BL-458 the page reads the declared search sources once for its toolbar and every frame, again after a plugin is turned on or off", async () => {
  const bundled = buildSync({ stdin: { resolveDir: fileURLToPath(new URL("../apps/workbench/src/", import.meta.url)), loader: "ts",
    contents: 'export { subjectSurfaces, surfaceOf } from "./browser/plugin-frame/parent-shell.ts"; export { sharedSurfaces } from "./browser/contextual/api.ts";' },
  bundle: true, write: false, platform: "browser", format: "iife", globalName: "SurfacesMod" }).outputFiles[0]!.text;
  const listeners = new Map<string, Array<() => void>>(), asked: string[] = [];
  let failNext = false;
  const document = { body: { dataset: { projectId: "p1" } }, addEventListener: (type: string, listener: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener]) };
  const molisWorkRequest = async (address: string) => {
    asked.push(address);
    if (failNext) { failNext = false; throw new Error("offline"); }
    return { surfaces: { "todo.items": { kind: "todo", plugin_id: "a" }, "notes.list": { kind: "note", plugin_id: "b" }, "notes.other": { kind: "note", plugin_id: "c" } } };
  };
  const context: Record<string, unknown> = { document, molisWorkRequest };
  runInNewContext(bundled, context);
  const mod = context.SurfacesMod as { subjectSurfaces: (route: (path: string) => string, scope: { assertCurrent(): void }) => Promise<Record<string, string>>; sharedSurfaces(): (address: string) => Promise<unknown> };
  // The toolbar's part of the page makes the reader; the frames take the same one.
  const toolbar = mod.sharedSurfaces();
  const route = (path: string) => "/projects/p1" + path, scope = { assertCurrent() {} };
  const [first, second] = await Promise.all([mod.subjectSurfaces(route, scope), mod.subjectSurfaces(route, scope), toolbar(route("/api/contextual/surfaces"))]);
  assert.deepEqual({ ...first }, { todo: "todo.items" }, "a kind claimed by two surfaces is left out");
  assert.deepEqual(second, first);
  await mod.subjectSurfaces(route, scope);
  assert.equal(asked.length, 1, "three frames and the toolbar on one page ask once");
  for (const listener of listeners.get("molis-work:plugins-changed") ?? []) listener();
  failNext = true;
  assert.deepEqual({ ...await mod.subjectSurfaces(route, scope) }, {}, "a read that failed leaves the sources as text");
  await mod.subjectSurfaces(route, scope);
  assert.equal(asked.length, 3, "a plugin turned on or off is read again, and a failed read is not kept");
  document.body.dataset.projectId = "";
  assert.deepEqual({ ...await mod.subjectSurfaces(route, scope) }, {});
  assert.equal(asked.length, 3, "a page with no project open asks nothing");
  // A conversation of a plugin that takes work opens on that plugin's page, whether or not the plugin says anything of it.
  const surfaceOf = (context.SurfacesMod as { surfaceOf(kind: string, config: object): string | null }).surfaceOf, two = ["6e4b2f90-1a3d-4c58-a7b1-0c9d8e7f6a02", "3d1c7a52-9c0e-4b77-8d6e-5a2f1b9c4e01"];
  const config = { subjectSurfaces: { todo: "todo.items" }, pluginTitles: { [two[0]!]: "Workshop", [two[1]!]: "Desk" } };
  assert.deepEqual([...two.map(takenWorkKind), "todo", "note", takenWorkKind("elsewhere")].map(kind => surfaceOf(kind, config)), [...two, "todo.items", null, null]);
});

test("X1-05 the SDK serializes each handler, merges hidden work and aborts on unsubscribe", async () => {
  const subscriptions: boolean[] = [], calls: import("@molis-ai/molis-work-contracts/platform/refresh").RefreshEvent[] = [];
  const handlers = createRefreshHandlers(new AbortController().signal, value => subscriptions.push(value), error => { throw error; });
  const gate = Promise.withResolvers<void>();
  const stop = handlers.onRefresh(async event => { calls.push(event); await gate.promise; });
  handlers.receive({ trigger: "manual" });
  handlers.setVisible(false);
  for (const id of ["a", "b", "a"]) handlers.receive({ trigger: "invalidated", target: { topics: ["self"], subjects: [{ kind: "note", id }] } });
  gate.resolve(); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  handlers.setVisible(true);
  assert.deepEqual(calls[1]?.target, { topics: ["self"], subjects: [{ kind: "note", id: "a" }, { kind: "note", id: "b" }] });
  handlers.setVisible(false);
  handlers.receive({ trigger: "invalidated", target: { topics: ["self"] } }); handlers.receive({ trigger: "manual" });
  await new Promise<void>(resolve => setImmediate(resolve)); handlers.setVisible(true);
  assert.equal(calls[2]?.trigger, "manual"); assert.equal(calls[2]?.target, undefined);
  stop(); assert.equal(calls[0]?.signal.aborted, true); assert.deepEqual(subscriptions, [true, false]);
  handlers.receive({ trigger: "invalidated" }); assert.equal(calls.length, 3);
  handlers.onRefresh(event => { calls.push(event); });
  handlers.revoke();
  handlers.onRefresh(() => assert.fail("a revoked activation cannot subscribe again"));
  handlers.receive({ trigger: "manual" });
  assert.equal(calls.length, 3); assert.deepEqual(subscriptions, [true, false, true, false]);
});

test("X1-10 P1-1 a follower whose first attention read races tab restore paints the current line and then follows only its partition", async () => {
  let surface = "", resume: (() => void) | undefined;
  const doc = Object.assign(new EventTarget(), { hidden: false, body: { dataset: { projectId: "p" } },
    createElement: () => ({ dataset: {} }),
    querySelector: (selector: string) => selector.startsWith("meta") ? { content: "proof.scope.transport" }
      : selector.includes("[aria-current]") && surface ? { dataset: { workSurfaceOpen: surface } } : null });
  type Read = { line: { events: string[]; table: { tasks: []; issues: [] } } };
  const read = (...events: string[]): Read => ({ line: { events, table: { tasks: [], issues: [] } } });
  const pending: Array<ReturnType<typeof Promise.withResolvers<Read>>> = [];
  const paths: string[] = [], drawn: string[][] = [];
  doc.addEventListener("molis-work:attention", event => drawn.push([...(event as CustomEvent).detail.line.events]));
  let channel: { onmessage?(event: { data: unknown }): void } | undefined;
  class Channel { constructor() { channel = this; } onmessage?: (event: { data: unknown }) => void; }
  const start = runInNewContext(browserExport("shell/attention", "mountAttention"), {
    window: new EventTarget(), document: doc, BroadcastChannel: Channel, navigator: { locks: { async request() {} } },
    AbortController, CustomEvent, performance, clearTimeout() {}, setTimeout(fn: () => void) { resume = fn; },
    molisWorkRequest(path: string) { paths.push(path); const reply = Promise.withResolvers<Read>(); pending.push(reply); return reply.promise; },
  });
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  start({ projectId: "p", route: (path: string) => "/projects/p" + path });
  assert.deepEqual(paths, ["/projects/p/api/attention?surface="]);
  surface = builtinPluginUuid("feed");
  pending.shift()!.resolve(read("old")); await settle(); resume?.();
  assert.deepEqual(paths.slice(1), [`/projects/p/api/attention?surface=${builtinPluginUuid("feed")}`]);
  pending.shift()!.resolve(read("feed:done")); await settle(); resume?.();
  const tell = (id: number, partition: string) => channel!.onmessage!({ data: { id: "boot:" + id, frame: { kind: "attention", partition_id: partition, seq: id } } });
  tell(1, "other"); assert.equal(paths.length, 2);
  tell(2, "p"); assert.equal(paths.length, 3);
  pending.shift()!.resolve(read("feed:done", "another:done")); await settle();
  assert.deepEqual(drawn, [["feed:done"], ["feed:done", "another:done"]]);
});

test("B-10 a record asked of a page opens through its handler, or else through its selection, and answers whether it was shown", async () => {
  const bundle = (entry: string, name: string) => buildSync({ entryPoints: [fileURLToPath(new URL(`../apps/workbench/src/browser/plugin-frame/${entry}`, import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: name }).outputFiles[0]!.text;
  type Ask = { type: "open-record"; id: number; request: { id?: string; reason: "search" | "restore" | "link" } };
  const records: (port: { postMessage(message: unknown): void }, scope: { signal: AbortSignal }, select: (detail: { itemId: string; quiet: boolean }) => Promise<boolean>) => {
    onOpenRecord(handler: () => boolean): () => void; receive(message: Ask): void;
  } = runInNewContext(bundle("view.ts", "OpenRecords") + "; OpenRecords.childOpenRecords", { AbortController });
  const posted: unknown[] = [], selected: unknown[] = [];
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const page = records({ postMessage: message => posted.push(message) }, { signal: new AbortController().signal }, async detail => { selected.push(JSON.parse(JSON.stringify(detail))); return true; });
  page.receive({ type: "open-record", id: 1, request: { id: "r1", reason: "restore" } });
  await settle();
  assert.deepEqual(selected, [{ itemId: "r1", quiet: true }], "a page with no handler is given the record as its selection, quietly on a reopen");
  const off = page.onOpenRecord(() => false);
  page.receive({ type: "open-record", id: 2, request: { id: "r2", reason: "link" } });
  await settle();
  assert.equal(selected.length, 1, "a page's own handler answers in place of the selection");
  off();
  page.receive({ type: "open-record", id: 3, request: { id: "r3", reason: "link" } });
  await settle();
  assert.deepEqual(selected.at(-1), { itemId: "r3", quiet: false }, "once the handler is gone the selection answers again");
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: "open-record-result", id: 1, shown: true }, { type: "open-record-result", id: 2, shown: false },
    { type: "open-record-result", id: 3, shown: true }]);

  // The selection: the page's declared row is chosen once it is drawn; a page that takes the selection itself counts once it names the record.
  const observers = new Set<() => void>();
  class Observer { constructor(readonly callback: () => void) {} observe() { observers.add(this.callback); } disconnect() { observers.delete(this.callback); } }
  const rows: Array<{ dataset: Record<string, string>; click(): void }> = [], clicks: string[] = [];
  const attributes = new Map<string, string>();
  const root = Object.assign(new EventTarget(), { getAttribute: (name: string) => attributes.get(name) ?? null, querySelectorAll: () => rows, ownerDocument: new EventTarget() });
  const pageSelection: (root: unknown, scope: unknown, row: { selector: string; idDataset: string }) => (detail: unknown) => Promise<boolean> =
    runInNewContext(bundle("view.ts", "View") + "; View.pageSelection", { MutationObserver: Observer, CustomEvent, queueMicrotask, setTimeout, clearTimeout });
  const listen = (target: EventTarget, name: string, callback: EventListener) => { target.addEventListener(name, callback); return () => target.removeEventListener(name, callback); };
  const select = pageSelection(root, { alive: true, own() {}, listen, signal: new AbortController().signal }, { selector: "[data-row]", idDataset: "rowId" });
  const changed = async () => { await settle(); for (const callback of [...observers]) callback(); await settle(); };
  let answered: boolean | undefined;
  const drawn = select({ itemId: "a" });
  void drawn.then(value => { answered = value; });
  await settle();
  assert.equal(answered, undefined, "no row yet: nothing is answered");
  rows.push({ dataset: { rowId: "a" }, click: () => clicks.push("a") });
  await changed();
  assert.equal(await drawn, true);
  assert.deepEqual(clicks, ["a"]);
  const claim = (event: Event) => event.preventDefault();
  root.addEventListener("molis-work:select-item", claim);
  const taken = select({ itemId: "b" });
  attributes.set("data-assistant-context", JSON.stringify({ object: { id: "b" } }));
  await changed();
  assert.equal(await taken, true, "the page that took the selection names the record");
  assert.deepEqual(clicks, ["a"], "a page that took the selection gets no row click");
  const replaced = select({ itemId: "c" });
  assert.equal(await select({ itemId: null }), true, "a selection without a record answers whether the page took it");
  assert.equal(await replaced, false, "a later selection answers the earlier one: not shown");
  assert.equal(observers.size, 0, "nothing is left watching the page");
});

test("BL-over-frame-room-content-sized the room a page reports leaves out clipping boxes that grow with their content, so a pressed area grows back", () => {
  const bundled = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/over-frame.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "OverFrame" }).outputFiles[0]!.text;
  type Css = Record<string, string>;
  type Box = { parentElement: Box | null; clientHeight: number; offsetHeight: number; css: Css; typed?: Css; computedStyleMap?: () => { get(name: string): string | undefined } };
  const plainCss: Css = { overflowX: "visible", overflowY: "visible", position: "static", top: "auto", bottom: "auto", display: "block", flexDirection: "row",
    flexGrow: "0", alignSelf: "auto", alignItems: "normal", maxHeight: "none", boxSizing: "content-box", paddingTop: "0px", paddingBottom: "0px" };
  const box = (parentElement: Box | null, clientHeight: number, css: Css = {}, typed: Css = {}): Box => {
    const node: Box = { parentElement, clientHeight, offsetHeight: clientHeight, css: { ...plainCss, ...css }, typed: { height: "auto", "flex-basis": "auto", ...typed } };
    node.computedStyleMap = () => ({ get: name => node.typed![name] });
    return node;
  };
  const html = box(null, 0);
  const sandbox: Record<string, unknown> = { document: { documentElement: html }, getComputedStyle: (node: Box) => node.css, innerHeight: 800 };
  runInNewContext(bundled, sandbox);
  type Clip = { left: number; top: number; right: number; bottom: number };
  const { pageRoom, overFrame } = sandbox.OverFrame as {
    pageRoom(element: unknown, clip?: Clip): number;
    overFrame(root: unknown, owner: unknown, holder: unknown, surface: unknown, box: unknown, sized: boolean, clip: Clip): boolean;
  };
  // A full-height column whose list scrolls; in it a card that clips but is as tall as what it holds, and the area in the card.
  const app = box(html, 800, { display: "flex", flexDirection: "column" }, { height: "100%" });
  const list = box(app, 500, { overflowY: "auto", flexGrow: "1" });
  const card = box(list, 200, { overflowX: "hidden", overflowY: "hidden" });
  const area = box(card, 200);
  assert.equal(pageRoom(area), 500, "pressed low, the card that follows the area does not hold it low: the list's height is the room");
  // The slot straddles the bottom of a scroller, then its top. Neither changes its layout height.
  const bounds = { left: 0, top: 0, right: 800, bottom: 800 };
  const parent = Object.assign(box(app, 260, { overflowY: "auto", flexGrow: "1" }), {
    clientTop: 2, clientLeft: 0, getBoundingClientRect: () => ({ left: 0, top: 48 }),
  });
  const clip = { ...bounds };
  assert.equal(pageRoom(box(parent, 200), clip), 260);
  const root = { getBoundingClientRect: () => bounds, clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0 };
  const holder = { style: {} as Css }, surface = { style: {} as Css };
  const place = (y: number, limits = clip) => {
    assert.equal(overFrame(root, { left: 0, top: 0, height: 800, width: 800 }, holder, surface,
      { x: 30, y, width: 700, height: 200 }, true, limits), true);
    return [holder.style.top, holder.style.height, surface.style.top, surface.style.height];
  };
  assert.deepEqual(place(200), ["200px", "110px", "0px", "200px"]);
  assert.deepEqual(place(-10), ["50px", "140px", "-60px", "200px"]);
  assert.deepEqual(place(90), ["90px", "200px", "0px", "200px"]);
  assert.deepEqual(place(-10, { ...bounds, top: -100 }), ["0px", "190px", "-10px", "200px"], "the page cannot enlarge the frame");
  list.clientHeight = 700; sandbox.innerHeight = 900;
  assert.equal(pageRoom(area), 700, "the window grows and the room grows with the list");
  delete card.computedStyleMap;
  assert.equal(pageRoom(area), 200, "a browser without typed computed styles counts every clipping box");
  card.computedStyleMap = () => ({ get: name => card.typed![name] });
  card.typed!.height = "160px"; card.clientHeight = 160;
  assert.equal(pageRoom(area), 160, "a clipping box with its own height counts");
  card.typed!.height = "auto"; Object.assign(card.css, { position: "absolute", top: "0px", bottom: "0px" }); card.clientHeight = 150;
  assert.equal(pageRoom(area), 150, "a clipping box pinned at top and bottom counts");
  Object.assign(card.css, { position: "static", top: "auto", bottom: "auto", maxHeight: "300px", paddingTop: "8px", paddingBottom: "8px" }); card.clientHeight = 120;
  assert.equal(pageRoom(area), 316, "a capped box that grows with its content counts at its cap");
  Object.assign(card.css, { maxHeight: "none" });
  list.css.flexGrow = "0";
  assert.equal(pageRoom(area), 900, "a list neither sized nor stretched grows with its content too: only the window is left");
  list.css.flexGrow = "1"; app.typed!.height = "auto";
  assert.equal(pageRoom(area), 900, "a column whose own height follows its content does not size its items");
});

test("BL-quiet-reopen-overrides-choice a quiet reopen gives way to the person's own choice in the page or in the shell", async () => {
  const bundle = (entry: string, name: string) => buildSync({ entryPoints: [fileURLToPath(new URL(`../apps/workbench/src/browser/plugin-frame/${entry}`, import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: name }).outputFiles[0]!.text;
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

  // In the page: a quiet selection waiting for its row stops at the person's own click or key, or at another selection of the page.
  const observers = new Set<() => void>();
  class Observer { constructor(readonly callback: () => void) {} observe() { observers.add(this.callback); } disconnect() { observers.delete(this.callback); } }
  const rows: Array<{ dataset: Record<string, string>; click(): void }> = [], clicks: string[] = [];
  const input = new Map<string, (event: { isTrusted: boolean }) => void>();
  const ownerDocument = { addEventListener: (name: string, callback: (event: { isTrusted: boolean }) => void) => { input.set(name, callback); } };
  const root = Object.assign(new EventTarget(), { getAttribute: () => null, querySelectorAll: () => rows, ownerDocument });
  const listen = (target: EventTarget, name: string, callback: EventListener) => { target.addEventListener(name, callback); return () => target.removeEventListener(name, callback); };
  const pageSelection: (root: unknown, scope: unknown, row: { selector: string; idDataset: string }) => (detail: unknown, signal?: AbortSignal) => Promise<boolean> =
    runInNewContext(bundle("view.ts", "View") + "; View.pageSelection", { MutationObserver: Observer, CustomEvent, queueMicrotask, setTimeout, clearTimeout });
  const select = pageSelection(root, { alive: true, own() {}, listen, signal: new AbortController().signal }, { selector: "[data-row]", idDataset: "rowId" });
  const drawRow = async (id: string) => {
    rows.push({ dataset: { rowId: id }, click: () => clicks.push(id) });
    await settle(); for (const callback of [...observers]) callback(); await settle();
  };
  for (const name of ["pointerdown", "keydown"]) {
    const reopen = select({ itemId: "old", quiet: true });
    await settle();
    input.get(name)!({ isTrusted: false });
    input.get(name)!({ isTrusted: true });
    assert.equal(await reopen, false, `the person's own ${name} ends a quiet reopen`);
  }
  const reopen = select({ itemId: "old", quiet: true });
  await settle();
  root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: null } }));
  assert.equal(await reopen, false, "the page going back to its list ends a quiet reopen");
  await drawRow("old");
  assert.deepEqual(clicks, [], "a reopen that gave way chooses nothing once its row is drawn");
  const asked = select({ itemId: "new", quiet: false });
  await settle();
  input.get("pointerdown")!({ isTrusted: true });
  await drawRow("new");
  assert.equal(await asked, true, "a record the person asked for still opens through their own clicks");
  const withdrawn = new AbortController();
  const waiting = select({ itemId: "later" }, withdrawn.signal);
  withdrawn.abort();
  assert.equal(await waiting, false, "the shell withdrawing its ask ends the selection");
  await drawRow("later");
  assert.deepEqual(clicks, ["new"]);
  assert.equal(observers.size, 0, "nothing is left watching the page");

  // The page's port: a withdrawn ask stops its selection and answers nothing.
  type Ask = { type: "open-record"; id: number; request: { id?: string; reason: "search" | "restore" | "link" } };
  const records: (port: { postMessage(message: unknown): void }, scope: { signal: AbortSignal }, select: (detail: unknown, signal?: AbortSignal) => Promise<boolean>) => {
    receive(message: Ask): void; cancel(message: { type: "open-record-cancel"; id: number }): void;
  } = runInNewContext(bundle("view.ts", "OpenRecords") + "; OpenRecords.childOpenRecords", { AbortController });
  const answers: unknown[] = [];
  let stopped = false;
  const page = records({ postMessage: message => answers.push(message) }, { signal: new AbortController().signal },
    (_detail, signal) => new Promise(resolve => signal?.addEventListener("abort", () => { stopped = true; resolve(false); })));
  page.receive({ type: "open-record", id: 1, request: { id: "old", reason: "restore" } });
  page.cancel({ type: "open-record-cancel", id: 1 });
  await settle();
  assert.equal(stopped, true, "the waiting selection stops");
  assert.deepEqual(answers, [], "a withdrawn ask is not answered");

  // The shell's side: an ask withdrawn before the page is ready is never handed on; one withdrawn after is withdrawn from the page.
  const shellDocument = new EventTarget();
  const pageOpenRecords: (port: unknown, scope: unknown, root: unknown, pack: unknown, visible: () => boolean, ready: Promise<void>) => (message: unknown) => void =
    runInNewContext(bundle("view.ts", "OpenRecords") + "; OpenRecords.pageOpenRecords", { document: shellDocument });
  const sent: unknown[] = [];
  let open: () => void = () => {};
  const ready = new Promise<void>(resolve => { open = resolve; });
  pageOpenRecords({ postMessage: (message: unknown) => sent.push(message) }, { alive: true, own() {}, listen }, { isConnected: true }, { id: "plugin-a" }, () => true, ready);
  const ask = (id: string) => {
    const replies: boolean[] = [], shell = new AbortController();
    const event = new CustomEvent("molis-work:open-record", { cancelable: true, detail: { surface: "plugin-a", request: { id, reason: "restore" }, signal: shell.signal, reply: (shown: boolean) => replies.push(shown) } });
    shellDocument.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, "the frame claims the ask");
    return { replies, withdraw: () => shell.abort() };
  };
  const early = ask("before-ready");
  early.withdraw();
  open();
  await settle();
  assert.deepEqual(early.replies, [false]);
  assert.deepEqual(plain(sent), [], "an ask withdrawn before the page was ready never reaches it");
  const late = ask("after-ready");
  await settle();
  late.withdraw();
  late.withdraw();
  assert.deepEqual(late.replies, [false], "the shell hears once");
  assert.deepEqual(plain(sent), [{ type: "open-record", id: 2, request: { id: "after-ready", reason: "restore" } }, { type: "open-record-cancel", id: 2 }]);
});

// 决定 91: a plugin page's own report of what is in hand crosses the frame whole, however long: a 100,000-character selection
// reaches the context bar as the page sent it (the bridge copies it as data, nothing more).
test("a plugin frame's focus report with a 100,000-character selection reaches the workbench whole", async () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/navigation.ts", import.meta.url))],
    bundle: true, format: "iife", globalName: "frameContextMod", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  class Custom { constructor(readonly type: string, readonly init: { detail: unknown }) {} }
  const sandbox: Record<string, unknown> = { CustomEvent: Custom, KeyboardEvent: class {}, navigator: { platform: "MacIntel" }, document: { addEventListener() {}, removeEventListener() {} }, window: {} };
  runInNewContext(bundled, sandbox);
  const { frameContext } = sandbox.frameContextMod as { frameContext(...args: unknown[]): (message: unknown) => Promise<void> };
  const reported: unknown[] = [];
  const root = { dispatchEvent: (event: Custom) => { reported.push(JSON.parse(JSON.stringify(event.init.detail))); return true; }, getAttribute: () => null };
  const frame = { getBoundingClientRect: () => ({ left: 25, top: 40, right: 825, bottom: 640, width: 800, height: 600 }) };
  const scope = { alive: true, visible: true, own() {}, listen() { return () => undefined; } };
  const receive = frameContext({ postMessage() {} }, scope, root, frame, "plugin-a", "page-1");
  const selected = "选中的原文".repeat(20_000);
  const focus = { context_id: "c1", activity: "selecting", granularity: "range", object: { kind: "doc", id: "d1" },
    targets: [{ kind: "text_range", text: selected }], screen: { rect: { left: 12, right: 905, top: 90, bottom: 114 } } };
  await receive({ type: "context-report", report: "focus", value: focus });
  assert.equal(reported.length, 1, "the report reaches the workbench");
  const got = reported[0] as { plugin_id: string; targets: Array<{ text: string }>; screen: { rect: unknown } };
  assert.deepEqual(got.screen.rect, { left: 37, right: 825, top: 130, bottom: 154 }, "the selection keeps its height and stays in the frame");
  assert.equal(got.targets[0]!.text, selected, "the whole selection arrives");
  assert.equal(got.plugin_id, "plugin-a", "the plugin is the frame's own, whatever the page says");
});

test("P1-10 a framed page's oversized assistant context and storage writes are kept, and a refused one is answered to the page, never dropped", () => {
  const bundle = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/parent-shell.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "FrameWrites" }).outputFiles[0]!.text;
  const writes: {
    frameAssistantContext(value: string | null, pluginId: string): { context: string | null; refusal?: { type: string; of: string; code: string; message: string } };
    writeFrameStorage(storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem">, prefix: string, message: { type: "storage"; area: "localStorage" | "sessionStorage"; key: string; value: string | null }):
      { type: string; of: string; code: string; message: string; area?: string; key?: string; current?: string | null } | null;
  } = runInNewContext(bundle + "; FrameWrites", {});
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

  const large = JSON.stringify({ object: { id: "doc-1" }, text: "x".repeat(64_000) });
  const kept = writes.frameAssistantContext(large, "plugin-a");
  assert.equal(kept.refusal, undefined, "a large context is the page's to say: no size refusal");
  assert.deepEqual(JSON.parse(kept.context!), { ...JSON.parse(large), plugin_id: "plugin-a" });
  assert.deepEqual(plain(writes.frameAssistantContext(null, "plugin-a")), { context: null }, "a cleared context clears it");
  for (const bad of ["{not json", "[1,2]", "\"text\""]) {
    const answer = plain(writes.frameAssistantContext(bad, "plugin-a"));
    assert.equal(answer.context, null);
    assert.equal(answer.refusal?.type, "frame-refused");
    assert.equal(answer.refusal?.of, "context");
    assert.equal(answer.refusal?.code, "workbench.frame_context_invalid");
  }

  const values = new Map<string, string>();
  let quota = Number.POSITIVE_INFINITY;
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { if (value.length > quota) throw new Error("QuotaExceededError"); values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const longKey = "k".repeat(2_000), bigValue = "v".repeat(2 * 1024 * 1024);
  assert.equal(writes.writeFrameStorage(() => storage, "p:", { type: "storage", area: "localStorage", key: longKey, value: bigValue }), null, "the platform sets no key or value size");
  assert.equal(values.get("p:" + longKey), bigValue);
  quota = 10;
  assert.deepEqual(plain(writes.writeFrameStorage(() => storage, "p:", { type: "storage", area: "localStorage", key: longKey, value: "w".repeat(11) })),
    { type: "frame-refused", of: "storage", code: "workbench.frame_storage_write_failed", message: "QuotaExceededError", area: "localStorage", key: longKey, current: bigValue },
    "a write the browser refuses is answered with what is actually kept");
  assert.equal(writes.writeFrameStorage(() => storage, "p:", { type: "storage", area: "sessionStorage", key: longKey, value: null }), null);
  assert.equal(values.has("p:" + longKey), false);
  const off = plain(writes.writeFrameStorage(() => { throw new Error("SecurityError"); }, "p:", { type: "storage", area: "localStorage", key: "k", value: "v" }));
  assert.equal(off?.code, "workbench.frame_storage_write_failed", "storage turned off is answered too");
  assert.equal(off?.current, null);
});

test("P1-15 shell-event-stream recomputes followerGap on bfcache pageshow and detects follower sequence gaps without false resets on server-filtered skips", async () => {
  const script = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/shell-event-stream.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "Shell",
  }).outputFiles[0]!.text;
  const boot = "3f7d8a8c-c685-47a4-8830-558ed41f9f95";
  const session = "e".repeat(64);
  const key = JSON.stringify(["molis-work-events", session.slice(0, 32), "/api/events"]);
  const storage = new Map<string, string>([[key, `${boot}:10`]]);
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    body: { dataset: {} },
    querySelector: (selector: string) => selector.includes("event-cursor") ? { content: `${boot}:10` }
      : selector.includes("page-session") ? { content: `proof.account.${session}` } : null,
  });
  let channel: { onmessage?: (e: { data: unknown }) => void } | undefined;
  class Channel {
    onmessage?: (e: { data: unknown }) => void;
    constructor() { channel = this; }
    postMessage() {}
    close() {}
  }
  const subscribe: (reader: { frame(event: ShellEventFrame): void; visible?(): boolean }, fromRenderedPage?: boolean) => { close(): void } =
    runInNewContext(script + "; Shell.subscribeShellEvents", {
      document: doc, window: win, AbortController, AbortSignal, clearTimeout, setTimeout,
      BroadcastChannel: Channel,
      localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } },
      navigator: {
        locks: {
          async request(_k: string, opts: { ifAvailable?: boolean }, cb: (lock: unknown) => Promise<void>) {
            await new Promise<void>(resolve => setImmediate(resolve));
            // Another tab holds the leader lock.
            if (opts?.ifAvailable) await cb(null);
          },
        },
      },
    });
  const frames: Array<[string, number]> = [];
  const sub = subscribe({ visible: () => true, frame: event => frames.push([event.kind, event.seq]) });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(frames, [], "no initial gap when cursor matches localStorage");

  // 1. Leader skips seq 11 (e.g. unreadable partition) and sends seq 12 with prev === boot:10: no false reset!
  channel!.onmessage!({ data: { id: `${boot}:12`, prev: `${boot}:10`, frame: { kind: "attention", partition_id: null, seq: 12 } } });
  assert.deepEqual(frames, [["attention", 12]], "matching prev cursor prevents false reset on server-filtered seq skip");

  // 2. Follower enters bfcache (pagehide); while suspended, leader advances localStorage to boot:15.
  win.dispatchEvent(new Event("pagehide"));
  storage.set(key, `${boot}:15`);
  const showEvent = Object.assign(new Event("pageshow"), { persisted: true });
  win.dispatchEvent(showEvent);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(frames, [["attention", 12], ["reset", 15]], "bfcache pageshow recomputes followerGap and emits reset even before any new frame arrives");

  // 3. Subsequent frame matching the updated cursor (prev: boot:15) does not trigger a duplicate reset.
  channel!.onmessage!({ data: { id: `${boot}:16`, prev: `${boot}:15`, frame: { kind: "attention", partition_id: null, seq: 16 } } });
  assert.deepEqual(frames, [["attention", 12], ["reset", 15], ["attention", 16]]);

  // 4. Genuine missed BroadcastChannel frame (prev: boot:17 when follower is at boot:16) emits reset.
  channel!.onmessage!({ data: { id: `${boot}:18`, prev: `${boot}:17`, frame: { kind: "attention", partition_id: null, seq: 18 } } });
  assert.deepEqual(frames, [["attention", 12], ["reset", 15], ["attention", 16], ["reset", 18], ["attention", 18]]);
  sub.close();
});

test("Frame asset list distinguishes an interrupted read from an empty project and keeps other sources", async () => {
  const source = (plugin: string) => ({
    isConnected: true, dataset: { pluginClient: plugin, pluginProducer: plugin, pluginSlot: "workbench.main" },
    querySelector: () => ({ textContent: JSON.stringify({ assets: {} }) }),
  });
  const sources = [source("notes")], reads: string[] = [];
  let offline = false;
  const request = createUiRequest({
    origin: "https://example.invalid", token: () => "", newKey: () => "test", readText: key => key,
    fetch: async input => {
      const path = new URL(input).pathname;
      if (path === "/api/host/plugin-pages") return Response.json({ page_id: "test-page" });
      if (!path.startsWith("/api/stage/")) return Response.json({});
      const producer = path.split("/").at(-1)!;
      reads.push(producer);
      if (producer === "notes" && offline) throw new TypeError("offline");
      const items = producer === "notes" ? [] : [{ kind: producer, id: "one", title: "A", reference: { kind: "message", id: "one" } }];
      return Response.json({ producer, frame_assets: { items } }, { headers: { "content-language": "zh" } });
    },
  }, UI_HOST_CLIENT_CODES);
  const assets: { list(signal: undefined, page: string): Promise<{ title: string }[]> } =
    runInNewContext(browserExport("plugin-frame/frame-assets", "frameAssets"), {
      document: { body: { dataset: {} }, documentElement: { lang: "zh" }, querySelectorAll: () => sources },
      URLSearchParams, molisWorkRequest: request,
    });
  const list = () => assets.list(undefined, "picker");
  assert.equal((await list()).length, 0);
  offline = true;
  await assert.rejects(list(), { code: UI_HOST_CLIENT_CODES.unreachable, status: 0 });
  offline = false;
  assert.equal((await list()).length, 0);
  offline = true;
  sources.push(source("feed"));
  assert.deepEqual(Array.from(await list(), item => item.title), ["A"]);
  assert.deepEqual(reads, ["notes", "notes", "notes", "notes", "feed"]);
});

test("P1-22 composer-source-picker guards IME Enter/Escape, restores focus across frame, labels back button, and localizes fallback copy", async t => {
  const parentScript = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/pickers.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "ComposerSourcePicker",
  }).outputFiles[0]!.text;
  const { MiniNode, body } = createMiniDom();
  const docListeners = new Map<string, Set<(event: Record<string, unknown>) => void>>();
  const fakeDoc = {
    body,
    activeElement: null as unknown,
    createElement: (tag: string) => new MiniNode(tag),
    addEventListener: (name: string, fn: (event: Record<string, unknown>) => void) => {
      let set = docListeners.get(name);
      if (!set) { set = new Set(); docListeners.set(name, set); }
      set.add(fn);
    },
    removeEventListener: (name: string, fn: (event: Record<string, unknown>) => void) => { docListeners.get(name)?.delete(fn); },
    dispatch: (name: string, event: Record<string, unknown>) => {
      for (const fn of [...(docListeners.get(name) ?? [])]) fn({ preventDefault() {}, ...event });
    },
  };
  let failPick = false;
  const delays: Promise<void>[] = [];
  const zhText = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  const parentGlobal: Record<string, unknown> = {
    window: { innerWidth: 1280, innerHeight: 800 },
    t: { text: zhText },
    document: fakeDoc,
    setTimeout, clearTimeout,
    AbortController, AbortSignal, DOMException, Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math,
    molisWorkRequest: async (url: string) => {
      if (delays.length) await delays.shift();
      if (url.endsWith("/api/host/plugin-page-check")) return { ok: true };
      if (url.endsWith("/api/composer/sources")) return { sources: [{ capability_id: "todo.pick", provider_id: "p-todo", provider: "Todo", title: "Tasks" }] };
      if (url.endsWith("/api/composer/pick")) {
        if (failPick) throw new Error("offline");
        return { items: ["Alpha", "Beta"].map((title, index) => ({ title, ref: { subject: { kind: "todo", id: String(index + 1) }, pin: { mode: "current" } } })) };
      }
      throw new Error("unexpected " + url);
    },
  };
  parentGlobal.window = parentGlobal;
  parentGlobal.globalThis = parentGlobal;
  const { pageComposerSourcePicker } = runInNewContext(parentScript + "; ComposerSourcePicker", parentGlobal) as {
    pageComposerSourcePicker: (...args: unknown[]) => (msg: unknown) => void;
  };
  const posted: unknown[] = [];
  let frameFocused = 0, windowFocused = 0;
  const frame = {
    hidden: false,
    isConnected: true,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 400, height: 300 }),
    focus: () => { frameFocused++; },
    contentWindow: { focus: () => { windowFocused++; } },
  };
  fakeDoc.activeElement = frame;
  const disposers: Array<() => void> = [];
  const handler = pageComposerSourcePicker(
    { postMessage: (msg: unknown) => posted.push(msg) },
    { alive: true, visible: true, signal: new AbortController().signal, assertCurrent() {}, own: (fn: () => void) => disposers.push(fn), whenVisible: () => {} },
    frame,
    { plugin_id: "frame-uuid" },
    "page-1",
    (p: string) => "/projects/p1" + p,
    () => true,
    () => true,
    { debounceMs: 0 },
  );
  const tick = async () => { for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setTimeout(resolve, 5)); };
  try {
    // 1. Open WITHOUT custom labels -> localized zh fallbacks & accessible back button label.
    handler({ type: "composer-picker-open", call: 1, mode: "sources", layer: "ai", credential: "g1" });
    await tick();
    const overlay = body.querySelector("[data-composer-frame-picker]");
    assert.ok(overlay);
    assert.equal(overlay.getAttribute("aria-label"), zhText("workbench.picker.add"), "dialog title fallback is localized");
    const sourceBtn = overlay.querySelector("[data-composer-picker-source]");
    assert.ok(sourceBtn);
    sourceBtn.dispatchEvent({ type: "click" });
    await tick();
    const backBtn = overlay.querySelector("[data-composer-picker-back]");
    assert.ok(backBtn);
    assert.equal(backBtn.getAttribute("aria-label"), zhText("common.control.back"), "back button has accessible aria-label");
    assert.equal(backBtn.getAttribute("title"), zhText("common.control.back"));

    // 2. IME composition Enter and Escape are ignored (picker stays open, nothing selected).
    const input = overlay.querySelector("[data-composer-picker-query]")!;
    input.dispatchEvent({ type: "keydown", key: "Enter", isComposing: true, preventDefault() {} });
    input.dispatchEvent({ type: "keydown", key: "Enter", keyCode: 229, preventDefault() {} });
    fakeDoc.dispatch("keydown", { key: "Escape", isComposing: true });
    fakeDoc.dispatch("keydown", { key: "Escape", keyCode: 229 });
    await tick();
    assert.equal(posted.length, 0, "IME Enter/Escape must not select or close picker");
    assert.ok(body.querySelector("[data-composer-frame-picker]"), "picker remains mounted during IME composition");

    // 3. Localized unavailable fallback when pick query fails (no hardcoded English 'Unavailable').
    failPick = true;
    input.value = "err";
    input.dispatchEvent({ type: "input" });
    await tick();
    assert.equal(overlay.querySelector("[role='status']")?.textContent, zhText("common.error.unavailable"));
    failPick = false;

    // 4. Genuine Escape closes picker and restores focus across the frame boundary.
    fakeDoc.dispatch("keydown", { key: "Escape", isComposing: false });
    await tick();
    assert.equal(body.querySelector("[data-composer-frame-picker]"), null);
    assert.equal(frameFocused, 1, "parent restores focus to frame on Escape");
    assert.equal(windowFocused, 1, "parent focuses frame contentWindow on Escape");
    assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), { type: "composer-picker-done", call: 1, picked: null });

    // 5. Clicking outside dismisses without yanking focus back to frame.
    const focusBeforeOutside = frameFocused;
    handler({ type: "composer-picker-open", call: 2, mode: "sources", layer: "ai", credential: "g2" });
    await tick();
    assert.ok(body.querySelector("[data-composer-frame-picker]"));
    fakeDoc.dispatch("pointerdown", { target: body });
    await tick();
    assert.equal(frameFocused, focusBeforeOutside, "outside click does not steal focus back to frame");

    const settled = () => new Promise<void>(resolve => setImmediate(resolve));
    for (const [index, next] of ["choose again", "second reply first", "back", "search", "cancel", "close", "single choice"].entries()) {
      await t.test("a pending selection followed by " + next, async () => {
        const call = index + 3, start = posted.length;
        handler({ type: "composer-picker-open", call, mode: "sources", layer: "ai", credential: "g" + call });
        await settled();
        const picker = body.querySelector("[data-composer-frame-picker]")!;
        picker.querySelector("[data-composer-picker-source]")!.dispatchEvent({ type: "click" });
        await settled();
        const [first, second] = picker.querySelectorAll("[data-composer-picker-item]");
        const original = Promise.withResolvers<void>(), latest = Promise.withResolvers<void>();
        delays.push(original.promise);
        first!.dispatchEvent({ type: "click" });
        if (next === "choose again" || next === "second reply first") {
          delays.push(latest.promise);
          second!.dispatchEvent({ type: "click" });
          if (next === "second reply first") { latest.resolve(); await settled(); }
        } else if (next === "back") picker.querySelector("[data-composer-picker-back]")!.dispatchEvent({ type: "click" });
        else if (next === "search") {
          const field = picker.querySelector("[data-composer-picker-query]")!;
          field.value = "后续输入";
          field.dispatchEvent({ type: "input" });
        } else if (next === "cancel") fakeDoc.dispatch("keydown", { key: "Escape" });
        else if (next === "close") handler({ type: "composer-picker-close", call });
        original.resolve();
        await settled();
        const result = () => (posted.slice(start) as Array<{ picked: { title: string } | null }>).map(reply => reply.picked?.title ?? null);
        if (next === "cancel" || next === "close") return assert.deepEqual(result(), [null]);
        if (next === "second reply first") return assert.deepEqual(result(), ["Beta"]);
        if (next === "single choice") return assert.deepEqual(result(), ["Alpha"]);
        assert.deepEqual(result(), []);
        if (next === "back") assert.ok(picker.querySelector("[data-composer-picker-source]"));
        if (next === "search") assert.equal(picker.querySelector("[data-composer-picker-query]")?.value, "后续输入");
        if (next === "choose again") latest.resolve();
        else if (next === "search") picker.querySelectorAll("[data-composer-picker-item]")[1]!.dispatchEvent({ type: "click" });
        else fakeDoc.dispatch("keydown", { key: "Escape" });
        await settled();
        assert.deepEqual(result(), next === "back" ? [null] : ["Beta"]);
      });
    }
  } finally {
    for (const fn of disposers) fn();
  }
});

test("P2 team-space-switcher uses SDK locale number formatting, platform/loopback URL checks, and survives malformed console URLs", async () => {
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/team-space-switcher.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "TeamSwitcher",
  }).outputFiles[0]!.text;
  const { MiniNode, document, body } = createMiniDom();
  class FakeOption extends MiniNode {
    constructor(readonly label: string, value: string) { super("option"); this.textContent = label; this.value = value; }
  }
  const origCreate = document.createElement;
  document.createElement = (tag: string) => {
    const node = origCreate(tag) as InstanceType<typeof MiniNode> & { open?: boolean; add?: (opt: FakeOption) => void; href?: string; target?: string; rel?: string };
    if (tag === "dialog") {
      node.showModal = () => { node.open = true; node.modalOpen = true; };
      node.close = () => { node.open = false; node.modalOpen = false; node.dispatchEvent({ type: "close" }); };
    }
    if (tag === "select") {
      node.add = (opt: FakeOption) => { node.append(opt); };
    }
    return node;
  };
  const docWithEvents = document as typeof document & { addEventListener?: () => void; hidden?: boolean };
  docWithEvents.addEventListener = () => {};
  docWithEvents.hidden = false;
  const formattedNumbers: number[] = [];
  let statusUrls: { authConsoleUrl: string; billingConsoleUrl: string } = {
    authConsoleUrl: "://malformed-url",
    billingConsoleUrl: "http://localhost:8787/billing",
  };
  const win: Record<string, unknown> = {
    document: docWithEvents,
    addEventListener: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Option: FakeOption,
    URL,
    AbortController,
    t: {
      text: (key: string, args?: Record<string, string>) =>
        key === "workbench.spaces.bytes" ? `${args?.used}/${args?.limit}` : key,
    },
    format: {
      number: (value: number) => {
        formattedNumbers.push(value);
        return `FMT(${value})`;
      },
    },
    molisWorkRequest: async (url: string) => {
      if (url === "/api/spaces?view=teams") {
        return {
          current: { kind: "team", teamId: "team-1" },
          teams: [{ space: { kind: "team", teamId: "team-1" }, name: "Alpha" }],
          unavailable: false,
          seatUnconfirmed: false,
          status: {
            role: "OWNER",
            planCode: "PRO",
            active: true,
            seatAssigned: false,
            readOnly: false,
            usedBytes: 123456,
            limitBytes: 987654,
            creditBalance: 4200,
            authConsoleUrl: statusUrls.authConsoleUrl,
            billingConsoleUrl: statusUrls.billingConsoleUrl,
          },
        };
      }
      return { enabled: false, entries: [] };
    },
  };
  win.window = win;
  win.globalThis = win;
  runInNewContext(bundled, win);
  const { openTeamSpaceSwitcher } = win.TeamSwitcher as { openTeamSpaceSwitcher(select: (id: string | null) => Promise<void>): Promise<void> };
  await openTeamSpaceSwitcher(async () => {});
  const dialog = body.querySelector("dialog");
  assert.ok(dialog);
  assert.deepEqual(formattedNumbers, [123456, 987654, 4200], "usedBytes, limitBytes, and creditBalance use globalThis.format.number");
  const dds = dialog.querySelectorAll("dd").map(el => el.textContent);
  assert.ok(dds.includes("FMT(123456)/FMT(987654)"), `formatted storage bytes present: ${JSON.stringify(dds)}`);
  assert.ok(dds.includes("FMT(4200)"), `formatted credits present: ${JSON.stringify(dds)}`);
  const links = dialog.querySelectorAll("a") as Array<InstanceType<typeof MiniNode> & { href?: string }>;
  assert.deepEqual(links.map(a => a.href), ["http://localhost:8787/billing"], "malformed URL skipped safely and localhost loopback URL accepted via platform/loopback");
  assert.ok(dialog.querySelectorAll("button").some(btn => btn.textContent === "workbench.spaces.switch"), "apply button rendered despite malformed authConsoleUrl");
  dialog.close();

  // Also verify non-loopback HTTP and javascript: URLs are rejected while https: and [::1] loopback are accepted.
  statusUrls = { authConsoleUrl: "http://127.0.0.2:8787/evil", billingConsoleUrl: "javascript:alert(1)" };
  await openTeamSpaceSwitcher(async () => {});
  const dialog2 = body.querySelector("dialog")!;
  assert.deepEqual((dialog2.querySelectorAll("a") as Array<InstanceType<typeof MiniNode> & { href?: string }>).map(a => a.href), []);
  dialog2.close();

  statusUrls = { authConsoleUrl: "https://auth.example.com/console", billingConsoleUrl: "http://[::1]:8787/billing" };
  await openTeamSpaceSwitcher(async () => {});
  const dialog3 = body.querySelector("dialog")!;
  assert.deepEqual(
    (dialog3.querySelectorAll("a") as Array<InstanceType<typeof MiniNode> & { href?: string }>).map(a => a.href),
    ["https://auth.example.com/console", "http://[::1]:8787/billing"],
  );
  dialog3.close();
});

test("plugin-frame child marks failure toasts with data-mw-state=failed and preserves onRefresh callId and recovery", async () => {
  const entry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/child.ts", import.meta.url));
  const bundled = buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "ChildMod",
  }).outputFiles[0]!.text;

  let docRef: EventTarget;
  class FakeEl extends EventTarget {
    tagName: string;
    className = "";
    hidden = false;
    inert = false;
    isConnected = true;
    get ownerDocument() { return docRef; }
    attrs: Record<string, string> = {};
    dataset: Record<string, string> = {};
    style: Record<string, string> & { setProperty(k: string, v: string): void } = Object.assign({} as Record<string, string>, {
      setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v; },
    });
    children: FakeEl[] = [];
    parentElement: FakeEl | null = null;
    own = "";
    classList = {
      classes: new Set<string>(),
      add(...c: string[]) { c.forEach(x => this.classes.add(x)); },
      remove(...c: string[]) { c.forEach(x => this.classes.delete(x)); },
      contains(c: string) { return this.classes.has(c); },
    };
    constructor(tag = "div") { super(); this.tagName = tag.toUpperCase(); }
    get textContent(): string { return this.own + this.children.map(c => c.textContent).join(""); }
    set textContent(v: string | null) { this.own = v ?? ""; this.children = []; }
    setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k.startsWith("data-")) this.dataset[k.slice(5).replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase())] = String(v); }
    getAttribute(k: string) { return Object.hasOwn(this.attrs, k) ? this.attrs[k]! : null; }
    hasAttribute(k: string) { return Object.hasOwn(this.attrs, k); }
    removeAttribute(k: string) { delete this.attrs[k]; }
    append(...nodes: Array<FakeEl | string>) {
      for (const n of nodes) {
        if (typeof n === "string") { const t = new FakeEl("span"); t.own = n; this.children.push(t); }
        else { n.parentElement = this; this.children.push(n); }
      }
    }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); }
    querySelector(sel: string): FakeEl | null {
      for (const c of this.children) {
        if (c.matches(sel)) return c;
        const found = c.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(sel: string): FakeEl[] {
      const out: FakeEl[] = [];
      for (const c of this.children) {
        if (c.matches(sel)) out.push(c);
        out.push(...c.querySelectorAll(sel));
      }
      return out;
    }
    matches(sel: string): boolean {
      if (sel === "[data-failure-toast]") return "failureToast" in this.dataset || Object.hasOwn(this.attrs, "data-failure-toast");
      if (sel === "[data-molis-call-id]") return Object.hasOwn(this.attrs, "data-molis-call-id");
      if (sel === "[data-molis-failure-step]") return Object.hasOwn(this.attrs, "data-molis-failure-step");
      if (sel === "[data-work-surface]") return "workSurface" in this.dataset;
      return false;
    }
    closest(sel: string): FakeEl | null {
      for (let cur: FakeEl | null = this; cur; cur = cur.parentElement) if (cur.matches(sel)) return cur;
      return null;
    }
    contains(node: unknown): boolean {
      if (node === this) return true;
      return this.children.some(c => c.contains(node));
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }; }
    focus() {}
  }

  const root = new FakeEl("div");
  root.dataset.workSurface = "probe";
  const body = new FakeEl("body");
  body.append(root);
  const head = new FakeEl("head");
  const docEl = new FakeEl("html");
  const doc = docRef = Object.assign(new EventTarget(), {
    body, head, documentElement: docEl,
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: (sel: string) => sel === "[data-work-surface]" ? root : body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  });
  const posted: unknown[] = [];
  const port = Object.assign(new EventTarget(), {
    start() {},
    postMessage(message: unknown) { posted.push(message); },
  });
  setMaxListeners(30, port);
  const scopeController = new AbortController();
  const scope = {
    alive: true, visible: true, signal: scopeController.signal,
    assertCurrent() {},
    fetch: async () => new Response("{}"),
    own(fn: () => void) { scopeController.signal.addEventListener("abort", fn, { once: true }); return () => {}; },
    dispose() { scopeController.abort(); },
    frame(cb: () => void) { cb(); return 1; },
    whenVisible() { return () => {}; },
    listen(target: EventTarget, name: string, cb: EventListener) { target.addEventListener(name, cb); return () => target.removeEventListener(name, cb); },
    observe() { return { disconnect() {}, observe() {} }; },
  };
  let refreshCount = 0;
  const CALL_ID = "3f9a2c1d-8b47-4e0a-9c55-0d1f6a7b2e90";
  const localePack = shippedPagePack("workbench", "zh");
  const winTarget = new EventTarget();
  const realm: Record<string, unknown> = {
    window: undefined, globalThis: undefined, document: doc, Element: FakeEl, HTMLElement: FakeEl,
    HTMLInputElement: FakeEl, HTMLTextAreaElement: FakeEl, HTMLAnchorElement: FakeEl, HTMLButtonElement: FakeEl,
    Node: FakeEl,
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
    EventTarget, Event, CustomEvent, StorageEvent: class extends Event {}, MessageEvent: class extends Event { data: unknown; constructor(type: string, init: { data?: unknown } = {}) { super(type); this.data = init.data; } },
    KeyboardEvent: class extends Event {}, PointerEvent: class extends Event {}, FocusEvent: class extends Event {},
    DOMException, AbortController, AbortSignal, URL, URLSearchParams, Headers, Response, Request, Blob, FormData,
    TextEncoder, TextDecoder, Intl, performance,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    HTMLDialogElement: FakeEl, HTMLFormElement: FakeEl, HTMLSelectElement: FakeEl, HTMLImageElement: FakeEl, HTMLIFrameElement: FakeEl, SVGElement: FakeEl,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    scrollTo() {},
    history: { replaceState() {}, pushState() {} },
    CSS: { escape: (s: string) => s },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
    cancelAnimationFrame() {},
    navigator: {}, crypto, setTimeout, clearTimeout, queueMicrotask, console,
    location: { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/", pathname: "/" },
    molisFrameUi: () => ({ mountPluginClient: () => scope, surfaceFocus() {}, interaction() {}, receipts: {} }),
    molisWorkbenchPluginFactories: {
      "probe-bundle": (host: { onRefresh(fn: () => Promise<void>): void }) => {
        host.onRefresh(async () => {
          refreshCount += 1;
          if (refreshCount === 1) {
            throw Object.assign(new Error("刷新被拒绝"), { code: "actions.unavailable", status: 503, callId: CALL_ID, recovery: "retry" });
          }
        });
      },
    },
  };
  realm.window = realm;
  realm.globalThis = realm;
  runInNewContext(bundled, realm);
  const { startChild } = realm.ChildMod as { startChild(p: unknown, c: unknown): Promise<void> };
  const startPromise = startChild(port, {
    pluginId: "probe", bundle: "probe-bundle", assets: [], origin: "http://127.0.0.1:4173",
    projectId: "proj-1", projectTitle: "Proj", routePrefix: "/projects/proj-1", side: false,
    placeKey: "tab-1", itemTab: null, mount: null, subjectSurfaces: {}, pluginTitles: {},
    bar: false, nativeFiles: false, shortcuts: [],
    storage: { localStorage: {}, sessionStorage: {} },
    text: { language: { tag: "zh", html_lang: "zh-CN", direction: "ltr", intl: "zh-CN" }, owner: "probe", packs: [localePack] },
  });
  // Trigger script onload so bundle loads.
  await new Promise<void>(resolve => setImmediate(resolve));
  const script = head.children[0] as FakeEl & { onload?: () => void };
  assert.ok(script?.onload);
  script.onload();
  await startPromise;

  // 1. Direct molisWorkRequest.toast sets data-mw-state="failed".
  const directToast = new FakeEl("div");
  const req = realm.molisWorkRequest as { toast(t: unknown, err: unknown): void };
  req.toast(directToast, Object.assign(new Error("失败"), { callId: CALL_ID }));
  assert.equal(directToast.getAttribute("data-mw-state"), "failed");

  // 2. onRefresh error renders in-frame failure toast with callId, recovery="retry", and data-mw-state="failed" (not flattened to showToast string).
  port.dispatchEvent(Object.assign(new Event("message"), { data: { type: "refresh", trigger: "manual" } }));
  await new Promise<void>(resolve => setImmediate(resolve));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(posted.some(m => (m as { type?: string; name?: string }).type === "ui" && (m as { name?: string }).name === "showToast"), false, "onRefresh errors are no longer flattened to string showToast");
  const failureToast = root.querySelector("[data-failure-toast]");
  assert.ok(failureToast, "createFailureToast mounted in root");
  assert.equal(failureToast.getAttribute("data-mw-state"), "failed");
  const callBtn = failureToast.querySelector("[data-molis-call-id]");
  assert.equal(callBtn?.getAttribute("data-molis-call-id"), CALL_ID);
  const stepBtn = failureToast.querySelector("[data-molis-failure-step]");
  assert.equal(stepBtn?.getAttribute("data-molis-failure-step"), "retry");
  // Clicking the retry button re-triggers refresh!
  const clickEv = new Event("click");
  Object.defineProperty(clickEv, "target", { value: stepBtn });
  doc.dispatchEvent(clickEv);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(refreshCount, 2, "clicking retry recovery step re-runs refresh");
  scope.dispose();
});

test("stage data computes creatable_kinds from the refreshed shown() list", async () => {
  const { handlePluginStageDataHttp } = await import("../apps/local-host/dist/plugin-stage-data-http.js");
  const { createServer } = await import("node:http");
  const { runWithLocale } = await import("@molis-ai/molis-work-host-base");
  const pluginA = "11111111-1111-4111-8111-111111111111";
  const pluginB = "22222222-2222-4222-8222-222222222222";
  let shownCalls = 0;
  // First shown() sees [pluginA, pluginB], second refreshed shown() after stage read sees only [pluginA].
  const shown = async () => (++shownCalls === 1 ? [pluginA, pluginB] : [pluginA]);
  const owner = {
    producer: "prod-1",
    install_id: "inst-1",
    scope: "project",
    assertCurrent() {},
    entry: {
      manifest: {
        plugin_uuid: pluginA,
        ui: {
          views: [{
            view_id: "main", slot: "stage",
            stage_data: { action: "a.read", context: ["creatable_kinds"] },
          }],
        },
        actions: [{
          capability_id: "a.read", title: "Read", description: "Read", operation: "query",
          action: { effect: "read", audiences: ["user"], scope: "project" },
          permissions: [], input_schema: { type: "object" },
        }],
      },
    },
    view: {
      descriptor: {
        contribution_id: "c1",
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
      },
    },
  };
  const directory = [
    { plugin_id: pluginA, name: "A", ui: { views: [{ view_id: "main", slot: "navigator", title: "A", creates: { station: "a", title: "Kind A" } }] } },
    { plugin_id: pluginB, name: "B", ui: { views: [{ view_id: "main", slot: "navigator", title: "B", creates: { station: "b", title: "Kind B" } }] } },
  ];
  const server = createServer((req, res) => {
    void runWithLocale("en", () => handlePluginStageDataHttp(req, res, new URL(req.url!, "http://127.0.0.1"), {
      readArtifactDisplay: async () => () => undefined,
      shown,
      invalidateWebView() {},
      context: { route_prefix: "", project: null, demo: false, plugin_directory: directory as never },
      owner: async () => owner as never,
      bind: () => ({
        discover: async () => [{ capability_id: "a.read", provider: { provider_id: "prov-1", plugin_id: pluginA, plugin_install_id: "inst-1", project_id: "proj-1" } }],
        invoke: async () => ({ ok: true }),
      }) as never,
    }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address() as { port: number };
    const reply = await fetch(`http://127.0.0.1:${addr.port}/api/stage/${pluginA}`);
    assert.equal(reply.status, 200);
    const json = await reply.json() as { page: { context: { creatable_kinds: Array<{ plugin_id: string }> } } };
    assert.equal(shownCalls, 2);
    assert.deepEqual(json.page.context.creatable_kinds.map(k => k.plugin_id), [pluginA], "creatable_kinds uses refreshed shown() rather than stale pre-read list");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
