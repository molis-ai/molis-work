import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, createInFlightCoalescer } from "@molis-ai/molis-work-plugin-sdk";

test("createInFlightCoalescer deduplicates concurrent calls, runs sync entry auth, and isolates waiter aborts", async () => {
  const coalescer = createInFlightCoalescer<string>();
  let starts = 0;
  let sharedSignal: AbortSignal | undefined;
  const gate = Promise.withResolvers<string>();

  const c1 = new AbortController();
  const c2 = new AbortController();

  const p1 = coalescer.run(
    "key-1",
    async signal => {
      starts += 1;
      sharedSignal = signal;
      return gate.promise;
    },
    { signal: c1.signal },
  );

  // An unauthorized caller fails synchronously on entry before joining or altering the waiter count.
  await assert.rejects(
    coalescer.run(
      "key-1",
      async () => assert.fail("should not start new work"),
      { assertCurrent: () => { throw new ActionError("actions.forbidden", "unauthorized", { text_key: "" }); } },
    ),
    { code: "actions.forbidden" },
  );

  // An already-aborted caller fails immediately without joining.
  const preAborted = new AbortController();
  preAborted.abort(new ActionError("actions.cancelled", "pre-aborted", { text_key: "" }));
  await assert.rejects(
    coalescer.run("key-1", async () => assert.fail("should not start"), { signal: preAborted.signal }),
    { code: "actions.cancelled" },
  );

  // Second authorized caller joins the same in-flight work.
  const p2 = coalescer.run(
    "key-1",
    async () => assert.fail("second caller must coalesce onto first work"),
    { signal: c2.signal },
  );

  assert.equal(starts, 1);
  assert.equal(coalescer.has("key-1"), true);
  assert.equal(coalescer.size, 1);

  // First caller aborts: first caller rejects immediately, shared work is NOT aborted, second caller still receives the result.
  c1.abort(new ActionError("actions.cancelled", "caller-1-aborted", { text_key: "" }));
  await assert.rejects(p1, { code: "actions.cancelled", message: "caller-1-aborted" });
  assert.equal(sharedSignal!.aborted, false, "aborting first waiter must never kill surviving second waiter");
  assert.equal(coalescer.has("key-1"), true);

  gate.resolve("shared-result");
  assert.equal(await p2, "shared-result");
  assert.equal(coalescer.has("key-1"), false);
  assert.equal(coalescer.size, 0);
});

test("createInFlightCoalescer lets second waiter exit immediately on abort and cancels shared work only when last waiter leaves", async () => {
  const coalescer = createInFlightCoalescer<string>();
  const signals: AbortSignal[] = [];
  const firstGate = Promise.withResolvers<string>();

  const c1 = new AbortController();
  const c2 = new AbortController();

  const p1 = coalescer.run(
    "key-2",
    async signal => {
      signals.push(signal);
      return firstGate.promise;
    },
    { signal: c1.signal },
  );
  const p2 = coalescer.run(
    "key-2",
    async () => assert.fail("must coalesce"),
    { signal: c2.signal },
  );

  // Second waiter aborts -> exits immediately; shared work stays alive for first waiter.
  c2.abort(new ActionError("actions.cancelled", "caller-2-aborted", { text_key: "" }));
  await assert.rejects(p2, { code: "actions.cancelled", message: "caller-2-aborted" });
  assert.equal(signals[0]!.aborted, false);
  assert.equal(coalescer.has("key-2"), true);

  // First (last) waiter aborts -> shared work IS aborted and key is evicted immediately so a fresh caller starts clean.
  c1.abort(new ActionError("actions.cancelled", "caller-1-aborted", { text_key: "" }));
  await assert.rejects(p1, { code: "actions.cancelled", message: "caller-1-aborted" });
  assert.equal(signals[0]!.aborted, true, "last waiter abort cancels shared work");
  assert.equal(coalescer.has("key-2"), false, "entry evicted immediately once all waiters leave");

  // Rejecting the abandoned work must not cause an unhandled rejection or interfere with a fresh run on the same key.
  const fresh = coalescer.run("key-2", async signal => {
    signals.push(signal);
    return "fresh-result";
  });
  firstGate.reject(new Error("abandoned-failure"));
  assert.equal(await fresh, "fresh-result");
  assert.equal(signals.length, 2);
  assert.equal(signals[1]!.aborted, false);
});

test("createInFlightCoalescer re-checks per-caller assertCurrent and beforeReturn after await before returning results", async () => {
  const coalescer = createInFlightCoalescer<string>();
  const gate = Promise.withResolvers<string>();
  let caller2Valid = true;
  let caller3Valid = true;

  const p1 = coalescer.run("key-3", () => gate.promise, {
    assertCurrent: () => {},
  });
  const p2 = coalescer.run("key-3", () => assert.fail("must coalesce"), {
    assertCurrent: () => {
      if (!caller2Valid) throw new ActionError("actions.forbidden", "caller-2-revoked", { text_key: "" });
    },
  });
  const p3 = coalescer.run("key-3", () => assert.fail("must coalesce"), {
    beforeReturn: async () => {
      if (!caller3Valid) throw new ActionError("actions.forbidden", "caller-3-revoked-async", { text_key: "" });
    },
  });

  // Both caller 2 (sync revocation) and caller 3 (async revocation) lose authority while waiting.
  caller2Valid = false;
  caller3Valid = false;
  gate.resolve("sensitive-output");

  assert.equal(await p1, "sensitive-output");
  await assert.rejects(p2, { code: "actions.forbidden", message: "caller-2-revoked" });
  await assert.rejects(p3, { code: "actions.forbidden", message: "caller-3-revoked-async" });
});
