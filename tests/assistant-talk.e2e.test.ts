import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

async function shot(page: SendBrowser, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const dir = reviewEvidenceUrl("assistant-talk/");
  await mkdir(dir, { recursive: true });
  const image = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, page.sessionId);
  await writeFile(new URL(name + ".png", dir), Buffer.from(image.data, "base64"));
}

const helpers = `window.one = selector => document.querySelector(selector);
  window.shown = selector => !!one(selector)?.checkVisibility({ visibilityProperty: true });
  window.bounds = selector => one(selector).getBoundingClientRect();
  window.box = () => [".assistant-main", ".assistant-side", "[data-assistant-composer]"].flatMap(selector => {
    const { x, y, width, height } = bounds(selector); return [x, y, width, height];
  });
  window.capsule = "[data-assistant-island]";
  window.editor = one("[data-assistant-composer] textarea");`;
/** The input's edges and the words' edges, within a pixel. */
const aligned = `(() => { const column = one(".assistant-main"), style = getComputedStyle(column), box = column.getBoundingClientRect(), input = bounds(capsule);
  return Math.abs(box.left + parseFloat(style.paddingLeft) - input.left) < 1.5 && Math.abs(box.right - parseFloat(style.paddingRight) - input.right) < 1.5; })()`;
const started = "document.body.hasAttribute('data-assistant-start')";
const atFoot = "innerHeight - bounds(capsule).bottom < 30";
const send = "[data-assistant-composer] [data-composer-send]";

async function project(page: SendBrowser) {
  await page.navigate(() => page.command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, page.sessionId));
  await page.waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await page.evaluate(helpers);
}
async function maximize(page: SendBrowser) {
  if (!await page.evaluate("shown('[data-assistant-expand]')")) await page.click(".work-expand");
  await page.waitFor("shown('[data-assistant-expand]')");
  await page.click("[data-assistant-expand]");
}

test("WLN-41/42: one input greets in the middle, keeps its place until the first message is accepted, then reads along the words", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], { replyText: "小时候，我总爱盯着家里的落地扇。\n\n那个时候，一个下午好像怎么也过不完。" });
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  const old = await seedWork(page, "内测反馈复盘");
  await project(page);
  await page.waitFor("one('[data-work-line]')");
  await maximize(page);
  await waitFor(`${started} && shown('.talk-greeting') && !shown('.assistant-head')`);
  assert.equal(await evaluate("document.activeElement === editor"), true, "typing can begin at once");
  assert.equal(await evaluate("document.querySelectorAll('[data-assistant-composer] textarea').length"), 1);
  const middle = await evaluate<{ top: number; bottom: number; height: number }>("(() => { const { top, bottom } = bounds(capsule); return { top, bottom, height: innerHeight }; })()");
  assert.ok(middle.top > middle.height * .4 && middle.bottom < middle.height * .7, `the input stands in the middle: ${JSON.stringify(middle)}`);
  await shot(page, "new");
  // The greeting stays where it was while a draft grows below it.
  const greeting = await evaluate("bounds('.talk-greeting').top");
  await putInput(page, "第一行\n第二行\n第三行");
  assert.equal(await evaluate("bounds('.talk-greeting').top"), greeting);
  assert.equal(await evaluate(`${started} && shown('.talk-greeting')`), true);
  const requests = page.model!.requests.length;
  await putInput(page, "写一段三十秒的开场白");
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await click(send);
    const sent = await barrier.next();
    await waitFor("one('[data-assistant-thread]').innerText.includes('写一段三十秒的开场白')");
    assert.ok(await evaluate(`${started} && bounds(capsule).top === ${middle.top}`), "the input waits in the middle until the message is accepted");
    assert.equal(await evaluate("shown('.talk-greeting')"), false);
    await barrier.release(sent);
  } finally { await barrier.close(); }
  await waitFor(`!${started} && ${atFoot}`);
  await waitFor("one('[data-assistant-thread]').innerText.includes('落地扇')", 25_000);
  assert.equal(await evaluate("editor === one('[data-assistant-composer] textarea') && document.querySelectorAll('.mw-composer textarea:not([hidden])').length === 1"), true, "the same editor, and no second one");
  assert.equal(page.model!.requests.length, requests + 1);
  assert.ok(await evaluate(aligned));
  // A short draft is one row; more words raise it.
  const single = await evaluate<number>("one(capsule).offsetHeight");
  await putInput(page, "短消息");
  assert.equal(await evaluate("one(capsule).offsetHeight"), single);
  await putInput(page, "第一行\n第二行\n第三行");
  await waitFor(`one(capsule).offsetHeight > ${single + 40} && ${atFoot} && bounds('[data-assistant-thread]').bottom <= bounds(capsule).top`);
  await putInput(page, "");
  await shot(page, "chat");
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 640]] as const) {
    await page.setViewport(width, height, width < 700);
    await waitFor(`${aligned} && ${atFoot} && bounds(capsule).left >= 0 && bounds(capsule).right <= innerWidth`);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, `${width}px has no sideways scroll`);
    await shot(page, "chat-" + width);
  }
  await page.setViewport(1440, 900);
  // Either side opens and closes: the words and the input go together.
  for (const key of ["[data-assistant-info-toggle]", "[data-directory-toggle]", "[data-assistant-info-toggle]", "[data-directory-toggle]"]) {
    await click(key);
    await waitFor(aligned);
  }
  // An existing conversation is read, never greeted.
  await click(`.assistant-directory [data-work-id="${old}"]`);
  await waitFor(`one('[data-assistant-head]').dataset.about === '${old}' && !${started} && shown('[data-round]') && ${atFoot}`);
  await click(".conversation-tools button:first-child");
  await waitFor(`${started} && shown('.talk-greeting')`);
});

test("WLN-41: a suggestion only fills the draft, and leaves once there is one", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, []);
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await project(page);
  await evaluate(`document.addEventListener("molis:assistant-starters-request", event => queueMicrotask(() => document.dispatchEvent(new CustomEvent("molis:assistant-starters", { detail: { request_id: event.detail.request_id, items: [] } }))))`);
  await evaluate(`(() => { const pane = one("[data-tab-panes] .tab-pane:not([hidden]) [data-tab-pane]") ?? one("[data-plugin-stage]");
    pane.dataset.assistantContext = JSON.stringify({ plugin_id: "sample", surface: "sample", object: { kind: "sample", id: "one", title: "访谈摘录" } }); })()`);
  await maximize(page);
  await waitFor(started);
  if (!await evaluate("shown('.talk-offers button')")) { t.diagnostic("this page offers nothing to begin with"); return; }
  await click(".talk-offers button");
  await waitFor("editor.value.length > 0 && !shown('.talk-offers')");
  assert.equal(await evaluate(started), true);
  assert.equal(page.model!.requests.length, 0);
  await putInput(page, "");
  await waitFor("shown('.talk-offers button')");
});

test("WLN-44: with no usable model the words stay in the input with the reason beside them, and nothing sends itself", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, false, []);
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await project(page);
  await maximize(page);
  await waitFor(started);
  await evaluate("window.posts = []; const real = fetch; window.fetch = (input, init) => { if (String(input?.url ?? input).endsWith('/api/assistant/send')) posts.push(init?.body); return real(input, init); }");
  await putInput(page, "你好");
  await evaluate(`(() => { const data = new DataTransfer(); data.items.add(new File(["附件正文"], "核对.txt", { type: "text/plain" })); editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data })); })()`);
  await waitFor("one('[data-assistant-composer] .mw-upload:not(.is-reading)')?.textContent.includes('核对.txt')");
  await click(send);
  await waitFor("shown('.talk-unsent a[href]')");
  const kept = "editor.value === '你好' && one('[data-assistant-composer] .mw-upload')?.textContent.includes('核对.txt')";
  assert.ok(await evaluate(kept), "the words and the file are still in the input");
  assert.ok(await evaluate(`${started} && !one('.assistant-problem')`), "said once, beside the input");
  assert.equal(await evaluate("one('.talk-unsent a[href]').getAttribute('href')"), "/settings/models");
  assert.ok(await evaluate("Math.abs(bounds('.talk-unsent').top - bounds(capsule).bottom) < 24"));
  assert.equal(await evaluate("shown('.talk-unsent [data-molis-call-id]')"), false);
  await click(".talk-unsent__key");
  await waitFor("shown('.talk-unsent [data-molis-call-id]')");
  await shot(page, "unsent");
  // The floating sheet says it in the thread, as it always has. Maximizing brings it back to the input.
  await click(".assistant-workspace-tab");
  await waitFor(`shown('.assistant-problem') && !one('.talk-unsent') && ${kept}`);
  await maximize(page);
  await waitFor(`shown('.talk-unsent') && !one('.assistant-problem') && ${kept}`);
  // A model becoming available clears the reason and leaves sending to the person.
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:model-ready'))");
  await waitFor("!shown('.talk-unsent')");
  assert.ok(await evaluate(kept));
  assert.equal(await evaluate("posts.length"), 1);
  // A refusal that arrives late does not touch what was written since.
  const barrier = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await click(send);
    const sent = await barrier.next();
    await putInput(page, "后来写的一句");
    await barrier.release(sent);
    await waitFor("shown('.talk-unsent a[href]')");
    assert.equal(await evaluate("editor.value"), "后来写的一句");
    assert.equal(await evaluate("posts.length"), 2);
  } finally { await barrier.close(); }
});

test("WLN-43: the column opens by itself only for a conversation that came with tasks, and stays as the person left it", { timeout: 90_000 }, async t => {
  const page = await replayWork(t, "project");
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  await evaluate(helpers);
  const board = (tasks: string[]) => evaluate(`(() => { const session_id = sample.work.session_id, run_id = sample.rounds.at(-1).run_id;
    emitFrame({ type: "board", board: { type: "view", view: { session_id, version: Date.now(), tasks: ${JSON.stringify(tasks)}.map((title, at) => ({ id: "task-" + at, title, state: at ? "running" : "waiting", generation: 1, title_from: "ai",
      holder: { kind: "session", relation: "self", session_id }, attempt: { session_id, run_id, commands: [], checkpoints: [] } })) } } }); })()`);
  await board(["确认下周排期", "整理改进建议"]);
  await waitFor("shown('[data-task=task-0]')");
  const before = await evaluate("box()");
  await click("[data-assistant-expand]");
  await waitFor(`shown('.assistant-side [data-task=task-0]') && ${aligned} && bounds(capsule).right < bounds('.assistant-side').left`);
  await shot(page, "tasks");
  await click("[data-assistant-info-toggle]");
  await waitFor(`!shown('.assistant-side') && ${aligned}`);
  await board(["确认下周排期", "整理改进建议", "约下一轮访谈"]);
  await waitFor("one('[data-task=task-2]')");
  assert.equal(await evaluate("shown('.assistant-side')"), false, "news of the tasks does not open what the person closed");
  await click("[data-assistant-retract]");
  await waitFor("shown('[data-assistant-expand]')");
  await board(["确认下周排期", "整理改进建议"]);
  await waitFor("!one('[data-task=task-2]')");
  assert.deepEqual(await evaluate("box()"), before, "the floating sheet comes back exactly as it was");
  await click("[data-assistant-expand]");
  await waitFor("shown('[data-assistant-retract]')");
  assert.equal(await evaluate("shown('.assistant-side')"), false, "their choice holds for this conversation");
});

test("WLN-45: in the space page, maximizing and restoring leave the floating sheet, the draft and the focus as they were", { timeout: 90_000 }, async t => {
  const page = await sendBrowser(t, true, [], { replyText: "收到。" });
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  const work = await seedWork(page, "访谈准备", "personal");
  await page.reloadPage();
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  await openWork(page, work);
  await evaluate(helpers);
  await waitFor("shown('[data-round]') && shown('[data-assistant-expand]')");
  await putInput(page, "没写完的一句");
  await waitWork(page, work, view => view.work.draft === "没写完的一句");
  const styles = `[...[".assistant-main", ".assistant-thread", ".assistant-msg--user", "[data-assistant-composer] .mw-composer__box", ".arrival-bar", capsule]].map(selector => { const s = getComputedStyle(one(selector)); return [s.position, s.padding, s.borderRadius, s.fontSize, s.boxShadow, s.gridTemplateColumns].join("|"); })`;
  const before = await evaluate(`[box(), ${styles}]`);
  await click("[data-assistant-expand]");
  await waitFor(`shown('.assistant-directory') && ${atFoot} && ${aligned}`);
  await shot(page, "chooser");
  await click(".conversation-tools button:first-child");
  await waitFor(`${started} && shown('.talk-greeting')`);
  await shot(page, "chooser-new");
  await click(`.assistant-directory [data-work-id="${work}"]`);
  await waitFor(`!${started} && editor.value === '没写完的一句'`);
  await click("[data-assistant-composer] textarea");
  for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, page.sessionId);
  await waitFor("shown('[data-assistant-expand]') && document.activeElement === one('[data-assistant-expand]')");
  assert.deepEqual(await evaluate(`[box(), ${styles}]`), before);
  assert.equal(await evaluate("editor.value"), "没写完的一句");
  assert.equal((await readWork(page, work)).rounds.length, 1);
});
