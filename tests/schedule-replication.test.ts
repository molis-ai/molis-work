import assert from "node:assert/strict";
import test from "node:test";
import { LocalSqliteStorage, personalStorageSpace, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { partitionPluginScope } from "@molis-ai/molis-work-app-local-host";
import { scheduleCollection, scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { partitionPluginSyncFixture } from "./fixtures/project-plugin-sync.js";

const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
const projectId = "project-one";
const key = JSON.stringify([projectId, "schedule_task", "task-1"]);

// TSA-03. Use the declared partition library, its tracking triggers and the Runtime sync service.
function fixture() {
  const collectionId = "conversation_tasks";
  const owner = partitionPluginSyncFixture({
    space, projectId, manifest: scheduleManifest, collectionId,
    bindings(context) {
      const sync = context.services?.sync;
      assert.ok(sync);
      return [{ collection_id: collectionId, replica: sync.collection(collectionId, scheduleCollection(projectId)) }];
    },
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

test("Schedule task and turns transfer, but no destination job is started", () => {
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
    assert.deepEqual(b.db.prepare("SELECT text,important,why FROM schedule_conversation_turns ORDER BY created_at").all().map(row => ({ ...row })), [
      { text: "检查今天的进展", important: 0, why: null }, { text: "请检查新排期。", important: 1, why },
    ]);
    assert.equal(b.replica.next(), null, "remote restore does not echo");
    a.replica.receive({ ...mutation, revision: 1 });
    assert.equal(a.replica.next(), null);
    assert.equal(a.db.prepare<[], { enabled: number; job_id: string | null }>("SELECT enabled,job_id FROM schedule_conversation_tasks").get()?.job_id, "local-job");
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

test("F-plugins-rest-01: Schedule sync counts Unicode code points and transfers >1000 turns without unilateral turn or SQL variable limits", () => {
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
    assert.equal(b.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM schedule_conversation_turns WHERE task_id='task-1'").get()?.n, 1_005);
  } finally { a.close(); b.close(); }
});
