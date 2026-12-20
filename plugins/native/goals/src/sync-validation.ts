import { GOALS_PLUGIN_ID } from "./identity.js";
import type { ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isGoalRef } from "./ledger-refs.js";
import type { ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { RELATION_EDGES_REPLICA_ID } from "@molis-ai/molis-work-contracts/modules/context-ledger";
const errors = defineErrorCodes("goals", { replica_links_invalid: "invalid" });
const replicaError = (message: string) => errors.replica_links_invalid(message, { key: "common.error.invalid" });
export function validateGoalSections(facts: Readonly<Record<string, ProjectReplicaRows>>): void {
  const goals = facts.goals!, governance = facts.governance!, context = facts[RELATION_EDGES_REPLICA_ID]!;
  const ids = new Set(goals.goals!.map(r => r.goal_id));
  for (const row of governance.goal_tree_proposals!) if (row.root_goal_id && !ids.has(row.root_goal_id)) throw replicaError("Synced proposal references a missing root goal");
  for (const row of goals.goal_event_applied_decisions!) {
    if (!ids.has(row.goal_id) || typeof row.governance_decision_id !== "string" || !row.governance_decision_id) throw replicaError("Synced decision lacks its goal or governance record");
  }
  const parseJson = (value: unknown): unknown => {
    try { return JSON.parse(String(value)); } catch { throw replicaError("Synced reference JSON is unreadable"); }
  };
  const edges = new Map(context.context_edges!.map(r => [r.edge_key, r]));
  for (const row of goals.input_bindings!) if (row.source_edge_key) {
    const edge = edges.get(`${GOALS_PLUGIN_ID}:${row.source_edge_key}`);
    const source = edge ? parseJson(edge.source_json) as { id?: unknown } : null;
    if (!source || source.id !== row.goal_id) throw replicaError("Synced input does not match its reference");
  }
  for (const row of context.context_edges!) for (const json of [row.source_json, row.target_json]) {
    const raw = parseJson(json);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw replicaError("Synced reference JSON is invalid");
    const ref = raw as Pick<ObjectRef, "module" | "plugin_id" | "object_type" | "id">;
    if (isGoalRef(ref) && !ids.has(ref.id)) throw replicaError("Synced reference points to a missing goal");
  }
}
