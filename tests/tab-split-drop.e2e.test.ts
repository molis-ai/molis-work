import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { moveTabToSide } from "./fixtures/workbench-bar.js";

const chrome = sharedGoalChrome();
const pages = builtinPluginUuid("pages"), todo = builtinPluginUuid("todo");
const tab = (plugin: string) => `[data-tab-kind="plugin"][data-plugin="${plugin}"] .tab-item-trigger`;
const row = (title: string) => `[data-directory-list] button[title="${title}"]`;
const body = "[data-tab-pane-body]";
const overlay = "[data-split-drop-preview]:not([hidden])";
const focused = "[data-tab-pane].is-focused";
const pane = (id: string) => `[data-tab-pane="${id}"]`;
type Box = { left: number; top: number; width: number; height: number; bottom: number; right: number };

async function open(t: TestContext, withoutMoveBefore = false) {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages", "todo"] });
  if (!b) return;
  for (const title of ["Invitation", "Programme"]) {
    await b.web.post(`/projects/${b.projectId}/api/plugins/${pages}/pages`, { title, markdown: title + " for our next meeting." });
  }
  await b.setViewport(1440, 900);
  if (withoutMoveBefore) {
    await b.command("Page.addScriptToEvaluateOnNewDocument", {
      source: "if (window === window.top) delete Element.prototype.moveBefore",
    }, b.sessionId);
  }
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  await b.waitFor("document.querySelector('.mw-bar-circles') && document.querySelector('[data-directory]')");
  const wait = (selector: string) => b.waitFor(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length > 0`);
  const settle = () => b.evaluate(`new Promise(resolve => requestAnimationFrame(() =>
    Promise.allSettled(document.getAnimations().filter(a => a.timeline === document.timeline && a.effect?.getTiming().iterations !== Infinity)
      .map(a => a.finished)).then(() => requestAnimationFrame(() => resolve(true)))))`);
  const plugin = async (id: string) => {
    await b.click('[data-bar-menu="plugins"]');
    await b.click(`[data-bar-panel="plugins"] [data-plugin-id="${id}"]`);
    await wait(tab(id));
    await settle();
  };
  const box = (selector: string) => b.evaluate<Box>(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
  const count = (selector: string) => b.evaluate<number>(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const current = () => b.evaluate<string>(`document.querySelector('${focused}').dataset.tabPane`);
  const layout = () => b.evaluate(`[...document.querySelectorAll("[data-tab-pane]")].map(p => ({
    id:p.dataset.tabPane, focus:p.classList.contains("is-focused"), tabs:[...p.querySelectorAll("[data-tab-id]")].map(t=>[t.dataset.tabId,t.dataset.itemId]),
    showing:[...p.querySelectorAll("[data-tab-pane-body] > [data-work-surface]")].filter(s=>s.getClientRects().length).map(s=>s.dataset.workSurface)
  })).sort((a,b)=>a.id.localeCompare(b.id))`);
  const start = async (selector: string, modifiers = 0) => {
    const from = await box(selector);
    let x = Math.round(from.left + from.width / 2), y = Math.round(from.top + from.height / 2);
    const mouse = (type: string, buttons: number) => b.command("Input.dispatchMouseEvent",
      { type, x, y, button: buttons || type === "mouseReleased" ? "left" : "none", buttons, modifiers, clickCount: type === "mouseMoved" ? 0 : 1 },
      b.sessionId);
    await mouse("mouseMoved", 0);
    await mouse("mousePressed", 1);
    const move = async (to: string, fx: number, fy: number) => {
      const r = await box(to);
      x = Math.round(r.left + fx * r.width);
      y = Math.round(r.top + fy * r.height);
      await mouse("mouseMoved", 1);
    };
    const drop = async (escape = false) => {
      if (escape) for (const type of ["rawKeyDown", "keyUp"]) {
        await b.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
      }
      await mouse("mouseReleased", 0);
      await settle();
      assert.equal(await count(".is-tab-dragging, .tab-drag-ghost, .tab-drop-preview, [data-tab-reorder-slot], .is-tab-drag-source"), 0);
    };
    return { move, drop };
  };
  const edge = () => b.evaluate<string | null>(`document.querySelector('${overlay}')?.dataset.splitDropPreview ?? null`);
  await plugin(pages);
  return { ...b, plugin, wait, settle, count, box, current, layout, start, edge };
}

test("PTG-11/13 drag the only plugin, split again from its new strip, restore and merge by dropping in the middle", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  const first = await b.current();
  const drag = await b.start(tab(pages));
  for (const [fx, fy, side] of [[.05, .08, "left"], [.50, .09, "top"], [.5, .81, "bottom"], [.93, .45, "right"]] as const) {
    await drag.move(body, fx, fy);
    assert.equal(await b.edge(), side);
    assert.equal(await b.count("[data-tab-pane]"), 1);
  }
  await b.settle();
  const preview = await b.box(overlay);
  const stage = await b.box("[data-tab-panes]");
  assert.ok(preview.left > stage.left + stage.width / 2 && preview.width > stage.width * .46);
  for (const x of [.91, .92, .93, .94]) {
    await drag.move(body, x, .48);
    assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('${overlay}')).opacity`), "1", "moving within one zone does not restart the fade");
  }
  await drag.drop();
  assert.equal(await b.count("[data-tab-pane]"), 2);
  const right = await b.current();
  assert.notEqual(right, first);
  await b.wait(pane(first) + ' [data-work-surface="home"]');
  await b.wait(pane(right) + " " + tab(pages));
  assert.ok(Math.abs((await b.box(pane(right))).left - preview.left) <= 7);
  const untouched = await b.layout();
  const again = await b.start(tab(pages));
  await again.move(pane(right) + " " + body, .5, .82);
  assert.equal(await b.edge(), "bottom");
  await again.drop(true);
  assert.deepEqual(await b.layout(), untouched);
  const copy = await b.start(tab(pages), 1);
  await copy.move(pane(right) + " " + body, .52, .82);
  assert.equal(await b.edge(), "bottom");
  const lower = await b.box(overlay);
  await copy.drop();
  assert.equal(await b.count("[data-tab-pane]"), 3);
  assert.equal(await b.count(tab(pages)), 2);
  const bottom = await b.current();
  assert.ok(Math.abs((await b.box(pane(bottom))).top - lower.top) <= 7);
  const saved = await b.layout();
  await b.reloadPage();
  await b.wait(pane(bottom) + " " + tab(pages));
  await b.settle();
  assert.deepEqual(await b.layout(), saved);
  const merge = await b.start(pane(bottom) + " " + tab(pages));
  await merge.move(pane(right) + " " + body, .5, .45);
  assert.equal(await b.edge(), "center");
  await merge.drop();
  assert.equal(await b.count("[data-tab-pane]"), 2);
  assert.equal(await b.current(), right);
  assert.equal(await b.count(tab(pages)), 1);
});

test("PTG-12 the directory opens a record in the target pane, keeps the source, and never navigates on cancellation", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.click("[data-directory-toggle]");
  await b.wait(row("Invitation"));
  await b.settle();
  const original = await b.current();
  const item = await b.evaluate<string>(`document.querySelector('${row("Invitation")}').dataset.directoryRow`);
  const from = await b.start(row("Invitation"));
  await from.move(body, .5, .8);
  assert.equal(await b.edge(), "bottom");
  await from.drop();
  const second = await b.current();
  assert.notEqual(second, original);
  const opened = pane(second) + ` [data-item-id="${item}"][aria-current]`;
  await b.wait(opened);
  await b.wait(row("Invitation"));
  await b.wait(pane(original) + " " + tab(pages));
  assert.equal(await b.count("[data-tab-pane]"), 2);
  const saved = await b.layout();
  for (const cancel of [true, false]) {
    const stop = await b.start(row("Programme"));
    await stop.move(pane(original) + " " + body, .08, .5);
    assert.equal(await b.edge(), "left");
    if (!cancel) await stop.move(row("Programme"), .5, .5);
    await stop.drop(cancel);
    assert.deepEqual(await b.layout(), saved);
    await b.wait(opened);
  }
  await b.command("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" },
  ] }, b.sessionId);
  for (let i = 0; i < 2; i++) {
    const here = await b.start(row("Invitation"));
    await here.move(pane(original) + " " + body, .5, .5);
    assert.equal(await b.edge(), "center");
    assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('${overlay}')).animationName`), "none");
    await here.drop();
    assert.equal(await b.current(), original);
    assert.equal(await b.count(`[data-tab-id][data-item-id="${item}"]`), 2, "same record can be compared across panes but is reused within a pane");
  }
  // The input bar at the foot of the screen never covers the bottom edge's entire hit area.
  const inBottom = await b.start(row("Programme"));
  await inBottom.move(pane(second) + " " + body, .52, .7);
  assert.equal(await b.edge(), "bottom");
  await inBottom.drop(true);
  const entry = await b.start('[data-directory-list] [data-directory-place="home"]');
  await entry.move(pane(second) + " " + body, .95, .4);
  assert.equal(await b.edge(), "right");
  await entry.drop();
  assert.equal(await b.count("[data-tab-pane]"), 3);
  await b.wait(focused + ' [data-work-surface="home"]');
});

for (const withoutMoveBefore of [false, true]) test(`PTG-11 a document and its draft move out of the group and back ${withoutMoveBefore ? "without moveBefore" : "with moveBefore"}`, sandboxTimeout, async t => {
  const b = await open(t, withoutMoveBefore);
  if (!b) return;
  assert.equal(await b.evaluate("typeof Element.prototype.moveBefore === 'function'"), !withoutMoveBefore);
  await b.click("[data-directory-toggle]");
  await b.wait(row("Programme"));
  await b.settle();
  await b.click(row("Programme"));
  const trigger = '[data-tab-kind="item"] .tab-item-trigger';
  await b.wait(trigger);
  const origin = await b.current();
  const id = await b.evaluate<string>(`document.querySelector('[data-tab-kind="item"]').dataset.tabId`);
  const root = `[data-pane-tab="${id}"]`;
  const frame = await pluginFrameBrowser(t, b, pages, undefined, `${root} > iframe[data-plugin-frame="${pages}"]`);
  await frame.clientReady();
  await b.evaluate(`window.originalFrame = document.querySelector('${root} > iframe'); window.originalGrant = originalFrame.parentElement.dataset.pluginPage`);
  await frame.evaluate(`(() => {
    const draft = document.body.appendChild(document.createElement("textarea"));
    draft.id = "unsaved-editor";
    draft.value = "draft before the move";
    draft.setSelectionRange(2, 7);
  })()`);
  const checkDraft = async (target: string) => {
    assert.equal(await b.evaluate(`document.querySelector('${pane(target)} ${root} > iframe') === originalFrame &&
      originalFrame.parentElement.dataset.pluginPage === originalGrant`), true);
    assert.deepEqual(await frame.evaluate(`(() => {
      const draft = document.getElementById("unsaved-editor");
      return draft && [draft.value, draft.selectionStart, draft.selectionEnd];
    })()`), ["draft before the move", 2, 7]);
  };
  const drag = await b.start(trigger);
  await drag.move(pane(origin) + " " + body, .08, .45);
  assert.equal(await b.edge(), "left");
  await drag.drop();
  const left = await b.current();
  assert.notEqual(left, origin);
  assert.ok((await b.box(pane(left))).right < (await b.box(pane(origin))).left);
  assert.equal(await b.count(pane(origin) + " " + trigger), 0);
  await b.wait(pane(origin) + " " + tab(pages));
  const chosen = `[data-tab-id="${id}"][aria-current]`;
  await b.wait(pane(left) + " " + chosen);
  await checkDraft(left);
  const pageFrame = `[data-work-surface="${pages}"]:not([hidden]) > iframe[data-plugin-frame]`;
  await b.wait(pane(origin) + " " + pageFrame);
  await b.evaluate(`window.pageBeforeGroupMove = document.querySelector('${pane(origin)} ${pageFrame}')`);
  const back = await b.start(trigger);
  await back.move(pane(origin) + " " + tab(pages), .8, .5);
  assert.equal(await b.count("[data-tab-reorder-slot]"), 1);
  await back.drop();
  assert.equal(await b.current(), origin);
  await b.wait(pane(origin) + " " + chosen);
  assert.equal(await b.count(trigger), 1);
  await checkDraft(origin);
  const group = await b.start(pane(origin) + " " + tab(pages));
  await group.move(pane(origin) + " " + body, .92, .45);
  await group.drop();
  const right = await b.current();
  assert.notEqual(right, origin);
  await b.wait(pane(right) + " " + chosen);
  await checkDraft(right);
  await b.click(pane(right) + " " + tab(pages));
  await b.wait(pane(right) + " " + pageFrame);
  assert.equal(await b.evaluate(`document.querySelector('${pane(right)} ${pageFrame}') === pageBeforeGroupMove`), true, "the background page moved with the record");
});

const currentItem = '[data-tab-kind="item"][aria-current]';
async function openProgramme(t: TestContext, withoutMoveBefore = false) {
  const b = await open(t, withoutMoveBefore);
  if (!b) return;
  await b.click("[data-directory-toggle]");
  await b.wait(row("Programme"));
  await b.settle();
  await b.click(row("Programme"));
  await b.wait(currentItem);
  await b.settle();
  const id = await b.evaluate<string>(`document.querySelector('${currentItem}').dataset.tabId`);
  return { b, id };
}

test("PTG-11 a same-pane copy has its own editor and leaves the original draft intact", sandboxTimeout, async t => {
  const start = await openProgramme(t);
  if (!start) return;
  const { b, id } = start;
  const frameFor = (key: string) => `[data-pane-tab="${key}"] > iframe[data-plugin-frame="${pages}"]`;
  const original = await pluginFrameBrowser(t, b, pages, undefined, frameFor(id));
  await original.clientReady();
  await original.evaluate('window.draft = document.body.appendChild(document.createElement("textarea")); draft.value = "unfinished"');
  await b.evaluate(`window.firstEditor = document.querySelector('${frameFor(id)}')`);
  const copy = await b.start(currentItem + " .tab-item-trigger", 1);
  await copy.move(body, .5, .45);
  assert.equal(await b.edge(), "center");
  await copy.drop();
  const other = await b.evaluate<string>(`document.querySelector('${currentItem}').dataset.tabId`);
  assert.notEqual(other, id);
  await b.wait(frameFor(other));
  assert.equal(await b.evaluate(`firstEditor === document.querySelector('${frameFor(id)}') && firstEditor !== document.querySelector('${frameFor(other)}')`), true);
  const second = await pluginFrameBrowser(t, b, pages, undefined, frameFor(other));
  await second.clientReady();
  await second.evaluate('window.draft = document.body.appendChild(document.createElement("textarea")); draft.value = "another draft"');
  await b.click(`[data-tab-id="${id}"] .tab-item-trigger`);
  await b.wait(frameFor(id));
  assert.equal(await original.evaluate("draft.value"), "unfinished");
  await b.click(`[data-tab-id="${other}"] .tab-item-trigger`);
  await b.wait(frameFor(other));
  assert.equal(await second.evaluate("draft.value"), "another draft");
});

test("PTG-11 switching tabs after returning from the side panel keeps the main pane visible without moveBefore", sandboxTimeout, async t => {
  const start = await openProgramme(t, true);
  if (!start) return;
  const { b, id } = start;
  const record = `[data-tab-id="${id}"] .tab-item-trigger`;
  const checkPage = async (container: string, title: string) => {
    const selector = `${container} [data-pane-tab="${id}"] > iframe[data-plugin-frame="${pages}"]`;
    await b.wait(selector);
    const frame = await pluginFrameBrowser(t, b, pages, undefined, selector);
    await frame.waitFor("document.querySelector('.ProseMirror')?.textContent.includes('Programme for our next meeting.')");
    assert.equal(await frame.evaluate("document.querySelector('[data-pages-title]').value"), title);
    return frame;
  };
  const editTitle = (frame: Awaited<ReturnType<typeof checkPage>>, next: string) => frame.evaluate(`(() => {
    const title = document.querySelector('[data-pages-title]');
    title.value = ${JSON.stringify(next)};
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
  })()`);
  const editor = await checkPage(focused, "Programme");
  const item = await b.evaluate<string>(`document.querySelector('${currentItem}').dataset.itemId`);
  await editTitle(editor, "Updated programme");
  await moveTabToSide(b, id);
  const back = "[data-side-block]:not([hidden]):has([data-side-pane-tab]) [data-side-to-main]";
  await b.wait(back);
  const side = await checkPage("#side-panel", "Updated programme");
  await b.wait(focused + ` [data-work-surface="${pages}"] > iframe`);
  await b.settle();
  // A failed save must leave the live editor in place and able to accept another edit.
  await b.evaluate(`(() => {
    const path = "/projects/${b.projectId}/api/plugins/${pages}/pages/${item}";
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => new URL(input instanceof Request ? input.url : input, location.href).pathname === path &&
      (init?.method || input.method) === 'POST' ? Promise.resolve(new Response('{}', {status:503,headers:{'Content-Type':'application/json'}})) : original(input, init);
    window.restoreSave = () => { window.fetch = original; };
  })()`);
  await editTitle(side, "Recoverable edit");
  await b.click(back);
  await side.waitFor("!document.body.inert && document.querySelector('[data-pages-editor-status]').dataset.mwState === 'failed'");
  assert.equal(await b.count(record), 0);
  assert.equal(await side.evaluate("document.querySelector('[data-pages-title]').value"), "Recoverable edit");
  await b.evaluate("restoreSave()");
  await editTitle(side, "Revised programme");
  await b.click(back);
  await b.wait(record);
  await checkPage(focused, "Revised programme");
  await b.click(tab(pages));
  await b.settle();
  assert.equal(await b.count(focused), 1);
  await b.wait(focused + ` [data-work-surface="${pages}"] > iframe`);
  await b.click(record);
  await checkPage(focused, "Revised programme");
});

test("PTG-11 multi-tab switching, parking and splitting in one pane stay visible without moveBefore", sandboxTimeout, async t => {
  const b = await open(t, true);
  if (!b) return;
  assert.equal(await b.evaluate("typeof Element.prototype.moveBefore === 'function'"), false);
  const first = await b.current();
  const frameOf = (surface: string, scope = focused) => `${scope} [data-work-surface="${surface}"]:not([hidden]) > iframe[data-plugin-frame="${surface}"]`;

  await b.wait(frameOf(pages));
  const pagesFrame = await pluginFrameBrowser(t, b, pages, undefined, frameOf(pages));
  await pagesFrame.clientReady();
  await b.evaluate(`window.pagesFrameBefore = document.querySelector(${JSON.stringify(frameOf(pages))})`);

  await b.plugin(todo);
  await b.wait(frameOf(todo));
  const todoFrame = await pluginFrameBrowser(t, b, todo, undefined, frameOf(todo));
  await todoFrame.clientReady();
  await b.evaluate(`window.todoFrameBefore = document.querySelector(${JSON.stringify(frameOf(todo))})`);
  assert.equal(await b.count("[data-tab-pane]"), 1);
  assert.equal(await b.count("[data-parked-tab][hidden]"), 1, "first mounted tab stays connected in a parked section without moveBefore");

  // Switching back to the first tab keeps the active pane visible and preserves its live iframe.
  await b.click(tab(pages));
  await b.settle();
  assert.equal(await b.count("[data-tab-pane]"), 1);
  assert.equal(await b.count("[data-parked-tab][hidden]"), 1);
  assert.equal(await b.current(), first);
  await b.wait(frameOf(pages));
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(frameOf(pages))}) === window.pagesFrameBefore`), true);

  // Switching back to the second tab keeps both frames live without blanking the active section.
  await b.click(tab(todo));
  await b.settle();
  assert.equal(await b.count("[data-tab-pane]"), 1);
  assert.equal(await b.count("[data-parked-tab][hidden]"), 1);
  assert.equal(await b.current(), first);
  await b.wait(frameOf(todo));
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(frameOf(todo))}) === window.todoFrameBefore`), true);

  // Switching to Home parks both mounted tab sections cleanly; switching back unparks and reveals the active tab.
  await b.click("[data-tab-home] .tab-item-trigger");
  await b.settle();
  await b.wait(`${focused} [data-work-surface="home"]`);
  assert.equal(await b.count("[data-tab-pane]"), 1);
  assert.equal(await b.count("[data-parked-tab][hidden]"), 2);
  await b.click(tab(todo));
  await b.settle();
  assert.equal(await b.count("[data-tab-pane]"), 1);
  assert.equal(await b.count("[data-parked-tab][hidden]"), 1);
  assert.equal(await b.current(), first);
  await b.wait(frameOf(todo));
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(frameOf(todo))}) === window.todoFrameBefore`), true);

  // Splitting one tab out into a new pane keeps both panes visible and both live iframes intact.
  const split = await b.start(tab(todo));
  await split.move(`${pane(first)} ${body}`, .93, .45);
  assert.equal(await b.edge(), "right");
  await split.drop();
  assert.equal(await b.count("[data-tab-pane]"), 2);
  assert.equal(await b.count("[data-parked-tab]"), 0);
  const right = await b.current();
  assert.notEqual(right, first);
  await b.wait(frameOf(todo, pane(right)));
  await b.wait(frameOf(pages, pane(first)));
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(frameOf(todo, pane(right)))}) === window.todoFrameBefore`), true, "the dragged active tab keeps its live iframe across the split");
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(frameOf(pages, pane(first)))}) === window.pagesFrameBefore`), true, "the remaining tab keeps its live iframe across the split");
  const panes = await b.layout() as Array<{ id: string; showing: string[] }>;
  assert.deepEqual(panes.find(p => p.id === first)?.showing, [pages]);
  assert.deepEqual(panes.find(p => p.id === right)?.showing, [todo]);
});

test("PTG-11 a slot after the last member of a manual group stays inside the group", sandboxTimeout, async t => {
  const start = await openProgramme(t);
  if (!start) return;
  const { b, id } = start;
  await b.click(row("Invitation"));
  await b.wait(`${currentItem}:not([data-tab-id="${id}"])`);
  await b.evaluate(`document.querySelector('${currentItem}').dispatchEvent(new MouseEvent("contextmenu",
    { bubbles: true, cancelable: true, clientX: 300, clientY: 24 }))`);
  await b.click('[data-tab-menu-action="new-group"]');
  const group = "[data-tab-group] .tab-group-pages";
  await b.wait(group);
  await b.plugin(todo);
  const source = `[data-tab-id="${id}"]`;
  const drag = await b.start(source + " .tab-item-trigger");
  await drag.move(group + " .tab-item-trigger", .8, .5);
  assert.equal(await b.count(group + " .tab-item + [data-tab-reorder-slot]"), 1);
  await drag.drop();
  assert.equal(await b.count(group + " .tab-item + " + source), 1);
});

test("PTG-13 a center preview follows the actual third column when its neighbours reach their minimum width", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  const first = await b.current();
  const split = await b.start(tab(pages), 1);
  await split.move(body, .94, .45);
  await split.drop();
  const right = await b.current();
  const again = await b.start(pane(first) + " " + tab(pages), 1);
  await again.move(pane(first) + " " + body, .06, .4);
  await again.drop();
  await b.setViewport(820, 780);
  await b.settle();
  const target = await b.box(pane(right));
  assert.ok(target.width > 240 && target.width < 365);
  const center = await b.start(pane(first) + " " + tab(pages), 1);
  await center.move(pane(right) + " " + body, .52, .4);
  assert.equal(await b.edge(), "center");
  await b.settle();
  const preview = await b.box(overlay);
  assert.ok(preview.left >= target.left && preview.left - target.left < 10);
  assert.ok(preview.right <= target.right && target.right - preview.right < 10);
  await center.drop(true);
});

test("PTG-11 strip sorting keeps a slot and a phone-width window cannot acquire a hidden split", sandboxTimeout, async t => {
  const b = await open(t);
  if (!b) return;
  await b.plugin(todo);
  const order = () => b.evaluate<string[]>(`[...document.querySelectorAll('[data-tab-kind="plugin"]')].map(t => t.dataset.plugin)`);
  const [left, right] = await order();
  const reorder = await b.start(tab(right!));
  await reorder.move(tab(left!), .1, .5);
  assert.equal(await b.count("[data-tab-reorder-slot]"), 1);
  assert.equal(await b.edge(), null);
  await reorder.drop();
  assert.deepEqual(await order(), [right, left]);
  await b.setViewport(740, 780);
  await b.settle();
  const narrow = await b.start(tab(left!));
  await narrow.move(body, .9, .3);
  assert.equal(await b.edge(), null);
  await narrow.drop();
  assert.equal(await b.count("[data-tab-pane]"), 1);
  assert.deepEqual(await order(), [right, left]);
  await b.setViewport(780, 780);
  await b.click("[data-directory-toggle]");
  const home = '[data-directory-list] [data-directory-place="home"]';
  await b.wait(home);
  await b.settle();
  for (const cancel of [true, false]) {
    assert.equal(await b.count('[data-directory="over"] [data-plugin-stage][inert]'), 1);
    const from = await b.start(home);
    await from.move(body, .91, .5);
    assert.equal(await b.edge(), "right");
    await from.drop(cancel);
    assert.equal(await b.count("[data-tab-pane]"), cancel ? 1 : 2);
  }
  assert.equal(await b.count('[data-directory="closed"] [data-plugin-stage]:not([inert])'), 1);
});
