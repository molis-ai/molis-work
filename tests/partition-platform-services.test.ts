import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { refreshedOverview } from "./fixtures/overview-read.js";
// The platform services batch 106 adds for the unified partitions (specs/unified-partition-plugins §4.1, §5, §6.1): the due registry with
// 95-3's seven-day expiry, the evidence ledger, and how both follow a partition's and an installation's lifecycle.
import assert from "node:assert/strict";
import { assertContributionMatchesManifest } from "@molis-ai/molis-work-plugin-runtime";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { LOCAL_PERSON_ACTOR_ID, RUN_MISSED_GRACE_MS, type ActionCallContext, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE, OVERVIEW_TABLE_SQL, type PluginDatabaseDeclaration, type PluginDefinition, type PluginHostServices, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  closePartitionLibraries, closePluginLibraries, createHostObservation, forgetInstallationPlatformRecords, forgetPartitionPlatformRecords, openPartitionPluginDatabase, overviewWriteJoiner, PartitionPlatformServices, partitionOverviewLibraries,
  partitionPluginScope, runningPartitionPlatformServices,
} from "@molis-ai/molis-work-app-local-host/testing";
import { DueTimer, openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { openPersonSettings } from "@molis-ai/molis-work-app-local-host/testing";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { overviewReaderKind, openOverviewIndex } from "@molis-ai/molis-work-service-search";
import { applySqliteBaseline, createEvidenceContentStore, createLazyFileSecretStore, EVIDENCE_HOME_TABLES, homeSqlitePath, openEvidenceLedger, openPartitionLibrary, registerHomeTables, releaseHeldHomeSqlite, runLibraryTransaction, runWithMolisWorkHome, type PartitionLibrary, type SecretStore } from "@molis-ai/molis-work-storage";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { openTestHome } from "./fixtures/test-home.js";
import {
  checkOverviewRow, overviewColumns, overviewRows, parsePluginManifest, type PartitionDeclarationFields,
} from "@molis-ai/molis-work-plugin-sdk";
import { directoryPackProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import { observed } from "./fixtures/observation-block.js";

const A = { install_id: "todo-install", plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", partition_id: "personal" };
registerHomeTables(EVIDENCE_HOME_TABLES);
const B = { ...A, partition_id: "project-b" };
const ref = (n: number) => `molis-work-evidence/sha256/${n.toString(16).padStart(64, "0")}`;

async function withHome(run: (home: string) => void | Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "molis-work-partition-services-"));
  try { await run(home); } finally { await rm(home, { recursive: true, force: true }); }
}

test("UPP-31 the due registry gives back what is due, once, in the order it falls due; a later entry waits", async () => withHome(home => {
  let now = new Date("2026-11-24T10:00:00.000Z");
  const due = openDueRegistry(home, { now: () => now });
  try {
    due.register(A, { entry_key: "remind:1", due_at: "2026-11-24T10:05:00+00:00" });
    due.register(B, { entry_key: "remind:2", due_at: "2026-11-24T10:01:00.000Z" });
    due.register(A, { entry_key: "later", due_at: "2026-11-25T10:00:00.000Z" });
    assert.equal(due.next(), "2026-11-24T10:01:00.000Z");
    assert.deepEqual(due.dueNow(), { due: [], expired: [], next_cursor: null }, "nothing yet");
    now = new Date("2026-11-24T10:06:00.000Z");
    const taken = due.dueNow();
    assert.deepEqual(taken.due.map(entry => [entry.partition_id, entry.entry_key, entry.due_at]),
      [["project-b", "remind:2", "2026-11-24T10:01:00.000Z"], ["personal", "remind:1", "2026-11-24T10:05:00.000Z"]]);
    // Batch 108: looking is not taking. Until its wake succeeds and it is settled, a due entry stays and is offered again.
    assert.equal(due.dueNow().due.length, 2, "a due entry not yet settled is still due");
    for (const entry of taken.due) assert.equal(due.settle(entry), true);
    assert.equal(due.settle(taken.due[0]!), false, "settling twice settles nothing");
    assert.deepEqual(due.dueNow().due, [], "a settled entry is given back no more");
    assert.equal(due.entries().items.length, 1);
    due.register(A, { entry_key: "later", due_at: "2026-11-24T11:00:00.000Z" });
    assert.equal(due.entries().items[0]!.due_at, "2026-11-24T11:00:00.000Z", "registering the same key moves it");
    assert.throws(() => due.register(A, { entry_key: "bad", due_at: "tomorrow" }), { code: "actions.input_invalid" });
    assert.throws(() => due.register({ ...A, partition_id: "" }, { entry_key: "x", due_at: now.toISOString() }), { code: "actions.input_invalid" });
  } finally { due.close(); }
}));

test("UPP-31 batch 108: a wake that fails keeps its entry and is tried again later, a minute then doubling; only a wake that succeeds settles it", async () => withHome(async home => {
  let now = new Date("2026-11-24T10:00:00.000Z");
  const due = openDueRegistry(home, { now: () => now });
  const woken: string[] = [], failures: string[] = [];
  let failing = true;
  const timer = new DueTimer(due, { now: () => now, failed: entry => { failures.push(entry!.entry_key); },
    wake: async entry => { woken.push(entry.entry_key); if (failing) throw new Error("the instance did not start"); } });
  try {
    due.register(A, { entry_key: "remind:1", due_at: "2026-11-24T09:59:00.000Z" });
    await timer.fire();
    assert.deepEqual([woken, failures], [["remind:1"], ["remind:1"]]);
    assert.equal(due.entries().items.length, 1, "a failed wake leaves the entry in the registry, so a Host that stops now still has it");
    await timer.fire();
    assert.deepEqual(woken, ["remind:1"], "put off for a minute: not tried again at once");
    now = new Date("2026-11-24T10:01:01.000Z");
    await timer.fire();
    assert.deepEqual(failures, ["remind:1", "remind:1"], "tried again after a minute");
    now = new Date("2026-11-24T10:02:30.000Z");
    await timer.fire();
    assert.equal(woken.length, 2, "the second wait is two minutes");
    failing = false;
    now = new Date("2026-11-24T10:03:02.000Z");
    await timer.fire();
    assert.deepEqual([woken.length, due.entries().items.length], [3, 0], "the wake that succeeds settles it");
  } finally { timer.close(); due.close(); }
}));

test("UPP-31 User 12-06 §5.3: missed entries past the grace window are expired immediately without backfill", async () => withHome(home => {
  const start = Date.parse("2026-11-01T08:00:00.000Z");
  let now = new Date(start);
  const due = openDueRegistry(home, { now: () => now });
  try {
    due.register(A, { entry_key: "missed", due_at: new Date(start).toISOString() });
    due.register(A, { entry_key: "within-grace", due_at: new Date(start + 60_000).toISOString() });
    now = new Date(start + RUN_MISSED_GRACE_MS + 1);
    const taken = due.dueNow();
    assert.deepEqual(taken.expired.map(entry => entry.entry_key), ["missed"], "past missed grace is expired without waking");
    assert.deepEqual(taken.due.map(entry => entry.entry_key), ["within-grace"], "still within grace runs normally");
    due.register(A, { entry_key: "also-missed", due_at: new Date(start).toISOString() });
    due.dueNow();
    const first = due.expired({ page_size: 1 });
    assert.deepEqual(first.items.map(entry => entry.entry_key), ["also-missed"]);
    assert.ok(first.next_cursor);
    const last = due.expired({ cursor: first.next_cursor, page_size: 1 });
    assert.deepEqual(last.items.map(entry => entry.entry_key), ["missed"]);
    assert.equal(last.next_cursor, null);
  } finally { due.close(); }
}));

test("UPP-34 a reminder read from the overview table rings once, also after the table is read again; the plugin's own entries are untouched", async () => withHome(home => {
  let now = new Date("2026-11-24T10:00:00.000Z");
  const due = openDueRegistry(home, { now: () => now });
  try {
    due.register(A, { entry_key: "own", due_at: "2026-11-24T12:00:00.000Z" });
    const reminders = [{ entry_key: "task:1", due_at: "2026-11-24T10:30:00.000Z" }, { entry_key: "task:2", due_at: "2026-11-24T11:00:00.000Z" }];
    due.replaceOverview(A, reminders);
    now = new Date("2026-11-24T10:31:00.000Z");
    const rung = due.dueNow().due;
    assert.deepEqual(rung.map(entry => [entry.source, entry.entry_key]), [["overview", "task:1"]]);
    for (const entry of rung) due.settle(entry);
    due.replaceOverview(A, reminders);
    assert.deepEqual(due.entries().items.map(entry => [entry.source, entry.entry_key]), [["overview", "task:2"], ["plugin", "own"]], "task:1 was rung: read again, it is not due again");
    due.replaceOverview(A, [{ entry_key: "task:1", due_at: "2026-11-24T10:45:00.000Z" }]);
    assert.deepEqual(due.entries().items.map(entry => [entry.source, entry.entry_key, entry.due_at]),
      [["overview", "task:1", "2026-11-24T10:45:00.000Z"], ["plugin", "own", "2026-11-24T12:00:00.000Z"]], "a new time is a new reminder; task:2 left the table");
    assert.throws(() => due.replaceOverview(A, [{ entry_key: "", due_at: now.toISOString() }]), { code: "actions.input_invalid" }, "empty entry_key refused cleanly");
    const longKey = "x".repeat(201);
    due.replaceOverview(A, [{ entry_key: longKey, due_at: now.toISOString() }]);
    assert.ok(due.entries().items.some(entry => entry.entry_key === longKey));
  } finally { due.close(); }
}));

test("125-3a reading the overview again says whether a time already reached is gone, so that what it told is taken down only then", async () => withHome(home => {
  let now = new Date("2026-11-24T10:00:00.000Z");
  const due = openDueRegistry(home, { now: () => now });
  const read = (times: Record<string, string>) => {
    let gone = false;
    for (const _ of due.reconcileOverview(A, { reminders: function* () { yield Object.entries(times).map(([entry_key, due_at]) => ({ entry_key, due_at })); }, reminder: key => times[key] ?? null }, () => { gone = true; })) { /* one page */ }
    return gone;
  };
  try {
    const first = "2026-11-24T10:30:00.000Z", second = "2026-11-24T11:00:00.000Z";
    assert.equal(read({ first, second }), false);
    assert.equal(read({ first, second: "2026-11-24T11:30:00.000Z" }), false, "one still ahead moved: nothing was told for it");
    now = new Date("2026-11-24T10:31:00.000Z");
    assert.equal(read({ first }), false);
    for (const entry of due.dueNow().due) due.settle(entry);
    assert.equal(read({ first }), false, "it rang, and stands");
    assert.equal(read({}), true);
    assert.equal(read({}), false, "said once");
    assert.equal(read({ first: "2026-11-24T10:20:00.000Z" }), false);
    assert.equal(read({ first: "2026-11-24T12:00:00.000Z" }), true, "moved between being told and being noted down");
  } finally { due.close(); }
}));

test("SLIM-20 due registrations, overview reminders and timer delivery continue past the first thousand", async () => withHome(async home => {
  const now = new Date("2026-11-24T10:00:00Z"), registry = openDueRegistry(home, { now: () => now });
  const entries = Array.from({ length: 1_003 }, (_, i) => ({ entry_key: `reminder-${String(i).padStart(4, "0")}`, due_at: now.toISOString() }));
  const woken: string[] = [];
  const timer = new DueTimer(registry, { now: () => now, wake: async entry => { woken.push(`${entry.source}/${entry.entry_key}`); } });
  try {
    for (const entry of entries) registry.register(A, entry);
    registry.replaceOverview(A, entries);
    registry.register(B, { entry_key: "other-partition", due_at: "2027-01-01T00:00:00Z" });
    const own = { install_id: A.install_id, partition_id: A.partition_id, source: "plugin" } as const;
    const first = registry.entries({ ...own, page_size: 1_000 });
    assert.deepEqual(first.items.map(entry => entry.entry_key), entries.slice(0, 1_000).map(entry => entry.entry_key));
    assert.ok(first.next_cursor);
    const next = registry.entries({ ...own, cursor: first.next_cursor, page_size: 3 });
    assert.deepEqual(next.items.map(entry => entry.entry_key), entries.slice(1_000).map(entry => entry.entry_key));
    assert.equal(next.next_cursor, null);
    await timer.fire();
    assert.deepEqual(woken, entries.flatMap(entry => ["overview", "plugin"].map(source => `${source}/${entry.entry_key}`)));
    registry.replaceOverview(A, entries);
    assert.deepEqual(registry.entries().items.map(entry => entry.entry_key), ["other-partition"]);
  } finally { await timer.close(); registry.close(); }
}));

test("the evidence ledger: a body held in any partition is kept; only the platform's collection path deletes bodies nobody holds", async () => withHome(home => {
  const ledger = openEvidenceLedger(home);
  try {
    const feedA = { partition_id: "project-a", owner_install: "feed-install", holder_key: "source:1" };
    const feedB = { ...feedA, partition_id: "project-b" };
    assert.equal(ledger.hold(feedA, [ref(1), ref(2), ref(1)]), 2, "holding one twice is one hold");
    assert.equal(ledger.hold(feedB, [ref(2)]), 1);
    assert.throws(() => ledger.hold(feedA, ["../../etc/passwd"]), { code: "actions.input_invalid" });
    const content = { collect: ({ candidates, isReferenced }: { candidates: Iterable<string>; isReferenced(r: string): boolean }) => {
      const deleted: string[] = [], kept: string[] = [];
      for (const candidate of candidates) (isReferenced(candidate) ? kept : deleted).push(candidate);
      return { deleted, kept };
    } };
    assert.throws(() => ledger.collect({ permissions: ["storage:private"] }, content, [ref(3)]), { code: "actions.forbidden" }, "a caller without evidence:collect cannot collect");
    // The platform's own clean-up (a partition deleted, an installation gone without its data) drops the holds and collects in one write.
    assert.deepEqual(ledger.forgetAndCollect(content, { partition_id: "project-a" }), { deleted: [ref(1)], kept: [ref(2)] }, "the body project B still holds is kept");
    assert.equal(ledger.isHeld(ref(1)), false);
    assert.deepEqual(ledger.forgetAndCollect(content, { install_id: "feed-install", partition_id: "project-b" }), { deleted: [ref(2)], kept: [] });
    assert.equal(ledger.isHeld(ref(2)), false);
  } finally { ledger.close(); }
}));

test("miss tracking is private to its owner, survives disable and reopen, and ends with its data", async () => withHome(home => {
  const key = "task:same", other = { ...A, install_id: "other" };
  const now = () => new Date("2026-12-15T00:00:00Z");
  const due = openDueRegistry(home, { now });
  try {
    due.trackUntilMissed(A, key);
    assert.equal(due.confirmUnmissed(B, key), false);
    for (const owner of [B, other]) due.trackUntilMissed(owner, key);
    due.register(A, { entry_key: key, due_at: "2026-12-14T00:00:00Z" });
    assert.equal(due.dueNow().expired.length, 1);
    assert.deepEqual([A, B, other].map(owner => due.confirmUnmissed(owner, key)), [false, true, true]);
    due.trackUntilMissed(other, "cancelled");
    due.cancel(other, "cancelled");
    assert.equal(due.confirmUnmissed(other, "cancelled"), false);
  } finally { due.close(); }
  forgetInstallationPlatformRecords(home, B.install_id, B.partition_id, { dataGoes: false, installedElsewhere: true });
  const reopened = openDueRegistry(home, { now });
  try {
    assert.deepEqual([A, B, other].map(owner => reopened.confirmUnmissed(owner, key)), [false, true, true]);
    forgetInstallationPlatformRecords(home, B.install_id, B.partition_id, { dataGoes: true, installedElsewhere: true });
    assert.equal(reopened.confirmUnmissed(B, key), false);
    assert.equal(reopened.confirmUnmissed(other, key), true);
    forgetPartitionPlatformRecords(home, other.partition_id);
    assert.equal(reopened.confirmUnmissed(other, key), false);
  } finally { reopened.close(); }
}));

test("a partition's deletion takes its due entries and evidence holds; an uninstall takes them there, and never creates a library nobody wrote", async () => withHome(home => {
  forgetPartitionPlatformRecords(home, "project-a");
  forgetInstallationPlatformRecords(home, A.install_id, "project-a", { dataGoes: true, installedElsewhere: false });
  for (const store of ["home", "observation", "search", "sync"]) assert.equal(existsSync(homeSqlitePath(home, store)), false, `${store} is not made by a cleanup`);
  const due = openDueRegistry(home), ledger = openEvidenceLedger(home);
  try {
    due.register({ ...A, partition_id: "project-a" }, { entry_key: "r", due_at: "2026-12-01T00:00:00.000Z" });
    due.register(B, { entry_key: "r", due_at: "2026-12-01T00:00:00.000Z" });
    ledger.hold({ partition_id: "project-a", owner_install: A.install_id, holder_key: "k" }, [ref(1)]);
    ledger.hold({ partition_id: "project-b", owner_install: A.install_id, holder_key: "k" }, [ref(2)]);
  } finally { due.close(); ledger.close(); }
  forgetPartitionPlatformRecords(home, "project-a");
  forgetInstallationPlatformRecords(home, A.install_id, "project-b", { dataGoes: false, installedElsewhere: true });
  const after = openDueRegistry(home), held = openEvidenceLedger(home);
  try {
    assert.deepEqual(after.entries().items.map(entry => entry.partition_id), [], "the uninstall took its entries in B, the deletion those in A");
    assert.equal(held.isHeld(ref(1)), false, "A's holds went with A");
    assert.equal(held.isHeld(ref(2)), true, "an uninstall that keeps the data keeps its holds");
  } finally { after.close(); held.close(); }
}));

test("a partition's deletion and an uninstall without its data delete the evidence bodies nobody holds any more, and keep one still held elsewhere", async () => withHome(home => {
  const bodies = runWithMolisWorkHome(home, () => createEvidenceContentStore({ secretStore: createLazyFileSecretStore(home) }));
  const [gone, shared, uninstalled] = ["只在 A 里", "A 和 B 都有", "只在 C 里"].map(text => bodies.write(text).contentRef);
  const ledger = openEvidenceLedger(home);
  try {
    ledger.hold({ partition_id: "project-a", owner_install: A.install_id, holder_key: "k" }, [gone!, shared!]);
    ledger.hold({ partition_id: "project-b", owner_install: "other-install", holder_key: "k" }, [shared!]);
    ledger.hold({ partition_id: "project-c", owner_install: A.install_id, holder_key: "k" }, [uninstalled!]);
  } finally { ledger.close(); }
  forgetPartitionPlatformRecords(home, "project-a");
  assert.equal(bodies.has(gone!), false, "the body only the deleted partition held is deleted from disk");
  assert.equal(bodies.has(shared!), true, "a body another partition still holds stays");
  forgetInstallationPlatformRecords(home, A.install_id, "project-c", { dataGoes: true, installedElsewhere: false });
  assert.equal(bodies.has(uninstalled!), false, "an uninstall that does not keep its data deletes its bodies nobody else holds");
  forgetInstallationPlatformRecords(home, "other-install", "project-b", { dataGoes: false, installedElsewhere: false });
  assert.equal(bodies.has(shared!), true, "an uninstall that keeps its data keeps its bodies");
}));

test("UPP-34 one overview row check: what the SDK refuses to write is what the platform leaves out when it reads", () => {
  const at = "2026-11-24T09:00:00.000Z", base = { row_id: "r1", title: "标题", updated_at: at };
  const valid = [["task", { ...base, status: "open", priority: 2, tags: ["家"], remind_at: "2026-11-25T09:00:00+08:00" }],
    ["event", { ...base, starts_at: at, ends_at: at, all_day: false }], ["notification", { ...base, level: "urgent", occurred_at: at }], ["brief", { ...base, summary: "摘要" }]] as const;
  for (const [kind, row] of valid) assert.ok("columns" in checkOverviewRow(kind, row), kind);
  const title = "😀".repeat(501), summary = "界".repeat(2001), tags = Array.from({ length: 17 }, (_, i) => "字".repeat(65) + i);
  assert.equal(overviewColumns("brief", { ...base, title, summary }).summary, summary);
  assert.equal(overviewColumns("brief", { ...base, title, summary }).title, title);
  assert.deepEqual(JSON.parse(String(overviewColumns("task", { ...base, status: "open", tags }).tags_json)), tags);
  assert.deepEqual(overviewColumns("task", { ...base, status: "done", tags: ["家"] }), { kind: "task", row_id: "r1", title: "标题", updated_at: at, status: "done",
    due_at: null, remind_at: null, priority: null, tags_json: "[\"家\"]" }, "only the kind's own columns");
  for (const [kind, row, why] of [
    ["task", { ...base, status: "open", remind_at: "2026-11-30 08:00" }, "a time without a time zone"],
    ["task", { ...base, status: "later" }, "a status the platform does not know"],
    ["task", { ...base, status: "open", priority: 4 }, "a priority past 3"],
    ["task", { ...base, status: "open", tags: ["valid", ""] }, "an empty tag"],
    ["event", { ...base, starts_at: at, ends_at: "2026-11-23T09:00:00.000Z" }, "an end before the start"],
    ["event", { ...base, starts_at: at, time_zone: "Mars/Phobos" }, "an unknown IANA time zone"],
    ["notification", { ...base, level: "loud", occurred_at: at }, "a level the platform does not know"],
    ["brief", { row_id: "r1", updated_at: at }, "no title"],
    ["memo", base, "a kind the platform does not have"],
  ] as const) {
    assert.ok("problem" in checkOverviewRow(kind, row), why);
    assert.throws(() => overviewColumns(kind as "task", row as never), { code: "actions.input_invalid" }, why);
  }
  assert.ok("columns" in checkOverviewRow("event", { ...base, starts_at: at, time_zone: "Asia/Shanghai" }), "valid IANA time zone");
});

const TODO_PLUGIN = "6ba4e034-a3f6-4c95-ba01-e127a550907a";
const todoDb: PluginDatabaseDeclaration = {
  version: 1,
  schema: `CREATE TABLE todos (id TEXT PRIMARY KEY);\n${OVERVIEW_TABLE_SQL}`,
  read_permission: "todo:read",
  write_permission: "todo:write",
};
const todoManifest = { plugin_uuid: TODO_PLUGIN, databases: { partition: todoDb }, overview_projection: { kinds: ["task"] } } satisfies PartitionDeclarationFields;
const localPerson = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null } as ActionCallContext;
const personalAssistant = { ...localPerson, audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:work-1" } as ActionCallContext;

function ensurePartition(home: string, partitionId: string): void {
  mkdirSync(join(home, "projects", partitionId), { recursive: true });
}

function openTodoLibrary(home: string, partitionId: string) {
  const scope = partitionPluginScope(home, partitionId, TODO_PLUGIN, A.install_id);
  return openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), todoDb),
  });
}

function writeOverviewTasks(home: string, partitionId: string, rows: readonly { id: string; title: string; due_at?: string | null; remind_at?: string | null }[]): void {
  ensurePartition(home, partitionId);
  const library = openTodoLibrary(home, partitionId);
  try {
    const db = library.writer;
    const tx = {
      get: (sql: string, values: readonly unknown[] = []) => (db.prepare(sql).get(...(values as never[])) ?? null) as never,
      all: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).all(...(values as never[])) as never,
      run: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).run(...(values as never[])),
      savepoint: () => { throw new Error("unused"); },
    };
    db.exec("BEGIN");
    for (const row of rows) {
      overviewRows(tx as never).upsert("task", {
        row_id: row.id,
        title: row.title,
        status: "open",
        due_at: row.due_at === undefined ? null : row.due_at,
        remind_at: row.remind_at === undefined ? null : row.remind_at,
        updated_at: "2026-11-24T09:00:00.000Z",
      });
    }
    db.exec("COMMIT");
  } finally { library.close(); }
}

test("SLIM-20-L1s the SDK removes a Unicode prefix in SQLite without fetching the deleted rows", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(OVERVIEW_TABLE_SQL);
  const rows = overviewRows({ get: () => assert.fail("a removal must not fetch rows"),
    run: (sql, parameters = []) => db.prepare(sql).run(...parameters) });
  for (const row_id of ["🙂%:one", "🙂%:two", "🙂_:keep"]) {
    rows.upsert("task", { row_id, title: row_id, status: "open", updated_at: "2026-11-24T09:00:00Z" });
  }
  rows.removePrefix("task", "🙂%");
  assert.deepEqual(db.prepare(`SELECT row_id FROM ${OVERVIEW_TABLE}`).all().map(row => row.row_id), ["🙂_:keep"]);
});

test("SLIM-20 overview indexes every owner row and continues from a stable position across tied times and a deleted row", async () => withHome(async home => {
  const lastDue = "2026-11-24T09:00:00.000Z";
  const rows = Array.from({ length: 2_005 }, (_, i) => ({ id: `t-${String(i).padStart(4, "0")}`, title: `Task ${i}`, due_at: i === 2_004 ? lastDue : null }));
  writeOverviewTasks(home, "project-a", rows);
  const libraries = partitionOverviewLibraries(home, [{ partition_id: "project-a", plugins: [{ install_id: A.install_id, manifest: todoManifest }] }]);
  const services = new PartitionPlatformServices({ home, libraries: () => libraries, assembly: { acquire: async () => { throw new Error("unexpected wake"); } } });
  const access = () => ({ readable: ["project-a"], grants: [] });
  try {
    // SLIM-20-L1s: the cache hides the staged rows while a multi-page refresh yields to the host.
    const rebuild = services.partitionChanged("project-a");
    assert.equal(services.overview.stale(libraries[0]!), true);
    assert.deepEqual(services.overview.read(() => [{ partition_id: "project-a", fields: ["title"] }]).items, []);
    writeOverviewTasks(home, "project-a", [{ ...rows.at(-1)!, title: "updated during refresh" }]);
    await rebuild;
    assert.equal(services.overview.row(libraries[0]!, "task", rows.at(-1)!.id)?.fields.title, rows.at(-1)!.title,
      "a write between batches cannot enter the published snapshot");
    const first = services.readOverview(localPerson, libraries, access, { page_size: 2_001 });
    assert.deepEqual(first.items.map(row => row.row_id), rows.slice(0, 2_001).map(row => row.id));
    assert.ok(first.next_cursor);
    const library = openTodoLibrary(home, "project-a");
    try { library.writer.prepare(`DELETE FROM ${OVERVIEW_TABLE} WHERE row_id = ?`).run(rows[2_000]!.id); }
    finally { library.close(); }
    await services.partitionChanged("project-a");
    const last = services.readOverview(localPerson, libraries, access, { cursor: first.next_cursor, page_size: 4 });
    assert.deepEqual(last.items.map(row => row.row_id), rows.slice(2_001).map(row => row.id));
    assert.equal(last.next_cursor, null);
    const datesOnly = () => ({ readable: ["project-a"], grants: [{ partition_id: "project-a", fields: ["due_at" as const] }] });
    const empty = services.readOverview(personalAssistant, libraries, datesOnly, { page_size: 2_001 });
    assert.deepEqual(empty.items, []);
    assert.ok(empty.next_cursor);
    // SLIM-20-L1-cursor: an equally authorized reader cannot use another reader's position.
    assert.throws(() => services.readOverview({ ...personalAssistant, audit_actor_id: "assistant:second" }, libraries, datesOnly,
      { cursor: empty.next_cursor }), { code: "actions.input_invalid" });
    const visible = services.readOverview(personalAssistant, libraries, datesOnly, { cursor: empty.next_cursor });
    assert.deepEqual(visible.items.map(row => [row.row_id, row.fields]), [[rows.at(-1)!.id, { due_at: lastDue }]]);
    assert.equal(visible.next_cursor, null);
    assert.deepEqual(services.readOverview(personalAssistant, libraries, access, { cursor: empty.next_cursor }), { items: [], next_cursor: null });
    const interrupted = services.partitionChanged("project-a");
    services.pluginDisabled(A.install_id, "project-a");
    await interrupted;
    assert.deepEqual(services.overview.read(() => [{ partition_id: "project-a", fields: ["title"] }]).items, [],
      "a cancelled staging generation cannot republish a disabled installation");
  } finally { services.close(); }
}));

test("UPP-34 V11 partitionChanged immediately refreshes synced reminders read-only into due-registry without opening overview or waking plugins", async () => withHome(async home => {
  ensurePartition(home, "project-a");
  ensurePartition(home, "project-b");
  writeOverviewTasks(home, "project-a", [{ id: "synced-1", title: "同步提醒", remind_at: "2026-11-24T10:05:00.000Z" }]);
  const libraries = partitionOverviewLibraries(home, ["project-a", "project-b"].map(partition_id => ({
    partition_id, plugins: [{ install_id: A.install_id, manifest: todoManifest }],
  })));
  let now = new Date("2026-11-24T10:00:00.000Z");
  const woken: string[] = [];
  const services = new PartitionPlatformServices({
    home,
    now: () => now,
    libraries: partitionId => libraries.filter(lib => lib.partition_id === partitionId),
    assembly: {
      acquire: async (pluginId, partitionId) => {
        woken.push(`${pluginId}@${partitionId}`);
        return { release() {} } as never;
      },
    },
  });
  try {
    // Without ever calling readOverview, partitionChanged reads project-a read-only (zero wakes) and registers its reminder in due-registry.
    services.partitionChanged("project-a");
    assert.deepEqual(woken, [], "partitionChanged never wakes any plugin instance");
    assert.deepEqual(services.due.entries().items.map(entry => [entry.partition_id, entry.entry_key, entry.due_at]),
      [["project-a", "task:synced-1", "2026-11-24T10:05:00.000Z"]], "synced reminder is immediately registered and armed");
    now = new Date("2026-11-24T10:06:00.000Z");
    await services.timer.fire();
    assert.deepEqual(woken, [`${TODO_PLUGIN}@project-a`], "due timer wakes only the changed partition's plugin instance");
  } finally { services.close(); }
}));

test("UPP-31 Home-level uninstall (partitionId = null) clears due entries, overview rows and evidence holds across every partition", async () => withHome(async home => {
  writeOverviewTasks(home, "personal", [{ id: "p1", title: "个人待办", remind_at: "2026-12-01T08:00:00.000Z" }]);
  writeOverviewTasks(home, "project-a", [{ id: "a1", title: "项目 A 待办", remind_at: "2026-12-01T09:00:00.000Z" }]);
  writeOverviewTasks(home, "project-b", [{ id: "b1", title: "项目 B 待办", remind_at: "2026-12-01T10:00:00.000Z" }]);
  const libraries = partitionOverviewLibraries(home, ["personal", "project-a", "project-b"].map(partition_id => ({
    partition_id, plugins: [{ install_id: A.install_id, manifest: todoManifest }],
  })));
  const services = new PartitionPlatformServices({ home, now: () => new Date("2026-12-01T07:00:00.000Z"), assembly: { acquire: async () => { throw new Error("unused"); } } });
  try {
    const read = () => services.readOverview(localPerson, libraries, () => ({ readable: ["personal", "project-a", "project-b"], grants: [] }));
    assert.deepEqual(read(), { items: [], next_cursor: null, updating: true, refreshing: ["personal", "project-a", "project-b"] });
    assert.equal((await refreshedOverview(read)).items.length, 3);
    assert.equal(services.due.entries().items.length, 3);
  } finally { services.close(); }
  const ledger = openEvidenceLedger(home), settings = openPersonSettings(home);
  try {
    ledger.hold({ partition_id: "personal", owner_install: A.install_id, holder_key: "k" }, [ref(10)]);
    ledger.hold({ partition_id: "project-a", owner_install: A.install_id, holder_key: "k" }, [ref(11)]);
    ledger.hold({ partition_id: "project-b", owner_install: A.install_id, holder_key: "k" }, [ref(12)]);
    settings.set(localPerson, { install_id: A.install_id, plugin_id: TODO_PLUGIN }, { keys: [{ key: "pref", kind: "preference" }] }, "pref", "v");
  } finally { ledger.close(); settings.close(); }

  forgetInstallationPlatformRecords(home, A.install_id, null, { dataGoes: true, installedElsewhere: false });

  const dueAfter = openDueRegistry(home), ledgerAfter = openEvidenceLedger(home), indexAfter = openOverviewIndex({ homeDirectory: home, partitionRoot }), settingsAfter = openPersonSettings(home);
  try {
    assert.deepEqual(dueAfter.entries().items, [], "all partitions' due entries cleared");
    assert.deepEqual(indexAfter.rows({ partitions: ["personal", "project-a", "project-b"], kinds: ["task"], page_size: 10 }).items, [], "all partitions' overview rows cleared");
    assert.equal(ledgerAfter.isHeld(ref(10)), false);
    assert.equal(ledgerAfter.isHeld(ref(11)), false);
    assert.equal(ledgerAfter.isHeld(ref(12)), false);
    assert.deepEqual(settingsAfter.list(localPerson, A.install_id), [], "person settings cleared when last installation goes");
  } finally { dueAfter.close(); ledgerAfter.close(); indexAfter.close(); settingsAfter.close(); }
}));

test("UPP-06 overview-readers enforces assistant audit_actor_id, calling_plugin_uuid, authorized-only dirty refresh, empty-field row suppression and UTC sort_at order", async () => withHome(home => {
  assert.equal(overviewReaderKind(localPerson), "person");
  assert.equal(overviewReaderKind(personalAssistant), "assistant");
  for (const [label, forged] of [
    ["assistant missing audit_actor_id", { ...localPerson, audience: "agent", principal: { kind: "assistant" } }],
    ["assistant empty work id", { ...localPerson, audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:" }],
    ["project agent runtime audit_actor_id", { ...localPerson, audience: "agent", principal: { kind: "system" }, audit_actor_id: "agent:rt:s1" }],
    ["person with calling_plugin_uuid", { ...localPerson, calling_plugin_uuid: TODO_PLUGIN }],
    ["assistant with calling_plugin_uuid", { ...personalAssistant, calling_plugin_uuid: TODO_PLUGIN }],
    ["person with judgment_use", { ...localPerson, judgment_use: { use_id: "use-1" } }],
    ["assistant with judgment_use", { ...personalAssistant, judgment_use: { use_id: "use-1" } }],
    ["person delegated_by plugin", { ...localPerson, delegated_by: TODO_PLUGIN }],
    ["user audience with plugin principal", { ...localPerson, principal: { kind: "plugin", plugin_uuid: TODO_PLUGIN } }],
  ] as const) {
    assert.equal(overviewReaderKind(forged as ActionCallContext), null, label);
  }

  // Write two tasks in project-a with different timezones (+08:00 is 02:00Z, earlier than 05:00Z), and one task without due_at; plus a task with a reminder in project-b.
  writeOverviewTasks(home, "project-a", [
    { id: "later-z", title: "UTC 05:00", due_at: "2026-12-01T05:00:00.000Z" },
    { id: "earlier-plus8", title: "+08:00 10:00 (02:00Z)", due_at: "2026-12-01T10:00:00+08:00" },
    { id: "no-due", title: "无截止时间", due_at: null },
  ]);
  writeOverviewTasks(home, "project-b", [{ id: "b1", title: "B 机密", remind_at: "2026-12-02T09:00:00.000Z" }]);
  const libraries = partitionOverviewLibraries(home, ["project-a", "project-b"].map(partition_id => ({
    partition_id, plugins: [{ install_id: A.install_id, manifest: todoManifest }],
  })));
  const services = new PartitionPlatformServices({ home, now: () => new Date("2026-12-01T00:00:00.000Z"), assembly: { acquire: async () => { throw new Error("never woken"); } } });
  try {
    // Assistant only granted project-a's due_at: project-b must NOT be refreshed or opened, and row `no-due` (empty allowed fields) must be dropped without leaking row_id!
    const { items: rows } = services.readOverview(personalAssistant, libraries, () => ({ readable: ["project-a", "project-b"], grants: [{ partition_id: "project-a", fields: ["due_at"] }] }));
    assert.deepEqual(rows.map(row => row.row_id), ["earlier-plus8", "later-z"], "UTC chronological order across timezones, and empty-fields row `no-due` suppressed");
    assert.deepEqual(services.due.entries().items, [], "unauthorized partition project-b was never refreshed by assistant read");
    // Now person reads both partitions: project-b is finally refreshed.
    const all = services.readOverview(localPerson, libraries, () => ({ readable: ["project-a", "project-b"], grants: [] }));
    assert.equal(all.items.length, 4);
    assert.deepEqual(services.due.entries().items.map(entry => entry.partition_id), ["project-b"]);
  } finally { services.close(); }
}));

test("B2R-07 rebuilding A and C leaves B visible under its current fields; disabled sources stay removed", async () => withHome(async home => {
  const observation = createHostObservation(realpathSync(home));
  const ids = ["a", "b", "c"];
  for (const id of ids) writeOverviewTasks(home, id, [{ id, title: id, due_at: "2027-01-01T09:00:00Z" }]);
  const libraries = partitionOverviewLibraries(home, ids.map(partition_id => ({ partition_id, plugins: [{ install_id: A.install_id, manifest: todoManifest }] })));
  const services = new PartitionPlatformServices({ home, assembly: { acquire: async () => { throw new Error("unexpected wake"); } } });
  try {
    let granted = ids;
    const read = () => services.readOverview(personalAssistant, libraries, () => ({
      readable: ids, grants: granted.map(id => ({ partition_id: id, fields: id === "b" ? ["due_at"] : ["title"] })),
    }));
    assert.equal((await refreshedOverview(read)).items.length, 3);
    for (const id of ["a", "c"]) services.overview.markDirty(id);
    const partial = read();
    assert.equal(partial.updating, true);
    assert.deepEqual(partial.items.map(row => [row.partition_id, row.fields]), [["b", { due_at: "2027-01-01T09:00:00Z" }]]);
    granted = ["b"];
    services.pluginDisabled(A.install_id, "c");
    assert.deepEqual(read(), { items: partial.items, next_cursor: null }, "the caller learns nothing about a revoked project's pending rebuild");
    await new Promise<void>(resolve => setImmediate(() => setImmediate(resolve)));
    const cached = openOverviewIndex({ homeDirectory: home, partitionRoot });
    try { assert.equal(cached.state("c", A.install_id), null, "a queued refresh cannot revive a disabled installation"); }
    finally { cached.close(); }
    assert.deepEqual(read(), { items: partial.items, next_cursor: null });
    observation.layer.flush();
    const records = observed(observation.layer, db => readRecords(db, { fact: "home.overview_rebuild" }))!.value;
    assert.deepEqual(records.map(record => record.detail.refreshed).sort(), [1, 3]);
    assert.ok(records.every(record => record.detail.failed === 0 && record.outcome === "succeeded"));
  } finally { services.close(); observation.close(); }
}));

test("UPP-34 113 item 20 S2 a partition whose plugins cannot be told now keeps its rows and reminders and stays marked; one deleted while queued is not read back", async () => withHome(async home => {
  const partitions = ["project-a", "project-b", "project-c"];
  for (const partition of partitions) writeOverviewTasks(home, partition, [{ id: partition, title: partition, remind_at: "2026-12-01T08:00:00.000Z" }]);
  const libraries = partitionOverviewLibraries(home, partitions.map(partition_id => ({ partition_id, plugins: [{ install_id: A.install_id, manifest: todoManifest }] })));
  let catalogReadable = true;
  const services = new PartitionPlatformServices({
    home,
    now: () => new Date("2026-12-01T07:00:00.000Z"),
    libraries: partitionId => {
      if (!catalogReadable) throw new Error("the catalog cannot be read now");
      return libraries.filter(library => library.partition_id === partitionId);
    },
    assembly: { acquire: async () => { throw new Error("never woken"); } },
  });
  const index = () => openOverviewIndex({ homeDirectory: home, partitionRoot });
  try {
    const read = (readable: readonly string[]) => () => services.readOverview(localPerson, libraries, () => ({ readable, grants: [] }));
    assert.equal((await refreshedOverview(read(partitions))).items.length, 3);
    assert.equal(services.due.entries().items.length, 3);
    // A sync lands in A while its installations cannot be told: that is not "gone". Nothing is cleared, and A stays marked for the next open.
    writeOverviewTasks(home, "project-a", [{ id: "project-a", title: "改过", remind_at: "2026-12-01T09:00:00.000Z" }]);
    catalogReadable = false;
    services.partitionChanged("project-a");
    assert.deepEqual(services.due.entries().items.map(entry => entry.partition_id).sort(), partitions, "every reminder is still there");
    // A's rows are kept in the index, only hidden from a read while A is marked (the read-time rule as it stands).
    const search = new DatabaseSync(homeSqlitePath(home, "search"), { readOnly: true });
    try {
      assert.deepEqual(search.prepare("SELECT partition_id FROM overview_rows ORDER BY partition_id").all().map(row => row.partition_id), partitions, "every overview row is still there");
    } finally { search.close(); }
    const kept = index();
    try { assert.deepEqual(kept.state("project-a", A.install_id), { dirty: true }, "A is still marked"); } finally { kept.close(); }
    catalogReadable = true;
    // B and C are queued behind A; B's partition is deleted before its turn comes.
    services.overview.markDirty("project-b");
    services.overview.markDirty("project-c");
    assert.deepEqual(read(partitions)().refreshing?.slice().sort(), partitions, "three stale libraries go to the backlog");
    forgetPartitionPlatformRecords(home, "project-b");
    const after = await refreshedOverview(read(["project-a", "project-c"]));
    assert.deepEqual(after.items.map(row => row.fields.title).sort(), ["project-c", "改过"]);
    const cleared = index();
    try {
      assert.equal(cleared.state("project-b", A.install_id), null, "the deleted partition was not read back in by the backlog");
      assert.deepEqual(cleared.rows({ partitions: ["project-b"], kinds: ["task"], page_size: 10 }).items, []);
    } finally { cleared.close(); }
    assert.deepEqual(services.due.entries().items.map(entry => entry.partition_id).sort(), ["project-a", "project-c"], "nor its reminder");
  } finally { services.close(); }
}));

test("UPP-34 113 item 20 S2 a plugin write the overview cannot join is still marked before it commits: through the running services, through the index when none run, never on a rollback", async () => withHome(async home => {
  writeOverviewTasks(home, "project-a", [{ id: "a1", title: "A", remind_at: null }]);
  const libraries = partitionOverviewLibraries(home, [{ partition_id: "project-a", plugins: [{ install_id: A.install_id, manifest: todoManifest }] }]);
  const marked = () => {
    const index = openOverviewIndex({ homeDirectory: home, partitionRoot });
    try { return index.state("project-a", A.install_id)?.dirty; } finally { index.close(); }
  };
  // One plugin write on the library, as the Host's database clients run it: the joiner is told of the write inside the transaction.
  const write = (joiner: ReturnType<typeof overviewWriteJoiner>, fails = false) => {
    const library = openTodoLibrary(home, "project-a");
    const db = library.writer;
    try {
      runLibraryTransaction({ exec: sql => db.exec(sql), inTransaction: () => db.isTransaction }, hooks => {
        db.exec("CREATE TABLE IF NOT EXISTS plugin_notes (id INTEGER PRIMARY KEY)");
        db.prepare("INSERT INTO plugin_notes DEFAULT VALUES").run();
        joiner(hooks);
        if (fails) throw new Error("the plugin's write fails");
      });
    } finally { library.close(); }
  };
  const untold = () => { throw new Error("the library cannot be told now"); };
  const services = new PartitionPlatformServices({
    home,
    libraries: partitionId => libraries.filter(library => library.partition_id === partitionId),
    assembly: { acquire: async () => { throw new Error("never woken"); } },
  });
  const read = () => services.readOverview(localPerson, libraries, () => ({ readable: ["project-a"], grants: [] }));
  try {
    await refreshedOverview(read);
    assert.equal(marked(), false, "read once: current");
    assert.throws(() => write(overviewWriteJoiner(home, "project-a", A.install_id, untold), true), /the plugin's write fails/);
    assert.equal(marked(), false, "a rolled-back write leaves no mark");
    write(overviewWriteJoiner(home, "project-a", A.install_id, untold));
    assert.equal(marked(), true, "services running, library not told: the installation is marked through the services");
    await refreshedOverview(read);
    assert.equal(marked(), false);
  } finally { services.close(); }
  assert.equal(runningPartitionPlatformServices(home), undefined);
  const joiner = overviewWriteJoiner(home, "project-a", A.install_id, () => libraries[0]);
  assert.throws(() => write(joiner, true), /the plugin's write fails/);
  assert.equal(marked(), false, "a rolled-back write leaves no mark");
  write(joiner);
  assert.equal(marked(), true, "no services running: the partition is marked through the index (markPartitionChanged)");
}));

test("UPP-34 overview index preserves rows on non-ENOENT read errors, clears only on ENOENT, and self-heals a corrupt search.db", async () => withHome(async home => {
  writeOverviewTasks(home, "project-a", [{ id: "keep-me", title: "保留", remind_at: "2026-12-01T08:00:00.000Z" }]);
  const libraries = partitionOverviewLibraries(home, [{ partition_id: "project-a", plugins: [{ install_id: A.install_id, manifest: todoManifest }] }]);
  const services = new PartitionPlatformServices({ home, now: () => new Date("2026-12-01T07:00:00.000Z"), assembly: { acquire: async () => { throw new Error("unused"); } } });
  try {
    assert.equal(services.readOverview(localPerson, libraries, () => ({ readable: ["project-a"], grants: [] })).items.length, 1);
    assert.equal(services.due.entries().items.length, 1);
    // Corrupt the partition library file (non-ENOENT failure): refresh must return null, keep existing rows & reminders, and stay dirty.
    const original = readFileSync(libraries[0]!.path);
    writeFileSync(libraries[0]!.path, "not-a-valid-sqlite-file");
    services.partitionChanged("project-a");
    assert.deepEqual(services.overview.refresh(libraries[0]!).next(), { done: true, value: null }, "corrupt library returns null instead of wiping rows");
    assert.deepEqual(services.readOverview(localPerson, libraries, () => ({ readable: ["project-a"], grants: [] })),
      { items: [], next_cursor: null, unavailable: ["project-a"] }, "a failed source stays out of the answer and stops the progress poll");
    await assert.rejects(() => services.overviewRow(libraries[0]!, "task", "keep-me"), { code: "actions.plugin_unavailable" });
    assert.equal(services.due.entries().items.length, 1, "existing reminder preserved");
    writeFileSync(libraries[0]!.path, original);
    assert.equal((await services.overviewRow(libraries[0]!, "task", "keep-me"))?.fields.title, "保留", "due delivery recovers without a UI read");
    // Remove the library file (genuine ENOENT): refresh clears rows and reminders.
    rmSync(libraries[0]!.path, { force: true });
    assert.deepEqual(services.overview.refresh(libraries[0]!).next(), { done: true, value: 0 }, "missing library (ENOENT) treated as empty");
    assert.equal(services.due.entries().items.length, 0);
  } finally { services.close(); }

  // Corrupt search/search.db: openOverviewIndex recovers cleanly instead of failing.
  const searchPath = homeSqlitePath(home, "search");
  mkdirSync(dirname(searchPath), { recursive: true });
  writeFileSync(searchPath, "corrupted-search-db-bytes");
  const healed = openOverviewIndex({ homeDirectory: home, partitionRoot });
  try {
    assert.deepEqual(healed.rows({ partitions: ["project-a"], kinds: ["task"], page_size: 10 }).items, []);
  } finally { healed.close(); }
}));

test("UPP-34 overviewRows remove/removePrefix and real EvidenceContentStore disk collection", async () => withHome(home => {
  ensurePartition(home, "project-a");
  const library = openTodoLibrary(home, "project-a");
  try {
    const db = library.writer;
    const tx = {
      get: (sql: string, values: readonly unknown[] = []) => (db.prepare(sql).get(...(values as never[])) ?? null) as never,
      all: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).all(...(values as never[])) as never,
      run: (sql: string, values: readonly unknown[] = []) => db.prepare(sql).run(...(values as never[])),
      savepoint: () => { throw new Error("unused"); },
    };
    const helper = overviewRows(tx as never);
    const at = "2026-11-24T09:00:00.000Z";
    helper.upsert("event", { row_id: "series-1/2026-12-01", title: "周会", starts_at: at, time_zone: "UTC", updated_at: at });
    helper.upsert("event", { row_id: "series-1/2026-12-08", title: "周会", starts_at: at, time_zone: "UTC", updated_at: at });
    helper.upsert("event", { row_id: "single-1", title: "单次", starts_at: at, time_zone: "UTC", updated_at: at });
    helper.removePrefix("event", "series-1/");
    assert.deepEqual(db.prepare(`SELECT row_id FROM ${OVERVIEW_TABLE} ORDER BY row_id`).all().map(r => r.row_id), ["single-1"]);
    helper.remove("event", "single-1");
    assert.deepEqual(db.prepare(`SELECT row_id FROM ${OVERVIEW_TABLE}`).all(), []);
    assert.throws(() => helper.removePrefix("event", ""), { code: "actions.input_invalid" });
  } finally { library.close(); }

  // Real disk blob pool via createEvidenceContentStore + EvidenceLedger.
  const secrets = new Map<string, string>();
  const secretStore: SecretStore = {
    put: (k, v) => { secrets.set(k, v); },
    get: k => secrets.get(k) ?? null,
    delete: k => { secrets.delete(k); },
    createIfAbsent: (k, v) => { if (secrets.has(k)) return false; secrets.set(k, v); return true; },
    deleteIfPresent: k => secrets.delete(k),
    backend: () => ({ kind: "env-key+aes-gcm", label: "memory", masterKeyExternal: true, formatVersion: 1 }),
  };
  const contentStore = createEvidenceContentStore({ rootDirectory: join(home, "evidence-blobs"), secretStore });
  const bodyA = contentStore.write("第一段证据正文").contentRef;
  const bodyB = contentStore.write("第二段跨分区证据正文").contentRef;
  const ledger = openEvidenceLedger(home);
  try {
    ledger.hold({ partition_id: "project-a", owner_install: A.install_id, holder_key: "doc:1" }, [bodyA, bodyB]);
    ledger.hold({ partition_id: "project-b", owner_install: A.install_id, holder_key: "doc:2" }, [bodyB]);
    const result = ledger.forgetAndCollect(contentStore, { partition_id: "project-a" });
    assert.deepEqual(result, { deleted: [bodyA], kept: [bodyB] });
    assert.equal(contentStore.has(bodyA), false, "unreferenced blob removed from disk");
    assert.equal(contentStore.has(bodyB), true, "blob still held in project-b kept on disk");
    assert.equal(contentStore.read(bodyB), "第二段跨分区证据正文");
  } finally { ledger.close(); }
}));

test("UPP-34 parsePluginManifest validates databases.partition SQL safety, overview_projection.title_text, market, dependencies and push", () => {
  const base = (extra: Record<string, unknown> = {}) => ({
    plugin_uuid: TODO_PLUGIN,
    name: "Sample Todo",
    publisher: { publisher_id: "pub-1" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [
      { permission: "todo:read", reason: "read todos" },
      { permission: "todo:write", reason: "write todos" },
    ],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "sample-todo" } },
    databases: { partition: todoDb },
    ...extra,
  });

  // Valid unified partition manifest with literal/own-key title_text, market, and dependencies (enable_with).
  const parsed = parsePluginManifest(base({
    overview_projection: { kinds: ["task", "event"], rolling_window: true, event_window_days: 120, title_text: { key: "sample-todo.overview.title" } },
    market: { category: "plan" },
    dependencies: [{ plugin_uuid: "fd13733d-67b3-4d9b-a111-ebe0b8febb87", enable_with: true, reason: "提供日程同步" }],
  }));
  assert.equal(parsed.market?.category, "plan");
  assert.equal(parsed.overview_projection?.rolling_window, true);
  assert.equal(parsed.overview_projection?.event_window_days, 120);
  for (const days of [-1, 0, 1.5, "30"]) {
    assert.throws(() => parsePluginManifest(base({ overview_projection: { kinds: ["event"], event_window_days: days } })), declarationRefusal(/event_window_days/u));
  }
  assert.throws(() => assertContributionMatchesManifest(parsed, {}), { code: "plugin.contribution_unredeemed" });
  assert.doesNotThrow(() => assertContributionMatchesManifest(parsed, { onDue: async () => ({}) }));
  assert.throws(() => parsePluginManifest(base({ overview_projection: { kinds: ["event"], rolling_window: "yes" } })), declarationRefusal(/rolling_window/u));
  assert.deepEqual(parsed.overview_projection?.title_text, { key: "sample-todo.overview.title" });
  assert.doesNotThrow(() => parsePluginManifest(base({ overview_projection: { kinds: ["task"], title_text: { literal: "待办" } } })), "literal TextRef accepted consistently");
  assert.doesNotThrow(() => parsePluginManifest(base({ overview_projection: { kinds: ["task"], title_text: { key: "common.control.confirm" } } })), "common key accepted");

  // directoryPackProblems enforces default-locale presence for overview_projection.title_text.
  const missingKey = directoryPackProblems(parsed, { format_version: 1, owner: TODO_PLUGIN, locale: "zh", messages: {} }, "locales/zh.json");
  assert.equal(missingKey.length, 1);
  assert.equal(missingKey[0]!.key, "sample-todo.overview.title");
  assert.deepEqual(directoryPackProblems(parsed, { format_version: 1, owner: TODO_PLUGIN, locale: "zh", messages: { "sample-todo.overview.title": "待办" } }, "locales/zh.json"), []);

  // Invalid overview_projection.title_text rejected uniformly.
  assert.throws(() => parsePluginManifest(base({ ui: { contributions: [] }, overview_projection: { kinds: ["task"], title_text: { key: "sample-todo.overview.title" } } })), declarationRefusal(/ui\.locales/u));
  assert.throws(() => parsePluginManifest(base({ overview_projection: { kinds: ["task"], title_text: { key: "other.overview.title" } } })), declarationRefusal(/a key of this plugin/u));
  assert.throws(() => parsePluginManifest(base({ overview_projection: { kinds: ["task"], title_text: { key: "sample-todo.overview.title", args: [{ name: "n", kind: "number", number: 1 }] } } })), declarationRefusal(/takes no arguments/u));
  assert.throws(() => parsePluginManifest(base({ overview_projection: { kinds: ["task"], title_text: { key: "sample-todo.overview.title", fallback: "备选" } } })), declarationRefusal(/takes no arguments or separate fallback text/u));
  assert.throws(() => parsePluginManifest(base({ overview_projection: { kinds: ["task"], title_text: { literal: "多行\n标题" } } })), declarationRefusal(/must be one line/u));

  // databases.home is retired under SLIM-05.2; only databases.partition is accepted.
  assert.throws(() => parsePluginManifest(base({ databases: { partition: todoDb, home: todoDb } })), declarationRefusal(/can only declare partition/u, "plugin.manifest_invalid"));
  for (const [why, badSql] of [
    ["DROP TABLE", "CREATE TABLE todos (id TEXT PRIMARY KEY); DROP TABLE other;"],
    ["ATTACH DATABASE", "ATTACH DATABASE ':memory:' AS x; CREATE TABLE todos (id TEXT PRIMARY KEY);"],
    ["PRAGMA", "PRAGMA foreign_keys = OFF; CREATE TABLE todos (id TEXT PRIMARY KEY);"],
    ["CREATE TRIGGER", "CREATE TABLE todos (id TEXT PRIMARY KEY); CREATE TRIGGER t AFTER INSERT ON todos BEGIN SELECT 1; END;"],
    ["db-qualified table", "CREATE TABLE main.todos (id TEXT PRIMARY KEY);"],
    ["CREATE TABLE AS SELECT", "CREATE TABLE todos AS SELECT 1 AS id;"],
    ["unclosed comment", "/* unclosed CREATE TABLE todos (id TEXT PRIMARY KEY);"],
  ] as const) {
    assert.throws(() => parsePluginManifest(base({ databases: { partition: { ...todoDb, schema: badSql } } })), declarationRefusal(/databases\.partition\.schema/u, "plugin.manifest_invalid"), why);
  }

  // market, dependencies, and push checks.
  assert.throws(() => parsePluginManifest(base({ market: { category: "unknown" } })), declarationRefusal(/market/u));
  assert.throws(() => parsePluginManifest(base({ dependencies: [{ plugin_uuid: TODO_PLUGIN, reason: "self" }] })), declarationRefusal(/cannot list the plugin itself/u));
  assert.throws(() => parsePluginManifest(base({ dependencies: [{ plugin_uuid: "fd13733d-67b3-4d9b-a111-ebe0b8febb87", reason: "   " }] })), declarationRefusal(/reason/u));
  for (const push of [null, {}, { kinds: [] }, { kinds: "todo" }]) {
    assert.throws(() => parsePluginManifest(base({ push })), declarationRefusal(/push.*kinds/u));
  }
});

test("UPP-31 AP-08 DueTimer.close stops remaining wakes, drain settles in-flight wake before db.close, and synchronous db.close during wake never records a false failure", async () => withHome(async home => {
  const now = new Date("2026-11-24T10:00:00.000Z");

  // Case 1: close() + drain() lets in-flight wake settle before due.close(), and skips queued entry 2.
  {
    const due = openDueRegistry(home, { now: () => now });
    due.register(A, { entry_key: "r1", due_at: "2026-11-24T09:58:00.000Z" });
    due.register(A, { entry_key: "r2", due_at: "2026-11-24T09:59:00.000Z" });
    const woken: string[] = [], failures: string[] = [];
    const wakeEntered = Promise.withResolvers<void>(), releaseWake = Promise.withResolvers<void>();
    const timer = new DueTimer(due, {
      now: () => now,
      failed: entry => { failures.push(entry!.entry_key); },
      wake: async entry => {
        woken.push(entry.entry_key);
        if (entry.entry_key === "r1") { wakeEntered.resolve(); await releaseWake.promise; }
      },
    });
    const firing = timer.fire();
    await wakeEntered.promise;
    timer.close();
    releaseWake.resolve();
    await timer.drain();
    await firing;
    assert.deepEqual(woken, ["r1"], "entry r2 is never woken after close()");
    assert.deepEqual(failures, [], "in-flight r1 settles cleanly with zero false failures");
    assert.deepEqual(due.entries().items.map(entry => entry.entry_key), ["r2"], "r1 settled before db.close so it will not ring twice on restart");
    due.close();
  }

  // Case 2: synchronous close() + due.close() while wake is in flight suppresses closed-DB settle crash and false failure callback.
  {
    const due = openDueRegistry(home, { now: () => now });
    const failures: string[] = [];
    const wakeEntered = Promise.withResolvers<void>(), releaseWake = Promise.withResolvers<void>();
    const timer = new DueTimer(due, {
      now: () => now,
      failed: entry => { failures.push(entry!.entry_key); },
      wake: async () => { wakeEntered.resolve(); await releaseWake.promise; },
    });
    const firing = timer.fire();
    await wakeEntered.promise;
    timer.close();
    due.close();
    releaseWake.resolve();
    await firing;
    assert.deepEqual(failures, [], "post-close closed-DB settle does not trigger failed callback");
  }
}));

// S-98 through a real Host: a plugin's partition instance is given `services.evidence` (batch 109: holds are recorded per partition and
// installation). Since batch 109-3 a plugin runs once per partition, so the probe below is one project instance; these proofs moved here
// from the retired dual-instance services test, without its Home half.
const EVIDENCE_PROBE = "7567d16d-7aae-4bcb-81d5-076109996054";
type EvidenceUse = (services: PluginHostServices, caller: ActionExecutionContext) => unknown;
type EvidenceOutcome = { outcome: string; message?: string; value?: unknown };

function evidenceProbe() {
  const action = (name: string, operation: "command" | "query" = "command", permissions: readonly string[] = ["evidence:collect"]): ActionDefinition => ({
    capability_id: `evidenceprobe.${name}`, operation,
    action: { title: name, description: "Evidence probe", kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: ["user"],
      permissions: [...permissions], scheduling: "concurrent", subject_kinds: [], input_schema: { type: "object" } } });
  // A command declaring `evidence:collect`, a query declaring it, and a command declaring something else (S-98's two refusals).
  const actions = { command: action("command"), query: action("query", "query"), undeclared: action("undeclared", "command", ["storage:private"]) };
  const manifest: PluginManifest = { plugin_uuid: EVIDENCE_PROBE, name: "evidenceprobe",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", "evidence:collect"].map(permission => ({ permission, reason: "Evidence probe" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: Object.values(actions) };
  let services: PluginHostServices | undefined, next: EvidenceUse | undefined;
  const definition: PluginDefinition = { manifest, async start(context) {
    services = context.services;
    const handle = async (caller: ActionExecutionContext): Promise<EvidenceOutcome> => {
      const use = next; next = undefined;
      try { return { outcome: "ok", value: await use!(services!, caller) ?? null }; }
      catch (error) { return error instanceof Error && "code" in error ? { outcome: String(error.code), message: error.message } : { outcome: "error", message: String(error) }; }
    };
    return { actions: Object.values(actions).map(item => ({ ...item, handle })) };
  } };
  return { actions, definition, use(run: EvidenceUse) { next = run; } };
}

async function openEvidenceProbe(t: TestContext) {
  const probe = evidenceProbe();
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await home.createProject("Evidence");
  const context = await home.host.localPersonContext(project.reference), client = home.host.actionClient(project.reference);
  const run = async (inside: keyof typeof probe.actions, use: EvidenceUse) => { probe.use(use); return await client.invoke(context, probe.actions[inside], {}) as EvidenceOutcome; };
  const bodies = runWithMolisWorkHome(home.home, () => createEvidenceContentStore());
  return { run, bodies, home: home.home, partition: project.project_id };
}

test("S-98: a partition instance is given services.evidence, and a body another holder keeps stays", { timeout: 60_000 }, async t => {
  const { run, bodies } = await openEvidenceProbe(t);
  const shared = bodies.write("shared body").contentRef, mine = bodies.write("only mine").contentRef, foreign = "research:not-a-body-of-this-store";
  assert.deepEqual(await run("command", services => services.evidence!.hold("source-a", [shared, mine])), { outcome: "ok", value: { held: 2 } });
  assert.deepEqual(await run("command", services => services.evidence!.hold("source-b", [shared])), { outcome: "ok", value: { held: 1 } });
  // Only the store's own body references are taken: a research package's material is its library's, not a body here.
  assert.equal((await run("command", services => services.evidence!.release("source-a", [mine, foreign]))).outcome, "actions.input_invalid");
  assert.ok(bodies.has(mine), "a refused request gives nothing back");
  assert.deepEqual(await run("command", services => services.evidence!.release("source-a", [shared, mine, shared])),
    { outcome: "ok", value: { holds_released: 2, bodies_deleted: 1, bodies_kept: 1 } });
  assert.deepEqual([bodies.has(shared), bodies.has(mine)], [true, false], "the body another holder keeps stays, the one nothing holds goes");
  // Reclaiming gives back only the named holds of one holder; then nothing holds the shared body and it goes.
  assert.deepEqual(await run("command", services => services.evidence!.reclaim("source-b", [shared])), { outcome: "ok", value: { holds_released: 1, bodies_deleted: 1, bodies_kept: 0 } });
  assert.equal(bodies.has(shared), false);
  // The request is closed: a holder key of 1 to 200 characters and a list of the store's own references (however many, each well formed).
  assert.equal((await run("command", services => services.evidence!.release("", []))).outcome, "actions.input_invalid");
  assert.equal((await run("command", services => services.evidence!.hold("x".repeat(201), []))).outcome, "actions.input_invalid");
  assert.equal((await run("command", services => services.evidence!.release("source-a", Array.from({ length: 5_001 }, (_, index) => `x${index}`)))).outcome, "actions.input_invalid");
});

test("S-98: a valid 5001-reference batch persists across reopen, preserves shared content, and rejects an invalid tail atomically", { timeout: 60_000 }, async t => {
  const { run, home, partition, bodies } = await openEvidenceProbe(t);
  const shared = bodies.write("also used in a report").contentRef;
  const refs = [...Array.from({ length: 5_000 }, (_, i) => ref(i + 1)), shared];
  const hold = (items: string[]) => run("command", services => services.evidence!.hold("many", items));
  assert.equal((await hold(["invalid-reference"])).outcome, "actions.input_invalid");
  assert.equal((await hold([...refs.slice(0, -1), "invalid-reference"])).outcome, "actions.input_invalid");
  assert.deepEqual(await hold(refs), { outcome: "ok", value: { held: refs.length } });
  assert.deepEqual(await hold(refs), { outcome: "ok", value: { held: 0 } });
  using reopened = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
  const rows = reopened.prepare("SELECT content_ref FROM evidence_holds WHERE partition_id = ? AND holder_key = ? ORDER BY content_ref").all(partition, "many");
  assert.deepEqual(rows.map(row => row.content_ref), [...refs].sort());
  assert.deepEqual(await run("command", services => services.evidence!.hold("report", [shared])), { outcome: "ok", value: { held: 1 } });
  const release = await run("command", services => services.evidence!.release("many", refs));
  assert.equal(release.outcome, "ok");
  assert.equal((release.value as { holds_released: number }).holds_released, refs.length);
  assert.equal(bodies.has(shared), true);
  assert.deepEqual(reopened.prepare("SELECT holder_key FROM evidence_holds WHERE partition_id = ? AND content_ref = ?").all(partition, shared).map(row => row.holder_key), ["report"]);
  assert.deepEqual(await run("command", services => services.evidence!.reclaim("report", [shared])),
    { outcome: "ok", value: { holds_released: 1, bodies_deleted: 1, bodies_kept: 0 } });
  assert.equal(bodies.has(shared), false);
});

test("S-98: a services.evidence handle kept past its call is refused outside every action and deletes nothing", { timeout: 60_000 }, async t => {
  const { run, bodies } = await openEvidenceProbe(t);
  const body = bodies.write("kept body").contentRef;
  let kept: PluginHostServices["evidence"];
  await run("command", services => { kept = services.evidence; return null; });
  await assert.rejects(kept!.release("source-a", [body]), { code: "actions.forbidden" });
  await assert.rejects(kept!.reclaim("source-a", [body]), { code: "actions.forbidden" });
  assert.ok(bodies.has(body), "a call outside every action deleted nothing");
});

test("S-98: a read-only call can neither hold nor give back, an action that does not declare evidence:collect cannot give back, and neither deletes anything", { timeout: 60_000 }, async t => {
  const { run, bodies } = await openEvidenceProbe(t);
  const body = bodies.write("held body").contentRef, loose = bodies.write("loose body").contentRef;
  assert.deepEqual(await run("command", services => services.evidence!.hold("source-held", [body])), { outcome: "ok", value: { held: 1 } });
  for (const inside of ["query", "undeclared"] as const) {
    for (const [name, use] of [
      ["hold", (services: PluginHostServices) => services.evidence!.hold("source-new", [loose])],
      ["release", (services: PluginHostServices) => services.evidence!.release("source-held", [body, loose])],
      ["reclaim", (services: PluginHostServices) => services.evidence!.reclaim("source-held", [body])],
    ] as const) {
      // The declaration is asked of the calls that delete; a hold deletes nothing, so only a read-only call is refused it.
      if (inside === "undeclared" && name === "hold") continue;
      const answer = await run(inside, use);
      assert.equal(answer.outcome, "actions.forbidden", `${inside} ${name}: ${JSON.stringify(answer)}`);
      assert.match(answer.message!, inside === "query" ? /^Read-only call cannot/ : /evidence:collect/, `${inside} ${name}`);
    }
  }
  assert.deepEqual([bodies.has(body), bodies.has(loose)], [true, true], "the refused calls deleted nothing");
  // Nothing was recorded or given back: the held body is still held, and the refused hold left the loose body unheld.
  assert.deepEqual(await run("command", services => services.evidence!.release("source-held", [body, loose])),
    { outcome: "ok", value: { holds_released: 1, bodies_deleted: 2, bodies_kept: 0 } });
});

test("S-98: a hold or a release still running after its action ended waits for the action's beforeEffect and records nothing", { timeout: 60_000 }, async t => {
  const { run, bodies } = await openEvidenceProbe(t);
  const body = bodies.write("late body").contentRef, held = bodies.write("held body").contentRef;
  assert.deepEqual(await run("command", services => services.evidence!.hold("source-held", [held])), { outcome: "ok", value: { held: 1 } });
  // The work starts inside the action and reaches the ledger only after the action answered: its call is over, so its beforeEffect refuses.
  let release!: () => void;
  const ended = new Promise<void>(resolve => { release = resolve; });
  let lateHold!: Promise<unknown>, lateRelease!: Promise<unknown>;
  assert.deepEqual(await run("command", services => {
    lateHold = (async () => { await ended; return services.evidence!.hold("source-late", [body]); })();
    lateRelease = (async () => { await ended; return services.evidence!.release("source-held", [held]); })();
    lateHold.catch(() => undefined); lateRelease.catch(() => undefined);
    return null;
  }), { outcome: "ok", value: null });
  release();
  await assert.rejects(lateHold, { code: "actions.expired" }, "a hold after its call ended is refused");
  await assert.rejects(lateRelease, { code: "actions.expired" }, "a release after its call ended is refused");
  assert.ok(bodies.has(held), "the refused release deleted nothing");
  // Nothing was recorded for the late hold: giving its holder's holds back finds none, and the body nobody holds goes.
  assert.deepEqual(await run("command", services => services.evidence!.release("source-late", [body])),
    { outcome: "ok", value: { holds_released: 0, bodies_deleted: 1, bodies_kept: 0 } });
});

test("BL-partition-library-old-open: openPartitionPluginDatabase pools under its Home, closes on releaseHeldHomeSqlite, and reopens after unlink", async () => withHome(async home => {
  ensurePartition(home, "project-a");
  const manifest: PluginManifest = {
    plugin_uuid: TODO_PLUGIN, name: "Todo", publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "storage:private", reason: "db" }, { permission: "todo:read", reason: "r" }, { permission: "todo:write", reason: "w" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    databases: { partition: todoDb },
  };
  const scope = partitionPluginScope(home, "project-a", TODO_PLUGIN, A.install_id);
  const instance = { install_id: A.install_id, installation_generation: "1" };
  const capture = () => {
    let borrowed: PartitionLibrary | undefined;
    const opened = openPartitionPluginDatabase(scope, home, manifest, () => {}, instance, (_path, open) => {
      borrowed = open();
      return { db: borrowed, release: () => borrowed!.close() };
    });
    return { opened, borrowed: borrowed! };
  };
  const first = capture();
  await first.opened.client.transaction(tx => tx.run("INSERT INTO todos (id) VALUES (?)", ["t-1"]));
  first.opened.close();
  // Pooled connection stays open until idle or releaseHeldHomeSqlite, and is shared on immediate reopen.
  const second = capture();
  assert.equal(second.borrowed.writer, first.borrowed.writer, "reopen within idle window shares the Home's pooled connection");
  assert.deepEqual(second.opened.client.all("SELECT id FROM todos").map(r => r.id), ["t-1"]);
  releaseHeldHomeSqlite(home);
  assert.equal(second.borrowed.writer.isOpen, false, "releaseHeldHomeSqlite closes the Home's pooled partition libraries together");
  assert.equal(second.borrowed.reader.isOpen, false);
  second.opened.close();
  // Reopening after releaseHeldHomeSqlite opens fresh handles and preserves data.
  const third = capture();
  assert.notEqual(third.borrowed.writer, first.borrowed.writer);
  assert.deepEqual(third.opened.client.all("SELECT id FROM todos").map(r => r.id), ["t-1"]);
  third.opened.close();
  // Removing the file on disk while idle forces a fresh open instead of reusing an unlinked descriptor.
  for (const suffix of ["", "-wal", "-shm"]) rmSync(scope.libraryPath() + suffix, { force: true });
  const fourth = capture();
  try {
    assert.deepEqual(fourth.opened.client.all("SELECT id FROM todos"), []);
  } finally {
    fourth.opened.close();
    releaseHeldHomeSqlite(home);
  }
}));

test("C-09 & seam: openPartitionPluginDatabase refuses missing partition without creating it, and closePartitionLibraries evicts only the target partition", async () => withHome(async home => {
  const manifest: PluginManifest = {
    plugin_uuid: TODO_PLUGIN, name: "Todo", publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "storage:private", reason: "db" }, { permission: "todo:read", reason: "r" }, { permission: "todo:write", reason: "w" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    databases: { partition: todoDb },
  };
  const missingScope = partitionPluginScope(home, "deleted-project", TODO_PLUGIN, A.install_id);
  assert.throws(
    () => openPartitionPluginDatabase(missingScope, home, manifest, () => {}, { install_id: A.install_id, installation_generation: "1" }),
    { code: "actions.forbidden" },
    "missing or deleted partition must fail closed (C-09)",
  );
  assert.equal(existsSync(missingScope.root), false, "failed open must never recreate the deleted partition directory");

  ensurePartition(home, "project-a");
  ensurePartition(home, "project-b");
  const scopeA = partitionPluginScope(home, "project-a", TODO_PLUGIN, A.install_id);
  const scopeB = partitionPluginScope(home, "project-b", TODO_PLUGIN, A.install_id);
  const openCapture = (scope: ReturnType<typeof partitionPluginScope>) => {
    let borrowed: PartitionLibrary | undefined;
    const opened = openPartitionPluginDatabase(scope, home, manifest, () => {}, { install_id: A.install_id, installation_generation: "1" }, (_path, open) => {
      borrowed = open();
      return { db: borrowed, release: () => borrowed!.close() };
    });
    opened.close();
    return borrowed!;
  };
  const libA = openCapture(scopeA);
  const libB = openCapture(scopeB);
  assert.equal(libA.writer.isOpen, true);
  assert.equal(libB.writer.isOpen, true);
  closePartitionLibraries(home, partitionRoot(home, "project-a"));
  assert.equal(libA.writer.isOpen, false, "target partition pooled writer is closed immediately");
  assert.equal(libA.reader.isOpen, false, "target partition pooled reader is closed immediately");
  assert.equal(libB.writer.isOpen, true, "sibling partition pooled writer stays open");
  assert.equal(libB.reader.isOpen, true, "sibling partition pooled reader stays open");

  // Non-forced eviction (`releasePartition`) preserves an active lease (e.g. concurrent passivePartitionSync) and closes on release.
  let activeBorrowed: PartitionLibrary | undefined;
  const activeOpened = openPartitionPluginDatabase(scopeA, home, manifest, () => {}, { install_id: A.install_id, installation_generation: "1" }, (_path, open) => {
    activeBorrowed = open();
    return { db: activeBorrowed, release: () => activeBorrowed!.close() };
  });
  closePartitionLibraries(home, partitionRoot(home, "project-a"), { force: false });
  assert.equal(activeBorrowed!.writer.isOpen, true, "active lease is not torn down mid-operation on non-forced eviction");
  assert.deepEqual(activeOpened.client.all("SELECT id FROM todos"), []);

  // C-09 under an active lease: if the partition directory disappears while an active lease exists, a new open still fails closed.
  rmSync(scopeA.root, { recursive: true, force: true });
  assert.throws(
    () => openPartitionPluginDatabase(scopeA, home, manifest, () => {}, { install_id: A.install_id, installation_generation: "1" }),
    { code: "actions.forbidden" },
    "active lease must never bypass C-09 missing-partition refusal",
  );
  activeOpened.close();
  assert.equal(activeBorrowed!.writer.isOpen, false, "deferred close-on-zero shuts down the pooled handle immediately on release");

  // closePluginLibraries closes idle pooled handles for one plugin across all partitions of a Home (used by discardPartitionLibraries before unlink).
  ensurePartition(home, "project-a");
  const beforeDiscardA = openCapture(scopeA);
  const beforeDiscardB = openCapture(scopeB);
  assert.equal(beforeDiscardA.writer.isOpen, true);
  assert.equal(beforeDiscardB.writer.isOpen, true);
  closePluginLibraries(home, TODO_PLUGIN);
  assert.equal(beforeDiscardA.writer.isOpen, false, "closePluginLibraries closes pooled writer in partition A");
  assert.equal(beforeDiscardB.writer.isOpen, false, "closePluginLibraries closes pooled writer in partition B");
  releaseHeldHomeSqlite(home);
}));
