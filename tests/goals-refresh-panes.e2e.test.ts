import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { boardSnapshot } from "./fixtures/goal-application.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("QEA-113 split Goal documents follow actual pane visibility through focus, solo, cover and narrow layout", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, true); if (!b) return;
  await b.setViewport(1440, 1000);
  const pane0 = await pluginFrameBrowser(t, b, "goals", undefined, '[data-tab-pane][data-qea113-pane="0"] iframe[data-plugin-frame="goals"]');
  const pane1 = await pluginFrameBrowser(t, b, "goals", undefined, '[data-tab-pane][data-qea113-pane="1"] iframe[data-plugin-frame="goals"]');
  const paneFrames = [pane0, pane1] as const;
  const prefix = `/projects/${b.projectId}`, panes = "[...document.querySelectorAll('[data-tab-pane]')]";
  const tagPanes = () => b.evaluate(`${panes}.forEach((pane, i) => pane.setAttribute('data-qea113-pane', String(i)))`);
  const paneShown = () => b.evaluate<boolean[]>(`${panes}.map(pane => pane.checkVisibility({visibilityProperty:true}))`);
  const mark = async () => {
    for (const frame of paneFrames) {
      await frame.evaluate(`(() => { const d = document.querySelector('[data-goal-event-document]'); window.__beforeProjection = d; window.__beforeGoal = d?.dataset.goalView; })()`);
    }
  };
  const add = (id: string) => b.web.post(prefix + "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", { goal_id: id, title: id, outcome: "Follow current pane visibility", priority: 10 });
  const collection = async (id: string, visibleOnly = false) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const parentOk = await b.evaluate<boolean>(`document.querySelectorAll('iframe.tab-content-frame').length === 0 && ${panes}.length === 2`);
      if (parentOk) {
        const shown = await paneShown();
        const states = await Promise.all(paneFrames.map((frame, i) => frame.evaluate<{ tree: boolean; replaced: boolean; goal: string; before: string }>(`(() => {
          const d = document.querySelector('[data-goal-event-document]');
          return { tree: Boolean(document.querySelector('.tree-node[data-select-goal="${id}"]')), replaced: Boolean(d && d !== window.__beforeProjection), goal: d?.dataset.goalView || '', before: window.__beforeGoal || '' };
        })()`).catch(() => ({ tree: false, replaced: false, goal: "", before: "", idx: i }))));
        const targets = states.filter((_, i) => !visibleOnly || shown[i]);
        if (states.some(s => s.tree) && targets.every(s => s.replaced && s.goal === s.before)) return;
      }
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    const shown = await paneShown();
    const diag = await Promise.all(paneFrames.map((frame, i) => frame.evaluate(`(() => {
      const d = document.querySelector('[data-goal-event-document]');
      return { idx: ${i}, shown: ${shown[i]}, treeFound: Boolean(document.querySelector('.tree-node[data-select-goal="${id}"]')), goal: d?.dataset.goalView, before: window.__beforeGoal, replaced: d !== window.__beforeProjection };
    })()`).catch(err => ({ idx: i, error: String(err) }))));
    t.diagnostic(JSON.stringify(diag));
    throw new Error(`Timed out waiting for split pane collection ${id} (visibleOnly=${visibleOnly})`);
  };
  const fresh = async () => {
    for (const frame of paneFrames) {
      await frame.waitFor("Boolean(document.querySelector('[data-goal-event-document]') && document.querySelector('[data-goal-event-document]') !== window.__beforeProjection)", 12_000);
    }
  };
  // V1's work view is split, so both panes show its document.
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + prefix + "/goals/V1" }, b.sessionId));
  await b.openGoalWork();
  await b.click('[data-layout-open]'); await b.click('[data-layout-split=right]');
  await b.waitFor(`${panes}.length === 2 && document.querySelectorAll('iframe.tab-content-frame').length === 0 && ${panes}.every(pane => pane.checkVisibility({visibilityProperty:true}) && Boolean(pane.querySelector('iframe[data-plugin-frame="goals"]')))`, 15_000);
  await tagPanes();
  for (const frame of paneFrames) {
    await frame.clientReady();
    await frame.waitFor("document.querySelector('[data-goal-node-workspace]')?.hidden === false && document.querySelector('[data-document-pane] [data-work-surface=goals]')?.checkVisibility({visibilityProperty:true}) && Boolean(document.querySelector('[data-goal-event-document]'))", 15_000);
  }
  assert.equal(await b.evaluate(`${panes}.filter(pane => pane.classList.contains('is-focused')).length`), 1);
  await mark(); await add("SPLIT-VISIBLE"); await collection("SPLIT-VISIBLE"); await fresh();

  await b.click('[data-layout-open]'); await b.click('[data-layout-action=solo]');
  await b.waitFor("document.querySelector('[data-tab-workspace]').hasAttribute('data-solo')");
  await mark(); await add("SPLIT-SOLO"); await collection("SPLIT-SOLO", true);
  {
    const shown = await paneShown();
    assert.equal(shown.filter(v => !v).length, 1);
    for (let i = 0; i < paneFrames.length; i++) {
      if (!shown[i]) assert.equal(await paneFrames[i].evaluate("document.querySelector('[data-goal-event-document]') === window.__beforeProjection"), true);
    }
  }
  await b.click('[data-layout-open]'); await b.click('[data-layout-action=solo]'); await collection("SPLIT-SOLO"); await fresh();

  await b.click('[data-directory-open="settings"]');
  await b.waitFor("document.querySelector('[data-tab-workspace]').dataset.exclusive === 'settings'");
  await b.evaluate(`(() => {
    if (!globalThis.__origRefreshFetch) {
      globalThis.__origRefreshFetch = fetch.bind(globalThis);
      globalThis.fetch = (input, options) => {
        if (new URL(String(input), location.href).pathname.endsWith('/api/board/refresh')) globalThis.__paneBoardRefreshes = (globalThis.__paneBoardRefreshes || 0) + 1;
        return globalThis.__origRefreshFetch(input, options);
      };
    }
    globalThis.__paneBoardRefreshes = 0;
  })()`);
  await mark(); await add("SPLIT-COVERED");
  // Deferred srcdoc contract: covered Goals panes (!scope.visible) perform zero refreshes and stay untouched until uncovered.
  await b.evaluate("new Promise(resolve => setTimeout(resolve, 250))");
  assert.equal(await b.evaluate("globalThis.__paneBoardRefreshes"), 0, "covered Goals frames perform zero /api/board/refresh calls");
  assert.deepEqual(await paneShown(), [false, false]);
  for (const frame of paneFrames) {
    assert.equal(await frame.evaluate("Boolean(document.querySelector('.tree-node[data-select-goal=SPLIT-COVERED]'))"), false);
    assert.equal(await frame.evaluate("document.querySelector('[data-goal-event-document]') === window.__beforeProjection"), true);
  }
  await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
  await b.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
  await b.waitFor("!document.querySelector('[data-tab-workspace]').dataset.exclusive");
  await collection("SPLIT-COVERED"); await fresh();

  await b.setViewport(700, 1000);
  await b.waitFor(`${panes}.filter(pane => pane.checkVisibility({visibilityProperty:true})).length === 1`);
  await mark(); await add("SPLIT-NARROW"); await collection("SPLIT-NARROW", true);
  {
    const shown = await paneShown();
    for (let i = 0; i < paneFrames.length; i++) {
      if (!shown[i]) assert.equal(await paneFrames[i].evaluate("document.querySelector('[data-goal-event-document]') === window.__beforeProjection"), true);
    }
  }
  const after = boardSnapshot(b.store, DEMO_PROJECT_ID);
  await b.setViewport(1440, 1000); await collection("SPLIT-NARROW"); await fresh();
  assert.deepEqual(boardSnapshot(b.store, DEMO_PROJECT_ID), after, "pane visibility does not change business facts");

  // F-goals-12: when pane 1 is hidden (collectionOnly) and split pane 2 has an open dirty form, background refresh must not wipe it.
  await b.click('[data-tab-pane][data-qea113-pane="1"] .tab-item[aria-current] .tab-item-trigger');
  await b.click('[data-layout-open]'); await b.click('[data-layout-action=solo]');
  await b.waitFor(`document.querySelector('[data-tab-workspace]').hasAttribute('data-solo') && !${panes}[0].checkVisibility({visibilityProperty:true}) && ${panes}[1].checkVisibility({visibilityProperty:true})`);
  await pane1.evaluate(`(() => {
    const open = document.querySelector('[data-event-form-open="note"]');
    if (open) open.click();
    const field = document.querySelector('[data-event-form="note"] textarea, [data-event-form="note"] input[name="note"], [data-event-form="note"] input[name="body"]');
    if (field) {
      field.focus();
      field.value = 'unsaved-split-draft';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  await pane1.waitFor(`document.querySelector('[data-event-form="note"][data-live-dirty="true"]')?.hidden === false`);
  await mark();
  await b.evaluate("globalThis.__paneBoardRefreshes = 0");
  await add("SPLIT-DIRTY");
  // While pane 0 is hidden (solo) and pane 1 has an open dirty form, neither pane runs /api/board/refresh.
  await b.evaluate("new Promise(resolve => setTimeout(resolve, 250))");
  assert.equal(await b.evaluate("globalThis.__paneBoardRefreshes"), 0, "hidden pane 0 and dirty pane 1 defer /api/board/refresh");
  assert.equal(await pane0.evaluate("Boolean(document.querySelector('.tree-node[data-select-goal=\"SPLIT-DIRTY\"]'))"), false);
  // Leaving solo exposes pane 0 so it catches up while pane 1's dirty form remains untouched.
  await b.click('[data-layout-open]'); await b.click('[data-layout-action=solo]');
  await b.waitFor(`!document.querySelector('[data-tab-workspace]').hasAttribute('data-solo') && ${panes}.every(pane => pane.checkVisibility({visibilityProperty:true}))`);
  await pane0.waitFor("Boolean(document.querySelector('.tree-node[data-select-goal=\"SPLIT-DIRTY\"]'))", 15_000);
  const splitDraft = await pane1.evaluate<{ preserved: boolean; value: string }>(`(() => {
    const field = document.querySelector('[data-event-form="note"] textarea, [data-event-form="note"] input[name="note"], [data-event-form="note"] input[name="body"]');
    return { preserved: document.querySelector('[data-goal-event-document]') === window.__beforeProjection, value: field ? field.value : '' };
  })()`);
  assert.equal(splitDraft.preserved, true, "dirty split-pane document must not be replaced by peer catchUp refresh");
  assert.equal(splitDraft.value, "unsaved-split-draft", "dirty split-pane form draft must stay intact");
});
