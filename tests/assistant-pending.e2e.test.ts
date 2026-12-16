import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openWork, putInput, seedWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";

const chrome = sharedGoalChrome();
const field = "document.querySelector('[data-assistant-composer] textarea')";
const fileRows = "[data-assistant-composer] .mw-upload";
const send = "[data-assistant-composer] [data-composer-send]";
const check = "[data-assistant-composer] [data-composer-status-action=check]";
const restore = "[data-assistant-composer] [data-composer-status-action=restore]";
const idle = "!document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')";
const a = "汇总 A\n\n只算本周", b = "补充 B\n不要计入退款";
async function write(browser: SendBrowser, name: "A" | "B") {
  await putInput(browser, name === "A" ? a : b);
  await browser.evaluate(`(() => {
    const input = ${field}, data = new DataTransfer();
    input.focus(); input.setSelectionRange(1, 4, 'backward');
    data.items.add(new File(['${name} 的原文'], '${name}.txt', {type:'text/plain'}));
    input.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, clipboardData:data}));
  })()`);
  await browser.waitFor(`[...document.querySelectorAll('${fileRows}:not(.is-reading)')].some(row=>row.textContent.includes('${name}.txt'))`);
}

async function checkDraft(browser: SendBrowser, name: "A" | "B") {
  const text = name === "A" ? a : b;
  await browser.waitFor(`${field}.value === ${JSON.stringify(text)}`);
  assert.deepEqual(await browser.evaluate(`(() => {
    const input = ${field};
    return [input.selectionStart,input.selectionEnd,input.selectionDirection,[...document.querySelectorAll('${fileRows}')].map(row=>row.textContent.includes('${name}.txt'))];
  })()`), [1, 4, "backward", [true]], "each editor keeps only its own file and selection");
}

async function submitTwice(browser: SendBrowser) {
  assert.deepEqual(await browser.evaluate(`(() => {
    const button=document.querySelector('${send}');
    button.click(); button.click();
    const rows=[...document.querySelectorAll('.assistant-round[data-pending]')];
    window.pendingBubble=rows[0]?.querySelector('.assistant-msg--user');
    return [rows.length, window.pendingBubble?.textContent, rows[0]?.querySelector('[role=status]')?.checkVisibility(), ${field}.value, document.querySelectorAll('${fileRows}').length];
  })()`), [1, a, true, "", 0], "before any promise settles, one visible pending message and a new draft");
}

for (const stage of ["Request", "Response"]) test(`CUI-18: dropped ${stage} while editing, changing receivers and checking A with B selected`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const id = await seedWork(browser, "本周"), other = await seedWork(browser, "无关工作");
  await openWork(browser, id);
  const posts: AssistantSendInput[] = [];
  await browser.command("Network.enable", {}, browser.sessionId);
  const off = browser.on("Network.requestWillBeSent", event => {
    const req = event.request as { method: string; url: string; postData: string };
    if (req.method === "POST" && req.url.endsWith("/api/assistant/send")) posts.push(JSON.parse(req.postData));
  });
  const barrier = await sendBarrier(browser, [{ urlPattern: `*/api/assistant/works/${id}/draft`, requestStage: "Request" }, { urlPattern: "*/api/assistant/send", requestStage: stage }]);
  try {
    await write(browser, "A"); await submitTwice(browser);
    const save = await barrier.next();
    assert.equal(JSON.parse(save.request.postData!).draft, a);
    await write(browser, "B");
    await barrier.release(save);
    const pending = await barrier.next();
    assert.ok(pending.request.url.endsWith("/api/assistant/send"));
    const body: AssistantSendInput = JSON.parse(pending.request.postData!);
    assert.equal(body.text, a); assert.deepEqual(body.materials?.map(item => [item.title, item.text]), [["A.txt", "A 的原文"]]);
    await openWork(browser, other);
    const saving = await barrier.next();
    assert.equal(JSON.parse(saving.request.postData!).draft, b);
    await barrier.release(saving);
    assert.equal(await browser.evaluate(`document.querySelectorAll('${fileRows}, .assistant-round[data-pending]').length`), 0);
    await putInput(browser, "保留在另一处");
    await barrier.drop(pending);
    await barrier.close();
    assert.equal(await browser.evaluate(`${field}.value`), "保留在另一处");
    await openWork(browser, id);
    await browser.waitFor(`document.querySelector('${check}')`);
    await checkDraft(browser, "B");
    await browser.evaluate(`${field}.focus(); document.querySelector('${check}').click(); document.querySelector('${check}')?.click()`);
    await browser.waitFor(`${idle} && !document.querySelector('${check}')`);
    assert.equal(posts.length, 1);
    assert.equal(await browser.evaluate(`document.activeElement === ${field}`), true);
    await checkDraft(browser, "B");
    if (stage === "Request") {
      assert.equal(await browser.evaluate("document.querySelectorAll('.assistant-round[data-pending]').length"), 0);
      await browser.click(restore); await checkDraft(browser, "A");
      await browser.click(send); await browser.waitFor(idle);
      assert.equal(posts.length, 2);
      assert.equal(posts[1]!.request_id, body.request_id);
      assert.equal(posts[1]!.submission_id, body.submission_id);
      await browser.click(restore); await checkDraft(browser, "B");
    }
    const view = await waitWork(browser, id, v => v.work.state === "completed" && v.work.draft === b && v.rounds.length === 2);
    assert.equal(view.rounds[1]!.text, a);
    assert.equal(view.rounds[1]!.submission_id, body.submission_id);
    assert.deepEqual(view.rounds[1]!.materials.map(item => item.title), ["A.txt"]);
    assert.equal(browser.model!.requests.length, 3);
    assert.equal(await browser.evaluate(`[...document.querySelectorAll('.assistant-msg--user')].filter(row=>row.textContent.includes(${JSON.stringify(a)})).length`), 1);
  } finally { off(); await barrier.close(); }
});

test("CUI-18: the first receipt adopts the pending bubble and the next draft in place", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await write(browser, "A"); await submitTwice(browser);
    const post = await barrier.next();
    await write(browser, "B");
    await barrier.release(post);
    await browser.waitFor(`${CURRENT_WORK} && ${idle} && !document.querySelector('.assistant-round[data-pending]')`);
    await checkDraft(browser, "B");
    assert.equal(await browser.evaluate(`document.activeElement === ${field}`), true);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    const view = await waitWork(browser, id, v => v.work.state === "completed" && v.work.draft === b);
    assert.equal(view.rounds.length, 1);
    assert.equal(view.rounds[0]!.submission_id, JSON.parse(post.request.postData!).submission_id);
    assert.equal(await browser.evaluate("document.querySelector('.assistant-msg--user') === window.pendingBubble"), true);
  } finally { await barrier.close(); }
});

test("CUI-18: a refresh restores the check for A and never posts or clears B", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const id = await seedWork(browser, "未核对的回执");
  await openWork(browser, id);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await write(browser, "A"); await submitTwice(browser);
    const request = await barrier.next();
    const body: AssistantSendInput = JSON.parse(request.request.postData!);
    await putInput(browser, b);
    await waitWork(browser, id, v => v.work.draft === b);
    await barrier.drop(request);
    await browser.waitFor(`document.querySelector('${check}')`);
    await barrier.close();
    await browser.reloadPage(); await openWork(browser, id);
    const notice = "[data-assistant-composer] [data-composer-notice]";
    await browser.waitFor(`document.querySelector('${notice}') && ${field}.value === ${JSON.stringify(b)}`);
    const requests: string[] = [];
    await browser.command("Network.enable", {}, browser.sessionId);
    const off = browser.on("Network.requestWillBeSent", event => {
      const req = event.request as { method: string; url: string };
      if (req.url.includes("/api/assistant/requests/") || req.url.endsWith("/api/assistant/send")) requests.push(req.method + " " + new URL(req.url).pathname);
    });
    try {
      await browser.evaluate(`(() => { const next = document.querySelector('${notice}'); next.click(); next.click(); })()`);
      await browser.waitFor("!document.querySelector('[data-assistant-composer] .mw-composer__notice')");
      assert.deepEqual(requests, ["GET /projects/" + browser.projectId + "/api/assistant/requests/" + body.request_id]);
      assert.equal(await browser.evaluate(`${field}.value`), b);
      const view = await waitWork(browser, id, v => v.work.state === "completed");
      assert.deepEqual(view.rounds.map(round => round.text), ["未核对的回执", a]);
      assert.equal(view.work.draft, b);
      assert.equal(browser.model!.requests.length, 2);
    } finally { off(); }
  } finally { await barrier.close(); }
});

test("CUI-18: a page selection is retained only by its originating draft", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const first = await seedWork(browser, "同项目甲"), second = await seedWork(browser, "同项目乙");
  const context = "document.querySelector('[data-assistant-context-strip]:not([hidden])')?.textContent";
  await openWork(browser, first);
  await putInput(browser, "汇总这份表", "只有甲能看见的材料");
  await browser.waitFor(`${context}?.includes('只有甲能看见的材料')`);
  await openWork(browser, second);
  await putInput(browser, "请看这份表", "乙的材料");
  await browser.waitFor(`${context}?.includes('乙的材料')`);
  assert.doesNotMatch(await browser.evaluate<string>(context), /只有甲能看见的材料/);
  await browser.click(send);
  const result = await waitWork(browser, second, view => view.rounds.length === 2 && view.work.state === "completed");
  assert.deepEqual(result.rounds[1]!.materials.map(item => item.title), ["乙的材料"]);
  const prompt = JSON.stringify(browser.model!.requests.at(-1));
  assert.match(prompt, /乙的材料的正文/);
  assert.doesNotMatch(prompt, /只有甲能看见的材料/);
  await openWork(browser, first);
  await browser.waitFor(`${field}.value === '汇总这份表' && ${context}?.includes('只有甲能看见的材料')`);
  assert.doesNotMatch(await browser.evaluate<string>(context), /乙的材料/);
});

for (const edited of [false, true]) test(`CUI-18: a confirmed opening after reload clears only its exact edit (retyped: ${edited})`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome);
  if (!browser) return;
  const { waitFor, evaluate } = browser;
  let barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(browser, a);
    await browser.click(send);
    const response = await barrier.next();
    assert.equal(response.responseStatusCode, 200);
    await barrier.drop(response);
    await waitFor(`document.querySelector('${check}')`);
    await barrier.close();
    await browser.reloadPage();
    const notice = "[data-assistant-composer] [data-composer-notice]";
    await waitFor(`document.querySelector('${notice}') && ${field}.value === ${JSON.stringify(a)}`);
    barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/requests/*", requestStage: "Response" }]);
    await browser.click(notice);
    const asked = await barrier.next();
    if (edited) {
      await putInput(browser, "");
      await putInput(browser, a);
      await evaluate(`${field}.focus(); ${field}.setSelectionRange(1, 4)`);
    }
    await barrier.release(asked);
    await waitFor("!document.querySelector('[data-assistant-composer] .mw-composer__notice')");
    if (edited) {
      assert.deepEqual(await evaluate(`[${field}.value, document.activeElement === ${field}, ${field}.selectionStart, ${field}.selectionEnd]`), [a, true, 1, 4]);
      await evaluate("document.dispatchEvent(new CustomEvent('molis-work:draft-flush'))");
      await browser.reloadPage();
      await waitFor(`${field}?.value === ${JSON.stringify(a)}`);
    } else {
      await waitFor(`${CURRENT_WORK} && ${field}.value === ''`);
      assert.equal(await evaluate(`document.querySelector('${send}').disabled`), true);
      const id = await evaluate<string>(CURRENT_WORK);
      const view = await waitWork(browser, id, v => v.work.state === "completed");
      assert.deepEqual(view.rounds.map(round => round.text), [a]);
    }
    assert.equal(browser.model!.requests.length, 1);
  } finally { await barrier.close(); }
});
