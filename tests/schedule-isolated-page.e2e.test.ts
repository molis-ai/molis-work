import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { ActionError, bindActionHandler, defineSelfRunningAction, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionHandlerBinding, type SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_ASSISTANT_PROACTIVE } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { automaticActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { fireScheduleDue } from "./fixtures/schedule-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const chrome = sharedGoalChrome(), SCHEDULE = builtinPluginUuid("schedule");
const act = (name: string) => `[data-schedule-act="${name}"]`, row = (id: string) => `[data-schedule-row="${id}"]`;
const daily = (time: string) => ({ rule: { unit: "day" as const, every: 1 }, start: "2026-12-01", time, time_zone: null });

/** What the page looks like, kept only when the run is told where. */
async function shot(browser: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, name: string) {
  if (!process.env.AUTO_SHOTS) return;
  const image = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 80 }, browser.sessionId);
  writeFileSync(`${process.env.AUTO_SHOTS}/auto-${name}.jpg`, Buffer.from(image.data, "base64"));
}

/** The Schedule page of a Home with no text model unless `model` stands for one, with its actions called the way the Assistant or an MCP client calls them. */
async function schedulePage(t: TestContext, model: Parameters<typeof openGoalBrowser>[3] = null, prepareHome?: (home: string) => Promise<void>) {
  const browser = await openGoalBrowser(t, true, undefined, model, undefined, undefined, { chrome, prepareHome });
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
    async menu(name: string, head = false) {
      const id = head ? "schedule-page-more" : "sch-options";
      await child.click(`#${id}-button`);
      await child.click(`#${id} ${act(name)}`);
    },
    async accept() {
      await child.waitFor(`document.querySelector('dialog[data-page-dialog="confirm"]')?.open`);
      await child.click('dialog[data-page-dialog="confirm"] button[type="submit"]');
      await child.waitFor(`!document.querySelector('dialog[data-page-dialog="confirm"]')`);
    },
    async confirm(button: "danger" | "cancel") {
      await child.waitFor(`Boolean(document.querySelector('dialog[data-page-dialog="confirm"][data-tone="danger"]')?.open)`);
      await child.click(button === "danger" ? 'dialog[data-page-dialog="confirm"] button.mw-btn--danger' : 'dialog[data-page-dialog="confirm"] button[type="button"]');
      await child.waitFor(`!document.querySelector('dialog[data-page-dialog="confirm"]')`);
    },
  };
}

test("a schedule refresh keeps the draft words and the chosen recurrence while a different task changes", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, client, caller } = page;
  const other = await page.create("晨报", { repeat: daily("06:00") });
  await page.open();
  await child.click(act("new"));
  await child.waitFor("document.querySelector('[data-schedule-form]')");
  await child.evaluate(`(() => {
    const { elements } = document.querySelector('[data-schedule-form]');
    elements.title.value = "汇总";
    elements.instructions.value = "整理当月进展。";
    for (const field of [elements.title, elements.instructions]) field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await child.click(`.sch-panel ${act("back")}`);
  await page.confirm("cancel");
  await child.evaluate(`(() => {
    const title = document.querySelector('[data-schedule-form]').elements.title;
    title.value = "月报";
    title.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const before = await page.text("[data-schedule-timing]");
  assert.ok(before);
  await child.click(".sch-repeat > summary");
  await child.click('[data-rec="unit"][data-value="month"]');
  const summary = await page.text("[data-schedule-timing]");
  assert.ok(summary && summary !== before);
  await client.invoke(caller, scheduleActions.update, { task_id: other.id, title: "早间简报" });
  await child.waitFor(`document.querySelector('${row(other.id)} .sch-title')?.textContent === '早间简报'`, 20_000);
  assert.deepEqual(await child.evaluate(`(() => {
    const { elements } = document.querySelector('[data-schedule-form]');
    return [elements.title.value, elements.instructions.value, document.querySelector(".sch-repeat").open];
  })()`), ["月报", "整理当月进展。", true]);
  assert.equal(await page.text("[data-schedule-timing]"), summary);
  await child.click(act("save"));
  await child.waitFor("!document.querySelector('[data-schedule-form]') && document.querySelectorAll('[data-schedule-row]').length === 2");
  const created = (await page.list()).find(item => item.id !== other.id);
  assert.ok(created);
  assert.deepEqual([created.title, created.instructions, created.repeat?.rule.unit], ["月报", "整理当月进展。", "month"]);
});

test("renaming a paused schedule preserves both recurrence limits without enabling it", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, client, caller } = page;
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const repeat = { ...daily("10:00"), start: day(2), rule: { unit: "day", every: 1, count: 3, until: day(8) } };
  const task = await page.create("跟进报名", { repeat });
  await client.invoke(caller, scheduleActions.setEnabled, { id: task.id, enabled: false });
  await page.open();
  await child.click(row(task.id));
  await child.waitFor(`document.querySelector('${act("on")}')`);
  await child.click(act("edit"));
  await child.waitFor("document.querySelector('[data-schedule-form]')");
  await child.evaluate("document.querySelector('[data-schedule-form]').elements.title.value='跟进活动报名'");
  await child.click(act("save"));
  await child.waitFor(`!document.querySelector('[data-schedule-form]') && document.querySelector('${row(task.id)} .sch-title')?.textContent === '跟进活动报名'`);
  const [saved] = await page.list();
  assert.ok(saved);
  assert.deepEqual([saved.id, saved.title, saved.repeat, saved.state, saved.next_at], [task.id, "跟进活动报名", repeat, "paused", null]);
});

test("Schedule centres the empty state below the heading, including after cancelling a new task", { timeout: 90_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { browser, child } = page;
  const checkEmpty = async (width: number) => {
    await child.waitFor(`innerWidth <= ${width} && document.querySelector('[data-schedule-list] ${act("new")}')?.getClientRects().length`);
    const layout = await child.evaluate<{ dx: number; dy: number; overflow: number }>(`(() => {
      const main = document.querySelector('[data-schedule-main]');
      const head = main.querySelector('header').getBoundingClientRect();
      const bottom = main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
      const group = main.querySelector('[data-slot="empty"]');
      const boxes = ['.mw-empty__mark', 'h2', 'p', '${act("new")}'].map(selector => group.querySelector(selector).getBoundingClientRect());
      return {
        dx: Math.max(...boxes.map(box => Math.abs(box.left + box.right - head.left - head.right) / 2)),
        dy: Math.abs(boxes[0].top + boxes.at(-1).bottom - head.bottom - bottom) / 2,
        overflow: Math.max(main.scrollWidth - main.clientWidth, main.scrollHeight - main.clientHeight),
      };
    })()`);
    await shot(browser, `empty-${width}`);
    assert.ok(layout.dx <= 1 && layout.dy <= 1 && layout.overflow <= 1, `${width}px: ${JSON.stringify(layout)}`);
  };
  await browser.setViewport(1513, 946);
  await page.open();
  await checkEmpty(1513);
  await browser.setViewport(600, 640);
  await checkEmpty(600);
  await browser.setViewport(390, 844, true);
  await checkEmpty(390);
  await child.click(act("new"));
  await child.waitFor("document.querySelector('[data-schedule-form]') && !document.querySelector('[data-schedule-list] [data-slot=empty]')");
  await child.click(`.sch-panel ${act("back")}`);
  await checkEmpty(390);
});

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
  await shot(browser, "form");
  await child.click(".sch-repeat > summary");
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
  await child.click(`.sch-panel ${act("back")}`);
  await page.confirm("cancel");
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-form]').elements.title.value"), "月报");
  await child.click('[data-schedule-mode="once"]');
  await child.waitFor("document.querySelector('[data-schedule-form]').elements.date");
  await child.click(act("save"));
  await child.waitFor("!document.querySelector('[data-schedule-form]') && document.querySelector('.sch-title')?.textContent === '月报'");
  const [changed] = await page.list();
  assert.deepEqual([changed!.id, changed!.title, changed!.repeat, typeof changed!.run_at], [made!.id, "月报", null, "string"]);
  await page.menu("off");
  await page.accept();
  await child.waitFor(`document.querySelector('${act("on")}')`);
  await page.open();
  await child.click(row(made!.id));
  await child.waitFor(`document.querySelector('${act("on")}')`);
  assert.deepEqual((await page.list()).map(item => [item.state, item.next_at]), [["paused", null]]);
  await child.click(act("on"));
  await child.waitFor(`document.querySelector('${act("off")}')`);
  // Deleting cannot be undone (C-08): it is asked about, by its verb.
  await page.menu("delete");
  await page.confirm("cancel");
  assert.equal((await page.list()).length, 1);
  await page.menu("delete");
  await page.confirm("danger");
  await child.waitFor("!document.querySelector('[data-schedule-row]') && !document.querySelector('.sch-box[open]') && document.querySelector('.sch-open').hidden");
  assert.deepEqual(await page.list(), []);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-toast] [data-toast-action]'))"), false, "nothing offers to undo it");
});

test("changing a repeat time keeps both limits until the person selects just one", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child } = page;
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const repeat = { ...daily("10:00"), start: day(2), rule: { unit: "day", every: 1, count: 3, until: day(8) } };
  const task = await page.create("跟进报名", { repeat });
  await page.browser.setViewport(390, 900);
  await page.open();
  await child.click(row(task.id));
  const edit = async (field: string, value: string) => {
    await page.menu("edit");
    await child.click(".sch-repeat > summary");
    await child.waitFor("document.querySelector('[data-rec=\"time\"]')");
    await child.evaluate(`(() => {
      const control = document.querySelector('[data-rec="${field}"]');
      control.value = "${value}";
      control.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await child.click(act("save"));
    await child.waitFor("!document.querySelector('[data-schedule-form]')");
    return (await page.list()).find(item => item.id === task.id)?.repeat;
  };
  const changed = { ...repeat, time: "11:30" };
  assert.deepEqual(await edit("time", changed.time), changed);
  assert.deepEqual(await edit("end", "count"), { ...changed, rule: { unit: "day", every: 1, count: 3 } });
});

test("125-4b with no model the page says what cannot run and where to go on, in words a person knows; the open task follows its run", { timeout: 90_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page;
  const first = await page.create("周一简报", { at: new Date(Date.now() + 3_600_000).toISOString() }), other = await page.create("晨报", { repeat: daily("06:00") });
  await page.open();
  await child.waitFor("document.querySelectorAll('[data-schedule-row]').length === 2");
  assert.match(await page.text(".sch-notice"), /2.*周一简报|2.*晨报/u, "how many wait, and which comes first");
  assert.equal(await child.evaluate(`document.querySelectorAll('.sch-notice ${act("model")}').length`), 1);
  await child.evaluate("window.__stayed = true");
  await child.click(row(first.id));
  await child.waitFor("document.querySelector('.sch-open .sch-result-empty')");
  await fireScheduleDue(browser.homeDirectory, page.projectId, new Date(Date.parse(first.next_at!) + 1000));
  // The run is listed while it is still under way (「正在运行」); what is asked is how it ended.
  await child.waitFor("document.querySelector('.sch-results .sch-stamp')?.textContent.includes('执行失败')", 20_000);
  assert.match(await page.text(".sch-results"), /执行失败.*模型/u, "the latest result explains the failure");
  await child.click(act("history"));
  await child.click(".sch-run");
  await child.waitFor("document.querySelector('.sch-answer')?.textContent.includes('模型')");
  assert.equal(await child.evaluate("window.__stayed"), true, "the page was not loaded again");
  assert.doesNotMatch(await page.text("[data-schedule-page]"), /capability|object_ref|schedule\.|[0-9a-f]{8}-[0-9a-f]{4}/u);
  // A change made elsewhere shows without taking away what is open.
  await shot(browser, "nomodel-open");
  await page.client.invoke(page.caller, scheduleActions.update, { task_id: other.id, title: "早间简报" });
  await child.waitFor(`document.querySelector('${row(other.id)} .sch-title')?.textContent === '早间简报'`, 20_000);
  assert.equal(await page.text(".sch-open > h1"), first.title);
  assert.match(await page.text(".sch-answer"), /模型/u);
  // On a narrow window it stays open in its place, and Escape closes it with the keyboard back on its row.
  await browser.setViewport(390, 844);
  await shot(browser, "narrow");
  assert.ok(await child.evaluate("document.querySelector('.sch-open .sch-runs').getClientRects().length > 0 && document.documentElement.scrollWidth <= innerWidth"), "nothing runs over the side");
  await child.evaluate(`document.querySelector('${act("close")}').focus()`);
  await child.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  await child.waitFor(`!document.querySelector('.sch-box[open]') && document.querySelector('.sch-open').hidden && document.activeElement?.dataset.scheduleRow === '${first.id}'`);
});

test("search, task navigation and the position picker follow one order and keep it on return", { timeout: 90_000 }, async t => {
  const page = await schedulePage(t, async () => "核对完毕"); if (!page) return;
  const { child } = page, now = Date.now();
  const at = (hours: number) => ({ at: new Date(now + hours * 3_600_000).toISOString() });
  const second = await page.create("核对签收单", at(3));
  await page.create("整理清单", at(2));
  const first = await page.create("核对运费", at(1));
  await page.open();
  await child.click('[data-schedule-filter="assistant"]');
  await child.evaluate(`(() => {
    const input = document.querySelector("[data-schedule-search]");
    input.value = "核对";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const visibleTitles = () => child.evaluate<string[]>("[...document.querySelectorAll('.sch-row .sch-title')].filter(el => el.getClientRects().length).map(el => el.textContent)");
  assert.deepEqual(await visibleTitles(), [first.title, second.title]);
  await child.click(row(first.id));
  await child.waitFor(`document.querySelector('.sch-open > h1')?.textContent === '核对运费'`);
  assert.equal(await page.text("#sch-picker-button"), "1 / 2");
  assert.equal(await child.evaluate(`document.querySelector('[data-schedule-step="-1"]').disabled`), true);
  await child.click('[data-schedule-step="1"]');
  await child.waitFor("document.querySelector('.sch-open > h1')?.textContent === '核对签收单'");
  assert.equal(await child.evaluate(`document.querySelector('[data-schedule-step="1"]').disabled`), true);
  await child.click("#sch-picker-button");
  await child.click(`[data-schedule-pick="${first.id}"]`);
  await child.waitFor("document.querySelector('.sch-open > h1')?.textContent === '核对运费'");
  await child.click(act("run"));
  await child.click('dialog[data-page-dialog="confirm"] button[type="button"]');
  assert.equal((await page.list()).find(item => item.id === first.id)?.runs.length, 0);
  await child.click(act("close"));
  await child.waitFor(`document.activeElement?.dataset.scheduleRow === '${first.id}'`);
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-search]').value"), "核对");
  assert.deepEqual(await visibleTitles(), [first.title, second.title]);
  // The confirmation must not start a different task revision saved from another window.
  await child.click(row(first.id));
  await child.click(act("run"));
  await child.waitFor(`document.querySelector('dialog[data-page-dialog="confirm"]')?.open`);
  await page.client.invoke(page.caller, scheduleActions.update, { task_id: first.id, title: "核对运费和保险" });
  await page.accept();
  await child.waitFor("document.querySelector('.sch-open > h1')?.textContent === '核对运费和保险'");
  assert.equal((await page.list()).find(item => item.id === first.id)?.runs.length, 0);
});

test("129-2 the page follows the list's cursor, keeps what it shows on a change, and opens a row beyond it", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page, made: ScheduleItem[] = [];
  for (let n = 0; n < 103; n++) made.push(await page.create(`Digest ${n}`, { repeat: daily("06:00") }));
  await page.open();
  const rows = () => child.evaluate<string[]>("[...document.querySelectorAll('[data-schedule-row]')].map(row => row.dataset.scheduleRow)");
  const shown = await rows();
  assert.ok(shown.length > 0 && shown.length < made.length);
  // One the table does not show yet opens in it all the same.
  const beyond = made.find(item => !shown.includes(item.id))!;
  assert.equal(await child.evaluate(`!document.querySelector('[data-schedule-page]').closest('[data-ui-client-root]').dispatchEvent(new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId: "${beyond.id}" } }))`), true);
  await child.waitFor(`document.querySelector('.sch-open > h1')?.textContent === ${JSON.stringify(beyond.title)}`);
  await child.click(act("close"));
  while (await child.evaluate(`Boolean(document.querySelector('${act("more")}'))`)) {
    const before = (await rows()).length;
    await child.click(act("more"));
    await child.waitFor(`document.querySelectorAll('[data-schedule-row]').length > ${before}`, 20_000);
  }
  assert.deepEqual((await rows()).sort(), made.map(item => item.id).sort(), "every one once");
  await page.client.invoke(page.caller, scheduleActions.update, { task_id: beyond.id, title: "Priority digest" });
  await child.waitFor(`document.querySelector('${row(beyond.id)} .sch-title')?.textContent === 'Priority digest'`, 20_000);
  assert.equal((await rows()).length, made.length, "a change reads the table again as far as it was shown");
  assert.equal(await browser.evaluate("document.querySelector('[data-schedule-page]') === null"), true, "it is drawn in its own frame only");
});

test("R-46 the page lists what others in the project run by themselves, stops one where it is, and holds all of it back until the morning", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, client, browser } = page, caller = await browser.localHost!.localPersonContext(molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: page.projectId }));
  const { source } = await client.invoke(caller, feedSourceActions.register, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.invalid/news.xml" }, name: "行业动态" }) as { source: { source_id: string } };
  await client.invoke(caller, feedSourceActions.schedule, { source_id: source.source_id, mode: "interval", interval_minutes: 30, enabled: true });
  const own = await page.create("晨报", { repeat: daily("06:00") });
  await page.open();
  await child.waitFor("document.querySelectorAll('[data-schedule-row]').length === 2");
  assert.equal(await page.text(".sch-rows li:last-child .sch-row[data-group=always] .sch-title"), "行业动态", "the continuously running source follows scheduled tasks");
  await shot(page.browser, "list");
  const feedRow = `[data-schedule-row$=":${source.source_id}"]`;
  assert.match(await page.text(`${feedRow} .sch-when`), /每 30 分钟/u);
  assert.match(await page.text(`${feedRow} .sch-who`), /订阅/u);
  // Everything held back: the table says until when, and what is due before then is skipped.
  await page.menu("hold", true);
  await page.accept();
  await child.waitFor(`document.querySelector('${act("release")}') && document.querySelector('.sch-notice')`);
  const held = await client.invoke(caller, automaticActions.read, {}) as { held_until: string | null };
  await shot(page.browser, "held");
  assert.equal(new Date(held.held_until!).getHours(), 8);
  assert.ok((await page.list())[0]!.next_at! >= held.held_until!, "its next time is after the pause");
  await child.click(act("release"));
  await child.waitFor(`document.querySelector('${act("hold")}') && !document.querySelector('.sch-notice b')?.textContent.includes('停')`);
  // Another's is stopped here and changed at its own place; nothing of it is deleted.
  await child.click(feedRow);
  await child.waitFor(`document.querySelector('.sch-open ${act("stop-other")}')`);
  await shot(page.browser, "other");
  assert.equal(await child.evaluate(`document.querySelectorAll('.sch-open ${act("delete")}, .sch-open ${act("edit")}').length`), 0);
  await page.menu("stop-other");
  await page.accept();
  await child.waitFor(`document.querySelector('${feedRow}')?.dataset.group === 'off' && !document.querySelector('.sch-open ${act("stop-other")}')`, 20_000);
  assert.deepEqual((await client.invoke(caller, automaticActions.read, {}) as { items: { id: string; state: string }[] }).items.map(item => [item.id, item.state]), [[own.id, "on"], [source.source_id, "off"]]);
});

test("120-4 what conversations wait for stands in a group of its own, with since when and what came so far; one is given up without being asked first and had back from the toast", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page, project = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: page.projectId }), done: string[] = [], given = new Set<string>();
  const row = (id: string, title: string, so_far?: string): SelfRunning => ({ id, title, when: { awaits: title }, next_at: null, state: "on", since: id === "quote" ? "2026-12-01T06:32:00.000Z" : "2026-12-01T06:40:00.000Z", ...(so_far ? { so_far } : {}), open: { kind: "item", surface: "assistant", id: "work-1", title: "放映会预算", label: "助理" }, stop: { action: { capability_id: "waiting.stop" }, input: { id } } });
  const one = { type: "object", properties: { id: { type: "string" } }, required: ["id"] } as const, change = (name: string, more: object = {}) => createActionDefinition<{ id: string }, { id: string }>(`waiting.${name}`, "local_write", { title: name, description: name, scope: "project", audiences: ["user", "workflow"], permissions: [], subject_kinds: [], input_schema: one, output_schema: one, ...more });
  const running = defineSelfRunningAction("waiting.running", "waiting", []), stop = change("stop", { undo: { capability_id: "waiting.again", input: { id: "id" } } }), again = change("again");
  let refuses = true;
  const off = browser.localHost!.actionRegistry(project).registerProvider({ provider: { provider_id: "waiting", title: "助理", kind: "system", project_id: page.projectId }, definitions: [running, stop, again], handlers: [
    bindActionHandler(running, () => ({ items: [row("quote", "小王的报价", "看过 3 样"), row("checks", "报名页的检查通过")].filter(({ id }) => !given.has(id)) })),
    bindActionHandler(stop, ({ id }) => { done.push(`stop ${id}`); given.add(id); return { id }; }), bindActionHandler(again, ({ id }) => { if (refuses) throw new ActionError("actions.conflict", "A round runs there", { text_key: "common.error.conflict" }); done.push(`again ${id}`); given.delete(id); return { id }; })] as ActionHandlerBinding[] });
  t.after(off);
  await page.create("晨报", { repeat: daily("06:00") });
  await page.open();
  const quote = "[data-schedule-row='waiting:quote']", listed = () => child.evaluate<string[]>("[...document.querySelectorAll('.sch-rows .sch-title')].map(name => name.textContent)");
  await child.waitFor(`document.querySelector("${quote}")`);
  assert.deepEqual([await page.text(".sch-heading"), await listed()], ["在等的事", ["晨报", "小王的报价", "报名页的检查通过"]]);
  assert.match(await page.text(`${quote} .sch-when`), / 起$/u);
  assert.deepEqual([await page.text(`${quote} .sch-last`), await page.text("[data-schedule-row='waiting:checks'] .sch-last")], ["看过 3 样", "还没来"]);
  await shot(browser, "waiting");
  await child.click(quote);
  await child.waitFor(`document.querySelector('.sch-open ${act("stop-other")}')?.textContent.includes('不等了')`);
  assert.match(await page.text(`.sch-open ${act("there")}`), /查看对话/u);
  await child.click(`.sch-open ${act("stop-other")}`);
  await child.waitFor(`!document.querySelector("${quote}") && document.querySelector("[data-schedule-row='waiting:checks']")`, 20_000);
  assert.equal(await child.evaluate("document.querySelector('dialog[open]')"), null);
  const undo = async () => {
    await browser.waitFor("[...document.querySelectorAll('button')].some(button => button.innerText.trim() === '撤销' && button.checkVisibility())");
    await browser.evaluate("[...document.querySelectorAll('button')].find(button => button.innerText.trim() === '撤销' && button.checkVisibility()).click()");
  };
  // It cannot be had back just now: nothing is open any more to say so in, and the person is told all the same.
  await undo();
  await child.waitFor("[...document.querySelectorAll('[data-failure-toast]')].some(toast => toast.checkVisibility() && toast.innerText.trim())", 20_000);
  assert.equal(await child.evaluate(`document.querySelector("${quote}")`), null);
  refuses = false;
  const checks = "[data-schedule-row='waiting:checks']";
  await child.click(checks);
  await child.click(`.sch-open ${act("stop-other")}`);
  await child.waitFor(`!document.querySelector("${checks}")`, 20_000);
  await undo();
  await child.waitFor(`document.querySelector("${checks}")`, 20_000);
  assert.deepEqual(done, ["stop quote", "stop checks", "again checks"]);
});

test("117-5 what the Assistant looks over by itself is one row, and stopping it there leaves out this project", { timeout: 120_000 }, async t => {
  const page = await schedulePage(t); if (!page) return;
  const { child, browser } = page, store = browser.localHost!.assistantStore!(), row = "[data-schedule-row$=\":proactive\"]";
  store.preferences.set(LOCAL_PERSON_ACTOR_ID, "proactive", JSON.stringify({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true }));
  await page.open();
  await child.waitFor(`!!document.querySelector('${row}')`);
  assert.deepEqual([await page.text(`${row} .sch-title`), (await page.text(`${row} .sch-when`)).trim()], ["检查当前事务", "项目有变化时"]);
  await child.click(row);
  await child.waitFor(`document.querySelector('.sch-open ${act("stop-other")}')`);
  await shot(browser, "proactive");
  await page.menu("stop-other");
  await page.accept();
  await child.waitFor(`document.querySelector('${row}')?.dataset.group === 'off'`, 20_000);
  assert.equal(store.proactiveGate(LOCAL_PERSON_ACTOR_ID, () => "Asia/Shanghai").leftOut(page.projectId), true);
});

test("R-46 one sentence adds a task: what it was read as is shown first, nothing is kept before the yes, and what cannot be told goes into the form with the person's words", { timeout: 120_000 }, async t => {
  const asked: string[] = [];
  let answer: object = { title: "周六天气", what: "看一眼周六的天气", once: null, repeat: { rule: { unit: "day", every: 1 }, time: "08:00" }, hand_to: null, unclear: null };
  const reply = async (prompt: unknown) => { asked.push(JSON.stringify(prompt)); return JSON.stringify(answer); };
  // Schedule reads a task through the plugin model. The shared recurrence editor uses the configured Home model.
  const page = await schedulePage(t, reply, async home => { await recordingTextModel(t, home, reply); }); if (!page) return;
  const { child, browser } = page, field = "document.querySelector('[data-schedule-sentence] [name=sentence]')", said = "每天早上 8 点看一眼周六的天气";
  browser.observePageClient(SCHEDULE, `const { invokeAction } = host;
    window.readings = [];
    host.invokeAction = (...args) => {
      const result = invokeAction(...args);
      if (args[0].capability_id === "recurrence.read") window.readings.push(result);
      return result;
    };`);
  const say = async (text: string) => {
    await child.evaluate(`${field}.value = ${JSON.stringify(text)}`);
    await child.evaluate("document.querySelector('[data-schedule-sentence]').requestSubmit()");
  };
  await page.open();
  await child.click(act("new"));
  await shot(browser, "say");
  await child.waitFor(`document.activeElement === ${field}`);
  await say(said);
  await child.waitFor(`document.querySelector('${act("yes")}')`, 20_000);
  await shot(browser, "sentence");
  assert.match(await page.text(".sch-read"), /周六天气.*看一眼周六的天气.*08:00/u);
  assert.ok(asked.some(text => text.includes(said)));
  assert.deepEqual(await page.list(), [], "nothing is kept before the yes");
  // Changed after it was read: a yes reads it again before anything is kept.
  answer = { title: "周六天气", what: "看一眼周六的天气", once: null, repeat: { rule: { unit: "day", every: 1 }, time: "09:00" }, hand_to: null, unclear: null };
  await child.evaluate(`${field}.value = "每天早上 9 点看一眼周六的天气"`);
  await child.click(act("yes"));
  await child.waitFor("document.querySelector('.sch-read')?.textContent.includes('09:00')", 20_000);
  assert.deepEqual(await page.list(), []);
  await child.click(act("yes"));
  await child.waitFor("document.querySelector('.sch-open > h1')?.textContent === '周六天气' && !document.querySelector('[data-schedule-sentence]')", 20_000);
  const [made] = await page.list();
  assert.deepEqual([made!.title, made!.instructions, made!.repeat!.rule, made!.repeat!.time], ["周六天气", "看一眼周六的天气", { unit: "day", every: 1 }, "09:00"]);
  await shot(browser, "added");
  // Adding is taken back from the message that says it.
  await browser.waitFor("Boolean(document.querySelector('[data-toast] [data-toast-action]'))");
  await browser.click("[data-toast] [data-toast-action]");
  await child.waitFor("!document.querySelector('[data-schedule-row]')", 20_000);
  assert.deepEqual(await page.list(), []);
  // Held back with nothing in it, the page still says so and lets it go.
  const ref = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: page.projectId });
  await page.client.invoke(await browser.localHost!.localPersonContext(ref), automaticActions.hold, { until: new Date(Date.now() + 3_600_000).toISOString() });
  await assert.rejects(page.client.invoke({ ...page.caller, audience: "agent", principal: { kind: "assistant" }, permissions: ["mainline:read", "mainline:control"] } as never, automaticActions.hold, { until: null }), { code: "actions.forbidden" });
  await page.open();
  await child.waitFor(`document.querySelector('${act("release")}') && document.querySelector('.sch-notice')`);
  await child.click(act("release"));
  await child.waitFor(`!document.querySelector('.sch-notice') && !document.querySelector('${act("release")}')`, 20_000);
  // No time in it: the form opens with the words as they were written.
  answer = { title: "", what: "", once: null, repeat: null, hand_to: null, unclear: "没说什么时候" };
  await child.click(act("new"));
  await child.waitFor(field);
  await say("  看看报名  ");
  await child.waitFor("document.querySelector('[data-schedule-form]')", 20_000);
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-form]').elements.instructions.value"), "  看看报名  ");
  // Supply the missing timing. Holding Enter asks once. A manual choice made before the next reply wins.
  await child.click(".sch-repeat > summary");
  const hint = await page.text("[data-rec-said]");
  const readTiming = (text: string, chooseMonth = false) => child.evaluate(`(() => {
    const input = document.querySelector('[data-rec-say]');
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    for (const repeat of [false, true, false]) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true }));
    if (${chooseMonth}) document.querySelector('[data-rec=unit][data-value=month]').click();
    return Promise.all(window.readings.splice(0)).then(answers => answers.length);
  })()`);
  answer = { rule: { unit: "day", every: 1 }, time: null, unclear: null };
  assert.equal(await readTiming("每天看一次报名"), 1);
  await child.waitFor("document.querySelector('[data-rec=unit][data-value=day][aria-pressed=true]')", 20_000);
  assert.equal(asked.filter(text => text.includes("每天看一次报名")).length, 1);
  answer = { rule: { unit: "week", every: 1, weekdays: [3] }, time: null, unclear: null };
  assert.equal(await readTiming("每周三看报名", true), 1);
  assert.equal(asked.filter(text => text.includes("每周三看报名")).length, 1);
  assert.equal(await page.text("[data-rec-said]"), hint);
  assert.equal(await child.evaluate("document.querySelector('[data-rec=unit][aria-pressed=true]').dataset.value"), "month");
  // Leaving asks first; the line still has the words the next time.
  await child.click(`.sch-panel ${act("back")}`);
  await page.confirm("danger");
  await child.waitFor("!document.querySelector('[data-schedule-form]')");
  await child.click(act("new"));
  await child.waitFor(`${field}?.value === "  看看报名  "`);
});
