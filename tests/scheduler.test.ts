import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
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
  due.trackUntilMissed(owner, "brief");
  assert.equal(due.repeat(owner, "brief", daily)?.due_at, "2026-12-14T01:00:00.000Z");

  now = new Date("2026-12-14T01:00:02.000Z");
  await timer.fire();
  assert.deepEqual(woken, ["2026-12-14T01:00:00.000Z"]);
  assert.equal(due.confirmUnmissed(owner, "brief"), true);
  assert.equal(due.next(), "2026-12-15T01:00:00.000Z");

  // Off for two days and back five minutes after the third time: the two are missed and never run, the third is still within the grace.
  now = new Date("2026-12-17T01:05:00.000Z");
  await timer.fire();
  const missed = ["2026-12-15T01:00:00.000Z", "2026-12-16T01:00:00.000Z"];
  assert.deepEqual(expired, missed);
  assert.equal(due.confirmUnmissed(owner, "brief"), false);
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
  // The same gap leaves one source exactly ten minutes late, and several ticks of a faster one.
  due.repeat(owner, "fast", { ...interval, every_minutes: 2 });
  await at("2026-12-15T07:50:00.000Z");
  assert.deepEqual(woken.slice(2).sort(), ["2026-12-15T07:40:00.000Z", "2026-12-15T07:50:00.000Z"]);
  assert.equal(due.next(), "2026-12-15T07:52:00.000Z");
  assert.deepEqual(due.expired().items.map(row => row.due_at).sort(), [
    "2026-12-14T00:40:00.000Z", "2026-12-15T06:46:00.000Z", "2026-12-15T07:10:00.000Z",
  ], "one missed time per gap, including one for each source this time");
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

test("an overdue change or overview refresh is still delivered and never counts as a missed time", t => {
  const home = mkdtempSync(join(tmpdir(), "due-refresh-"));
  const owner = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "p1" };
  const form = { plugin_uuid: "form", kind: "form", id: "signups" };
  let now = Date.parse("2026-12-20T10:00:00Z");
  const due = openDueRegistry(home, { now: () => new Date(now) });
  t.after(() => { due.close(); rmSync(home, { recursive: true, force: true }); });
  const keys = ["watch:a", OVERVIEW_REFRESH_ENTRY_KEY];
  for (const key of keys) due.trackUntilMissed(owner, key);
  due.watch(owner, "watch:a", { subject: form, quiet_ms: 120_000, most_ms: 1_800_000 });
  due.changed("p1", form);
  due.register(owner, { entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: new Date(now + 180_000).toISOString() });
  now += 60 * 60_000;
  assert.deepEqual(keys.map(key => due.confirmUnmissed(owner, key)), [true, true]);
  const ready = due.dueNow();
  assert.deepEqual(ready.due.map(entry => entry.entry_key), keys);
  assert.deepEqual(ready.expired, []);
  due.clearInstall(owner.install_id);
  assert.deepEqual(keys.map(key => due.confirmUnmissed(owner, key)), [true, true]);
});

test("124-8 a change the Host was off for is handed over once by the timer, and one whose wake keeps failing is tried again later, not at once", async t => {
  const home = mkdtempSync(join(tmpdir(), "due-watch-timer-")), OWNER = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "p1" }, form = { plugin_uuid: "form", kind: "form", id: "signups" };
  let now = Date.parse("2026-12-20T10:00:00.000Z"), failuresLeft = 0, looks = 0;
  const registry = openDueRegistry(home, { now: () => new Date(now) }), woken: string[] = [], dueNow = registry.dueNow.bind(registry);
  registry.dueNow = (...asked) => { looks += 1; return dueNow(...asked); };
  const timer = new DueTimer(registry, { now: () => new Date(now), wake: async entry => {
    woken.push(entry.entry_key);
    if (failuresLeft) { failuresLeft--; now += 90_000; throw new Error("not now"); }
  } });
  t.after(() => { timer.close(); registry.close(); rmSync(home, { recursive: true, force: true }); });
  registry.watch(OWNER, "watch:a", { subject: form, quiet_ms: 120_000, most_ms: 1_800_000 });
  registry.changed("p1", form);
  now += 60 * 60_000;
  await timer.fire();
  assert.deepEqual([woken, registry.entries().items], [["watch:a"], []]);
  registry.changed("p1", form);
  now += 60 * 60_000; failuresLeft = 2; looks = 0;
  await timer.fire();
  // The timer is its own now: what cannot be handed over does not keep it looking.
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual([woken.length, looks <= 3], [2, true], `looked ${looks} times`);
  for (const [attempts, delay] of [[2, 60_000], [3, 120_000]] as const) {
    now += delay - 1;
    await timer.fire();
    assert.equal(woken.length, attempts, "the 90s spent delivering are not part of the wait");
    now += 1;
    await timer.fire();
    assert.equal(woken.length, attempts + 1);
  }
  assert.deepEqual([woken, registry.entries().items], [["watch:a", "watch:a", "watch:a", "watch:a"], []]);
  // A time kept under the same name before it waits for an object is no time of the object's.
  registry.register(OWNER, { entry_key: "watch:b", due_at: new Date(now + 1000).toISOString() });
  registry.watch(OWNER, "watch:b", { subject: form, quiet_ms: 120_000, most_ms: 1_800_000 });
  assert.deepEqual(registry.entries().items, []);
});

test("124-8 an entry that waits for an object falls due a while after its last change, at the latest so long after the first, and says who changed it", async t => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-watch-")), OWNER = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "p1" };
  let now = "2026-12-20T10:00:00.000Z";
  const c = { now: () => new Date(now), set: (at: string) => { now = at; } }, registry = openDueRegistry(home, { now: c.now });
  t.after(() => { registry.close(); rmSync(home, { recursive: true, force: true }); });
  const form = { plugin_uuid: "form", kind: "form", id: "signups" }, minutes = 60_000;
  registry.watch(OWNER, "watch:a", { subject: form, quiet_ms: 2 * minutes, most_ms: 30 * minutes });
  const due = () => registry.entries().items.map(entry => entry.due_at), hand = () => registry.dueNow({}, c.now()).due;
  assert.deepEqual(due(), [], "nothing is due until it changed");
  assert.deepEqual([registry.changed("p1", { ...form, id: "another" }), registry.changed("p2", form), registry.changed("p1", form)], [false, false, true], "another object, and the same one in another partition, wake nothing");
  assert.deepEqual(due(), ["2026-12-20T10:02:00.000Z"]);
  // It goes on changing: put off each time, and no longer than half an hour from the first.
  for (let minute = 1; minute <= 29; minute += 1) { c.set(`2026-12-20T10:${String(minute).padStart(2, "0")}:00.000Z`); registry.changed("p1", form, [{ plugin_uuid: OWNER.plugin_id, work: "run-1" }, { plugin_uuid: "other", work: "x" }]); }
  assert.deepEqual(due(), ["2026-12-20T10:30:00.000Z"]);
  c.set("2026-12-20T10:30:00.000Z");
  const [first] = hand();
  assert.deepEqual([first!.change!.works, first!.change!.others], [["run-1"], true]);
  // What changes while the wake is under way is the next one's, with its own time and its own account of who did it.
  c.set("2026-12-20T10:31:00.000Z");
  registry.changed("p1", form, [{ plugin_uuid: OWNER.plugin_id, work: "run-2" }]);
  assert.equal(registry.settle(first!), true);
  assert.deepEqual(due(), ["2026-12-20T10:33:00.000Z"]);
  c.set("2026-12-22T08:00:00.000Z");
  const [second] = hand();
  assert.deepEqual([second!.change!.works, second!.change!.others], [["run-2"], false], "a Host that was off for two days still hands it over");
  registry.settle(second!);
  assert.deepEqual([due(), registry.expired().items], [[], []]);
  // Somebody else's change that its own work set off is told as that, and not as anyone's of their own accord; what is behind it all goes on with the wake.
  const own = { plugin_uuid: OWNER.plugin_id, work: "run-2" }, other = { plugin_uuid: "other", work: "x" }, handed = () => { const [entry] = registry.dueNow({}, new Date(Date.parse(due()[0]!))).due, { works, led, others, behind } = entry!.change!; registry.settle(entry!); return { works, led, others, behind }; };
  registry.changed("p1", form, [{ ...own, led: true }, other]);
  assert.deepEqual(handed(), { works: [], led: ["run-2"], others: false, behind: [own, other] });
  registry.changed("p1", form, [{ ...own, led: true }]); registry.changed("p1", form, [other, own]);
  assert.deepEqual(handed(), { works: ["run-2"], led: ["run-2"], others: false, behind: [own, other] });
  registry.changed("p1", form, [{ ...own, led: true }, other]); registry.changed("p1", form, [other]);
  assert.deepEqual(handed(), { works: [], led: ["run-2"], others: true, behind: [own, other] });
  registry.changed("p1", form, [other]); registry.changed("p1", form);
  assert.deepEqual(handed(), { works: [], led: [], others: true, behind: [] }, "it would have been handed over for the one nobody's work is behind");
  // Deleted, and taken back out of the trash in time: only the last word on it counts.
  registry.changed("p1", form); registry.changed("p1", form, [], { gone: true });
  c.set("2026-12-22T08:10:00.000Z");
  assert.equal(hand()[0]!.change!.gone, true);
  registry.changed("p1", form);
  c.set("2026-12-22T08:20:00.000Z");
  const [back] = hand();
  assert.equal(back!.change!.gone, undefined);
  registry.settle(back!);
  // Saved again as it was is no change; the same words again after others are one.
  const told = (revision?: string) => registry.changed("p1", form, [], revision === undefined ? {} : { revision });
  assert.deepEqual([told("v1"), told("v1"), told("v2"), told("v1"), told(), told("v1"), told("v1")], [true, false, true, true, true, true, false]);
  registry.settle(registry.dueNow({}, new Date("2026-12-22T09:00:00.000Z")).due[0]!);
  assert.deepEqual([told("v1"), due()], [false, []], "also once the change it was is dealt with");
  // The same watch again keeps what was noted; another object, a time under the same key, or taking it off lets go of it.
  registry.changed("p1", form);
  registry.watch(OWNER, "watch:a", { subject: form, quiet_ms: 2 * minutes, most_ms: 30 * minutes });
  assert.equal(due().length, 1);
  registry.watch(OWNER, "watch:a", { subject: { ...form, id: "another" }, quiet_ms: 2 * minutes, most_ms: 30 * minutes });
  assert.deepEqual([due(), registry.changed("p1", form)], [[], false]);
  registry.changed("p1", { ...form, id: "another" });
  assert.deepEqual([registry.cancel(OWNER, "watch:a"), due(), registry.changed("p1", { ...form, id: "another" })], [true, [], false]);
  registry.watch(OWNER, "watch:a", { subject: form, quiet_ms: minutes, most_ms: minutes });
  registry.clearInstall(OWNER.install_id);
  assert.equal(registry.changed("p1", form), false, "it goes with the plugin");
  assert.throws(() => registry.watch(OWNER, "watch:a", { subject: { ...form, id: "" }, quiet_ms: minutes, most_ms: minutes }), { code: "actions.input_invalid" });
});

test("followClock deletes finite local-clock entries that ended after moving east across time zones", async t => {
  const keptTz = process.env.TZ;
  const home = mkdtempSync(join(tmpdir(), "due-follow-clock-"));
  let now = new Date("2026-12-14T15:00:00.000Z"); // 07:00 PST / 2026-12-15 00:00 JST
  const owner = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" };
  const due = openDueRegistry(home, { now: () => now }), woken: string[] = [];
  const timer = new DueTimer(due, { now: () => now, wake: async entry => { woken.push(entry.entry_key); } });
  t.after(async () => {
    if (keptTz === undefined) delete process.env.TZ; else process.env.TZ = keptTz;
    await timer.close();
    due.close();
    rmSync(home, { recursive: true, force: true });
  });

  process.env.TZ = "America/Los_Angeles";
  assert.equal(due.repeat(owner, "ending-local", { rule: { unit: "day", every: 1, until: "2026-12-14" }, start: "2026-12-14", time: "09:00", time_zone: null })?.due_at, "2026-12-14T17:00:00.000Z");
  assert.equal(due.repeat(owner, "ongoing-local", { rule: { unit: "day", every: 1 }, start: "2026-12-14", time: "09:00", time_zone: null })?.due_at, "2026-12-14T17:00:00.000Z");
  assert.equal(due.repeat(owner, "ending-fixed", { rule: { unit: "day", every: 1, until: "2026-12-14" }, start: "2026-12-14", time: "09:00", time_zone: "America/Los_Angeles" })?.due_at, "2026-12-14T17:00:00.000Z");

  // Computer moves east to Tokyo: 2026-12-14 09:00 JST is already in the past, so ending-local has no time left.
  process.env.TZ = "Asia/Tokyo";
  due.followClock();

  const entries = new Map(due.entries().items.map(entry => [entry.entry_key, entry.due_at]));
  assert.equal(entries.has("ending-local"), false, "expired local-clock row must be deleted");
  assert.equal(entries.get("ongoing-local"), "2026-12-15T00:00:00.000Z", "ongoing local-clock row advances to the next time in the new zone");
  assert.equal(entries.get("ending-fixed"), "2026-12-14T17:00:00.000Z", "fixed-zone row stays untouched");

  now = new Date("2026-12-14T17:00:00.000Z");
  await timer.fire();
  assert.deepEqual(woken, ["ending-fixed"], "deleted local-clock entry must never fire at its stale time");
});

test("R-46 a hold skips the repeats of its own project, keeps one-time work until it is over, and leaves reminders and other projects alone", () => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-hold-"));
  let now = new Date("2026-12-24T10:00:00.000Z");
  const owner = { install_id: "inst-hold", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" }, other = { ...owner, partition_id: "elsewhere" };
  const due = openDueRegistry(home, { now: () => now });
  try {
    const hourly = { every_minutes: 60, from: "2026-12-24T11:00:00.000Z" }, until = "2026-12-25T00:00:00.000Z", morning = "2026-12-24T12:00:00.000Z";
    for (const key of [owner, other]) due.repeat(key, "hourly", hourly);
    due.register(owner, { entry_key: "work", due_at: morning, work: true });
    due.register(owner, { entry_key: "reminder", due_at: morning });
    assert.throws(() => due.hold("personal", "2026-12-24T09:00:00.000Z"), { code: "actions.input_invalid" });
    due.hold("personal", until);
    assert.equal(due.heldUntil("personal"), until);
    assert.deepEqual([due.readyAt(owner, "hourly"), due.readyAt(owner, "work"), due.readyAt(owner, "reminder"), due.readyAt(other, "hourly")], [until, until, morning, hourly.from]);
    // What is set up meanwhile waits as well, and the same rule said again brings no time forward.
    due.repeat(owner, "hourly", hourly);
    due.register(owner, { entry_key: "later", due_at: "2026-12-24T13:00:00.000Z", work: true });
    assert.deepEqual([due.readyAt(owner, "hourly"), due.readyAt(owner, "later")], [until, until]);
    now = new Date("2026-12-24T12:00:30.000Z");
    assert.deepEqual(due.dueNow().due.map(entry => [entry.partition_id, entry.entry_key]).sort(), [["elsewhere", "hourly"], ["personal", "reminder"]]);
    // Over: the work whose time went by in between is done now, not missed.
    now = new Date("2026-12-25T00:00:30.000Z");
    const { due: ready, expired } = due.dueNow();
    assert.deepEqual([ready.filter(entry => entry.partition_id === "personal").map(entry => entry.entry_key).sort(), expired.filter(entry => entry.entry_key === "work" || entry.entry_key === "later")], [["hourly", "later", "work"], []]);
    assert.equal(due.heldUntil("personal"), null);
  } finally { due.close(); rmSync(home, { recursive: true, force: true }); }
});

test("R-46 one-time work that was held while nobody was there is done after the hold, however often its owner says it again, and counts as missed only when that is long past", () => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-held-"));
  let now = new Date("2026-12-24T22:00:00.000Z");
  const owner = { install_id: "inst-hold", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" }, due = openDueRegistry(home, { now: () => now });
  try {
    const entry = { entry_key: "work", due_at: "2026-12-25T02:00:00.000Z", work: true } as const, until = "2026-12-25T08:00:00.000Z";
    due.register(owner, entry);
    due.repeat(owner, "hourly", { every_minutes: 60, from: "2026-12-24T23:00:00.000Z" });
    due.hold("personal", until);
    assert.equal(due.register(owner, entry).held_until, until, "said again, it waits as before");
    now = new Date("2026-12-25T08:05:00.000Z");
    assert.deepEqual([due.missedAt(owner, "work", entry.due_at), due.missedAt(owner, "hourly", "2026-12-25T03:00:00.000Z"), due.missedAt(owner, "hourly", "2026-12-24T20:00:00.000Z")], [false, false, true]);
    due.register(owner, entry);
    assert.deepEqual(due.dueNow().due.map(({ entry_key }) => entry_key).sort(), ["hourly", "work"]);
    now = new Date("2026-12-25T12:00:00.000Z");
    assert.equal(due.missedAt(owner, "work", entry.due_at), true);
  } finally { due.close(); rmSync(home, { recursive: true, force: true }); }
});

test("R-46 a repeat that was due before the hold and could not be woken goes on after it, not during it", () => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-hold-missed-"));
  let now = new Date("2026-12-24T10:00:00.000Z");
  const owner = { install_id: "inst-hold", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" }, due = openDueRegistry(home, { now: () => now });
  try {
    const until = "2026-12-25T00:00:00.000Z", first = "2026-12-24T11:00:00.000Z";
    due.repeat(owner, "hourly", { every_minutes: 60, from: first });
    due.repeat(owner, "daily", { rule: { unit: "day", every: 1 }, start: "2026-12-24", time: "11:00", time_zone: "UTC" });
    now = new Date("2026-12-24T11:05:00.000Z");
    due.hold("personal", until);
    assert.deepEqual(due.dueNow().due.map(({ due_at }) => due_at), [first, first], "what was due already is left as it is");
    now = new Date("2026-12-24T11:11:00.000Z");
    const { due: ready, expired } = due.dueNow();
    assert.deepEqual([ready, expired.map(({ due_at }) => due_at), due.readyAt(owner, "hourly"), due.readyAt(owner, "daily")], [[], [first, first], until, "2026-12-25T11:00:00.000Z"]);
    now = new Date("2026-12-25T00:05:00.000Z");
    due.hold("personal", "2026-12-25T01:03:00.000Z");
    now = new Date("2026-12-25T01:04:00.000Z");
    const resumed = due.dueNow();
    assert.deepEqual([resumed.due, resumed.expired.map(e => e.due_at), due.readyAt(owner, "hourly")],
      [[], [until], "2026-12-25T02:00:00.000Z"], "the 01:00 tick inside the hold stays skipped after the hold ends");
    now = new Date("2026-12-25T03:01:00.000Z");
    due.hold("personal", "2026-12-25T04:00:00.000Z");
    assert.deepEqual(due.dueNow().due, [], "a gap from 02:00 cannot create a 03:00 wake during another hold");
    assert.equal(due.readyAt(owner, "hourly"), "2026-12-25T04:00:00.000Z");
  } finally { due.close(); rmSync(home, { recursive: true, force: true }); }
});

test("R-46 a watch waits for the end of the hold, also of an object of the plugin's own; one that only waits for the end of what goes on is heard of at once", () => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-hold-watch-"));
  let now = new Date("2026-12-24T10:00:00.000Z");
  const owner = { install_id: "inst-hold", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" }, due = openDueRegistry(home, { now: () => now });
  try {
    const until = "2026-12-25T00:00:00.000Z", ends = { plugin_uuid: owner.plugin_id, kind: "round", id: "a" }, own = { ...ends, id: "b" }, theirs = { plugin_uuid: "0a5e1f3c-7d2b-4c1a-9e8f-3b6d5c4a2f10", kind: "thing", id: "c" }, times = { quiet_ms: 1_000, most_ms: 60_000 };
    due.watch(owner, "ends", { subject: ends, ...times, under_way: true }); due.watch(owner, "own", { subject: own, ...times }); due.watch(owner, "theirs", { subject: theirs, ...times });
    assert.throws(() => due.watch(owner, "theirs", { subject: theirs, ...times, under_way: true }), { code: "actions.input_invalid" }, "what another plugin does was not begun by this one");
    const change = () => { for (const subject of [ends, own, theirs]) due.changed("personal", subject); }, ready = () => ["ends", "own", "theirs"].map(key => due.readyAt(owner, key));
    change();
    due.hold("personal", until);
    assert.deepEqual(ready(), ["2026-12-24T10:00:01.000Z", until, until], "what had changed before the hold");
    now = new Date("2026-12-24T10:00:02.000Z");
    assert.deepEqual(due.dueNow().due.map(({ entry_key }) => entry_key), ["ends"]);
    change();
    assert.deepEqual([ready()[0] !== until, ...ready().slice(1)], [true, until, until], "and what changes during it");
    // Said again otherwise, it is another watch; let go of, nothing of it stays.
    due.watch(owner, "ends", { subject: ends, ...times }); due.changed("personal", ends);
    assert.equal(due.readyAt(owner, "ends"), until);
    due.watch(owner, "ends", { subject: ends, ...times, under_way: true }); due.cancel(owner, "ends");
    due.watch(owner, "ends", { subject: ends, ...times }); due.changed("personal", ends);
    assert.equal(due.readyAt(owner, "ends"), until);
  } finally { due.close(); rmSync(home, { recursive: true, force: true }); }
});

test("R-46 letting go of a hold early brings every time back to where it was", () => {
  const home = mkdtempSync(join(tmpdir(), "due-registry-release-")), now = new Date("2026-12-24T10:00:00.000Z");
  const owner = { install_id: "inst-hold", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "personal" }, due = openDueRegistry(home, { now: () => now });
  try {
    due.repeat(owner, "hourly", { every_minutes: 60, from: "2026-12-24T11:00:00.000Z" });
    due.register(owner, { entry_key: "work", due_at: "2026-12-24T12:00:00.000Z", work: true });
    due.hold("personal", "2026-12-25T00:00:00.000Z");
    due.hold("personal", null);
    assert.deepEqual([due.missedAt(owner, "hourly", "2026-12-24T10:00:00.000Z"), due.missedAt(owner, "hourly", "2026-12-24T09:00:00.000Z")], [false, true], "only a time that fell into the hold was not missed");
    assert.deepEqual([due.heldUntil("personal"), due.readyAt(owner, "hourly"), due.readyAt(owner, "work")], [null, "2026-12-24T11:00:00.000Z", "2026-12-24T12:00:00.000Z"]);
  } finally { due.close(); rmSync(home, { recursive: true, force: true }); }
});

/** A part of the platform that subscribes, with the clock in hand. */
function changeRegister(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "due-changes-")), owner = { install_id: "system.looker", plugin_id: "system.looker", partition_id: "p1" };
  let now = Date.parse("2026-12-20T10:00:00.000Z");
  const registry = openDueRegistry(home, { now: () => new Date(now) });
  t.after(() => { registry.close(); rmSync(home, { recursive: true, force: true }); });
  const minutes = 60_000, of = (id: string, kind = "form", plugin_uuid = "forms") => ({ plugin_uuid, kind, id });
  return { registry, owner, minutes, of, times: { quiet_ms: 2 * minutes, most_ms: 30 * minutes }, later: (ms: number) => { now += ms; }, at: () => new Date(now).toISOString(),
    due: () => registry.entries().items.map(entry => entry.due_at),
    /** What one of its entries is handed now, and that it was. */
    hand: (key: string) => { const entry = registry.dueNow({}, new Date(now)).due.find(one => one.entry_key === key); if (entry) registry.settle(entry); return entry?.change; },
    said: (change: { changes?: readonly ObjectChange[] } | undefined) => change?.changes?.map(({ subject, what, state }) => [subject.id, what, state ?? null]) };
}

test("120-4 every change is in the register once: the platform hears of one object, of one kind or of the project, what happened and where it stands now", t => {
  const { registry, owner, times, of, later, minutes, hand, said, due } = changeRegister(t);
  registry.subscribe(owner, "one", { to: of("a"), ...times });
  registry.subscribe(owner, "kind", { to: { plugin_uuid: "forms", kind: "form" }, ...times });
  registry.subscribe(owner, "all", { to: "project", ...times });
  registry.subscribe({ ...owner, partition_id: "p2" }, "elsewhere", { to: "project", ...times });
  registry.changed("p1", of("b"), [], { made: true, state: "draft", revision: "1" });
  later(minutes); registry.changed("p1", of("b"), [], { state: "published", revision: "2" });
  registry.changed("p1", of("a"), [], { state: "closed" });
  registry.changed("p1", of("t", "task", "todos"), [], { state: "done" });
  registry.changed("p1", of("b", "question"), [], { gone: true });
  assert.equal(due().length, 3, "another project hears nothing");
  later(2 * minutes);
  assert.deepEqual(said(hand("one")), [["a", "changed", "closed"]]);
  // Each once, as it is now; the one made since is new, whatever was done to it after.
  assert.deepEqual(said(hand("kind")), [["b", "made", "published"], ["a", "changed", "closed"]]);
  assert.deepEqual(said(hand("all")), [["b", "made", "published"], ["a", "changed", "closed"], ["t", "changed", "done"], ["b", "gone", null]]);
  assert.deepEqual(due(), [], "what was handed over is not handed over again");
  // Where it stood before is not where it stands now that nobody said.
  registry.changed("p1", of("a"), [], { state: "open" }); registry.changed("p1", of("a")); later(2 * minutes);
  assert.deepEqual(said(hand("one")), [["a", "changed", null]]);
});

test("120-4 a subscription begins at a time or at a version that was read: what changed since is handed over, and what the register cannot tell is said", t => {
  const { registry, owner, times, of, later, minutes, hand, said, at, due } = changeRegister(t);
  registry.changed("p1", of("a"), [], { revision: "1" });
  later(minutes); const began = at();
  registry.changed("p1", of("b"), [], { revision: "1" }); later(5 * minutes);
  registry.changed("p1", of("a"), [], { revision: "2" }); later(5 * minutes);
  registry.subscribe(owner, "now", { to: "project", ...times });
  registry.subscribe(owner, "time", { to: "project", since: { at: began }, ...times });
  registry.subscribe(owner, "read", { to: of("a"), since: { revision: "1" }, ...times });
  registry.subscribe(owner, "newest", { to: of("a"), since: { revision: "2" }, ...times });
  assert.deepEqual([hand("now"), said(hand("time")), said(hand("read")), hand("newest")], [undefined, [["b", "changed", null], ["a", "changed", null]], [["a", "changed", null]], undefined]);
  // A version nobody told of, and a time before all that is kept: looked up with the owner once, and then it waits like any other.
  registry.subscribe(owner, "unknown", { to: of("c"), since: { revision: "7" }, ...times });
  registry.subscribe(owner, "long ago", { to: of("c"), since: { at: "2026-10-01T00:00:00.000Z" }, ...times });
  for (const key of ["unknown", "long ago"]) { const change = hand(key); assert.deepEqual([change?.missing, said(change), hand(key)], [true, [], undefined], key); }
  registry.changed("p1", of("c")); later(2 * minutes);
  const then = hand("unknown");
  assert.deepEqual([then?.missing, said(then)], [undefined, [["c", "changed", null]]]);
  // The same again is no new beginning; begun anew while it was being handed over, what it has still to hear stays its own.
  registry.subscribe(owner, "time", { to: "project", since: { at: began }, ...times });
  assert.equal(said(hand("time"))?.length, 1);
  registry.changed("p1", of("a")); later(2 * minutes);
  const [handed] = registry.dueNow({}, new Date(at())).due.filter(entry => entry.entry_key === "time");
  registry.subscribe(owner, "time", { to: { plugin_uuid: "forms", kind: "form" }, since: { at: began }, ...times }); registry.settle(handed!);
  assert.deepEqual(said(hand("time"))?.map(([id]) => id), ["b", "a", "c"]);
  for (const since of [{ revision: "1" }]) assert.throws(() => registry.subscribe(owner, "x", { to: "project", since, ...times }), { code: "actions.input_invalid" });
  assert.ok(due().every(time => time <= at()));
});

test("S-partition-wake-scope only the platform subscribes to a kind or a project, and nothing of what an object says gets into the register", t => {
  const { registry, owner, times, of, later, minutes, hand, said } = changeRegister(t), plugin = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "p1" };
  for (const to of ["project", { plugin_uuid: "forms", kind: "form" }, of("a")] as const) assert.throws(() => registry.subscribe(plugin, "x", { to, ...times }), { code: "actions.forbidden" });
  for (const subject of [{ plugin_uuid: "forms", kind: "form" }, { plugin_uuid: "forms" }, {}]) assert.throws(() => registry.watch(plugin, "x", { subject: subject as never, ...times }), { code: "actions.input_invalid" });
  registry.watch(plugin, "mine", { subject: of("a"), ...times });
  registry.subscribe(owner, "all", { to: "project", ...times });
  for (const state of ["小王的报价是三万", "the offer is 30 000", "x".repeat(65), ""]) registry.changed("p1", of("a"), [], { state });
  // A version is any text its owner points at: one that is no plain token is kept as its digest, and is still told apart from the next.
  const words = "小王的报价是三万。".repeat(1_000);
  registry.subscribe(owner, "version", { to: of("v"), ...times });
  assert.deepEqual([registry.changed("p1", of("v"), [], { revision: words }), registry.changed("p1", of("v"), [], { revision: words })], [true, false]);
  later(2 * minutes);
  assert.match(hand("version")!.changes![0]!.revision!, /^sha256:[0-9a-f]{64}$/u);
  registry.subscribe(owner, "read", { to: of("v"), since: { revision: words }, ...times });
  assert.equal(hand("read"), undefined, "the version that was read is found by it");
  for (const subject of [of("x".repeat(1_025)), of("a", "k".repeat(201))]) {
    assert.throws(() => registry.changed("p1", subject), { code: "actions.input_invalid" }); assert.throws(() => registry.watch(plugin, "x", { subject, ...times }), { code: "actions.input_invalid" });
  }
  registry.changed("p1", of("b"), [], { state: "waiting-input" }); later(2 * minutes);
  assert.deepEqual(said(hand("all")), [["a", "changed", null], ["v", "changed", null], ["b", "changed", "waiting-input"]]);
  const mine = hand("mine");
  assert.deepEqual([mine?.others, "changes" in mine!, "missing" in mine!], [true, false, false], "a plugin is told that it changed, and no more");
});

test("S-partition-wake-scope 120-4 a subscription that names a piece of its owner's own work does not hear what that did or had done, and hears everybody else", t => {
  const { registry, owner, times, of, later, minutes, hand, said, due } = changeRegister(t), ours = (work: string, led?: true) => ({ plugin_uuid: owner.plugin_id, work, ...(led ? { led } : {}) });
  registry.subscribe(owner, "own", { to: { plugin_uuid: "forms", kind: "form" }, not_of: "talk", ...times });
  registry.changed("p1", of("mine"), [ours("talk")]);
  registry.changed("p1", of("handed out"), [ours("talk"), { plugin_uuid: "tasks", work: "part" }]);
  // Handed on by another of the owner's own: both had it done.
  registry.changed("p1", of("by a part's conversation"), [ours("larger talk"), ours("talk")]);
  assert.deepEqual(due(), [], "nothing falls due for it");
  // What somebody else did by themselves because of that is their own.
  registry.changed("p1", of("led"), [ours("talk", true), { plugin_uuid: "flows", work: "run" }]);
  // The same object changed by somebody else after that is heard, and so is another piece of the owner's work.
  registry.changed("p1", of("mine")); registry.changed("p1", of("another"), [ours("other talk")]); registry.changed("p1", of("tasks"), [{ plugin_uuid: "tasks", work: "talk" }]);
  later(2 * minutes);
  assert.deepEqual(said(hand("own"))?.map(([id]) => id), ["led", "mine", "another", "tasks"]);
  // What was told last of an object is known whoever did it.
  registry.changed("p1", of("mine"), [ours("talk")], { state: "open" });
  assert.deepEqual([registry.lastOf("p1", of("mine"))?.state, registry.lastOf("p1", of("nobody's"))], ["open", undefined]);
  // To a plugin that waits, a change the person had the Assistant make is the person's: nothing of anybody's set it off.
  registry.watch({ install_id: "flows", plugin_id: "flows", partition_id: "p1" }, "w", { subject: of("watched"), ...times });
  registry.changed("p1", of("watched"), [ours("talk")]); later(2 * minutes);
  assert.deepEqual(registry.asItStands({ install_id: "flows", plugin_id: "flows", partition_id: "p1", entry_key: "w" } as never).change?.behind, []);
  // Said again it is the same subscription; for another piece it is another.
  registry.changed("p1", of("another"));
  registry.subscribe(owner, "own", { to: { plugin_uuid: "forms", kind: "form" }, not_of: "talk", ...times }); later(2 * minutes);
  assert.deepEqual(said(hand("own"))?.map(([id]) => id), ["another"]);
});

test("120-4 a great many changes come in parts, none left out; each is kept for 30 days, and longer while somebody has still to hear of it", t => {
  const { registry, owner, times, of, later, minutes, hand, at } = changeRegister(t), day = 86_400_000;
  registry.subscribe(owner, "all", { to: "project", ...times });
  registry.report("p1", Array.from({ length: 1_201 }, (_, index) => ({ subject: of(`f${index}`), made: true }))); later(2 * minutes);
  const parts = [hand("all"), hand("all"), hand("all"), hand("all")].map(change => change?.changes?.map(({ subject }) => subject.id));
  assert.deepEqual([parts.map(part => part?.length), new Set(parts.flat()).size], [[500, 500, 201, undefined], 1_202]);
  const since = (key: string, time: string) => { registry.subscribe(owner, key, { to: "project", since: { at: time }, ...times }); const change = hand(key); registry.cancel(owner, key); return [change?.changes?.length, change?.missing]; };
  const begun = at(); later(-5 * minutes);
  const start = at(); later(5 * minutes + 29 * day);
  registry.changed("p1", of("later"));
  assert.deepEqual(since("month", start), [500, undefined]);
  // Held back for longer than that: still handed over.
  registry.hold("p1", new Date(Date.parse(at()) + 60 * day).toISOString()); later(40 * day);
  registry.changed("p2", of("other"));
  registry.hold("p1", null); later(1);
  assert.deepEqual(hand("all")?.changes?.map(({ subject }) => subject.id), ["later"]);
  registry.changed("p1", of("newest"));
  assert.deepEqual(since("gone", begun), [1, true], "what is older is let go of, and it says so");
  registry.watch({ ...owner, plugin_id: "reader" }, "reads", { subject: of("newest"), ...times }); registry.changed("p1", of("newest"));
  registry.forgetObjects("forms", "p1");
  assert.deepEqual([registry.readyAt(owner, "reads"), registry.readyAt(owner, "all")], [null, null], "nobody is woken for what went with its plugin's data");
  registry.subscribe(owner, "after", { to: "project", since: { at: start }, ...times });
  assert.deepEqual([hand("after")?.changes, registry.changed("p1", of("x"))], [[], true]);
  registry.clearPartition("p1");
  assert.deepEqual([registry.changed("p1", of("x")), registry.entries({ partition_id: "p1" }).items], [false, []]);
});

test("120-4 the same version is one change, said with where it stands or without; one that was deleted and is there again is new", t => {
  const { registry, owner, times, of, later, minutes, hand, said } = changeRegister(t), told = (became: Parameters<typeof registry.changed>[3]) => registry.changed("p1", of("a"), [], became);
  registry.subscribe(owner, "one", { to: of("a"), ...times });
  // An action that names only the version, and one beside it that says the state too, are of one change.
  assert.deepEqual([told({ revision: "6" }), told({ revision: "6", state: "open" }), told({ revision: "6" }), told({ revision: "6", state: "open" }), told({ revision: "6", state: "closed" })], [true, false, false, false, true]);
  later(2 * minutes);
  assert.deepEqual(said(hand("one")), [["a", "changed", "closed"]]);
  told({ gone: true }); told({ revision: "7" }); later(2 * minutes);
  assert.deepEqual(said(hand("one")), [["a", "made", null]]);
});

test("120-4 whoever compared a thing with how it stood at a time tells what became of it since, once: what was told of it before that does not keep it back", t => {
  const { registry, owner, times, of, later, minutes, hand, said, at } = changeRegister(t), told = (became: Parameters<typeof registry.changed>[3]) => registry.changed("p1", of("a"), [], became);
  told({ revision: "2" }); later(minutes);
  // It was put back to what it had been, which nobody said, and then became that again.
  const since = at();
  registry.subscribe(owner, "one", { to: of("a"), ...times });
  assert.deepEqual([told({ revision: "2" }), told({ revision: "2", since }), told({ revision: "2", since })], [false, true, false]);
  later(2 * minutes);
  assert.deepEqual(said(hand("one")), [["a", "changed", null]]);
  assert.deepEqual([told({ gone: true, since }), told({ gone: true, since })], [true, false]);
});

test("120-4 a wake that ends after a later one does not bring back what that one was handed", async t => {
  const { registry, owner, times, of, later, minutes, at } = changeRegister(t), plugin = { install_id: "inst", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", partition_id: "p1" };
  registry.watch(plugin, "mine", { subject: of("a"), ...times }); registry.subscribe(owner, "all", { to: "project", ...times });
  const due = () => registry.dueNow({}, new Date(at())).due;
  registry.changed("p1", of("a")); later(2 * minutes);
  const first = due(); registry.changed("p1", of("a")); later(2 * minutes);
  const second = due();
  assert.deepEqual([first.length, second.length], [2, 2]);
  for (const entry of [...second, ...first]) registry.settle(entry);
  assert.deepEqual([due(), registry.entries().items], [[], []]);
});

test("120-4 a clock that was set ahead and back: what was let go of meanwhile is said to be missing", t => {
  const { registry, owner, times, of, later, hand, at } = changeRegister(t), day = 86_400_000, began = at();
  registry.changed("p1", of("a")); later(60 * day); registry.changed("p1", of("b")); later(-60 * day);
  registry.subscribe(owner, "time", { to: "project", since: { at: began }, ...times });
  assert.equal(hand("time")?.missing, true);
});

test("catching up with an overdue interval does not run it inside a project hold", t => {
  const home = mkdtempSync(join(tmpdir(), "due-hold-gap-"));
  let now = new Date("2026-12-14T00:00:00.000Z");
  const owner = { install_id: "planner", plugin_id: "planner", partition_id: "p" }, due = openDueRegistry(home, { now: () => now });
  t.after(() => { due.close(); rmSync(home, { recursive: true, force: true }); });
  const until = "2026-12-14T03:10:00.000Z";
  for (const partition_id of ["p", "q"]) {
    due.repeat({ ...owner, partition_id }, "news", { every_minutes: 30, from: "2026-12-14T00:10:00.000Z" });
  }
  now = new Date("2026-12-14T00:12:00.000Z");
  due.hold("p", until);
  now = new Date("2026-12-14T00:43:00.000Z");
  const ready = due.dueNow();
  assert.deepEqual(ready.due.map(row => row.partition_id), ["q"]);
  assert.deepEqual(ready.expired.map(row => row.due_at), Array(2).fill("2026-12-14T00:10:00.000Z"));
  assert.equal(due.readyAt(owner, "news"), until);
});

test("the missed list stops showing old plugin entries even without another write", t => {
  const home = mkdtempSync(join(tmpdir(), "due-missed-retention-"));
  let now = new Date("2026-12-14T01:00:00.000Z");
  const owner = { install_id: "planner", plugin_id: "planner", partition_id: "p" }, due = openDueRegistry(home, { now: () => now });
  t.after(() => { due.close(); rmSync(home, { recursive: true, force: true }); });
  due.register(owner, { entry_key: "old", due_at: "2026-12-14T00:00:00.000Z" });
  due.register(owner, { entry_key: "later", due_at: "2026-12-14T00:10:00.000Z" });
  due.dueNow();
  now = new Date("2027-01-13T00:00:00.000Z");
  assert.equal(due.expired({ source: "plugin" }).items.length, 2);
  now = new Date("2027-01-13T00:00:00.001Z");
  assert.deepEqual(due.expired({ source: "plugin" }).items.map(row => row.entry_key), ["later"]);
});

test("ending a project hold early restores finite repeats even if their last time was inside it", t => {
  const home = mkdtempSync(join(tmpdir(), "due-finite-hold-"));
  let now = new Date("2026-12-24T08:00:00.000Z");
  const owner = { install_id: "planner", plugin_id: "planner", partition_id: "p" };
  const timing = { rule: { unit: "day", every: 1, count: 2 }, start: "2026-12-24", time: "09:00", time_zone: "UTC" } as const;
  let due = openDueRegistry(home, { now: () => now });
  t.after(() => { due.close(); rmSync(home, { recursive: true, force: true }); });
  due.repeat(owner, "before", timing);
  due.hold("p", "2026-12-26T00:00:00.000Z");
  due.repeat(owner, "during", timing);
  due.repeat(owner, "cancelled", timing);
  due.cancel(owner, "cancelled");
  due.close();
  now = new Date("2026-12-24T09:01:00.000Z");
  due = openDueRegistry(home, { now: () => now });
  assert.deepEqual(due.dueNow().due, []);
  assert.deepEqual(due.entries().items, []);
  assert.equal(due.readyAt(owner, "before"), null);
  assert.equal(due.repeat(owner, "during", timing), null);
  due.hold("p", null);
  now = new Date("2026-12-25T09:00:00.000Z");
  assert.deepEqual(due.dueNow().due.map(row => row.entry_key).sort(), ["before", "during"]);
  assert.deepEqual(due.expired().items, []);
});

test("a finite repeat entirely inside an uninterrupted hold neither runs nor counts as missed", t => {
  const home = mkdtempSync(join(tmpdir(), "due-hold-end-"));
  let now = new Date("2026-12-24T08:00:00.000Z");
  const owner = { install_id: "planner", plugin_id: "planner", partition_id: "p" }, due = openDueRegistry(home, { now: () => now });
  t.after(() => { due.close(); rmSync(home, { recursive: true, force: true }); });
  due.repeat(owner, "last", { rule: { unit: "day", every: 1, count: 1 }, start: "2026-12-24", time: "09:00", time_zone: "UTC" });
  due.hold("p", "2026-12-24T09:01:00.000Z");
  now = new Date("2026-12-24T09:02:00.000Z");
  const { due: ready, expired } = due.dueNow();
  assert.deepEqual([ready, expired, due.next()], [[], [], null]);
  assert.equal(due.missedAt(owner, "last", "2026-12-24T09:00:00.000Z"), false);
});

test("a non-existent date does not move an existing entry and an interval stops at the four-digit year limit", t => {
  const home = mkdtempSync(join(tmpdir(), "due-date-range-"));
  let now = new Date("2026-01-01T00:00:00.000Z");
  const owner = { install_id: "planner", plugin_id: "planner", partition_id: "p" }, due = openDueRegistry(home, { now: () => now });
  t.after(() => { due.close(); rmSync(home, { recursive: true, force: true }); });
  const from = "9999-12-31T23:59:00.000Z";
  due.repeat(owner, "final", { every_minutes: 10, from });
  for (const due_at of ["2026-02-29T09:00:00Z", "9999-12-31T23:59:00-01:00"]) {
    assert.throws(() => due.register(owner, { entry_key: "final", due_at }), { code: "actions.input_invalid" });
  }
  assert.equal(due.next(), from);
  now = new Date(from);
  const [entry] = due.dueNow().due;
  assert.equal(due.settle(entry!), true);
  assert.equal(due.next(), null);
});
