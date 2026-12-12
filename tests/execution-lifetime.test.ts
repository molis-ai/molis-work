import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";

test("execution lifetime fences late work after local cancellation and stops lease renewal", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const stop = new AbortController(), reason = new Error("owner stopped");
  let renewals = 0;
  const execution = createExecutionLifetime({ signal: stop.signal, monitor: { intervalMs: 20, check: () => { renewals++; } } });
  t.mock.timers.tick(20);
  assert.equal(renewals, 1);
  stop.abort(reason);
  assert.throws(() => execution.assertActive(), error => error === reason);
  t.mock.timers.tick(100);
  assert.equal(renewals, 1);
  execution.dispose();
  assert.equal(execution.signal.reason, reason);
});

test("execution lifetime keeps the first stop reason and refuses a result after its deadline", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let checks = 0;
  const deadline = new Error("remote result unknown");
  const execution = createExecutionLifetime({ timeout: { milliseconds: 40, reason: deadline },
    monitor: { intervalMs: 10, check: () => { checks++; } } });
  t.mock.timers.tick(40);
  assert.throws(() => execution.assertActive(), error => error === deadline);
  const stopped = checks;
  t.mock.timers.tick(100);
  assert.equal(checks, stopped);
  execution.dispose();
  assert.equal(execution.signal.reason, deadline);
});

test("execution lifetime refuses writes when its lease monitor fails", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const lostLease = new Error("lease lost");
  let owned = true;
  const execution = createExecutionLifetime({ monitor: { intervalMs: 10, check: () => { if (!owned) throw lostLease; } } });
  execution.assertActive();
  owned = false; t.mock.timers.tick(10);
  assert.throws(() => execution.assertActive(), error => error === lostLease);
});

test("execution lifetime does not start monitoring for an already aborted caller and dispose fences late callbacks", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const stop = new AbortController(); stop.abort(new Error("already stopped"));
  let checks = 0;
  const cancelled = createExecutionLifetime({ signal: stop.signal, monitor: { intervalMs: 10, check: () => { checks++; } } });
  const completed = createExecutionLifetime({ monitor: { intervalMs: 10, check: () => { checks++; } } });
  completed.dispose(); completed.dispose();
  t.mock.timers.tick(100);
  assert.equal(checks, 0);
  assert.throws(() => cancelled.assertActive(), /already stopped/);
  assert.throws(() => completed.assertActive(), { name: "AbortError" });
});

test("execution lifetime's watch re-checks on each reported change, with no timer, and lets go of its subscription when it ends", () => {
  const listeners = new Set<() => void>(), revoked = new Error("grant revoked");
  let allowed = true, checks = 0;
  const subscribe = (changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; };
  const execution = createExecutionLifetime({ watch: { check: () => { checks++; if (!allowed) throw revoked; }, subscribe } });
  assert.equal(listeners.size, 1);
  for (const changed of [...listeners]) changed();
  execution.assertActive();
  allowed = false;
  for (const changed of [...listeners]) changed();
  assert.throws(() => execution.assertActive(), error => error === revoked);
  assert.equal(checks, 2);
  assert.equal(listeners.size, 0, "a stopped lifetime no longer listens");
  const finished = createExecutionLifetime({ watch: { check: () => { checks++; }, subscribe } });
  finished.dispose();
  assert.equal(listeners.size, 0, "a finished lifetime no longer listens");
  const stop = new AbortController(); stop.abort(new Error("already stopped"));
  createExecutionLifetime({ signal: stop.signal, watch: { check: () => { checks++; }, subscribe } });
  assert.equal(listeners.size, 0, "an already stopped caller is never subscribed");
  assert.equal(checks, 2);
});

test("cancellable waiting observes late rejections and removes listeners for an already stopped owner", async () => {
  const stop = new AbortController(), reason = new Error("cancelled");
  const execution = createExecutionLifetime({ signal: stop.signal });
  let rejectWork!: (reason: Error) => void;
  const work = new Promise<never>((_resolve, reject) => { rejectWork = reject; });
  const wait = assert.rejects(execution.wait(work), error => error === reason);
  stop.abort(reason); await wait;
  rejectWork(new Error("late remote error"));
  await assert.rejects(execution.wait(new Promise(() => {})), error => error === reason);
  assert.equal(getEventListeners(execution.signal, "abort").length, 0);
});

test("a time limit past the longest a timer keeps waits that long instead of firing at once, and a host without unref is fine", async t => {
  // Real timers: Node fires a delay past 2^31 - 1 ms (or one that is not a number) after 1 ms, which a mocked clock would not show.
  for (const milliseconds of [2 ** 31 + 5, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY, Number.NaN]) {
    const execution = createExecutionLifetime({ timeout: { milliseconds, reason: new Error("deadline") }, monitor: { intervalMs: 2 ** 32, check: () => { throw new Error("checked"); } } });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.doesNotThrow(() => execution.assertActive(), String(milliseconds));
    execution.dispose();
  }
  // Timers that are plain handles, as in a browser: no `unref` to call.
  t.mock.method(globalThis, "setTimeout", (() => 1) as never);
  t.mock.method(globalThis, "setInterval", (() => 2) as never);
  const plain = createExecutionLifetime({ timeout: { milliseconds: 1_000, reason: new Error("deadline") }, monitor: { intervalMs: 1_000, check: () => undefined } });
  plain.assertActive();
  plain.dispose();
});
