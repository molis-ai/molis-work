import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { jellyActions, JELLY_ACTION_PERMISSIONS, JELLY_PLUGIN_ID } from "@molis-ai/molis-work-plugin-jelly";
import { DEMO_PROJECT_ID, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { openJellyStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

/**
 * SLIM-05 (Decision 70): partition plugin libraries open with idempotent `CREATE TABLE IF NOT EXISTS` across `user_version`
 * and renamed/missing tables instead of refusing on open; Home-block structure mismatch UI cards are covered in
 * `tests/owner-unavailable-isolation.test.ts`.
 */
const FEED = "04e96c4f-993a-405f-8b01-d65d1b47ef51";

test("UPG3-04 SLIM-05: a plugin partition library with higher user_version opens cleanly without unavailable warning dot", { timeout: 180_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, {
    prepareHome: home => {
      const db = new DatabaseSync(partitionLibraryFile(home, DEMO_PROJECT_ID, FEED));
      try { db.exec("PRAGMA user_version = 99"); } finally { db.close(); }
    },
  });
  if (!browser) return;
  const { evaluate, waitFor, navigate, command, sessionId, origin, projectId } = browser;
  const project = `${origin}/projects/${projectId}/`;
  const entry = (id: string) => `document.querySelector('[data-plugin-picker-popover] .plugin-rail-items [data-plugin-id="${id}"]')`;
  await navigate(() => command("Page.navigate", { url: project }, sessionId));
  await waitFor(`${entry("feed")} && ${entry("inbox")} && document.querySelector('.workbench-header[data-dock-drawn]')`);
  assert.equal(await evaluate(`!!${entry("feed")}.querySelector(':scope > .nav-warn-dot')`), false, "Feed opens cleanly without unavailable dot");
  assert.equal(await evaluate(`!!${entry("inbox")}.querySelector(':scope > .nav-warn-dot')`), false, "the others are as usual");
});

test("B112-06 SLIM-05: idempotent CREATE TABLE IF NOT EXISTS heals renamed Jelly table on open in the workbench", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { prepareHome(home) {
    openJellyStore(home, DEMO_PROJECT_ID).close();
    const file = partitionLibraryFile(home, DEMO_PROJECT_ID, JELLY_PLUGIN_ID);
    const db = new DatabaseSync(file);
    try { db.exec("DROP TABLE jelly_notes"); } finally { db.close(); }
  } });
  if (!browser) return;
  assert.ok(browser.localHost);
  const projectId = browser.projectId!;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=jelly` }, browser.sessionId));
  const frame = await pluginFrameBrowser(t, browser, "jelly");
  await frame.waitFor("document.querySelector('[data-jelly-day][data-selected]')");
  const reference = molisWorkHostProjectReference({ projectId, databasePath: browser.databasePath });
  const client = bindActionClient(browser.localHost.actionClient(reference), () => ({ actor_id: "owner", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: JELLY_ACTION_PERMISSIONS }));
  const result = await client.invoke(jellyActions.notes, {});
  assert.deepEqual(result, { items: [], next_cursor: null });
});
