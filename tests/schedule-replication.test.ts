import assert from "node:assert/strict";
import test from "node:test";
import { LocalSqliteStorage, personalStorageSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { partitionPluginScope } from "@molis-ai/molis-work-app-local-host";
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

function task(db: SqliteDatabase, enabled = 1, jobId: string | null = "local-job") {
  db.prepare(`INSERT INTO schedule_conversation_tasks
    (task_id,title,instructions,hour,minute,notify_important,enabled,unread,job_id,last_run_at,last_error,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    "task-1", "每日回顾", "检查今天的进展", 9, 30, 1, enabled, 1, jobId,
    null, null, "2026-10-14T00:00:00.000Z", "2026-10-14T00:00:00.000Z",
  );
  db.prepare("INSERT INTO schedule_conversation_turns (turn_id,task_id,kind,text,important,created_at) VALUES (?,?,?,?,?,?)").run(
    "turn-1", "task-1", "user", "检查今天的进展", 0, "2026-10-14T00:00:00.000Z",
  );
}

test("Schedule task transfers without its run transcript, and no destination job is started", () => {
  const a = fixture(), b = fixture();
  try {
    task(a.db);
    const why = "项目有新的截止时间";
    a.db.prepare("INSERT INTO schedule_conversation_turns (turn_id,task_id,kind,text,important,why,created_at) VALUES (?,?,?,?,?,?,?)")
      .run("reported-turn", "task-1", "assistant", "请检查新排期。", 1, why, "2026-10-15T00:00:00.000Z");
    const mutation = a.replica.next();
    assert.ok(mutation);
    assert.equal(mutation.key, key);
    b.replica.receive({ ...mutation, revision: 1 });
    const row = b.db.prepare("SELECT enabled,job_id,title FROM schedule_conversation_tasks WHERE task_id=?").get("task-1") as {
      enabled: number; job_id: string | null; title: string;
    };
    assert.deepEqual({ ...row }, { enabled: 0, job_id: null, title: "每日回顾" });
    assert.deepEqual(Object.keys(mutation.value as object).sort(), ["format", "project", "spaceId", "task"], "schedule_conversation_turns never leaves the device");
    assert.equal(b.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM schedule_conversation_turns").get()?.n, 0);
    assert.equal(b.replica.next(), null, "remote restore does not echo");
    a.replica.receive({ ...mutation, revision: 1 });
    assert.equal(a.replica.next(), null);
    assert.equal(a.db.prepare<[], { enabled: number; job_id: string | null }>("SELECT enabled,job_id FROM schedule_conversation_tasks").get()?.job_id, "local-job");
    assert.equal(a.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM schedule_conversation_turns").get()?.n, 2, "receiving never drops the local transcript");
    a.db.prepare("INSERT INTO schedule_conversation_turns (turn_id,task_id,kind,text,important,created_at) VALUES (?,?,?,?,?,?)").run("turn-2", "task-1", "assistant", "完成", 0, "2026-10-14T00:01:00.000Z");
    assert.equal(a.replica.next(), null, "a new transcript turn is not an outbound change");
  } finally { a.close(); b.close(); }
});

test("malformed payload cannot replace a task, and an active local task cannot be overwritten", () => {
  const a = fixture(), b = fixture();
  try {
    task(a.db);
    const mutation = a.replica.next();
    assert.ok(mutation);
    const bad = structuredClone(mutation.value) as { task: { hour: number } };
    bad.task.hour = 99;
    b.replica.receive({ ...mutation, value: bad, revision: 1 });
    assert.equal(b.replica.conflicts().length, 1);
    assert.equal(b.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM schedule_conversation_tasks").get()?.n, 0);
    assert.throws(() => b.replica.resolve(key, "remote"), { code: "schedule.sync_invalid" });

    const c = fixture();
    try {
      task(c.db);
      c.replica.receive({ ...mutation, revision: 1 });
      assert.equal(c.replica.conflicts().length, 1);
      assert.equal(c.db.prepare<[], { enabled: number }>("SELECT enabled FROM schedule_conversation_tasks").get()?.enabled, 1);
    } finally { c.close(); }
  } finally { a.close(); b.close(); }
});

test("F-plugins-rest-01: Schedule sync counts Unicode code points and a long local transcript neither travels nor limits the task", () => {
  const a = fixture(), b = fixture();
  try {
    const title = "😀".repeat(80), instructions = "😀".repeat(4_500);
    a.db.prepare(`INSERT INTO schedule_conversation_tasks
      (task_id,title,instructions,hour,minute,notify_important,enabled,unread,job_id,last_run_at,last_error,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      "task-1", title, instructions, 9, 30, 1, 0, 0, null,
      null, null, "2026-10-14T00:00:00.000Z", "2026-10-14T00:00:00.000Z",
    );
    const insertTurn = a.db.prepare("INSERT INTO schedule_conversation_turns (turn_id,task_id,kind,text,important,created_at) VALUES (?,?,?,?,?,?)");
    for (let i = 0; i < 1_005; i++) {
      insertTurn.run(`turn-${i}`, "task-1", i % 2 === 0 ? "user" : "assistant", i === 0 ? "长".repeat(100_050) : `轮次 ${i}`, 0, "2026-10-14T00:00:00.000Z");
    }
    const mutation = a.replica.next();
    assert.ok(mutation);
    b.replica.receive({ ...mutation, revision: 1 });
    assert.equal(b.replica.conflicts().length, 0);
    const row = b.db.prepare("SELECT title,instructions FROM schedule_conversation_tasks WHERE task_id=?").get("task-1") as { title: string; instructions: string };
    assert.equal(row.title, title);
    assert.equal(row.instructions, instructions);
    assert.equal(b.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM schedule_conversation_turns WHERE task_id='task-1'").get()?.n, 0);
  } finally { a.close(); b.close(); }
});

test("Decision 105: Schedule keeps unknown extra fields across round-trip, local edits, held conflicts and deletion", () => {
  const a = fixture(), b = fixture();
  try {
    task(a.db, 0, null);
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
    const columns = (b.db.prepare("PRAGMA table_info(schedule_conversation_tasks)").all() as { name: string }[]).map(c => c.name);
    assert.ok(!columns.includes("future_flag") && !columns.includes("__proto__"));

    b.db.prepare("UPDATE schedule_conversation_tasks SET title=? WHERE task_id=?").run("本机修改", "task-1");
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
    a.db.prepare("UPDATE schedule_conversation_tasks SET title=? WHERE task_id=?").run("A 本地", "task-1");
    a.replica.receive({ ...up, operationId: "conflict-op", revision: 2, value: conflictRemote });
    assert.equal(a.replica.counts().conflicts, 1);
    a.replica.resolve(key, "remote");
    a.db.prepare("UPDATE schedule_conversation_tasks SET title=? WHERE task_id=?").run("A 再改", "task-1");
    const afterResolve = a.replica.next();
    assert.ok(afterResolve);
    const afterWire = wire(afterResolve.value);
    assert.equal(afterWire.task.title, "A 再改");
    assert.equal(afterWire.task.future_flag, "from-conflict");
    assert.equal(afterWire.envelope_note, "newer");

    // Remote deletion clears kept extras.
    const extrasTable = (b.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_replica_extras'").get() as { name: string }).name;
    assert.equal((b.db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 1);
    b.replica.receive({ ...afterResolve, operationId: "delete-op", revision: 3, value: null });
    assert.equal((b.db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 0);
  } finally { a.close(); b.close(); }
});
