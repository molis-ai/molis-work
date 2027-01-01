import { pressSideTool } from "./fixtures/workbench-bar.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { domCounters } from "./fixtures/dom-counters.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

// specs/visual-ui-experience VUX-36「监听/计时/观察/请求/动画可释放，无无限缓存」: doing the same thing again and again leaves
// nothing behind. Splitting a pane and closing it, switching plugins and opening and closing the side panel, each many times
// over, and opening and closing the Assistant with its list, side pane and bell, keep the page's nodes and listeners where they were, and its own arrays do not grow with the count (a
// closed pane's way back used to stay in the workspace's history map, one entry per pane ever opened).

test("VUX-36: splitting and closing, switching plugins, the side panel and the Assistant, again and again, leave nothing behind", { timeout: 540_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { evaluate, waitFor, navigate, command, sessionId, origin, projectId } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("todo")}` }, sessionId));
  await waitFor(`document.querySelector('[data-assistant-composer]') && document.querySelector('button[data-work-surface-open="${builtinPluginUuid("todo")}"][aria-current=page]')`, 20_000);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const measure = () => domCounters(command, sessionId);
  const split = async () => {
    await evaluate("document.querySelector('[data-layout-open]').click()");
    await waitFor("document.querySelector('[data-layout-split=right]')", 10_000);
    await evaluate("document.querySelector('[data-layout-split=right]').click()");
    await waitFor("document.querySelectorAll('.tab-pane').length >= 2", 10_000);
    await pause(250);
    // Merge into the original document, not the new empty Home pane. The next cycle must start on Todo too.
    await browser.click("[data-tab-pane]:first-of-type [data-tab-id][aria-current] .tab-item-trigger");
    await browser.click("[data-layout-open]");
    await browser.click("[data-layout-action=merge]");
    await waitFor("document.querySelectorAll('.tab-pane').length === 1 && document.querySelector('[data-titlebar-tabs] [data-tab-id][aria-current]')", 10_000);
    await pause(150);
  };
  const switchAround = async (settle = false) => {
    for (const plugin of ["coding", "pages", "issues", "todo"].map(builtinPluginUuid)) {
      await browser.click(`[data-plugin-strip] [data-work-surface-open="${plugin}"]`);
      await waitFor(`document.querySelector('button[data-work-surface-open="${plugin}"][aria-current=page]')`, 15_000);
      if (settle) await waitFor(`document.querySelector('[data-work-surface="${plugin}"]:not([data-pane-clone])')?.dataset.uiClientState === 'ready'`, 30_000);
      await pause(250);
    }
  };
  const side = async () => {
    await pressSideTool(browser, "files");
    await waitFor("document.body.dataset.sideOpen === 'true'", 10_000);
    await browser.click("[data-side-block=files] [data-side-close]");
    await waitFor("document.body.dataset.sideOpen !== 'true'", 10_000);
  };
  // The Assistant: its panel on a new work, the 更多 menu, a list of the information column and the bell, each opened and
  // closed, and the conversation maximised and restored (底栏第十三版: no tab row; the lists are the column's tabs).
  const shown = (selector: string) => `!!document.querySelector('${selector}')?.checkVisibility()`;
  const toggled = new Set<string>();
  const assistant = async () => {
    await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
    await waitFor(shown("[data-assistant-panel]"), 10_000); await pause(150);
    for (const toggle of ["[data-assistant-more]", '[data-info-tab="now"]']) {
      if (toggle === '[data-info-tab="now"]' && !(await evaluate<boolean>(shown(toggle)))) {
        await browser.click("[data-assistant-side-toggle]");
      }
      await waitFor(shown(toggle));
      toggled.add(toggle);
      await evaluate(`document.querySelector('${toggle}').click()`); await pause(150);
      await evaluate(`document.querySelector('${toggle}').click()`); await pause(100);
    }
    if (await evaluate<boolean>(shown("[data-assistant-expand]"))) {
      toggled.add("[data-assistant-expand]");
      await evaluate("document.querySelector('[data-assistant-expand]').click()"); await pause(150);
      await evaluate("document.querySelector('[data-assistant-retract]').click()"); await pause(100);
    }
    await evaluate("document.querySelector('[data-assistant-panel-close]').click()");
    await waitFor(`!${shown("[data-assistant-panel]")}`, 10_000); await pause(150);
    await browser.click("[data-bar-you]");
    await browser.click("[data-bar-notices]");
    await waitFor(shown("[data-notifications]"));
    await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor(`!${shown("[data-notifications]")}`);
    toggled.add("[data-bar-notices]");
  };
  // Opening a plugin makes one change notice, which the page keeps for owners that mount later: two arrays a round here, in a list that
  // stops at 256 notices (browser/shell-event-stream.ts).
  const cases: Array<[string, (warmup?: boolean) => Promise<void>, number, number?]> = [["split and close", split, 10], ["switch four plugins", (warmup) => switchAround(Boolean(warmup)), 10, 20], ["open and close the side panel", side, 10],
    ["open and close the Assistant, its list, side and bell", assistant, 10]];
  for (const [name, run, times, hints = 0] of cases) {
    // Twice first: the first runs build what is kept for good (compiled code, the panes' first frames).
    await run(true); await run(true);
    const before = await measure();
    for (let i = 0; i < times; i++) await run();
    const after = await measure();
    t.diagnostic(`${name} ×${times}: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    // On the CI runner the counts came back exactly the same after 10, 20 … 60 rounds (2027-01-01), so ten rounds and a narrow margin
    // find a smaller leak than sixty rounds and a wide one: three nodes, one listener in ten rounds, or one array a round.
    assert.ok(after.nodes <= before.nodes + 30, `${name} ×${times}: nodes ${before.nodes} → ${after.nodes}`);
    assert.ok(after.listeners <= before.listeners + 1, `${name} ×${times}: listeners ${before.listeners} → ${after.listeners}`);
    // Before the fix, each split and close kept an array (and its object and strings) for good: 12 more after ten rounds.
    // Plain objects are not checked: caches the engine keeps for a while move their count by a hundred either way.
    assert.ok(after.arrays - before.arrays < 8 + hints, `${name} ×${times}: arrays ${before.arrays} → ${after.arrays}`);
  }
  // Notices can be opened from the personal menu even when none are waiting.
  assert.ok(toggled.has("[data-bar-notices]") && toggled.has("[data-assistant-more]") && toggled.has('[data-info-tab="now"]') && toggled.has("[data-assistant-expand]"), `toggled: ${[...toggled].join(", ")}`);
});
