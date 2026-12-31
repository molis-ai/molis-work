import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { openGlobalSearch } from "./fixtures/workbench-bar.js";
import { pageText } from "./fixtures/page-text.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";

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

for (const fault of ["Request", "Response", "truncated JSON", "missing receipt", "missing submission", "damaged conflict", "empty error object"] as const) test(`CUI-18: dropped ${fault} while editing, changing receivers and checking A with B selected`, { timeout: 90_000 }, async t => {
  const stage = fault === "Request" ? "Request" : "Response";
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
    // A's response can arrive after the editor has already started saving B.
    // Hold both independently, including the write triggered by switching away.
    const first = await barrier.next();
    const earlySave = first.request.url.endsWith("/draft") ? first : undefined;
    const pending = earlySave ? await barrier.next() : first;
    assert.ok(pending.request.url.endsWith("/api/assistant/send"));
    assert.equal(pending.responseStatusCode !== undefined, stage === "Response");
    const body: AssistantSendInput = JSON.parse(pending.request.postData!);
    assert.equal(body.text, a); assert.deepEqual(body.materials?.map(item => [item.title, item.text]), [["A.txt", "A 的原文"]]);
    await openWork(browser, other);
    const saving = earlySave ?? await barrier.next();
    assert.ok(saving.request.url.endsWith(`/works/${id}/draft`));
    assert.equal(JSON.parse(saving.request.postData!).draft, b);
    await barrier.release(saving);
    assert.equal(await browser.evaluate(`document.querySelectorAll('${fileRows}, .assistant-round[data-pending]').length`), 0);
    await putInput(browser, "保留在另一处");
    if (fault === "Request" || fault === "Response") await barrier.drop(pending);
    else {
      assert.equal(pending.responseStatusCode, 200, "the Host actually accepted A");
      const [responseCode, damaged] = ({
        "truncated JSON": [200, '{"work":'],
        "missing receipt": [200, ""],
        "missing submission": [200, JSON.stringify({ work: { work_id: id }, outcome: "started" })],
        "damaged conflict": [409, '{"code":'],
        "empty error object": [409, "{}"],
      } as const)[fault];
      await browser.command("Fetch.fulfillRequest", { requestId: pending.requestId, responseCode,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(damaged).toString("base64") }, browser.sessionId);
    }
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
      const after = await readWork(browser, id);
      assert.equal(after.work.draft, "", "a restored, delivered A cannot come back on reload as an unsent draft");
      assert.ok(posts[1]!.draft_revision! > body.draft_revision!, "putting A back after B was a separate draft edit");
      assert.deepEqual(posts[1], { ...body, draft_revision: posts[1]!.draft_revision },
        "only the saved revision changes: keep the original destination, context, attachment identities and full request");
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

async function displacedDraft(t: TestContext, place: "a new conversation" | "a saved conversation") {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const id = place === "a saved conversation" ? await seedWork(browser, "本周") : null;
  const open = async () => { if (id) await openWork(browser, id); await browser.waitFor(`window.molisComposerProgram && ${field}?.hasAttribute("data-draft-kept")`); };
  await open();
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await putInput(browser, a); await browser.click(send);
    const post = await barrier.next();
    await putInput(browser, b);
    await browser.command("Fetch.fulfillRequest", { requestId: post.requestId, responseCode: 400,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify({ code: "assistant.invalid", error: "Refused" })).toString("base64") }, browser.sessionId);
    await browser.waitFor(`document.querySelector('${restore}')?.checkVisibility()`);
  } finally { await barrier.close(); }
  const reload = async () => { await browser.evaluate(flush); await browser.reloadPage(); await open(); await browser.waitFor(`document.querySelector('${restore}')?.checkVisibility()`); };
  await reload();
  assert.equal(await browser.evaluate(`${field}.value`), b);
  return { browser, id, reload };
}

for (const place of ["a new conversation", "a saved conversation"] as const) test(`a refused send displaced by newer words comes back exactly after a reload in ${place}`, { timeout: 90_000 }, async t => {
  const displaced = await displacedDraft(t, place); if (!displaced) return;
  const { browser, reload } = displaced;
  await browser.click(restore);
  assert.equal(await browser.evaluate(`${field}.value`), a, "the original words, exactly");
  await reload();
  assert.equal(await browser.evaluate(`${field}.value`), a, "taken back: these words are the draft now");
  await browser.click(send);
  await browser.waitFor(`${CURRENT_WORK} && ${idle} && ${field}.value === ""`);
  const view = await waitWork(browser, await browser.evaluate<string>(CURRENT_WORK), one => one.work.state === "completed" && one.rounds.at(-1)?.text === a);
  assert.deepEqual(view.work.held_drafts?.map(one => one.text), [b], "what was sent has left the store");
  await browser.click(restore);
  assert.equal(await browser.evaluate(`${field}.value`), b);
});

test("CUI-29: taking back a held message keeps its copy if that save and the next edit both fail", { timeout: 120_000 }, async t => {
  const displaced = await displacedDraft(t, "a saved conversation"); if (!displaced) return;
  const { browser, id } = displaced;
  assert.ok(id);
  const barrier = await sendBarrier(browser, [{ urlPattern: `*/api/assistant/works/${id}/draft`, requestStage: "Request" }]);
  const edited = a + "，别漏掉退货";
  try {
    await browser.click(restore);
    const first = await barrier.next();
    assert.equal(JSON.parse(first.request.postData!).draft, a);
    await putInput(browser, edited);
    await browser.evaluate(`void ${flush}`);
    await barrier.drop(first);
    const second = await barrier.next();
    assert.equal(JSON.parse(second.request.postData!).draft, edited);
    await barrier.drop(second);
    await browser.evaluate(flush);
    await browser.waitFor(`!${field}.hasAttribute("data-draft-kept")`);
    assert.equal(await browser.evaluate(`${field}.value`), edited);
  } finally { await barrier.close(); }
  await browser.reloadPage();
  await openWork(browser, id);
  const view = await readWork(browser, id);
  assert.equal(view.work.draft, b);
  assert.ok(view.work.held_drafts?.some(item => item.text === a), "the failed restore cannot delete the only durable copy");
  assert.equal(view.rounds.length, 1);
});

test("CUI-29: a draft that did not reach storage cannot look saved on return to the conversation", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!browser) return;
  const id = await seedWork(browser, "展位交接"), other = await seedWork(browser, "另一轮");
  await openWork(browser, id);
  const barrier = await sendBarrier(browser, [{ urlPattern: `*/api/assistant/works/${id}/draft`, requestStage: "Request" }]);
  const text = "还有一卷胶带";
  try {
    await putInput(browser, text);
    await barrier.drop(await barrier.next());
    await browser.waitFor(`!${field}.hasAttribute("data-draft-kept")`);
  } finally { await barrier.close(); }
  await openWork(browser, other);
  await browser.waitFor(`${field}.value === "" && ${field}.hasAttribute("data-draft-kept")`);
  await openWork(browser, id);
  await browser.waitFor(`${field}.value === ${JSON.stringify(text)}`);
  assert.equal((await readWork(browser, id)).work.draft, "");
  assert.equal(await browser.evaluate(`${field}.hasAttribute("data-draft-kept")`), false);
  await putInput(browser, text + "，别遗漏"); await browser.evaluate(flush);
  await browser.waitFor(`${field}.hasAttribute("data-draft-kept")`);
  assert.equal((await readWork(browser, id)).work.draft, text + "，别遗漏");
  assert.equal((await readWork(browser, other)).work.draft, "");
});

for (const start of ["open", "first send"] as const) test(`CUI-29: a work stream reconnect saves an interrupted draft while the browser stays online (${start})`, { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!browser) return;
  let id: string;
  if (start === "first send") {
    await browser.waitFor(`window.molisComposerProgram && ${field}?.hasAttribute("data-draft-kept")`);
    await putInput(browser, "核对展位"); await browser.click(send);
    await browser.waitFor(`${CURRENT_WORK} && ${idle} && ${field}.value === ""`);
    id = await browser.evaluate<string>(CURRENT_WORK);
    await waitWork(browser, id, one => one.work.state === "completed" && one.rounds.length === 1);
  } else {
    id = await seedWork(browser, "核对展位");
    await openWork(browser, id);
  }
  await putInput(browser, a); await browser.evaluate(flush);
  const before = await waitWork(browser, id, view => view.work.draft === a);
  const extra = a + "，再带一卷胶带";
  const interrupt = (socket: import("node:net").Socket) => { socket.destroy(); };
  browser.server.prependListener("connection", interrupt);
  try {
    browser.server.closeAllConnections();
    await putInput(browser, extra); await browser.evaluate(flush);
    await browser.waitFor(`!${field}.hasAttribute("data-draft-kept")`);
    assert.equal(await browser.evaluate("navigator.onLine"), true);
    assert.equal(await browser.evaluate(`${field}.value`), extra);
  } finally {
    browser.server.off("connection", interrupt);
  }
  await browser.waitFor(`${field}.hasAttribute("data-draft-kept")`, 25_000);
  const saved = await readWork(browser, id);
  assert.equal(saved.work.draft, extra);
  assert.equal(saved.work.draft_revision, before.work.draft_revision + 1);
  await browser.reloadPage(); await openWork(browser, id);
  await browser.waitFor(`${field}.value === ${JSON.stringify(extra)}`);
  const restored = await readWork(browser, id);
  assert.equal(restored.work.draft_revision, saved.work.draft_revision);
  assert.deepEqual(restored.rounds.map(row => row.run_id), before.rounds.map(row => row.run_id));
});

for (const retyped of [false, true]) test(`CUI-29: reconnect keeps the newer draft of another window (same words retyped: ${retyped})`, { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const id = await seedWork(browser, "核对明天的交接单");
  await openWork(browser, id);
  const network = (offline: boolean) => browser.command("Network.emulateNetworkConditions",
    { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, browser.sessionId);
  const interrupted = async (text: string) => {
    await network(true);
    await browser.waitFor("!navigator.onLine");
    await putInput(browser, text); await browser.evaluate(flush);
    await browser.waitFor(`!${field}.hasAttribute("data-draft-kept")`);
    assert.equal(await browser.evaluate(`${field}.value`), text);
  };
  await browser.command("Network.enable", {}, browser.sessionId);
  try {
    await putInput(browser, a); await browser.evaluate(flush);
    const before = await waitWork(browser, id, view => view.work.draft === a);
    await interrupted(b); await network(false);
    await browser.waitFor(`navigator.onLine && ${field}.hasAttribute("data-draft-kept")`);
    const restored = await readWork(browser, id);
    assert.equal(restored.work.draft, b);
    assert.equal(restored.work.draft_revision, before.work.draft_revision + 1);
    await browser.reloadPage(); await openWork(browser, id);
    await browser.waitFor(`${field}.value === ${JSON.stringify(b)}`);

    const second = await otherWindow(t, browser);
    await second.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: "${id}" } }))`);
    await second.wait(`${CURRENT_WORK} === "${id}" && ${field}.value === ${JSON.stringify(b)}`);
    await interrupted(a);
    const newer = retyped ? a : "以另一窗口刚保存的清单为准";
    const barrier = await sendBarrier(browser, [{ urlPattern: `*/api/assistant/works/${id}/draft`, requestStage: "Request" }]);
    try {
      await network(false);
      const retry = await barrier.next();
      if (retyped) {
        await second.evaluate(`(() => {
          const input = ${field}; input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        await second.evaluate(flush);
        await waitWork(browser, id, view => view.work.draft === "");
      }
      await second.evaluate(`(() => {
        const input = ${field}; input.value = ${JSON.stringify(newer)}; input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await second.evaluate(flush);
      const saved = await waitWork(browser, id, view => view.work.draft === newer);
      await barrier.release(retry); await browser.evaluate(flush);
      const final = await readWork(browser, id);
      assert.equal(final.work.draft, newer);
      assert.equal(final.work.draft_revision, saved.work.draft_revision);
      assert.equal(await browser.evaluate(`${field}.value`), a);
      assert.equal(await browser.evaluate(`${field}.hasAttribute("data-draft-kept")`), retyped);
      assert.equal(final.rounds.length, 1);
      assert.equal(browser.model!.requests.length, 1);
    } finally { await barrier.close(); }
    await browser.evaluate(`document.querySelector('${send}').click()`);
    const posted = await waitWork(browser, id, view => view.rounds.length === 2 && view.work.state === "completed");
    assert.equal(posted.rounds.at(-1)?.text, a);
    assert.equal(posted.work.draft, newer);
    assert.equal(posted.work.draft_revision, restored.work.draft_revision + (retyped ? 2 : 1));
    assert.equal(browser.model!.requests.length, 2);
  } finally { await network(false); }
});

for (const lost of [false, true]) test(`CUI-29: the following offline edit survives reconnection and reload (lost receipt: ${lost})`, { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const id = await seedWork(browser, "核对当天要发的单据");
  await openWork(browser, id);
  await browser.command("Network.enable", {}, browser.sessionId);
  const network = (offline: boolean) => browser.command("Network.emulateNetworkConditions",
    { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, browser.sessionId);
  try {
    const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
    try {
      await putInput(browser, a); await browser.evaluate(flush); await browser.click(send);
      const response = await barrier.next();
      await network(true); await browser.waitFor("!navigator.onLine");
      await putInput(browser, b); await browser.evaluate(flush);
      await browser.waitFor(`!${field}.hasAttribute("data-draft-kept")`);
      await network(false); await browser.waitFor("navigator.onLine");
      if (lost) {
        await barrier.drop(response);
        await browser.waitFor(`document.querySelector('${check}')`);
        await browser.evaluate(flush);
        await browser.click(check);
      } else await barrier.release(response);
      await browser.waitFor(`${idle} && ${field}.hasAttribute("data-draft-kept")`);
      const posted = await waitWork(browser, id, view => view.work.draft === b && view.work.state === "completed");
      assert.equal(posted.rounds.length, 2);
      assert.equal(posted.rounds.at(-1)?.text, a);
      assert.equal(browser.model!.requests.length, 2);
    } finally { await barrier.close(); }
    await browser.reloadPage(); await openWork(browser, id);
    await browser.waitFor(`${field}.value === ${JSON.stringify(b)}`);
  } finally { await network(false); }
});

test("CUI-18: a missing draft acknowledgement keeps the edit without claiming that Send is pending", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const id = await seedWork(browser, "等待草稿");
  await openWork(browser, id);
  const barrier = await sendBarrier(browser, [{ urlPattern: `*/api/assistant/works/${id}/draft`, requestStage: "Response" }]);
  try {
    await write(browser, "A");
    await submitTwice(browser);
    const draft = await barrier.next();
    assert.equal(draft.responseStatusCode, 200);
    await browser.command("Fetch.fulfillRequest", { requestId: draft.requestId, responseCode: 200, body: "" }, browser.sessionId);
    await barrier.close();
    await browser.waitFor(`${idle} && ${field}.value === ${JSON.stringify(a)}`);
    await checkDraft(browser, "A");
    assert.equal(await browser.evaluate(`!!document.querySelector('${check}')`), false);
    const status = await browser.evaluate<string>("document.querySelector('[data-assistant-composer]').innerText");
    assert.ok(status.includes(pageText("zh")("workbench.assistant-send.draft-unconfirmed")), status);
    assert.equal(browser.model!.requests.length, 1);
    await browser.click(send);
    const delivered = await waitWork(browser, id, view => view.rounds.length === 2 && view.work.state === "completed");
    assert.equal(delivered.rounds.at(-1)?.text, a);
    assert.equal(browser.model!.requests.length, 2);
  } finally { await barrier.close(); }
});

test("CUI-18: the first receipt adopts the pending bubble and the next draft in place", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome); if (!browser) return;
  const saves: string[] = [];
  await browser.command("Network.enable", {}, browser.sessionId);
  const off = browser.on("Network.requestWillBeSent", (event, session) => {
    const req = event.request as { method: string; url: string; postData: string };
    if (session === browser.sessionId && req.method === "POST" && req.url.includes("/api/assistant/works/") && req.url.endsWith("/draft")) {
      saves.push(JSON.parse(req.postData).draft);
    }
  });
  t.after(off);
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
    await browser.evaluate(`(async () => {
      const writes = [];
      document.dispatchEvent(new CustomEvent("molis-work:draft-flush", {detail: {waitUntil: pending => writes.push(pending)}}));
      await Promise.all(writes);
    })()`);
    assert.deepEqual(saves, [b], "the new conversation saves the transferred edit only once");
  } finally { await barrier.close(); }
});

const newWords = async (browser: SendBrowser, text: string) => {
  await browser.evaluate(`${field}.focus()`);
  await browser.command("Input.insertText", { text }, browser.sessionId);
};
async function projectPage(t: TestContext, model = true) {
  const browser = await sendBrowser(t, model, ["pages"], {}, chrome); if (!browser) return null;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor(`window.molisComposerProgram && ${field}?.hasAttribute("data-draft-kept")`);
  return browser;
}
const reopened = async (browser: SendBrowser, text: string) => {
  await browser.evaluate(flush); await browser.reloadPage();
  await browser.waitFor(`window.molisComposerProgram && ${field}?.value === ${JSON.stringify(text)}`);
};

test("CUI-18: a first message that was delivered is never offered again, and later words stay", { timeout: 90_000 }, async t => {
  const browser = await projectPage(t); if (!browser) return;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await newWords(browser, "first words"); await browser.click(send);
    const post = await barrier.next();
    await newWords(browser, "later words");
    await barrier.release(post);
  } finally { await barrier.close(); }
  await browser.waitFor(`${CURRENT_WORK} && ${idle} && !document.querySelector('.assistant-round[data-pending]')`);
  assert.equal(await browser.evaluate(`${field}.value`), "later words");
  const id = await browser.evaluate<string>(CURRENT_WORK);
  const view = await waitWork(browser, id, one => one.work.state === "completed" && one.work.draft === "later words");
  assert.deepEqual(view.rounds.map(one => one.text), ["first words"]);
  await reopened(browser, "later words");
  await browser.waitFor(`document.querySelector('[data-assistant-head]')?.dataset.about === '${id}' && document.querySelector('.assistant-round')`);
  assert.equal(await browser.evaluate(`!!document.querySelector('${restore}')`), false, "what arrived is not waiting to be sent");
  assert.deepEqual((await readWork(browser, id)).work.held_drafts ?? [], []);
});

const askFromSearch = async (browser: SendBrowser, words: string) => {
  const asked = "[data-global-search-ask]";
  await browser.evaluate(openGlobalSearch);
  await browser.waitFor("document.querySelector('[data-global-search-dialog]').open");
  await browser.evaluate(`(() => { const input = document.querySelector('[data-global-search]'); input.value = ${JSON.stringify(words)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await browser.waitFor(`document.querySelector('${asked}')`, 30_000);
  await browser.click(asked);
};
const newConversation = async (browser: SendBrowser, text: string) => {
  await browser.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await browser.waitFor(`document.querySelector('[data-assistant-head]')?.dataset.about === 'new' && ${field}.value === ${JSON.stringify(text)}`);
};

test("CUI-18: right after a question from the search founds a conversation the box is that conversation's", { timeout: 90_000 }, async t => {
  const browser = await projectPage(t); if (!browser) return;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }, { urlPattern: "*/api/assistant/works/work-*", requestStage: "Request" }]);
  const words = "xyzzy plugh";
  try {
    await newWords(browser, "not sent yet");
    await askFromSearch(browser, words);
    await barrier.release(await barrier.next());
    // The new conversation is still being read, and stays so until the barrier goes: Send must not take older words into it.
    await barrier.next();
    await browser.waitFor(`${field}.value === ""`, 3_000);
    await newWords(browser, "and one more thing");
  } finally { await barrier.close(); }
  await browser.waitFor(`${CURRENT_WORK} && ${idle}`);
  const id = await browser.evaluate<string>(CURRENT_WORK);
  await waitWork(browser, id, one => one.work.state === "completed" && one.rounds[0]?.text === words && one.work.draft === "and one more thing");
  await browser.waitFor(`${field}.value === "and one more thing"`);
  await newConversation(browser, "not sent yet");
});

test("CUI-18: a question from the search that was refused after founding its conversation is put back there, with the reason", { timeout: 90_000 }, async t => {
  const browser = await projectPage(t, false); if (!browser) return;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await newWords(browser, "not sent yet");
    await askFromSearch(browser, "xyzzy plugh");
    const post = await barrier.next();
    assert.equal(post.responseStatusCode, 503);
    // The same refusal without a way on that the send itself would show: only the one who asked can tell the reason.
    const { body, base64Encoded } = await browser.command<{ body: string; base64Encoded: boolean }>("Fetch.getResponseBody", { requestId: post.requestId }, browser.sessionId);
    const { details: { work } } = JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString() : body);
    await browser.command("Fetch.fulfillRequest", { requestId: post.requestId, responseCode: 409, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(JSON.stringify({ code: "assistant.stale", error: "原先的工作已变化", details: { work } })).toString("base64") }, browser.sessionId);
  } finally { await barrier.close(); }
  await browser.waitFor(`${CURRENT_WORK} && ${idle} && ${field}.value === "xyzzy plugh"`);
  await browser.waitFor("document.querySelector('.assistant-problem')?.innerText.includes('原先的工作已变化')");
  await newConversation(browser, "not sent yet");
});

for (const later of ["", "later words"]) test(`CUI-18: another window's new draft outlives a first message delivered here${later && ", whose later words stay its own"}`, { timeout: 120_000 }, async t => {
  const browser = await projectPage(t); if (!browser) return;
  const second = await otherWindow(t, browser), ready = `window.molisComposerProgram && ${field}?.hasAttribute("data-draft-kept")`;
  await second.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` });
  await second.wait(`location.pathname.startsWith("/projects/") && ${ready}`);
  await browser.command("Page.bringToFront", {}, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await newWords(browser, "first words"); await browser.click(send);
    const post = await barrier.next();
    if (later) { await newWords(browser, later); await browser.evaluate(flush); }
    await second.evaluate(`(() => { const input = ${field}; input.value = "B words"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await second.evaluate(flush);
    await browser.waitFor(`${field}.value === ${JSON.stringify(later)}`, 3_000);
    await barrier.release(post);
  } finally { await barrier.close(); }
  await browser.waitFor(`${CURRENT_WORK} && ${idle}`);
  const view = await waitWork(browser, await browser.evaluate<string>(CURRENT_WORK), one => one.work.state === "completed" && one.work.draft === later);
  assert.deepEqual(view.rounds.map(one => one.text), ["first words"]);
  // The other window is loaded again without another edit: only what is stored can bring its words back.
  await second.evaluate("window.beforeReload = true");
  await second.command("Page.reload");
  await second.wait(`!window.beforeReload && ${ready}`);
  // Windows share the conversation last opened, so this one comes back on the one just founded.
  await second.evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await second.wait(`document.querySelector('[data-assistant-head]')?.dataset.about === 'new' && ${field}.value === "B words"`);
});

test("CUI-18: a first message whose window closed before its answer is no longer offered once it is found to have arrived", { timeout: 120_000 }, async t => {
  const browser = await projectPage(t); if (!browser) return;
  const { targetId } = await browser.command<{ targetId: string }>("Target.createTarget", { url: `${browser.origin}/projects/${browser.projectId}/`, newWindow: true });
  const second = await browser.openPage(targetId);
  await second.wait(`window.molisComposerProgram && ${field}?.hasAttribute("data-draft-kept")`);
  const barrier = await sendBarrier({ ...browser, sessionId: second.sessionId }, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  await second.evaluate(`(() => { const input = ${field}; input.value = ${JSON.stringify(a)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await second.click(send);
  assert.equal((await barrier.next()).responseStatusCode, 200);
  await browser.command("Target.closeTarget", { targetId });
  await browser.command("Page.bringToFront", {}, browser.sessionId);
  await newWords(browser, "my own words");
  await reopened(browser, "my own words");
  await browser.waitFor(`document.querySelector('${restore}')?.checkVisibility()`);
  await browser.click("[data-assistant-composer] [data-composer-notice]");
  await browser.waitFor(`!document.querySelector('${restore}') && !document.querySelector('[data-assistant-composer] .mw-composer__notice')`);
  await reopened(browser, "my own words");
  assert.equal(await browser.evaluate(`!!document.querySelector('${restore}')`), false);
});

test("CUI-18: two windows that write a new conversation at the same time each come back to their own words", { timeout: 120_000 }, async t => {
  const browser = await projectPage(t); if (!browser) return;
  const second = await otherWindow(t, browser), ready = `window.molisComposerProgram && ${field}?.hasAttribute("data-draft-kept")`;
  await second.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` });
  await second.wait(`location.pathname.startsWith("/projects/") && ${ready}`);
  await browser.command("Page.bringToFront", {}, browser.sessionId);
  await newWords(browser, "A words"); await browser.evaluate(flush);
  await second.evaluate(`(() => { const input = ${field}; input.value = "B words"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await second.evaluate(flush);
  await browser.waitFor(`${field}.value === "A words"`, 3_000);
  await reopened(browser, "A words");
  assert.equal(await browser.evaluate(`!!document.querySelector('${restore}')`), false, "what another window is writing is not offered here");
  await second.evaluate("window.beforeReload = true");
  await second.command("Page.reload");
  await second.wait(`!window.beforeReload && ${ready} && ${field}.value === "B words"`);
});

test("CUI-18: a refused first message comes back beside later words, both after a reload too", { timeout: 90_000 }, async t => {
  const browser = await projectPage(t, false); if (!browser) return;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await newWords(browser, "first words"); await browser.click(send);
    const post = await barrier.next();
    assert.equal(post.responseStatusCode, 503, "the Host keeps the conversation but did not take the message");
    await newWords(browser, "later words");
    await barrier.release(post);
  } finally { await barrier.close(); }
  await browser.waitFor(CURRENT_WORK);
  await browser.waitFor(`${field}.value === "later words" && document.querySelector('${restore}')?.checkVisibility()`);
  await browser.click(restore);
  assert.equal(await browser.evaluate(`${field}.value`), "first words");
  const id = await browser.evaluate<string>(CURRENT_WORK);
  const view = await waitWork(browser, id, one => one.work.draft === "first words" && one.work.held_drafts?.length === 1);
  assert.deepEqual(view.work.held_drafts?.map(one => one.text), ["later words"], "taken back, it is the draft and waits nowhere else");
  await reopened(browser, "first words");
  await browser.waitFor(`document.querySelector('${restore}')?.checkVisibility()`);
  await browser.click(restore);
  assert.equal(await browser.evaluate(`${field}.value`), "later words");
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
    await browser.waitFor(`document.querySelector('${restore}')`);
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
      const view = await waitWork(browser, id, v => v.work.state === "completed" && !v.work.held_drafts);
      assert.equal(await browser.evaluate(`!!document.querySelector('${restore}')`), false, "a delivered A is not offered again");
      assert.deepEqual(view.rounds.map(round => round.text), ["未核对的回执", a]);
      assert.equal(view.work.draft, b);
      assert.equal(browser.model!.requests.length, 2);
    } finally { off(); }
  } finally { await barrier.close(); }
});

for (const optional of [false, true]) test(`CUI-18: a receipt respects the next selection (${optional ? "added" : "removed"} again)`, { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome); if (!browser) return;
  const id = await seedWork(browser, "核对周报"), picked = "[data-strip-key=selection]";
  await openWork(browser, id);
  const choose = async () => {
    await browser.evaluate(`(() => {
      const passage = document.body.appendChild(document.createElement('p'));
      passage.textContent = "周五交稿";
      if (${optional}) passage.dataset.workSurface = "sessions";
      getSelection().selectAllChildren(passage);
    })()`);
    await browser.waitFor(`document.querySelector('${picked}${optional ? ".is-optional" : ":not(.is-optional)"}')`);
    await browser.click(picked + " .assistant-strip-act");
    await browser.waitFor(optional ? `document.querySelector('${picked}:not(.is-optional)')` : `!document.querySelector('${picked}')`);
  };
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await putInput(browser, "先看第一版"); await choose();
    await browser.click(send);
    const first = await barrier.next();
    await choose();
    await barrier.release(first);
    await waitWork(browser, id, view => view.rounds.length === 2 && view.work.state === "completed");
    await browser.waitFor(`${idle} && !document.querySelector('[data-assistant-composer] [data-composer-stop]')`);
    await putInput(browser, "再看第二版"); await browser.click(send);
    const second = await barrier.next();
    const included = [first, second].map(post => (JSON.parse(post.request.postData!) as AssistantSendInput).context?.selection?.text);
    assert.deepEqual(included, optional ? ["周五交稿", "周五交稿"] : [undefined, undefined]);
    if (!optional) { await barrier.release(second); return; }
    await barrier.drop(second);
    await browser.waitFor(`document.querySelector('${check}')`); await browser.click(check);
    await browser.waitFor(`!document.querySelector('${check}') && ${field}.value === '再看第二版'`);
    await choose();
    await browser.click(send);
    const retry = await barrier.next();
    assert.deepEqual(JSON.parse(retry.request.postData!), JSON.parse(second.request.postData!));
    await barrier.release(retry);
    await waitWork(browser, id, view => view.rounds.length === 3 && view.work.state === "completed");
    await browser.waitFor(idle);
    assert.equal(await browser.evaluate(`!!document.querySelector('${picked}:not(.is-optional)')`), false);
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

async function otherWindow(t: TestContext, browser: SendBrowser) {
  const { command } = browser;
  const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  t.after(() => command("Target.closeTarget", { targetId }).catch(() => undefined));
  const first = await browser.openPage(targetId);
  await first.viewport(1280, 900);
  await first.command("Page.navigate", { url: browser.origin + "/" });
  await first.wait(`${field} && document.querySelector('.chooser')?.dataset.selected === ${JSON.stringify(browser.projectId)}`);
  // The box is on the page before its script runs, and a file pasted then has nobody to take it.
  await first.wait("window.molisComposerProgram");
  return first;
}

test("CUI-18: an edit made before the chooser starts survives editor loading and a lost send response", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome); if (!browser) return;
  const { waitFor, evaluate, command, sessionId } = browser;
  const barrier = await sendBarrier(browser, [
    { urlPattern: "*/assets/molis-work-arrival.js", requestStage: "Response" },
    { urlPattern: "*/assets/molis-work-composer.js", requestStage: "Response" },
    { urlPattern: "*/api/assistant/send", requestStage: "Response" },
  ]);
  try {
    const loading = browser.reloadPage(), startup = await barrier.next();
    await waitFor(`${field} && !window.molisComposer`);
    await evaluate(`${field}.focus()`);
    await command("Input.insertText", { text: a }, sessionId);
    // Queue the WebKit events together so a slow script download cannot change their timestamps.
    await evaluate(`(() => {
      const f = ${field};
      f.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      window.candidateReturn = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      window.candidateBreak = new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true });
    })()`);
    await evaluate(`${field}.setSelectionRange(1, 4, "backward")`);
    await barrier.release(startup);
    const editor = await barrier.next();
    await waitFor(`window.molisComposer && !window.molisComposerProgram && !document.querySelector('${send}').disabled`);
    assert.deepEqual(await evaluate(`(f => [f.dispatchEvent(window.candidateReturn), f.dispatchEvent(window.candidateBreak),
      document.querySelector('${send}').disabled])(${field})`), [false, false, false], "confirming the candidate cannot queue a send or add a line");
    assert.deepEqual(await evaluate(`(f => [f.value, f === document.activeElement, f.selectionStart, f.selectionEnd, f.selectionDirection])(${field})`),
      [a, true, 1, 4, "backward"]);
    await browser.click(send);
    await barrier.release(editor); await loading;
    const reply = await barrier.next();
    assert.equal(reply.responseStatusCode, 200);
    assert.equal(JSON.parse(reply.request.postData!).text, a);
    await barrier.drop(reply);
    await waitFor(`document.querySelector('${check}')`);
  } finally { await barrier.close(); }
  await browser.reloadPage();
  const notice = "[data-assistant-composer] [data-composer-notice]";
  await waitFor(`document.querySelector('${notice}')`);
  assert.equal(await evaluate(`${field}.value`), a);
  await browser.click(notice);
  await waitFor(`${CURRENT_WORK} && ${field}.value === ""`);
  const view = await waitWork(browser, await evaluate<string>(CURRENT_WORK), work => work.work.state === "completed");
  assert.deepEqual(view.rounds.map(round => round.text), [a]);
  assert.equal(browser.model!.requests.length, 1);
});

const flush = `(async () => {
  const writes = [];
  document.dispatchEvent(new CustomEvent("molis-work:draft-flush", { detail: { waitUntil: write => writes.push(write) } }));
  await Promise.all(writes);
})()`;

test("CUI-18: handing a saved edit to the loaded composer leaves another window's draft alone, and each window comes back to its own", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome); if (!browser) return;
  const second = await otherWindow(t, browser);
  await second.wait(`window.molisComposerProgram && ${field}?.hasAttribute("data-draft-kept")`);
  await browser.command("Network.setCacheDisabled", { cacheDisabled: true }, browser.sessionId);
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/assets/molis-work-composer.js", requestStage: "Response" }]);
  try {
    const page = browser.reloadPage(), script = await barrier.next();
    await browser.waitFor(`${field} && window.molisComposer && !window.molisComposerProgram`);
    await putInput(browser, a);
    await browser.evaluate(flush);
    await second.evaluate(`(() => {
      const input = ${field}; input.value = ${JSON.stringify(b)}; input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await second.evaluate(flush);
    await barrier.release(script); await page;
    await browser.waitFor("Boolean(window.molisComposerProgram)");
    assert.equal(await browser.evaluate(`${field}.value`), a);
    await browser.evaluate(flush);
    await barrier.close();
    await browser.reloadPage();
    await browser.waitFor(`window.molisComposerProgram && ${field}?.value === ${JSON.stringify(a)}`);
    await second.evaluate("window.beforeReload = true");
    await second.command("Page.reload");
    await second.wait(`!window.beforeReload && window.molisComposerProgram && ${field}?.value === ${JSON.stringify(b)}`);
  } finally { await barrier.close(); }
});

test("CUI-18: a late negative check cannot invite a repeat after the sending window received success", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome); if (!browser) return;
  const first = await otherWindow(t, browser);
  const original = await sendBarrier({ ...browser, sessionId: first.sessionId }, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  const notice = "[data-assistant-composer] [data-composer-notice]";
  const read = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/requests/*", requestStage: "Response" }]);
  try {
    await first.evaluate(`(() => { const field = ${field}; field.value = ${JSON.stringify(a)}; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await first.click(send);
    const held = await original.next();
    await browser.command("Page.bringToFront", {}, browser.sessionId);
    await browser.reloadPage();
    await browser.waitFor(`document.querySelector('${notice}') && ${field}.value === ${JSON.stringify(a)}`);
    await browser.click(notice);
    const earlier = await read.next();
    const response = await browser.command<{ body: string; base64Encoded: boolean }>("Fetch.getResponseBody", { requestId: earlier.requestId }, browser.sessionId);
    assert.equal(JSON.parse(response.base64Encoded ? Buffer.from(response.body, "base64").toString() : response.body).state, "not-sent");
    await original.release(held);
    await first.wait(`${CURRENT_WORK} && ${idle}`);
    const id = await first.evaluate<string>(CURRENT_WORK);
    await read.release(earlier);
    const later = await read.next();
    assert.equal(later.request.url, earlier.request.url);
    await read.release(later);
    await browser.waitFor(`${CURRENT_WORK} === ${JSON.stringify(id)} && ${field}.value === ""`);
    const view = await waitWork(browser, id, work => work.work.state === "completed");
    assert.deepEqual(view.rounds.map(round => round.text), [a]);
    assert.equal(browser.model!.requests.length, 1);
  } finally { await read.close(); await original.close(); }
});

for (const [accepted, withFile] of [["earlier", false], ["later", false], ["later", true]] as const)
test(`CUI-18: two windows reuse a request key, reload settles only the ${accepted} submission${withFile ? " while the refused draft keeps its file" : ""}`, { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t, true, [], {}, chrome); if (!browser) return;
  const { command, sessionId, waitFor, evaluate } = browser;
  const first = await otherWindow(t, browser);
  const urlPattern = "*/api/assistant/send";
  const editor = { ...browser, sessionId: first.sessionId, evaluate: first.evaluate.bind(first), waitFor: (expression: string) => first.wait(expression) };
  const original = await sendBarrier(editor, ["Request", "Response"].map(requestStage => ({ urlPattern, requestStage })));
  const next = await sendBarrier(browser, [{ urlPattern, requestStage: accepted === "earlier" ? "Request" : "Response" }]);
  const notice = "[data-assistant-composer] [data-composer-notice]";
  try {
    if (withFile) await write(editor, "A");
    else await putInput(editor, a);
    await first.click(send);
    const held = await original.next();
    const opening = JSON.parse(held.request.postData!) as AssistantSendInput;
    assert.equal(opening.text, a);
    await command("Page.bringToFront", {}, sessionId);
    await browser.reloadPage();
    await waitFor(`document.querySelector('${notice}') && ${field}.value === ${JSON.stringify(a)}`);
    await putInput(browser, b);
    await browser.click(notice);
    await waitFor(`!document.querySelector('${notice}') && ${field}.value === ${JSON.stringify(b)}`);
    await browser.click(send);
    const alternative = await next.next();
    const newer = JSON.parse(alternative.request.postData!) as AssistantSendInput;
    assert.equal(newer.text, b);
    assert.equal(newer.request_id, opening.request_id);
    assert.notEqual(newer.submission_id, opening.submission_id);
    assert.equal(alternative.responseStatusCode, accepted === "later" ? 200 : undefined);
    await next.drop(alternative);
    await waitFor(`document.querySelector('${check}')`);
    if (accepted === "earlier") {
      await original.release(held);
      const arrived = await original.next();
      assert.equal(arrived.responseStatusCode, 200);
      await original.drop(arrived);
      await first.wait(`document.querySelector('${check}')`);
    } else {
      // The first attempt was refused before handoff. Its error reaches that page after the other submission was accepted.
      await command("Fetch.fulfillRequest", { requestId: held.requestId, responseCode: 409,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify({ code: "assistant.stale", error: "原先的工作已变化" })).toString("base64") }, first.sessionId);
      await first.wait("document.querySelector('[data-assistant-composer] .mw-composer[data-state=failed]')");
      // Finish saving the recovered editor before the other window reloads, even on a fast machine.
      await first.evaluate(flush);
      assert.equal(await first.evaluate(`${field}.value`), a);
    }
    await next.close();
    await original.close();
    const works = await evaluate<Array<{ work_id: string }>>("fetch('/api/assistant/works').then(r => r.json()).then(b => b.items)");
    assert.equal(works.length, 1);
    const id = works[0]!.work_id;
    const work = await waitWork(browser, id, view => view.work.state === "completed");
    assert.deepEqual(work.rounds.map(r => [r.text, r.submission_id]), accepted === "earlier" ? [[a, opening.submission_id]] : [[b, newer.submission_id]]);
    await browser.reloadPage();
    await waitFor(`${field}?.value === ${JSON.stringify(b)}`);
    await waitFor(`document.querySelector('${notice}')`);
    await browser.click(notice);
    await waitFor("!document.querySelector('[data-assistant-composer] .mw-composer__notice')");
    if (accepted === "earlier") {
      assert.equal(await evaluate(`${field}.value`), b);
      await browser.reloadPage();
      await waitFor(`${field}?.value === ${JSON.stringify(b)}`);
    } else {
      await waitFor(`${CURRENT_WORK} === ${JSON.stringify(id)} && ${field}.value === ""`);
      // The other window has now settled B. A still belongs to the refused editor on return.
      await command("Page.bringToFront", {}, first.sessionId);
      await openWork(editor, id);
      await first.wait(`${field}.value === "" && !document.querySelector('${fileRows}')`);
      await first.click("[data-assistant-composer] [data-composer-add]");
      await first.click("[data-assistant-composer] [data-composer-control=new]");
      await first.wait(`document.querySelector('[data-assistant-head]')?.dataset.about === 'new' && ${field}.value === ${JSON.stringify(a)}`);
      if (withFile) await checkDraft(editor, "A");
    }
    assert.equal(browser.model!.requests.length, 1);
  } finally { await next.close(); await original.close(); }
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

test("CUI-18: a personal conversation viewed from another project saves, sends and checks in its original partition", { timeout: 90_000 }, async t => {
  const browser = await sendBrowser(t, true, ["pages"], {}, chrome);
  if (!browser) return;
  const id = await seedWork(browser, "个人工作", "personal");
  const { evaluate, waitFor, click, command, sessionId } = browser;
  const paths: string[] = [];
  await command("Network.enable", {}, sessionId);
  const off = browser.on("Network.requestWillBeSent", event => {
    if (event.request && typeof event.request === "object" && "url" in event.request) paths.push(new URL(String(event.request.url)).pathname);
  });
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await openWork(browser, id);
    const project = await evaluate("document.querySelector('.chooser').dataset.selected");
    assert.equal(project, browser.projectId);
    await putInput(browser, a);
    await click(send);
    const request = await barrier.next();
    assert.equal(request.responseStatusCode, 200);
    const body = JSON.parse(request.request.postData!) as AssistantSendInput;
    assert.equal(body.work_id, id);
    await barrier.drop(request);
    await waitFor(`document.querySelector('${check}')?.offsetWidth`);
    await putInput(browser, b);
    await waitWork(browser, id, view => view.work.draft === b);
    await click(check);
    await waitFor(`!document.querySelector('${check}') && ${field}.value === ${JSON.stringify(b)}`);
    const view = await waitWork(browser, id, value => value.work.state === "completed");
    assert.deepEqual(view.rounds.map(round => round.text), ["个人工作", a]);
    assert.equal(view.work.draft, b);
    assert.equal(await evaluate("document.querySelector('.chooser').dataset.selected"), project);
    for (const path of ["/works/" + id + "/stream", "/works/" + id + "/draft", "/send", "/requests/" + body.request_id]) {
      const relevant = paths.filter(item => item.endsWith("/api/assistant" + path));
      assert.ok(relevant.length && relevant.every(item => item === "/api/assistant" + path), JSON.stringify(relevant));
    }
    assert.equal(browser.model!.requests.length, 2);
  } finally { off(); await barrier.close(); }
});

test("CUI-18: a supplement with an attachment adopts its bubble and can be withdrawn before use", { timeout: 90_000 }, async t => {
  const gate = Promise.withResolvers<void>();
  const browser = await sendBrowser(t, true, ["pages"], { held: gate.promise }, chrome);
  if (!browser) return;
  const { click, evaluate, waitFor } = browser;
  try {
    await putInput(browser, "先写周报"); await click(send);
    await waitFor(`${CURRENT_WORK} && ${idle} && document.querySelector('[data-assistant-composer] [data-composer-stop]')`);
    const id = await evaluate<string>(CURRENT_WORK);
    await write(browser, "A");
    await submitTwice(browser);
    const receipt = ".assistant-round .mw-receipt:not(.mw-receipt--host)";
    await waitFor(`${idle} && !document.querySelector(".assistant-round[data-pending]") && document.querySelector("${receipt}")`);
    assert.deepEqual(await evaluate(`(() => {
      const mine = [...document.querySelectorAll(".assistant-msg--user")].filter(node => node.textContent === ${JSON.stringify(a)});
      return [mine.length, mine[0] === window.pendingBubble, document.querySelectorAll("${receipt}").length,
        [...document.querySelectorAll(".assistant-msg")].some(node => node.textContent.includes("A 的原文"))];
    })()`), [1, true, 1, false]);
    const waiting = (await readWork(browser, id)).rounds[0]!.turns.find(turn => turn.steer)!;
    assert.equal(waiting.text, a);
    assert.equal(waiting.steer?.state, "received");
    await click(receipt + " summary");
    await click(receipt + " .mw-receipt__acts .mw-btn--secondary");
    await waitWork(browser, id, view => view.rounds[0]!.turns.some(turn =>
      turn.steer?.id === waiting.steer!.id && turn.steer?.state === "withdrawn"));
    gate.resolve();
    await waitWork(browser, id, view => view.work.state === "completed");
    assert.equal(browser.model!.requests.length, 1, "a withdrawn attachment starts no further model call");
  } finally { gate.resolve(); }
});
