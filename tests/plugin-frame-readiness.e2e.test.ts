import assert from "node:assert/strict";
import test from "node:test";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { renderPluginFrameClientScript } from "@molis-ai/molis-work-app-workbench";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

type GoalBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
type PluginChild = Awaited<ReturnType<typeof pluginFrameBrowser>>;

/**
 * Hold the child's second load of the frame bridge and its plugin client bundle, so both loading windows are real:
 * the parsed but hidden markup (bridge pending), and the visible but unmounted controls (bundle pending).
 */
function holdFrameAssets(browser: GoalBrowser) {
  const handlers = browser.server.listeners("request");
  let bridgeRequests = 0, posts = 0;
  let sendBridge: (() => void) | null = null, sendClient: ((status?: number) => void) | null = null;
  let bridgeRequested!: () => void, clientRequested!: () => void;
  const bridge = new Promise<void>(resolve => { bridgeRequested = resolve; });
  const client = new Promise<void>(resolve => { clientRequested = resolve; });
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    if (request.method === "POST" && request.url?.endsWith("/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks")) posts++;
    const respond = () => { for (const handler of handlers) handler.call(browser.server, request, response); };
    if (request.method === "GET" && request.url === "/assets/molis-work-plugin-frame.js") {
      const answer = () => {
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
        response.end(renderPluginFrameClientScript());
      };
      if (++bridgeRequests === 2) { sendBridge = answer; bridgeRequested(); }
      else answer();
    } else if (request.url === "/assets/molis-work-plugins/lingguang.js") {
      sendClient = status => {
        if (status === undefined) respond();
        else { response.writeHead(status, { "content-type": "text/javascript; charset=utf-8" }); response.end(""); }
      };
      clientRequested();
    } else respond();
  });
  return {
    bridge, client, bridgeRequests: () => bridgeRequests, posts: () => posts,
    releaseBridge: () => { sendBridge?.(); sendBridge = null; },
    respondClient: (status?: number) => { sendClient?.(status); sendClient = null; },
  };
}

/** Count only events the browser dispatched as input inside the opaque child; a script click never counts. */
async function armTrustedProbe(child: PluginChild): Promise<void> {
  await child.evaluate(`(() => {
    if (!globalThis.__mwTrustedProbeInstalled) {
      globalThis.__mwTrustedProbeInstalled = true;
      for (const type of ["pointerdown", "click"]) {
        document.addEventListener(type, event => { if (event.isTrusted && globalThis.__mwGuardProbe) globalThis.__mwGuardProbe[type]++; }, true);
      }
    }
    globalThis.__mwGuardProbe = { pointerdown: 0, click: 0 };
  })()`);
}

async function trustedClicks(child: PluginChild): Promise<{ pointerdown: number; click: number }> {
  return child.evaluate<{ pointerdown: number; click: number }>(`(() => ({ pointerdown: globalThis.__mwGuardProbe.pointerdown, click: globalThis.__mwGuardProbe.click }))()`);
}

/** A real pointer click: the owner's iframe rectangle plus a point measured inside the child (or its centre). */
async function clickInsideFrame(browser: GoalBrowser, child: PluginChild | null, selector?: string): Promise<void> {
  const frame = await browser.evaluate<{ x: number; y: number; width: number; height: number }>(`(() => {
    const frame = document.querySelector("iframe[data-plugin-frame=lingguang]");
    if (!frame) throw new Error("Missing plugin frame");
    const box = frame.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  })()`);
  const point = child && selector
    ? await child.evaluate<{ x: number; y: number }>(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) throw new Error("Missing " + ${JSON.stringify(selector)});
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) throw new Error("Invisible " + ${JSON.stringify(selector)});
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`)
    : { x: frame.width / 2, y: frame.height / 2 };
  const at = { x: frame.x + point.x, y: frame.y + point.y };
  await browser.command("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y }, browser.sessionId);
  await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 }, browser.sessionId);
  await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 }, browser.sessionId);
}

async function sideSurfaceState(browser: GoalBrowser): Promise<{ inert: boolean; busy: string | null; state: string | undefined }> {
  return browser.evaluate<{ inert: boolean; busy: string | null; state: string | undefined }>(`(() => {
    const root = document.querySelector("[data-side-view-root] > [data-work-surface=lingguang]");
    if (!root) throw new Error("Missing side view surface");
    return { inert: root.inert, busy: root.getAttribute("aria-busy"), state: root.dataset.uiClientState };
  })()`);
}

test("a visible plugin document precedes its listeners; the owner readiness gate precedes one real click", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "lingguang");
  const handlers = browser.server.listeners("request");
  let held = true, requested = false, posts = 0;
  const waiting: Array<() => void> = [];
  const release = () => { held = false; for (const respond of waiting.splice(0)) respond(); };
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    if (request.method === "POST" && request.url?.endsWith("/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks")) posts++;
    const respond = () => { for (const handler of handlers) handler.call(browser.server, request, response); };
    if (held && request.url === "/assets/molis-work-plugins/lingguang.js") { requested = true; waiting.push(respond); }
    else respond();
  });
  t.after(release);
  const count = () => {
    const store = openLingguangStore(browser.homeDirectory, browser.projectId!);
    try { return store.list().length; } finally { store.close(); }
  };
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await browser.click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  // The original journey waited only for this child DOM condition, bypassing the owner's inert surface.
  await child.waitFor("!document.querySelector('[data-work-surface=lingguang]').hidden");
  assert.equal(requested, true);
  assert.deepEqual(await browser.evaluate("(()=>{const root=document.querySelector('[data-work-surface=lingguang]');return [root.dataset.uiClientState,root.inert];})()"), ["loading", true]);
  assert.equal(await child.evaluate("(()=>{const button=[...document.querySelectorAll('[data-work-surface=lingguang] button')].find(button=>button.getClientRects().length&&button.textContent.includes('记下'));button?.click();return !!button;})()"), true);
  assert.equal(posts, 0); assert.equal(count(), 0);
  release();
  await browser.waitFor("document.querySelector('[data-work-surface=lingguang]').dataset.uiClientState === 'ready' && !document.querySelector('[data-work-surface=lingguang]').inert");
  assert.equal(await child.evaluate("document.querySelector('[data-work-surface=lingguang]').dataset.expanded"), "false");
  assert.equal(posts, 0); assert.equal(count(), 0, "a pre-listener DOM click is not replayed when the client becomes ready");
  await child.click("[data-lingguang-capture]");
  await child.waitFor("document.querySelector('[data-work-surface=lingguang]').dataset.expanded === 'true' && !!document.querySelector('[data-lingguang-id]')");
  assert.equal(posts, 1); assert.equal(count(), 1);
});

test("D70: a framed view not ready after 10 s only says it is still loading; its frame stays unreachable, and a late ready mounts and clears the note", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "lingguang");
  const handlers = browser.server.listeners("request");
  let held = true;
  const waiting: Array<() => void> = [];
  const release = () => { held = false; for (const respond of waiting.splice(0)) respond(); };
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    const respond = () => { for (const handler of handlers) handler.call(browser.server, request, response); };
    if (held && request.url === "/assets/molis-work-plugins/lingguang.js") waiting.push(respond);
    else respond();
  });
  t.after(release);
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await browser.click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await child.waitFor("!document.querySelector('[data-work-surface=lingguang]').hidden");
  const root = "document.querySelector('[data-work-surface=lingguang]')";
  // The one real wait of this file: the note appears when the view has been loading for 10 s, and nothing ends the load.
  await browser.waitFor(`!!${root}.querySelector(':scope > [data-ui-client-slow-notice]')`, 30_000);
  assert.deepEqual(await browser.evaluate(`(() => { const root = ${root}, frame = root.querySelector('iframe[data-plugin-frame]'); frame.focus();
    return { state: root.dataset.uiClientState, busy: root.getAttribute('aria-busy'), failed: !!root.querySelector('[data-ui-client-retry]'),
      frameInert: frame.inert, focused: document.activeElement === frame, reload: !!root.querySelector('[data-ui-client-slow-reload]') }; })()`),
  { state: "loading", busy: "true", failed: false, frameInert: true, focused: false, reload: true }, "still loading, not failed; the frame keeps the guard");
  await armTrustedProbe(child);
  await clickInsideFrame(browser, null);
  assert.deepEqual(await trustedClicks(child), { pointerdown: 0, click: 0 }, "a real pointer cannot reach the child before it is ready");
  // Nobody presses anything: the late ready mounts as usual and takes the note away.
  release();
  await browser.waitFor(`${root}.dataset.uiClientState === 'ready' && !${root}.inert && !${root}.querySelector('[data-ui-client-slow-notice]')`, 30_000);
  assert.deepEqual(await browser.evaluate(`[${root}.querySelector('iframe[data-plugin-frame]').inert, !!${root}.querySelector('[data-ui-client-retry]'), ${root}.querySelectorAll('iframe[data-plugin-frame]').length]`),
    [false, false, 1]);
  await armTrustedProbe(child);
  await clickInsideFrame(browser, child, "[data-lingguang-capture]");
  await child.waitFor("globalThis.__mwGuardProbe.click === 1");
});

test("D70 M1: a frame bundle still downloading after 10 s says so with no Reload, and an inert above it that is not loading is never touched", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  // From the page's start the workbench's own request for the frame bundle waits until the test lets it through (the deferred
  // client's script load, which embeds its own copy of the slow note). The page asks for it early: the Goals page's change notices use it.
  const handlers = browser.server.listeners("request");
  let held = true;
  const waiting: Array<() => void> = [];
  const release = () => { held = false; for (const respond of waiting.splice(0)) respond(); };
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    const respond = () => { for (const handler of handlers) handler.call(browser.server, request, response); };
    if (held && request.method === "GET" && request.url === "/assets/molis-work-plugin-frame.js") waiting.push(respond);
    else respond();
  });
  t.after(release);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await browser.click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  const root = "document.querySelector('[data-work-surface=lingguang]')";
  await browser.waitFor(`${root}?.dataset.uiClientState === 'loading'`);
  // Someone else's guard above the view (as an account switch locks the shell): not a loading guard, so not the note's to move.
  await browser.evaluate(`(() => { window.reviewLock = ${root}.parentElement; window.reviewLock.inert = true; })()`);
  await browser.waitFor(`!!${root}.querySelector(':scope > [data-ui-client-slow-notice]')`, 30_000);
  assert.deepEqual(await browser.evaluate(`(() => { const root = ${root};
    return { state: root.dataset.uiClientState, busy: root.getAttribute('aria-busy'), failed: !!root.querySelector('[data-ui-client-retry]'),
      reload: !!root.querySelector('[data-ui-client-slow-reload]'), lock: window.reviewLock.inert, lockBusy: window.reviewLock.hasAttribute('aria-busy') }; })()`),
  { state: "loading", busy: "true", failed: false, reload: false, lock: true, lockBusy: false }, "a still-loading script offers no reload, and the other guard stays on");
  // The other guard's owner lets go while the view still loads; the note leaving later must not put it back.
  await browser.evaluate("window.reviewLock.inert = false");
  release();
  await browser.waitFor(`${root}.dataset.uiClientState === 'ready' && !${root}.querySelector('[data-ui-client-slow-notice]')`, 30_000);
  assert.deepEqual(await browser.evaluate(`[window.reviewLock.inert, ${root}.inert, ${root}.querySelectorAll('iframe[data-plugin-frame]').length]`), [false, false, 1]);
});

test("VUX-16: a side document waits through hidden markup and visible unmounted controls before one real capture", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "lingguang");
  const handlers = browser.server.listeners("request");
  let bridgeRequests = 0, posts = 0;
  let releaseBridge = () => {}, releaseClient = () => {};
  let bridgeRequested!: () => void, clientRequested!: () => void;
  const bridgePaused = new Promise<void>(resolve => { bridgeRequested = resolve; });
  const clientPaused = new Promise<void>(resolve => { clientRequested = resolve; });
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    if (request.method === "POST" && request.url?.endsWith("/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks")) posts++;
    const respond = () => { for (const handler of handlers) handler.call(browser.server, request, response); };
    if (request.method === "GET" && request.url === "/assets/molis-work-plugin-frame.js") {
      // The owner must mount the real frame first. No-store makes the child's second request observable, even
      // when the same production bridge was just loaded by its owner; neither response changes the program.
      const sendBridge = () => {
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
        response.end(renderPluginFrameClientScript());
      };
      if (++bridgeRequests === 2) { releaseBridge = sendBridge; bridgeRequested(); }
      else sendBridge();
    } else if (request.url === "/assets/molis-work-plugins/lingguang.js") {
      releaseClient = respond; clientRequested();
    } else respond();
  });
  t.after(() => { releaseBridge(); releaseClient(); });
  const count = () => {
    const store = openLingguangStore(browser.homeDirectory, browser.projectId!);
    try { return store.list().length; } finally { store.close(); }
  };
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/lingguang/side` }, browser.sessionId));
  await bridgePaused;
  // D0154: the complete side content stays inert until its async mount succeeds.
  assert.deepEqual(await browser.evaluate("[document.querySelector('[data-side-view-root]').inert, document.querySelector('[data-side-view-root]').getAttribute('aria-busy')]"), [true, "true"]);
  // This is precisely the old wait: parsed markup is present, but startChild has not shown it yet.
  await child.waitFor("document.querySelector('[data-lingguang=workbench]')", 30_000);
  assert.equal(bridgeRequests, 2);
  assert.deepEqual(await child.evaluate("[document.querySelector('[data-lingguang=workbench]').hidden, [...document.querySelectorAll('[data-lingguang-capture]')].filter(button => button.getClientRects().length).length]"), [true, 0]);
  assert.equal(await browser.evaluate("document.querySelector('[data-side-view-root] > [data-work-surface=lingguang]').dataset.uiClientState === 'ready'"), false);
  assert.equal(posts, 0); assert.equal(count(), 0);
  releaseBridge(); releaseBridge = () => {};
  await clientPaused;
  await child.waitFor("[...document.querySelectorAll('[data-lingguang-capture]')].some(button => button.getClientRects().length)");
  assert.equal(await child.evaluate("document.querySelector('[data-lingguang=workbench]').hidden"), false);
  assert.equal(await browser.evaluate("document.querySelector('[data-side-view-root] > [data-work-surface=lingguang]').dataset.uiClientState === 'ready'"), false);
  assert.equal(posts, 0); assert.equal(count(), 0, "visible markup alone has not created a spark");
  releaseClient(); releaseClient = () => {};
  await browser.waitFor("document.querySelector('[data-side-view-root] > [data-work-surface=lingguang]')?.dataset.uiClientState === 'ready' && document.querySelector('[data-side-view-root] > [data-work-surface=lingguang]').checkVisibility()", 30_000);
  assert.deepEqual(await browser.evaluate("[document.querySelector('[data-side-view-root]').inert, document.querySelector('[data-side-view-root]').getAttribute('aria-busy')]"), [false, null]);
  assert.equal(posts, 0); assert.equal(count(), 0, "mounting alone does not create a spark");
  await child.click("[data-lingguang-capture]");
  await child.waitFor("document.querySelector('[data-lingguang-title]')?.getClientRects().length && !!document.querySelector('[data-lingguang-id]')");
  assert.equal(posts, 1); assert.equal(count(), 1, "one real click creates exactly one persisted spark");
});

/**
 * Record every observable write to the four guard attributes on the owner's surface, in order, with the value
 * each write replaced. A write of the value already present produces no mutation, so this is the complete
 * observable history, not every call: RAC-1490 says below what that limit leaves to the diff review.
 */
async function watchGuardWrites(browser: GoalBrowser): Promise<void> {
  await browser.evaluate(`(() => {
    globalThis.__mwGuardRecords = [];
    globalThis.__mwGuardObserver = new MutationObserver(records => {
      for (const record of records) {
        if (!(record.target instanceof Element) || !record.target.matches("[data-work-surface=lingguang]")) continue;
        globalThis.__mwGuardRecords.push({ attribute: record.attributeName, oldValue: record.oldValue });
      }
    });
    globalThis.__mwGuardObserver.observe(document.body, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["inert", "aria-busy", "data-ui-client-state", "data-deferred-surface"] });
  })()`);
}

/** Drain the observer before reading: records queued after the wait still belong to the same ordered history. */
async function guardWrites(browser: GoalBrowser): Promise<Array<{ attribute: string; oldValue: string | null }>> {
  return browser.evaluate<Array<{ attribute: string; oldValue: string | null }>>(`(() => {
    for (const record of globalThis.__mwGuardObserver.takeRecords()) {
      if (!(record.target instanceof Element) || !record.target.matches("[data-work-surface=lingguang]")) continue;
      globalThis.__mwGuardRecords.push({ attribute: record.attributeName, oldValue: record.oldValue });
    }
    return globalThis.__mwGuardRecords.slice();
  })()`);
}

test("RAC-1487: a side view is guarded through both loading windows; a real pointer cannot reach the child", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const assets = holdFrameAssets(browser);
  const count = () => {
    const store = openLingguangStore(browser.homeDirectory, browser.projectId!);
    try { return store.list().length; } finally { store.close(); }
  };
  const child = await pluginFrameBrowser(t, browser, "lingguang");
  t.after(() => { assets.releaseBridge(); assets.respondClient(); });
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/lingguang/side` }, browser.sessionId));
  // Window one: the markup is parsed but hidden, and the frame bridge has not been served to the child yet.
  await assets.bridge;
  await child.waitFor("document.querySelector('[data-lingguang=workbench]')", 30_000);
  const window1Before = {
    bridgeRequests: assets.bridgeRequests(),
    hidden: await child.evaluate<[boolean, number]>("[document.querySelector('[data-lingguang=workbench]').hidden, [...document.querySelectorAll('[data-lingguang-capture]')].filter(button => button.getClientRects().length).length]"),
    state: await sideSurfaceState(browser),
  };
  await armTrustedProbe(child);
  await clickInsideFrame(browser, null);
  const window1 = { trusted: await trustedClicks(child), posts: assets.posts(), count: count() };
  assets.releaseBridge();
  // Window two: the visible control exists but its client bundle has not arrived yet; events are counted per window.
  await assets.client;
  await child.waitFor("[...document.querySelectorAll('[data-lingguang-capture]')].some(button => button.getClientRects().length)");
  const window2Before = {
    hidden: await child.evaluate<boolean>("document.querySelector('[data-lingguang=workbench]').hidden"),
    state: await sideSurfaceState(browser),
  };
  await armTrustedProbe(child);
  await clickInsideFrame(browser, child, "[data-lingguang-capture]");
  const window2 = { trusted: await trustedClicks(child), posts: assets.posts(), count: count() };
  assets.respondClient();
  await browser.waitFor("document.querySelector('[data-side-view-root] > [data-work-surface=lingguang]')?.dataset.uiClientState === 'ready'", 30_000);
  const ready = { state: await sideSurfaceState(browser), posts: assets.posts(), count: count() };
  // The iframe can be ready before Chromium routes input to the child. Wait for a real hit on the same target.
  await armTrustedProbe(child);
  await child.click("[data-lingguang-capture]");
  await child.waitFor("document.querySelector('[data-lingguang-title]')?.getClientRects().length && !!document.querySelector('[data-lingguang-id]')", 30_000);
  const delivered = { trusted: await trustedClicks(child), posts: assets.posts(), count: count() };
  assert.equal(window1Before.bridgeRequests, 2);
  assert.deepEqual(window1Before.hidden, [true, 0]);
  assert.deepEqual(window1Before.state, { inert: true, busy: "true", state: "loading" }, "window one guards the surface");
  assert.deepEqual(window1.trusted, { pointerdown: 0, click: 0 }, "a real pointer in window one does not reach the child");
  assert.equal(window1.posts, 0); assert.equal(window1.count, 0);
  assert.equal(window2Before.hidden, false);
  assert.deepEqual(window2Before.state, { inert: true, busy: "true", state: "loading" }, "window two keeps the guard while the bundle is missing");
  assert.deepEqual(window2.trusted, { pointerdown: 0, click: 0 }, "a real pointer in window two does not reach the child");
  assert.equal(window2.posts, 0); assert.equal(window2.count, 0);
  assert.deepEqual(ready.state, { inert: false, busy: null, state: "ready" }, "ready releases the guard");
  assert.equal(ready.posts, 0); assert.equal(ready.count, 0, "a guarded pointer is not replayed when the client becomes ready");
  assert.deepEqual(delivered.trusted, { pointerdown: 1, click: 1 }, "one real pointer reaches the ready control");
  assert.equal(delivered.posts, 1); assert.equal(delivered.count, 1, "one real click after release creates exactly one spark");
});

test("RAC-1488: the side view releases its guard into ready and a real click is delivered exactly once", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const assets = holdFrameAssets(browser);
  const count = () => {
    const store = openLingguangStore(browser.homeDirectory, browser.projectId!);
    try { return store.list().length; } finally { store.close(); }
  };
  const child = await pluginFrameBrowser(t, browser, "lingguang");
  t.after(() => { assets.releaseBridge(); assets.respondClient(); });
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/lingguang/side` }, browser.sessionId));
  await assets.bridge;
  assets.releaseBridge();
  await assets.client;
  await child.waitFor("[...document.querySelectorAll('[data-lingguang-capture]')].some(button => button.getClientRects().length)");
  await armTrustedProbe(child);
  await clickInsideFrame(browser, child, "[data-lingguang-capture]");
  const guarded = { trusted: await trustedClicks(child), state: await sideSurfaceState(browser), posts: assets.posts(), count: count() };
  assets.respondClient();
  await browser.waitFor("document.querySelector('[data-side-view-root] > [data-work-surface=lingguang]')?.dataset.uiClientState === 'ready'", 30_000);
  const released = { state: await sideSurfaceState(browser), posts: assets.posts(), count: count() };
  await child.click("[data-lingguang-capture]");
  await child.waitFor("document.querySelector('[data-lingguang-title]')?.getClientRects().length && !!document.querySelector('[data-lingguang-id]')");
  const delivered = { posts: assets.posts(), count: count() };
  assert.deepEqual(guarded.trusted, { pointerdown: 0, click: 0 }, "the guarded pointer never reaches the child");
  assert.deepEqual(guarded.state, { inert: true, busy: "true", state: "loading" });
  assert.equal(guarded.posts, 0); assert.equal(guarded.count, 0);
  assert.deepEqual(released.state, { inert: false, busy: null, state: "ready" }, "ready releases the guard");
  assert.equal(released.posts, 0); assert.equal(released.count, 0, "the guarded click is not replayed when the client becomes ready");
  assert.equal(delivered.posts, 1); assert.equal(delivered.count, 1);
});

test("RAC-1489: a failed side view load releases the guard and leaves a failure notice, not a dead surface", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const assets = holdFrameAssets(browser);
  const count = () => {
    const store = openLingguangStore(browser.homeDirectory, browser.projectId!);
    try { return store.list().length; } finally { store.close(); }
  };
  t.after(() => { assets.releaseBridge(); assets.respondClient(); });
  // On failure, the side view hides the surface in place and appends [data-side-view-failure] (for in-place retry);
  // keep the original root object to verify its ordered attribute history and final values.
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    globalThis.__mwSideGuardLog = [];
    globalThis.__mwSideRoot = null;
    globalThis.__mwSideObserver = new MutationObserver(records => {
      for (const record of records) {
        const target = record.target;
        if (!(target instanceof Element) || !target.matches("[data-work-surface=lingguang]") || !target.closest("[data-side-view-root]")) continue;
        globalThis.__mwSideRoot ??= target;
        globalThis.__mwSideGuardLog.push({ attribute: record.attributeName, oldValue: record.oldValue });
      }
    });
    globalThis.__mwSideObserver.observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["inert", "aria-busy", "data-ui-client-state"] });
  })()` }, browser.sessionId);
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/lingguang/side` }, browser.sessionId));
  await assets.bridge;
  assets.releaseBridge();
  await assets.client;
  const respondedAt = Date.now();
  assets.respondClient(503);
  await browser.waitFor("!!document.querySelector('[data-side-view-root] [data-side-view-failure]') && document.querySelector('[data-side-view-root] > [data-work-surface=lingguang]')?.hidden === true", 30_000);
  const observed = await browser.evaluate<{
    present: boolean;
    final: { inert: boolean; busy: string | null; state: string | undefined } | null;
    records: Array<{ attribute: string; oldValue: string | null }>;
    frame: boolean;
    notice: string;
  }>(`(() => {
    for (const record of globalThis.__mwSideObserver.takeRecords()) {
      const target = record.target;
      if (!(target instanceof Element) || !target.matches("[data-work-surface=lingguang]") || !target.closest("[data-side-view-root]")) continue;
      globalThis.__mwSideRoot ??= target;
      globalThis.__mwSideGuardLog.push({ attribute: record.attributeName, oldValue: record.oldValue });
    }
    const root = globalThis.__mwSideRoot;
    return {
      present: !!root,
      final: root ? { inert: root.inert, busy: root.getAttribute("aria-busy"), state: root.dataset.uiClientState } : null,
      records: globalThis.__mwSideGuardLog,
      frame: !!document.querySelector("iframe[data-plugin-frame=lingguang]"),
      notice: document.querySelector("[data-side-view-root]")?.textContent?.trim() ?? "",
    };
  })()`);
  const elapsed = Date.now() - respondedAt;
  t.diagnostic(`RAC-1489: the child's failed message ended the wait after ${elapsed} ms; notice ${JSON.stringify(observed.notice)}`);
  t.diagnostic(`RAC-1489 records: ${JSON.stringify(observed.records)}`);
  assert.equal(observed.present, true, "the observer kept the original surface root");
  assert.deepEqual(observed.final, { inert: false, busy: null, state: "failed" }, "the failed surface is not left inert or busy");
  assert.deepEqual(observed.records, [
    { attribute: "inert", oldValue: null },
    { attribute: "aria-busy", oldValue: null },
    { attribute: "data-ui-client-state", oldValue: null },
    { attribute: "inert", oldValue: "" },
    { attribute: "aria-busy", oldValue: "true" },
    { attribute: "data-ui-client-state", oldValue: "loading" },
    // The catch writes "failed" a second time after the failed message; the same value is still one record.
    { attribute: "data-ui-client-state", oldValue: "failed" },
  ], "one owned cycle: guard on, loading, then guard off and failed");
  assert.deepEqual(await browser.evaluate("[document.querySelector('[data-side-view-root]').inert, document.querySelector('[data-side-view-root]').getAttribute('aria-busy')]"), [false, null], "D0154 failure releases the enclosing content guard");
  assert.equal(await browser.evaluate("[...document.querySelectorAll('[data-side-view-root] button')].some(button => button.textContent === '重试' && !button.disabled)"), true, "D0154 failure offers an enabled retry");
  assert.equal(observed.frame, false, "the failed frame is removed");
  assert.ok(observed.notice.length > 0, "the side view tells the user the load failed");
  // The child reports failed over its port; that message lands far before the owner's 10 s deadline.
  assert.ok(elapsed < 9000, `the child's failed message, not the deadline, ended the wait: ${elapsed} ms`);
  assert.equal(count(), 0);
});

test("RAC-1490: the main path runs one guard cycle from loading to ready, and the frame never writes it again", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "lingguang");
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await watchGuardWrites(browser);
  await browser.click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await browser.waitFor("document.querySelector('[data-work-surface=lingguang]').dataset.uiClientState === 'ready'", 30_000);
  const records = await guardWrites(browser);
  // The observer sees every attribute change, including a duplicate write of the same value; what it cannot see is
  // which code wrote it. The two mutations below prove both a stray guard write and an early release turn this red.
  assert.deepEqual(records, [
    { attribute: "inert", oldValue: null },
    { attribute: "aria-busy", oldValue: null },
    { attribute: "data-ui-client-state", oldValue: null },
    { attribute: "data-deferred-surface", oldValue: "" },
    { attribute: "inert", oldValue: "" },
    { attribute: "aria-busy", oldValue: "true" },
    { attribute: "data-ui-client-state", oldValue: "loading" },
  ], "the deferred client owns the only cycle: guard on, drop the deferred marker, release into ready");
});

test("RAC-1490 F-21: a failed main path load releases its own guard, says why, and retry starts one fresh cycle", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "lingguang");
  const handlers = browser.server.listeners("request");
  let clientRequests = 0;
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    if (request.url === "/assets/molis-work-plugins/lingguang.js") {
      clientRequests++;
      response.writeHead(503, { "content-type": "text/javascript; charset=utf-8" }); response.end("");
      return;
    }
    for (const handler of handlers) handler.call(browser.server, request, response);
  });
  t.after(() => browser.server.removeAllListeners("request"));
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await watchGuardWrites(browser);
  await browser.click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await browser.waitFor("document.querySelector('[data-work-surface=lingguang]')?.dataset.uiClientState === 'failed' && !!document.querySelector('[data-ui-client-retry]')", 30_000);
  const first = await guardWrites(browser);
  assert.equal(clientRequests, 1);
  // F-21: the button offers to load again; why it failed is said once, with the reason, not as a second "please retry".
  assert.deepEqual(await browser.evaluate("(() => { const button = document.querySelector('[data-ui-client-retry]'); return [button.textContent, button.title]; })()"),
    ["重新加载", "插件界面的程序没有从本机服务取到。"]);
  assert.deepEqual(first, [
    { attribute: "inert", oldValue: null },
    { attribute: "aria-busy", oldValue: null },
    { attribute: "data-ui-client-state", oldValue: null },
    { attribute: "inert", oldValue: "" },
    { attribute: "aria-busy", oldValue: "true" },
    { attribute: "data-ui-client-state", oldValue: "loading" },
  ], "the frame owns one cycle: guard on, then off and failed; it never drops the deferred marker on failure");
  await browser.evaluate(`(() => { globalThis.__mwGuardRecords = []; })()`);
  await browser.click("[data-ui-client-retry]");
  // The retry goes back through the deferred client's own guard write first, so the frame still owns nothing.
  await browser.waitFor("globalThis.__mwGuardRecords.length >= 6 && document.querySelector('[data-work-surface=lingguang]')?.dataset.uiClientState === 'failed' && !!document.querySelector('[data-ui-client-retry]')", 30_000);
  const second = await guardWrites(browser);
  assert.equal(clientRequests, 2);
  assert.deepEqual(second, [
    { attribute: "inert", oldValue: null },
    { attribute: "aria-busy", oldValue: null },
    { attribute: "data-ui-client-state", oldValue: "failed" },
    { attribute: "inert", oldValue: "" },
    { attribute: "aria-busy", oldValue: "true" },
    { attribute: "data-ui-client-state", oldValue: "loading" },
  ], "the retry writes the same single cycle again; the frame adds nothing");
  t.diagnostic(`RAC-1490: failed load ${clientRequests} bundle requests, ${first.length}+${second.length} observable guard writes`);
});

const failedGuardCycle = (previous: string | null) => [
  { attribute: "inert", oldValue: null },
  { attribute: "aria-busy", oldValue: null },
  { attribute: "data-ui-client-state", oldValue: previous },
  { attribute: "inert", oldValue: "" },
  { attribute: "aria-busy", oldValue: "true" },
  { attribute: "data-ui-client-state", oldValue: "loading" },
];

/** Only the new retry journeys use this fixture; the original seven cases keep their setup and assertions. */
async function failedMainSurface(t: import("node:test").TestContext, holdSecond = false) {
  const browser = await openGoalBrowser(t, true); if (!browser) return null;
  await pluginFrameBrowser(t, browser, "lingguang");
  const handlers = browser.server.listeners("request");
  let requests = 0, release: (() => void) | undefined;
  let arrived!: () => void;
  const held = new Promise<void>(resolve => { arrived = resolve; });
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    if (request.url === "/assets/molis-work-plugins/lingguang.js") {
      requests++;
      const fail = () => { if (!response.destroyed && !response.writableEnded) { response.writeHead(503, { "content-type": "text/javascript; charset=utf-8" }); response.end(""); } };
      if (holdSecond && requests === 2) { release = fail; arrived(); } else fail();
      return;
    }
    for (const handler of handlers) handler.call(browser.server, request, response);
  });
  const releaseHeld = () => { release?.(); release = undefined; };
  t.after(() => { releaseHeld(); browser.server.removeAllListeners("request"); });
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await watchGuardWrites(browser);
  await browser.click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await browser.waitFor("document.querySelector('[data-work-surface=lingguang]')?.dataset.uiClientState === 'failed' && !!document.querySelector('[data-ui-client-retry]')", 30_000);
  assert.equal(requests, 1);
  assert.deepEqual(await guardWrites(browser), failedGuardCycle(null));
  await browser.evaluate(`(() => {
    const root = document.querySelector('[data-work-surface=lingguang]'), button = root.querySelector('[data-ui-client-retry]');
    globalThis.__retryOwner = { root, button, notice: button.parentElement, pane: root.closest('[data-tab-pane]') };
    globalThis.__mwGuardRecords = [];
  })()`);
  return { browser, requests: () => requests, releaseHeld, held };
}

async function retrySurface(browser: GoalBrowser) {
  return browser.evaluate<{ sameRoot: boolean; samePane: boolean; rootCount: number; state: string; inert: boolean; busy: boolean; deferred: boolean; oldNoticeConnected: boolean; buttons: Array<{ original: boolean; owned: boolean; hit: boolean }> }>(`(() => {
    const saved = globalThis.__retryOwner, roots = [...document.querySelectorAll('[data-work-surface=lingguang]')], root = roots[0];
    return { sameRoot: root === saved.root, samePane: root.closest('[data-tab-pane]') === saved.pane && saved.pane.classList.contains('is-focused'), rootCount: roots.length,
      state: root.dataset.uiClientState, inert: root.inert, busy: root.hasAttribute('aria-busy'), deferred: root.hasAttribute('data-deferred-surface'), oldNoticeConnected: saved.notice.isConnected,
      buttons: [...document.querySelectorAll('[data-ui-client-retry]')].map(button => { const box = button.getBoundingClientRect(); return { original: button === saved.button,
        owned: button.closest('[data-work-surface]') === saved.root, hit: button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) }; }) };
  })()`);
}

// RAC-2794/2795/2796/2797: a legitimate second open may load again, but it replaces its own failure notice.
test("RAC-2794 RAC-2797: reopening a failed plugin tab and then retrying runs three owned cycles with one usable notice", { timeout: 90_000 }, async t => {
  const fixture = await failedMainSurface(t, true); if (!fixture) return;
  const { browser } = fixture;
  try {
    assert.deepEqual(await retrySurface(browser), { sameRoot: true, samePane: true, rootCount: 1, state: "failed", inert: false, busy: false, deferred: true,
      oldNoticeConnected: true, buttons: [{ original: true, owned: true, hit: true }] });
    await browser.click('[data-titlebar-tabs] [data-tab-kind="plugin"][data-plugin="lingguang"] .tab-item-trigger');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([fixture.held, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The reopened plugin did not request its client")), 10_000); })]); }
    finally { clearTimeout(timer); }
    assert.equal(fixture.requests(), 2);
    assert.deepEqual(await retrySurface(browser), { sameRoot: true, samePane: true, rootCount: 1, state: "loading", inert: true, busy: true, deferred: true,
      oldNoticeConnected: false, buttons: [] }, "a new mount removes only its root's old failure notice before loading");
    assert.deepEqual(await guardWrites(browser), failedGuardCycle("failed").slice(0, 3));
    fixture.releaseHeld();
    await browser.waitFor("globalThis.__mwGuardRecords.length >= 6 && globalThis.__retryOwner.root.dataset.uiClientState === 'failed'", 30_000);
    assert.deepEqual(await guardWrites(browser), failedGuardCycle("failed"));
    assert.deepEqual(await retrySurface(browser), { sameRoot: true, samePane: true, rootCount: 1, state: "failed", inert: false, busy: false, deferred: true,
      oldNoticeConnected: false, buttons: [{ original: false, owned: true, hit: true }] });
    await browser.evaluate("globalThis.__mwGuardRecords = []");
    await browser.click("[data-ui-client-retry]");
    await browser.waitFor("globalThis.__mwGuardRecords.length >= 6 && globalThis.__retryOwner.root.dataset.uiClientState === 'failed'", 30_000);
    assert.equal(fixture.requests(), 3);
    assert.deepEqual(await guardWrites(browser), failedGuardCycle("failed"));
    assert.deepEqual(await retrySurface(browser), { sameRoot: true, samePane: true, rootCount: 1, state: "failed", inert: false, busy: false, deferred: true,
      oldNoticeConnected: false, buttons: [{ original: false, owned: true, hit: true }] });
  } finally { fixture.releaseHeld(); }
});

// RAC-2794/2795/2796/2797: applying real refreshed data preserves a failed surface until an explicit retry.
test("RAC-2794 RAC-2797: a real background Goal refresh preserves the failed plugin and its next retry", { timeout: 90_000 }, async t => {
  const { boardSnapshot } = await import("./fixtures/goal-application.js");
  const fixture = await failedMainSurface(t); if (!fixture) return;
  const { browser } = fixture, prefix = `/projects/${browser.projectId}`, goalId = "RETRY-REFRESH";
  const before = boardSnapshot(browser.store, browser.projectId!);
  try {
    await browser.evaluate(`(() => {
      const original = fetch.bind(globalThis); globalThis.__retryOriginalFetch = globalThis.fetch;
      let held = false;
      globalThis.fetch = async (input, options) => {
        const response = await original(input, options);
        const pathname = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
        if (!held && pathname === ${JSON.stringify(prefix + "/api/board/refresh")} && response.ok) {
          const body = await response.clone().text(), parsed = new DOMParser().parseFromString(body, 'text/html');
          if (parsed.querySelector('.tree-node[data-select-goal="${goalId}"]')) {
            held = true; globalThis.__retryRefreshCursor = JSON.parse(parsed.querySelector('#molis-work-data').textContent).snapshot.cursor;
            globalThis.__retryRefreshHeld = true;
            await new Promise(resolve => { globalThis.__retryReleaseRefresh = resolve; });
            globalThis.__retryRefreshDelivered = true;
          }
        }
        return response;
      };
    })()`);
    await browser.web.post(prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", {
      goal_id: goalId, title: goalId, outcome: "Appear after another user's update", why: "Verify a real background refresh",
      business_logic: "Refresh the directory without reopening its failed plugin", priority: 10, acceptance_criteria: ["The new Goal appears while the plugin still offers retry"],
    });
    const afterWrite = boardSnapshot(browser.store, browser.projectId!);
    assert.ok(afterWrite.cursor > before.cursor);
    assert.ok(afterWrite.goals.some(goal => goal.goal_id === goalId));
    await browser.evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
    await browser.waitFor("globalThis.__retryRefreshHeld === true", 10_000);
    assert.equal(fixture.requests(), 1); assert.deepEqual(await guardWrites(browser), []);
    await browser.evaluate("globalThis.__retryReleaseRefresh()");
    await browser.waitFor(`globalThis.__retryRefreshDelivered === true && Number(JSON.parse(document.querySelector('#molis-work-data').textContent).snapshot.cursor) === Number(globalThis.__retryRefreshCursor) && !!document.querySelector('.tree-node[data-select-goal="${goalId}"]')`, 10_000);
    assert.ok(await browser.evaluate<number>("Number(globalThis.__retryRefreshCursor)") >= afterWrite.cursor);
    assert.deepEqual(boardSnapshot(browser.store, browser.projectId!), afterWrite, "refresh only projects the external Goal write; it adds no business history");
    assert.deepEqual(await guardWrites(browser), [], "restoring the same failed surface after a completed refresh must not start another guard cycle");
    assert.equal(fixture.requests(), 1);
    assert.deepEqual(await retrySurface(browser), { sameRoot: true, samePane: true, rootCount: 1, state: "failed", inert: false, busy: false, deferred: true,
      oldNoticeConnected: true, buttons: [{ original: true, owned: true, hit: true }] });
    await browser.click("[data-ui-client-retry]");
    await browser.waitFor("globalThis.__mwGuardRecords.length >= 6 && globalThis.__retryOwner.root.dataset.uiClientState === 'failed'", 30_000);
    assert.equal(fixture.requests(), 2); assert.deepEqual(await guardWrites(browser), failedGuardCycle("failed"));
    assert.deepEqual(await retrySurface(browser), { sameRoot: true, samePane: true, rootCount: 1, state: "failed", inert: false, busy: false, deferred: true,
      oldNoticeConnected: false, buttons: [{ original: false, owned: true, hit: true }] });
  } finally {
    await browser.evaluate("globalThis.__retryReleaseRefresh?.(); if (globalThis.__retryOriginalFetch) globalThis.fetch = globalThis.__retryOriginalFetch");
  }
});
