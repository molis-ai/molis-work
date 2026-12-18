import assert from "node:assert/strict";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

test("the narrow Goals list keeps nested titles clear of their status and opens the selected Goal by keyboard", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!b) return;
  const { goals } = b;
  const next = "/projects/" + b.projectId + "/?openPlugin=" + GOALS_PLUGIN_ID;
  const child = '.tree-node[data-select-goal="WEB-SCAN-ROW"]';
  await b.setViewport(390, 900);
  for (const lang of ["en", "zh", "ja"]) {
    const url = b.origin + "/locale?lang=" + lang + "&next=" + encodeURIComponent(next);
    await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
    await goals.clientReady();
    await goals.waitFor(`document.documentElement.lang.split("-")[0] === "${lang}" && document.querySelector('${child}')?.checkVisibility()`);
    await goals.evaluate("document.fonts.ready");
    // The visible title and the button with the full accessible name share one cell. Measure the words themselves.
    const rows = await goals.evaluate<Array<{
      id: string; left: number; width: number; gap: number; statusWidth: number; fits: boolean; shortened: boolean; fullTitle: string;
    }>>(`
      [...document.querySelectorAll('[data-tree-root] .tree-entry')].map(row => {
        const button = row.querySelector('.tree-node');
        const name = row.querySelector('.mw-presentation__tag strong');
        const title = name.getBoundingClientRect();
        const state = row.querySelector('.directory-row-state .goal-status');
        const status = state.getBoundingClientRect();
        return { id: button.dataset.selectGoal, left: title.left, width: title.width, gap: status.left - title.right,
          statusWidth: state.lastElementChild.getBoundingClientRect().width, fits: status.right <= innerWidth,
          shortened: name.scrollWidth > name.clientWidth, fullTitle: button.textContent };
      })`);
    for (const row of rows) {
      assert.ok(row.width > 0 && row.statusWidth > 0 && row.gap > 0 && row.fits, lang + " " + JSON.stringify(row));
    }
    const parent = rows.find(row => row.id === "WEB-SCAN");
    const nested = rows.find(row => row.id === "WEB-SCAN-ROW");
    assert.ok(parent && nested && nested.left > parent.left && nested.shortened);
    assert.equal(nested.fullTitle, b.before.goals.find(goal => goal.goal_id === nested.id)?.title);
  }
  await goals.evaluate(`document.querySelector('${child}').focus()`, undefined, "person");
  assert.ok(await goals.evaluate(`document.activeElement.matches('${child}')`));
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await goals.frameCommand("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...enter });
  await goals.frameCommand("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
  await goals.waitFor(`document.querySelector('[data-goal-event-document][data-goal-view="WEB-SCAN-ROW"]')?.checkVisibility()`);
  await goals.click("[data-goal-collapse]");
  await goals.waitFor(`document.querySelector('${child}[aria-pressed="true"]')?.checkVisibility()`);
  await goals.waitFor(`document.hasFocus() && document.activeElement.matches('${child}')`);
  for (const type of ["rawKeyDown", "keyUp"]) {
    await goals.frameCommand("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  }
  await goals.waitFor(`document.activeElement.matches('[data-goal-stage-list] :focus-visible:not(${child})')`);
});

test("the Goals canvas keeps the keyboard target in view when entering and leaving a Goal", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!b) return;
  const { goals } = b;
  const url = b.origin + "/projects/" + b.projectId + "/?openPlugin=" + GOALS_PLUGIN_ID;
  await b.setViewport(390, 900);
  await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  await goals.clientReady();
  await goals.click('[data-board-view-tab="canvas"]');
  await goals.waitFor("document.querySelector('[data-graph-node]')?.checkVisibility()");
  await goals.evaluate("document.querySelector('[data-graph-viewport]').focus()", undefined, "person");
  const press = async (key: string, windowsVirtualKeyCode: number) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await goals.frameCommand("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode });
    }
  };
  // Pan past the first node so the browser cannot reveal it with a positive scroll offset.
  for (let i = 0; i < 8; i++) await press("ArrowRight", 39);
  assert.ok(await goals.evaluate("document.querySelector('[data-graph-node]').getBoundingClientRect().right < 0"));
  await press("Tab", 9);
  const node = await goals.evaluate<string>("document.activeElement.dataset.goalId");
  assert.ok(node);
  const onScreen = `(() => {
    const target = document.activeElement;
    const rect = target.getBoundingClientRect();
    return document.hasFocus() && target.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })()`;
  assert.ok(await goals.evaluate(onScreen));
  await press("Enter", 13);
  await goals.waitFor(`document.querySelector('[data-goal-event-document][data-goal-view="${node}"]')?.checkVisibility()`);
  await goals.click("[data-goal-collapse]");
  await goals.waitFor(`document.activeElement.dataset.goalId === "${node}" && ${onScreen}`);
  await press("Tab", 9);
  assert.ok(await goals.evaluate(`document.activeElement.matches('[data-graph-node] button') && ${onScreen}`));
});
