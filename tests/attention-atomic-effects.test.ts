import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { createLocalFeedApplication, feedDatabaseOf } from "./fixtures/feed-library.js";
import { ownedFeedPartitionAttention } from "./fixtures/feed-assembly.js";

test("W2-18-ATTENTION-TX-01 independent Feed admission and multi-entry deletion roll back facts and journal together", () => {
  const directory = mkdtempSync(join(tmpdir(), "attention-atomic-")), path = join(directory, "project.db");
  seedDemoBoard(path);
  const store = new LocalProjectDatabase(path);
  try {
    const feed = createLocalFeedApplication(store.db), at = "2026-10-12T00:00:00.000Z";
    const feedDb = feedDatabaseOf(store.db);
    const feedJournal = new LocalSqliteJournal(feedDb);
    const source = feed.sources.upsert({ project_id: DEMO_PROJECT_ID, source_id: "atomic-source", kind: "workflow", definition_id: null,
      sync_kind: "manual", name: "Atomic", description: "", status: "active", enabled: true, origin: "molis_work", config: {},
      schedule: { mode: "manual" }, credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null,
      last_error_code: null, imported_at: at, updated_at: at, item_count: 0, cursor: null });
    const { item } = feed.ingestItem({ source, externalId: "atomic", title: "Atomic item", summary: "", occurredAt: at, attention: false });
    const snapshot = () => ({ entries: feedDb.prepare("SELECT * FROM molis_attention_entries ORDER BY entry_id").all(),
      journal: feedDb.prepare("SELECT * FROM events ORDER BY seq").all() });
    const before = snapshot();
    const admitWithJournal = () => feedDb.transaction(() => {
      const admitted = feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, item.item_id, "manual", { added_by: "web_user" });
      if (admitted.created) {
        feedJournal.appendEvent({ eventId: randomUUID(), projectId: DEMO_PROJECT_ID, actorId: "web-user", objectType: "inbox_entry",
          objectId: admitted.entry.entry_id, type: "attention_entry.created", reason: "manual", payload: { subject_id: item.item_id }, at });
      }
      return admitted;
    }).immediate();
    feedDb.exec("CREATE TRIGGER refuse_attention BEFORE INSERT ON events WHEN NEW.object_type = 'inbox_entry' BEGIN SELECT RAISE(ABORT, 'journal refused'); END;");
    assert.throws(() => admitWithJournal(), /journal refused/);
    assert.deepEqual(snapshot(), before);
    feedDb.exec("DROP TRIGGER refuse_attention");
    admitWithJournal();
    admitWithJournal();
    assert.equal(feed.listInboxEntries(DEMO_PROJECT_ID).filter(row => row.subject_id === item.item_id).length, 1);
    assert.equal((feedDb.prepare("SELECT COUNT(*) AS n FROM events WHERE object_type = 'inbox_entry'").get() as { n: number } | undefined)?.n, 1);

    const attention = ownedFeedPartitionAttention(feedDb);
    attention.commands.create({ project_id: DEMO_PROJECT_ID, subject_type: "feed_item", subject_id: item.item_id, reason: "source_rule",
      entry_id: "second-entry", at: "2026-01-01T00:00:00.000Z" });
    const two = snapshot();
    const deleteAll = () => feedDb.transaction(() => {
      const existing = attention.query.findForSubject(DEMO_PROJECT_ID, "feed_item", item.item_id);
      const removed = attention.commands.deleteSubject(DEMO_PROJECT_ID, "feed_item", item.item_id);
      for (const entry of existing) {
        feedJournal.appendEvent({ eventId: randomUUID(), projectId: DEMO_PROJECT_ID, actorId: "web-user", objectType: "inbox_entry",
          objectId: entry.entry_id, type: "attention_entry.deleted", reason: "subject_deleted", payload: { subject_id: item.item_id }, at });
      }
      return removed;
    }).immediate();
    // The first deletion's journal write succeeds; rejecting the second must roll both back.
    feedDb.exec("CREATE TRIGGER refuse_second BEFORE INSERT ON events WHEN NEW.type = 'attention_entry.deleted' AND NEW.object_id = 'second-entry' BEGIN SELECT RAISE(ABORT, 'second journal refused'); END;");
    assert.throws(() => deleteAll(), /second journal refused/);
    assert.deepEqual(snapshot(), two);
    feedDb.exec("DROP TRIGGER refuse_second");
    assert.equal(deleteAll(), 2);
    assert.equal(deleteAll(), 0);
    assert.deepEqual(attention.query.findForSubject(DEMO_PROJECT_ID, "feed_item", item.item_id), []);
    assert.equal((feedDb.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'attention_entry.deleted'").get() as { n: number } | undefined)?.n, 2);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
