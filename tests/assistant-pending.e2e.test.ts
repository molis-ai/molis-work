import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { a, b, check, checkDraft, chrome, field, fileRows, idle, restore, send, submitTwice, write } from "./fixtures/assistant-pending.js";
import { openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";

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
