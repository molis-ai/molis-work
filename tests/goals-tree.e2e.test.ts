import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { boardSnapshot } from "./fixtures/goal-application.js";

test("Goals tree supports real collapse, search, status filtering and detail selection without changing project facts", { timeout: 60_000 }, async (t) => {
  const browser = await openGoalBrowser(t);
  if (!browser) return;
  const { store, origin, before, sessionId, command, evaluate, waitFor, click, reloadPage, showGoalStageList, goals } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await command("Page.navigate", { url: origin + "/goals/V1" }, sessionId);
  await command("Page.bringToFront", {}, sessionId);
  await waitFor("document.readyState === 'complete'");
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-tree-item][data-goal-id=CORE]')");
  await showGoalStageList();
  const dom = (selector: string) => "document.querySelector(" + JSON.stringify(selector) + ")";
  const screenshots = process.env.MOLIS_WORK_TEST_CAPTURE === "1" ? await mkdtemp(join(tmpdir(), "molis-work-gw5-tree-")) : null;
  async function capture(name: string) {
    if (!screenshots) return;
    const { data } = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(join(screenshots, name + ".png"), Buffer.from(data, "base64"));
    console.log("Tree UI capture: " + join(screenshots, name + ".png"));
  }
  await capture("desktop");
  const root = '[data-tree-item][data-goal-id="V1"]';
  const toggle = root + ' > .tree-row [data-tree-toggle]';
  await goals.evaluate("document.querySelector(" + JSON.stringify(toggle) + ")?.click()");
  assert.equal(await goals.evaluate(dom(root) + ".classList.contains('is-collapsed')"), true);
  assert.equal(await goals.evaluate(dom(toggle) + ".getAttribute('aria-expanded')"), "false");
  await goals.evaluate("document.querySelector(" + JSON.stringify(toggle) + ")?.click()");
  assert.equal(await goals.evaluate(dom(toggle) + ".getAttribute('aria-expanded')"), "true");

  // BL-121 ③ (T-337): compact density keeps the subgoal indent. The page body is body.immersive-workbench[data-board-view], so
  // goal-canvas.ts sets this list's indent to 0; the compact rule must still win (0,4,2 against 0,4,1) without the doubled class.
  const compactIndent = await goals.evaluate<{ margin: string; padding: string }>(`(() => {
    document.documentElement.dataset.density = "compact";
    const nest = document.querySelector('[data-goal-stage-list] [data-tree-item][data-goal-id="V1"] > .tree-children');
    const style = nest ? getComputedStyle(nest) : null;
    return { margin: style?.marginLeft ?? "", padding: style?.paddingLeft ?? "" };
  })()`);
  assert.deepEqual(compactIndent, { margin: "8px", padding: "4px" }, "compact density keeps the subgoal indent (BL-121 3 / T-337)");
  await goals.evaluate("delete document.documentElement.dataset.density");

  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "f", code: "KeyF", modifiers: 4, windowsVirtualKeyCode: 70 }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", modifiers: 4, windowsVirtualKeyCode: 70 }, sessionId);
  await waitFor("document.querySelector('[data-global-search-dialog]')?.open === true");
  assert.equal(await evaluate("document.activeElement.matches('[data-global-search]')"), true);
  const searchField = await evaluate<{ ok: boolean; appearance: string; bg: string; kbdRight: number; dialogRight: number; hasIcon: boolean }>(`(()=>{
    const dialog=document.querySelector('[data-global-search-dialog]');
    const field=dialog?.querySelector('.global-search-field');
    const input=dialog?.querySelector('[data-global-search]');
    const kbd=field?.querySelector('kbd');
    const paint=input?getComputedStyle(input):null;
    const dialogPaint=dialog?getComputedStyle(dialog):null;
    const box=dialog?.getBoundingClientRect();
    const key=kbd?.getBoundingClientRect();
    const hasIcon=Boolean(field?.querySelector('svg'));
    const appearance=paint?.appearance||'';
    const bg=paint?.backgroundColor||'';
    const flush=bg==='rgba(0, 0, 0, 0)'||bg==='transparent'||bg===dialogPaint?.backgroundColor;
    const chrome=paint?.borderTopWidth==='0px' && (paint?.boxShadow==='none'||paint?.boxShadow==='');
    return {
      ok: Boolean(dialog&&field&&input&&kbd&&hasIcon&&appearance==='none'&&flush&&chrome&&key&&box&&key.right<=box.right-8&&key.top>=box.top&&key.bottom<=box.bottom),
      appearance, bg, kbdRight: Math.round(key?.right||0), dialogRight: Math.round(box?.right||0), hasIcon, border: paint?.borderTopWidth, shadow: paint?.boxShadow
    };
  })()`);
  assert.ok(searchField.ok, "Global search field sits on the palette, with ⌘K inside the dialog " + JSON.stringify(searchField));
  await command("Input.insertText", { text: "zz-no-goal-e2e" }, sessionId);
  await waitFor(dom("[data-global-search-results] .global-search-empty") + " && document.querySelectorAll('[data-global-search-hit]').length === 0");
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor("document.querySelector('[data-global-search-dialog]')?.open !== true");
  assert.equal(await evaluate(dom(".desktop-goal-directory .tree-search")), null);

  await click("[data-global-search-open]");
  await waitFor("document.querySelector('[data-global-search-dialog]')?.open === true");
  const coreTitle = before.goals.find(goal => goal.goal_id === "CORE")!.title;
  await evaluate("(()=>{const input=document.querySelector('[data-global-search]');input.focus();input.value=" + JSON.stringify(coreTitle) + ";input.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await waitFor("Boolean(document.querySelector('[data-global-search-id=\"CORE\"]'))");
  await click('[data-global-search-id="CORE"]');
  await waitFor("document.querySelector('[data-global-search-dialog]')?.open !== true");
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");

  await showGoalStageList();
  await goals.click("[data-goal-stage-chrome] [data-tree-filter-trigger]");
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  assert.equal(await goals.evaluate(dom("[data-tree-filter]") + ".hidden"), true);
  assert.equal(await goals.evaluate("document.activeElement.matches('[data-tree-filter-trigger]')"), true);
  await goals.click("[data-tree-filter-trigger]");
  await goals.click('[data-status-filter][value="completed"]');
  assert.equal(await goals.evaluate(dom('[data-tree-item][data-goal-id="CORE"]') + ".hidden"), false);
  assert.equal(await goals.evaluate(dom('[data-tree-item][data-goal-id="WEB"]') + ".hidden"), true);
  assert.equal(await goals.evaluate(dom(root) + ".hidden"), false, "The ancestor remains visible so the completed child keeps its hierarchy");
  await goals.evaluate("new Promise((resolve) => setTimeout(resolve, 250))");
  await reloadPage();
  await goals.clientReady();
  await goals.waitFor(dom('[data-status-filter][value="completed"]') + "?.checked === true");
  assert.equal(await goals.evaluate(dom('[data-tree-item][data-goal-id="CORE"]') + ".hidden"), false);
  assert.equal(await goals.evaluate(dom('[data-tree-item][data-goal-id="WEB"]') + ".hidden"), true);
  assert.equal(await goals.evaluate(dom(root) + ".hidden"), false);
  await showGoalStageList();
  await goals.click("[data-goal-stage-chrome] [data-tree-filter-trigger]");
  await goals.click("[data-clear-status-filter]");
  assert.equal(await goals.evaluate(dom('[data-tree-item][data-goal-id="WEB"]') + ".hidden"), false);
  await showGoalStageList();
  await goals.evaluate("document.querySelector('[data-goal-stage-list] .tree-node[data-select-goal=\"CORE\"]').click()");
  await goals.waitFor("document.querySelector('[data-goal-node-workspace]')?.dataset.expandedGoal === 'CORE' && !document.querySelector('[data-goal-node-workspace]').hidden");
  await goals.waitFor(dom('.tree-node[data-select-goal="CORE"]') + ".getAttribute('aria-pressed') === 'true'");
  const core = before.goals.find(goal => goal.goal_id === "CORE")!;
  assert.equal(await goals.evaluate(dom('.tree-node[data-select-goal="CORE"] strong') + ".textContent"), core.title);
  await reloadPage();
  await goals.clientReady();
  await goals.waitFor(dom('.tree-node[data-select-goal="CORE"]') + ".getAttribute('aria-pressed') === 'true'");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  // A Goal page has no list drawer on a phone; search opens from the bar like everywhere else.
  await click("[data-global-search-open]");
  await waitFor("document.querySelector('[data-global-search-dialog]')?.open === true");
  assert.equal(await evaluate("document.activeElement.matches('[data-global-search]')"), true);
  assert.equal(await evaluate("document.documentElement.scrollWidth > innerWidth"), false);
  assert.equal(await goals.evaluate("document.documentElement.scrollWidth > innerWidth"), false);
  await capture("mobile");
  const after = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.deepEqual(after.goals, before.goals);
  assert.deepEqual(after.relations, before.relations);
  assert.deepEqual(after.runs, before.runs);
});
