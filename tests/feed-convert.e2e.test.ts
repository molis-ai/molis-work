import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("124-6 a message turned into a goal, or into something of a plugin Feed does not know, stays in front with a card that opens what was made", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["feed", "goals", "jelly"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const FEED = builtinPluginUuid("feed"), projectId = browser.projectId!;
  const { source } = await createLocalFeedSourceService(browser.store.db, projectId).register({ kind: "web_query", query: "open-air cinema" });
  const title = "山谷影社想一起办露天放映";
  createLocalFeedApplication(browser.store.db, undefined, projectId).ingestItem({ source, externalId: "one", title, summary: "", body: "手上有 200 套折叠椅。",
    occurredAt: new Date().toISOString(), attention: false });
  await browser.setViewport(1440, 900);
  const { click, waitFor, evaluate } = await pluginFrameBrowser(t, browser, FEED);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${FEED}` }, browser.sessionId));
  await browser.surfaceReady(FEED);
  await waitFor("document.querySelector('[data-feed-entry-id]')?.checkVisibility()");
  await click("[data-feed-entry-id]");
  const card = (words: string) => browser.waitFor(`[...document.querySelectorAll('.placement-toast')].some(card => card.checkVisibility() && card.innerText.includes(${JSON.stringify(words)}))`, 15_000);

  // Opening a message marks it read, which draws its page once more: press only what stays.
  await waitFor("document.querySelector('[data-feed-detail-read=read] [data-feed-action=promote]')?.checkVisibility()");
  await click("[data-feed-action=promote]");
  await card(title);
  assert.equal(await browser.evaluate("document.body.dataset.desktopSurface"), FEED, "the message stays in front");
  await waitFor("document.querySelector('[data-destination-state=promoted]')");

  await click("[data-feed-convert]");
  const dialog = "dialog.placement-dialog[open]";
  await browser.waitFor(`document.querySelector('${dialog} .placement-choice')`, 10_000);
  const offered = await browser.evaluate<string[]>(`[...document.querySelectorAll('${dialog} .placement-choice')].map(choice => choice.innerText.trim())`);
  assert.ok(offered.some(choice => choice.includes("Jelly")), offered.join());
  assert.ok(offered.includes("事项"), "a target is called what its owner calls it in this language: " + offered.join());
  assert.ok(!offered.some(choice => /Feed|Inbox|目标|Goal|Event/u.test(choice)), "nothing the page has its own button for, and nothing that cannot be made from a message: " + offered.join());
  await browser.evaluate(`[...document.querySelectorAll('${dialog} .placement-choice')].find(choice => choice.innerText.includes('Jelly')).querySelector('input').click()`);
  await browser.click(`${dialog} [data-placement-confirm]`);
  await browser.waitFor(`!document.querySelector('${dialog}')`, 15_000);
  await card("已转成");
  assert.equal(await evaluate("document.querySelector('[data-feed-detail] h1').textContent"), title, "the message is as it was");
});
