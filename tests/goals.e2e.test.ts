import assert from "node:assert/strict";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

test("switching from an active Goal to a trashed Goal clears the header action menu and returning restores it", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals"] });
  if (!b) return;
  const { goals } = b;
  await b.setViewport(1440, 900);

  const currentUrl = b.origin + "/projects/" + b.projectId + "/?openPlugin=" + GOALS_PLUGIN_ID;
  await b.navigate(() => b.command("Page.navigate", { url: currentUrl }, b.sessionId));
  await goals.clientReady();

  const opened = (id: string) => goals.waitFor(`document.querySelector('[data-goal-node-workspace]')?.checkVisibility()
    && document.querySelector('[data-goal-event-document][data-goal-view="${id}"]')?.checkVisibility()`);
  const barHasPlatformMenu = () => goals.evaluate<boolean>(
    `Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more] [data-goal-open-frame="PLATFORM"]'))`,
  );
  const barChildCount = () => goals.evaluate<number>("document.querySelector('[data-goal-bar-end]').children.length");

  // 1. Open active Goal A ("PLATFORM") and confirm its action menu moved into [data-goal-bar-end].
  await goals.click('.tree-node[data-select-goal="PLATFORM"]');
  await opened("PLATFORM");
  assert.equal(await barHasPlatformMenu(), true, "active Goal A mounts its action menu in [data-goal-bar-end]");

  const summary = "[data-goal-bar-end] [data-goal-more] > summary";
  const templates = "[data-goal-bar-end] [data-event-reader=planning]";
  await goals.click(summary);
  await goals.waitFor(`document.querySelector('${templates}')?.checkVisibility()`);
  await goals.evaluate(`document.querySelector('${templates}').focus()`, undefined, "person");
  for (const type of ["rawKeyDown", "keyUp"]) {
    await goals.frameCommand("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await goals.waitFor(`document.activeElement.matches('${summary}') && !document.querySelector('[data-goal-more][open]')`);
  await goals.click(summary);
  await goals.click(templates);
  await goals.waitFor("document.querySelector('[data-event-panel=planning]')?.checkVisibility() && document.activeElement.matches('[data-reader-title]')");
  await goals.click("[data-event-reader-root] [data-event-back]");
  await goals.waitFor(`document.activeElement.matches('${summary}') && !document.querySelector('[data-goal-more][open]')`);

  // 2. Re-entrant syncBar() while still viewing Goal A (DOM mutation + collapse/re-open without reload) must keep the menu.
  await goals.evaluate(`(() => {
    const view = document.querySelector('[data-goal-view="PLATFORM"]');
    const marker = document.createElement('span');
    marker.dataset.reentrantProbe = 'true';
    view.append(marker);
    marker.remove();
  })()`);
  await goals.click("[data-goal-collapse]");
  await goals.waitFor("document.querySelector('.tree-node[data-select-goal=\"PLATFORM\"]')?.checkVisibility()");
  await goals.click('.tree-node[data-select-goal="PLATFORM"]');
  await opened("PLATFORM");
  assert.equal(await barHasPlatformMenu(), true, "re-entrant syncBar while still viewing Goal A must not clear [data-goal-bar-end]");

  // 3. Hidden-toggle switch: Active Goal A -> Trashed Goal B (no [data-goal-more]) -> back to Active Goal A.
  //    Goal A's menu must be restored into Goal A's .goal-doc-more slot (with open cleared) so returning recovers it.
  await goals.click("[data-goal-bar-end] [data-goal-more] > summary");
  await goals.waitFor("Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more][open]'))");
  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    const active = surface.querySelector('[data-goal-view="PLATFORM"]');
    const trashed = document.createElement('article');
    trashed.className = 'goal-document trash-goal-document';
    trashed.dataset.goalView = 'AUTO-CONNECT';
    trashed.innerHTML = '<header class="goal-doc-head"><h1>Trashed Goal B</h1></header>';
    active.hidden = true;
    surface.append(trashed);
  })()`);
  await goals.waitFor("document.querySelector('[data-document-pane] [data-goal-view]:not([hidden])')?.dataset.goalView === 'AUTO-CONNECT' && document.querySelector('[data-goal-bar-end]').children.length === 0");
  assert.equal(await barChildCount(), 0, "switching from active Goal A to trashed Goal B empties [data-goal-bar-end]");
  assert.equal(
    await goals.evaluate<boolean>("Boolean(document.querySelector('[data-document-pane] [data-goal-view=\"PLATFORM\"] .goal-doc-more > [data-goal-more]'))"),
    true,
    "Goal A's menu is returned to its .goal-doc-more slot while hidden",
  );
  assert.equal(
    await goals.evaluate<boolean>("Boolean(document.querySelector('[data-document-pane] [data-goal-view=\"PLATFORM\"] .goal-doc-more > [data-goal-more][open]'))"),
    false,
    "returning Goal A's menu to its slot closes any open dropdown",
  );

  // Switch back to hidden-preserved Active Goal A: its menu must reappear in [data-goal-bar-end].
  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    surface.querySelector('.trash-goal-document[data-goal-view="AUTO-CONNECT"]').hidden = true;
    surface.querySelector('[data-goal-view="PLATFORM"]').hidden = false;
  })()`);
  await goals.waitFor(`Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more] [data-goal-open-frame="PLATFORM"]'))`);
  assert.equal(await barHasPlatformMenu(), true, "returning from trashed Goal B to preserved active Goal A restores Goal A's menu");

  // 4. DOM-replacement switch (loadGoalDocument / refreshDocument path): Active Goal A replaced by Trashed Goal B.
  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    const trashed = document.createElement('article');
    trashed.className = 'goal-document trash-goal-document';
    trashed.dataset.goalView = 'AUTO-CONNECT';
    trashed.innerHTML = '<header class="goal-doc-head"><h1>Trashed Goal B</h1></header>';
    surface.replaceChildren(trashed);
  })()`);
  await goals.waitFor("document.querySelector('[data-document-pane] [data-goal-view]:not([hidden])')?.dataset.goalView === 'AUTO-CONNECT' && document.querySelector('[data-goal-bar-end]').children.length === 0");
  assert.equal(await barChildCount(), 0, "replacing active Goal A with trashed Goal B empties [data-goal-bar-end]");

  // Return to Active Goal A via normal list navigation (reloads Goal A's document).
  await goals.click("[data-goal-collapse]");
  await goals.waitFor("document.querySelector('.tree-node[data-select-goal=\"PLATFORM\"]')?.checkVisibility()");
  await goals.click('.tree-node[data-select-goal="PLATFORM"]');
  await opened("PLATFORM");
  await goals.waitFor(`Boolean(document.querySelector('[data-goal-bar-end] [data-goal-more] [data-goal-open-frame="PLATFORM"]'))`);
  assert.equal(await barHasPlatformMenu(), true, "reopening active Goal A after viewing a trashed Goal restores Goal A's menu");

  // 5. Same-ID in-place replacement (Goal A itself replaced by a trashed document with the same data-goal-view).
  await goals.evaluate(`(() => {
    const surface = document.querySelector('[data-document-pane] [data-goal-surface]');
    const trashedSameId = document.createElement('article');
    trashedSameId.className = 'goal-document trash-goal-document';
    trashedSameId.dataset.goalView = 'PLATFORM';
    trashedSameId.innerHTML = '<header class="goal-doc-head"><h1>Trashed Goal A</h1></header>';
    surface.replaceChildren(trashedSameId);
  })()`);
  await goals.waitFor("document.querySelector('[data-document-pane] .trash-goal-document[data-goal-view=\"PLATFORM\"]') && document.querySelector('[data-goal-bar-end]').children.length === 0");
  assert.equal(await barChildCount(), 0, "replacing active Goal A with a trashed document of the same goal_id empties [data-goal-bar-end]");

  // 6. Real Trash collection view renders a trashed Goal with an empty [data-goal-bar-end].
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/trash" }, b.sessionId));
  const trashedRow = '[data-goal-stage-list] [data-goal-collection-fold="trash"] .tree-node[data-select-goal="AUTO-CONNECT"]';
  await goals.waitFor(`document.body.dataset.boardView === 'trash' && document.querySelector('${trashedRow}')?.checkVisibility()`);
  await goals.click(trashedRow);
  await goals.waitFor("document.querySelector('.trash-goal-document[data-goal-view=\"AUTO-CONNECT\"]')?.checkVisibility()");
  assert.equal(await barChildCount(), 0, "opening a trashed Goal on the trash page leaves [data-goal-bar-end] empty");
});
