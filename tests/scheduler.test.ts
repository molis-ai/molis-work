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

// A repeating entry is the platform's to move on: the plugin registers the rule once and never works out a date (batch 125, 125-4a).
test("a repeating entry goes on to its next time by itself, notes the times the Host was off for, and stops when its rule ends", async t => {
  const home = mkdtempSync(join(tmpdir(), "due-repeat-"));
  let now = new Date("2026-12-14T00:30:00.000Z");
  const owner = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" };
  const due = openDueRegistry(home, { now: () => now }), woken: string[] = [], expired: string[] = [];
  const timer = new DueTimer(due, { now: () => now, wake: async entry => { woken.push(entry.due_at); }, expired: entries => { expired.push(...entries.map(entry => entry.due_at)); } });
  t.after(() => { timer.close(); due.close(); rmSync(home, { recursive: true, force: true }); });
  const daily = { rule: { unit: "day", every: 1, until: "2026-12-19" }, start: "2026-12-14", time: "09:00", time_zone: "Asia/Shanghai" } as const;
  assert.equal(due.repeat(owner, "brief", daily)?.due_at, "2026-12-14T01:00:00.000Z");

  now = new Date("2026-12-14T01:00:02.000Z");
  await timer.fire();
  assert.deepEqual(woken, ["2026-12-14T01:00:00.000Z"]);
  assert.equal(due.next(), "2026-12-15T01:00:00.000Z");

  // Off for two days and back five minutes after the third time: the two are missed and never run, the third is still within the grace.
  now = new Date("2026-12-17T01:05:00.000Z");
  await timer.fire();
  const missed = ["2026-12-15T01:00:00.000Z", "2026-12-16T01:00:00.000Z"];
  assert.deepEqual(expired, missed);
  assert.deepEqual(due.expired({ entry_key: "brief", source: "plugin" }).items.map(item => item.due_at), missed);
  assert.deepEqual(woken.slice(1), ["2026-12-17T01:00:00.000Z"]);
  assert.equal(due.next(), "2026-12-18T01:00:00.000Z");

  // Past its last date nothing is left, and an ended rule registers nothing.
  now = new Date("2026-12-25T00:00:00.000Z");
  await timer.fire();
  assert.equal(due.next(), null);
  assert.equal(due.repeat(owner, "brief", daily), null);
  assert.throws(() => due.repeat(owner, "brief", { ...daily, rule: { unit: "week", every: 1 } }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid");
});

test("a rule changed while its wake runs is kept as changed, and a wake that failed leaves the same time to try again", async t => {
  const home = mkdtempSync(join(tmpdir(), "due-repeat-change-")), now = new Date("2026-12-17T01:00:00.000Z");
  const owner = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" };
  const due = openDueRegistry(home, { now: () => now });
  t.after(() => { due.close(); rmSync(home, { recursive: true, force: true }); });
  const at = (time: string) => ({ rule: { unit: "day", every: 1 }, start: "2026-12-01", time, time_zone: "Asia/Shanghai" }) as const;
  const set = (key: string) => { const before = openDueRegistry(home, { now: () => new Date(now.getTime() - 1) }); before.repeat(owner, key, at("09:00")); before.close(); };
  set("changed");
  set("failed");
  const timer = new DueTimer(due, { now: () => now, wake: async entry => {
    if (entry.entry_key === "failed") throw new Error("not running");
    due.repeat(owner, entry.entry_key, at("20:00"));
  } });
  t.after(() => timer.close());
  await timer.fire();
  const kept = new Map(due.entries().items.map(entry => [entry.entry_key, entry.due_at]));
  assert.equal(kept.get("changed"), "2026-12-17T12:00:00.000Z");
  assert.equal(kept.get("failed"), "2026-12-17T01:00:00.000Z");
});

test("a plain interval goes on by itself past the times the Host was off for, which are one gap; the same interval again changes nothing", async t => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-interval-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let now = new Date("2026-12-14T00:00:00.000Z");
  const due = openDueRegistry(home, { now: () => now }), owner = { install_id: "i", plugin_id: "p", partition_id: "x" }, woken: string[] = [];
  t.after(() => due.close());
  const timer = new DueTimer(due, { now: () => now, wake: async entry => { woken.push(entry.due_at); } });
  t.after(() => timer.close());
  const interval = { every_minutes: 30, from: "2026-12-14T00:10:00.000Z" }, at = async (time: string) => { now = new Date(time); await timer.fire(now); };
  assert.equal(due.repeat(owner, "source", interval)?.due_at, "2026-12-14T00:10:00.000Z");
  await at("2026-12-14T00:10:00.000Z");
  assert.deepEqual([woken, due.next()], [["2026-12-14T00:10:00.000Z"], "2026-12-14T00:40:00.000Z"]);
  // Asleep for a day: one missed time stands for the gap, and it goes on in step with where it was.
  await at("2026-12-15T06:25:00.000Z");
  assert.deepEqual([woken.length, due.next(), due.expired({ entry_key: "source" }).items.map(entry => entry.due_at)], [1, "2026-12-15T06:40:00.000Z", ["2026-12-14T00:40:00.000Z"]]);
  assert.equal(due.repeat(owner, "source", { ...interval })?.due_at, "2026-12-15T06:40:00.000Z", "said again at a start, it is not moved back");
  await at("2026-12-15T06:45:00.000Z");
  assert.deepEqual([woken.at(-1), due.next()], ["2026-12-15T06:40:00.000Z", "2026-12-15T07:10:00.000Z"], "within the grace it runs");
  for (const every_minutes of [0, 1.5, -5]) assert.throws(() => due.repeat(owner, "bad", { every_minutes, from: interval.from }), { code: "actions.input_invalid" });
});

/** A registry in a Home of its own, a clock the test sets, and wakes named `slow…` that last until released. */
function busyTimer(t: import("node:test").TestContext) {
  const home = mkdtempSync(join(tmpdir(), "due-registry-busy-")), clock = { now: "2026-12-14T01:00:00.000Z" }, now = () => new Date(clock.now);
  const due = openDueRegistry(home, { now }), slow = Promise.withResolvers<void>(), woken: string[] = [], expired: string[] = [], failures: unknown[] = [];
  const timer = new DueTimer(due, { now, expired: entries => { expired.push(...entries.map(entry => entry.entry_key)); }, failed: (entry, error) => { failures.push([entry?.entry_key ?? null, (error as Error).message]); },
    wake: async entry => { woken.push(entry.entry_key); if (entry.entry_key.startsWith("slow")) await slow.promise; } });
  t.after(async () => { slow.resolve(); await timer.close(); due.close(); rmSync(home, { recursive: true, force: true }); });
  return { due, timer, clock, slow, woken, expired, failures,
    add: (install_id: string, entry_key: string, due_at = clock.now) => due.register({ install_id, plugin_id: install_id, partition_id: "x" }, { entry_key, due_at }),
    settled: () => new Promise(resolve => setImmediate(resolve)) };
}

test("a slow wake holds up only its own owner's next entries, never another owner's, whenever that one falls due", async t => {
  const b = busyTimer(t);
  b.add("schedule", "slow"); b.add("schedule", "after", "2026-12-14T01:02:00.000Z"); b.add("todo", "reminder", "2026-12-14T01:02:00.000Z");
  const first = b.timer.fire();
  await b.settled();
  b.clock.now = "2026-12-14T01:02:00.000Z";
  const second = b.timer.fire();
  await b.settled();
  assert.deepEqual(b.woken, ["slow", "reminder"]);
  b.clock.now = "2026-12-14T01:09:00.000Z";
  b.slow.resolve();
  await Promise.all([first, second]);
  assert.deepEqual([b.woken, b.expired, b.due.next()], [["slow", "reminder", "after"], [], null]);
});

test("one that takes long, or never ends, is waited for five minutes and then left at it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const b = busyTimer(t);
  b.add("schedule", "slow"); b.add("schedule", "zz-after");
  const round = b.timer.fire();
  await b.settled();
  b.clock.now = "2026-12-14T01:04:59.000Z";
  t.mock.timers.tick(299_000);
  await b.settled();
  assert.deepEqual(b.woken, ["slow"]);
  b.clock.now = "2026-12-14T01:05:00.000Z";
  t.mock.timers.tick(1_000);
  await b.settled();
  assert.deepEqual([b.woken, b.due.entries().items.map(entry => entry.entry_key)], [["slow", "zz-after"], ["slow"]], "handed out beside the one still at it");
  b.slow.resolve();
  await round;
  assert.deepEqual([b.expired, b.due.next()], [[], null]);
});

test("one whose turn comes past the grace is missed, not run late", async t => {
  const b = busyTimer(t);
  b.add("schedule", "slow"); b.add("schedule", "zz-after");
  const round = b.timer.fire();
  await b.settled();
  b.clock.now = "2026-12-14T01:30:00.000Z";
  b.slow.resolve();
  await round;
  await b.timer.fire();
  assert.deepEqual([b.woken, b.expired, b.due.next()], [["slow"], ["zz-after"], null]);
});

test("a registry that cannot be read is said so and looked at again later; nothing is left unhandled", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const b = busyTimer(t);
  b.add("todo", "reminder");
  const read = t.mock.method(b.due, "dueNow", () => { throw new Error("database is locked"); });
  b.timer.arm();
  t.mock.timers.tick(1);
  await b.settled();
  assert.deepEqual([b.failures, b.woken], [[[null, "database is locked"]], []]);
  read.mock.restore();
  t.mock.timers.tick(59_000);
  await b.settled();
  assert.deepEqual(b.woken, [], "not at once");
  t.mock.timers.tick(1_000);
  await b.settled();
  assert.deepEqual(b.woken, ["reminder"]);
});
