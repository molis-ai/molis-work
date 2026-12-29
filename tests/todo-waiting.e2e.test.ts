import assert from "node:assert/strict";
import test from "node:test";
import { dateArg, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { mailbox } from "./fixtures/letter-mailbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
import { until } from "./fixtures/workbench-audit-browser.js";

const chrome = sharedGoalChrome(), TODO = builtinPluginUuid("todo"), CARD = "[data-letter-area]";
const access = { actor: "user" as const, actorId: "test" }, contact = { channel: "email" as const, address: "terrace@venue.example" };
const pad = (value: number) => String(value).padStart(2, "0");
const day = (offset: number) => { const at = new Date(); at.setDate(at.getDate() + offset); return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`; };

// The letter card itself is held by tests/security-invariants-letter-card.e2e.test.ts.
test("125-2 waits by person: the drafted letter goes out only on the person's own steady press, then everything it asked about is nudged, and one undo takes that back", { timeout: 150_000 }, async t => {
  const drafts: string[] = [];
  const browser = await openGoalBrowser(t, "user", undefined, async (prompt: string) => { drafts.push(prompt); return JSON.stringify({ subject: "露台的两件事", letter: `您好，想再确认 ${drafts.length === 1 ? "两件事" : "一件事"}。` }); },
    undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
  const { homeDirectory, projectId, origin, command, sessionId } = browser;
  const store = <T>(run: (value: ReturnType<typeof openTodoStore>) => T): T => { const opened = openTodoStore(homeDirectory, undefined, projectId!); try { return run(opened); } finally { opened.close(); } };
  const wait = (title: string, who: string, since: string, known = false) => store(value => value.create({ title, waiting: { who, what: title, follow_up_on: null, since, ...(known ? { contact } : {}) } }, access).item.id);
  const hours = wait("露台借用时间", "场地方", day(-3), true), power = wait("电源在哪一侧", "场地方", day(-2)), credits = wait("片尾名单", "陈默", day(-1));
  const item = (id: string) => store(value => value.find(id)!);

  const { authorize, sent, hold } = await mailbox(t, homeDirectory, origin);
  await browser.setViewport(1440, 960);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  browser.observePageClient(TODO, "window.pageHost=host;");
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor("document.querySelectorAll('.todo-person').length === 2", 30_000);
  const zh = pageText("zh", "todo");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.todo-person')].map(head => head.innerText.replace(/\\s+/gu, ' ').trim())"),
    [`场 等待 场地方 邮件 2 项 最长等待 3 天 ${zh("todo.person.nudge-all")}`, `陈 等待 陈默 1 项 最长等待 1 天 ${zh("todo.person.nudge")}`]);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-todo-row]')].map(row => row.querySelector('.todo-title').textContent + ' ' + row.querySelector('.todo-days').textContent)"),
    ["露台借用时间 3 天", "电源在哪一侧 2 天", "片尾名单 1 天"]);

  // No mailbox yet: the card says so, names one to connect, and the drafted letter is on it all the same.
  const words = (name: string) => browser.evaluate<string>(`document.querySelector('${CARD} [data-letter="${name}"]').value`);
  await page.click(`[data-todo-nudge="mail:${contact.address}"]`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]')?.value === '您好，想再确认 两件事。'`);
  assert.deepEqual([await words("to"), await words("subject")], [contact.address, "露台的两件事"]);
  await browser.waitFor(`document.querySelector('${CARD} [data-framed-control="connect:gmail"]') && !document.querySelector('${CARD} [data-framed-control="send"]')`);
  assert.equal(await page.evaluate(`document.querySelector('${CARD}')`), null, "the card is not in the page's own document");
  await page.click("[data-todo-side-close]");
  await browser.waitFor(`!document.querySelector('${CARD}')`);

  await authorize();
  await page.click(`[data-todo-nudge="mail:${contact.address}"]`);
  const SEND = `${CARD} [data-framed-control="send"]`;
  await browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled`);
  assert.equal(await words("text"), "您好，想再确认 两件事。", "closing the panel kept the draft");
  assert.equal(drafts.length, 1);
  // Leaving one out of the letter drafts it again, and putting it back does too.
  await page.click(`[data-nudge-item="${power}"]`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value === '您好，想再确认 一件事。'`);
  await page.click(`[data-nudge-item="${power}"]`);
  await until(() => drafts.length, count => count === 3, "drafted again");
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value !== ''`);

  const steady = () => new Promise(resolve => setTimeout(resolve, STEADY_MS + 150));
  // The person writes in the card: from then on the page's own words change nothing.
  await browser.evaluate(`(() => { const text = document.querySelector('${CARD} [data-letter="text"]'); text.focus(); text.value = '您好，露台周六几点能进？电源在哪一侧？'; text.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await page.click(`[data-nudge-item="${power}"]`);
  await page.click(`[data-nudge-item="${power}"]`);
  await page.click(`[data-nudge-item="${power}"]`);
  await page.click(`[data-nudge-item="${hours}"]`);
  await browser.waitFor(`!document.querySelector('${SEND}')?.getClientRects().length`);
  assert.equal(await page.evaluate("document.querySelector('[data-nudge-sent]').disabled"), true);
  await page.click(`[data-nudge-item="${hours}"]`);
  await page.click(`[data-nudge-item="${power}"]`);
  await browser.waitFor(`document.querySelector('${SEND}')?.getClientRects().length > 0`);
  assert.equal(drafts.length, 3, "a letter the person wrote in is not drafted over");
  assert.equal(await words("text"), "您好，露台周六几点能进？电源在哪一侧？");
  assert.equal(sent.length, 0, "nothing has gone out before the person pressed Send");
  await browser.evaluate(`document.querySelector('${SEND}').click()`);
  await steady();
  assert.equal(sent.length, 0, "a script's click is not the person's");

  await browser.click(SEND);
  await until(() => sent.length, count => count === 1, "one letter goes out");
  assert.match(sent[0]!, /To: terrace@venue\.example/u);
  assert.equal(Buffer.from(sent[0]!.split("\r\n\r\n")[1]!, "base64").toString(), "您好，露台周六几点能进？电源在哪一侧？");
  await page.waitFor(`document.querySelector('[data-todo-side]').hidden && document.querySelector('[data-todo-note-text]').textContent === ${JSON.stringify(zh("todo.note.nudged", { who: "场地方" }))}`);
  for (const id of [hours, power]) assert.deepEqual([item(id).waiting!.follow_up_on, Boolean(item(id).waiting!.nudged_at), item(id).waiting!.contact, item(id).remind_at], [day(2), true, contact, null]);
  assert.equal(item(credits).waiting!.nudged_at, null);
  const nudged = await page.evaluate<string>("document.querySelector('.todo-person-nudged').textContent");
  const followUp = pageText("zh", "todo")("todo.person.nudged-until", { when: "", date: dateArg(day(2), "month-day") });
  assert.ok(nudged.endsWith(followUp) && nudged.length > followUp.length, "shows both the relative nudge time and the follow-up date");
  assert.equal(await page.evaluate(`document.querySelector('[data-todo-nudge="mail:${contact.address}"]')`), null, "nudged, and the day to look again is still ahead");
  await page.click(".todo-dock [data-todo-undo]");
  await page.waitFor(`document.querySelector('[data-todo-nudge="mail:${contact.address}"]')`);
  assert.deepEqual([item(hours).waiting!.nudged_at, item(power).waiting!.nudged_at], [null, null]);
  assert.equal(sent.length, 1, "undo takes back the note, never the letter");

  // Closed while the letter is on its way: it still goes out, and the page still writes down that it did.
  const release = hold();
  await page.click('[data-todo-nudge="name:陈默"]');
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]')?.value && !document.querySelector('${SEND}')?.disabled`);
  await browser.evaluate(`(() => { const to = document.querySelector('${CARD} [data-letter="to"]'); to.value = "chen@riverside.example"; to.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await steady();
  await browser.click(SEND);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter-note]').textContent === '正在发送…'`);
  await page.click("[data-todo-side-close]");
  await browser.waitFor(`!document.querySelector('${CARD}')`);
  release();
  await until(() => item(credits).waiting!.contact?.address, address => address === "chen@riverside.example", "the nudge is written down");
  assert.equal(sent.length, 2);

  // TDF-01. While the mock mailbox holds the receipt, another window assigns one item to a different person.
  const finish = hold();
  await page.waitFor(`document.querySelector('[data-todo-nudge="mail:${contact.address}"]')`);
  await page.click(`[data-todo-nudge="mail:${contact.address}"]`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]')?.value && !document.querySelector('${SEND}')?.disabled`);
  await steady();
  await browser.click(SEND);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]')?.readOnly`);
  const changed = store(value => value.update(power, { waiting: {
    who: "陈默", contact: { channel: "email", address: "chen@riverside.example" }, what: "电源位置", follow_up_on: day(4),
  } }, access).item);
  finish();
  const partial = zh("todo.note.nudged-some", { count: 1, skipped: listArg([changed.title]) });
  await page.waitFor(`document.querySelector('[data-todo-side]').hidden && document.querySelector('[data-todo-note-text]').textContent === ${JSON.stringify(partial)}`);
  assert.equal(item(hours).waiting!.follow_up_on, day(2));
  assert.deepEqual(item(power), changed);
  await page.click(".todo-dock [data-todo-undo]");
  await until(() => item(hours).waiting!.nudged_at, time => time === null, "the remaining follow-up was undone");
  assert.deepEqual(item(power), changed);
  assert.equal(sent.length, 3);
});

test("an existing to-do previews the remaining dates after the first of three is done", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
  const { homeDirectory, projectId, origin, command, sessionId } = browser;
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  t.after(() => store.close());
  const rule = { unit: "day" as const, every: 1, count: 3, until: day(8) };
  const first = store.create({ title: "复核交付", due_date: day(0), repeat: rule }, access).item;
  const second = store.setStatus(first.id, "done", access).next!;
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  const row = `[data-todo-row="${second.id}"] .todo-title`;
  await page.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await page.click(row);
  await page.waitFor("document.querySelector('[data-todo-repeat-here]')?.checkVisibility()");
  const dates = "[...document.querySelectorAll('.mw-rec-next time')].map(el => el.dateTime)";
  const remaining = [day(1), day(2)];
  const change = (field: "until" | "end" | "every", value: string) => page.evaluate(`(() => {
    const control = document.querySelector('[data-rec="${field}"]');
    control.value = "${value}";
    control.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  const edit = async (field: "until" | "end", value: string, before: string[], after: string[]) => {
    await page.click("[data-todo-repeat-here]");
    await page.waitFor("document.querySelector('[data-repeat-done]')?.checkVisibility()");
    assert.deepEqual(await page.evaluate(dates), before);
    await change(field, value);
    assert.deepEqual(await page.evaluate(dates), after);
    await page.click("[data-repeat-done]");
    await page.waitFor("document.querySelector('[data-todo-side]').hidden");
    const saved = store.find(second.id)!.repeat!;
    assert.deepEqual([saved.start, saved.rule.count, saved.rule.until], [day(0), 3, field === "until" ? value : undefined]);
  };
  await edit("until", day(1), remaining, [day(1)]);
  await edit("until", day(7), [day(1)], remaining);
  await edit("end", "count", remaining, remaining);
  await page.click("[data-todo-repeat-here]");
  await page.waitFor("document.querySelector('[data-repeat-done]')?.checkVisibility()");
  assert.deepEqual(await page.evaluate(dates), remaining);
  await change("every", "2");
  assert.deepEqual(await page.evaluate(dates), [day(1), day(3)]);
  const title = await page.evaluate<string>("document.querySelector('[data-rec-title]').textContent");
  assert.ok(title.includes(pageText("zh", "todo")("common.recurrence.count", { count: 2 })), title);
  assert.equal(await page.evaluate("document.querySelector('[data-rec=count]').value"), "3");
  await change("every", "1");
  assert.deepEqual(await page.evaluate(dates), remaining);
  await page.click("[data-repeat-done]");
  await page.waitFor("document.querySelector('[data-todo-side]').hidden");
  assert.equal(store.find(second.id)?.repeat?.start, day(0));
  const last = store.setStatus(second.id, "done", access).next!;
  assert.equal(last.due_date, day(2));
  assert.equal(store.setStatus(last.id, "done", access).next, null);
});

test("125-2 a to-do repeats by the shared editor; done, it says when the next one is, and what is done unfolds under the page", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"] });
  if (!browser) return;
  const { homeDirectory, projectId, origin, command, sessionId } = browser;
  const store = <T>(run: (value: ReturnType<typeof openTodoStore>) => T): T => { const opened = openTodoStore(homeDirectory, undefined, projectId!); try { return run(opened); } finally { opened.close(); } };
  const id = store(value => value.create({ title: "周报", due_date: day(0) }, access).item.id);
  await browser.setViewport(1440, 960);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor(`document.querySelector('[data-todo-row="${id}"]')`, 30_000);
  assert.equal(await page.evaluate("document.querySelector('[data-todo-closed-fold]')"), null);
  await page.click(`[data-todo-row="${id}"] .todo-title`);
  await page.waitFor("!document.querySelector('[data-todo-stage-workspace]').hidden");
  await page.click("[data-todo-repeat-here]");
  await page.waitFor("document.querySelector('[data-todo-side=\"repeat\"] [data-rec=\"unit\"]')");
  await page.click('[data-rec="unit"][data-value="day"]');
  await page.click("[data-repeat-done]");
  await page.waitFor("document.querySelector('[data-todo-side]').hidden && document.querySelector('[data-todo-repeat-value]').textContent === '每天'");
  await page.click("[data-todo-back]");
  await page.click(`[data-todo-row="${id}"] [data-todo-done]`);
  await page.waitFor("/^已完成「周报」，已创建下一次待办/u.test(document.querySelector('[data-todo-note-text]').textContent) && document.querySelectorAll('[data-todo-row]').length === 1");
  const next = store(value => value.list(access).find(entry => entry.status === "open")!);
  assert.deepEqual([next.due_date, next.repeat?.rule.unit, next.id === id], [day(1), "day", false]);
  await page.click("[data-todo-closed-fold]");
  await page.waitFor(`document.querySelector('[data-todo-closed] [data-todo-row="${id}"]')`);
  await page.click(".todo-dock [data-todo-undo]");
  await page.waitFor(`document.querySelectorAll('[data-todo-row]').length === 1 && document.querySelector('[data-todo-row="${id}"]') && !document.querySelector('[data-todo-closed-fold]')`);
  assert.equal(store(value => value.find(next.id)), null);
  assert.equal(store(value => value.find(id)!.repeat?.on), day(0));
});
