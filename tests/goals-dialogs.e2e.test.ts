import { buildMolisWorkWebView } from "./fixtures/web-view.js";

import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";

import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { GoalProjectApplication, boardSnapshot } from "./fixtures/goal-application.js";

test("QEA-167 refreshing create choices preserves the unsaved draft, selected relations and text cursor without creating a Goal", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { store, origin, sessionId, command, navigate, showGoalStageList, projectId, goals } = browser;
  // The catalog's project owns the Goal: its pages and Runtime plugin routes are served under the project prefix.
  const prefix = `/projects/${projectId}`;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/RELEASE" }, sessionId));
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')");
  await showGoalStageList();
  await goals.click("[data-goal-stage-chrome] [data-open-create]");
  await goals.waitFor("document.activeElement?.name === 'title'");
  // Measure the final layout without sampling the moving bottom edge. Motion itself is covered on the component board.
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  // BL-1055: all advanced fields are inside the shared fold, including the last priority field.
  await goals.click("[data-create-form] [data-slot=collapsible] > summary");
  await goals.waitFor("document.querySelector('[data-create-form] .mw-collapsible__body [name=priority]')?.checkVisibility()");
  // The form sections already supply their own spacing. The fold adds no gaps or extra space below the last field group.
  assert.equal(await goals.evaluate(`(() => {
    const fold = document.querySelector('[data-create-form] .create-more');
    const groups = [...fold.querySelectorAll('.create-more-group')].map(node => node.getBoundingClientRect());
    return groups.length > 1 && groups.every((box, i) => i === 0 || Math.abs(box.top - groups[i - 1].bottom) < 1)
      && Math.abs(fold.getBoundingClientRect().bottom - groups.at(-1).bottom) < 1;
  })()`), true);
  await goals.evaluate(`(() => {
    const form = document.querySelector('[data-create-form]');
    form.elements.title.value = 'Unsaved draft';
    form.elements.outcome.value = 'Keep my input';
    form.elements.parent_goal_id.value = 'V1';
    form.querySelector('[name=dependency_goal_ids][value=INTERFACES]').checked = true;
    form.elements.parent_goal_id.dispatchEvent(new Event('change', {bubbles:true}));
    form.elements.title.focus(); form.elements.title.setSelectionRange(2, 7, 'backward');
  })()`, undefined, "person");
  const response = await fetch(origin + prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", {
    method: "POST", headers: { "content-type": "application/json", origin,
      "x-molis-work-control-token": "goals-risk-test-control-token-0123456789",
      "x-molis-work-idempotency-key": "refresh-dialog-external-goal" },
    body: JSON.stringify({ goal_id: "NEW-CHOICE", title: "New available choice", outcome: "Refresh available choices",
      why: "Another operation changed the board", business_logic: "Keep the open form intact", priority: 10,
      acceptance_criteria: ["Available as a new choice"] }),
  });
  assert.equal(response.status, 201, await response.text());
  const baseline = boardSnapshot(store, DEMO_PROJECT_ID);
  // The external write delivers the new option through the mounted Goals page.
  await goals.waitFor("document.querySelector('[data-create-form] [name=parent_goal_id] option[value=NEW-CHOICE]')");
  assert.deepEqual(await goals.evaluate(`(() => {
    const form = document.querySelector('[data-create-form]');
    return {open: document.querySelector('[data-create-dialog]').open, title: form.elements.title.value,
      outcome: form.elements.outcome.value, parent: form.elements.parent_goal_id.value,
      dependencies: [...form.querySelectorAll('[name=dependency_goal_ids]:checked')].map(input=>input.value),
      focus: document.activeElement.name, start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd,
      direction: document.activeElement.selectionDirection};
  })()`), { open: true, title: "Unsaved draft", outcome: "Keep my input", parent: "V1",
    dependencies: ["INTERFACES"], focus: "title", start: 2, end: 7, direction: "backward" });
  await goals.click('[data-create-dialog] [data-close-create]');
  const after = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.deepEqual(after.goals, baseline.goals);
  assert.deepEqual(after.relations, baseline.relations);
  assert.deepEqual(after.claims, baseline.claims);
  assert.deepEqual(after.runs, baseline.runs);
});

test("Goal dialogs create once after retry, cancel without writes, and trash/restore the same Goal with history", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { store, origin, before, sessionId, command, evaluate, waitFor, navigate, reloadPage, showGoalStageList, projectId, goals } = browser;
  // The catalog's project owns the Goal: its pages and Runtime plugin routes are served under the project prefix.
  const prefix = `/projects/${projectId}`;
  const dom = (selector: string) => "document.querySelector(" + JSON.stringify(selector) + ")";
  const goalId = "DIALOG-BROWSER";
  const current = () => boardSnapshot(store, DEMO_PROJECT_ID);
  const goal = () => current().goals.find(item => item.goal_id === goalId)!;
  await command("Network.enable", {}, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/RELEASE" }, sessionId));
  await goals.waitFor(dom("[data-open-create]"));
  await showGoalStageList();
  await goals.click("[data-goal-stage-chrome] [data-open-create]");
  await goals.waitFor(dom("[data-create-dialog]") + ".open");
  await goals.waitFor("document.activeElement?.name === 'title'");
  const values = { goal_id: goalId, title: '新建 "<safe>', priority: "67", outcome: "A recoverable result", why: "Keep user history",
    business_logic: "Create, cancel, trash, restore", acceptance_criteria: "Can be created\nCan be restored" };
  await goals.evaluate("(() => {const form=" + dom("[data-create-form]") + "; for(const [name,value] of Object.entries(" + JSON.stringify(values) + ")){form.elements[name].value=value;form.elements[name].dispatchEvent(new Event('input',{bubbles:true}));} return true;})()");
  await goals.evaluate("(() => { const form=" + dom("[data-create-form]") + "; form.elements.parent_goal_id.value='V1'; form.elements.parent_goal_id.dispatchEvent(new Event('change',{bubbles:true})); const dependency=form.querySelector('[name=dependency_goal_ids][value=INTERFACES]'); dependency.checked=true; dependency.dispatchEvent(new Event('change',{bubbles:true})); return true; })()");
  const parentTitle = before.goals.find(item => item.goal_id === "V1")!.title;
  const dependencyTitle = before.goals.find(item => item.goal_id === "INTERFACES")!.title;
  assert.equal(await goals.evaluate(dom("[data-parent-preview]") + ".textContent"), "关系预览：新目标归在「" + parentTitle + "」名下（只用于层级归类，不用等它先完成）。");
  assert.equal(await goals.evaluate(dom("[data-dependency-preview]") + ".textContent"), "关系预览：新目标需等待 「" + dependencyTitle + "」 完成后才能收尾（平时记进展、做准备不受影响）。");
  await command("Network.setBlockedURLs", { urls: [origin + prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals"] }, sessionId);
  const createSubmit = '[data-create-form] button[type="submit"]';
  await goals.click(createSubmit);
  await goals.waitFor("!" + dom("[data-create-error]") + ".hidden && !" + dom(createSubmit) + ".disabled");
  assert.equal(await goals.evaluate(dom('[data-create-form] [name="title"]') + ".value"), values.title);
  assert.deepEqual(current().goals, before.goals);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await navigate(() => goals.click(createSubmit));
  await goals.clientReady();
  await goals.waitFor(dom('[data-goal-view="' + goalId + '"]'));
  assert.equal(goal().title, values.title);
  assert.equal(goal().outcome, values.outcome);
  assert.equal(goal().why, values.why);
  assert.equal(goal().business_logic, values.business_logic);
  assert.equal(goal().priority, 67);
  assert.equal(goal().definition_state, "draft");
  assert.equal(goal().accepted_at, null);
  const app = new GoalProjectApplication(store);
  assert.deepEqual(
    app.acceptanceView(DEMO_PROJECT_ID, goalId).requirements.map((item) => item.statement).sort(),
    ["Can be created", "Can be restored"],
  );
  assert.equal(current().goals.length, before.goals.length + 1);
  const saved = structuredClone(goal());
  const newRelations = () => current().relations.filter(item => item.from_goal_id === goalId)
    .map(({ from_goal_id, to_goal_id, type, state }) => ({ from_goal_id, to_goal_id, type, state })).sort((a,b) => a.type.localeCompare(b.type));
  const expectedRelations = [
    { from_goal_id: goalId, to_goal_id: "INTERFACES", type: "depends_on", state: "active" },
    { from_goal_id: goalId, to_goal_id: "V1", type: "part_of", state: "active" },
  ];
  assert.deepEqual(newRelations(), expectedRelations);
  const openTrash = '[data-goal-view="' + goalId + '"] [data-open-goal-trash]';
  const openTrashMenu = async () => {
    await browser.openGoalWork();
    if (!await goals.evaluate(dom(".goal-more") + ".open")) await goals.click(".goal-more > summary");
    await goals.click(openTrash);
  };
  await openTrashMenu();
  await goals.waitFor(dom("[data-goal-trash-dialog]") + ".open");
  assert.equal(await goals.evaluate(dom("[data-goal-trash-target-title]") + ".textContent"), values.title);
  await goals.click('[data-goal-trash-dialog] footer [data-close-goal-trash]');
  assert.equal(await goals.evaluate(dom("[data-goal-trash-dialog]") + ".open"), false);
  assert.deepEqual(goal(), saved);
  await openTrashMenu();
  const trashSubmit = "[data-goal-trash-submit]", reason = '[data-goal-trash-form] [name="reason"]';
  // BP goals trash reason optional: the reason box does not hold the submit back.
  assert.equal(await goals.evaluate(dom(reason) + ".required"), false);
  await goals.evaluate(dom(reason) + ".value='Package migration browser test'");
  await command("Network.setBlockedURLs", { urls: [origin + prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/" + goalId + "/trash"] }, sessionId);
  await goals.click(trashSubmit);
  await goals.waitFor("!" + dom("[data-goal-trash-error]") + ".hidden && !" + dom(trashSubmit) + ".disabled");
  assert.equal(await goals.evaluate(dom(reason) + ".value"), "Package migration browser test");
  assert.deepEqual(goal(), saved);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  // The server may have saved while the browser is still waiting for its response (frame fetch goes through parent shell).
  await evaluate(`{
    const original = window.fetch; window.trashRequests = 0;
    window.fetch = async (url, options) => {
      const response = await original(url, options);
      if (String(url).endsWith('/trash') && options?.method === 'POST') {
        window.trashRequests++;
        window.trashResponseReady = true;
        await new Promise(resolve => { window.releaseTrashResponse = resolve; });
      }
      return response;
    };
  }`);
  await goals.click(trashSubmit);
  await waitFor("window.trashResponseReady === true");
  assert.ok(goal().trashed_at, "the production endpoint has already saved the original Goal");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-trash-form]').getAttribute('aria-busy')"), "true");
  // 服务接入 §10.6 ASC-40: deliberately press a disabled cancel control while the real response is held.
  const pendingCancel = '[data-goal-trash-dialog] footer [data-close-goal-trash]';
  await goals.evaluate(`(() => {
    window.pendingCancelPointerDowns = 0;
    document.querySelector(${JSON.stringify(pendingCancel)}).addEventListener('pointerdown', () => { window.pendingCancelPointerDowns++; });
  })()`);
  assert.equal(await goals.evaluate(dom(pendingCancel) + ".disabled"), true);
  const cancelPoint = await goals.evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector(${JSON.stringify(pendingCancel)}).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  const frameBox = await evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector('iframe[data-plugin-frame="goals"]').getBoundingClientRect();
    return { x: r.x, y: r.y };
  })()`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: frameBox.x + cancelPoint.x, y: frameBox.y + cancelPoint.y, button: "left", clickCount: 1 }, sessionId);
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: frameBox.x + cancelPoint.x, y: frameBox.y + cancelPoint.y, button: "left", clickCount: 1 }, sessionId);
  assert.equal(await goals.evaluate("window.pendingCancelPointerDowns"), 1);
  assert.equal(await goals.evaluate(dom(pendingCancel) + ".disabled"), true);
  await command('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, sessionId);
  await command('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27}, sessionId);
  await goals.evaluate("document.querySelector('[data-goal-trash-form]').requestSubmit()");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-trash-dialog]').open"), true);
  assert.equal(await evaluate("window.trashRequests"), 1, "pending submit cannot issue a second mutation");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-trash-target-id]').textContent"), goalId);
  await navigate(() => evaluate("window.releaseTrashResponse()"));
  await goals.clientReady();
  await goals.waitFor(dom("[data-open-goal-restore]"));
  assert.ok(goal().trashed_at);
  assert.equal(goal().title, saved.title);
  assert.equal(goal().created_at, saved.created_at);
  await reloadPage();
  await goals.clientReady();
  await goals.waitFor("document.querySelector('.trash-goal-panel--restore [data-open-goal-restore]')");
  await goals.evaluate("document.querySelector('.trash-goal-panel--restore [data-open-goal-restore]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-trash-dialog]')?.open === true && document.querySelector('[data-goal-trash-title]')?.textContent === '恢复目标'");
  await goals.evaluate(dom(reason) + ".value='Restore the same Goal'");
  await navigate(() => goals.click(trashSubmit));
  await goals.clientReady();
  await goals.waitFor(dom('[data-goal-view="' + goalId + '"]'));
  assert.equal(goal().trashed_at, null);
  assert.equal(goal().goal_id, saved.goal_id);
  assert.equal(goal().created_at, saved.created_at);
  assert.deepEqual(goal().acceptance_criteria, saved.acceptance_criteria);
  assert.equal(current().goals.length, before.goals.length + 1);
  const view = buildMolisWorkWebView(store, new GoalProjectApplication(store), { projectId: DEMO_PROJECT_ID });
  const events = view.goals.find(item => item.goal.goal_id === goalId)!.events;
  assert.equal(events.filter(event => event.type === "goal.created").length, 1);
  assert.ok(events.some(event => event.reason === "Package migration browser test"));
  assert.ok(events.some(event => event.reason === "Restore the same Goal"));
  assert.deepEqual(current().goals.filter(item => item.goal_id !== goalId), before.goals);
  assert.deepEqual(current().relations.filter(item => item.from_goal_id !== goalId), before.relations);
  assert.deepEqual(newRelations(), expectedRelations);
  assert.deepEqual(current().runs, before.runs);
});

// T-285: an HTML maxlength counts UTF-16 units, so a title of two-unit characters was stopped at 60 while the route counts 120
// characters; the box caps by characters now, and the person's 120 characters reach the Goal whole.
test("RAC-2700 the new-Goal title box caps at 120 characters, not 120 UTF-16 units, and a 121st character is stopped", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { store, origin, sessionId, command, waitFor, navigate, showGoalStageList, projectId, goals } = browser;
  const prefix = `/projects/${projectId}`;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/RELEASE" }, sessionId));
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')");
  await showGoalStageList();
  const openCreate = async () => {
    await goals.click("[data-goal-stage-chrome] [data-open-create]");
    await goals.waitFor("document.activeElement?.name === 'title'");
  };
  const titleState = () => goals.evaluate<{ chars: number; units: number; value: string }>(
    "(() => { const v = document.querySelector('[data-create-form]').elements.title.value; return { chars: [...v].length, units: v.length, value: v }; })()");
  // RAC-2808: persistence precedes the create response's own navigation. Finish that page before returning to RELEASE.
  const assertGoalPage = async (goalId: string, title: string) => {
    const url = origin + prefix + "/goals/" + encodeURIComponent(goalId);
    const titleSelector = `[data-frame-goal="${goalId}"] [data-frame-goal-title]`;
    await waitFor(`location.href === ${JSON.stringify(url)}`);
    await goals.clientReady();
    await goals.waitFor(`(() => {
      const title = document.querySelector(${JSON.stringify(titleSelector)});
      return title?.getClientRects().length > 0 && getComputedStyle(title).visibility === 'visible';
    })()`);
    const { frameTree } = await command<{ frameTree: { frame: { url: string; parentId?: string } } }>("Page.getFrameTree", {}, sessionId);
    assert.equal(frameTree.frame.parentId, undefined, "the selected Goal is in the main frame");
    assert.equal(frameTree.frame.url, url);
    assert.equal(await goals.evaluate(`document.querySelector(${JSON.stringify(titleSelector)}).textContent`), title);
    assert.deepEqual(await goals.evaluate(`Array.from(document.querySelectorAll('[role="alert"], [data-create-error]'))
      .filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible' && node.textContent.trim())
      .map(node => node.textContent.trim())`), [], "the created or returned Goal page has no visible error");
  };
  const submitGoal = async (title: string) => {
    // Register the existing navigation wait before the real submit, including the third title case.
    await navigate(() => goals.click("[data-create-submit]"));
    const goal = boardSnapshot(store, DEMO_PROJECT_ID).goals.find((item: { title: string }) => item.title === title);
    assert.ok(goal, "the submitted title is persisted by the Goal owner");
    assert.equal(goal.title, title);
    await assertGoalPage(goal.goal_id, title);
  };
  const releaseTitle = boardSnapshot(store, DEMO_PROJECT_ID).goals.find((goal: { goal_id: string }) => goal.goal_id === "RELEASE")!.title;
  const backToBoard = async () => {
    let reply: { errorText?: string } | undefined;
    await navigate(async () => { reply = await command<{ errorText?: string }>("Page.navigate", { url: origin + prefix + "/goals/RELEASE" }, sessionId); });
    assert.equal(reply?.errorText, undefined, "return navigation has no protocol error");
    await assertGoalPage("RELEASE", releaseTitle);
    await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')");
    await showGoalStageList();
    await goals.waitFor(`(() => { const button = document.querySelector('[data-goal-stage-chrome] [data-open-create]');
      return button?.getClientRects().length > 0 && !button.disabled && !button.closest('[inert]'); })()`);
  };
  await openCreate();
  await goals.frameCommand("Input.insertText", { text: "😀".repeat(120) });
  assert.deepEqual(await titleState(), { chars: 120, units: 240, value: "😀".repeat(120) }, "120 two-unit characters fit whole");
  await goals.frameCommand("Input.insertText", { text: "😀" });
  assert.equal((await titleState()).chars, 120, "a 121st character is stopped");
  await submitGoal("😀".repeat(120));
  await backToBoard();
  await openCreate();
  await goals.frameCommand("Input.insertText", { text: "a".repeat(120) });
  assert.deepEqual(await titleState(), { chars: 120, units: 120, value: "a".repeat(120) }, "120 plain characters fit");
  await goals.frameCommand("Input.insertText", { text: "a" });
  assert.equal((await titleState()).chars, 120, "a 121st plain character is stopped");
  await submitGoal("a".repeat(120));
  await backToBoard();
  // The mixed case: neither a units slice nor a plain code-point slice leaves half of a two-unit character behind.
  await openCreate();
  await goals.frameCommand("Input.insertText", { text: "😀".repeat(119) + "a" });
  assert.deepEqual(await titleState(), { chars: 120, units: 239, value: "😀".repeat(119) + "a" }, "119 two-unit characters and one plain character fit");
  await goals.frameCommand("Input.insertText", { text: "😀" });
  const mixed = await titleState();
  assert.deepEqual({ chars: mixed.chars, units: mixed.units, value: mixed.value }, { chars: 120, units: 239, value: "😀".repeat(119) + "a" }, "the extra two-unit character is cut whole, not by units");
  assert.ok([...mixed.value].every((character) => { const point = character.codePointAt(0)!; return point < 0xD800 || point > 0xDFFF; }), "no lone surrogate is left in the value");
  await submitGoal("😀".repeat(119) + "a");
});

test("D0209 the trash dialog settles focus after the board refresh: Escape returns it, a gone trigger falls back, a reopened dialog keeps it", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { origin, sessionId, command, evaluate, waitFor, navigate, reloadPage, projectId, goals } = browser;
  const prefix = `/projects/${projectId}`;
  const dom = (selector: string) => "document.querySelector(" + JSON.stringify(selector) + ")";
  const rowTrigger = (goalId: string) => `[data-goal-view="${goalId}"] [data-open-goal-trash]`;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/INTERFACES" }, sessionId));
  await goals.waitFor(dom(rowTrigger("INTERFACES")));
  // The trash entry sits in the Goal's work view. Opening that view may navigate the page, so each phase opens it before
  // installing its board read hold: a navigation after the hold would drop the hold with the old page.
  await browser.openGoalWork();
  const openTrash = async () => {
    if (!await goals.evaluate(dom(".goal-more") + ".open")) await goals.click(".goal-more > summary");
    await goals.click(rowTrigger("INTERFACES"));
    await goals.waitFor(dom("[data-goal-trash-dialog]") + ".open");
    // Opening the confirmation closes the menu that offered the action: an open menu would rightly make the host read
    // the workspace as mid-interaction and skip the very refresh a close settles on.
    assert.equal(await goals.evaluate(dom(".goal-more") + ".open"), false);
  };
  const pressEscape = async () => {
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  };

  // Every phase holds the close's own board refresh behind an explicit barrier pair, installed before the dialog is
  // closed: the interceptor must see the request (arrival) before anything proceeds, and the phase's focus assertions
  // run only after that held refresh is released. Every projection request the phase issues stays held until the release,
  // so a background refresh cannot consume the hold, and a fresh page and interceptor per phase keep one phase's traffic
  // out of the next — a prior refresh can never be caught by a later interceptor.
  const shownSummary = `document.activeElement?.matches('.goal-more > summary') && document.activeElement.closest('[data-goal-view="INTERFACES"]') !== null && document.activeElement.getClientRects().length > 0`;
  const holdBoardRead = async () => {
    await evaluate(`{ window.boardReadArrived = false; window.boardReadReleased = false; window.boardReadConsumed = false;
      window.boardReadGate = new Promise(resolve => { window.releaseBoardRead = resolve; });
      const original = window.fetch;
      window.fetch = async (url, options) => {
        if (String(url).includes("/api/board/refresh") && !window.boardReadReleased) {
          window.boardReadArrived = true;
          await window.boardReadGate;
          const response = await original(url, options);
          await response.clone().text();
          window.boardReadConsumed = true;
          return response;
        }
        return original(url, options);
      }; }`);
  };
  const releaseBoardRead = () => evaluate("window.boardReadReleased = true; window.releaseBoardRead()");
  const freshPhase = async () => {
    await reloadPage();
    await goals.clientReady();
    await goals.waitFor(dom(rowTrigger("INTERFACES")));
    await browser.openGoalWork();
    await holdBoardRead();
  };

  // Phase 1: Escaping the dialog closes it; with the close's own refresh held and then released, focus is back on the
  // visible menu summary the entry folded out of — never on the action button that closing the menu hides.
  await holdBoardRead();
  await openTrash();
  await pressEscape();
  await waitFor("window.boardReadArrived === true");
  await releaseBoardRead();
  await goals.waitFor(shownSummary);
  await goals.waitFor(dom("[data-goal-trash-dialog]") + ".open === false");

  // Phase 2: take the return point away while the close's refresh is held, then release and settle: the redrawn-away
  // summary falls back to the same Goal's own visible 目标要求 entry beside it — the package's way back when the
  // original entry is gone on a Goal's page — not to the list-page create entry.
  const shownInfo = `document.activeElement?.matches('[data-goal-view="INTERFACES"] .goal-info-actions > [data-event-reader="description"]') && document.activeElement.getClientRects().length > 0`;
  await freshPhase();
  await openTrash();
  await pressEscape();
  await waitFor("window.boardReadArrived === true");
  await goals.evaluate("document.querySelector('.goal-more')?.remove()");
  await releaseBoardRead();
  await waitFor("window.boardReadConsumed === true");
  await goals.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await goals.waitFor(shownInfo);

  // Phase 3: reopening the dialog while the earlier close's refresh is still held: the stale close neither moves focus
  // out of the reopened dialog nor consumes the return point its own open just bound. Release alone proves nothing —
  // the dialog is already open — so the released response is waited for consumed, then two animation frames bound the
  // settle's whole microtask chain, and only then may the reopened dialog be checked and closed. Its own close runs on
  // a released projection, so its settle brings the visible summary back.
  await freshPhase();
  await openTrash();
  await pressEscape();
  await waitFor("window.boardReadArrived === true");
  await openTrash();
  await releaseBoardRead();
  await waitFor("window.boardReadConsumed === true");
  await goals.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await goals.waitFor(`${dom("[data-goal-trash-dialog]")}.open && ${dom("[data-goal-trash-dialog]")}.contains(document.activeElement)`);
  await goals.click('[data-goal-trash-dialog] footer [data-close-goal-trash]');
  await goals.waitFor(shownSummary);
});
