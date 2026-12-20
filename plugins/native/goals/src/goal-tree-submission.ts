import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { treeErrors, type TreeErrorCode } from "./goal-tree-errors.js";
import { requestHash } from "./module/command-support.js";
import { randomUUID } from "node:crypto";
import type { GoalsQueryApi, GoalsApplicationApi, GoalRecord } from "./contract/goals.js";
import type { GovernanceApplicationApi, GoalTreeProposalSubmitInput, GoalTreeProposalRecord } from "./contract/governance-collaboration.js";
import type { GoalTreeApplicationApi } from "./goal-tree-contract.js";
import { GoalTreeQueryApplication } from "./goal-tree-query.js";
import { GoalTreeProposalNormalizer } from "./proposal-normalizer.js";
import type { GoalDecisionAttentionSync } from "./goal-decision-attention.js";

export interface GoalTreeSubmissionPorts {
  goals: Pick<GoalsApplicationApi, "commands" | "planning"> & { query: GoalsQueryApi };
  governance: Pick<GovernanceApplicationApi, "records" | "query" | "provenance">;
  query: GoalTreeQueryApplication;
  clock: () => Date;
  attention?: Pick<GoalDecisionAttentionSync, "settleProposal">;
}

/** Submit a proposal, never materialize its suggested Goal and relation changes. */
export class GoalTreeSubmissionApplication implements Pick<GoalTreeApplicationApi, "submitGoalTreeProposal"> {
  private readonly normalizer: GoalTreeProposalNormalizer;
  constructor(private readonly ports: GoalTreeSubmissionPorts) {
    this.normalizer = new GoalTreeProposalNormalizer(ports.governance.provenance);
  }

  submitGoalTreeProposal(
    input: GoalTreeProposalSubmitInput,
  ): { proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number } {
    const actorId = this.requiredText(
      input.actor_id,
      "goals.goal_tree_proposal.actor_required",
      "Missing actor ID for proposal submission", { key: "common.error.invalid" },
    );
    const summary = this.requiredText(
      input.summary,
      "goals.goal_tree_proposal.summary_required",
      "Missing proposal summary", { key: "goals.error.proposal-summary-required" },
    );
    const items = this.normalizer.normalizeGoalTreeProposalItems(input.items);
    const narrative = this.normalizer.normalizeGoalTreeProposalNarrative(input.narrative, items.length);
    const rootGoalId = input.root_goal_id?.trim() || null;
    const supersedesProposalId = input.supersedes_proposal_id?.trim() || null;
    const hash = requestHash({
      project_id: input.project_id,
      actor_id: actorId,
      submitted_session_id: input.submitted_session_id ?? null,
      root_goal_id: rootGoalId,
      summary,
      narrative,
      items: input.items,
      base_event_cursor: input.base_event_cursor ?? null,
      supersedes_proposal_id: supersedesProposalId,
    });
    const result = this.ports.governance.records.executeGoalTreeSubmission({
      project_id: input.project_id, actor_id: actorId, idempotency_key: input.idempotency_key, request_hash: hash,
    }, () => {
      this.requireGoalsLibrary(input.project_id);
      const currentCursor = this.ports.governance.query.eventCursor(input.project_id);
      const baseEventCursor = input.base_event_cursor ?? currentCursor;
      if (baseEventCursor > currentCursor) {
        throw treeErrors["goals.goal_tree_proposal.base_cursor_invalid"]("Invalid proposal base event cursor", { key: "common.error.invalid" });
      }

      let previous: GoalTreeProposalRecord | null = null;
      if (supersedesProposalId) {
        previous = this.ports.query.listGoalTreeProposals({
          project_id: input.project_id,
          proposal_id: supersedesProposalId,
        }).proposals[0] ?? null;
        if (!previous) {
          throw treeErrors["goals.goal_tree_proposal.not_found"]("Goal tree proposal not found", { key: "goals.error.proposal-missing" });
        }
        if (previous.state !== "pending") {
          throw treeErrors["goals.goal_tree_proposal.revision_not_pending"]("Revision target is no longer pending", { key: "goals.error.proposal-closed" });
        }
        if (previous.submitted_by !== actorId) {
          throw treeErrors["goals.goal_tree_proposal.revision_not_owner"]("Only the original submitter may revise a proposal", { key: "goals.error.revision-owner" });
        }
      }
      const canonicalSupersedesProposalId = previous?.proposal_id ?? null;
      const effectiveRootGoalId = rootGoalId ?? previous?.root_goal_id ?? null;
      if (effectiveRootGoalId) this.requireGoalOnBoard(input.project_id, effectiveRootGoalId);
      if (!previous && items.some((item) => item.supersedes_item_id)) {
        throw treeErrors["goals.goal_tree_proposal.item_revision_without_proposal"]("Superseded item without a superseded proposal", { key: "common.error.invalid" });
      }
      if (previous) {
        const priorItemIds = new Set(previous.items.map((item) => item.item_id));
        for (const item of items) {
          if (item.supersedes_item_id && !priorItemIds.has(item.supersedes_item_id)) {
            throw treeErrors["goals.goal_tree_proposal.item_revision_unknown"]("Superseded item not found in original proposal", { key: "goals.error.proposal-item-missing" });
          }
        }
      }

      for (const [index, item] of items.entries()) {
        const existingItem = this.ports.governance.records.findGoalTreeItemOwner(item.item_id);
        if (!existingItem) continue;
        const conflictingProposalId = existingItem.proposal_id;
        throw treeErrors["goals.goal_tree_proposal.item_id_conflict"](`Proposal item ${index + 1} reuses an assigned item ID`, { key: "common.error.invalid" }, {
            path: `items[${index}].item_id`,
            received_value: item.item_id,
            conflicting_proposal_id: conflictingProposalId,
            conflicting_project_id: existingItem.project_id,
            next_action: "use_unique_item_id",
            recovery: "Generate a new globally unique item_id; if revising an existing item, also set supersedes_proposal_id and supersedes_item_id. A failed call does not create a proposal.",
          });
      }

      const proposalId = `goal-tree-proposal-${randomUUID()}`;
      const now = this.ports.clock().toISOString();
      const version = (previous?.version ?? 0) + 1;
      this.ports.governance.records.insertGoalTreeProposal({
        proposal_id: proposalId,
        project_id: input.project_id,
        root_goal_id: effectiveRootGoalId,
        submitted_by: actorId,
        submitted_session_id: input.submitted_session_id?.trim() || null,
        state: "pending",
        version,
        supersedes_proposal_id: canonicalSupersedesProposalId,
        base_event_cursor: baseEventCursor,
        summary,
        narrative,
        created_at: now,
        updated_at: now,
      });
      for (const [index, item] of items.entries()) {
        const baselineVersions = item.affected_objects.map((object) =>
          this.ports.query.baselines.objectVersion(input.project_id, object),
        );
        this.ports.governance.records.insertGoalTreeProposalItem({
          item_id: item.item_id,
          proposal_id: proposalId,
          project_id: input.project_id,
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
          supersedes_item_id: item.supersedes_item_id,
          created_at: now,
          updated_at: now,
        });
      }
      if (previous) this.ports.governance.records.supersedeGoalTreeProposal(previous.proposal_id, now);
      const cursor = this.ports.governance.records.recordGoalTreeSubmission({
        project_id: input.project_id, proposal_id: proposalId, actor_id: actorId,
        root_goal_id: effectiveRootGoalId,
        base_event_cursor: baseEventCursor, version, supersedes_proposal_id: canonicalSupersedesProposalId,
        item_ids: items.map(item => item.item_id), at: now,
      });
      const proposal = this.ports.query.readNative(input.project_id, proposalId);
      const outcome = { proposal, observed_event_cursor: cursor };
      return outcome;
    });
    this.ports.attention?.settleProposal(input.project_id, result.proposal, !result.replayed);
    return result;
  }

  private requiredText(value: string, code: TreeErrorCode, message: string, text: ActionErrorText): string {
    const trimmed = value.trim();
    if (!trimmed) throw treeErrors[code](message, text);
    return trimmed;
  }

  private requireGoalsLibrary(projectId: string): void {
    if (!this.ports.goals.query.getBoard(projectId)) throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
  }

  private requireGoalOnBoard(projectId: string, goalId: string): GoalRecord {
    const goal = this.ports.goals.query.getGoal(projectId, goalId);
    if (!goal) throw treeErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    return goal;
  }
}
