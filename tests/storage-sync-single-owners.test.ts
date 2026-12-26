import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import {
  bindSyncCollectionProject,
  collectionContextProjectSql,
  collectionJournalSchemaSql,
} from "@molis-ai/molis-work-module-sync-replication";
import {
  PLACEMENT_HOME_TABLES,
  PLACEMENT_TITLES_SCHEMA_SQL,
  placementTitles,
} from "@molis-ai/molis-work-service-placement";
import {
  FIXED_VERSIONS_SCHEMA_SQL,
  fixedVersionRows,
  hasFixedVersionsTable,
  type FixedVersionsDatabase,
} from "@molis-ai/molis-work-storage";
import {
  hasReplicaStateRow,
  replicaSchemaSql,
  seedReplicaStateSql,
  type ReplicaDatabase,
} from "@molis-ai/molis-work-sync-journal";

function sampleVersion(overrides: Partial<PluginFixedVersion> = {}): PluginFixedVersion {
  return {
    version_uuid: "11111111-1111-4111-8111-111111111111",
    object_kind: "pages_document",
    object_id: "doc-1",
    ordinal: 1,
    source_revision: "rev-1",
    artifact_type_id: "pages.snapshot",
    schema_version: 1,
    title: "Draft",
    media_type: "application/json",
    sha256: "a".repeat(64),
    size: 42,
    fixed_at: "2026-10-01T00:00:00.000Z",
    fixed_by: "local-person",
    withdrawn_at: null,
    local_refs_json: null,
    ...overrides,
  };
}

test("fixedVersionRows owns remove, withdrawFirst, mergeWithdrawnAt, and hasFixedVersionsTable", () => {
  const db = new DatabaseSync(":memory:");
  try {
    assert.equal(hasFixedVersionsTable(db), false);
    db.exec(FIXED_VERSIONS_SCHEMA_SQL);
    assert.equal(hasFixedVersionsTable(db), true);

    const rows = fixedVersionRows(db as unknown as FixedVersionsDatabase);
    const v1 = sampleVersion({ version_uuid: "11111111-1111-4111-8111-111111111111", ordinal: 1 });
    const v2 = sampleVersion({ version_uuid: "22222222-2222-4222-8222-222222222222", ordinal: 2 });
    const v3 = sampleVersion({ version_uuid: "33333333-3333-4333-8333-333333333333", ordinal: 3 });
    rows.insert(v1);
    rows.insert(v2);
    rows.insert(v3);

    // withdrawFirst keeps the first local withdrawal timestamp and ignores later calls.
    rows.withdrawFirst(v1.version_uuid, "2026-10-02T00:00:00.000Z");
    assert.equal(rows.get(v1.version_uuid)?.withdrawn_at, "2026-10-02T00:00:00.000Z");
    rows.withdrawFirst(v1.version_uuid, "2026-10-05T00:00:00.000Z");
    assert.equal(rows.get(v1.version_uuid)?.withdrawn_at, "2026-10-02T00:00:00.000Z");

    // mergeWithdrawnAt converges monotonically: sets from NULL, advances only to strictly later timestamps.
    rows.mergeWithdrawnAt(v2.version_uuid, "2026-10-03T00:00:00.000Z");
    assert.equal(rows.get(v2.version_uuid)?.withdrawn_at, "2026-10-03T00:00:00.000Z");
    rows.mergeWithdrawnAt(v2.version_uuid, "2026-10-02T00:00:00.000Z");
    assert.equal(rows.get(v2.version_uuid)?.withdrawn_at, "2026-10-03T00:00:00.000Z");
    rows.mergeWithdrawnAt(v2.version_uuid, "2026-10-04T00:00:00.000Z");
    assert.equal(rows.get(v2.version_uuid)?.withdrawn_at, "2026-10-04T00:00:00.000Z");

    // remove handles empty lists, single UUIDs, and arrays without touching siblings.
    rows.remove([]);
    assert.equal(rows.list("pages_document", "doc-1").length, 3);
    rows.remove(v1.version_uuid);
    assert.equal(rows.get(v1.version_uuid), null);
    rows.remove([v2.version_uuid]);
    assert.equal(rows.get(v2.version_uuid), null);
    assert.equal(rows.get(v3.version_uuid)?.version_uuid, v3.version_uuid);
  } finally {
    db.close();
  }
});

test("sync-journal owns replica_state seeding/inspection and sync-replication owns collection context binding", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const replicaDb = db as unknown as ReplicaDatabase;
    assert.throws(() => seedReplicaStateSql("bad-namespace!"), { code: "sync.invalid_replica_namespace" });
    assert.throws(() => hasReplicaStateRow(replicaDb, "bad-namespace!"), { code: "sync.invalid_replica_namespace" });

    // Bare and namespaced replica_state helpers work idempotently.
    db.exec(replicaSchemaSql());
    assert.equal(hasReplicaStateRow(replicaDb), false);
    db.exec(seedReplicaStateSql());
    assert.equal(hasReplicaStateRow(replicaDb), true);
    const initialDevice = db.prepare("SELECT device FROM replica_state WHERE id=1").get()?.device;
    db.exec(seedReplicaStateSql());
    assert.equal(db.prepare("SELECT device FROM replica_state WHERE id=1").get()?.device, initialDevice);

    // Collection journal schema + context project SQL + bindSyncCollectionProject semantics.
    const ns = "sync_demo_collection";
    assert.equal(collectionContextProjectSql(), "(SELECT project_id FROM sync_context WHERE id=1)");
    assert.equal(collectionContextProjectSql(ns), `(SELECT project_id FROM ${ns}_context WHERE id=1)`);

    db.exec(collectionJournalSchemaSql(ns));
    assert.equal(hasReplicaStateRow(replicaDb, ns), true);

    bindSyncCollectionProject(replicaDb, ns, "proj-alpha");
    assert.equal(db.prepare(`SELECT ${collectionContextProjectSql(ns)} AS project_id`).get()?.project_id, "proj-alpha");
    // Re-binding the same project is idempotent; a different project or unbound check is refused.
    bindSyncCollectionProject(replicaDb, ns, "proj-alpha");
    assert.throws(() => bindSyncCollectionProject(replicaDb, ns, "proj-beta"), { message: "SYNC_LIBRARY_PROJECT_MISMATCH" });
    assert.throws(() => bindSyncCollectionProject(replicaDb, ns), { message: "SYNC_LIBRARY_PROJECT_MISMATCH" });

    // Missing replica_state row and missing context row keep exact error contracts.
    db.exec(`DELETE FROM ${ns}_replica_state`);
    assert.equal(hasReplicaStateRow(replicaDb, ns), false);
    assert.throws(() => bindSyncCollectionProject(replicaDb, ns, "proj-alpha"), { message: "SYNC_LIBRARY_STATE_MISSING" });

    db.exec(`DELETE FROM ${ns}_context`);
    assert.throws(() => bindSyncCollectionProject(replicaDb, ns, "proj-alpha"), { message: "SYNC_LIBRARY_CONTEXT_MISSING" });
  } finally {
    db.close();
  }
});

test("horizontal/placement owns PLACEMENT_HOME_TABLES and placementTitles get/set store", () => {
  assert.equal(PLACEMENT_HOME_TABLES.block, "home");
  assert.equal(PLACEMENT_HOME_TABLES.owner, "horizontal/placement");
  assert.equal(PLACEMENT_HOME_TABLES.schema, PLACEMENT_TITLES_SCHEMA_SQL);

  const db = new DatabaseSync(":memory:");
  try {
    db.exec(PLACEMENT_TITLES_SCHEMA_SQL);
    const titles = placementTitles(db);
    assert.equal(titles.get("pages_document", "doc-1"), null);

    titles.set("pages_document", "doc-1", "First Title", "2026-10-01T00:00:00.000Z");
    titles.set("todo_item", "doc-1", "Different Kind", "2026-10-01T00:00:00.000Z");
    assert.equal(titles.get("pages_document", "doc-1"), "First Title");
    assert.equal(titles.get("todo_item", "doc-1"), "Different Kind");

    titles.set("pages_document", "doc-1", "Renamed Title", "2026-10-02T00:00:00.000Z");
    assert.equal(titles.get("pages_document", "doc-1"), "Renamed Title");
    const row = db.prepare("SELECT title, seen_at FROM placement_titles WHERE kind = ? AND id = ?").get("pages_document", "doc-1");
    assert.deepEqual({ title: row?.title, seen_at: row?.seen_at }, { title: "Renamed Title", seen_at: "2026-10-02T00:00:00.000Z" });
  } finally {
    db.close();
  }
});
