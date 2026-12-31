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
      id: string; left: number; width: number; gap: number; statusWidth: number; fits: boolean; lines: number; fullTitle: string;
    }>>(`
      [...document.querySelectorAll('[data-tree-root] .tree-entry')].map(row => {
        const button = row.querySelector('.tree-node');
        const name = row.querySelector('.mw-presentation__tag strong');
        const title = name.getBoundingClientRect();
        const state = row.querySelector('.directory-row-state .goal-status');
        const status = state.getBoundingClientRect();
        return { id: button.dataset.selectGoal, left: title.left, width: title.width, gap: status.left - title.right,
          statusWidth: state.lastElementChild.getBoundingClientRect().width, fits: status.right <= innerWidth,
          lines: Math.round(title.height / parseFloat(getComputedStyle(name).lineHeight)), fullTitle: button.textContent };
      })`);
    for (const row of rows) {
      assert.ok(row.width > 0 && row.statusWidth > 0 && row.gap > 0 && row.fits, lang + " " + JSON.stringify(row));
    }
    const parent = rows.find(row => row.id === "WEB-SCAN");
    const nested = rows.find(row => row.id === "WEB-SCAN-ROW");
    assert.ok(parent && nested && nested.left > parent.left && nested.lines === 2, `a long title goes on to a second line and no further: ${JSON.stringify(nested)}`);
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

test("the current Goals tree keeps its title and status columns when opened from archive or trash", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!b) return;
  const { goals } = b;
  await b.setViewport(320, 800);
  for (const collection of ["archive", "trash"]) {
    const url = b.origin + "/projects/" + b.projectId + "/" + collection;
    await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
    const current = '[data-goal-collection-fold="current"]';
    await goals.waitFor(`document.body.dataset.boardView === "${collection}" && document.querySelector('${current} > summary')?.checkVisibility()`);
    if (!await goals.evaluate(`document.querySelector('${current}').open`)) await goals.click(current + " > summary");
    const leaf = '.tree-node[data-select-goal="WEB-SCAN-NEST"]';
    await goals.waitFor(`document.querySelector('${leaf}')?.checkVisibility()`);
    const rows = await goals.evaluate<{ width: number; status: number; left: number; fits: boolean }[]>(`
      ['WEB', 'WEB-SCAN-NEST'].map(id => {
        const row = document.querySelector('[data-tree-root] .tree-node[data-select-goal="' + id + '"]').closest('.tree-entry');
        const label = row.querySelector('.mw-presentation__tag strong, .tree-title-line strong').getBoundingClientRect();
        const state = row.querySelector('.directory-row-state').getBoundingClientRect();
        return { width: label.width, status: state.right, left: label.left,
          fits: label.width > 0 && state.width > 0 && label.right <= state.left && state.right <= innerWidth };
      })`);
    const [parent, child] = rows;
    assert.ok(parent && child && child.left > parent.left, collection + " still shows the hierarchy");
    assert.ok(parent.fits && child.fits, collection + " leaves both titles and statuses visible " + JSON.stringify(rows));
    assert.ok(child.width >= parent.width / 2, collection + " leaves space to read the nested title " + JSON.stringify(rows));
    assert.ok(Math.abs(parent.status - child.status) < 1, collection + " keeps statuses aligned");
  }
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
  const focusCanvas = () => goals.evaluate("document.querySelector('[data-graph-viewport]').focus()", undefined, "person");
  await focusCanvas();
  const press = async (key: string, windowsVirtualKeyCode: number) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await goals.frameCommand("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode });
    }
  };
  // Pan past the first node so the browser cannot reveal it with a positive scroll offset.
  const right = () => goals.evaluate<number>("document.querySelector('[data-graph-node]').getBoundingClientRect().right");
  for (let left = 30; await right() >= 0 && left; left--) await press("ArrowRight", 39);
  assert.ok(await right() < 0);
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

  // The overview keeps its camera while the detail is open, even if its pane gets narrower.
  await b.setViewport(1440, 900);
  await goals.waitFor("innerWidth > 1000");
  await focusCanvas();
  for (let i = 0; i < 7; i++) await press("ArrowLeft", 37);
  await press("Tab", 9);
  assert.ok(await goals.evaluate(`document.activeElement.getBoundingClientRect().left > 390 && ${onScreen}`));
  await press("Enter", 13);
  await goals.waitFor(`document.querySelector('[data-goal-event-document][data-goal-view="${node}"]')?.checkVisibility()`);
  await b.setViewport(390, 900);
  await goals.waitFor("innerWidth < 400");
  await goals.click("[data-goal-collapse]");
  await goals.waitFor(`document.activeElement.dataset.goalId === "${node}"`);
  assert.ok(await goals.evaluate(onScreen));

  // Each toolbar can completely cover a small node that is inside the viewport.
  for (const [control, steps] of [['.goal-canvas-tools > div', 8], ['[data-board-view-tab="canvas"]', 5]] as const) {
    await focusCanvas();
    for (let i = 0; i < steps; i++) await press("-", 189);
    const pan = await goals.evaluate<{ deltaX: number; deltaY: number }>(`(() => {
      const node = document.querySelector('[data-graph-node]').getBoundingClientRect();
      const tools = document.querySelector('${control}').getBoundingClientRect();
      return {
        deltaX: node.x + node.width / 2 - tools.x - tools.width / 2,
        deltaY: node.y + node.height / 2 - tools.y - tools.height / 2,
      };
    })()`);
    const { x, y } = await goals.point("[data-graph-viewport]");
    await b.command("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, ...pan }, b.sessionId);
    await goals.waitFor(`(() => {
      const rect = document.querySelector('[data-graph-node]').getBoundingClientRect();
      return Boolean(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('${control}'));
    })()`);
    await press("Tab", 9);
    assert.ok(await goals.evaluate(`document.activeElement.dataset.goalId === "${node}" && ${onScreen}`), control);
  }
});

test("91B-2 every view opens the same Goal page, names the way back, and returns to where it was", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!b) return;
  const { goals } = b;
  await b.setViewport(1440, 900);
  const url = b.origin + "/projects/" + b.projectId + "/?openPlugin=" + GOALS_PLUGIN_ID;
  await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  await goals.clientReady();
  const opened = (id: string) => goals.waitFor(`document.querySelector('[data-goal-node-workspace]')?.checkVisibility()
    && document.querySelector('[data-goal-event-document][data-goal-view="${id}"]')?.checkVisibility()`);
  const back = () => goals.evaluate<string>("document.querySelector('[data-goal-back-label]').textContent");
  const word = (key: string) => goals.evaluate<string>(`t.text(${JSON.stringify(key)})`);
  const view = async (name: string) => {
    await goals.click(`[data-board-view-tab="${name}"]`);
    await goals.waitFor(`document.querySelector('[data-goal-canvas-shell]').dataset.boardView === '${name}'`);
  };

  // The list stays a whole list: the open Goal covers it, the list keeps its width and scroll and takes no keys while covered.
  await view("list");
  const list = "document.querySelector('[data-goal-stage-list]')";
  const width = await goals.evaluate<number>(`${list}.getBoundingClientRect().width`);
  await goals.click('.tree-node[data-select-goal="PLATFORM"]');
  await opened("PLATFORM");
  const order = await goals.evaluate<string[]>(`Array.from(document.querySelectorAll('[data-tree-root] [data-tree-item]'), row => row.dataset.goalId)`);
  const next = order[order.indexOf("PLATFORM") + 1];
  assert.ok(next);
  await goals.click("[data-goal-next]");
  await opened(next);
  await goals.click("[data-goal-previous]");
  await opened("PLATFORM");
  // Where the list stood under the open Goal (the click itself scrolls its target into view first) is where it stands on the way back.
  await goals.evaluate(`${list}.scrollTop = 60`);
  const top = await goals.evaluate<number>(`${list}.scrollTop`);
  assert.ok(top > 0);
  assert.equal(await back(), await word("goals.workbench-stage.list"));
  assert.equal(await goals.evaluate<number>(`${list}.getBoundingClientRect().width`), width);
  assert.equal(await goals.evaluate(`${list}.inert`), true);
  // The Goal's own actions sit in the bar; its work frame is one of them.
  assert.equal(await goals.evaluate("Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more] [data-goal-open-frame=\"PLATFORM\"]'))"), true);
  // Up and down the tree in place: a child, then its parent again; the way back stays the list.
  await goals.click('.goal-doc-child[data-goal-open="CORE"]');
  await opened("CORE");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-view=\"CORE\"] .goal-doc-crumb a').dataset.goalOpen"), "PLATFORM");
  assert.equal(await back(), await word("goals.workbench-stage.list"));
  await goals.click(".goal-doc-crumb > a");
  await opened("PLATFORM");
  await goals.click("[data-goal-collapse]");
  await goals.waitFor(`document.activeElement.matches('.tree-node[data-select-goal="PLATFORM"]') && !${list}.inert`);
  assert.equal(await goals.evaluate<number>(`${list}.scrollTop`), top);

  // The board fills the pane and its toolbar spans the same width: one start and one end line for both.
  await view("kanban");
  const edges = await goals.evaluate<number[]>(`(() => {
    const bar = document.querySelector('[data-goal-stage-chrome]').getBoundingClientRect();
    const groups = [...document.querySelectorAll('[data-kanban-column]')];
    if (groups.some(group => group.checkVisibility() !== Boolean(group.querySelector('[data-kanban-card]')))) throw new Error("Only populated columns should appear");
    const columns = groups.filter(group => group.checkVisibility()).map(column => column.getBoundingClientRect());
    return [bar.left, columns[0].left, bar.right, columns.at(-1).right].map(Math.round);
  })()`);
  assert.equal(edges[0], edges[1], JSON.stringify(edges));
  assert.equal(edges[2], edges[3], JSON.stringify(edges));
  // The board names itself, and the Goal looked at last takes the keyboard on the way back.
  await goals.click('[data-kanban-card][data-goal-id="PLATFORM"]');
  await opened("PLATFORM");
  assert.equal(await back(), await word("goals.workbench-stage.board"));
  await goals.click('.goal-doc-child[data-goal-open="INTERFACES"]');
  await opened("INTERFACES");
  await goals.click("[data-goal-collapse]");
  await goals.waitFor("document.activeElement.matches('[data-kanban-card][data-goal-id=\"INTERFACES\"]')");

  await view("canvas");
  await goals.waitFor("document.querySelector('[data-graph-node][data-goal-id=\"PLATFORM\"]')?.checkVisibility()");
  await goals.evaluate("document.querySelector('[data-graph-node][data-goal-id=\"PLATFORM\"]').focus()", undefined, "person");
  for (const type of ["rawKeyDown", "keyUp"]) {
    await goals.frameCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "rawKeyDown" ? { text: "\r" } : {}) });
  }
  await opened("PLATFORM");
  assert.equal(await back(), await word("goals.workbench-stage.canvas"));
  // 「···」 › 打开工作框 opens the Goal's frame.
  await goals.click("[data-goal-bar-end] [data-goal-more] > summary");
  await goals.click('[data-goal-open-frame="PLATFORM"]');
  await goals.waitFor("document.querySelector('[data-goal-frame-surface][data-frame-goal=\"PLATFORM\"]')?.checkVisibility()");
});

test("91B-2 the trash page is a whole list; restoring a Goal takes effect at once and can be undone", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!b) return;
  const { goals } = b;
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/trash" }, b.sessionId));
  const row = '[data-goal-stage-list] [data-goal-collection-fold="trash"] .tree-node[data-select-goal="AUTO-CONNECT"]';
  await goals.waitFor(`document.body.dataset.boardView === 'trash' && document.querySelector('${row}')?.checkVisibility() && !document.querySelector('[data-goal-view]')`);
  assert.equal(await goals.evaluate(`document.querySelector('${row}').closest('.tree-entry').hasAttribute('data-dimmed')`), true);
  await goals.click(row);
  await goals.waitFor("document.querySelector('.trash-goal-document[data-goal-view=\"AUTO-CONNECT\"]')?.checkVisibility()");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-back-label]').textContent"), await goals.evaluate("t.text('goals.tree-ui.trash')"));
  await goals.click("[data-open-goal-restore]");
  // No dialog: the Goal is back in the current list, the trash shows its list again, and the host's toast offers 撤销.
  const toast = "document.querySelector('[data-toast], [data-molis-host-toast]')";
  await b.waitFor(`${toast}?.classList.contains('is-visible') && ${toast}.querySelector('[data-toast-action]')`, 15_000);
  assert.equal(await goals.evaluate("Boolean(document.querySelector('dialog[open]'))"), false);
  await goals.waitFor(`!document.querySelector('${row}') && !document.querySelector('[data-goal-node-workspace]').checkVisibility()`, 15_000);
  const data = "JSON.parse(document.querySelector('#molis-work-data').textContent)";
  assert.deepEqual(await goals.evaluate(`[${data}.trashed_goals.length, ${data}.goals.some(item => item.goal.goal_id === 'AUTO-CONNECT')]`), [0, true]);
  await b.click("[data-toast-action]");
  await goals.waitFor(`document.querySelector('${row}')?.checkVisibility()`, 15_000);
});
