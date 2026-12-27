import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { GOALS_DATABASE, GOALS_PLUGIN_ID, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { ActionError, actionPermissionDeclarations } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { goalEventHistoryKinds, materializeGoalEventHistory } from "./goal-event-history-fixture.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { goalReplicationDefinition } from "./fixtures/goals-modules.js";
import { inspectPluginHomeSchema, type PluginProjectSchemaInspector } from "@molis-ai/molis-work-plugin-runtime";
import { applySqliteBaseline, describeSqliteBaseline, describeSqliteSchema, listSqliteObjects, openPartitionLibrary } from "@molis-ai/molis-work-storage";

// PLIB-12, PLIB-13 (113-4): Goals declares its own partition library in its Manifest (`databases.partition`),
// and the Host opens it in every project's partition folder (the refusals are tests/goals-project-database-refusal.test.ts).

/** Every table Goals and Governance keep in Goals' own partition library. */
const GOALS_TABLES = [
  "acceptance_criteria", "boards", "goal_event_agreements", "goal_event_applied_decisions", "goal_event_closures", "goal_event_concerns",
  "goal_event_config_versions", "goal_event_configs", "goal_event_decision_requests", "goal_event_progress_summaries",
  "goal_event_requirement_bindings", "goal_event_state_owners",
  "goal_event_types", "goal_event_work_status", "goal_relations", "goal_requirement_links", "goal_trash_records",
  "goal_trash_relation_records", "goal_tree_item_effects", "goal_tree_proposal_items", "goal_tree_proposals",
  "goal_work_events", "goals", "input_bindings", "molis_attention_entries",
];

/** The Host's lending of a scratch database and the schema readers. */
function inspector(): PluginProjectSchemaInspector {
  return { scratch: () => new DatabaseSync(":memory:"), objects: listSqliteObjects, shape: describeSqliteSchema };
}

function openGoalsLibrary(home: string) {
  const scope = partitionPluginScope(home, "p-1", GOALS_PLUGIN_ID, "goals-test");
  mkdirSync(scope.root, { recursive: true });
  return openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), GOALS_DATABASE),
  });
}
const tableNames = (db: { prepare(sql: string): { all(...args: unknown[]): unknown[] } }) =>
  listSqliteObjects(db as never).filter(object => object.type === "table" && !object.name.startsWith("sqlite_") && !object.name.startsWith("molis_library_") && object.name !== "molis_storage_space").map(object => object.name).sort();

test("PLIB-12 Goals' Manifest declares its partition library: the plugin entry's declaration passes the SDK shape check", () => {
  const manifest = parsePluginManifest(structuredClone(goalsManifest));
  assert.deepEqual(manifest.databases, { partition: GOALS_DATABASE });
  assert.equal(GOALS_DATABASE.version, 1);
  // A plugin's own tables in the library are its private storage (D23), and the Manifest declares that permission.
  assert.equal(GOALS_DATABASE.read_permission, "storage:private");
  assert.equal(GOALS_DATABASE.write_permission, "storage:private");
  assert.equal(manifest.permissions.filter(permission => permission.permission === "storage:private").length, 1);
});

test("RAC-797 every permission is a plain declaration (installing grants them all), and every permission an action asks of its caller is declared in the Manifest's written-out list", () => {
  const manifest = parsePluginManifest(structuredClone(goalsManifest));
  assert.ok(manifest.permissions.every(permission => !("required" in permission)), "no permission of the Manifest carries a required flag");
  const declared = new Set(manifest.permissions.map(permission => permission.permission));
  const asked = actionPermissionDeclarations(manifest.actions ?? [], "x").map(permission => permission.permission);
  assert.deepEqual(asked.filter(permission => !declared.has(permission)), [], "an action's permission missing from the list the Manifest writes out");
});

test("PLIB-12 on an empty partition library the declaration passes the SQL rules and creates every Goals and Governance table", () => {
  const home = mkdtempSync(join(tmpdir(), "goals-own-db-"));
  const inspected = inspectPluginHomeSchema(GOALS_DATABASE, inspector());
  assert.ok(inspected.objects.length > GOALS_TABLES.length);
  for (const table of GOALS_TABLES) assert.ok(inspected.objects.includes(table), table);
  const opened = openGoalsLibrary(home);
  try {
    assert.deepEqual(tableNames(opened.writer), GOALS_TABLES);
    assert.equal(opened.writer.isTransaction, false);
  } finally { opened.close(); rmSync(home, { recursive: true, force: true }); }
});

test("PLIB-12 opening the same declaration again opens normally and changes nothing", () => {
  const home = mkdtempSync(join(tmpdir(), "goals-own-db-reopen-"));
  try {
    const first = openGoalsLibrary(home);
    const before = describeSqliteSchema(first.writer);
    first.close();
    const again = openGoalsLibrary(home);
    try {
      assert.deepEqual(describeSqliteSchema(again.writer), before);
    } finally { again.close(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("loading each historical board leaves its event sequence intact and queues no replica writes", () => {
  for (const kind of goalEventHistoryKinds) {
    const loaded = materializeGoalEventHistory(kind);
    const db = new DatabaseSync(loaded.path, { readOnly: true });
    try {
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [], kind);
      assert.deepEqual(db.prepare("SELECT name FROM sqlite_sequence GROUP BY name HAVING count(*) > 1").all(), [], kind);
      assert.deepEqual(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").all(),
        db.prepare("SELECT max(seq) AS seq FROM events").all(), kind);
      for (const table of tableNames(db).filter(name => name.endsWith("_replica_changes"))) {
        assert.deepEqual(db.prepare(`SELECT key FROM "${table}" LIMIT 1`).all(), [], `${kind} / ${table}`);
      }
    } finally {
      db.close();
      rmSync(loaded.directory, { recursive: true, force: true });
    }
  }
});

test("RAC-2362 PLIB-13 Goals' complete current declaration matches the business fixture and its board is the library's one row", () => {
  const home = mkdtempSync(join(tmpdir(), "goals-own-db-fixture-"));
  const opened = openGoalsLibrary(home);
  // The frozen history (tests/fixtures/goal-event-history) at the v1 project-library baseline (batch 44
  // hands the requirements to the platform): what the upgrade leaves must be exactly what the declaration makes on an empty library.
  const upgraded = materializeGoalEventHistory("approved");
  const expected = new DatabaseSync(upgraded.path);
  try {
    const current = describeSqliteSchema(expected).tables, declared = describeSqliteSchema(opened.writer).tables;
    for (const table of GOALS_TABLES.filter(name => name !== "goal_tree_item_effects" && name !== "molis_attention_entries")) {
      assert.ok(current[table], `${table} is in the upgraded fixture`);
      assert.deepEqual(declared[table], current[table], `${table}: complete columns, checks, keys and indexes`);
    }
    assert.deepEqual(declared.goal_tree_item_effects?.columns.map(column => column.name),
      ["effect_id", "proposal_id", "item_id", "approval_id", "result", "runtime_actor_id", "reason", "revision_proposal_id", "materialized_objects_json", "created_at"]);
    for (const name of ["policy_bindings", "goal_event_trusted_decisions", "goal_tree_proposal_decisions"]) assert.equal(declared[name], undefined);
    // Since batch 109-1 a partition's library holds one project (its `project_root` row), so its board is the one row `id = 1`.
    assert.deepEqual(declared.boards!.columns.map(column => column.name), ["id", "active_goal_id", "created_at", "updated_at"]);
    assert.deepEqual(declared.boards!.foreign_keys, []);
    assert.deepEqual(Object.keys(describeSqliteBaseline(GOALS_DATABASE).tables).sort(), GOALS_TABLES);
  } finally { expected.close(); opened.close(); rmSync(upgraded.directory, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test("F-goals-04 & F-goals-06: replication includes acknowledge_goal_event and accepts shared or platform-only requirements", () => {
  const def = goalReplicationDefinition();
  assert.ok(def.receiptOperations.includes("acknowledge_goal_event"), "F-goals-06: acknowledge_goal_event must be replicated");

  const dir = mkdtempSync(join(tmpdir(), "goals-replication-val-"));
  const store = new LocalProjectDatabase(join(dir, "project.db"));
  const projectId = "proj-repl-val";
  try {
    const app = new GoalProjectApplication(store);
    app.initializeBoard({ project_id: projectId, actor_id: "user-1", idempotency_key: "init" });
    // Two Goals sharing the same requirement_id in goal_requirement_links.
    app.goalEvents.createIntent({
      project_id: projectId,
      goal_id: "G1",
      title: "Goal 1",
      outcome: "Out 1",
      requirements: [{ requirement_id: "shared-req", statement: "Shared in G1" }],
      actor_id: "runtime-1",
      actor_kind: "runtime",
      idempotency_key: "create-g1",
    });
    app.goalEvents.createIntent({
      project_id: projectId,
      goal_id: "G2",
      title: "Goal 2",
      outcome: "Out 2",
      requirements: [{ requirement_id: "shared-req", statement: "Shared in G2" }],
      actor_id: "runtime-1",
      actor_kind: "runtime",
      idempotency_key: "create-g2",
    });
    // Neither platform reading contains the shared id. Resolve it against each goal's own local links.
    for (const goal_id of ["G1", "G2"]) {
      const input = { project_id: projectId, goal_id, actor_id: "runtime-1", actor_kind: "runtime" as const,
        acceptance: { ...app.acceptanceView(projectId, goal_id), requirements: [] },
        idempotency_key: "shared-" + goal_id,
        types: [{ type_id: "delivery", version: 1, name: "Delivery", purpose: "Confirm",
          fields: [{ field_id: "note", name: "Note", purpose: "Details", format: "text" as const, required: true }] }],
        requirement_bindings: [{ type_id: "delivery", requirement_id: "shared-req" }] };
      app.goalEvents.configure(input);
      assert.deepEqual(app.goalEvents.readState(projectId, goal_id).config.requirement_bindings, input.requirement_bindings);
    }
    // Add a platform-only requirement not present in goal_requirement_links, bind a type to it, and cite it in a concern.
    app.setRequirements(projectId, "G1", [
      { requirement_id: "shared-req", statement: "Shared in G1" },
      { requirement_id: "platform-only-req", statement: "Platform requirement" },
    ]);
    app.goalEvents.configure({
      project_id: projectId,
      goal_id: "G1",
      actor_id: "runtime-1",
      actor_kind: "runtime",
      idempotency_key: "cfg-g1",
      types: [{
        type_id: "check",
        version: 1,
        name: "Check",
        purpose: "Verify",
        fields: [{ field_id: "body", name: "Body", purpose: "Note", format: "text", required: true }],
      }],
      requirement_bindings: [{ type_id: "check", requirement_id: "platform-only-req" }],
    });
    const concern = app.goalEvents.applyConcern({
      project_id: projectId,
      goal_id: "G1",
      actor_id: "runtime-1",
      actor_kind: "runtime",
      idempotency_key: "concern-g1",
      action: "open",
      title: "Platform req check",
      statement: "Check platform requirement",
      scope: { requirement_ids: ["platform-only-req"] },
    });
    const readReplicaRows = () => Object.fromEntries(
      def.tables.map(table => [
        table.name,
        store.db.prepare(`SELECT ${table.columns.join(", ")} FROM ${table.name}`).all() as Record<string, string | number | null>[],
      ]),
    );
    assert.doesNotThrow(() => def.validate?.(readReplicaRows(), projectId));

    const other = app.goalEvents.applyConcern({
      project_id: projectId, goal_id: "G2", actor_id: "runtime-1", actor_kind: "runtime",
      idempotency_key: "concern-g2", action: "open", title: "Another goal", statement: "Review G2", scope: { action: "complete" },
    });
    assert.doesNotThrow(() => def.validate?.(readReplicaRows(), projectId));
    for (const change of [{ event_id: other.event_id }, { resolution_event_id: other.event_id }, { scope_json: "" },
      { scope_json: JSON.stringify({ concern_ids: [other.concern.concern_id] }) }]) {
      const rows = readReplicaRows();
      const row = rows.goal_event_concerns!.find(item => item.goal_id === "G1")!;
      Object.assign(row, change);
      assert.throws(() => def.validate?.(rows, projectId), { code: "goals.replica_invalid" });
    }
    const badOperation = readReplicaRows();
    badOperation.goal_work_events!.find(row => row.kind === "system")!.payload_json = JSON.stringify({ operation: "constructor" });
    assert.throws(() => def.validate?.(badOperation, projectId), { code: "goals.replica_invalid" });
    const mismatchedConfig = readReplicaRows();
    mismatchedConfig.goal_event_config_versions!.find(item => item.goal_id === "G1")!.config_event_id = other.event_id;
    assert.throws(() => def.validate?.(mismatchedConfig, projectId), { code: "goals.replica_invalid" });

    // Malformed scope_json must fail with goals.replica_invalid instead of raw SyntaxError.
    store.db.prepare("UPDATE goal_event_concerns SET scope_json = ? WHERE concern_id = ?").run("{invalid-json", concern.concern.concern_id);
    assert.throws(
      () => def.validate?.(readReplicaRows(), projectId),
      (error: unknown) => error instanceof ActionError && error.code === "goals.replica_invalid",
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
