import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DueTimer, openDueRegistry } from "@molis-ai/molis-work-service-scheduler";

// L5-12 (specs/slimming-and-unified-permissions/spec.md §5.7.2): `setTimeout` keeps its delay in a signed 32-bit integer, and a longer one
// overflows to one millisecond. A plugin may register a due time months away; the registry's one timer must then wait, not fire at once
// and spin re-arming itself. Asserted on the Node warning the overflow raises and on the registry never being read before its time.
test("L5-12 a due time past the timer's 32-bit range waits: the timer neither overflows nor reads the registry early", async t => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-far-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const due = openDueRegistry(home);
  t.after(() => due.close());
  due.register({ install_id: "inst-far", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" },
    { entry_key: "far", due_at: new Date(Date.now() + 90 * 24 * 60 * 60_000).toISOString() });
  const overflowed: string[] = [];
  const onWarning = (warning: Error) => { if (warning.name === "TimeoutOverflowWarning") overflowed.push(warning.message); };
  process.on("warning", onWarning);
  t.after(() => process.off("warning", onWarning));
  const reads = t.mock.method(due, "dueNow");
  const woken: string[] = [];
  const timer = new DueTimer(due, { wake: async entry => { woken.push(entry.entry_key); } });
  t.after(() => timer.close());
  timer.arm();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(overflowed, [], "no timer was set past the 32-bit range");
  assert.equal(reads.mock.callCount(), 0, "the registry was not read before anything was due");
  assert.deepEqual(woken, []);
});

test("F-horiz-runtime-07: DueRegistry enforces timezone suffix and DueTimer isolates expired failures and stops after close", async () => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-hardening-"));
  const now = new Date("2026-11-26T10:00:00.000Z");
  const owner = { install_id: "inst-1", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" };
  const due = openDueRegistry(home, { now: () => now });
  try {
    assert.throws(
      () => due.register(owner, { entry_key: "no-tz", due_at: "2026-11-26T10:00:00" }),
      (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && error.text_key === "common.error.invalid",
    );

    due.register(owner, { entry_key: "old-expired", due_at: "2026-11-10T00:00:00.000Z" });
    due.register(owner, { entry_key: "due-a", due_at: "2026-11-26T09:58:00.000Z" });
    due.register(owner, { entry_key: "due-b", due_at: "2026-11-26T09:59:00.000Z" });
    const woken: string[] = [];
    const timer = new DueTimer(due, {
      now: () => now,
      expired: () => { throw new Error("expired listener boom"); },
      wake: async entry => { woken.push(entry.entry_key); },
    });
    await timer.fire();
    assert.deepEqual(woken, ["due-a", "due-b"], "throwing expired listener must not drop due entries");
    await timer.close();

    due.register(owner, { entry_key: "close-a", due_at: "2026-11-26T09:58:00.000Z" });
    due.register(owner, { entry_key: "close-b", due_at: "2026-11-26T09:59:00.000Z" });
    const firstEntered = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    const wokenBeforeClose: string[] = [];
    const closingTimer = new DueTimer(due, {
      now: () => now,
      wake: async entry => {
        wokenBeforeClose.push(entry.entry_key);
        if (entry.entry_key === "close-a") {
          firstEntered.resolve();
          await releaseFirst.promise;
        }
      },
    });
    const firing = closingTimer.fire();
    await firstEntered.promise;
    const closed = closingTimer.close();
    releaseFirst.resolve();
    await Promise.all([firing, closed]);
    assert.deepEqual(wokenBeforeClose, ["close-a"], "close() must stop remaining queued wakeups");
  } finally {
    due.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a suspended wake cannot carry a cancelled or rescheduled neighbour along", async t => {
  const home = mkdtempSync(join(tmpdir(), "due-recheck-")), now = new Date("2026-12-11T08:45:00Z");
  const due = openDueRegistry(home, { now: () => now });
  const owner = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" };
  for (const entry_key of ["a", "b", "c"]) due.register(owner, { entry_key, due_at: now.toISOString() });
  const start = Promise.withResolvers<void>(), done = Promise.withResolvers<void>(), woken: string[] = [];
  const timer = new DueTimer(due, { now: () => now, wake: async entry => {
    woken.push(entry.entry_key);
    if (entry.entry_key === "a") { start.resolve(); await done.promise; }
  } });
  t.after(() => { timer.close(); due.close(); rmSync(home, { recursive: true, force: true }); });
  const run = timer.fire();
  await start.promise;
  due.cancel(owner, "b");
  const later = "2026-12-12T08:45:00.000Z";
  due.register(owner, { entry_key: "c", due_at: later });
  done.resolve();
  await run;
  assert.deepEqual(woken, ["a"]);
  assert.equal(due.next(), later);
});
