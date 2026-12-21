import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalTreeProposalItemRecord, GoalTreeProposalRecord, GoalTreeProposalDecisionRecord } from "../contract/governance-collaboration.js";
import { storedJson } from "../stored-json.js";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";

export const decisionErrors = defineErrorCodes("goals.event_decision", {
  conclusion_required: "invalid",
  runtime_dialogue_not_user: "invalid",
  untrusted_actor: "invalid",
});

export const requestErrors = defineErrorCodes("goals.request", {
  idempotency_key_reused: "invalid",
});

export const treeErrors = defineErrorCodes("goals.goal_tree_proposal", {
  confidence_invalid: "invalid",
  not_found: "invalid",
  user_confirmation_required: "invalid",
});

export const governanceErrors = defineErrorCodes("goals.governance", {
  transition_invalid: "invalid",
});

export const proposalErrors = {
  "goals.goal_tree_proposal.confidence_invalid": treeErrors.confidence_invalid,
  "goals.goal_tree_proposal.user_confirmation_required": treeErrors.user_confirmation_required,
} as const;

/** Submission reports the first issue and keeps all the field paths in details. */
export function proposalIssueText(code: string, index: number) {
  if (code === "goals.goal_tree_proposal.confidence_invalid") return { key: "goals.error.proposal-confidence", args: { number: index + 1 } };
  if (code === "goals.goal_tree_proposal.user_confirmation_required") return { key: "goals.error.proposal-confirmation-required", args: { number: index + 1 } };
  return { key: "common.error.invalid" };
}

type GovernanceState =
  | GoalTreeProposalRecord["state"]
  | GoalTreeProposalItemRecord["state"];

const transitions: Record<string, Record<string, readonly string[]>> = {
  goal_tree_proposal: {
    pending: ["pending", "partially_applied", "approved", "rejected", "superseded", "closed"],
    partially_applied: ["partially_applied", "approved", "rejected", "superseded", "closed"],
    approved: ["approved", "closed"],
    rejected: ["rejected", "closed"],
    superseded: ["superseded"],
    dismissed: ["dismissed", "closed"],
    closed: ["closed"],
  },
  goal_tree_item: {
    pending: ["pending", "conflict", "approved", "applied", "rejected", "dismissed", "superseded"],
    conflict: ["conflict", "pending", "approved", "applied", "rejected", "dismissed", "superseded"],
    approved: ["approved", "applied", "rejected", "superseded"],
    applied: ["applied"],
    rejected: ["rejected"],
    dismissed: ["dismissed"],
    superseded: ["superseded"],
  },
};

export function assertGovernanceTransition(
  kind: keyof typeof transitions,
  from: GovernanceState,
  to: GovernanceState,
): void {
  if (transitions[kind][from]?.includes(to)) return;
  throw governanceErrors.transition_invalid(`Invalid ${kind} transition from ${from} to ${to}`, { key: "common.error.invalid" }, { kind, from, to },
  );
}

export function deriveGoalTreeProposalState(
  items: Pick<GoalTreeProposalItemRecord, "state">[],
): GoalTreeProposalRecord["state"] {
  const states = items.map((item) => item.state);
  const hasOpen = states.some((state) => state === "pending" || state === "conflict");
  const hasApplied = states.includes("applied");
  const hasRejected = states.includes("rejected");
  const hasSuperseded = states.includes("superseded");
  if (hasOpen) return hasApplied || hasRejected || hasSuperseded ? "partially_applied" : "pending";
  if (states.length > 0 && states.every((state) => state === "applied")) return "approved";
  if (states.length > 0 && states.every((state) => state === "rejected")) return "rejected";
  if (states.length > 0 && states.every((state) => state === "superseded")) return "superseded";
  return "closed";
}

export type GovernanceRow = Record<string, unknown>;

export function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function optionalText(value: unknown): string | null {
  return value == null ? null : String(value);
}

function number(value: unknown): number {
  return Number(value ?? 0);
}

export function mapGoalTreeProposalDecision(row: GovernanceRow, approval: ProjectTrustedDecision, partition: string): GoalTreeProposalDecisionRecord {
  return {
    decision_id: text(row.effect_id), project_id: partition,
    proposal_id: text(row.proposal_id), item_id: text(row.item_id),
    decision: text(row.result) as GoalTreeProposalDecisionRecord["decision"],
    actor_id: approval.actor_id,
    authority_source: approval.source.entry.source,
    runtime_actor_id: optionalText(row.runtime_actor_id), conversation_ref: approval.source.entry.conversation_ref,
    message_ref: approval.source.entry.message_ref, reason: text(row.reason),
    revision_proposal_id: optionalText(row.revision_proposal_id),
    materialized_objects: storedJson(row, "goal_tree_item_effects", "materialized_objects_json", []),
    created_at: text(row.created_at),
  };
}

export interface GoalTreeApprovalHistory {
  current(): ProjectTrustedDecision | undefined;
  read(projectId: string, id: string): ProjectTrustedDecision | null;
}

export function mapGoalTreeProposalItem(
  partition: string,
  row: GovernanceRow,
  decision: GoalTreeProposalDecisionRecord | null,
): GoalTreeProposalItemRecord {
  return {
    item_id: text(row.item_id), proposal_id: text(row.proposal_id), project_id: partition,
    ordinal: number(row.ordinal), kind: text(row.kind) as GoalTreeProposalItemRecord["kind"],
    operation: text(row.operation) as GoalTreeProposalItemRecord["operation"],
    payload: storedJson(row, "goal_tree_proposal_items", "payload_json", {}), source_refs: storedJson(row, "goal_tree_proposal_items", "source_refs_json", []),
    reason: text(row.reason), explanation: storedJson(row, "goal_tree_proposal_items", "explanation_json", null),
    confidence: number(row.confidence), affected_objects: storedJson(row, "goal_tree_proposal_items", "affected_objects_json", []),
    baseline_versions: storedJson(row, "goal_tree_proposal_items", "baseline_versions_json", []),
    requires_user_confirmation: Number(row.requires_user_confirmation ?? 0) === 1,
    state: text(row.state) as GoalTreeProposalItemRecord["state"],
    conflict: storedJson(row, "goal_tree_proposal_items", "conflict_json", null), decision,
    materialized_objects: storedJson(row, "goal_tree_proposal_items", "materialized_objects_json", []),
    revision_proposal_id: optionalText(row.revision_proposal_id),
    supersedes_item_id: optionalText(row.supersedes_item_id),
    created_at: text(row.created_at), updated_at: text(row.updated_at),
  };
}

export function mapGoalTreeProposal(
  partition: string,
  row: GovernanceRow,
  items: GoalTreeProposalItemRecord[],
  decisions: GoalTreeProposalDecisionRecord[],
): GoalTreeProposalRecord {
  return {
    proposal_id: text(row.proposal_id), project_id: partition,
    root_goal_id: optionalText(row.root_goal_id), submitted_by: text(row.submitted_by),
    submitted_session_id: optionalText(row.submitted_session_id),
    state: text(row.state) as GoalTreeProposalRecord["state"], version: number(row.version),
    supersedes_proposal_id: optionalText(row.supersedes_proposal_id),
    base_event_cursor: number(row.base_event_cursor), summary: text(row.summary),
    narrative: storedJson(row, "goal_tree_proposals", "narrative_json", null), decision: storedJson(row, "goal_tree_proposals", "decision_json", null),
    created_at: text(row.created_at), updated_at: text(row.updated_at),
    decided_at: optionalText(row.decided_at), items, decisions,
  };
}
