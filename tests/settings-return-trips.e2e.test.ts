import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// Return trips through the settings, in the browser (specs/draft-and-return/spec.md §7: DRT-03, DRT-05, DRT-06, DRT-10, DRT-15, DRT-20, DRT-22,
// DRT-23, DRT-25, and S-return-trip-source ④). The
// page is Schedule's, opened with no text model; its client host is caught as the page gets it, so the test calls `host.returns`
// the way a plugin does. The model is saved the way a person saves one, against the stand-in provider on 127.0.0.1, and only the
// owner's reading of the model directory settles a trip. DRT-06 and DRT-15 run in the default single pane and with the page in a split.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { saveFirstModel, standInKey } from "./fixtures/first-model-browser.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openWork, readWork, sendBrowser } from "./fixtures/assistant-send-journey.js";
import { REVIEW_EVIDENCE, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const SURFACE = builtinPluginUuid("schedule");
/** Every Schedule document, and Shelf's side view (DRT-25's side cell), keeps the host it was given, so the test can call `host.returns` in it. */
const CATCH_HOST = `window.molisWorkbenchPluginFactories=new Proxy({}, {
  set(target,key,value){target[key]=[${JSON.stringify(SURFACE)},${JSON.stringify(SHELF_PLUGIN_ID)}].includes(key)?host=>{window.pageHost=host;return value(host)}:value;return true}
});`;
const SHELF_TAB = `plugin:${SHELF_PLUGIN_ID}/side`;
const CARRY = { draft_key: "composer:task-1", step: "send" };

type Frame = Awaited<ReturnType<typeof pluginFrameBrowser>>;
type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;

/** A screenshot of the whole window into the ignored review folder (`draft-and-return/<name>.png`). */
async function shoot(browser: Pick<Browser, "command" | "sessionId">, name: string): Promise<void> {
  if (!shouldSaveReviewScreenshots()) return;
  const directory = join(process.cwd(), REVIEW_EVIDENCE, "draft-and-return");
  await mkdir(directory, { recursive: true });
  const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
  await writeFile(join(directory, name + ".png"), Buffer.from(shot.data, "base64"));
}
const closeCover = "[...document.querySelectorAll('[data-cover-close]')].find(button => button.checkVisibility())?.click()";

async function open(t: TestContext, layout: "single" | "split") {
  const standIn = await startModelStandIn(standInKey);
  t.after(() => standIn.close());
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return null;
  await browser.setViewport(1440, 960);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  // In a single-document CSS Grid split both panes host their own Layer 2 Schedule iframe in the top document:
  // `pane` is the first pane's Schedule iframe, `other` is the second's.
  const main = await pluginFrameBrowser(t, browser, SURFACE);
  const pane = await pluginFrameBrowser(t, browser, SURFACE, undefined, `[data-tab-pane]:nth-of-type(1) iframe[data-plugin-frame=${JSON.stringify(SURFACE)}]`);
  const side = await pluginFrameBrowser(t, browser, SHELF_PLUGIN_ID, `[data-side-body=${JSON.stringify(SHELF_TAB)}] iframe`);
  const other = await pluginFrameBrowser(t, browser, SURFACE, undefined, `[data-tab-pane]:nth-of-type(2) iframe[data-plugin-frame=${JSON.stringify(SURFACE)}]`);
  await pluginFrameInitScript(t, browser, CATCH_HOST);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${SURFACE}` }, browser.sessionId));
  await browser.surfaceReady(SURFACE);
  await main.waitFor("window.pageHost?.returns", 15_000);
  if (layout === "split") {
    await browser.click("[data-layout-open]"); // 07-S2: the window's one layout button at the titlebar's end
    await browser.click("[data-layout-split=right]");
    await browser.waitFor("document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelectorAll('iframe.tab-content-frame').length === 0", 10_000);
    await pane.waitFor("window.pageHost?.returns", 20_000);
    await other.waitFor("window.pageHost?.returns", 20_000);
  }
  /** The page the trip goes from: the split's own pane, or the page itself in the single pane. */
  const source: Frame = layout === "split" ? pane : main;
  const settingsShown = () => browser.evaluate<boolean>("document.body.dataset.desktopSurface === 'settings'");
  const trips = () => browser.evaluate<string>("sessionStorage.getItem('molis-work:return-trips') || ''");
  /** Calls `host.returns.go` in a page and keeps how it ends on `window.went`. */
  const go = (frame: Frame, need: unknown, carry: unknown, abort = false) => frame.evaluate(`(() => {
    window.went = undefined; window.stop = new AbortController();
    pageHost.returns.go(${JSON.stringify(need)}, ${JSON.stringify(carry)}, ${abort ? "{ signal: window.stop.signal }" : "undefined"})
      .then(outcome => { window.went = outcome; }, error => { window.went = { error: error.name === "AbortError" ? "AbortError" : error.message }; });
  })()`);
  const went = (frame: Frame) => frame.evaluate<unknown>("window.went ?? null");
  /** `host.returns.arrived()` in a page; settles directly to the carried trip, null, or an error object. */
  const arrived = (frame: Frame) => frame.evaluate<unknown>("pageHost.returns.arrived().catch(error => ({ error: error.message }))", 15_000);
  return { browser, standIn, main, pane, other, side, source, settingsShown, trips, go, went, arrived };
}

for (const layout of ["single", "split"] as const) {
  test(`DRT-15 (${layout}) a go that carries more than names, needs something else or comes from a hidden page is refused, and the settings do not open`, { timeout: 120_000 }, async t => {
    const at = await open(t, layout);
    if (!at) return;
    const { browser, source, settingsShown, trips, go, went } = at;
    const refused = [
      [{ kind: "model" }, { step: "has space" }],
      [{ kind: "model" }, { draft_key: "x".repeat(257) }],
      [{ kind: "model" }, { ...CARRY, text: "the draft itself" }],
      [{ kind: "model" }, { object: { kind: "task", id: "t\u0001" } }],
      [{ kind: "connection", service_id: "github" }, CARRY],
      [{ kind: "setup", authorization_id: "a-1" }, CARRY],
    ] as const;
    for (const [need, carry] of refused) {
      await go(source, need, carry);
      await source.waitFor("window.went !== undefined");
      assert.deepEqual(await went(source), { error: "Unavailable" }, JSON.stringify([need, carry]));
      assert.equal(await settingsShown(), false, "the settings stay closed: " + JSON.stringify([need, carry]));
      assert.equal(await trips(), "", "no trip is kept");
    }
    // A page the person cannot see asks nothing: with the settings over it, its go is refused and opens no trip.
    await browser.evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/appearance' } }))");
    await browser.waitFor("document.body.dataset.desktopSurface === 'settings'");
    await go(source, { kind: "model" }, CARRY);
    await source.waitFor("window.went !== undefined");
    assert.deepEqual(await went(source), { error: "Unavailable" }, "a hidden page's go is refused");
    assert.doesNotMatch(await trips(), /composer:task-1/u, "the hidden page's trip was not opened");
  });

  test(`DRT-06 (${layout}) a reload in the settings keeps the bar; the page mounted again gets ready with its carry once, then null`, { timeout: 150_000 }, async t => {
    const at = await open(t, layout);
    if (!at) return;
    const { browser, standIn, source, trips, go, arrived } = at;
    await go(source, { kind: "model" }, CARRY);
    await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
    // The trip holds names only: no draft text, no key, no address.
    const stored = await trips();
    assert.match(stored, /composer:task-1/u);
    assert.doesNotMatch(stored, /https?:|api_key|the draft/u, stored);
    await browser.reloadPage();
    await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 20_000);
    await saveFirstModel(browser, standIn.baseUrl);
    await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 20_000);
    await source.waitFor("window.pageHost?.returns", 20_000);
    assert.deepEqual(await arrived(source), { status: "ready", carry: CARRY }, "the page mounted again gets the trip it opened");
    assert.equal(await arrived(source), null, "a second arrived() is null");
    assert.equal(await trips(), "", "the claimed trip is gone");
  });

  test(`DRT-06 (${layout}) a trip settled before a reload is claimed by the page mounted after it`, { timeout: 150_000 }, async t => {
    const at = await open(t, layout);
    if (!at) return;
    const { browser, standIn, source, go, arrived } = at;
    await go(source, { kind: "model" }, CARRY);
    await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
    // The page that asked goes with the reload; the trip is settled with nobody waiting, and kept for the page's next mount.
    await browser.reloadPage();
    await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 20_000);
    await saveFirstModel(browser, standIn.baseUrl);
    await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 20_000);
    await browser.reloadPage();
    await source.waitFor("window.pageHost?.returns", 20_000);
    assert.deepEqual(await arrived(source), { status: "ready", carry: CARRY });
    assert.equal(await arrived(source), null);
  });
}

test("DRT-05 a go with a draft key and a step answers ready with its carry once the model is saved, and not_ready when the person goes back first", { timeout: 150_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, standIn, source, go, went, trips } = at;
  await go(source, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  // Going back before anything is saved: the step is not done, the carry comes back.
  await browser.click("[data-settings-return-bar] [data-return-bar-back]");
  await source.waitFor("window.went !== undefined", 15_000);
  assert.deepEqual(await went(source), { status: "not_ready", carry: CARRY });
  assert.equal(await browser.evaluate("document.body.dataset.desktopSurface"), SURFACE);
  assert.equal(await trips(), "");
  // Again, and the model is saved: the settings close onto the page and it gets ready with the same carry.
  await go(source, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
  await saveFirstModel(browser, standIn.baseUrl);
  await source.waitFor("window.went !== undefined", 20_000);
  assert.deepEqual(await went(source), { status: "ready", carry: CARRY });
  assert.equal(await browser.evaluate("document.body.dataset.desktopSurface"), SURFACE, "the settings closed onto the page");
  assert.match(await browser.evaluate<string>("document.querySelector('[data-toast]')?.textContent || ''"), /模型已连接/u);
});

test("DRT-22 a page that ended its go gets nothing, nor does its next arrived(); the saved model stays in the settings", { timeout: 150_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, standIn, source, go, went, arrived } = at;
  await go(source, { kind: "model" }, CARRY, true);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
  await source.evaluate("window.stop.abort()");
  await source.waitFor("window.went !== undefined");
  assert.deepEqual(await went(source), { error: "AbortError" });
  await browser.waitFor("!document.querySelector('[data-settings-return-bar]')", 10_000);
  await saveFirstModel(browser, standIn.baseUrl);
  await browser.waitFor("/连接检查通过|已保存/.test(document.querySelector('[data-model-status]')?.textContent || '')", 20_000);
  assert.equal(await browser.evaluate("document.body.dataset.desktopSurface"), "settings", "with no trip the settings stay where they are");
  await browser.evaluate("[...document.querySelectorAll('[data-cover-close]')].find(button => button.checkVisibility())?.click()");
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 10_000);
  assert.equal(await arrived(source), null, "the page that left gets nothing on its next arrived()");
});

test("DRT-25 two panes with the same page: the result goes to the pane that asked, the other pane's arrived() is null", { timeout: 150_000 }, async t => {
  const at = await open(t, "split");
  if (!at) return;
  const { browser, standIn, pane, other, go, went, arrived } = at;
  await go(pane, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
  await saveFirstModel(browser, standIn.baseUrl);
  await pane.waitFor("window.went !== undefined", 20_000);
  assert.deepEqual(await went(pane), { status: "ready", carry: CARRY }, "the pane that asked gets the result");
  assert.equal(await arrived(other), null, "the same page in the other pane gets nothing");
});

test("DRT-25 a page in the side cell: its go still waiting gets the result; it has no place, so a rebuilt one's arrived() gets nothing", { timeout: 150_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, standIn, side, go, went, arrived } = at;
  const openShelf = async () => {
    // Scheme C: the side opens from its switch and picks a view from the side-ear list (handled by click()).
    await browser.click(`[data-side-tabs] [role=tab][data-side-tab="${SHELF_TAB}"]`);
    await browser.waitFor(`document.body.dataset.sideOpen === 'true' && document.querySelector('[data-side-tabs] [role=tab][aria-selected=true]')?.dataset.sideTab === ${JSON.stringify(SHELF_TAB)}`, 10_000);
    await side.waitFor("window.pageHost?.returns", 20_000);
  };
  await openShelf();
  await go(side, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
  assert.match(await browser.evaluate<string>("sessionStorage.getItem('molis-work:return-trips') || ''"), /"place":null/u, "the side cell is no place");
  await saveFirstModel(browser, standIn.baseUrl);
  await side.waitFor("window.went !== undefined", 20_000);
  assert.deepEqual(await went(side), { status: "ready", carry: CARRY }, "the go still waiting gets the result");
  assert.equal(await browser.evaluate("sessionStorage.getItem('molis-work:return-trips')"), null, "with no place to keep it for, the trip is gone once settled");
  // Again, and the side view is rebuilt (the tab reloaded) before the person goes back: the rebuilt view's arrived() gets nothing.
  await go(side, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
  await browser.reloadPage();
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 20_000);
  await browser.click("[data-settings-return-bar] [data-return-bar-back]");
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 15_000);
  await openShelf();
  assert.equal(await arrived(side), null);
});

test("DRT-10 the Assistant's 继续接入 opens the connections page for the work shown; once connected the settings close onto that work", { timeout: 150_000 }, async t => {
  const browser = await sendBrowser(t, false);
  if (!browser) return;
  // A setup the person runs from a card: its result names the authorization and gives 继续接入.
  const offered = await browser.evaluate<{ work_id: string; card: { card_id: string } }>(`fetch('/projects/${browser.projectId}/api/assistant/cards', {
    method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ message_id: crypto.randomUUID(), source: { surface: '${builtinPluginUuid("pages")}', title: 'Pages' },
      card: { title: '接入工作服务', summary: '准备工作服务的接入', reference: { capability_id: 'connectors.setup.prepare', version: 1, provider_id: 'system.connectors' },
        input: { service_id: 'model-api', method: 'token', display_name: 'Work service' } } })
  }).then(async r => { const body = await r.json(); if (!r.ok) throw new Error(JSON.stringify(body)); return body; })`);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await openWork(browser, offered.work_id);
  const card = `[data-assistant-thread] > [data-card="${offered.card.card_id}"]`;
  await browser.click(`${card} [data-ix-action="run"]`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(card)})?.dataset.status === 'done' && document.querySelector(${JSON.stringify(card + " a[data-return-setup]")})`, 20_000);
  const authorization = await browser.evaluate<string>(`document.querySelector(${JSON.stringify(card + " a[data-return-setup]")}).dataset.returnSetup`);
  // The connection card under the result may hide the link; the link is pressed as it is when the card cannot be drawn.
  await browser.evaluate(`document.querySelector(${JSON.stringify(card + " a[data-return-setup]")}).click()`);
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings' && document.querySelector('[data-settings-return-bar]')", 15_000);
  const trip = await browser.evaluate<{ from: unknown; need: unknown; claim: boolean }>(`Object.values(JSON.parse(sessionStorage.getItem("molis-work:return-trips")))[0][0]`);
  assert.deepEqual({ from: trip.from, need: trip.need, claim: trip.claim }, { from: { kind: "assistant", work_id: offered.work_id }, need: { kind: "setup", authorization_id: authorization }, claim: false },
    "the trip is the work shown, waiting for the authorization the Host named");
  assert.match(await browser.evaluate<string>("document.querySelector('[data-return-bar-title]')?.textContent || ''"), /助理/u);
  // The person finishes the setup in the protected form the connections page shows for it: the settings close onto the work.
  const form = `[data-work-surface=settings] [data-connector-auth="model-api"]`;
  await browser.waitFor(`[...document.querySelectorAll(${JSON.stringify(form)})].some(node => node.checkVisibility())`, 15_000);
  await browser.evaluate(`(() => { const box = [...document.querySelectorAll(${JSON.stringify(form)})].find(node => node.checkVisibility());
    const field = box.querySelector('[data-connector-token]'); field.value = 'fixture-return-trip-setup-value'; field.dispatchEvent(new Event('input', { bubbles: true }));
    box.requestSubmit(); })()`);
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 20_000);
  assert.equal(await browser.evaluate(CURRENT_WORK), offered.work_id, "the Assistant shows the work again");
  assert.match(await browser.evaluate<string>("document.querySelector('[data-toast]')?.textContent || ''"), /已经连上，回到「助理」/u);
  assert.equal(await browser.evaluate("sessionStorage.getItem('molis-work:return-trips')"), null, "the trip is settled and gone");
  assert.equal((await readWork(browser, offered.work_id)).work.work_id, offered.work_id);
});

test("DRT-20 the return bar is the top of the settings' own column, on their ground, with room under it, in both themes and three widths", { timeout: 150_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, source, go } = at;
  await go(source, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  /** Where the bar sits: its parent, the ground behind it against the settings' own, its edges against the column and the heading under it. */
  const measure = () => browser.evaluate<{ parent: boolean; under: number; left: number; right: number; inside: boolean; button: number }>(`(() => {
    const bar = document.querySelector('[data-settings-return-bar]'), content = bar.parentElement;
    const box = bar.getBoundingClientRect(), next = bar.nextElementSibling.getBoundingClientRect(), column = content.getBoundingClientRect();
    const back = bar.querySelector('[data-return-bar-back]').getBoundingClientRect(), words = bar.querySelector('[data-return-bar-body]').getBoundingClientRect();
    return { parent: content.matches("[data-settings-stage-body]"),
      under: Math.round(next.top - box.bottom), left: Math.round(box.left - next.left), right: Math.round(next.right - box.right),
      inside: box.top >= column.top && box.bottom <= column.bottom, button: Math.round(back.top - words.bottom) };
  })()`);
  for (const theme of ["light", "dark"] as const) {
    await browser.evaluate(`(() => { document.documentElement.dataset.theme = ${JSON.stringify(theme)}; document.documentElement.dataset.resolvedTheme = ${JSON.stringify(theme)}; })()`);
    for (const [width, height] of [[1440, 960], [1024, 768], [375, 812]] as const) {
      await browser.setViewport(width, height);
      await new Promise(resolve => setTimeout(resolve, 150));
      const at = await measure();
      assert.equal(at.parent, true, "the bar is in the settings' own column");
      assert.ok(at.under >= 16 && at.under <= 24, `room under the bar: ${at.under}px at ${width}`);
      assert.deepEqual([at.left, at.right], [0, 0], `the bar lines up with the settings under it at ${width}`);
      assert.ok(at.inside, `the bar is whole, not cut, at ${width}`);
      assert.ok(at.button >= 0, `the button is under the words at ${width}`);
      await shoot(browser, `return-bar-${theme}-${width}`);
    }
  }
});

test("DRT-23 and DRT-03 the person closes the settings themselves: read once, then not_ready or ready; already set up, the settings never close on their own", { timeout: 180_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, standIn, source, go, went, trips } = at;
  // Every settled announcement is counted: closing goes through the cover's own change once, never again from the close itself.
  await browser.evaluate("window.settledSeen = []; document.addEventListener('molis-work:return-settled', event => settledSeen.push(event.detail.status))");
  await go(source, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  await browser.evaluate(closeCover);
  await source.waitFor("window.went !== undefined", 15_000);
  assert.deepEqual(await went(source), { status: "not_ready", carry: CARRY }, "closed with nothing set up: not ready, the carry back");
  assert.deepEqual(await browser.evaluate("settledSeen"), ["not_ready"]);
  assert.equal(await trips(), "");
  // The model is set up on a trip of its own (DRT-05's way), so the next trip opens with its need already met.
  await go(source, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
  await saveFirstModel(browser, standIn.baseUrl);
  await source.waitFor("window.went?.status === 'ready'", 20_000);
  await browser.evaluate("settledSeen.length = 0");
  // DRT-03: already set up when it opened, the bar says to go back when done, and saving does not close the settings.
  await go(source, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'look'", 15_000);
  assert.match(await browser.evaluate<string>("document.querySelector('[data-settings-return-bar]').textContent"), /看完点「回去」/u);
  assert.equal(await browser.evaluate("document.querySelector('[data-return-bar-back] [data-slot=button-label]').textContent"), "回去");
  // Wait for model settings to finish hydrating and flush animation frames/microtasks — settings must stay open in look state.
  await browser.waitFor("Boolean(document.querySelector('[data-model-settings]'))", 15_000);
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await browser.evaluate("document.body.dataset.desktopSurface"), "settings", "a need met at the start never closes the settings on its own");
  assert.deepEqual(await browser.evaluate("settledSeen"), [], "a need met at the start never settles on its own");
  // DRT-23: the person closes them: the need is read once and the page gets ready.
  await browser.evaluate(closeCover);
  await source.waitFor("window.went !== undefined", 15_000);
  assert.deepEqual(await went(source), { status: "ready", carry: CARRY });
  assert.deepEqual(await browser.evaluate("settledSeen"), ["ready"], "settled once");
});

async function moveSchedule(t: TestContext, browser: Browser) {
  const own = await browser.evaluate<string>("document.querySelector('[data-titlebar-tabs] .tab-item[aria-current]').dataset.tabId");
  await browser.evaluate(`document.querySelector('[data-titlebar-tabs] .tab-item[aria-current]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 20 }))`);
  await browser.waitFor("document.querySelector('[data-tab-menu-action=to-side]')?.checkVisibility()", 10_000);
  await browser.click("[data-tab-menu-action=to-side]");
  const selector = `#side-panel [data-side-pane-tab="${own}"] > [data-pane-tab="${own}"] > iframe[data-plugin-frame="${SURFACE}"]`;
  const moved = await pluginFrameBrowser(t, browser, SURFACE, undefined, selector);
  await moved.waitFor("window.pageHost?.returns && pageHost.scope.visible");
  assert.equal(await moved.evaluate("pageHost.placeKey"), own);
  return { own, moved };
}

test("DRT-25 cancelling a moved tab's return leaves no claim when settings closes", { timeout: 120_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, go, went, arrived, trips } = at;
  const { moved } = await moveSchedule(t, browser);
  await go(moved, { kind: "model" }, CARRY, true);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')");
  await moved.evaluate("window.stop.abort()");
  await moved.waitFor("window.went !== undefined");
  assert.deepEqual(await went(moved), { error: "AbortError" });
  await browser.waitFor("!document.querySelector('[data-settings-return-bar]')");
  await browser.evaluate(closeCover);
  await moved.waitFor("pageHost.scope.visible");
  assert.equal(await arrived(moved), null);
  assert.equal(await trips(), "");
});

test("DRT-25 a moved tab keeps its own return across reload, with another copy in the grid", { timeout: 150_000 }, async t => {
  const at = await open(t, "split");
  if (!at) return;
  const { browser, pane, go, arrived, trips } = at;
  await browser.click("[data-layout-open]");
  await browser.click("[data-layout-action=to-side]");
  const moved = await pluginFrameBrowser(t, browser, SURFACE, undefined, `#side-panel [data-side-pane-tab] iframe[data-plugin-frame="${SURFACE}"]`);
  await moved.waitFor("window.pageHost?.returns && pageHost.scope.visible");
  const place = await moved.evaluate("pageHost.placeKey");
  assert.notEqual(await pane.evaluate("pageHost.placeKey"), place);
  await go(moved, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'");
  await browser.reloadPage();
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'");
  await browser.evaluate(closeCover);
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'");
  await moved.waitFor("window.pageHost?.returns && pageHost.scope.visible");
  assert.equal(await moved.evaluate("pageHost.placeKey"), place);
  assert.equal(await arrived(pane), null);
  assert.deepEqual(await arrived(moved), { status: "not_ready", carry: CARRY });
  assert.equal(await arrived(moved), null);
  assert.equal(await trips(), "");
});

test("S-return-trip-source ④ a pane naming another pane is put on its own, and a window that is no pane frame opens nothing", { timeout: 150_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, settingsShown, trips, go, went, arrived } = at;
  const { own, moved } = await moveSchedule(t, browser);
  const asked = (paneId: string) => ({ type: "workbench-open-settings", paneId, href: "/settings/models", need: { kind: "setup", authorization_id: "a-1" },
    from: { kind: "page", mount: "m-1", scope: "forged-scope", plugin: SURFACE, surface: SURFACE, place: { pane: "forged-pane", surface: SURFACE } } });
  // No window can act as an object port, even one with the old marker inside the panel.
  // Flush actual window messages behind a FIFO sentinel before removing the forged frames.
  await browser.evaluate(`new Promise(resolve => {
    const sentinel = 'return-trip-sentinel-' + Math.random();
    const onMessage = event => {
      if (event.data !== sentinel) return;
      window.removeEventListener('message', onMessage);
      requestAnimationFrame(() => { forged.remove(); legacy.remove(); requestAnimationFrame(resolve); });
    };
    window.addEventListener('message', onMessage);
    window.postMessage(${JSON.stringify(asked(own))}, location.origin);
    const forged = document.createElement('iframe'); forged.dataset.paneOwner = 'pane-1'; document.body.append(forged);
    const script = forged.contentDocument.createElement('script');
    script.textContent = 'parent.postMessage(' + ${JSON.stringify(JSON.stringify(asked("pane-1")))} + ', parent.location.origin)';
    forged.contentDocument.body.append(script);
    const legacy = document.createElement('iframe'); legacy.dataset.paneOwner = 'side'; document.querySelector('#side-panel').append(legacy);
    legacy.contentDocument.body.append(script.cloneNode(true));
    const retired = [${JSON.stringify(asked("forged-pane"))},
      {type:'workbench-pane-solo'}, {type:'workbench-pane-open', plugin:'home'},
      {type:'workbench-pane-view', view:'forged'}, {type:'workbench-pane-history', delta:-1},
      {type:'workbench-pane-record-gone', plugin:'${SURFACE}', itemId:'forged'},
      {type:'workbench-select-item', plugin:'${SURFACE}', itemId:'forged', quiet:true},
      {type:'workbench-context-attach-run', token:'forged'}];
    for (const data of retired) window.dispatchEvent(new MessageEvent('message', { source: legacy.contentWindow, origin: location.origin, data }));
    window.postMessage(sentinel, location.origin);
  })`);
  assert.equal(await settingsShown(), false, "window messages cannot open settings");
  assert.equal(await browser.evaluate("document.body.hasAttribute('data-side-solo')"), false);
  assert.equal(await moved.evaluate("pageHost.placeKey"), own);
  assert.equal(await trips(), "");
  await go(moved, { kind: "setup", authorization_id: "a-1" }, CARRY);
  await moved.waitFor("window.went !== undefined");
  assert.deepEqual(await went(moved), { error: "Unavailable" });
  assert.equal(await settingsShown(), false);
  assert.equal(await trips(), "");
  await go(moved, { kind: "model" }, CARRY);
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings' && document.querySelector('[data-settings-return-bar]')", 15_000);
  const [trip] = Object.values(JSON.parse(await trips()) as Record<string, Array<{ from: { place: { pane: string } }; need: { kind: string }; claim: boolean }>>)[0]!;
  assert.equal(trip?.from.place.pane, own, "the place is the frame's own pane");
  assert.deepEqual([trip?.need.kind, trip?.claim], ["model", true], "only a model trip over the real page port is claimable");
  await browser.evaluate(closeCover);
  await moved.waitFor("window.went !== undefined");
  assert.deepEqual(await went(moved), { status: "not_ready", carry: CARRY });
  assert.equal(await arrived(moved), null);
  assert.equal(await trips(), "");
});

test("DRT-10 going back from the connections page before connecting: back on the work, nothing redone", { timeout: 150_000 }, async t => {
  const browser = await sendBrowser(t, false);
  if (!browser) return;
  const offered = await browser.evaluate<{ work_id: string; card: { card_id: string } }>(`fetch('/projects/${browser.projectId}/api/assistant/cards', {
    method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ message_id: crypto.randomUUID(), source: { surface: '${builtinPluginUuid("pages")}', title: 'Pages' },
      card: { title: '接入工作服务', summary: '准备工作服务的接入', reference: { capability_id: 'connectors.setup.prepare', version: 1, provider_id: 'system.connectors' },
        input: { service_id: 'model-api', method: 'token', display_name: 'Work service' } } })
  }).then(async r => { const body = await r.json(); if (!r.ok) throw new Error(JSON.stringify(body)); return body; })`);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await openWork(browser, offered.work_id);
  const card = `[data-assistant-thread] > [data-card="${offered.card.card_id}"]`;
  await browser.click(`${card} [data-ix-action="run"]`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(card)})?.dataset.status === 'done' && document.querySelector(${JSON.stringify(card + " a[data-return-setup]")})`, 20_000);
  await browser.evaluate(`document.querySelector(${JSON.stringify(card + " a[data-return-setup]")}).click()`);
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings' && document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  // Not 你写的都还在: the Assistant's trip carries no draft.
  assert.equal(await browser.evaluate("document.querySelector('[data-return-bar-body]').textContent"), "连好后自动回去。");
  await browser.click("[data-settings-return-bar] [data-return-bar-back]");
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 15_000);
  assert.equal(await browser.evaluate(CURRENT_WORK), offered.work_id, "back on the work");
  assert.doesNotMatch(await browser.evaluate<string>("document.querySelector('[data-toast]')?.textContent || ''"), /已经连上/u, "nothing says it connected");
  assert.equal(await browser.evaluate("sessionStorage.getItem('molis-work:return-trips')"), null);
  assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(card)})?.dataset.status`), "done", "the card is not run again");
});

test("DRT-06 switching the language in settings reloads the page; the bar waits in the new language and the page mounted again gets its carry once", { timeout: 150_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, standIn, source, go, arrived, trips } = at;
  await go(source, { kind: "model" }, CARRY);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  // The language choice in the appearance settings saves and reloads in place (总规范第 93 条); the open trip lives in the tab's
  // storage, so it comes back like any reload in the settings.
  await browser.evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/appearance' } }))");
  await browser.waitFor("document.querySelector('a[href^=\"/locale?lang=en\"]')?.checkVisibility()", 15_000);
  await browser.navigate(() => browser.evaluate("setTimeout(() => document.querySelector('a[data-ui-language=en]').click())"));
  await browser.waitFor("document.documentElement.lang.startsWith('en') && document.body.dataset.desktopSurface === 'settings'", 20_000);
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  await browser.waitFor("document.querySelector('[data-return-bar-title]')?.textContent.startsWith('From ')");
  await browser.evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/models' } }))");
  await saveFirstModel(browser, standIn.baseUrl);
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 20_000);
  await source.waitFor("window.pageHost?.returns", 20_000);
  assert.deepEqual(await arrived(source), { status: "ready", carry: CARRY }, "the page mounted again gets the trip it opened");
  assert.equal(await arrived(source), null, "the carried draft is delivered only once");
  assert.equal(await trips(), "");
});

// S-return-trip-source / S-return-trip-destination / S-return-trip-delivery browser refusals
// (folded from tests/security-invariants-return-trips.e2e.test.ts):
const RETURN_TRIPS_KEY = "molis-work:return-trips";

async function openSecurityTrip(t: TestContext) {
  const at = await open(t, "single");
  if (!at) return null;
  const { browser, standIn, source: page } = at;
  const project = browser.projectId!;
  const go = () => at.go(page, { kind: "model" }, CARRY);
  const arrived = (waitMs = 3000) => page.evaluate<unknown>(`new Promise(resolve => { pageHost.returns.arrived().then(resolve, error => resolve({ error: error.message })); setTimeout(() => resolve("waiting"), ${waitMs}); })`, 15_000);
  const stored = async () => JSON.parse(await browser.evaluate<string>(`sessionStorage.getItem(${JSON.stringify(RETURN_TRIPS_KEY)}) || "{}"`))[project] as Array<Record<string, unknown>> | undefined;
  const store = (items: unknown[]) => browser.evaluate(`sessionStorage.setItem(${JSON.stringify(RETURN_TRIPS_KEY)}, ${JSON.stringify(JSON.stringify({ [project]: items }))})`);
  const opened = async () => {
    await go();
    await browser.waitFor("document.querySelector('[data-settings-return-bar]')", 15_000);
    const items = await stored();
    assert.equal(items?.length, 1, JSON.stringify(items));
    return items![0]!;
  };
  const settledAs = async (change: (trip: Record<string, unknown>) => Record<string, unknown>) => {
    const trip = await opened(), now = await browser.evaluate<number>("Date.now()");
    await store([change({ ...trip, outcome: { status: "ready", at: now }, expires_at: now + 60 * 60 * 1000 })]);
    await browser.reloadPage();
    await browser.evaluate(closeCover);
    await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 15_000);
    await page.waitFor("window.pageHost?.returns", 20_000);
    return arrived();
  };
  return { browser, standIn, page, go, arrived, stored, store, opened, settledAs };
}

test("S-return-trip-source a page's own storage never reaches the return trips: the same key lands under the page's prefix", { timeout: 120_000 }, async t => {
  const at = await openSecurityTrip(t);
  if (!at) return;
  const { browser, page, arrived } = at;
  const forged = JSON.stringify({ [browser.projectId!]: [{ v: 1, id: "forged", outcome: { status: "ready", at: 1 } }] });
  await page.evaluate(`["molis-work:return-trips", "molis-work:return-window", "molis-work:return-window-handoff"].forEach(key => sessionStorage.setItem(key, ${JSON.stringify(forged)}))`);
  await browser.waitFor(`Array.from({length:sessionStorage.length},(_,index)=>sessionStorage.key(index)).filter(key=>key!==null).some(key => key.startsWith("molis-plugin-page:") && key.endsWith(":molis-work:return-trips"))`, 10_000);
  assert.equal(await browser.evaluate(`sessionStorage.getItem("molis-work:return-trips")`), null, "the outer key is untouched");
  assert.notEqual(await browser.evaluate(`sessionStorage.getItem("molis-work:return-window")`), forged, "the window number is the outer document's own");
  assert.equal(await arrived(), null, "nothing the page wrote is handed back to it");
});

test("S-return-trip-destination a settings address with return= opens no trip, and a stored trip given an address or a script surface is dropped whole", { timeout: 180_000 }, async t => {
  const at = await openSecurityTrip(t);
  if (!at) return;
  const { browser, stored, settledAs } = at;
  assert.equal(await settledAs(trip => ({ ...trip, href: "https://evil.example/" })), null, "a trip with an address is dropped");
  assert.equal(await settledAs(trip => ({ ...trip, from: { ...trip.from as object, surface: "javascript:alert(1)" } })), null, "a trip with a script surface is dropped");
  assert.deepEqual(await settledAs(trip => trip), { status: "ready", carry: CARRY }, "the same trip unchanged is handed back");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?settingsPath=${encodeURIComponent("/settings/models?return=https://evil.example")}` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings'", 15_000);
  assert.equal(await browser.evaluate("document.querySelector('[data-settings-return-bar]')"), null, "an address opens no trip");
  assert.equal(await stored(), undefined);
  assert.equal(await browser.evaluate("location.origin"), browser.origin);
});

test("S-return-trip-delivery another window's trip is not handed over, and a save whose check fails settles nothing", { timeout: 180_000 }, async t => {
  const at = await openSecurityTrip(t);
  if (!at) return;
  const { browser, standIn, page, go, settledAs } = at;
  assert.equal(await settledAs(trip => ({ ...trip, window: "another-window" })), null, "a trip of another window is only read past");
  await go();
  await browser.waitFor("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState === 'waiting'", 15_000);
  await browser.waitFor("document.querySelector('[data-model-settings] [data-model-template]')", 15_000);
  await browser.click("[data-model-settings] [data-model-template=deepseek]");
  await browser.waitFor("document.querySelector('[data-model-base-url]')?.value === 'https://api.deepseek.com'");
  await browser.evaluate(`(() => { for (const [selector, value] of [["[data-model-base-url]", ${JSON.stringify(standIn.baseUrl)}], ["[data-model-api-key]", "stand-in-wrong-key-0123456789"]]) {
    const field = document.querySelector(selector); field.value = value; field.dispatchEvent(new Event("input", { bubbles: true })); } })()`);
  await browser.click("[data-model-save-check]");
  await browser.waitFor("document.querySelector('[data-model-status]')?.hasAttribute('data-failed')", 20_000);
  assert.equal(await browser.evaluate("document.body.dataset.desktopSurface"), "settings", "the settings stay open");
  assert.equal(await browser.evaluate("document.querySelector('[data-settings-return-bar]')?.dataset.returnBarState"), "waiting");
  assert.equal(await page.evaluate("window.went ?? null"), null, "the page is still waiting");
  await browser.click("[data-settings-return-bar] [data-return-bar-back]");
  await page.waitFor("window.went !== undefined", 15_000);
  assert.deepEqual(await page.evaluate("window.went"), { status: "not_ready", carry: CARRY });
});

test("S-return-trip-delivery ⑯ a sign-in landing page starts as a new window: the trips it was handed are gone and none settles there", { timeout: 150_000 }, async t => {
  const at = await openSecurityTrip(t);
  if (!at) return;
  const { browser, page, opened, stored } = at;
  await opened();
  const before = await browser.evaluate<string>("sessionStorage.getItem('molis-work:return-window')");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${SURFACE}&settingsPath=${encodeURIComponent("/settings/connectors?setup=a-1")}` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings'", 15_000);
  assert.notEqual(await browser.evaluate("sessionStorage.getItem('molis-work:return-window')"), before, "a new window number");
  assert.equal(await stored(), undefined, "the trips it was handed are removed");
  assert.equal(await browser.evaluate("document.querySelector('[data-settings-return-bar]')"), null, "no bar");
  await browser.evaluate(closeCover);
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 15_000);
  await page.waitFor("window.pageHost?.returns", 20_000);
  assert.equal(await at.arrived(1500), null, "nothing settled there reaches the page");
});

test("desktop runtime switches only use the standalone update document and retain both choices after a reload", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId } = browser;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__TAURI__ = { core: { invoke: async (name, args) => {
      if (name !== "runtime_settings_get" && name !== "runtime_settings_set") return;
      if (location.pathname !== "/settings/update" || window !== top) { sessionStorage.wrongRuntimePage = "1"; throw "Refused"; }
      const settings = JSON.parse(sessionStorage.testSettings || '{"launch_at_login":false,"keep_running":true}');
      if (name === "runtime_settings_set") settings[args.key] = args.value;
      sessionStorage.testSettings = JSON.stringify(settings);
      return settings;
    } } };` }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/settings/update?project=" + projectId }, sessionId));
  await browser.waitFor("document.querySelector('[data-running-open] button')?.checkVisibility()");
  assert.equal(await browser.evaluate("location.pathname"), "/projects/" + projectId + "/");
  await navigate(() => browser.click("[data-running-open] button"));
  assert.equal(await browser.evaluate("location.pathname"), "/settings/update");
  const ready = "document.querySelectorAll('[data-running-setting]:enabled').length === 2";
  const settings = () => browser.evaluate("Array.from(document.querySelectorAll('[data-running-setting]'), s => s.checked)");
  await browser.waitFor(ready);
  assert.deepEqual(await settings(), [false, true]);
  for (const key of ["launch_at_login", "keep_running"]) {
    await browser.evaluate(`document.querySelector('[data-running-setting="${key}"]').click()`);
    await browser.waitFor(ready);
  }
  await navigate(() => command("Page.reload", {}, sessionId));
  await browser.waitFor(ready);
  assert.deepEqual(await settings(), [true, false]);
  assert.equal(await browser.evaluate("sessionStorage.getItem('wrongRuntimePage')"), null);
});

test("Schedule’s model hint opens settings and returns to the same draft", { timeout: 90_000 }, async t => {
  const at = await open(t, "single");
  if (!at) return;
  const { browser, source } = at;
  const draft = "Daily status · unsaved 4051";
  const field = "[data-schedule-create-form] input[name=title]";
  const link = "[data-schedule-hint=model] a";
  await source.waitFor("document.querySelector('[data-schedule-new]')?.getClientRects().length > 0", 20_000);
  await source.click("[data-schedule-new]");
  await source.waitFor(`document.querySelector('${link}')?.getClientRects().length > 0`);
  await source.evaluate(`(() => {
    const title = document.querySelector('${field}');
    title.value = ${JSON.stringify(draft)};
    title.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await source.click(link);
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings'");
  await browser.evaluate(closeCover);
  await browser.waitFor("document.body.dataset.desktopSurface !== 'settings'", 20_000);
  await source.waitFor(`document.querySelector('${field}')?.getClientRects().length > 0`);
  assert.equal(await source.evaluate(`document.querySelector('${field}').value`), draft);
});
