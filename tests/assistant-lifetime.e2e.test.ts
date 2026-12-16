import assert from "node:assert/strict";
import test from "node:test";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openWork, putInput, readWork, seedWork, sendBrowser } from "./fixtures/assistant-send-journey.js";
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
