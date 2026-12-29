import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { notifyPluginPage, pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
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

/** A task whose run failed, told by Schedule itself under the name it had: with no model the run fails. */
async function toldTask({ browser, projectId }: { browser: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>; projectId: string }) {
  const client = typedActionClient(browser.localHost!.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"] };
  const { item } = await client.invoke(caller, scheduleActions.create, { title: "周一简报", instructions: "写简报", at: new Date(Date.now() + 3_600_000).toISOString() }) as { item: ScheduleItem };
  return { item,
    fail: () => fireScheduleDue(browser.homeDirectory, projectId, new Date(Date.parse(item.next_at!) + 1000)),
    rename: (title: string) => client.invoke(caller, scheduleActions.update, { task_id: item.id, title }) };
}

test("what Schedule tells opens its task under its name; an older notification does not take a newer name away", { timeout: 90_000 }, async t => {
  const page = await projectPage(t); if (!page) return;
  const { browser } = page;
  const { item, fail, rename } = await toldTask(page);
  await page.watch(item.id);
  await fail();
  await page.press("周一简报");
  await browser.waitFor("window.__names.length > 0", 20_000);
  await browser.surfaceReady(SCHEDULE);
  assert.deepEqual(await page.names(), ["周一简报"]);
  await rename("周报");
  await page.named("周报");
  await page.press("周一简报");
  await page.named("周报");
  assert.deepEqual(await page.names(), ["周一简报", "周报", "周一简报", "周报"], "the notification's older name, then the page's own");
});

test("a Schedule task keeps its newest name whichever read answers last, and gets it back at every press of an older notification", { timeout: 150_000 }, async t => {
  const page = await projectPage(t); if (!page) return;
  const { browser } = page;
  const { item, fail, rename } = await toldTask(page);
  // What the page reads is answered as it was when asked for, and handed over when the test says: `lists` and `tasks` hold it while set.
  browser.observePageClient(SCHEDULE, `const { invokeAction, recordSelected, view } = host, { readData } = view;
    const reads = window.__reads = { lists: null, tasks: null, open: 0, said: [], root: host.root };
    const handed = async (kind, answer) => { if (reads[kind]) await new Promise(go => reads[kind].push(go)); return answer; };
    view.readData = async query => handed("lists", await readData(query));
    host.invokeAction = async (action, input) => { if (action.capability_id !== "schedule.tasks.get") return invokeAction(action, input);
      reads.open++; try { return await handed("tasks", await invokeAction(action, input)); } finally { reads.open--; } };
    host.recordSelected = (id, name) => { reads.said.push(name); recordSelected(id, name); };`);
  await page.watch(item.id);
  await fail();
  await page.press("周一简报");
  await browser.waitFor("window.__names.length > 0", 20_000);
  await browser.surfaceReady(SCHEDULE);
  const frame = await pluginFrameBrowser(t, browser, SCHEDULE);
  const said = () => frame.evaluate<string[]>("window.__reads.said");
  const show = `window.__reads.root.dispatchEvent(new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "${item.id}", intent: "restore" } }))`;
  /** Hands over what is held of `kind`; from then on it is handed over at once, or held anew. */
  const release = (kind: "lists" | "tasks", again = false) => frame.evaluate(`(async () => { const held = window.__reads.${kind}; window.__reads.${kind} = ${again ? "[]" : "null"}; held.forEach(go => go()); await new Promise(go => setTimeout(go)); })()`);
  const held = (kind: "lists" | "tasks") => frame.waitFor(`window.__reads.${kind}?.length > 0`, 20_000);
  await frame.waitFor("window.__reads.said.length > 0 && window.__reads.open === 0", 20_000);

  // The table was read before the task was renamed, the task after it: shown again, it is not named after its row.
  await frame.evaluate("window.__reads.lists = []");
  notifyPluginPage(browser, SCHEDULE);
  await held("lists");
  await rename("周报");
  await release("lists", true);
  await frame.waitFor("window.__reads.said.at(-1) === '周报'", 20_000);
  await frame.evaluate(`(async () => { ${show}; await new Promise(go => setTimeout(go)); })()`);
  await frame.waitFor("window.__reads.open === 0", 20_000);
  const names = await said();
  assert.ok(names.lastIndexOf("周一简报") < names.indexOf("周报"), "the older name is not said again");

  // The task was read before it was renamed once more, and is answered after the page has the new name.
  await frame.evaluate(`window.__reads.tasks = []; ${show}`);
  await held("tasks");
  await rename("月报");
  await frame.evaluate("window.__late = window.__reads.tasks; window.__reads.tasks = null");
  await release("lists");
  await frame.waitFor("window.__reads.said.at(-1) === '月报'", 20_000);
  await frame.evaluate("(async () => { window.__late.forEach(go => go()); await new Promise(go => setTimeout(go)); })()");
  await frame.waitFor("window.__reads.open === 0", 20_000);
  assert.equal((await said()).at(-1), "月报");
  await page.named("月报");

  // Pressed twice in one moment, with nothing read anew that would put the name right by itself.
  await frame.evaluate("window.__reads.lists = []");
  await browser.evaluate("(() => { const { now } = Date, moment = now(); window.__clock = stopped => { Date.now = stopped ? () => moment : now; }; })()");
  for (let press = 0; press < 2; press++) {
    await browser.evaluate("window.__clock(true)");
    await page.press("周一简报");
    await browser.evaluate("window.__clock(false)");
    await page.named("月报");
  }
  assert.deepEqual(await page.names(), ["周一简报", "周报", "月报", "周一简报", "月报", "周一简报", "月报"]);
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
