import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

test("project workbench adds tabs without replacing existing ones and keeps split panes", { timeout: 90_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, {}, undefined, undefined, true);
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, openGoalFrame, origin, projectId, homeDirectory, goals } = browser;
  // T405-17B5-UI-02: observing pane GETs does not wait for them or change the next CDP command.
  const paneReads: Array<{ url: string; started: number; finished?: number }> = [];
  const observePane = (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => {
    if (request.method !== "GET" || !request.url?.includes("workbenchPane=")) return;
    const read = { url: request.url, started: Date.now(), finished: undefined as number | undefined }; paneReads.push(read); if (paneReads.length > 12) paneReads.shift();
    response.once("finish", () => { read.finished = Date.now(); });
  };
  browser.server?.on("request", observePane);
  t.after(() => { browser.server?.off("request", observePane); });
  for (const plugin_id of ["feed", "inbox"] as const) {
    await addProjectPlugin(browser.web, projectId!, plugin_id);
  }

  await browser.setViewport(1440, 1000);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home' && !document.querySelector(':is([data-titlebar-tabs], [data-tab-strip]) .tab-item[aria-current]')");
  assert.equal(await evaluate("document.querySelector('[data-workspace-history=back]')?.disabled"), true);
  assert.equal(await evaluate("document.querySelector('[data-workspace-history=forward]')?.disabled"), true);
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('.tab-item[aria-current]')?.dataset.tabKind === 'plugin' && !document.querySelector('.tab-item[data-tab-kind=mother]') && document.querySelector('[data-workspace-history=back]')?.disabled === false");
  await click("[data-workspace-history=back]");
  await waitFor("document.body.dataset.desktopSurface === 'home' && !document.querySelector(':is([data-titlebar-tabs], [data-tab-strip]) .tab-item[aria-current]')");
  assert.equal(await evaluate("document.querySelector('[data-workspace-history=forward]')?.disabled"), false);
  await click("[data-workspace-history=forward]");
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('.tab-item[aria-current]')?.dataset.tabKind === 'plugin'");
  await click("[data-corner-home]");
  await waitFor("document.body.dataset.desktopSurface === 'home' && !document.querySelector(':is([data-titlebar-tabs], [data-tab-strip]) .tab-item[aria-current]')");
  // 07-S2: the project home left the tabs for the kept plugins; ＋ (the start page, beside the tabs since the work line took the
  // foot: specs/work-line §6.5) stays fully right of the history buttons.
  assert.equal(await evaluate("(() => { const add = document.querySelector('.immersive-titlebar [data-plugin-picker-toggle]')?.getBoundingClientRect(); const hist = document.querySelector('.workspace-history')?.getBoundingClientRect(); return Boolean(add && hist && add.left + 1 >= hist.right - 1); })()"), true, "the strip's ＋ stays fully to the right of history buttons");
  assert.equal(await evaluate("document.querySelector('.tab-item[data-tab-kind=mother]')"), null);
  assert.equal(await evaluate("document.querySelectorAll('[data-tab-pane]').length"), 1);
  assert.equal(await evaluate("document.querySelector('[data-work-surface=home]')?.hidden"), false);
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && !document.querySelector('.tab-item[data-tab-kind=mother]') && document.querySelector('.tab-item[aria-current]')?.dataset.tabKind === 'plugin'");
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
  // PTG-01 the Goals page is its plugin tab, current while the pane shows it.
  assert.equal(await evaluate("document.querySelector('.tab-item[aria-current]')?.dataset.plugin"), "goals");
  assert.equal(await evaluate("document.querySelector('.tab-item[aria-current]')?.hasAttribute('data-preview') || false"), false);
  assert.equal(await evaluate("document.querySelector('.tab-group[data-tab-group]')"), null);
  assert.equal(await goals.evaluate("document.querySelector('[data-board-view-tab=kanban]') != null"), true);
  assert.equal(await evaluate("document.querySelector('[data-container-tabs]')?.hidden"), true);
  assert.equal(await evaluate("document.querySelector('.immersive-titlebar [data-titlebar-tabs] .tab-item[data-plugin=goals][data-tab-kind=plugin]') != null"), true);
  assert.equal(await evaluate("document.querySelector('[data-tab-pane] [data-tab-strip]')?.hidden"), true);
  assert.equal(await evaluate("document.querySelector('.tab-item[data-tab-kind=home]')"), null, "口径 3: the project home is the Dock's, not a tab");
  await openGoalFrame('.tree-node[data-select-goal="CORE"]');
  await waitFor("document.querySelector('.tab-item[aria-current][data-plugin=goals][data-tab-kind=item][data-item-id=CORE]')");
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  // RAC-2687: the same Goal tab changes view, then returns to its absent/default Frame view.
  const layoutKey = "molis-work-tab-workspace:" + projectId;
  // The work view has no entry of its own on the Frame: a link that names it (as placement's and the Feed's do) opens it in the same tab.
  await browser.openGoalWork('CORE');
  await waitFor(`JSON.parse(localStorage.getItem(${JSON.stringify(layoutKey)})).panes.some(p=>p.tabs.some(t=>t.itemId==='CORE'&&t.view==='work'))`);
  await goals.click('[data-goal-collapse]');
  await waitFor(`JSON.parse(localStorage.getItem(${JSON.stringify(layoutKey)})).panes.every(p=>p.tabs.filter(t=>t.itemId==='CORE').every(t=>!Object.hasOwn(t,'view')))`);
  assert.equal(await evaluate("document.querySelector('.tab-item[data-tab-kind=mother]')"), null);
  assert.equal(await evaluate("document.querySelector('.tab-item[aria-current]').hasAttribute('data-preview')"), false);
  const coreTabId = await evaluate<string>("document.querySelector('.tab-item[aria-current]').dataset.tabId");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await goals.clientReady();
  await goals.evaluate("document.querySelector('[data-board-view-tab=list]')?.click()");
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('.tab-item[aria-current]')?.dataset.tabKind === 'plugin'");
  await goals.waitFor("!document.querySelector('[data-goal-canvas-shell]')?.hidden && document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'list' && document.querySelector('.tree-node[data-select-goal=\"INTERFACES\"]')?.getClientRects().length > 0");
  await openGoalFrame('.tree-node[data-select-goal="INTERFACES"]');
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'INTERFACES'");
  const interfacesTabId = await evaluate<string>("document.querySelector('.tab-item[aria-current]').dataset.tabId");
  assert.notEqual(interfacesTabId, coreTabId);
  assert.equal(await evaluate("document.querySelector('[data-tab-id=\"" + coreTabId + "\"]') != null"), true);
  assert.equal(await evaluate("document.querySelector('.tab-item[data-tab-kind=mother]')"), null);
  assert.equal(await evaluate("document.querySelector('.tab-item[aria-current]').hasAttribute('data-preview')"), false);
  await click('[data-tab-id="' + coreTabId + '"] .tab-item-trigger');
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  await navigate(() => command("Page.reload", {}, sessionId));
  await waitFor("document.querySelector('.tab-item[aria-current]')?.dataset.tabId === " + JSON.stringify(coreTabId));
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  await click('[data-tab-id="' + interfacesTabId + '"] [data-tab-close]');
  await waitFor("document.querySelector('.tab-item[data-tab-kind=item][aria-current]')");
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  await evaluate("document.querySelector('[data-tab-id=\"" + coreTabId + "\"] .tab-item-trigger')?.focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Delete", windowsVirtualKeyCode: 46 }, sessionId);
  await waitFor("!document.querySelector('.tab-item[data-tab-kind=item][data-item-id=CORE]')");
  // The top strip's ＋ is the start page (specs/work-line §6.5): a plugin opens from its tile there, beside the tabs already open.
  await click('[data-plugin-strip] [data-plugin-id="feed"]');
  await waitFor("document.body.dataset.desktopSurface === 'feed' && document.querySelector('.tab-item[aria-current][data-tab-kind=plugin][data-plugin=feed]')");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await goals.clientReady();
  await goals.evaluate("document.querySelector('[data-board-view-tab=list]')?.click()");
  await openGoalFrame('.tree-node[data-select-goal="INTERFACES"]');
  await waitFor("document.querySelector('.tab-item[aria-current][data-plugin=goals][data-tab-kind=item][data-item-id=INTERFACES]')");
  assert.equal(await evaluate("document.querySelector('.tab-group[data-tab-group]')"), null);
  await click('[data-titlebar-tabs] .tab-item[data-plugin=goals][data-tab-kind=item] .tab-item-trigger');
  assert.equal(await evaluate("(() => { const hist = document.querySelector('.workspace-history')?.getBoundingClientRect(); const rail = document.querySelector('[data-titlebar-tabs] [data-tab-scroll]')?.getBoundingClientRect(); if (!hist || !rail) return false; const hit = document.elementFromPoint(hist.left + hist.width / 2, hist.top + hist.height / 2); if (!hit?.closest('.workspace-history') || hit.closest('.tab-item')) return false; return [...document.querySelectorAll('[data-titlebar-tabs] .tab-item')].every((tab) => { const box = tab.getBoundingClientRect(); if (box.width < 1) return true; const hangingLeft = box.left < rail.left - 1 && box.right > rail.left + 1; const visibleOverHistory = box.right > Math.max(hist.left, rail.left) + 1 && box.left < hist.right - 1; return !hangingLeft && !visibleOverHistory; }); })()"), true, "history buttons stay above scrolled tabs");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "F10", code: "F10", windowsVirtualKeyCode: 121, modifiers: 8 }, sessionId);
  await waitFor("document.querySelector('[data-workspace-tab-menu]').matches(':popover-open')");
  await click("[data-tab-menu-action=new-group]");
  await waitFor("document.querySelector('.tab-group[data-tab-group]')");
  assert.notEqual(await evaluate("getComputedStyle(document.querySelector('.tab-group[data-tab-group]')).backgroundColor"), "rgba(0, 0, 0, 0)", "a user group is a tinted run in its colour");
  await click(".tab-group-label");
  await waitFor("document.querySelector('.tab-group[data-collapsed=true]')");
  assert.equal(await evaluate("[...document.querySelectorAll('.tab-group[data-collapsed=true] .tab-item')].every(tab => tab.getClientRects().length === 0)"), true);
  await click(".tab-group-label");
  await waitFor("document.querySelector('.tab-group[data-collapsed=true]') === null");
  await evaluate("document.querySelector('[data-tab-edge=right]').click()");
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  try { assert.equal(await evaluate("document.querySelector('[data-titlebar-tabs]')?.hidden"), true); }
  catch (error) {
    const state = await command("Runtime.evaluate", { expression: "(()=>({surface:document.body?.dataset.desktopSurface,panes:[...document.querySelectorAll('[data-tab-pane]')].map(p=>({id:p.dataset.tabPane,current:p.querySelector('.tab-item[aria-current]')?.outerHTML.slice(0,200),goal:p.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal}))}))()", returnByValue: true }, sessionId, 1500).catch(observation => ({ unavailable: String(observation) }));
    t.diagnostic("T405 workspace after split " + JSON.stringify({ paneReads, state })); throw error;
  }
  assert.equal(await evaluate("[...document.querySelectorAll('[data-tab-pane] [data-tab-strip]')].every(strip => !strip.hidden && strip.querySelector('[data-tab-id]'))"), true);
  assert.equal(await evaluate(`(() => {
    const panes = [...document.querySelectorAll('[data-tab-pane]')].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const left = panes[0].querySelector('[data-tab-strip]').getBoundingClientRect();
    const right = panes[1].getBoundingClientRect();
    return left.right <= right.left + 1;
  })()`), true);
  await evaluate("document.querySelector('[data-tab-pane-close]').click()");
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 1");
  assert.equal(await evaluate("document.querySelector('[data-titlebar-tabs]')?.hidden"), false);
  assert.equal(await evaluate("document.querySelector('[data-titlebar-tabs] .tab-item') != null"), true);
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 1");
  await browser.setViewport(390, 844);
  await waitFor("innerWidth === 390");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await goals.clientReady();
  await goals.evaluate("document.querySelector('[data-board-view-tab=list]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'list' && Boolean(document.querySelector('.tree-node[data-select-goal=CORE]'))");
  const goalTabsBefore = await evaluate<number>("document.querySelectorAll('.tab-item[data-plugin=goals][data-item-id=CORE]').length");
  await openGoalFrame('.tree-node[data-select-goal="CORE"]');
  await waitFor("document.querySelector('.tab-item[data-plugin=goals][data-item-id=CORE][aria-current]')");
  assert.equal(await evaluate("document.querySelectorAll('.tab-item[data-plugin=goals][data-item-id=CORE]').length"), goalTabsBefore + 1);
  const mothersBefore = await evaluate<number>("document.querySelectorAll('.tab-item[data-tab-kind=mother]').length");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('.tab-item[aria-current]')?.dataset.tabKind === 'plugin'");
  assert.equal(await evaluate("document.querySelectorAll('.tab-item[data-tab-kind=mother]').length"), mothersBefore);
  assert.equal(await evaluate("document.querySelector('.tab-item[data-plugin=goals][data-item-id=CORE]') != null"), true);
  await browser.setViewport(1440, 1000);
  await evaluate(`(() => { for (let i = 0; i < 32; i += 1) document.querySelector("[data-tab-close]")?.click(); })()`);
  // Closing every tab, plugin tabs included, leaves the project's home, which is no tab (07-S2). The work's tabs only: 07-S1 put
  // the right side's glyph tabs (also .tab-item) in the title bar, outside the work's strips, so they are not counted.
  const workTabs = "document.querySelectorAll(':is([data-titlebar-tabs], [data-tab-strip]) .tab-item:not([data-side-tabs] .tab-item)').length";
  await waitFor(`${workTabs} === 0`);
  await click('[data-plugin-strip] [data-plugin-id="home"]');
  await waitFor(`${workTabs} === 0 && document.body.dataset.desktopSurface === 'home' && !document.querySelector(':is([data-titlebar-tabs], [data-tab-strip]) .tab-item[aria-current]')`);
  assert.equal(await evaluate("document.body.dataset.desktopSurface"), "home");
});

test("RAC-2687 the real cross-project placement card opens the associated Goal's generic work view", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, origin, projectId, homeDirectory, goals } = browser;
  await addProjectPlugin(browser.web, projectId!, "pages");
  const target = await createProject(browser.web, "PR2 destination");
  await addProjectPlugin(browser.web, target.project_id, "goals");

  const { goal: targetGoal } = await browser.web.post<{ goal: { goal_id: string } }>(
    `/projects/${target.project_id}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`,
    { title: "CORE destination goal", outcome: "Cross-project placement target", idempotency_key: randomUUID() },
  );
  const targetGoalId = targetGoal.goal_id;
  const pages = openPagesStore(homeDirectory, projectId!);
  const page = pages.create({ title: "跨项目输入", body: { type: "doc", content: [] } });
  pages.close();
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  // A host-rendered object slot, using the public placement UI and the actual owner object, not a mocked response.
  await evaluate(`(async () => {
    const object={kind:'pages_document',id:${JSON.stringify(page.id)},project_id:${JSON.stringify(projectId)}};
    await molisWorkRequest('/projects/'+${JSON.stringify(projectId)}+'/api/placement/link',{body:{object,project_id:${JSON.stringify(target.project_id)}}});
    const slot=document.createElement('div');slot.dataset.placementSlot='';slot.id='pr2-placement-slot';
    slot.setAttribute('data-assistant-context',JSON.stringify({object}));
    slot.style.cssText='position:fixed;left:300px;top:160px;z-index:10';document.body.append(slot);
    await molisPlacement.paintBar(slot);
  })()`);
  await click('#pr2-placement-slot .placement-bar');
  await waitFor("Boolean(document.querySelector('.placement-panel [data-placement-action=attach]'))");
  await click('.placement-panel [data-placement-action=attach]');
  await waitFor(`Boolean(document.querySelector('dialog.placement-dialog input[name=target][value="${target.project_id}|goal|${targetGoalId}"]'))`);
  await click(`dialog.placement-dialog input[name=target][value="${target.project_id}|goal|${targetGoalId}"]`);
  await click('dialog.placement-dialog [data-placement-confirm]');
  await waitFor("[...document.querySelectorAll('.placement-toast button')].some(b=>b.textContent==='打开 Goal')");
  await navigate(() => evaluate("[...document.querySelectorAll('.placement-toast button')].find(b=>b.textContent==='打开 Goal').click()"));
  await waitFor(`document.body.dataset.projectId===${JSON.stringify(target.project_id)}`);
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-node-workspace]')?.hidden===false");
  const saved = await evaluate<string>(`localStorage.getItem('molis-work-tab-workspace:'+${JSON.stringify(target.project_id)})`);
  assert.ok(JSON.parse(saved).panes.some((pane: { tabs: Array<{ itemId?: string; view?: string }> }) => pane.tabs.some(tab => tab.itemId === targetGoalId && tab.view === "work")));
  assert.doesNotMatch(saved, /"goalView"|"feedTask"/);
});
