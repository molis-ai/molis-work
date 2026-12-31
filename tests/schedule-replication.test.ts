import assert from "node:assert/strict";
import test from "node:test";
import { LocalSqliteStorage, personalStorageSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { createSchedulePlugin, scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { partitionPluginSyncFixture } from "./fixtures/project-plugin-sync.js";

const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
const projectId = "project-one";
const key = JSON.stringify([projectId, "schedule_task", "task-1"]);

// TSA-03. Use the declared partition library, its tracking triggers and the Runtime sync service.
function fixture() {
  const collectionId = "conversation_tasks";
  const owner = partitionPluginSyncFixture({
    space, projectId, definition: createSchedulePlugin(), collectionId,
  });
  const storage = new LocalSqliteStorage(partitionPluginScope(owner.home, projectId, scheduleManifest.plugin_uuid, `${scheduleManifest.plugin_uuid}-test`).libraryPath());
  return { ...owner, db: storage.db, close() { storage.close(); owner.close(); } };
}

const REPEAT = JSON.stringify({ rule: { unit: "week", every: 1, weekdays: [1] }, start: "2026-10-12", time: "09:30", time_zone: null });
function task(db: SqliteDatabase, enabled = 1, words = { title: "每周回顾", instructions: "检查这周的进展" }) {
  db.prepare("INSERT INTO schedule_tasks (task_id,title,instructions,run_at,repeat,enabled,created_at,updated_at) VALUES (?,?,?,NULL,?,?,?,?)")
    .run("task-1", words.title, words.instructions, REPEAT, enabled, "2026-10-14T00:00:00.000Z", "2026-10-14T00:00:00.000Z");
}
const count = (db: SqliteDatabase, table: string) => db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n;

test("a scheduled task travels with its rule, arrives turned off, and what its runs came to stays on each device", () => {
  const a = fixture(), b = fixture();
  try {
    task(a.db);
    a.db.prepare("INSERT INTO schedule_runs (timer_id,due_at,state,work_id,started_at) VALUES ('task-1','2026-10-12T01:30:00.000Z','opened','work-1','2026-10-12T01:30:00.000Z')").run();
    const mutation = a.replica.next();
    assert.ok(mutation);
    assert.equal(mutation.key, key);
    b.replica.receive({ ...mutation, revision: 1 });
    assert.deepEqual({ ...b.db.prepare("SELECT enabled,title,run_at,repeat FROM schedule_tasks WHERE task_id=?").get("task-1") as object }, { enabled: 0, title: "每周回顾", run_at: null, repeat: REPEAT },
      "two computers would do it twice: which one does is the person's to say");
    assert.deepEqual([Object.keys(mutation.value as object).sort(), count(b.db, "schedule_runs")], [["format", "project", "spaceId", "task"], 0]);
    assert.equal(b.replica.next(), null, "remote restore does not echo");
    a.replica.receive({ ...mutation, revision: 1 });
    assert.deepEqual([a.replica.next(), count(a.db, "schedule_runs")], [null, 1]);
    a.db.prepare("UPDATE schedule_runs SET state='failed'").run();
    assert.equal(a.replica.next(), null, "a run is not an outbound change");
  } finally { a.close(); b.close(); }
});

test("Schedule creation receipts stay local and cannot discard a synced replacement", () => {
  const a = fixture(), b = fixture();
  try {
    task(a.db, 0);
    const keep = (db: SqliteDatabase) => db.prepare("INSERT INTO schedule_changes (change_id,task_id,created_by,after_json,runs_json,created_at) VALUES (?,?,?,?,?,?)")
      .run("local-receipt", "task-1", "actor", JSON.stringify("revision"), "[]", "2026-10-14T00:00:00.000Z");
    keep(a.db);
    const mutation = a.replica.next();
    assert.ok(mutation);
    const { task: wire } = mutation.value as { task: Record<string, unknown> };
    assert.equal("created_by" in wire, false);
    assert.ok(!JSON.stringify(mutation.value).includes("local-receipt"));
    b.replica.receive({ ...mutation, revision: 1 });
    assert.equal(count(b.db, "schedule_changes"), 0);
    keep(b.db);
    const changed = { ...mutation.value as object, task: { ...wire, title: "另一台设备的修改" } };
    b.replica.receive({ ...mutation, operationId: "changed", value: changed, revision: 2 });
    assert.deepEqual([b.replica.conflicts(), count(b.db, "schedule_changes")], [[], 0]);
    keep(b.db);
    b.replica.receive({ ...mutation, operationId: "removed", value: null, revision: 3 });
    assert.deepEqual([count(b.db, "schedule_tasks"), count(b.db, "schedule_changes")], [0, 0]);
  } finally { a.close(); b.close(); }
});

test("a rule this device cannot wait for is refused, and a task that is on here is never changed under it", () => {
  const a = fixture(), b = fixture();
  try {
    task(a.db);
    const mutation = a.replica.next();
    assert.ok(mutation);
    const words = mutation.value as { task: { repeat: string; run_at: string | null } };
    for (const [name, bad] of Object.entries({
      "not a rule": { repeat: "weekly" }, "no weekday": { repeat: REPEAT.replace("[1]", "[]") }, "no such hour": { repeat: REPEAT.replace("09:30", "25:30") },
      "no such zone": { repeat: REPEAT.replace('"time_zone":null', '"time_zone":"Mars/Base"') }, "both a time and a rule": { run_at: "2026-10-14T00:00:00.000Z" }, "neither": { repeat: null },
      "invalid date": { repeat: null, run_at: "2027-02-29T08:00:00.000Z" }, "no zone": { repeat: null, run_at: "2026-10-14T08:00:00" },
      "empty subject": { subject_kind: "risk", subject_id: "" }, "empty kind": { subject_kind: "", subject_id: "risk" }, "empty owner": { set_by: "" },
    })) {
      const c = fixture();
      try {
        c.replica.receive({ ...mutation, value: { ...words, task: { ...words.task, ...bad } }, revision: 1 });
        assert.deepEqual([c.replica.conflicts().length, count(c.db, "schedule_tasks")], [1, 0], name);
        assert.throws(() => c.replica.resolve(key, "remote"), { code: "schedule.sync_invalid" });
      } finally { c.close(); }
    }
    const offset = fixture();
    try {
      const task = { ...words.task, run_at: "2027-02-28T08:00:00+08:00", repeat: null };
      offset.replica.receive({ ...mutation, value: { ...words, task }, revision: 1 });
      assert.equal(offset.db.prepare<[], { run_at: string }>("SELECT run_at FROM schedule_tasks").get()?.run_at, "2027-02-28T00:00:00.000Z");
      assert.equal(task.run_at, "2027-02-28T08:00:00+08:00", "the received record itself stays unchanged");
    } finally { offset.close(); }
    task(b.db);
    b.replica.receive({ ...mutation, revision: 1 });
    assert.deepEqual([b.replica.conflicts().length, b.db.prepare<[], { enabled: number }>("SELECT enabled FROM schedule_tasks").get()?.enabled], [1, 1]);
  } finally { a.close(); b.close(); }
});

test("F-plugins-rest-01: a long title and long words travel whole", () => {
  const a = fixture(), b = fixture();
  try {
    const words = { title: "😀".repeat(80), instructions: "😀".repeat(4_500) };
    task(a.db, 0, words);
    const mutation = a.replica.next();
    assert.ok(mutation);
    b.replica.receive({ ...mutation, revision: 1 });
    assert.deepEqual([b.replica.conflicts(), { ...b.db.prepare("SELECT title,instructions FROM schedule_tasks").get() as object }], [[], words]);
  } finally { a.close(); b.close(); }
});

test("Decision 105: Schedule keeps unknown extra fields across round-trip, local edits, held conflicts and deletion", () => {
  const a = fixture(), b = fixture();
  try {
    task(a.db, 0);
    const first = a.replica.next();
    assert.ok(first);
    const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as {
      format: number; spaceId: string; project: Record<string, unknown>; task: Record<string, unknown>;
    } & Record<string, unknown>;
    const injected = wire(first.value);
    const raw = JSON.stringify(injected.task).slice(1);
    const withUnknown = JSON.parse(
      JSON.stringify({ envelope_note: "newer", ...injected, project: { ...injected.project, project_badge: "v2" }, task: "@" })
        .replace('"task":"@"', `"task":{"future_flag":true,"__proto__":{"polluted":true},${raw}`),
    ) as typeof injected;

    a.replica.receive({ ...first, revision: 1 });
    b.replica.receive({ ...first, value: withUnknown, revision: 1 });
    assert.deepEqual(b.replica.conflicts(), []);
    assert.equal(({} as Record<string, unknown>).polluted, undefined, "__proto__ stays data, never a prototype");
    const columns = (b.db.prepare("PRAGMA table_info(schedule_tasks)").all() as { name: string }[]).map(c => c.name);
    assert.ok(!columns.includes("future_flag") && !columns.includes("__proto__"));

    b.db.prepare("UPDATE schedule_tasks SET title=? WHERE task_id=?").run("本机修改", "task-1");
    const up = b.replica.next();
    assert.ok(up);
    const sent = wire(up.value);
    assert.equal(sent.task.title, "本机修改");
    assert.equal(sent.envelope_note, "newer");
    assert.equal(sent.project.project_badge, "v2");
    assert.equal(sent.task.future_flag, true);
    assert.deepEqual(Object.getOwnPropertyDescriptor(sent.task, "__proto__")?.value, { polluted: true });

    // Acknowledge B's outbound edit before testing remote deletion on B.
    b.replica.acknowledge(up.key, up.operationId, 2);

    // Held conflict keeps unknown fields via readReceived and applies them when remote wins.
    const conflictRemote = wire(up.value);
    conflictRemote.task.title = "远端修订";
    conflictRemote.task.future_flag = "from-conflict";
    a.db.prepare("UPDATE schedule_tasks SET title=? WHERE task_id=?").run("A 本地", "task-1");
    a.replica.receive({ ...up, operationId: "conflict-op", revision: 2, value: conflictRemote });
    assert.equal(a.replica.counts().conflicts, 1);
    a.replica.resolve(key, "remote");
    a.db.prepare("UPDATE schedule_tasks SET title=? WHERE task_id=?").run("A 再改", "task-1");
    const afterResolve = a.replica.next();
    assert.ok(afterResolve);
    const afterWire = wire(afterResolve.value);
    assert.equal(afterWire.task.title, "A 再改");
    assert.equal(afterWire.task.future_flag, "from-conflict");
    assert.equal(afterWire.envelope_note, "newer");

    // Remote deletion clears kept extras.
    const extrasTable = (b.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_replica_extras'").get() as { name: string }).name;
    assert.equal((b.db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 1);
    b.db.prepare("INSERT INTO schedule_pending_notifications (key, payload_json, created_at) VALUES (?, ?, ?)").run("notice", JSON.stringify({ open: { id: "task-1" } }), "2026-10-12T01:31:00.000Z");
    b.replica.receive({ ...afterResolve, operationId: "delete-op", revision: 3, value: null });
    assert.equal(count(b.db, "schedule_pending_notifications"), 0);
    assert.equal((b.db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 0);
  } finally { a.close(); b.close(); }
});
