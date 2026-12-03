import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { issueModel, type IssueModelBehavior } from "./fixtures/issue-model.js";
import { putInput, readWork, sendBarrier, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { CURRENT_WORK, UNSENT_WORDS } from "./fixtures/assistant-current-work.js";

// specs/ai-input-receipts §3.3, §4.1, §4.2, §7, D14 (stage 1e): in the Assistant, the person picks where words go while a
// question waits, each supplement carries the runtime's receipt, and after a refresh a Send whose outcome was lost is
// checked under the same key before sending again. The model is a local fixture; the Assistant, its runtime and the Host are real.
async function assistantPage(t: TestContext, behavior: IssueModelBehavior, storage = true) {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async homeDirectory => { await issueModel(t, homeDirectory, behavior); },
  });
  if (!browser) return null;
  await browser.command("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false }, browser.sessionId);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  if (!storage) await browser.command("Page.addScriptToEvaluateOnNewDocument", {
    source: "Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('blocked', 'SecurityError'); } });",
  }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/" }, browser.sessionId));
  await browser.waitFor(`document.querySelector('.chooser')?.dataset.selected === ${JSON.stringify(browser.projectId)}`);
  return browser;
}
// A Send the Host took clears the composer (an empty composer also disables Send, so that cannot tell).
const settled = (browser: SendBrowser) => browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer__input').value === ''", 15_000);
async function send(browser: SendBrowser, text: string) { await putInput(browser, text); await browser.click("[data-assistant-composer] [data-composer-send]"); await settled(browser); }
/** Sends through the composer and returns the body the page actually put on the wire. */
async function sendSeen(browser: SendBrowser, text: string) {
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await putInput(browser, text); await browser.click("[data-assistant-composer] [data-composer-send]");
    const paused = await barrier.next(); await barrier.release(paused);
    return JSON.parse(paused.request.postData!) as Record<string, unknown>;
  } finally { await barrier.close(); await settled(browser); }
}
async function shot(browser: SendBrowser, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const evidence = reviewEvidenceUrl("ai-input-receipts/"); await mkdir(evidence, { recursive: true });
  await writeFile(new URL(name, evidence), Buffer.from((await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId)).data, "base64"));
}
// The choice of what this Send does while a question waits is the chip above the input (ai-input-receipts §4.1; restored by the
// 2026-11-09 audit fix): its words are the choice, and one click switches it.
const chip = (browser: SendBrowser) => browser.evaluate<string | null>("(() => { const chip = document.querySelector('[data-assistant-answer]'); return chip.hidden ? null : chip.textContent; })()");
const receipts = (browser: SendBrowser) => browser.evaluate<string[]>("[...document.querySelectorAll('[data-assistant-thread] .mw-receipt__fact')].map(node => node.textContent)");

// PWA-130: the receipt says what the conversation took, not that the background read it.
test("RC-14/RC-15/RCPT-312: while a question waits the chip says what Send does, a supplement's receipt says the question still waits, and a changed receipt is said once on the status region", { timeout: 120_000 }, async t => {
  const browser = await assistantPage(t, { question: "free-text" }); if (!browser) return;
  await send(browser, "帮我记一个问题");
  const id = await browser.evaluate<string>(CURRENT_WORK);
  await waitWork(browser, id, view => view.rounds.at(-1)?.phase === "awaiting-input");
  await browser.waitFor("!document.querySelector('[data-assistant-answer]').hidden");
  assert.equal(await chip(browser), "回答上面的问题", "the default is on the chip");
  await shot(browser, "assistant-target-chip.png");

  await browser.click("[data-assistant-answer]");
  assert.equal(await chip(browser), "补充这一轮");
  const steered = await sendSeen(browser, "顺便看一下截图");
  assert.equal(steered.target, "steer", "the page sends the choice; the Host never guesses");
  await browser.waitFor("[...document.querySelectorAll('[data-assistant-thread] .mw-receipt__fact')].some(node => node.textContent === '已补充到这一轮；问题仍在等你回答')");
  assert.equal((await readWork(browser, id)).rounds.at(-1)!.awaiting_input.length, 1, "a supplement does not answer the question");
  assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-thread] .mw-receipt__note').textContent"), /读到不代表已遵循/u);
  await shot(browser, "assistant-receipt-waiting.png");

  await browser.click("[data-assistant-answer]");
  await browser.evaluate("window.__waiting = document.querySelector('[data-assistant-thread] .mw-receipt')");
  // Every line the page's one announcer says from here on, so a later line cannot hide an earlier one.
  await browser.evaluate("(() => { const live = document.querySelector('[data-mw-announce=polite]'); window.__said = []; new MutationObserver(() => { if (live.textContent) window.__said.push(live.textContent); }).observe(live, { childList: true, characterData: true, subtree: true }); })()");
  const answered = await sendSeen(browser, "首页点保存没有反应");
  assert.equal(answered.target, "answer");
  await waitWork(browser, id, view => view.work.state === "completed");
  const ended = ["AI 已读到", "这一轮结束时 AI 没读到，留给下一轮"];
  await browser.waitFor(`${JSON.stringify(ended)}.includes(document.querySelector('[data-assistant-thread] .mw-receipt__fact')?.textContent)`, 15_000)
    .catch(async error => assert.fail(`${error}; lines: ${JSON.stringify(await receipts(browser))}; turns: ${JSON.stringify((await readWork(browser, id)).rounds.at(-1)!.turns)}`));
  assert.equal(await browser.evaluate("document.contains(window.__waiting) && window.__waiting.getAttribute('aria-live')"), "off", "a changed receipt changes in place and does not speak through the thread");
  await browser.waitFor("window.__said.some(line => /^你的补充「顺便看一下截图」：(AI 已读到|这一轮结束时 AI 没读到，留给下一轮)/u.test(line))", 5_000);
  assert.deepEqual(await browser.evaluate("(() => { const thread = document.querySelector('[data-assistant-thread]'); return [thread.getAttribute('role'), thread.getAttribute('aria-live'), thread.getAttribute('aria-relevant')]; })()"), ["log", "polite", "additions"]);
  assert.equal(await chip(browser), null, "with no question waiting there is no choice to make");
  await shot(browser, "assistant-receipt-read.png");

  // RCPT-326: a correction from the receipt is a Send of the person's words naming the supplement; after the round it waits for the next one.
  const rounds = (await readWork(browser, id)).rounds, supplement = rounds.at(-1)!.turns.find(turn => turn.steer)!.steer!.id;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await browser.evaluate("(() => { const receipt = document.querySelector('[data-assistant-thread] .mw-receipt'); receipt.open = true; [...receipt.querySelectorAll('button')].find(node => node.textContent === '更正…').click(); })()");
    assert.equal(await browser.evaluate("document.activeElement === document.querySelector('[data-assistant-thread] .mw-receipt form textarea')"), true, "the words box has focus");
    await browser.evaluate("(() => { const form = document.querySelector('[data-assistant-thread] .mw-receipt form'); [...form.querySelectorAll('button')].find(node => node.textContent === '这条针对的是：').click(); form.querySelector('textarea').value += '首页的截图'; form.requestSubmit(); })()");
    const paused = await barrier.next(); await barrier.release(paused);
    const body = JSON.parse(paused.request.postData!) as Record<string, unknown>;
    assert.deepEqual([body.work_id, body.text, body.about, body.written_by], [id, "这条针对的是：首页的截图", supplement, undefined], "the person's own words, naming the supplement");
  } finally { await barrier.close(); }
  await browser.waitFor("!document.querySelector('[data-assistant-thread] .mw-receipt form')", 15_000);
  await browser.waitFor("window.__said.some(line => line.includes('已保存，下一轮开始生效'))", 5_000);
  assert.equal((await readWork(browser, id)).rounds.length, rounds.length, "no round starts on its own");
  // RCPT-336: it waits in the work's session, so the tray after the rounds lists it; taken back from there, nothing waits.
  const queue = JSON.stringify("[data-assistant-thread] > .mw-tray ul[aria-label='排着，下一轮开始时带上']");
  await browser.waitFor(`document.querySelector(${queue})?.textContent.includes('这条针对的是')`, 15_000);
  await browser.evaluate(`[...document.querySelector(${queue}).querySelectorAll('button')].find(node => node.textContent === '撤回').click()`);
  await waitWork(browser, id, view => Array.isArray(view.queued_inputs) && view.queued_inputs.length === 0);
  await browser.waitFor(`!document.querySelector(${queue})`, 15_000);
  assert.equal((await readWork(browser, id)).rounds.length, rounds.length, "taking it back starts nothing either");
});

test("RC-16 B10-R3: a Send whose outcome was lost is checked after a refresh under the same key, and the Host keeps one round", { timeout: 120_000 }, async t => {
  const browser = await assistantPage(t, { replyText: "收到本次发送。" }); if (!browser) return;
  await send(browser, "第一句");
  const id = await browser.evaluate<string>(CURRENT_WORK);
  await waitWork(browser, id, view => view.work.state === "completed");
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, "第二句"); await browser.click("[data-assistant-composer] [data-composer-send]");
    await barrier.drop(await barrier.next());
  } finally { await barrier.close(); }
  // K3: the composer says a Send's outcome was not confirmed (its 「待确认」 state, with 查一下), not the thread.
  await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer')?.dataset.state === 'unknown'", 15_000);
  assert.match(await browser.evaluate<string>("document.querySelector('[data-assistant-composer] .mw-composer__status').textContent"), /没能确认是否送到/);
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "第二句", "the words stay in the composer");
  const kept = JSON.parse(await browser.evaluate<string>(UNSENT_WORDS)) as { work: string; text: string; id: string };
  assert.equal(kept.work, id); assert.equal(kept.text, "第二句");
  await browser.reloadPage();
  await browser.waitFor(`${CURRENT_WORK} === ${JSON.stringify(id)}`);
  await browser.command("Network.enable", {}, browser.sessionId);
  const requests: Array<{ method: string; url: string }> = [];
  const off = browser.on("Network.requestWillBeSent", (event, session) => {
    if (session !== browser.sessionId) return;
    const request = event.request as { method: string; url: string };
    if (/\/api\/assistant\/(send$|requests\/)/.test(request.url)) requests.push({ method: request.method, url: request.url });
  });
  const check = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/requests/*", requestStage: "Request" }]);
  try {
    await putInput(browser, "第二句"); await browser.click("[data-assistant-composer] [data-composer-send]");
    const paused = await check.next();
    assert.ok(paused.request.url.endsWith("/api/assistant/requests/" + encodeURIComponent(kept.id)), "refresh checks the original request key");
    await check.release(paused);
    await browser.waitFor("document.querySelector('[data-assistant-composer] .mw-composer__status').textContent.includes('已核对原发送')");
    assert.deepEqual(requests, [{ method: "GET", url: paused.request.url }], "the network observer sees the original receipt lookup and no repeat Send");
  } finally { off(); await check.close(); }
  assert.equal(await browser.evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "第二句", "reading the old receipt does not consume the present draft");
  await waitWork(browser, id, view => view.work.state === "completed");
  assert.deepEqual((await readWork(browser, id)).rounds.map(round => round.text), ["第一句", "第二句"], "the Host took the words once");
  assert.equal(await browser.evaluate(UNSENT_WORDS), null, "an answered Send leaves nothing to resend");
  const fresh = await sendSeen(browser, "第三句");
  assert.notEqual(fresh.request_id, kept.id, "other words are a new Send");
});

test("RC-16: without local storage the Assistant still sends; only the key across a refresh is lost", { timeout: 90_000 }, async t => {
  const browser = await assistantPage(t, { replyText: "收到本次发送。" }, false); if (!browser) return;
  assert.equal(await browser.evaluate("(() => { try { localStorage; return 'open'; } catch { return 'blocked'; } })()"), "blocked");
  const first = await sendSeen(browser, "没有存储也能发");
  assert.equal(typeof first.request_id, "string");
  await browser.waitFor("[...document.querySelectorAll('[data-assistant-thread] .assistant-msg')].some(node => node.textContent.includes('收到本次发送。'))", 15_000);
  const second = await sendSeen(browser, "再补一句");
  assert.equal(typeof second.work_id, "string", "the second Send goes to the work the first one started");
  await browser.waitFor("[...document.querySelectorAll('[data-assistant-thread] .assistant-msg')].filter(node => node.textContent.includes('收到本次发送。')).length === 2", 15_000);
});

test("RC-19 (D32): words the person asked to keep that the write gate held show as 「你刚才让我记住」, the gate's reason only in the details, and one press keeps them", { timeout: 90_000 }, async t => {
  const browser = await assistantPage(t, { remember: { text: "周报先写风险", said: "周报先写风险" } }); if (!browser) return;
  await send(browser, "帮我整理这周的周报。另外请记住：周报先写风险");
  const id = await browser.evaluate<string>(CURRENT_WORK);
  await waitWork(browser, id, view => view.work.state === "completed" && (view.memory_candidates?.length ?? 0) === 1);
  const candidate = (await readWork(browser, id)).memory_candidates![0]!;
  assert.match(candidate.held ?? "", /原样照抄/, "the person asked, and the gate's reason stays the memory service's own");
  const item = "[...document.querySelectorAll('[data-assistant-block=\"attention\"] .assistant-item')].find(node => node.textContent.includes('周报先写风险'))";
  await browser.waitFor(`Boolean(${item})`, 15_000);
  const shown = await browser.evaluate<{ title: string; sub: string; detail: string; primary: string }>(`(() => { const node = ${item}; return { title: node.querySelector('.assistant-item-title').textContent,
    sub: node.querySelector('.assistant-item-sub').textContent, detail: node.title, primary: node.querySelector('.assistant-item-actions button').textContent.trim() }; })()`);
  assert.deepEqual([shown.title, shown.sub, shown.primary], ["你刚才让我记住：周报先写风险", "个人", "记住"], "the card says what they asked, where it would go, and one press keeps it");
  assert.equal(shown.detail, candidate.held, "why it was not kept directly waits in the details");
  assert.doesNotMatch(await browser.evaluate<string>("document.querySelector('[data-assistant-thread]').textContent"), /原样照抄/, "the conversation does not read the gate's rule out");
  await shot(browser, "assistant-remember-asked.png");
  await browser.evaluate(`${item}.querySelector('.assistant-item-actions button').click()`);
  await waitWork(browser, id, view => !view.memory_candidates?.length);
});

test("RCPT-361, 3e-1: what the AI says it takes as a constraint shows in the side pane's AI 记下的约定, as its word, and opens the supplement's receipt", { timeout: 120_000 }, async t => {
  const browser = await assistantPage(t, { question: "free-text", acknowledge: { treatment: "apply-now", kind: "constraint", impacts: ["constraint"] } }); if (!browser) return;
  await send(browser, "帮我记一个问题");
  const id = await browser.evaluate<string>(CURRENT_WORK);
  await waitWork(browser, id, view => view.rounds.at(-1)?.phase === "awaiting-input");
  await browser.waitFor("!document.querySelector('[data-assistant-answer]').hidden");
  await browser.click("[data-assistant-answer]");
  await send(browser, "别直接发邮件给客户，我自己发");
  await browser.click("[data-assistant-answer]");
  await send(browser, "首页点保存没有反应");
  await waitWork(browser, id, view => view.work.state === "completed");
  const block = "document.querySelector('[data-assistant-block=\"agreements\"]')";
  await browser.waitFor(`!${block}.hidden && ${block}.textContent.includes('别直接发邮件给客户，我自己发')`, 15_000)
    .catch(async error => assert.fail(`${error}; turns: ${JSON.stringify((await readWork(browser, id)).rounds.at(-1)!.turns.map(turn => turn.steer))}`));
  const shown = await browser.evaluate<{ title: string; claim: string; notes: string[] }>(`(() => { const node = ${block}; return { title: node.querySelector('.assistant-block-title').textContent,
    claim: node.querySelector('.mw-receipt__claim').textContent, notes: [...node.querySelectorAll('.mw-receipt__note')].map(one => one.textContent) }; })()`);
  assert.deepEqual(shown, { title: "AI 记下的约定", claim: "AI 说采纳为约束", notes: ["AI 自己说的，Molis 没有核对；要改，打开那条发更正。只看了最近 1 轮"] },
    "RCPT-361, RCPT-367 named as what the AI noted, not the Goal's confirmed agreement; the AI's word on the receipt's dashed line, said to be unchecked, with what was looked at");
  await shot(browser, "assistant-agreements.png");
  await browser.evaluate(`[...${block}.querySelectorAll('button')].find(node => node.textContent === '别直接发邮件给客户，我自己发').click()`);
  assert.equal(await browser.evaluate("[...document.querySelectorAll('[data-assistant-thread] .mw-receipt')].find(node => node.textContent.includes('AI 说'))?.open"), true, "RCPT-361 it opens the supplement's receipt in the thread");
});
