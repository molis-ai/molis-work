import assert from "node:assert/strict";
import test from "node:test";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { openWork, putInput, readWork, seedWork, sendBarrier, sendBrowser } from "./fixtures/assistant-send-journey.js";
import { domCounters } from "./fixtures/dom-counters.js";

test("CUI-01/19: switching a live conversation releases its subscription, and the old account keeps no visible work", { timeout: 120_000 }, async t => {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const { command, sessionId, evaluate, on, waitFor } = browser;
  const id = await seedWork(browser, "这条记录只属于当前账号。");
  const active = new Set<string>();
  let starts = 0;
  await command("Network.enable", {}, sessionId);
  t.after(on("Network.requestWillBeSent", (message, session) => {
    if (session !== sessionId || !new URL((message.request as { url: string }).url).pathname.endsWith("/works/" + id + "/stream")) return;
    active.add(String(message.requestId));
    starts++;
  }));
  for (const name of ["Network.loadingFailed", "Network.loadingFinished"]) t.after(on(name, (event, session) => {
    if (session === sessionId) active.delete(String(event.requestId));
  }));
  await evaluate(`window.errors = []; addEventListener("error", e => errors.push(e.message)); addEventListener("unhandledrejection", e => errors.push(String(e.reason)))`);
  const answer = "document.querySelector('[data-assistant-thread] .assistant-msg--assistant')";
  const read = async () => {
    await openWork(browser, id);
    await waitFor(`${answer}?.textContent.includes('收到本次发送。')`);
    assert.equal(active.size, 1);
  };
  const leave = async () => {
    await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
    await waitFor(`!${CURRENT_WORK} && !${answer}`);
    await t.waitFor(() => assert.equal(active.size, 0));
  };
  const cycle = async () => { await read(); await leave(); };
  await cycle(); await cycle();
  const before = await domCounters(command, sessionId);
  const turns = 24;
  for (let i = 0; i < turns; i++) await cycle();
  const after = await domCounters(command, sessionId);
  t.diagnostic(`${turns} switches: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  // Same noise allowance as VUX-36. A retained editor or stream exceeds it on every switch.
  assert.ok(after.listeners <= before.listeners + 10);
  assert.ok(after.nodes <= before.nodes + 200);
  assert.ok(after.arrays < before.arrays + 40);
  await read();
  assert.equal(starts, turns + 3);
  await putInput(browser, "切换账号前的最后一次编辑");
  await evaluate("molisWorkAccountTransition.prepare('switch')");
  await evaluate("molisWorkAccountTransition.resume()");
  assert.equal((await readWork(browser, id)).work.draft, "切换账号前的最后一次编辑");
  assert.equal(active.size, 1, "cancelling the switch keeps exactly the current stream");
  await evaluate("molisWorkAccountTransition.prepare('switch').then(() => molisWorkAccountTransition.invalidate())");
  await t.waitFor(() => assert.equal(active.size, 0));
  assert.equal(await evaluate("!!document.querySelector('[data-assistant-island] *, [data-assistant-thread], [data-assistant-composer]')"), false);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: '" + id + "' } }))");
  assert.equal(starts, turns + 3);
  assert.deepEqual(await evaluate("errors"), []);
});

test("CUI-01/18: a late receipt cannot put a cleared conversation, its files or title back in the work list", { timeout: 90_000 }, async t => {
  const page = await replayWork(t);
  if (!page) return;
  const { workId, evaluate, click, waitFor } = page;
  const field = "document.querySelector('[data-assistant-composer] textarea')";
  const paused = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await putInput(page, "核对已收款的原始数据");
    await click("[data-assistant-composer] [data-composer-send]");
    const receipt = await paused.next();
    assert.equal(receipt.responseStatusCode, 200);
    const posting = JSON.parse(receipt.request.postData!).request_id;
    const recorded = `Object.values(localStorage).some(value => value.includes("${posting}"))`;
    assert.ok(await evaluate(recorded));
    // One work and a real Send. The permission change is the controlled SSE
    // clear. Publish that same absence on subsequent directory reads.
    await evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(["这份内容已撤权"], "账款核对.txt", { type: "text/plain" }));
      ${field}.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
    })()`);
    await waitFor("document.querySelector('[data-assistant-composer] .mw-upload:not(.is-reading)')");
    await evaluate(`(() => {
      const actual = window.molisWorkUiTransport;
      window.molisWorkUiTransport = (url, init) => new URL(url, location.href).pathname.endsWith("/api/assistant/works")
        ? Promise.resolve(Response.json({items:[], next_cursor:null})) : actual(url, init);
      emitFrame({type:'clear'});
    })()`);
    await waitFor(`!${CURRENT_WORK} && !window.liveConnections && !document.querySelector('[data-assistant-composer] .mw-upload')`);
    const previous = () => evaluate(`[...document.querySelectorAll('[data-assistant-island] *')].filter(el => [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.data.includes('按材料核验本周进度'))).map(el => el.className)`);
    assert.deepEqual(await previous(), [], "clearing removes the previous title everywhere");
    await putInput(page, "下一件工作");
    await paused.release(receipt);
    await waitFor(`!${recorded} && !document.querySelector('[data-assistant-island] [data-state=sending]')`);
    await waitFor(`document.querySelector('[data-assistant-head-title]').parentElement.dataset.about === 'new'`);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert.equal(await evaluate(`${field}.value`), "下一件工作");
    assert.deepEqual(await previous(), [], "settling an earlier Send does not restore the previous title");
    assert.equal(await evaluate(`document.querySelector('[data-assistant-island]').textContent.includes('按材料核验本周进度')`), false);
    assert.equal(await evaluate(`!!document.querySelector('[data-assistant-island] [data-work-id="${workId}"], .assistant-round[data-pending], [data-assistant-island] .mw-upload')`), false);
    assert.equal(page.model!.requests.length, 2);
  } finally { await paused.close(); }
});
