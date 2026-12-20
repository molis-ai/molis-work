import { treeErrors } from "./goal-tree-errors.js";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { randomUUID } from "node:crypto";
import type { GoalsQueryApi, GoalsPlanningApi } from "./contract/goals.js";
import type { GovernanceApplicationApi, GoalTreeSemanticReview, GoalTreeProposalRecord, GoalTreeProposalDecisionAuthority } from "./contract/governance-collaboration.js";
import type { NormalizedGoalTreeProposalDecision } from "./goal-tree-decision-inputs.js";
import type { NormalizedGoalTreeProposalItem } from "./proposal-normalizer.js";
import type { GoalTreeQueryApplication } from "./goal-tree-query.js";
import type { GoalTreeInputReader } from "./goal-tree-inputs.js";

/** Preserve proposal revisions under the original Goal Tree records. */
export class GoalTreeDecisionFollowup {
  constructor(private readonly ports: {
    goals: { query: Pick<GoalsQueryApi, "getRelation" | "listRelations">; planning: Pick<GoalsPlanningApi, "analyzeChange"> };
    governance: Pick<GovernanceApplicationApi, "records" | "query" | "provenance">;
    query: GoalTreeQueryApplication; inputs: GoalTreeInputReader;
  }) {}
  goalTreeSemanticReview(projectId: string, changedGoalIds: string[]): GoalTreeSemanticReview | null {
    const changed = [...new Set(changedGoalIds)].sort();
    if (changed.length === 0) return null;
    const impact = this.ports.goals.planning.analyzeChange(projectId, changed);
    const required = impact.affected_ancestors.length > 0 ||
      impact.affected_dependents.length > 0 ||
      impact.adjacent_dependencies.length > 0;
    return {
      ...impact,
      structural_validation: "passed",
      status: required ? "required" : "not_required",
      next_action: required ? "review_affected_subgraph" : "continue",
      review_action: { capability_id: "goals.planning.impact" },
      canonical_changes_require_new_user_confirmation: true,
    };
  }

  createGoalTreeProposalRevision(
    projectId: string,
    proposal: GoalTreeProposalRecord,
    revisions: Array<NormalizedGoalTreeProposalDecision & { revised_item: NormalizedGoalTreeProposalItem }>,
    authority: GoalTreeProposalDecisionAuthority,
    runtimeActorId: string | null,
    at: string,
  ): GoalTreeProposalRecord {
    const proposalId = `goal-tree-proposal-${randomUUID()}`;
    const itemIds = new Set<string>();
    for (const revision of revisions) {
      if (itemIds.has(revision.revised_item.item_id)) {
        throw treeErrors["goals.goal_tree_proposal.revision_item_id_duplicate"]("Duplicate item ID in proposed revision", { key: "common.error.invalid" });
      }
      itemIds.add(revision.revised_item.item_id);
      const existing = this.ports.governance.records.findGoalTreeItemOwner(
        revision.revised_item.item_id,
      );
      if (existing) {
        throw treeErrors["goals.goal_tree_proposal.revision_item_id_exists"]("Revised item ID already in use", { key: "common.error.invalid" });
      }
    }
    const version = proposal.version + 1;
    const summary = tryUiText("goals.proposal.revision-summary", { version: proposal.version, reasons: listArg(revisions.map((item) => item.reason)) })
      ?? `User requested revision v${proposal.version}: ${revisions.map((item) => item.reason).join("; ")}`;
    this.ports.governance.records.insertGoalTreeProposal({
      proposal_id: proposalId,
      project_id: projectId,
      root_goal_id: proposal.root_goal_id,
      submitted_by: runtimeActorId ?? authority.actor_id,
      submitted_session_id: proposal.submitted_session_id,
      state: "pending",
      version,
      supersedes_proposal_id: proposal.proposal_id,
      base_event_cursor: this.ports.governance.query.eventCursor(projectId),
      summary,
      narrative: proposal.narrative,
      created_at: at,
      updated_at: at,
    });
    for (const [index, revision] of revisions.entries()) {
      const item = revision.revised_item;
      const baselineVersions = item.affected_objects.map((object) => this.ports.query.baselines.objectVersion(projectId, object));
      this.ports.governance.records.insertGoalTreeProposalItem({
        item_id: item.item_id,
        proposal_id: proposalId,
        project_id: projectId,
        ordinal: index + 1,
        kind: item.kind,
        operation: item.operation,
        payload: item.payload,
        source_refs: item.source_refs,
        reason: item.reason,
        explanation: item.explanation,
        confidence: item.confidence,
        affected_objects: item.affected_objects,
        baseline_versions: baselineVersions,
        requires_user_confirmation: true,
        state: "pending",
        supersedes_item_id: revision.item_id,
        created_at: at,
        updated_at: at,
      });
    }
    this.ports.governance.records.recordGoalTreeRevision({
      project_id: projectId, proposal_id: proposalId, authority, supersedes_proposal_id: proposal.proposal_id,
      supersedes_item_ids: revisions.map(item => item.item_id), at,
    });
    return this.ports.query.readNative(projectId, proposalId);
  }
}
