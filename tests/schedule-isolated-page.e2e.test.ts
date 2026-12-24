import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { fireScheduleDue } from "./fixtures/schedule-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const chrome = sharedGoalChrome(), SCHEDULE = builtinPluginUuid("schedule");
const act = (name: string) => `[data-schedule-act="${name}"]`, row = (id: string) => `[data-schedule-row="${id}"]`;
const daily = (time: string) => ({ rule: { unit: "day" as const, every: 1 }, start: "2026-12-01", time, time_zone: null });

/** The Schedule page of a Home with no model, with its actions called the way the Assistant or an MCP client calls them. */
async function schedulePage(t: TestContext) {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return null;
  await browser.setViewport(1440, 900);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const child = await pluginFrameBrowser(t, browser, SCHEDULE), projectId = browser.projectId!;
  const client = typedActionClient(browser.localHost!.actionClient(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId })));
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"] };
  const list = async () => (await client.invoke(caller, scheduleActions.list, {}) as { items: readonly ScheduleItem[] }).items;
  return { browser, child, projectId, client, caller, list,
    create: async (title: string, input: object) => (await client.invoke(caller, scheduleActions.create, { title, instructions: "Read the project", ...input }) as { item: ScheduleItem }).item,
    text: (selector: string) => child.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent.replace(/\\s+/gu, " ").trim() ?? ""`),
    async open() {
      await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${SCHEDULE}` }, browser.sessionId));
      await browser.surfaceReady(SCHEDULE);
      await child.waitFor(`document.querySelector('${act("new")}')?.getClientRects().length > 0`, 20_000);
    },
    async confirm(button: "danger" | "cancel") {
      await child.waitFor(`Boolean(document.querySelector('dialog[data-page-dialog="confirm"][data-tone="danger"]')?.open)`);
      await child.click(button === "danger" ? 'dialog[data-page-dialog="confirm"] button.mw-btn--danger' : 'dialog[data-page-dialog="confirm"] button[type="button"]');
      await child.waitFor(`!document.querySelector('dialog[data-page-dialog="confirm"]')`);
    },
  };
}

test("125-4b the page sets a repeating time, changes it, turns it off and on, and deletes it only when told to", { timeout: 90_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page;
  await page.open();
  assert.equal(await child.evaluate("(()=>{try{return Boolean(parent.document)}catch(error){return error.name}})()"), "SecurityError");
  await child.click(act("new"));
  await child.waitFor("document.querySelector('[data-schedule-form]')");
  // What is missing is said, and the form keeps what is there.
  await child.click(act("save"));
  await child.waitFor("document.activeElement?.getAttribute('name') === 'instructions' && document.activeElement.hasAttribute('aria-invalid')");
  await child.evaluate("(()=>{const {elements}=document.querySelector('[data-schedule-form]');elements.instructions.value='把这周的进展写成三句话。';elements.title.value='周报';})()");
  await child.click('[data-rec="unit"][data-value="month"]');
  await child.waitFor("document.querySelector('select[data-rec=\"on\"]')");
  await child.evaluate("(()=>{const on=document.querySelector('select[data-rec=\"on\"]');on.value='last';on.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await child.waitFor("document.querySelectorAll('.mw-rec-next li').length === 3");
  await child.click(act("save"));
  await child.waitFor("document.querySelector('[data-schedule-row]') && !document.querySelector('[data-schedule-form]')");
  const [made] = await page.list();
  assert.deepEqual([made!.title, made!.instructions, made!.repeat!.rule, made!.state], ["周报", "把这周的进展写成三句话。", { unit: "month", every: 1, day: { on: "last" } }, "on"]);
  // Leaving a changed form asks first; staying keeps the words.
  await child.click(act("edit"));
  await child.waitFor("document.querySelector('[data-schedule-form]')");
  await child.evaluate("document.querySelector('[data-schedule-form]').elements.title.value='月报'");
  await child.click(act("back"));
  await page.confirm("cancel");
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-form]').elements.title.value"), "月报");
  await child.click('[data-schedule-mode="once"]');
  await child.waitFor("document.querySelector('[data-schedule-form]').elements.date");
  await child.click(act("save"));
  await child.waitFor(`document.querySelector('.sch-side h2')?.textContent === '月报'`);
  const [changed] = await page.list();
  assert.deepEqual([changed!.id, changed!.title, changed!.repeat, typeof changed!.run_at], [made!.id, "月报", null, "string"]);
  await child.click(act("off"));
  await child.waitFor(`document.querySelector('${act("on")}')`);
  await page.open();
  await child.click(row(made!.id));
  await child.waitFor(`document.querySelector('${act("on")}')`);
  assert.deepEqual((await page.list()).map(item => [item.state, item.next_at]), [["paused", null]]);
  await child.click(act("on"));
  await child.waitFor(`document.querySelector('${act("off")}')`);
  // Deleting cannot be undone (C-08): it is asked about, by its verb.
  await child.click(act("delete"));
  await page.confirm("cancel");
  assert.equal((await page.list()).length, 1);
  await child.click(act("delete"));
  await page.confirm("danger");
  await child.waitFor("!document.querySelector('[data-schedule-row]') && !document.querySelector('[data-schedule-page][data-open]')");
  assert.deepEqual(await page.list(), []);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-toast] [data-toast-action]'))"), false, "nothing offers to undo it");
});

test("125-4b with no model the page says what cannot run and where to go on, in words a person knows; an open row follows its run", { timeout: 90_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page;
  const first = await page.create("周一简报", { at: new Date(Date.now() + 3_600_000).toISOString() }), other = await page.create("晨报", { repeat: daily("06:00") });
  await page.open();
  await child.waitFor("document.querySelectorAll('[data-schedule-row]').length === 2");
  assert.match(await page.text(".sch-nomodel"), /2.*周一简报|2.*晨报/u, "how many wait, and which comes first");
  assert.equal(await child.evaluate(`document.querySelectorAll('.sch-nomodel ${act("model")}').length`), 1);
  await child.evaluate("window.__stayed = true");
  await child.click(row(first.id));
  await child.waitFor("document.querySelector('.sch-side .sch-muted')");
  await fireScheduleDue(browser.homeDirectory, page.projectId, new Date(Date.parse(first.next_at!) + 1000));
  // The run is listed while it is still under way (「正在办」); what is asked is how it ended.
  await child.waitFor("document.querySelector('.sch-runs li')?.textContent.includes('没办成')", 20_000);
  assert.match(await page.text(".sch-runs"), /没办成.*模型/u, "the row that was open says it failed, and why");
  assert.equal(await child.evaluate("window.__stayed"), true, "the page was not loaded again");
  assert.doesNotMatch(await page.text("[data-schedule-page]"), /capability|object_ref|schedule\.|[0-9a-f]{8}-[0-9a-f]{4}/u);
  // A change made elsewhere shows without taking away what is open.
  await page.client.invoke(page.caller, scheduleActions.update, { task_id: other.id, title: "早间简报" });
  await child.waitFor(`document.querySelector('${row(other.id)} b')?.textContent === '早间简报'`, 20_000);
  assert.deepEqual([await page.text(".sch-side h2"), await child.evaluate("document.querySelector('[data-schedule-row][aria-pressed=true]').dataset.scheduleRow")], ["周一简报", first.id]);
  // On a narrow window the open row takes the page's whole width, and closing it gives the table back.
  await browser.setViewport(390, 844);
  await child.waitFor("!document.querySelector('[data-schedule-list]').getClientRects().length");
  assert.ok(await child.evaluate("document.documentElement.scrollWidth <= innerWidth"), "nothing runs over the side");
  await child.click(act("close"));
  await child.waitFor("document.querySelector('[data-schedule-list]').getClientRects().length > 0 && !document.querySelector('.sch-side').getClientRects().length");
  assert.ok(await child.evaluate("document.documentElement.scrollWidth <= innerWidth"));
});

test("a notification opens its object under its name, and an older one does not take a newer name away", { timeout: 90_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page, item = await page.create("周一简报", { at: new Date(Date.now() + 3_600_000).toISOString() });
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${page.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.readyState === 'complete' && Boolean(document.querySelector('[data-bar-you]'))");
  // Every name its tab is ever drawn under, its id among them.
  await browser.evaluate(`(() => { const names = window.__names = []; new MutationObserver(() => {
    const name = document.querySelector('.tab-item[data-item-id="${item.id}"] .tab-item-name')?.textContent;
    if (name && names.at(-1) !== name) names.push(name);
  }).observe(document.body, { subtree: true, childList: true, characterData: true }); })()`);
  const pressNotification = async () => {
    await browser.click("[data-bar-you]");
    await browser.click("[data-bar-notices]");
    const row = "[...document.querySelectorAll('[data-notice-open]')].find(row => row.textContent.includes('周一简报'))";
    await browser.waitFor(`Boolean(${row})`, 20_000);
    await browser.evaluate(`${row}.click()`);
  };
  // With no model the run fails, and Schedule tells the person so itself.
  await fireScheduleDue(browser.homeDirectory, page.projectId, new Date(Date.parse(item.next_at!) + 1000));
  await pressNotification();
  await child.waitFor("document.querySelector('.sch-side h2')?.textContent === '周一简报'", 20_000);
  assert.deepEqual(await browser.evaluate("window.__names"), ["周一简报"]);
  await page.client.invoke(page.caller, scheduleActions.update, { task_id: item.id, title: "周报" });
  await browser.waitFor("window.__names.at(-1) === '周报'", 20_000);
  await pressNotification();
  await browser.waitFor("document.querySelector('.tab-item.is-active .tab-item-name')?.textContent === '周报' && document.querySelector('[data-notifications]')?.hidden !== false", 20_000);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(await browser.evaluate("document.querySelector('.tab-item.is-active .tab-item-name').textContent"), "周报");
});

test("129-2 the page follows the list's cursor, keeps what it shows on a change, and opens a row beyond it", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page, made: ScheduleItem[] = [];
  for (let n = 0; n < 103; n++) made.push(await page.create(`Digest ${n}`, { repeat: daily("06:00") }));
  await page.open();
  const rows = () => child.evaluate<string[]>("[...document.querySelectorAll('[data-schedule-row]')].map(row => row.dataset.scheduleRow)");
  const shown = await rows();
  assert.ok(shown.length > 0 && shown.length < made.length);
  // A row the table does not show yet opens beside it all the same.
  const beyond = made.find(item => !shown.includes(item.id))!;
  assert.equal(await child.evaluate(`!document.querySelector('[data-schedule-page]').closest('[data-ui-client-root]').dispatchEvent(new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "${beyond.id}" } }))`), true);
  await child.waitFor(`document.querySelector('.sch-side h2')?.textContent === '${beyond.title}'`);
  while (await child.evaluate(`Boolean(document.querySelector('${act("more")}'))`)) {
    const before = (await rows()).length;
    await child.click(act("more"));
    await child.waitFor(`document.querySelectorAll('[data-schedule-row]').length > ${before}`, 20_000);
  }
  assert.deepEqual((await rows()).sort(), made.map(item => item.id).sort(), "every one once");
  await page.client.invoke(page.caller, scheduleActions.update, { task_id: beyond.id, title: "Priority digest" });
  await child.waitFor("document.querySelector('.sch-side h2')?.textContent === 'Priority digest'", 20_000);
  assert.equal((await rows()).length, made.length, "a change reads the table again as far as it was shown");
  assert.equal(await browser.evaluate("document.querySelector('[data-schedule-page]') === null"), true, "it is drawn in its own frame only");
});
