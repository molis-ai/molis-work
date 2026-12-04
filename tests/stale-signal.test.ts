import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { staleSignal } from "../apps/workbench/src/browser/stale-signal.ts";

test("113 ⑩ a burst of stale signals from any same-origin sender causes one reread that reads nothing from the messages", async t => {
  const listener = staleSignal("appearance-test-burst");
  const calls: unknown[][] = [];
  let reread!: () => void;
  const first = new Promise<void>(resolve => { reread = resolve; });
  const stop = listener.onStale(async (...args: unknown[]) => { calls.push(args); reread(); });
  t.after(() => { stop(); listener.close(); });

  // A sender that is not the top document, posting whatever it likes.
  const sender = new BroadcastChannel("molis-work:stale:appearance-test-burst");
  t.after(() => sender.close());
  for (let index = 0; index < 50; index += 1) sender.postMessage({ selection: { skin: { id: "folio" } }, index });
  await first;
  await delay(350);
  assert.equal(calls.length, 1, "fifty messages cause one reread");
  assert.deepEqual(calls[0], [], "the reread is given nothing a sender wrote");
});

test("113 ⑩ a signal during a reread asks for exactly one more after it, and a stopped listener rereads no more", async t => {
  const listener = staleSignal("appearance-test-during"), notifier = staleSignal("appearance-test-during");
  let calls = 0, finish!: () => void, started!: () => void;
  let running = new Promise<void>(resolve => { started = resolve; });
  const stop = listener.onStale(() => {
    calls += 1;
    started();
    return new Promise<void>(resolve => { finish = resolve; });
  });
  t.after(() => { stop(); listener.close(); notifier.close(); });

  notifier.notify();
  await running;
  running = new Promise<void>(resolve => { started = resolve; });
  notifier.notify();
  notifier.notify();
  await delay(300);
  assert.equal(calls, 1, "no second reread starts while the first is out");
  finish();
  await running;
  assert.equal(calls, 2);
  finish();

  stop();
  notifier.notify();
  await delay(300);
  assert.equal(calls, 2);
});
