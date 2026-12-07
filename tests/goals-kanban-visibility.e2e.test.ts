import assert from "node:assert/strict";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

async function createGoal(browser: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, id: string, title: string, outcome: string) {
  await browser.web.post(`/projects/${browser.projectId}/api/plugins/${GOALS_PLUGIN_ID}/goals`, { goal_id: id, title, outcome, priority: 10 });
  return id;
}

test("a desktop Kanban opens its columns after data refreshes while the board is hidden", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, click, waitFor, goals } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click('[data-plugin-id="goals"]');
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
  // T01-KANBAN-TOGGLE-01: an outside pointer closes floating details; Goals must retain its desktop columns.
  await goals.waitFor("[...document.querySelectorAll('[data-kanban-group]')].every(group => group.open && group.hasAttribute('data-layer-open'))");
  await click('[data-plugin-picker-popover] [data-plugin-id="inbox"]');
  await waitFor("document.querySelector('[data-titlebar-tabs] [data-tab-kind=plugin][aria-current][data-plugin=inbox]')");
  await waitFor("Boolean(document.querySelector('iframe[data-plugin-frame=\"goals\"]')?.closest('[hidden], [inert]'))");
  await goals.waitFor("[...document.querySelectorAll('[data-kanban-group]')].every(group => group.open && group.hasAttribute('data-layer-open'))");
  await click('[data-plugin-picker-popover] [data-plugin-id="goals"]');
  await waitFor("document.querySelector('[data-titlebar-tabs] [data-tab-kind=plugin][aria-current][data-plugin=goals]')");
  await goals.click('[data-board-view-tab="list"]');
  await goals.waitFor("document.querySelector('[data-goal-kanban]').clientWidth === 0");
  const created = await createGoal(browser, "HIDDEN-DESKTOP", "隐藏期间新增的工作", "显示看板后可以读到卡片");
  const selector = `[data-goal-kanban] [data-goal-id="${created}"]`;
  await goals.waitFor(`document.querySelector(${JSON.stringify(selector)})`, 15_000);
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-kanban]').clientWidth"), 0);
  await goals.click('[data-board-view-tab="kanban"]');
  await goals.waitFor("document.querySelector('[data-goal-kanban]').clientWidth > 839");
  assert.equal(await goals.evaluate("[...document.querySelectorAll('[data-kanban-group]')].every(group => group.open)"), true);
  await goals.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })`);
  const pointer = await goals.evaluate<{ open: boolean; height: number; hit: boolean; geometry: unknown }>(`(() => { const card = document.querySelector(${JSON.stringify(selector)}); const r = card.getBoundingClientRect();
    const target = document.elementFromPoint(r.x + 12, r.y + 12); return { open: card.closest('details').open, height: r.height, hit: card.contains(target),
      geometry: { rect: r.toJSON(), target: target?.outerHTML.slice(0, 300), cards: card.parentElement.getBoundingClientRect().toJSON() } }; })()`);
  assert.ok(pointer.open && pointer.height > 0 && pointer.hit, JSON.stringify(pointer));
});

test("a phone Kanban preserves a person's folded column through hidden refresh and reopening", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, click, goals } = browser;
  await createGoal(browser, "PHONE-BEFORE", "手机上待处理的工作", "保留人选的折叠状态");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click('[data-plugin-id="goals"]');
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
  await goals.click('[data-board-view-tab="kanban"]');
  const group = '[data-kanban-column="continue"] [data-kanban-group]';
  if (!await goals.evaluate(`document.querySelector(${JSON.stringify(group)}).open`)) await goals.click(`${group} > summary`);
  await goals.waitFor(`document.querySelector(${JSON.stringify(group)}).open`);
  await goals.click(`${group} > summary`);
  await goals.waitFor(`!document.querySelector(${JSON.stringify(group)}).open`);
  await goals.click('[data-board-view-tab="list"]');
  await goals.waitFor("document.querySelector('[data-goal-kanban]').clientWidth === 0");
  const created = await createGoal(browser, "PHONE-AFTER", "折叠后新增的工作", "刷新不替人展开");
  await goals.waitFor(`document.querySelector('[data-goal-kanban] [data-goal-id="${created}"]')`, 15_000);
  await goals.click('[data-board-view-tab="kanban"]');
  await goals.waitFor("document.querySelector('[data-goal-kanban]').clientWidth > 0");
  assert.equal(await goals.evaluate(`document.querySelector(${JSON.stringify(group)}).open`), false);
  await goals.click(`${group} > summary`);
  await goals.waitFor(`document.querySelector(${JSON.stringify(group)}).open`);
  assert.equal(await goals.evaluate(`document.querySelector('[data-goal-kanban] [data-goal-id="${created}"]').getBoundingClientRect().height > 0`), true);
});


test("D0013 cancelled goals remain selectable in list filters and their own Kanban column", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null); if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, click, goals } = browser;
  for (const width of [1440, 390]) {
    await command("Emulation.setDeviceMetricsOverride", {width,height:900,deviceScaleFactor:1,mobile:width===390}, sessionId);
    await navigate(() => command("Page.navigate", {url:`${origin}/projects/${projectId}/`},sessionId));
    await click('[data-plugin-id="goals"]');
    await goals.clientReady();
    await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
    await goals.click('[data-board-view-tab="list"]');
    const id=await goals.evaluate<string>("document.querySelector('[data-tree-item][data-goal-status=cancelled]')?.dataset.goalId");
    assert.ok(id, "the seeded cancelled goal is still listed");
    await goals.click('[data-tree-filter-trigger]');
    const checkbox='[data-status-filter][value="cancelled"]';
    await goals.waitFor(`document.querySelector(${JSON.stringify(checkbox)})`);
    await goals.click(checkbox);
    assert.equal(await goals.evaluate(`document.querySelector(${JSON.stringify(checkbox)}).checked`),true);
    assert.equal(await goals.evaluate(`document.querySelector('[data-tree-item][data-goal-id="${id}"] .tree-row').getBoundingClientRect().height > 0`),true);
    await goals.click('[data-clear-status-filter]');
    await goals.click('[data-tree-filter-trigger]');
    await goals.click('[data-board-view-tab="kanban"]');
    const group='[data-kanban-column="cancelled"] [data-kanban-group]';
    await goals.waitFor(`document.querySelector(${JSON.stringify(group)})`);
    if (!await goals.evaluate(`document.querySelector(${JSON.stringify(group)}).open`)) await goals.click(`${group} > summary`);
    const card=`[data-kanban-column="cancelled"] [data-kanban-card][data-goal-id="${id}"]`;
    await goals.evaluate(`document.querySelector(${JSON.stringify(card)}).scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})`);
    assert.equal(await goals.evaluate(`document.querySelector(${JSON.stringify(card)}).getBoundingClientRect().height > 0`),true);
    assert.equal(await goals.evaluate(`Boolean(document.querySelector('[data-kanban-column="continue"] [data-goal-id="${id}"]'))`),false);
  }
});
