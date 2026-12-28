import type { GoalsPlanningApi, GoalsQueryApi, PlanningGraphIssue } from "./contract/goals.js";
import type {
  GoalTreeProposalCheckInput,
  GoalTreeProposalCheckResult,
  GoalTreeProposalDecideInput,
  GoalTreeProposalDecisionAuthority,
  GoalTreeProposalItemDecisionInput,
  GoalTreeProposalItemRecord,
  GoalTreeProposalRecord,
  GovernanceApplicationApi,
  GovernanceProvenanceApi,
} from "./contract/governance-collaboration.js";
import type { GoalTreeMaterializationApplication, GoalTreeMaterializationConflicts } from "./goal-tree-materialization.js";
import { treeErrors, type GoalTreeApplicationApi, type GoalTreeInputReader, type GoalTreeQueryApplication, type TreeErrorCode } from "./goal-tree-submission.js";
import { requestHash } from "./module/command-support.js";
import { GoalTreeProposalNormalizer, type NormalizedGoalTreeProposalItem } from "./proposal-normalizer.js";

export interface NormalizedGoalTreeProposalDecision {
  item_id: string;
  decision: GoalTreeProposalItemDecisionInput["decision"];
  reason: string;
  revised_item: NormalizedGoalTreeProposalItem | null;
}

export function requiredTreeText(value: string, code: TreeErrorCode, message: string): string {
  const text = value.trim();
  if (!text) throw treeErrors[code](message, { key: "common.error.invalid" });
  return text;
}

/** Trusted decision wire validation; no decision or owner facts are written. */
export function createGoalTreeDecisionNormalizer(provenance: GovernanceProvenanceApi) {
  const items = new GoalTreeProposalNormalizer(provenance);
  return {
    normalizeAuthority(authority: GoalTreeProposalDecisionAuthority): GoalTreeProposalDecisionAuthority {
      if (!authority || authority.actor_kind !== "user") {
        throw treeErrors["goals.goal_tree_proposal.user_authority_required"]("Decision lacks verified user authority", { key: "goals.error.decision-person-only" });
      }
      if (![
        "runtime_dialogue",
        "web",
      ].includes(authority.authority_source)) {
        throw treeErrors["goals.goal_tree_proposal.authority_source_invalid"]("Unrecognized proposal decision source", { key: "common.error.invalid" });
      }
      return {
        actor_id: requiredTreeText(
          authority.actor_id,
          "goals.goal_tree_proposal.user_actor_required",
          "Missing user ID for proposal decision",
        ),
        actor_kind: "user",
        authority_source: authority.authority_source,
        conversation_ref: requiredTreeText(
          authority.conversation_ref,
          "goals.goal_tree_proposal.conversation_ref_required",
          "Missing conversation reference for proposal decision",
        ),
        message_ref: requiredTreeText(
          authority.message_ref,
          "goals.goal_tree_proposal.message_ref_required",
          "Missing message reference for proposal decision",
        ),
        whole_confirmation_prompted: authority.whole_confirmation_prompted === true,
        prompted_proposal_id: authority.prompted_proposal_id == null
          ? undefined
          : requiredTreeText(
            authority.prompted_proposal_id,
            "goals.goal_tree_proposal.prompted_proposal_id_required",
            "Missing prompted proposal ID for whole confirmation",
          ),
      };
    },
    normalizeDecisions(decisions: GoalTreeProposalItemDecisionInput[] | undefined, fallbackReason: string | undefined): NormalizedGoalTreeProposalDecision[] {
      const ids = new Set<string>();
      return (decisions ?? []).map((decision, index) => {
        const itemId = requiredTreeText(
          decision.item_id,
          "goals.goal_tree_proposal.decision_item_required",
          `Decision ${index + 1} lacks an item ID`,
        );
        if (!["confirm", "reject", "revise"].includes(decision.decision)) {
          throw treeErrors["goals.goal_tree_proposal.item_operation_invalid"]("Unknown proposal decision", { key: "common.error.invalid" });
        }
        if (ids.has(itemId)) {
          throw treeErrors["goals.goal_tree_proposal.decision_item_duplicate"]("Repeated decision on the same proposal item", { key: "goals.error.decision-item-duplicate" });
        }
        ids.add(itemId);
        // A reason is optional on each item decision (BP goals proposal decision reason optional).
        const reasonText = (decision.reason || fallbackReason || "").trim();
        const revisedItem = decision.revised_item
          ? items
            .normalizeGoalTreeProposalItems([decision.revised_item])[0] ?? null
          : null;
        if (decision.decision === "revise" && !revisedItem) {
          throw treeErrors["goals.goal_tree_proposal.revision_item_required"]("Revision lacks the replacement item", { key: "goals.error.revision-item-required" });
        }
        if (decision.decision !== "revise" && revisedItem) {
          throw treeErrors["goals.goal_tree_proposal.revision_item_unexpected"]("Only revision decisions accept a replacement item", { key: "goals.error.revision-item-unexpected" });
        }
        return {
          item_id: itemId,
          decision: decision.decision,
          reason: reasonText,
          revised_item: revisedItem,
        };
      });
    },
  };
}
export type GoalTreeDecisionNormalizer = ReturnType<typeof createGoalTreeDecisionNormalizer>;

/** Validate the exact user decision against current owner facts before any materialization. */
export function createGoalTreeDecisionPlan(ports: {
  goals: { query: Pick<GoalsQueryApi, "getGoal" | "snapshot">; planning: Pick<GoalsPlanningApi, "proposalGraphIssues"> };
  query: GoalTreeQueryApplication; inputs: GoalTreeInputReader; normalizer: GoalTreeDecisionNormalizer;
  conflicts: GoalTreeMaterializationConflicts;
}) {
  const self = {
    abortWholeConfirmation(item: GoalTreeProposalItemRecord, conflict: Record<string, unknown>): never {
      throw treeErrors["goals.goal_tree_proposal.whole_confirmation_conflict"](`Cannot apply proposal item ${item.item_id} during whole confirmation`, { key: "goals.error.proposal-conflict" }, {
        item_id: item.item_id,
        original_code: conflict.code ?? null,
        conflict,
        next_action: "check_and_revise",
      });
    },
    prepare(input: GoalTreeProposalDecideInput, proposal: GoalTreeProposalRecord, authority: GoalTreeProposalDecisionAuthority) {
      const wholeConfirmation = input.confirm_all_pending === true;
      let decisions = ports.normalizer.normalizeDecisions(input.decisions, input.reason);
      if (wholeConfirmation) {
        if (decisions.length > 0) {
          throw treeErrors["goals.goal_tree_proposal.whole_confirmation_mixed"]("Whole proposal confirmation includes item decisions", { key: "goals.error.proposal-confirmation-mixed" });
        }
        if (proposal.state !== "pending") {
          throw treeErrors["goals.goal_tree_proposal.whole_confirmation_requires_pristine_proposal"]("Whole confirmation requires a pending proposal", { key: "goals.error.proposal-partly-applied" }, {
            proposal_id: proposal.proposal_id,
            state: proposal.state,
            next_action: "create_revision_from_current_tree",
          });
        }
        if (
          authority.whole_confirmation_prompted !== true ||
          (authority.authority_source === "runtime_dialogue" &&
            authority.prompted_proposal_id !== proposal.proposal_id)
        ) {
          throw treeErrors["goals.goal_tree_proposal.whole_confirmation_ambiguous"]("Whole confirmation is not bound to the prompted proposal", { key: "goals.error.proposal-confirmation-ambiguous" }, {
            proposal_id: proposal.proposal_id,
            whole_confirmation_prompted: authority.whole_confirmation_prompted === true,
            prompted_proposal_id: authority.prompted_proposal_id ?? null,
            next_action: "bind_confirmation_to_exact_proposal_or_decide_items",
          });
        }
        const existingConflict = proposal.items.find((item) => item.state === "conflict");
        if (existingConflict) {
          self.abortWholeConfirmation(existingConflict, existingConflict.conflict ?? {
            code: "goals.goal_tree_proposal.item_conflict",
            message: "Proposal item conflicts with current facts",
          });
        }
        const sharedReason = (input.reason ?? "").trim();
        decisions = proposal.items
          .filter((item) => item.state === "pending")
          .map((item) => ({ item_id: item.item_id, decision: "confirm" as const, reason: sharedReason, revised_item: null }));
      }
      if (decisions.length === 0) {
        throw treeErrors["goals.goal_tree_proposal.decisions_required"]("No proposal items selected for decision", { key: "goals.error.proposal-decision-required" });
      }

      const itemsById = new Map(proposal.items.map((item) => [item.item_id, item]));
      for (const decision of decisions) {
        const item = itemsById.get(decision.item_id);
        if (!item) {
          throw treeErrors["goals.goal_tree_proposal.decision_item_not_found"]("Decision item not found in proposal", { key: "goals.error.proposal-item-missing" });
        }
        if (item.state !== "pending" && item.state !== "conflict") {
          throw treeErrors["goals.goal_tree_proposal.decision_item_closed"]("Proposal item already decided", { key: "goals.error.proposal-item-closed" });
        }
      }

      const planningIssues = ports.goals.planning.proposalGraphIssues(
        input.project_id,
        decisions
          .filter((decision) => decision.decision === "confirm")
          .map((decision) => itemsById.get(decision.item_id)!),
      );
      const planningConflicts = new Map<string, PlanningGraphIssue>();
      for (const issue of planningIssues) {
        for (const item of itemsById.values()) {
          if (issue.relation_ids.some((relationId) => relationId === `proposal:${item.item_id}:0`)) {
            planningConflicts.set(item.item_id, issue);
          }
        }
      }

      return { decisions, itemsById, planningConflicts };
    },
  };
  return self;
}
export type GoalTreeDecisionPlan = ReturnType<typeof createGoalTreeDecisionPlan>;

export function createGoalTreeCheckApplication(ports: {
  goals: { query: Pick<GoalsQueryApi, "getGoal">; planning: Pick<GoalsPlanningApi, "proposalGraphIssues"> };
  governance: Pick<GovernanceApplicationApi, "records" | "query">;
  query: GoalTreeQueryApplication;
  materialization: GoalTreeMaterializationApplication;
  clock: () => Date;
}): Pick<GoalTreeApplicationApi, "checkGoalTreeProposal"> {
  return {
    checkGoalTreeProposal(input: GoalTreeProposalCheckInput): GoalTreeProposalCheckResult {
      const actorId = requiredTreeText(
        input.actor_id,
        "goals.goal_tree_proposal.actor_required",
        "Missing actor ID for proposal check",
      );
      const proposalId = requiredTreeText(
        input.proposal_id,
        "goals.goal_tree_proposal.id_required",
        "Missing proposal ID for check",
      );
      const proposalView = ports.query.listGoalTreeProposals({
        project_id: input.project_id,
        proposal_id: proposalId,
      }).proposals[0];
      if (!proposalView) {
        throw treeErrors["goals.goal_tree_proposal.not_found"]("Goal tree proposal not found", { key: "goals.error.proposal-missing" });
      }
      const canonicalProposalId = proposalView.proposal_id;
      const hash = requestHash({ project_id: input.project_id, proposal_id: canonicalProposalId, actor_id: actorId });
      return ports.governance.records.executeGoalTreeCheck({
        project_id: input.project_id, actor_id: actorId, idempotency_key: input.idempotency_key, request_hash: hash,
      }, () => {
        const proposal = ports.query.readNative(input.project_id, canonicalProposalId);
        const now = ports.clock().toISOString();
        const conflictItemIdSet = new Set<string>();
        for (const item of proposal.items) {
          if (item.state !== "pending" && item.state !== "conflict") continue;
          const baselineConflicts = item.baseline_versions.flatMap((baseline) => {
            const current = ports.query.baselines.objectVersion(input.project_id, baseline);
            return baseline.exists === current.exists && baseline.version === current.version
              ? []
              : [{ object: { object_type: baseline.object_type, object_id: baseline.object_id }, baseline, current }];
          });
          const conflict = baselineConflicts.length > 0 ? { objects: baselineConflicts } : null;
          if (conflict) conflictItemIdSet.add(item.item_id);
          ports.governance.records.setGoalTreeItemCheck(
            canonicalProposalId,
            item.item_id,
            conflict ? "conflict" : "pending",
            conflict,
            now,
          );
        }
        const checkedItems = ports.query.readNative(input.project_id, canonicalProposalId).items;
        const materializationConflicts = ports.materialization.preflight(
          input.project_id,
          checkedItems.filter((item) => item.state === "pending"),
          actorId,
          now,
        );
        for (const item of checkedItems) {
          const conflict = materializationConflicts.get(item.item_id);
          if (!conflict) continue;
          conflictItemIdSet.add(item.item_id);
          ports.governance.records.setGoalTreeItemCheck(
            canonicalProposalId,
            item.item_id,
            "conflict",
            conflict,
            now,
          );
        }
        const conflictItemIds = proposal.items
          .filter((item) => conflictItemIdSet.has(item.item_id))
          .map((item) => item.item_id);
        const planningIssues = ports.goals.planning.proposalGraphIssues(input.project_id, checkedItems.filter(item => item.state === "pending"));
        const cursor = ports.governance.records.recordGoalTreeCheck({
          project_id: input.project_id, proposal_id: canonicalProposalId, actor_id: actorId,
          conflict_item_ids: conflictItemIds, planning_issue_codes: planningIssues.map(issue => issue.code), at: now,
        });
        const outcome: GoalTreeProposalCheckResult = {
          proposal: ports.query.readNative(input.project_id, canonicalProposalId),
          conflict_item_ids: conflictItemIds,
          planning_issues: planningIssues,
          observed_event_cursor: cursor,
        };
        return { value: outcome, at: now };
      });
    },
  };
}
export type GoalTreeCheckApplication = ReturnType<typeof createGoalTreeCheckApplication>;
