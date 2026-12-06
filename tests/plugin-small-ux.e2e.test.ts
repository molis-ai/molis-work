import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openLingguangStore, openPagesStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

// W2-18 decisions 3, 5 and 6 as a person meets them in the browser (for Pages, decision 70 replaced decision 6: its blank
// documents stay). The fixture Home has no model and the project has no bound workspace.
const until = async (check: () => boolean, ms = 8_000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) assert.fail("condition not reached in time"); await new Promise(resolve => setTimeout(resolve, 50)); }
};

// A surface opened for the first time is inert until its client is mounted (#150); a click sent straight to the page, which the
// fixture's click() would wait for, is lost before that.
const CLIENTS_READY = `!document.querySelector('[data-ui-client-state="loading"]')
  && ![...document.querySelectorAll('[data-deferred-surface]')].some(surface => !surface.closest('[hidden]') && surface.dataset.uiClientState !== 'failed')`;

// Every text the page's toast shows from now on (a reload drops the watcher, so install it again after one). A quiet reopen never says it failed.
const WATCH_TOASTS = `window.toasts = []; new MutationObserver(() => window.toasts.push(document.querySelector('[data-toast]').textContent))
  .observe(document.querySelector('[data-toast]'), { childList: true, characterData: true, subtree: true })`;

test("Schedule's new-task form (in the detail pane) says what a due task still needs, and creating is still possible", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, true); if (!b) return;
  const schedule = await pluginFrameBrowser(t,b,"schedule");
  const { navigate, command, sessionId, origin, projectId, click, evaluate, waitFor } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click("[data-plugin-strip] [data-plugin-id=schedule]");
  await b.surfaceReady("schedule");
  const shown = (kind: string) => `(() => { const hint = document.querySelector('[data-schedule-hint="${kind}"]'); return Boolean(hint) && !hint.hidden && hint.getClientRects().length > 0; })()`;
  assert.equal(await schedule.evaluate("document.querySelector('[data-schedule-hint=model]').hidden && document.querySelector('[data-schedule-hint=workspace]').hidden"), true,
    "nothing is claimed before the Host has answered");
  await schedule.click("[data-schedule-new]");
  await schedule.waitFor(shown("model"), 20_000);
  assert.match(await schedule.evaluate("document.querySelector('[data-schedule-hint=model]').textContent"), /还没有设置可用的 AI 模型/);
  // Every project has an output (batch 05, SSC-17: the default one is made on the first run), so the Host reports a folder; the
  // folder hint is checked below with an answer that has none.
  assert.equal(await schedule.evaluate("document.querySelector('[data-schedule-hint=workspace]').hidden"), true, "the project's output counts as its folder");
  assert.equal(await schedule.evaluate("document.querySelector('[data-schedule-create-form] [type=submit]').disabled"), false, "the hint does not block");
  await schedule.evaluate(`{ const form = document.querySelector('[data-schedule-create-form]');
    form.elements.title.value = '提示不拦创建'; form.elements.instructions.value = '只读汇总'; form.elements.time.value = '07:45'; }`);
  await schedule.click("[data-schedule-create-form] [type=submit]");
  await schedule.waitFor("document.querySelector('[data-schedule-create-pane]').hidden && document.querySelector('[data-schedule-detail]:not([hidden]) h1')?.textContent === '提示不拦创建'", 20_000);
  assert.equal(await schedule.evaluate("document.querySelector('[data-schedule-detail]:not([hidden]) [data-schedule-detail-status]').textContent"), "已启用", "created and enabled, as before");
  // Editing is not creating: the same form opens without the hint.
  await schedule.click("[data-schedule-task-edit]");
  assert.equal(await schedule.evaluate("document.querySelector('[data-schedule-hint=model]').hidden && document.querySelector('[data-schedule-hint=workspace]').hidden"), true);
  await schedule.click("[data-schedule-create-form] footer [data-schedule-create-close]");
  // Each opening asks again, so a model or a folder added meanwhile is not claimed missing.
  await evaluate(`window.realFetch = window.fetch; window.readinessAnswer = { model: true, workspace: false };
    window.fetch = (url, options) => String(url).endsWith('/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/readiness')
      ? (window.readinessAnswer ? Promise.resolve(new Response(JSON.stringify(window.readinessAnswer), { status: 200, headers: { 'content-type': 'application/json' } })) : Promise.reject(new Error('offline')))
      : window.realFetch(url, options);`);
  await schedule.click("[data-schedule-collapse]");
  await schedule.click("[data-schedule-new]");
  await schedule.waitFor(shown("workspace"), 20_000);
  assert.equal(await schedule.evaluate("document.querySelector('[data-schedule-hint=model]').hidden"), true, "the model is there now");
  assert.match(await schedule.evaluate("document.querySelector('[data-schedule-hint=workspace]').textContent"), /还没有添加文件夹/);
  await schedule.click("[data-schedule-create-form] footer [data-schedule-create-close]");
  // A readiness read that fails says nothing, and the form still works.
  await evaluate("window.readinessAnswer = null");
  await schedule.click("[data-schedule-new]");
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await schedule.evaluate("document.querySelector('[data-schedule-hint=model]').hidden && document.querySelector('[data-schedule-hint=workspace]').hidden"), true);
  assert.equal(await schedule.evaluate("!document.querySelector('[data-schedule-create-pane]').hidden && !document.querySelector('[data-schedule-create-form] [type=submit]').disabled"), true);
});

test("BP pages blank documents stay: a 「新建文档」 left empty is kept when the person goes back, switches plugin or reloads", { timeout: 150_000 }, async t => {
  // Decision 70 (specs/slimming-and-unified-permissions/spec.md §5.4 B-1) replaces W2-18 decision 6: Pages no longer takes a blank document back.
  const b = await openGoalBrowser(t, true); if (!b) return;
  const pages = await pluginFrameBrowser(t,b,"pages");
  const { navigate, command, sessionId, origin, projectId, click, waitFor, homeDirectory, reloadPage } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=pages` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-id=pages]')", 20_000);
  await click("[data-plugin-strip] [data-plugin-id=pages]");
  await pages.waitFor(`document.querySelector('[data-pages-new]') && ${CLIENTS_READY}`, 20_000);
  const titles = () => { const store = openPagesStore(homeDirectory, projectId!); try { return store.list().map(page => page.title); } finally { store.close(); } };
  const before = titles();
  const openBlank = async () => {
    await pages.click("[data-pages-new]");
    await pages.waitFor("document.querySelector('[data-pages=workbench]').dataset.expanded === 'true' && document.querySelector('[data-pages-editor] .ProseMirror')", 20_000);
  };
  await openBlank();
  assert.equal(titles().length, before.length + 1, "made at once, as before");
  await pages.click("[data-pages-back]");
  await pages.waitFor("document.querySelector('[data-pages=workbench]').dataset.expanded === 'false'", 20_000);
  await pages.waitFor("[...document.querySelectorAll('[data-pages-rows] strong')].some(node => node.textContent === '未命名文档')", 20_000);
  assert.equal(titles().length, before.length + 1, "back to the list: the blank document stays");
  await openBlank();
  await click("[data-plugin-strip] [data-plugin-id=schedule]");
  await waitFor("document.body.dataset.desktopSurface === 'schedule'", 20_000);
  await click("[data-plugin-strip] [data-plugin-id=pages]");
  await waitFor("document.body.dataset.desktopSurface === 'pages'", 20_000);
  assert.equal(titles().length, before.length + 2, "switching plugin: it stays");
  await reloadPage();
  await pages.waitFor(`document.querySelector('[data-pages=workbench]') && ${CLIENTS_READY}`, 20_000);
  assert.equal(titles().length, before.length + 2, "reloading: it stays");
});

test("灵光: a blank item is gone when the person switches to another plugin, and the page comes back as its list", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, waitFor, homeDirectory } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  const sparks = () => { const store = openLingguangStore(homeDirectory, projectId!); try { return store.list().map(spark => spark.title); } finally { store.close(); } };
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  const keptSparks = sparks().length;
  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'", 20_000);
  assert.equal(sparks().length, keptSparks + 1, "made at once, as before");
  await click("[data-plugin-strip] [data-plugin-id=schedule]");
  await waitFor("document.body.dataset.desktopSurface === 'schedule'", 20_000);
  await until(() => sparks().length === keptSparks);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await waitFor("document.body.dataset.desktopSurface === 'lingguang'", 20_000);
  assert.equal(await lingguang.evaluate("document.querySelector('[data-lingguang=workbench]').dataset.expanded"), "false");
});

test("灵光: reloading with a blank item open takes it back, and the page comes up as its list, with nothing said about it", { timeout: 150_000 }, async t => {
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, evaluate, waitFor, homeDirectory, reloadPage } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const sparks = () => { const store = openLingguangStore(homeDirectory, projectId!); try { return store.list().map(spark => spark.title); } finally { store.close(); } };
  // The record the workbench reopens in a plugin's page after a reload (per device, in localStorage).
  const remembered = () => evaluate<string[]>(`Array.from({length:localStorage.length},(_,index)=>localStorage.key(index)).filter(key=>key!==null).filter(key => key.startsWith('molis-work-plugin-records:'))
    .map(key => JSON.parse(localStorage.getItem(key) || '{}').lingguang).filter(Boolean)`);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  const keptSparks = sparks().length;
  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'", 20_000);
  assert.equal(sparks().length, keptSparks + 1, "made at once, as before");
  // Before the reload the record is there to be reopened, so the checks after it are about something.
  const end = Date.now() + 8_000;
  while (!(await remembered()).length) { if (Date.now() > end) assert.fail("the workbench never remembered the open lingguang record"); await new Promise(resolve => setTimeout(resolve, 50)); }
  await reloadPage();
  await until(() => sparks().length === keptSparks);
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  assert.deepEqual(await remembered(), [], "the spark is gone, so the workbench does not remember it to reopen");
  // The workbench asks a plugin for a remembered record that is not among its rows 1.5 s after the page comes up; a plugin that
  // cannot find it says so in its note. Past that point there must be no note.
  await new Promise(resolve => setTimeout(resolve, 3_500));
  assert.deepEqual(await lingguang.evaluate("[document.querySelector('[data-lingguang-note]').hidden, document.querySelector('[data-lingguang-note]').textContent, document.querySelector('[data-lingguang=workbench]').dataset.expanded]"),
    [true, "", "false"], "no 「找不到」 note, and still the list");
});

test("灵光: once a blank item is taken back on 「返回」 the surface stops naming it as the current object", { timeout: 120_000 }, async t => {
  // The Assistant and the placement bar read this attribute, and so does the workbench when it decides whether a record is open.
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, waitFor } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const object = () => lingguang.evaluate("JSON.parse(document.querySelector('[data-lingguang=workbench]').getAttribute('data-assistant-context') || 'null')?.object ?? null");
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'", 20_000);
  assert.ok(await object(), "named while it is open");
  await lingguang.click("[data-lingguang-back]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false' && document.querySelectorAll('[data-lingguang-id]').length === 0", 20_000);
  assert.equal(await object(), null);
});

test("灵光: going back with the workbench's own Back button or the plugin's name on the tab strip takes a blank item back too", { timeout: 150_000 }, async t => {
  // The workbench says "no item" and folds the page itself, without the plugin's own 「返回」: the plugin used to be left with the
  // blank item selected behind the list, and it was only taken back at the next leave.
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, waitFor, homeDirectory } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const sparks = () => { const store = openLingguangStore(homeDirectory, projectId!); try { return store.list().map(spark => spark.title); } finally { store.close(); } };
  const object = () => lingguang.evaluate("JSON.parse(document.querySelector('[data-lingguang=workbench]').getAttribute('data-assistant-context') || 'null')?.object ?? null");
  const openBlankSpark = async () => {
    await lingguang.click("[data-lingguang-capture]");
    await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'", 20_000);
  };
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  const keptSparks = sparks().length;
  for (const [how, leave] of [["the titlebar Back button", () => click("[data-workspace-history=back]")], ["the plugin's tab on the tab strip", () => click('[data-tab-kind="plugin"][data-plugin="lingguang"] .tab-item-trigger')]] as const) {
    await openBlankSpark();
    assert.equal(sparks().length, keptSparks + 1, `made at once, as before (${how})`);
    assert.ok(await object(), "named while it is open");
    await leave();
    await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false'", 20_000);
    await until(() => sparks().length === keptSparks);
    await lingguang.waitFor("document.querySelectorAll('[data-lingguang-id]').length === " + keptSparks, 20_000);
    assert.equal(await object(), null);
  }
  await openBlankSpark();
  await lingguang.evaluate(`(() => { const body = document.querySelector('[data-lingguang-body]'); body.value = '一句话'; body.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
  await click("[data-workspace-history=back]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false'", 20_000);
  await new Promise(resolve => setTimeout(resolve, 1_200));
  assert.equal(sparks().length, keptSparks + 1, "kept");
});

test("灵光: the workbench's Back and Forward do not bring back a blank item that was taken back, and a reload comes up as the list", { timeout: 300_000 }, async t => {
  // 灵光 takes an empty spark back without the person deleting anything, but the workbench's history still holds the step
  // that names it. Stepping to that step makes the workbench ask the page for the item; the page does not have it, and the workbench's own
  // name for it on a page that is still at its list is not "shown", so the quiet reopen forgets the record: nothing keeps asking for it.
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, evaluate, waitFor, homeDirectory, reloadPage } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  const sparks = () => { const store = openLingguangStore(homeDirectory, projectId!); try { return store.list().map(spark => spark.title); } finally { store.close(); } };
  // The record the workbench reopens in a plugin's page after a reload (per device, in localStorage).
  const remembered = () => evaluate<string[]>(`Array.from({length:localStorage.length},(_,index)=>localStorage.key(index)).filter(key=>key!==null).filter(key => key.startsWith('molis-work-plugin-records:'))
    .map(key => JSON.parse(localStorage.getItem(key) || '{}').lingguang).filter(Boolean)`);
  const untilAsync = async (check: () => Promise<boolean>, what: string, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!(await check())) { if (Date.now() > end) assert.fail(what); await new Promise(resolve => setTimeout(resolve, 100)); }
  };
  const expanded = () => lingguang.evaluate<string>("document.querySelector('[data-lingguang=workbench]').dataset.expanded");
  // The record is written once the page is open on it; before the step to it, it must have been there to be forgotten.
  const waitRemembered = () => untilAsync(async () => (await remembered()).length > 0, "the workbench never remembered the open lingguang record", 8_000);
  // The step that names the taken-back item: the workbench names it again, asks the page for it, and the quiet reopen (8 s) forgets it.
  const stepToIt = async (direction: "back" | "forward") => {
    await click(`[data-workspace-history=${direction}]`);
    assert.equal((await remembered()).length, 1, `${direction}: the step names the item again, so the workbench asks the page for it`);
    await untilAsync(async () => (await remembered()).length === 0, `lingguang ${direction}: the workbench still holds the taken-back item after the quiet reopen`);
    assert.equal(await expanded(), "false", `${direction}: and the page stays at its list`);
  };
  const openBlank = async () => {
    await lingguang.click("[data-lingguang-capture]");
    await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'", 20_000);
  };
  const folded = () => lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false'", 20_000);

  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  const kept = sparks().length;
  await evaluate(WATCH_TOASTS);
  // Taken back on the page's own 「返回」: the workbench's Back goes to the step that names it, and Forward is the list.
  await openBlank();
  assert.equal(sparks().length, kept + 1, "made at once, as before");
  await waitRemembered();
  await lingguang.click("[data-lingguang-back]");
  await folded();
  await until(() => sparks().length === kept);
  await stepToIt("back");
  assert.equal(sparks().length, kept, "nothing came back");
  await click("[data-workspace-history=forward]");
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(await expanded(), "false", "Forward is the list as well");
  assert.deepEqual(await remembered(), []);
  // Taken back by the workbench's own Back: Forward is the step that names it.
  await openBlank();
  assert.equal(sparks().length, kept + 1, "made at once, as before");
  await waitRemembered();
  await click("[data-workspace-history=back]");
  await folded();
  await until(() => sparks().length === kept);
  await stepToIt("forward");
  assert.equal(sparks().length, kept, "nothing came back");
  assert.deepEqual(await evaluate("window.toasts"), [], "the quiet reopen never toasts 「未能打开这条内容」");
  await reloadPage();
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  assert.deepEqual(await remembered(), [], "a reload has nothing to reopen");
  await new Promise(resolve => setTimeout(resolve, 3_500));
  assert.deepEqual(await lingguang.evaluate("[document.querySelector('[data-lingguang-note]').hidden, document.querySelector('[data-lingguang-note]').textContent, document.querySelector('[data-lingguang=workbench]').dataset.expanded]"),
    [true, "", "false"], "no 「找不到」 note, and still the list");
  assert.equal(sparks().length, kept);
});

test("灵光: a spark opened while the workbench is still looking for a taken-back one keeps its place, and a reload reopens it", { timeout: 180_000 }, async t => {
  // After the workbench's Back to the step that names a taken-back spark, the quiet reopen stays alive for 8 s. It forgets only the record
  // it was looking for: a spark the person opens meanwhile is remembered all the same.
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, evaluate, waitFor, homeDirectory, reloadPage } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  const listed = () => { const store = openLingguangStore(homeDirectory, projectId!); try { return store.list(); } finally { store.close(); } };
  const ids = () => listed().map(spark => spark.id);
  const remembered = () => evaluate<string[]>(`Array.from({length:localStorage.length},(_,index)=>localStorage.key(index)).filter(key=>key!==null).filter(key => key.startsWith('molis-work-plugin-records:'))
    .map(key => JSON.parse(localStorage.getItem(key) || '{}').lingguang).filter(Boolean)`);
  const untilRemembered = async (count: number, what: string) => {
    const end = Date.now() + 8_000;
    while ((await remembered()).length !== count) { if (Date.now() > end) assert.fail(what); await new Promise(resolve => setTimeout(resolve, 100)); }
  };
  const before = ids();
  const open = "document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'";
  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor(open, 20_000);
  await untilRemembered(1, "the workbench never remembered the open spark");
  const [takenBack] = await remembered();
  await lingguang.click("[data-lingguang-back]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false'", 20_000);
  await until(() => ids().length === before.length);
  // The workbench's Back names the taken-back spark again, and its quiet reopen starts looking for it.
  await evaluate(WATCH_TOASTS);
  await click("[data-workspace-history=back]");
  const stepped = Date.now();
  assert.deepEqual(await remembered(), [takenBack], "the step names the taken-back spark");
  // A spark is opened and written in meanwhile.
  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor(open, 20_000);
  await lingguang.evaluate(`(() => { const body = document.querySelector('[data-lingguang-body]'); body.value = '找的时候新写的'; body.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
  await until(() => listed().some(spark => !before.includes(spark.id) && spark.summary.includes("找的时候新写的")), 20_000);
  const written = ids().find(id => !before.includes(id))!;
  assert.ok(written && written !== takenBack, "a new spark, kept because it was written in");
  await untilRemembered(1, "the new spark was not remembered");
  assert.deepEqual(await remembered(), [written], "its record replaces the taken-back one");
  // Past the quiet reopen's 8 s (and its margin), the search for the other spark ends, and it must not end this one.
  while (Date.now() - stepped < 11_000) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(await remembered(), [written], "the quiet reopen forgot the taken-back record, not this one");
  assert.equal(await lingguang.evaluate("document.querySelector('[data-lingguang=workbench]').dataset.expanded"), "true", "and the editor is still open");
  assert.deepEqual(await evaluate("window.toasts"), [], "the search for the other spark ended without 「未能打开这条内容」");
  await reloadPage();
  await lingguang.waitFor(`document.querySelector('[data-lingguang=workbench]')?.dataset.expanded === 'true' && document.querySelector('[data-lingguang-body]')?.value.includes('找的时候新写的')`, 30_000);
});

test("灵光: Back and then Forward at once, while the workbench is still looking for a taken-back spark, ends at the list without an error", { timeout: 120_000 }, async t => {
  // Forward is the list: it drops the record the quiet reopen was looking for, but its 8 s still run out. They end without forgetting
  // anything else and without saying that the spark could not be opened.
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, evaluate, waitFor, homeDirectory } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  const count = () => { const store = openLingguangStore(homeDirectory, projectId!); try { return store.list().length; } finally { store.close(); } };
  const remembered = () => evaluate<string[]>(`Array.from({length:localStorage.length},(_,index)=>localStorage.key(index)).filter(key=>key!==null).filter(key => key.startsWith('molis-work-plugin-records:'))
    .map(key => JSON.parse(localStorage.getItem(key) || '{}').lingguang).filter(Boolean)`);
  const before = count();
  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'", 20_000);
  const end = Date.now() + 8_000;
  while ((await remembered()).length !== 1) { if (Date.now() > end) assert.fail("the workbench never remembered the open spark"); await new Promise(resolve => setTimeout(resolve, 100)); }
  await lingguang.click("[data-lingguang-back]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false'", 20_000);
  await until(() => count() === before);
  await evaluate(WATCH_TOASTS);
  await click("[data-workspace-history=back]");
  const stepped = Date.now();
  assert.equal((await remembered()).length, 1, "the step names the taken-back spark, and the workbench starts looking for it");
  await click("[data-workspace-history=forward]");
  // Past the quiet reopen's 8 s and its margin.
  while (Date.now() - stepped < 11_000) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(await remembered(), [], "nothing is left to reopen");
  assert.deepEqual(await evaluate("window.toasts"), [], "and no 「未能打开这条内容」");
  assert.equal(await lingguang.evaluate("document.querySelector('[data-lingguang=workbench]').dataset.expanded"), "false", "the page is at its list");
  assert.equal(count(), before, "nothing came back");
});

test("a link to a record that opens inside a plugin's own list (Todo's batch review) ends without the error toast", { timeout: 90_000 }, async t => {
  // The review opens in the list page and leaves it at data-expanded=false; the workbench names the object for the Assistant. For a link,
  // that name says the plugin has it open. Only the quiet reopen after a reload holds a workbench name to an expanded page.
  const b = await openGoalBrowser(t, true); if (!b) return;

  const { navigate, command, sessionId, origin, projectId, evaluate, waitFor } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=todo&openRecord=batch:x` }, sessionId));
  await waitFor("document.querySelector('[data-toast]') && document.querySelector('[data-work-surface=todo]')", 20_000);
  await evaluate(WATCH_TOASTS);
  const surface = `document.querySelector('[data-work-surface=todo]')`;
  await waitFor(`(() => { const holder = ${surface}.querySelector('[data-assistant-context]') || ${surface}; try { const context = JSON.parse(holder.getAttribute('data-assistant-context') || '{}');
    return context.object?.id === 'batch:x' && context.named_by === 'workbench'; } catch { return false; } })()`, 20_000);
  assert.equal(await evaluate(`${surface}.dataset.expanded`), "false", "the review is in the list page, which stays folded");
  // The workbench waits 10 s for a plugin to say it has the record.
  await new Promise(resolve => setTimeout(resolve, 12_000));
  assert.deepEqual(await evaluate("window.toasts"), [], "no 「未能打开这条内容」");
});

test("灵光: 「记下第一条灵光」 left empty is thrown away when the person goes back, and one with words stays", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, true); if (!b) return;
  const lingguang = await pluginFrameBrowser(t,b,"lingguang");
  const { navigate, command, sessionId, origin, projectId, click, evaluate, waitFor, homeDirectory } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=lingguang]')", 20_000);
  await click("[data-plugin-picker-popover] [data-plugin-id=lingguang]");
  await lingguang.waitFor(`document.querySelector('[data-lingguang-capture]') && ${CLIENTS_READY}`, 20_000);
  const kept = () => { const store = openLingguangStore(homeDirectory, projectId!); try { return store.list().map(spark => spark.title); } finally { store.close(); } };
  assert.deepEqual(kept(), []);
  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true' && document.querySelectorAll('[data-lingguang-id]').length === 1", 20_000);
  assert.deepEqual(kept(), ["未命名灵光"], "made at once, as before");
  await lingguang.click("[data-lingguang-back]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false' && document.querySelectorAll('[data-lingguang-id]').length === 0", 20_000);
  await until(() => kept().length === 0);
  assert.deepEqual(kept(), [], "nothing is left behind, and no 「丢掉这条？」 question was asked");

  await lingguang.click("[data-lingguang-capture]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'true'", 20_000);
  await lingguang.evaluate(`(() => { const body = document.querySelector('[data-lingguang-body]'); body.value = '一句话'; body.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
  await lingguang.click("[data-lingguang-back]");
  await lingguang.waitFor("document.querySelector('[data-lingguang=workbench]').dataset.expanded === 'false' && document.querySelectorAll('[data-lingguang-id]').length === 1", 20_000);
  assert.equal(kept().length, 1);
});

