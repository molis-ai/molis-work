import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { putInput, readWork, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
const field = "document.querySelector('[data-assistant-composer] textarea')";
const chip = "[data-assistant-answer]";
const ready = "!document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')";
async function key(browser: SendBrowser, key: "Enter" | "Escape", modifiers = 0) {
  const options = { key, code: key, modifiers, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 };
  await browser.command("Input.dispatchKeyEvent", { type: "keyDown", ...options, ...(key === "Enter" && !(modifiers & 7) ? { text: "\r" } : {}) }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", ...options }, browser.sessionId);
}
async function trace(browser: SendBrowser) {
  const posts: AssistantSendInput[] = [];
  await browser.command("Network.enable", {}, browser.sessionId);
  const close = browser.on("Network.requestWillBeSent", event => {
    const req = event.request as { method: string; url: string; postData: string };
    if (req.method === "POST" && req.url.endsWith("/api/assistant/send")) posts.push(JSON.parse(req.postData));
  });
  return { posts, close };
}

test("CUI-17: an incoming free-text question leaves a supplement in place and only an explicit answer reaches the card", { timeout: 90_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const behavior = { question: "free-text" as const, replyText: "", held: gate.promise };
  const browser = await sendBrowser(t, true, ["pages"], behavior, chrome);
  if (!browser) return;
  const { posts, close } = await trace(browser);
  try {
    await putInput(browser, "记录一个问题");
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter", 8);
    assert.equal(await browser.evaluate(`${field}.value`), "记录一个问题\n");
    assert.equal(posts.length, 0);
    await key(browser, "Enter");
    await browser.waitFor(`${CURRENT_WORK} && ${ready} && document.querySelector('[data-assistant-composer] [data-composer-stop]')`);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    await putInput(browser, "补充，影响两名同事");
    gate.resolve();
    await browser.waitFor(`document.querySelector('${chip}')?.checkVisibility()`);
    const view = await waitWork(browser, id, v => v.rounds.at(-1)?.phase === "awaiting-input");
    const round = view.rounds.at(-1)!, question = round.awaiting_input[0]!;
    behavior.replyText = "已记录两名同事遇到的切换问题。";
    assert.equal(await browser.evaluate(`document.querySelector('${chip}').textContent`), "补充这一轮");
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter");
    await browser.waitFor(ready);
    const after = await waitWork(browser, id, v => v.rounds[0]?.turns.some(turn => Boolean(turn.steer)) === true);
    assert.equal(after.rounds[0]!.phase, "awaiting-input");
    assert.equal(posts[1]?.target, "steer"); assert.equal(posts[1]?.steer_run_id, round.run_id);
    assert.equal(posts[1]?.answer_to, undefined);
    assert.equal(await browser.evaluate("document.querySelectorAll('.assistant-round[data-pending]').length"), 0);
    await browser.waitFor(`document.querySelector('${chip}').textContent === '回答上面的问题'`);
    await putInput(browser, "在工作台首页切换标签时，编辑内容消失了");
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter", 8 | 2);
    await browser.waitFor(`document.querySelector('[data-assistant-composer] .mw-composer__status')?.checkVisibility()`);
    assert.equal(posts.length, 2, "queue is unavailable for an answer and must not fall through to Enter");
    assert.equal(await browser.evaluate(`${field}.value`), "在工作台首页切换标签时，编辑内容消失了");
    await browser.click(chip); await browser.click(chip);
    await browser.evaluate(`${field}.focus()`); await key(browser, "Enter");
    await browser.waitFor(ready);
    const result = await waitWork(browser, id, v => v.work.state === "completed");
    assert.equal(result.rounds[0]!.activity.find(step => step.verb === "ask")?.answer, "在工作台首页切换标签时，编辑内容消失了");
    assert.equal(posts.length, 3);
    assert.equal(posts[2]?.target, "answer");
    assert.deepEqual(posts[2]?.answer_to, { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision });
    assert.equal(posts[2]?.delivery, undefined); assert.equal(posts[2]?.steer_run_id, undefined);
  } finally { gate.resolve(); close(); }
});

test("CUI-17: Esc only closes the menu, the queue waits for a real next round, and interruption is explicit", { timeout: 90_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const browser = await sendBrowser(t, true, ["pages"], { held: gate.promise }, chrome); if (!browser) return;
  const { posts, close } = await trace(browser);
  try {
    await putInput(browser, "核对本期"); await browser.evaluate(`${field}.focus()`); await key(browser, "Enter");
    await browser.waitFor(`${CURRENT_WORK} && ${ready} && document.querySelector('[data-assistant-composer] [data-composer-stop]')`);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    const round = (await readWork(browser, id)).rounds[0]!;
    const menu = "[data-assistant-composer] [data-compose-menu-toggle]";
    await putInput(browser, "下一轮再算同比");
    await browser.click(menu);
    await browser.waitFor("document.querySelector('[data-composer-delivery=interrupt]')?.checkVisibility()");
    await key(browser, "Escape");
    assert.equal(await browser.evaluate("!!document.querySelector('[data-composer-delivery=interrupt]')?.checkVisibility()"), false);
    assert.equal((await readWork(browser, id)).rounds[0]!.phase, "running");
    await browser.evaluate(`${field}.focus()`);
    await key(browser, "Enter", (process.platform === "darwin" ? 4 : 2) | 8);
    await browser.waitFor(ready);
    assert.equal(posts[1]?.delivery, "after-run"); assert.equal(posts[1]?.steer_run_id, round.run_id);
    // D31: a live session exposes the original send receipt. The queue itself
    // is read only after the run ends. Verify both, including the exact key.
    const receipt = await browser.evaluate(`fetch('/api/assistant/requests/${posts[1]!.request_id}').then(r => r.json()).then(r => [r.state, r.result.outcome, r.result.submission_id])`);
    assert.deepEqual(receipt, ["sent", "queued", posts[1]!.submission_id]);
    const waiting = await readWork(browser, id);
    assert.equal(waiting.rounds.length, 1);
    assert.equal(waiting.queued_inputs, undefined);
    assert.equal(waiting.rounds[0]!.turns.some(turn => turn.text === "下一轮再算同比"), false);
    await putInput(browser, "先查成本，不再查销售额");
    await browser.click(menu); await browser.click("[data-composer-delivery=interrupt]");
    assert.equal(posts.length, 2, "choosing a mode doesn't submit it");
    await key(browser, "Enter");
    await browser.waitFor(ready);
    assert.equal(posts[2]?.delivery, "interrupt"); assert.equal(posts[2]?.steer_run_id, round.run_id);
    gate.resolve();
    const result = await waitWork(browser, id, v => v.work.state === "completed");
    assert.equal(result.rounds.length, 1);
    assert.ok(result.queued_inputs?.some(input => input.text === "下一轮再算同比" && input.key === "send." + posts[1]!.request_id));
    assert.equal(result.rounds[0]!.turns.filter(turn => turn.text === "先查成本，不再查销售额").length, 1);
    assert.equal(posts.length, 3);
  } finally { gate.resolve(); close(); }
});
