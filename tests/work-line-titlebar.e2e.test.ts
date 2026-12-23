import { pressSideTool } from "./fixtures/workbench-bar.js";
import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";

const chrome = sharedGoalChrome();
const painted = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";

test("VUX-07 dragging the side panel keeps crowded tabs accessible without resizing the window", sandboxTimeout, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["goals"] });
  if (!b) return;
  const { command, sessionId, evaluate, waitFor } = b;
  await b.setViewport(1700, 920);
  await b.navigate(() => command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-tab-home]')");
  await evaluate(`(() => {
    window.layoutErrors = [];
    addEventListener('error', e => { if (e.message.includes('ResizeObserver')) layoutErrors.push(e.message); });
    const entry = document.createElement("button");
    entry.dataset.workbenchItemPlugin = ${JSON.stringify(builtinPluginUuid("goals"))};
    document.body.append(entry);
    for (let i = 0; i < 4; i++) {
      entry.dataset.workbenchItemId = "goal-" + i;
      entry.dataset.workbenchItemTitle = "Quarterly planning and project delivery " + i;
      entry.click();
    }
    entry.remove();
  })()`);
  await evaluate(painted);
  const tabs = await evaluate<string[]>(`Array.from(document.querySelectorAll('[data-titlebar-tabs] .tab-item'), node => node.dataset.itemId)`);
  assert.equal(tabs.filter(id => id?.startsWith("goal-")).length, 4, JSON.stringify(tabs));
  await pressSideTool(b, "files");
  await waitFor("document.body.dataset.sideOpen === 'true' && document.querySelector('.side-panel-divider').getClientRects().length");
  const measure = async () => {
    await evaluate(painted);
    return evaluate<{ tab: number; strip: number; side: number; reachable: boolean; bar: number; window: number; x: number; y: number; all: boolean }>(`(() => {
      const width = selector => document.querySelector(selector).getBoundingClientRect().width;
      const r = document.querySelector('.side-panel-divider').getBoundingClientRect();
      const tab = document.querySelector('[data-titlebar-tabs] [data-tab-id][aria-current] .tab-item-trigger');
      const box = tab.getBoundingClientRect();
      const reachable = tab.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      return { reachable, tab: width('[data-titlebar-tabs] .tab-item[data-tab-kind=item]'), strip: width('[data-titlebar-tabs]'), side: width('[data-side-panel]'),
        bar: document.querySelector('.workbench-header').getBoundingClientRect().right, window: innerWidth, x: r.x + r.width/2, y: r.y + r.height/2,
        all: Boolean(document.querySelector('[data-titlebar-tabs] [data-tab-all]').getClientRects().length) };
    })()`);
  };
  const drag = async (from: {x: number; y: number}, target: number) => {
    for (const type of ["mousePressed", "mouseMoved", "mouseReleased"]) {
      await command("Input.dispatchMouseEvent", { type, x: type === "mousePressed" ? from.x : target,
        y: from.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 }, sessionId);
    }
    return measure();
  };
  const initial = await measure();
  const before = await drag(initial, initial.x + 250);
  const wider = await drag(before, before.x - 560);
  // The cards stand from the top of the window, so the strip ends where they begin (decision 110 ④).
  assert.equal(wider.window, before.window);
  for (const at of [before, wider]) assert.ok(at.bar <= at.window - at.side && at.bar > at.window - at.side - 24, JSON.stringify(at));
  assert.ok(wider.side > before.side + 150, JSON.stringify({ before, wider }));
  assert.ok(wider.reachable && wider.tab > 0 && wider.strip > 0, JSON.stringify({ before, wider }));
  const back = await drag(wider, before.x);
  assert.ok(Math.abs(back.tab - before.tab) < 2, JSON.stringify({ before, wider, back }));
  assert.ok(before.reachable && back.reachable);
  assert.equal(back.all, before.all);
  assert.deepEqual(await evaluate("window.layoutErrors"), []);
});
