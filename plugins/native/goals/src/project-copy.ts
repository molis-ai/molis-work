import { Buffer } from "node:buffer";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { RELATION_EDGES_REPLICA_ID, type ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PortableSections, SyncSectionsDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ProjectCopyIdentity, ProjectCopyReference } from "@molis-ai/molis-work-contracts/services/placement";
import {
  GOAL_MATERIAL_SNAPSHOT_SOURCE, GOAL_PLUGIN_OBJECT_SOURCE, goalMaterialSnapshotRef, goalPluginObjectRef,
  parseGoalMaterialSnapshotRef, parseGoalPluginObjectRef,
} from "./contract/goal-inputs.js";
import { GOALS_PLUGIN_ID } from "./identity.js";
import { FEED_ITEMS_PLUGIN_ID, isGoalRef } from "./ledger-refs.js";
import { goalReplicationDefinition } from "./module/replication.js";

const kind = GOALS_PLUGIN_ID + ":goal";
const edgePrefix = GOALS_PLUGIN_ID + ":";
const artifactKind = "system.artifacts:artifact";
const processItemKind = "system.artifacts:process_item";
const feedItemKind = FEED_ITEMS_PLUGIN_ID + ":feed_item";
const artifactLinks = new Set(["goal.output", "goal.output.proposal", "goal.input", "goal.input.proposal"]);
const privateModules = new Set(["private-work-context", "assistant", "agent-host"]);
const errors = defineErrorCodes("goals", { replica_links_invalid: "invalid" });
const invalid = () => errors.replica_links_invalid("replica_references_invalid");

// These subject names are written by Goals' input picker. Copy owners publish their own kind names.
const subjectKinds = new Map([
  ["goal", kind],
  ["feed_item", feedItemKind],
  ["pages_document", "94020ba8-1177-4976-a21a-f2ee58b702e2:document"],
  ["form", "320281a5-951e-4d88-8059-982a0578e75e:form"],
  ["dataset", "2c190cf4-acdf-4090-b805-ddfbc6327da3:dataset"],
  ["presentation", "a1be8c16-c50b-45ea-9235-3bc9a4df9e89:presentation"],
  ["todo_item", "e09bb1cc-e709-492a-a1f8-b27ed89514c8:todo"],
  ["image", "9be7b865-e8f0-45b5-9a69-56d79237ad94:image"],
]);
function subjectCopyKind(subjectKind: string, owner?: string): string {
  if (subjectKind.includes(":")) return subjectKind;
  const known = subjectKinds.get(subjectKind);
  if (known && (!owner || known.startsWith(owner + ":"))) return known;
  // The preview reports an unavailable owner for an unresolved subject kind.
  return `${owner ?? "subject"}:${subjectKind}`;
}

type Source = { kind: string; id: string; withId(id: string): string };
function bindingSource(row: ProjectReplicaRow): Source | undefined {
  const raw = String(row.source_ref);
  if (row.source_type === GOAL_PLUGIN_OBJECT_SOURCE) {
    const ref = parseGoalPluginObjectRef(raw);
    if (!ref) throw invalid();
    return { kind: subjectCopyKind(ref.kind), id: ref.id, withId: id => goalPluginObjectRef({ ...ref, id }) };
  }
  if (row.source_type === GOAL_MATERIAL_SNAPSHOT_SOURCE) {
    const ref = parseGoalMaterialSnapshotRef(raw);
    if (!ref) throw invalid();
    return { kind: processItemKind, id: ref.artifact_id, withId: id => goalMaterialSnapshotRef({ ...ref, artifact_id: id }) };
  }
  if (row.source_type === "feed_item" && raw.startsWith("feed-item:")) {
    const id = raw.slice("feed-item:".length);
    if (!id) throw invalid();
    return { kind: feedItemKind, id, withId: id => "feed-item:" + id };
  }
}

function edgeReference(ref: ObjectRef): { kind: string; id: string } | undefined {
  if (ref.module === "artifacts") return { kind: artifactKind, id: ref.id };
  if (ref.module === "plugins") return { kind: subjectCopyKind(ref.object_type ?? "object", ref.plugin_id), id: ref.id };
}

function portableEdges(value: PortableSections) {
  const edges = (value.facts[RELATION_EDGES_REPLICA_ID]!.context_edges ?? []).map(row => ({
    row, source: JSON.parse(String(row.source_json)) as ObjectRef, target: JSON.parse(String(row.target_json)) as ObjectRef,
  }));
  // Dropping selected revisions would leave an invalid edge history.
  const excluded = new Set(edges.filter(({ source, target }) => privateModules.has(source.module) || privateModules.has(target.module)).map(({ row }) => row.edge_key));
  return edges.filter(({ row }) => !excluded.has(row.edge_key));
}

type Subject = { kind: string; id: string };
function citedSubjects(row: ProjectReplicaRow): Subject[] {
  return JSON.parse(String(row.cited_subjects_json ?? "[]")) as Subject[];
}

function copyReferences(value: PortableSections, projectId: string): ProjectCopyReference[] {
  const goals = value.facts.goals!;
  const local = new Set(goals.goals!.map(row => row.goal_id));
  const refs = new Map<string, ProjectCopyReference>();
  const add = (ref: { kind: string; id: string } | undefined) => {
    if (!ref || (ref.kind === kind && local.has(ref.id))) return;
    const { kind: itemKind, id } = ref;
    refs.set(JSON.stringify([itemKind, id]), { kind: itemKind, id, projectId });
  };
  for (const row of goals.input_bindings ?? []) add(bindingSource(row));
  for (const { source, target } of portableEdges(value)) {
    add(edgeReference(source));
    add(edgeReference(target));
  }
  for (const row of goals.goal_event_concerns ?? []) {
    for (const subject of citedSubjects(row)) add({ kind: subjectCopyKind(subject.kind), id: subject.id });
  }
  return [...refs.values()];
}

// The copy owner's retry reads the rows back in SQLite primary-key order.
function orderedRows(rows: ProjectReplicaRow[], keys: readonly string[]): ProjectReplicaRow[] {
  return rows.sort((left, right) => {
    for (const key of keys) {
      const a = left[key];
      const b = right[key];
      if (a === b) continue;
      if (typeof a === "number" && typeof b === "number") return a - b;
      return Buffer.compare(Buffer.from(String(a)), Buffer.from(String(b)));
    }
    return 0;
  });
}

function copyEdges(value: PortableSections, map: ProjectCopyIdentity, bindings: readonly ProjectReplicaRow[]) {
  const bindingKeys = new Map<string, string>();
  for (const row of bindings) {
    if (typeof row.source_edge_key === "string") {
      bindingKeys.set(edgePrefix + row.source_edge_key, edgePrefix + "goal.input:" + map.id(kind + ".binding_id", String(row.binding_id)));
    }
  }
  const rebase = (ref: ObjectRef): ObjectRef => {
    const related = edgeReference(ref);
    return {
      ...ref,
      id: related ? map.id(related.kind, related.id) : ref.module === "projects" ? map.project(ref.id)! : ref.id,
      scope: { ...ref.scope, id: map.targetProjectId! },
      ...(typeof ref.project_id === "string" ? { project_id: map.project(ref.project_id) } : {}),
    };
  };
  const keys = new Map<string, string>();
  const edges = portableEdges(value).map(({ row, source, target }) => {
    const nextSource = rebase(source);
    const nextTarget = rebase(target);
    const oldKey = String(row.edge_key);
    const type = String(row.relation_type);
    let key = bindingKeys.get(oldKey) ?? oldKey;
    if (artifactLinks.has(type) && isGoalRef(source) && target.module === "artifacts" && target.version !== null) {
      const prefix = oldKey.startsWith(edgePrefix) ? edgePrefix : "";
      key = `${prefix}${type}:${nextSource.id}:${artifactSubjectId({ artifact_id: nextTarget.id, version: target.version })}`;
    }
    if (keys.has(oldKey) && keys.get(oldKey) !== key) throw invalid();
    keys.set(oldKey, key);
    return { ...row, edge_key: key, scope_id: map.targetProjectId, source_json: JSON.stringify(nextSource), target_json: JSON.stringify(nextTarget) };
  });
  for (const key of bindingKeys.keys()) if (!keys.has(key)) throw invalid();
  return { edges: orderedRows(edges, ["scope_kind", "scope_id", "edge_key", "revision"]), keys };
}

const definition = goalReplicationDefinition();
const tableKeys = new Map(definition.tables.map(table => [table.name, table.keys]));
const sequenceFields = new Set(definition.sequenceFields);
const decisionOperations = new Set(["decision_requested", "decision_cited", "user_decision", "concern_accepted"]);
const dataIds = new Map<string, string>([
  ["goal_id", kind], ["active_goal_id", kind], ["from_goal_id", kind], ["to_goal_id", kind],
  ["event_id", kind + ".event"], ["config_event_id", kind + ".event"], ["resolution_event_id", kind + ".event"],
  ...["criterion_id", "relation_id", "binding_id", "trash_record_id", "summary_id", "concern_id"].map(field => [field, kind + "." + field] as const),
]);
const privatePayloadFields = new Set(["cited_decision_id", "proposal_id", "proposal_item_id", "source_proposal_id"]);
const technicalJson = new Set(["payload_json", "scope_json", "cited_subjects_json"]);
const journalObjectKinds = new Map([
  ["goal", kind], ["goal_event_config", kind], ["goal_work_event", kind + ".event"], ["relation", kind + ".relation_id"],
]);

function forkGoals(value: PortableSections, map: ProjectCopyIdentity): PortableSections {
  const goals = value.facts.goals!;
  const { edges, keys } = copyEdges(value, map, goals.input_bindings ?? []);
  const journal = value.journal?.events ?? [];
  const removed = new Set<ProjectReplicaRow[string]>([
    ...(goals.goal_event_decision_requests ?? []).map(row => row.event_id),
    ...(goals.goal_event_applied_decisions ?? []).map(row => row.event_id),
    ...(goals.goal_event_concerns ?? []).filter(row => row.cited_decision_id).map(row => row.resolution_event_id),
  ].filter(id => typeof id === "string"));
  for (const row of journal) {
    const type = String(row.type).startsWith(edgePrefix) ? String(row.type).slice(edgePrefix.length) : String(row.type);
    if (type.startsWith("goal_tree_proposal.")
      || (type.startsWith("goal.event_state.") && decisionOperations.has(type.slice("goal.event_state.".length)))) removed.add(row.event_id);
  }
  let previous = "@start";
  const anchors = new Map<string, string>();
  for (const row of journal) {
    const eventId = String(row.event_id);
    if (!removed.has(eventId)) previous = "@event:" + map.id(kind + ".event", eventId);
    anchors.set(eventId, previous);
  }
  const criteria = new Set((goals.acceptance_criteria ?? []).map(row => row.criterion_id));
  const goalIds = new Set(goals.goals!.map(row => row.goal_id));
  const technical = (field: string, value: unknown): unknown => {
    // Reports, freeform document bodies, and authorship belong to the original historical record.
    if (field === "body" || field === "fields" || field === "actor_id") return value;
    if (sequenceFields.has(field) && typeof value === "string" && value.startsWith("@event:")) {
      return anchors.get(value.slice("@event:".length)) ?? value;
    }
    if (Array.isArray(value)) {
      if (field === "event_ids" || field === "supporting_event_ids") {
        return value.filter(id => !removed.has(id)).map(id => technical("event_id", id));
      }
      if (field === "requirement_ids") return value.map(id => technical("requirement_id", id));
      if (field === "cited_subjects") return value.map(subject => ({ ...subject, id: map.id(subjectCopyKind(subject.kind), subject.id) }));
      return value.map(item => technical("", item));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) =>
        privatePayloadFields.has(key) ? [] : [[key, technical(key, entry)]]));
    }
    if (typeof value !== "string" || !value) return value;
    if (field === "project_id" && value === map.sourceProjectId) return map.targetProjectId;
    if (field === "space_id" && value === map.sourceSpaceId) return map.targetSpaceId;
    if (field === "requirement_id" && criteria.has(value)) return map.id(kind + ".criterion_id", value);
    const ownerKind = dataIds.get(field);
    if (!ownerKind || (ownerKind === kind && !goalIds.has(value))) return value;
    return map.id(ownerKind, value);
  };
  // The other *_json columns contain owner-authored text and opaque report schemas.
  const rebaseRow = (row: ProjectReplicaRow, report = false): ProjectReplicaRow =>
    Object.fromEntries(Object.entries(row).map(([field, entry]) => {
      if (technicalJson.has(field) && typeof entry === "string") {
        if (field === "payload_json" && report) return [field, entry];
        return [field, JSON.stringify(technical(field.slice(0, -5), JSON.parse(entry)))];
      }
      return [field, technical(field, entry) as ProjectReplicaRow[string]];
    }));
  const facts = Object.fromEntries(Object.entries(goals).map(([table, rows]) => {
    if (table === "goal_event_applied_decisions" || table === "goal_event_decision_requests") return [table, []];
    const nextRows = rows.filter(row => table !== "goal_work_events" || !removed.has(row.event_id)).map(row => {
      const concerned = table === "goal_event_concerns" && (row.status === "accepted" || removed.has(row.resolution_event_id));
      const next = rebaseRow(concerned ? {
        ...row, status: "open", resolution_reason: null, resolution_event_id: null, cited_decision_id: null, previous_status: null,
      } : row, table === "goal_work_events" && row.kind === "report");
      if (table === "input_bindings") {
        const source = bindingSource(row);
        if (source) next.source_ref = source.withId(map.id(source.kind, source.id));
        if (typeof row.source_edge_key === "string") next.source_edge_key = keys.get(edgePrefix + row.source_edge_key)!.slice(edgePrefix.length);
      }
      return next;
    });
    return [table, orderedRows(nextRows, tableKeys.get(table) ?? [])];
  }));
  return {
    facts: {
      ...value.facts,
      goals: facts,
      governance: Object.fromEntries(Object.keys(value.facts.governance!).map(table => [table, []])),
      [RELATION_EDGES_REPLICA_ID]: { ...value.facts[RELATION_EDGES_REPLICA_ID], context_edges: edges },
    },
    ...(value.journal ? {
      journal: {
        ...value.journal,
        receipts: [],
        events: journal.filter(row => !removed.has(row.event_id)).map(row => {
          const objectKind = journalObjectKinds.get(String(row.object_type));
          return rebaseRow({ ...row, object_id: objectKind ? map.id(objectKind, String(row.object_id)) : row.object_id! });
        }),
      },
    } : {}),
  };
}

/** A copied board keeps saved work and its typed links. Executing work and approval grants stay in the source project. */
export const goalCopy: NonNullable<SyncSectionsDefinition["copy"]> = {
  kind,
  ids: value => value.facts.goals!.goals!.map(row => String(row.goal_id)),
  references: copyReferences,
  fork: forkGoals,
};
