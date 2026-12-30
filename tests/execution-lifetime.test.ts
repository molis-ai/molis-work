import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { createExecutionLifetime, createKeyedQueue, readBoundedBody, sha256CanonicalJson } from "@molis-ai/molis-work-plugin-sdk";
import { untilAborted } from "@molis-ai/molis-work-plugin-sdk/execution";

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

test("untilAborted resolves cleanly, rejects on abort without unhandled rejections, and removes its listener", async () => {
  const ok = new AbortController();
  assert.equal(await untilAborted(Promise.resolve("done"), ok.signal), "done");
  assert.equal(getEventListeners(ok.signal, "abort").length, 0);

  const pre = new AbortController();
  const preReason = new Error("already-aborted");
  pre.abort(preReason);
  let rejectLate!: (error: Error) => void;
  const late = new Promise<string>((_resolve, reject) => { rejectLate = reject; });
  await assert.rejects(untilAborted(late, pre.signal), error => error === preReason);
  rejectLate(new Error("late-rejection-must-not-escape"));

  const mid = new AbortController();
  const midReason = new Error("mid-flight");
  let rejectMid!: (error: Error) => void;
  const pending = new Promise<string>((_resolve, reject) => { rejectMid = reject; });
  const racing = assert.rejects(untilAborted(pending, mid.signal), error => error === midReason);
  mid.abort(midReason);
  await racing;
  rejectMid(new Error("late-mid-rejection"));
  assert.equal(getEventListeners(mid.signal, "abort").length, 0);

  const mapped = new AbortController();
  const mappedError = new Error("mapped-domain-error");
  mapped.abort();
  await assert.rejects(
    untilAborted(new Promise<void>(() => {}), mapped.signal, { mapReason: () => mappedError }),
    error => error === mappedError,
  );

  const fallback = new AbortController();
  const fallbackError = new Error("fallback-reason");
  fallback.abort(undefined);
  // Node's AbortController.abort(undefined) fills DOMException; mapReason overrides it, while a function fallback is only used when signal.reason is nullish.
  await assert.rejects(
    untilAborted(new Promise<void>(() => {}), { aborted: true, reason: undefined } as unknown as AbortSignal, () => fallbackError),
    error => error === fallbackError,
  );
});

test("untilAborted rejects cleanly instead of throwing synchronously or hanging when reason or mapReason throws", async () => {
  // 1. Pre-aborted signal with throwing mapReason rejects asynchronously rather than throwing synchronously.
  const preMap = new AbortController();
  preMap.abort(new Error("aborted"));
  const mapBoom = new Error("mapReason-threw-pre");
  let preMapPromise!: Promise<void>;
  assert.doesNotThrow(() => {
    preMapPromise = untilAborted(new Promise<void>(() => {}), preMap.signal, { mapReason: () => { throw mapBoom; } });
  });
  await assert.rejects(preMapPromise, error => error === mapBoom);

  // 2. Pre-aborted signal with nullish reason and throwing fallback rejects asynchronously.
  const fallbackBoom = new Error("fallback-threw-pre");
  let preFallbackPromise!: Promise<void>;
  assert.doesNotThrow(() => {
    preFallbackPromise = untilAborted(
      new Promise<void>(() => {}),
      { aborted: true, reason: undefined } as unknown as AbortSignal,
      () => { throw fallbackBoom; },
    );
  });
  await assert.rejects(preFallbackPromise, error => error === fallbackBoom);

  // 3. Mid-flight abort with throwing mapReason rejects the raced promise cleanly and removes its listener.
  const midMap = new AbortController();
  const midMapBoom = new Error("mapReason-threw-mid");
  const racingMap = untilAborted(new Promise<void>(() => {}), midMap.signal, { mapReason: () => { throw midMapBoom; } });
  assert.doesNotThrow(() => midMap.abort(new Error("cancel")));
  await assert.rejects(racingMap, error => error === midMapBoom);
  assert.equal(getEventListeners(midMap.signal, "abort").length, 0);

  // 4. Mid-flight abort with nullish reason and throwing fallback rejects cleanly without hanging.
  const midFallbackTarget = new EventTarget();
  const midFallbackSignal = Object.assign(midFallbackTarget, { aborted: false, reason: undefined as unknown });
  const midFallbackBoom = new Error("fallback-threw-mid");
  const racingFallback = untilAborted(
    new Promise<void>(() => {}),
    midFallbackSignal as unknown as AbortSignal,
    () => { throw midFallbackBoom; },
  );
  midFallbackSignal.aborted = true;
  assert.doesNotThrow(() => midFallbackTarget.dispatchEvent(new Event("abort")));
  await assert.rejects(racingFallback, error => error === midFallbackBoom);
  assert.equal(getEventListeners(midFallbackTarget, "abort").length, 0);
});

test("a keyed queue runs one key in order past a failure, keeps other keys apart and forgets a key that is done", async () => {
  const queue = createKeyedQueue(), order: string[] = [], failed = new Error("first failed");
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const first = queue.run("a", async () => { await held; order.push("a1"); throw failed; });
  const second = queue.run("a", () => { order.push("a2"); return "second"; });
  assert.equal(await queue.run("b", () => { order.push("b1"); return "other"; }), "other");
  assert.deepEqual(order, ["b1"], "the other key did not wait");
  assert.ok(queue.busy("a"));
  const settled = queue.settled();
  release();
  await assert.rejects(first, error => error === failed);
  assert.equal(await second, "second");
  assert.equal(queue.busy("a"), false, "the key is free by the time the caller has the result");
  await settled;
  assert.deepEqual(order, ["b1", "a1", "a2"]);
});

test("a canonical digest ignores key order and keeps each treatment of an unsupported value apart", () => {
  assert.equal(sha256CanonicalJson({ a: 1, b: [2, { c: 3, d: 4 }] }), sha256CanonicalJson({ b: [2, { d: 4, c: 3 }], a: 1 }));
  assert.equal(sha256CanonicalJson({ a: undefined }, "omit"), sha256CanonicalJson({}, "omit"));
  assert.notEqual(sha256CanonicalJson({ a: undefined }), sha256CanonicalJson({}));
  assert.throws(() => sha256CanonicalJson(undefined, "omit"), TypeError);
});

test("a bounded body is read whole up to its limit, releases its reader lock, and awaits cancel past the limit", async () => {
  const tooLarge = new Error("too large");
  let cancelled = false;
  let cancelResolved = false;
  const answer = (parts: readonly string[]) => new Response(new ReadableStream<Uint8Array>({
    start(controller) { for (const part of parts) controller.enqueue(new TextEncoder().encode(part)); if (parts.length < 3) controller.close(); },
    async cancel() {
      cancelled = true;
      await Promise.resolve();
      cancelResolved = true;
    },
  }));
  const normal = answer(["abc", "de"]);
  assert.equal(Buffer.from(await readBoundedBody(normal, 5, () => tooLarge)).toString(), "abcde");
  assert.equal(normal.body?.locked, false, "normal read must release the stream reader lock");
  assert.equal((await readBoundedBody(new Response(null, { status: 204 }), 5, () => tooLarge)).byteLength, 0);
  const oversized = answer(["abc", "de", "f"]);
  await assert.rejects(readBoundedBody(oversized, 5, () => tooLarge), error => error === tooLarge);
  assert.equal(cancelled, true);
  assert.equal(cancelResolved, true, "overflow must await reader.cancel() before rejecting");
  assert.equal(oversized.body?.locked, false, "overflow must release the stream reader lock");
});
