import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { openGlobalSearch } from "./fixtures/workbench-bar.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { a, b, check, checkDraft, chrome, field, fileRows, flush, idle, otherWindow, restore, send, write } from "./fixtures/assistant-pending.js";
import { openWork, putInput, readWork, sendBarrier, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";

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
