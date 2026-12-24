import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { fireScheduleDue } from "./fixtures/schedule-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const chrome = sharedGoalChrome(), SCHEDULE = builtinPluginUuid("schedule"), CODING = builtinPluginUuid("coding");

/** A project's home page, where no plugin has drawn anything yet, and every name the tab of `item` is drawn under from then on. */
async function projectPage(t: TestContext) {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome });
  if (!browser) return null;
  const projectId = browser.projectId!;
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/` }, browser.sessionId));
  await browser.waitFor("document.readyState === 'complete' && Boolean(document.querySelector('[data-bar-you]'))");
  const tab = (item: string) => `document.querySelector('.tab-item[data-item-id="${item}"] .tab-item-name')?.textContent`;
  return { browser, projectId,
    watch: (item: string) => browser.evaluate(`(() => { const names = window.__names = [], read = () => { const name = ${tab(item)}; if (name && names.at(-1) !== name) names.push(name); };
      new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true }); })()`),
    names: () => browser.evaluate<string[]>("window.__names"),
    /** An opener's name is on the tab as soon as the press returns, so the last one is what the page itself said. */
    named: (name: string) => browser.waitFor(`window.__names.at(-1) === ${JSON.stringify(name)}`, 20_000),
    /** Opens the notifications and presses the one that says `text`. */
    async press(text: string) {
      await browser.click("[data-bar-you]");
      await browser.click("[data-bar-notices]");
      const row = `[...document.querySelectorAll('[data-notice-open]')].find(row => row.textContent.includes(${JSON.stringify(text)}))`;
      await browser.waitFor(`Boolean(${row})`, 20_000);
      await browser.evaluate(`${row}.click()`);
    } };
}

test("what Schedule tells opens its task under its name; an older notification does not take a newer name away", { timeout: 90_000 }, async t => {
  const page = await projectPage(t); if (!page) return;
  const { browser, projectId } = page;
  const client = typedActionClient(browser.localHost!.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"] };
  const { item } = await client.invoke(caller, scheduleActions.create, { title: "周一简报", instructions: "写简报", at: new Date(Date.now() + 3_600_000).toISOString() }) as { item: ScheduleItem };
  await page.watch(item.id);
  // With no model the run fails, and Schedule says so itself.
  await fireScheduleDue(browser.homeDirectory, projectId, new Date(Date.parse(item.next_at!) + 1000));
  await page.press("周一简报");
  await browser.waitFor("window.__names.length > 0", 20_000);
  await browser.surfaceReady(SCHEDULE);
  assert.deepEqual(await page.names(), ["周一简报"]);
  await client.invoke(caller, scheduleActions.update, { task_id: item.id, title: "周报" });
  await page.named("周报");
  await page.press("周一简报");
  await page.named("周报");
  assert.deepEqual(await page.names(), ["周一简报", "周报", "周一简报", "周报"], "the notification's older name, then the page's own");
});

test("a Coding session keeps the name it has when a notification that knew it by another opens it", { timeout: 90_000 }, async t => {
  const page = await projectPage(t); if (!page) return;
  const { browser, projectId } = page;
  const sessions = `/projects/${projectId}/api/plugins/${CODING}/sessions`;
  const { session } = await browser.web.post<{ session: { session_id: string } }>(sessions, { title: "修登录" });
  withPersonNotices(browser.homeDirectory, true, notices => notices.say({ plugin_id: CODING, install_id: CODING, partition_id: projectId }, { channel_id: "round-done", recommended: "gentle" },
    { text: { literal: "新编码会话办完了" }, open: { surface: CODING, id: session.session_id, title: "新编码会话", project_id: projectId } }, "own:done"));
  await page.watch(session.session_id);
  // First with no tab of it open, then with one.
  for (let press = 0; press < 2; press++) {
    await page.press("新编码会话办完了");
    await page.named("修登录");
  }
  const known = ["新编码会话", "修登录", "新编码会话", "修登录"];
  assert.deepEqual(await page.names(), known);
  // Renamed while its tab is open, and the list is read again before the session is: what the page last read of the session is not put back.
  const frame = await pluginFrameBrowser(t, browser, CODING);
  await frame.evaluate(`(() => { const inner = window.fetch; window.__held = []; window.fetch = async (input, init) => {
    if (window.__held && (init?.method ?? "GET") === "GET" && String(input?.url ?? input).includes("/sessions/${session.session_id}?")) await new Promise(go => window.__held.push(go));
    return inner(input, init); }; })()`);
  await browser.evaluate(`molisWorkRequest("${sessions}/${session.session_id}", { method: "PATCH", body: { title: "修好登录" } }).then(() => true)`);
  await page.named("修好登录");
  await frame.waitFor("window.__held.length > 0", 20_000);
  await frame.evaluate("(() => { const held = window.__held; window.__held = null; held.forEach(go => go()); })()");
  await frame.waitFor("document.querySelector('[data-coding-title]')?.textContent === '修好登录'", 20_000);
  assert.deepEqual(await page.names(), [...known, "修好登录"]);
});
