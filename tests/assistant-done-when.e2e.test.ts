import assert from "node:assert/strict";
import test from "node:test";
import { assistantReviewHtml } from "@molis-ai/molis-work-app-workbench";
import { aimAt, openWork, readWork, seedWork, sendBrowser } from "./fixtures/assistant-send-journey.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { pageText } from "./fixtures/page-text.js";

/** The conversation in front with a board of its own, and what the page sends on its own way: a send and what it is told of a card are kept from the Host. */
const SETUP = `(() => {
  const session_id = sample.work.session_id, run_id = sample.rounds.at(-1).run_id, self = { kind: "session", relation: "self", session_id };
  window.one = selector => document.querySelector(selector);
  window.steps = (...states) => states.map((state, at) => ({ id: "s" + at, title: "第 " + (at + 1) + " 步", state, generation: 1, title_from: "ai", holder: self, attempt: { session_id, run_id } }));
  window.board = (version, tasks, doneWhen) => emitFrame({ type: "board", board: { type: "view", view: { session_id, version, tasks, ...(doneWhen ? { done_when: doneWhen } : {}) } } });
  window.sent = []; const through = molisWorkUiTransport;
  window.answers = {};
  window.molisWorkUiTransport = (input, init) => {
    const path = new URL(input, location.href).pathname, key = Object.keys(answers).find(end => path.endsWith(end));
    if (!key) return through(input, init);
    sent.push([path.split("/").slice(-2).join("/"), JSON.parse(init.body)]);
    return Promise.resolve(new Response(JSON.stringify(answers[key]), { headers: { "content-type": "application/json" } }));
  };
})()`;

test("完成条件: written in 信息 it is kept, a look is asked for only when every step was over, the board leads back to it, and a new conversation takes it with its first message", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t, "project");
  if (!browser) return;
  const { evaluate, waitFor, click, setViewport, command, sessionId, workId } = browser;
  await evaluate(SETUP);
  await setViewport(1440, 860);
  const field = "#info-done-when-words", type = async (text: string) => { await evaluate(`one("${field}").focus(); one("${field}").select()`); await command("Input.insertText", { text }, sessionId); };
  await evaluate(`answers["/api/assistant/send"] = { work: sample.work, outcome: "started" }; board(1, steps("done", "running"))`);
  await click('[data-record-tab="info"]');
  await waitFor(`one("${field}").checkVisibility()`);
  assert.equal(await evaluate(`one("${field}").placeholder`), "说明达到什么标准算完成（可选）");
  await type("两页都改好\n按钮是蓝色的");
  await evaluate(`one("${field}").blur()`);
  const kept = async (words: string) => { for (let i = 0; i < 100; i++) { if ((await readWork(browser, workId)).done_when === words) return; await new Promise(resolve => setTimeout(resolve, 50)); } assert.fail(`not kept: ${words}`); };
  await kept("两页都改好\n按钮是蓝色的");
  assert.equal(await evaluate("sent.length"), 0, "with a step still open nothing is started");
  // The page asks for a check of this finished round only. The person did not press 接着做.
  await evaluate(`sample.done_when = "两页都改好\\n按钮是蓝色的"; snapshot(); board(2, steps("done", "failed"))`);
  await waitFor(`one("${field}").value.includes("蓝色")`);
  await type("两页都改好");
  await evaluate(`one("${field}").blur()`);
  await kept("两页都改好");
  await waitFor("sent.length === 1");
  const run = await evaluate("sample.rounds.at(-1).run_id");
  assert.deepEqual(await evaluate(`[sent[0][0], sent[0][1].written_by, sent[0][1].work_id, sent[0][1].goes_on_run,
    sent[0][1].only_if_last, "board_go_on" in sent[0][1]]`), ["assistant/send", "page", workId, run, true, false]);
  // Left as it was, nothing is kept again.
  await evaluate(`sample.done_when = "两页都改好"; snapshot(); one("${field}").focus(); one("${field}").blur()`);
  // On the board: how far it is, and the way back to the words.
  await evaluate(`board(3, steps("done", "done", "skipped"), { description: "两页都改好", state: "met", done: 2, total: 2, open: [], stopped: 1 })`);
  await click('[data-record-tab="tasks"]');
  await waitFor(`one("[data-board-done-when]")?.checkVisibility()`);
  assert.match(await evaluate<string>("one('[data-board-done-when]').innerText"), /完成条件\s*2\/2\s*两页都改好\s*已达成（不含你手动停止的 1 项）/u);
  await evaluate(`board(4, steps("done", "running"), { description: "两页都改好", state: "stalled", done: 1, total: 2, open: ["s1"], stopped: 0 })`);
  await waitFor("one('[data-board-done-when]').innerText.includes('在「第 2 步」处连续三次没有进展')");
  for (const width of [1440, 390]) {
    await setViewport(width, 780);
    if (width === 390) { await waitFor("one('.mw-task-glance')?.offsetWidth"); await click(".mw-task-glance"); await waitFor("one('[data-board-done-when]')?.checkVisibility()"); }
    await click("[data-board-done-when]");
    await waitFor(`document.activeElement === one("${field}") && one("${field}").checkVisibility() && one("${field}").getBoundingClientRect().right <= innerWidth`);
  }
  assert.equal(await evaluate("sent.length"), 1);
  // A new conversation has the line too, empty, and what is written there goes with its first message.
  await setViewport(1440, 860);
  await evaluate(`one("[data-assistant-new]").click()`);
  await waitFor(`one("${field}").checkVisibility() && one("${field}").value === ""`);
  await type("周报发出去");
  await evaluate(`one('[data-assistant-composer] textarea').focus()`);
  await command("Input.insertText", { text: "写周报" }, sessionId);
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor("sent.length === 2");
  assert.deepEqual(await evaluate("[sent[1][1].text, sent[1][1].done_when, sent[1][1].work_id]"), ["写周报", "周报发出去", null]);
});

test("完成条件: written while the first message is still on its way, it is the conversation's that message begins", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { evaluate, waitFor, setViewport, command, sessionId } = browser, field = "document.querySelector('#info-done-when-words')";
  await setViewport(1440, 900);
  await openWork(browser, await seedWork(browser, "第一条对话"));
  await evaluate("document.querySelector('[data-assistant-new]').click()");
  await evaluate(`${field}.checkVisibility() || document.querySelector("[data-assistant-side-toggle]").click()`);
  await waitFor(`${field}.checkVisibility()`);
  // Held until the words are written, then sent for real.
  await evaluate(`(() => { const through = window.molisWorkUiTransport; window.held = new Promise(resolve => { window.letGo = resolve; }); window.leaving = 0; window.kept = [];
    window.molisWorkUiTransport = (input, init) => { const path = new URL(input, location.href).pathname; if (path.endsWith("/done-when")) kept.push(path.split("/").at(-2));
      if (!path.endsWith("/api/assistant/send")) return through?.(input, init); leaving++; return held.then(() => through?.(input, init) ?? fetch(input, init)); }; })()`);
  await evaluate("document.querySelector('[data-assistant-composer] textarea').focus()");
  await command("Input.insertText", { text: "写周报" }, sessionId);
  await evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
  await waitFor("leaving === 1");
  await evaluate(`${field}.focus()`);
  await command("Input.insertText", { text: "周报发出去" }, sessionId);
  await evaluate("letGo()");
  await waitFor(`kept.length > 0 && ${field}.value === "周报发出去"`);
  await evaluate(`${field}.blur()`);
  const begun = await readWork(browser, await evaluate<string>("kept[0]"));
  assert.deepEqual([begun.done_when, begun.rounds[0]?.turns[0]?.text], ["周报发出去", "写周报"]);
});

test("完成条件: words belong to the conversation they were written for: left behind while its first message goes, they are not the next one's, and a page's own request leaves the draft's alone", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { evaluate, waitFor, click, setViewport, command, sessionId } = browser, field = "document.querySelector('#info-done-when-words')", box = "document.querySelector('[data-assistant-composer] textarea')";
  const type = async (into: string, text: string) => { await evaluate(`${into}.focus(); ${into}.select()`); await command("Input.insertText", { text }, sessionId); };
  await setViewport(1440, 900);
  const other = await seedWork(browser, "另一条对话");
  await openWork(browser, other);
  const fresh = async () => { await evaluate("document.querySelector('[data-assistant-new]').click()"); await evaluate(`${field}.checkVisibility() || document.querySelector("[data-assistant-side-toggle]").click()`); await waitFor(`${field}.checkVisibility()`); };
  await fresh();
  // The first message is held; everything else goes through.
  await evaluate(`(() => { const through = window.molisWorkUiTransport; window.sends = []; window.gate = Promise.resolve(); window.hold = () => { gate = new Promise(resolve => { window.letGo = resolve; }); };
    window.molisWorkUiTransport = (input, init) => { if (!new URL(input, location.href).pathname.endsWith("/api/assistant/send")) return through?.(input, init);
      const sent = { body: JSON.parse(init.body) }; sends.push(sent); return gate.then(() => through?.(input, init) ?? fetch(input, init)).then(async answer => { sent.work = (await answer.clone().json()).work?.work_id; return answer; }); }; })()`);
  await type(field, "甲要三个数字");
  await type(box, "写甲");
  await evaluate("hold(); document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
  await waitFor("sends.length === 1");
  await type(field, "甲要四个数字");
  // Gone to another conversation, and on to a new one, before the answer is there.
  await openWork(browser, other);
  await fresh();
  await waitFor(`${field}.value === ""`);
  await evaluate("letGo(); gate = Promise.resolve()");
  await waitFor("sends[0].work");
  const keptOf = async (at: number, words: string) => { const id = await evaluate<string>(`sends[${at}].work`); for (let i = 0; i < 100 && (await readWork(browser, id)).done_when !== words; i++) await new Promise(resolve => setTimeout(resolve, 50)); return (await readWork(browser, id)).done_when; };
  assert.equal(await keptOf(0, "甲要四个数字"), "甲要四个数字", "with what was typed while it was on its way");
  await fresh();
  await waitFor(`${field}.value === ""`);
  // Something a page asks for begins a conversation of its own: the draft here keeps its words.
  await type(field, "乙要两页");
  await type(box, "写乙");
  await evaluate(`(() => { const key = document.createElement("button"); key.dataset.pageAsks = ""; key.textContent = "让助理看"; key.style.cssText = "position:fixed;left:2px;top:2px;z-index:99999";
    key.onclick = () => window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: { message_id: "m-1", purpose: "delegate", source: { surface: "todo", title: "待办" }, text: "整理本周的待办" } })); document.body.append(key); })()`);
  await click("[data-page-asks]");
  await waitFor("sends[1]?.work");
  assert.equal(await keptOf(1, ""), "");
  await fresh();
  await waitFor(`${field}.value === "乙要两页"`);
});

test("完成条件: a first message that is refused after the person went to another space leaves its words where they were typed", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { evaluate, waitFor, setViewport, command, sessionId, projectId } = browser, field = "document.querySelector('#info-done-when-words')", box = "document.querySelector('[data-assistant-composer] textarea')";
  const type = async (into: string, text: string) => { await evaluate(`${into}.focus(); ${into}.select()`); await command("Input.insertText", { text }, sessionId); };
  const shown = async (words: string) => { await evaluate(`${field}.checkVisibility() || document.querySelector("[data-assistant-side-toggle]").click()`); await waitFor(`${field}.checkVisibility() && ${field}.value === ${JSON.stringify(words)}`); };
  await setViewport(1440, 900);
  await openWork(browser, await seedWork(browser, "另一条对话"));
  await evaluate("document.querySelector('[data-assistant-new]').click()");
  await shown("");
  // Held, then refused by the Host itself: it is asked with a name for the message that it does not take.
  await evaluate(`(() => { const through = window.molisWorkUiTransport; window.leaving = 0; window.refused = 0; const held = new Promise(resolve => { window.letGo = resolve; });
    window.molisWorkUiTransport = (input, init) => { if (!new URL(input, location.href).pathname.endsWith("/api/assistant/send")) return through?.(input, init);
      leaving++; return held.then(() => fetch(input, { ...init, body: JSON.stringify({ ...JSON.parse(init.body), submission_id: "x" }) })).then(answer => { if (!answer.ok) refused++; return answer; }); }; })()`);
  await type(field, "甲要三个数字");
  await type(box, "写甲");
  await evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
  await waitFor("leaving === 1");
  await aimAt(browser, "personal");
  await shown("");
  await evaluate("letGo()");
  await waitFor("refused === 1");
  await evaluate("document.querySelector('[data-assistant-new]').click()");
  await shown("");
  await aimAt(browser, projectId!);
  await shown("甲要三个数字");
});

test("完成条件: going to another conversation by the keyboard, with the field never left, keeps what was typed for the one it was typed in", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { evaluate, waitFor, setViewport, command, sessionId } = browser, field = "document.querySelector('#info-done-when-words')";
  await setViewport(1440, 900);
  const first = await seedWork(browser, "第一条对话"), second = await seedWork(browser, "第二条对话");
  await openWork(browser, first);
  await evaluate("document.querySelector('[data-assistant-expand]').click()");
  await waitFor("document.body.hasAttribute('data-assistant-max')");
  await evaluate("[...document.querySelectorAll('a,button')].find(row => row.textContent.includes('第二条对话') && row.checkVisibility()).click()");
  await waitFor("document.querySelector('[data-assistant-thread]').innerText.includes('第二条对话')");
  await evaluate(`${field}.checkVisibility() || document.querySelector("[data-assistant-side-toggle]").click()`);
  await waitFor(`${field}.checkVisibility()`);
  await evaluate(`${field}.focus()`);
  await command("Input.insertText", { text: "写了一半" }, sessionId);
  // Only a Mac's key for going back works from inside a field; elsewhere another page brings the first one to the front.
  if (process.platform === "darwin") await command("Input.dispatchKeyEvent", { type: "keyDown", key: "[", code: "BracketLeft", modifiers: 4, windowsVirtualKeyCode: 219 }, sessionId);
  else await openWork(browser, first);
  await waitFor("document.querySelector('[data-assistant-thread]').innerText.includes('第一条对话')");
  await waitFor(`${field}.value === ""`);
  for (let i = 0; i < 100 && !(await readWork(browser, second)).done_when; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual([(await readWork(browser, second)).done_when, (await readWork(browser, first)).done_when], ["写了一半", ""]);
});

test("完成条件: words that could not be kept stand in the field again as the person comes back, and are kept then", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { evaluate, waitFor, setViewport, command, sessionId } = browser, field = "document.querySelector('#info-done-when-words')";
  await setViewport(1440, 900);
  const first = await seedWork(browser, "第一条对话"), second = await seedWork(browser, "第二条对话");
  await openWork(browser, first);
  await evaluate(`${field}.checkVisibility() || document.querySelector("[data-assistant-side-toggle]").click()`);
  await waitFor(`${field}.checkVisibility()`);
  await evaluate(`(() => { const reach = window.molisWorkUiTransport ?? fetch; window.refused = 0; window.down = true;
    window.molisWorkUiTransport = (input, init) => window.down && new URL(input, location.href).pathname.endsWith("/done-when") ? (window.refused++, Promise.reject(new TypeError("offline"))) : reach(input, init); })()`);
  await evaluate(`${field}.focus()`);
  await command("Input.insertText", { text: "按钮是蓝色的" }, sessionId);
  await evaluate(`${field}.blur()`);
  await waitFor("window.refused === 1");
  await openWork(browser, second);
  await waitFor(`window.refused === 2 && ${field}.value === ""`);
  await evaluate("window.down = false");
  await openWork(browser, first);
  await waitFor(`${field}.value === "按钮是蓝色的"`);
  for (let i = 0; i < 100 && !(await readWork(browser, first)).done_when; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual([(await readWork(browser, first)).done_when, (await readWork(browser, second)).done_when], ["按钮是蓝色的", ""]);
});

test("「后面不用问了」 on the card that asks before a step is the third answer, also by its number, and is taken back from the word that says so", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t, "project");
  if (!browser) return;
  const { evaluate, waitFor, click, command, sessionId } = browser;
  const review = { review_id: "step:1", version: "v1", kind: "step-continuation", summary: "写成周报", fields: [{ label: "", value: "收集数据" }], decisions: { approve: { available: true }, reject: { available: true }, keep: ["conversation"] } };
  const html = assistantReviewHtml(review as never, pageText("zh"));
  await evaluate(SETUP);
  await evaluate(`(() => {
    const review = { ...${JSON.stringify(review)}, run_id: sample.rounds.at(-1).run_id, html: ${JSON.stringify(html)} };
    answers["/reviews/step%3A1"] = { ...sample, ask_each_step: false, reviews: [] }; answers["/ask-each-step"] = { ...sample, ask_each_step: true, reviews: [] };
    sample.work.state = "waiting-review"; sample.ask_each_step = true; sample.reviews = [review]; snapshot();
  })()`);
  await waitFor("document.querySelectorAll('[data-review] [data-assistant-decision]').length === 3");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-review] [data-assistant-decision]')].map(button => button.innerText)"), ["继续执行", "暂不执行", "后续步骤不再逐一确认"]);
  await evaluate("one('[data-review]').focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "3", code: "Digit3", windowsVirtualKeyCode: 51 }, sessionId);
  await waitFor("sent.length === 1");
  assert.deepEqual(await evaluate("sent[0][1]"), { decision: "approve", version: "v1", remember: "conversation" });
  await waitFor("document.body.innerText.includes('当前对话已关闭每步确认')");
  await evaluate("[...document.querySelectorAll('button')].find(button => button.innerText.trim() === '撤销' && button.checkVisibility()).setAttribute('data-test-undo', '')");
  await click("[data-test-undo]");
  await waitFor("sent.length === 2");
  assert.deepEqual(await evaluate("sent[1]"), [await evaluate("sample.work.work_id") + "/ask-each-step", { on: true }]);
});
