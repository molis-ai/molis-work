import type { ProjectReplicaRow, ProjectReplicaRows, ProjectReplicaDefinition } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

import { isRecord } from "@molis-ai/molis-work-plugin-sdk";

const errors = defineErrorCodes('goals', { replica_governance_invalid: 'invalid' });

function validObjects(value: ProjectReplicaRow[string], expected?: ProjectReplicaRow[string]): boolean {
  if (typeof value !== "string") return false;
  let items: unknown;
  try { items = JSON.parse(value); } catch { return false; }
  if (!Array.isArray(items)) return false;
  // Each confirmed item creates a single goal or adds/removes a single relationship.
  if (expected === undefined) return items.length === 0;
  const [item] = items;
  return (expected === "goal" || expected === "relation") && items.length === 1 && isRecord(item)
    && item.object_type === expected && typeof item.object_id === "string" && !!item.object_id.trim();
}

export function validateGovernanceReplication(rows: ProjectReplicaRows): void {
  const proposals = new Map(rows.goal_tree_proposals!.map(row => [row.proposal_id, row]));
  const superseded = new Set(rows.goal_tree_proposals!.map(row => row.supersedes_proposal_id).filter(Boolean));
  const items = new Map(rows.goal_tree_proposal_items!.map(row => [row.item_id, row]));
  for (const row of rows.goal_tree_proposals!) {
    const previous = row.supersedes_proposal_id;
    if (previous != null && (previous === row.proposal_id || !proposals.has(previous))) invalid();
  }
  for (const row of rows.goal_tree_proposal_items!) {
    const proposal = proposals.get(row.proposal_id);
    if (!proposal || !validObjects(row.materialized_objects_json, row.state === "applied" ? row.kind : undefined)) invalid();
    if (row.revision_proposal_id != null && (row.revision_proposal_id === row.proposal_id ||
      proposals.get(row.revision_proposal_id)?.supersedes_proposal_id !== row.proposal_id)) invalid();
    if (row.supersedes_item_id != null && items.get(row.supersedes_item_id)?.proposal_id !== proposal.supersedes_proposal_id) invalid();
  }
  const byItem = new Map<ProjectReplicaRow[string], ProjectReplicaRow[]>();
  for (const row of rows.goal_tree_item_effects!) {
    if (!proposals.has(row.proposal_id) || items.get(row.item_id)?.proposal_id !== row.proposal_id) invalid();
    if (row.result !== 'confirmed' && !validObjects(row.materialized_objects_json)) invalid();
    if ((row.result === 'revised') !== (row.revision_proposal_id != null)) invalid();
    const group = byItem.get(row.item_id) ?? [];
    if (group.some(other => other.result !== 'conflict' && row.result !== 'conflict')) invalid();
    group.push(row); byItem.set(row.item_id, group);
    if (typeof row.approval_id !== 'string' || !row.approval_id || !['confirmed','rejected','revised','conflict'].includes(String(row.result))) invalid();
  }
  for (const [id, history] of byItem) {
    const item = items.get(id)!;
    const settled = history.find(row => row.result !== 'conflict');
    // A conflict can later be rechecked to pending or superseded. A final effect's object result and revision stay unchanged.
    if (!settled) {
      if (!['pending', 'conflict', 'superseded'].includes(String(item.state)) || item.revision_proposal_id !== null
        || item.materialized_objects_json !== '[]') invalid();
      continue;
    }
    const expected = { confirmed: 'applied', rejected: 'rejected', revised: 'superseded' } as const;
    if (item.state !== expected[settled.result as keyof typeof expected]
      || item.materialized_objects_json !== settled.materialized_objects_json || item.revision_proposal_id !== settled.revision_proposal_id) invalid();
  }
  for (const item of rows.goal_tree_proposal_items!) {
    if (byItem.has(item.item_id!)) continue;
    const needsDecision = item.state === 'applied' || item.state === 'rejected' || item.state === 'approved'
      || item.revision_proposal_id !== null
      || (item.state === 'superseded' && !superseded.has(item.proposal_id));
    if (needsDecision) invalid();
  }
}

function invalid(): never { throw errors.replica_governance_invalid("Invalid provenance in a synced proposal or decision", { key: "common.error.invalid" }); }

/** Explicit portable owner fields. No sessions, executing work or private credentials. */
export function governanceReplicationDefinition(): ProjectReplicaDefinition {
  return {
    id: 'governance',
    assetKind:'project_goals',
    tables: [
      {"name":"goal_tree_proposals","columns":["proposal_id","root_goal_id","submitted_by","submitted_session_id","state","version","supersedes_proposal_id","base_event_cursor","summary","narrative_json","decision_json","created_at","updated_at","decided_at"],"keys":["proposal_id"]},
      {"name":"goal_tree_proposal_items","columns":["item_id","proposal_id","ordinal","kind","operation","payload_json","source_refs_json","reason","explanation_json","confidence","affected_objects_json","baseline_versions_json","state","conflict_json","materialized_objects_json","revision_proposal_id","supersedes_item_id","created_at","updated_at"],"keys":["item_id"]},
      {"name":"goal_tree_item_effects","columns":["effect_id","proposal_id","item_id","approval_id","result","runtime_actor_id","reason","revision_proposal_id","materialized_objects_json","created_at"],"keys":["effect_id"]},
    ],
    journalTypes: ["goal_tree_proposal.%"],
    receiptOperations: ["submit_goal_tree_proposal","check_goal_tree_proposal","decide_goal_tree_proposal"],
    sequenceFields: ["base_event_cursor","observed_event_cursor","event_cursor"],
    validate: validateGovernanceReplication,
  };
}
