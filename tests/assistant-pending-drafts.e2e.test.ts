import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { pageText } from "./fixtures/page-text.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { a, b, check, checkDraft, chrome, field, flush, idle, otherWindow, restore, send, submitTwice, write } from "./fixtures/assistant-pending.js";
import { openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";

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
