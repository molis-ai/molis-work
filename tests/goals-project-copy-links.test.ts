import assert from "node:assert/strict";
import test from "node:test";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { RELATION_EDGES_REPLICA_ID, type ContextScope, type ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { PortableSections, SyncSectionsDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ProjectCopyOwner } from "@molis-ai/molis-work-contracts/services/placement";
import { createContextLedger, relationEdgesReplicationDefinition } from "@molis-ai/molis-work-module-context-ledger";
import { createGoalsPlugin, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { goalMaterialSnapshotRef, goalPluginObjectRef } from "@molis-ai/molis-work-plugin-goals/contract";
import { previewProjectCopy, projectCopyIdentities } from "@molis-ai/molis-work-service-placement";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";

const projectId = "original-project";
const oldGoal = "old-goal";
const originalArtifact = { artifact_id: "same-source-id", version: 2 };
const artifactKind = "system.artifacts:artifact";
const pagesKind = "94020ba8-1177-4976-a21a-f2ee58b702e2:document";
const processKind = "system.artifacts:process_item";
const feedId = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
const goalKind = GOALS_PLUGIN_ID + ":goal";
const prefix = GOALS_PLUGIN_ID + ":";
const when = "2026-12-06T00:00:00.000Z";
const sourceScope: ContextScope = { kind: "personal", id: projectId };
const source: ObjectRef = { module: "plugins", plugin_id: GOALS_PLUGIN_ID, object_type: "goal", id: oldGoal, version: null, scope: sourceScope };
const map = projectCopyIdentities({
  operationId: "copy-goal-links", sourceSpaceId: "local", targetSpaceId: "personal",
  projects: [{ id: projectId, title: "Independent copy" }],
}).forProject(projectId);

function installedCopy() {
  let copy: SyncSectionsDefinition["copy"];
  const captured = new Error("captured installed Goals copy definition");
  const unused = () => { throw new Error("unexpected sync operation"); };
  assert.throws(() => createGoalsPlugin().partitionSync!({
    project_id: projectId,
    copy: { spaceId: map.sourceSpaceId, assertActive() {} },
    services: {
      project_database: { get: () => null },
      sync: {
        sections(collectionId, definition) {
          assert.equal(collectionId, "project_goals");
          copy = definition.copy;
          throw captured;
        },
        collectionCopy: unused, collection: unused, retain: unused, aggregate: unused, copy: unused,
      },
    },
  }), error => error === captured);
  assert.ok(copy);
  return copy;
}

function fixture(input: {
  edges?: ProjectReplicaRow[];
  bindings?: ProjectReplicaRow[];
  events?: ProjectReplicaRow[];
  workEvents?: ProjectReplicaRow[];
} = {}): PortableSections {
  return {
    facts: {
      goals: {
        goals: [{ goal_id: oldGoal, title: "@event:old-event" }],
        boards: [{ id: 1, active_goal_id: oldGoal }],
        input_bindings: input.bindings ?? [],
        goal_work_events: input.workEvents ?? [],
        goal_event_applied_decisions: [{ event_id: "old-decision", decision_id: "approval" }],
        goal_event_decision_requests: [{ event_id: "old-request", request_id: "request" }],
      },
      [RELATION_EDGES_REPLICA_ID]: { context_edges: input.edges ?? [] },
      governance: { goal_tree_proposals: [{ proposal_id: "source-approval" }] },
    },
    journal: { events: input.events ?? [], receipts: [{ actor_id: oldGoal }] },
  };
}

function ledgerRow(key: string, type: string, target: ObjectRef, revision: number, state: "active" | "removed"): ProjectReplicaRow {
  return {
    scope_kind: "personal", scope_id: projectId, edge_key: prefix + key, revision, state, relation_type: type,
    source_json: JSON.stringify(source), target_json: JSON.stringify(target),
    actor_id: oldGoal, recorded_at: when, cause: "source history",
  };
}

test("a copied Goal's artifact links retain their histories and remain removable and re-addable by exact version", () => {
  const copy = installedCopy();
  const artifact: ObjectRef = { module: "artifacts", id: originalArtifact.artifact_id, version: originalArtifact.version, scope: sourceScope };
  const types = ["goal.input", "goal.input.proposal", "goal.output", "goal.output.proposal"];
  const edges = [...types].reverse().flatMap(type => (["active", "removed", "active"] as const).map((state, index) =>
    ledgerRow(type + ":" + oldGoal + ":" + artifactSubjectId(originalArtifact), type, artifact, index + 1, state)));
  const original = fixture({ edges });
  const frozen = structuredClone(original);
  assert.deepEqual(copy.references(original, projectId), [{ kind: artifactKind, id: originalArtifact.artifact_id, projectId }]);
  const copied = copy.fork(original, map);
  assert.deepEqual(original, frozen);

  const facts = copied.facts[RELATION_EDGES_REPLICA_ID]!;
  assert.deepEqual(facts.context_edges!.map(row => row.relation_type), types.flatMap(type => [type, type, type]));
  const project = map.targetProjectId!;
  relationEdgesReplicationDefinition("project_goals", GOALS_PLUGIN_ID).validate(facts, project);
  const db = openTestSqlite(":memory:");
  try {
    const ledger = createContextLedger(db, { authorize: () => true });
    const insert = db.prepare(`INSERT INTO context_edges
      (scope_kind, scope_id, edge_key, revision, relation_type, source_json, target_json, actor_id, cause, recorded_at, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const row of facts.context_edges!) {
      insert.run(row.scope_kind!, row.scope_id!, row.edge_key!, row.revision!, row.relation_type!, row.source_json!,
        row.target_json!, row.actor_id!, row.cause!, row.recorded_at!, row.state!);
    }

    const access = { actor_id: "target-user", scope: { ...sourceScope, id: project } };
    const goalId = map.id(goalKind, oldGoal);
    const reference = { ...originalArtifact, artifact_id: map.id(artifactKind, originalArtifact.artifact_id) };
    for (const type of types) {
      const key = prefix + type + ":" + goalId + ":" + artifactSubjectId(reference);
      const current = ledger.query.get(access, key)!;
      assert.equal(current.target.id, reference.artifact_id);
      assert.equal(current.target.version, reference.version);
      assert.equal(current.actor_id, oldGoal);
      assert.deepEqual(ledger.query.history(access, key).map(edge => edge.state), ["active", "removed", "active"]);
      assert.equal(ledger.commands.remove(access, key, "removed after copy")?.revision, 4);
      assert.equal(ledger.commands.put(access, { key, type, source: current.source, target: current.target, cause: "added again" }).revision, 5);
    }
  } finally { db.close(); }
});

test("a copy resolves Goal input tuples using their owners and reports missing copy owners in preview", () => {
  const id = originalArtifact.artifact_id;
  const feedKey = "goal.input:feed-binding";
  const feed: ObjectRef = { module: "plugins", plugin_id: feedId, object_type: "feed_item", id, version: null, scope: sourceScope };
  const feedKind = feedId + ":feed_item";
  const original = fixture({
    edges: [ledgerRow(feedKey, "goal.input", feed, 1, "active")],
    bindings: [
      { binding_id: "pages-binding", goal_id: oldGoal, source_type: "plugin_object", source_ref: goalPluginObjectRef({ kind: "pages_document", id }) },
      { binding_id: "materials-binding", goal_id: oldGoal, source_type: "material_snapshot", source_ref: goalMaterialSnapshotRef({ artifact_id: id, version: 5 }) },
      { binding_id: "feed-binding", goal_id: oldGoal, source_type: "feed_item", source_ref: "", source_edge_key: feedKey },
    ],
  });
  const copy = installedCopy();
  const copied = copy.fork(original, map);
  const bindings = copied.facts.goals!.input_bindings!;
  const bySourceType = new Map(bindings.map(binding => [binding.source_type, binding]));
  assert.deepEqual(JSON.parse(String(bySourceType.get("plugin_object")!.source_ref)), ["pages_document", map.id(pagesKind, id)]);
  assert.deepEqual(JSON.parse(String(bySourceType.get("material_snapshot")!.source_ref)), [map.id(processKind, id), 5]);
  assert.notEqual(map.id(pagesKind, id), map.id(processKind, id));
  const copiedFeedKey = bySourceType.get("feed_item")!.source_edge_key;
  assert.equal(copiedFeedKey, "goal.input:" + map.id(goalKind + ".binding_id", "feed-binding"));
  const edge = copied.facts[RELATION_EDGES_REPLICA_ID]!.context_edges![0]!;
  assert.equal(edge.edge_key, prefix + copiedFeedKey);
  assert.equal(JSON.parse(String(edge.target_json)).id, map.id(feedKind, id));

  const asset = { key: "goals-snapshot", value: original };
  const owner: ProjectCopyOwner = {
    kinds: [copy.kind],
    snapshot: () => [asset], read: () => null, references: () => copy.references(original, projectId),
    fork: () => { throw new Error("preview may not fork"); },
    apply: () => { throw new Error("preview may not apply"); },
  };
  const preview = previewProjectCopy({
    sourceSpaceId: map.sourceSpaceId, projectIds: [projectId],
    sources: [{ ownerId: GOALS_PLUGIN_ID, owner }], authorize() {},
  });
  assert.deepEqual(preview.view.blockers.map(block => block.reason), ["owner_unavailable", "owner_unavailable", "owner_unavailable"]);
  assert.deepEqual(new Set(preview.view.blockers.map(block => block.reference.kind)), new Set([pagesKind, processKind, feedKind]));
  assert.throws(() => preview.confirm(preview.view.fingerprint), { code: "placement.copy_unavailable" });
});

test("a Goals copy keeps ordinary journal history and authored fields while stripping approval and execution records", () => {
  const originalMarker = "@event:old-event";
  const text = { id: oldGoal, cursor: originalMarker, nested: { goal_id: oldGoal, based_on_cursor: originalMarker } };
  const report = (eventId: string, type: string, payload: object) => ({
    event_id: eventId, object_type: "goal_work_event", object_id: eventId,
    type: prefix + type, project_id: projectId, actor_id: oldGoal, payload_json: JSON.stringify(payload),
  });
  const original = fixture({
    edges: [
      ledgerRow("run-edge", "goal.run", { module: "agent-host", object_type: "runtime_session", id: "private-session", version: null, scope: sourceScope }, 1, "active"),
    ],
    events: [
      report("old-event", "goal.work_event.recorded", { fields: text }),
      report("old-request", "goal.event_state.decision_requested", { authority: "private-review" }),
      report("old-decision", "goal.event_state.user_decision", { decision_id: "approval" }),
      report("old-progress", "goal.event_state.progress_summary", {
        body: text, fields: text, id: oldGoal, actor_id: oldGoal,
        text: originalMarker, title: "Quoted " + originalMarker, based_on_cursor: "@event:old-decision",
      }),
    ],
    workEvents: [
      { event_id: "old-event", goal_id: oldGoal, kind: "report", actor_id: oldGoal, journal_seq: originalMarker, payload_json: JSON.stringify(text) },
      { event_id: "old-decision", goal_id: oldGoal, kind: "system", payload_json: "{}" },
    ],
  });
  const copied = installedCopy().fork(original, map);
  assert.deepEqual(copied.facts[RELATION_EDGES_REPLICA_ID]!.context_edges, []);
  assert.deepEqual(copied.facts.governance!.goal_tree_proposals, []);
  assert.deepEqual(copied.facts.goals!.goal_event_decision_requests, []);
  assert.deepEqual(copied.facts.goals!.goal_event_applied_decisions, []);
  assert.deepEqual(copied.journal!.receipts, []);
  const eventId = map.id(goalKind + ".event", "old-event");
  const progressId = map.id(goalKind + ".event", "old-progress");
  const events = copied.journal!.events!;
  assert.deepEqual(events.map(event => [event.event_id, event.object_id, event.actor_id]), [[eventId, eventId, oldGoal], [progressId, progressId, oldGoal]]);
  assert.deepEqual(JSON.parse(String(events[0]!.payload_json)), { fields: text });
  assert.deepEqual(JSON.parse(String(events[1]!.payload_json)), {
    body: text, fields: text, id: oldGoal, actor_id: oldGoal,
    text: originalMarker, title: "Quoted " + originalMarker, based_on_cursor: "@event:" + eventId,
  });
  assert.deepEqual(copied.facts.goals!.goal_work_events, [{
    event_id: eventId, goal_id: map.id(goalKind, oldGoal), kind: "report", actor_id: oldGoal,
    journal_seq: "@event:" + eventId, payload_json: JSON.stringify(text),
  }]);
});
