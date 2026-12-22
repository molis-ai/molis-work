import { treeErrors, type TreeErrorCode } from "./goal-tree-submission.js";
import type { GoalTreeProposalDecisionAuthority, GoalTreeProposalItemDecisionInput, GovernanceProvenanceApi, GoalTreeProposalRecord, GoalTreeProposalItemRecord, GoalTreeProposalDecideInput, GovernanceApplicationApi, GoalTreeSemanticReview, GoalTreeProposalCheckInput, GoalTreeProposalCheckResult, ProposalAffectedObject } from "./contract/governance-collaboration.js";
import { GoalTreeProposalNormalizer, type NormalizedGoalTreeProposalItem } from "./proposal-normalizer.js";
import type { GoalsQueryApi, GoalsPlanningApi, PlanningGraphIssue, GoalsApplicationApi } from "./contract/goals.js";
import { GoalTreeQueryApplication } from "./goal-tree-submission.js";
import type { GoalTreeInputReader } from "./goal-tree-submission.js";
import { type GoalTreeMaterializationConflicts, goalTreeConflict } from "./goal-tree-materialization.js";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { randomUUID } from "node:crypto";
import { requestHash } from "./module/command-support.js";
import type { GoalTreeApplicationApi, GoalTreeProposalDecisionResult } from "./goal-tree-submission.js";
import { GoalTreeMaterializationApplication } from "./goal-tree-materialization.js";
import { planningErrors } from "./module/errors.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalTreeMaterializationGroups } from "./goal-tree-submission.js";
import type { GoalDecisionAttentionSync } from "./goals-application.js";

export interface NormalizedGoalTreeProposalDecision {
  item_id: string;
  decision: GoalTreeProposalItemDecisionInput["decision"];
  reason: string;
  revised_item: NormalizedGoalTreeProposalItem | null;
}

/** Trusted decision wire validation; no decision or owner facts are written. */
export function createGoalTreeDecisionNormalizer(provenance: GovernanceProvenanceApi) {
  const items = new GoalTreeProposalNormalizer(provenance);
  function requiredText(value: string, code: TreeErrorCode, message: string): string {
    const text = value.trim();
    if (!text) throw treeErrors[code](message, { key: "common.error.invalid" });
    return text;
  }
  return {
    normalizeAuthority(authority: GoalTreeProposalDecisionAuthority): GoalTreeProposalDecisionAuthority {
    if (!authority || authority.actor_kind !== "user") {
      throw treeErrors["goals.goal_tree_proposal.user_authority_required"]("Decision lacks verified user authority", { key: "goals.error.decision-person-only" });
    }
    if (![
      "runtime_dialogue",
      "web",
      "management",
    ].includes(authority.authority_source)) {
      throw treeErrors["goals.goal_tree_proposal.authority_source_invalid"]("Unrecognized proposal decision source", { key: "common.error.invalid" });
    }
    return {
      actor_id: requiredText(
        authority.actor_id,
        "goals.goal_tree_proposal.user_actor_required",
        "Missing user ID for proposal decision",
      ),
      actor_kind: "user",
      authority_source: authority.authority_source,
      conversation_ref: requiredText(
        authority.conversation_ref,
        "goals.goal_tree_proposal.conversation_ref_required",
        "Missing conversation reference for proposal decision",
      ),
      message_ref: requiredText(
        authority.message_ref,
        "goals.goal_tree_proposal.message_ref_required",
        "Missing message reference for proposal decision",
      ),
      whole_confirmation_prompted: authority.whole_confirmation_prompted === true,
      prompted_proposal_id: authority.prompted_proposal_id == null
        ? undefined
        : requiredText(
          authority.prompted_proposal_id,
          "goals.goal_tree_proposal.prompted_proposal_id_required",
          "Missing prompted proposal ID for whole confirmation",
        ),
    };
  },
    normalizeDecisions(decisions: GoalTreeProposalItemDecisionInput[] | undefined, fallbackReason: string | undefined): NormalizedGoalTreeProposalDecision[] {
    const ids = new Set<string>();
    return (decisions ?? []).map((decision, index) => {
      const itemId = requiredText(
        decision.item_id,
        "goals.goal_tree_proposal.decision_item_required",
        `Decision ${index + 1} lacks an item ID`,
      );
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
        if (issue.relation_ids.some((relationId) => relationId.startsWith(`proposal:${item.item_id}:`))) {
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

/** Preserve proposal revisions under the original Goal Tree records. */
export function createGoalTreeDecisionFollowup(ports: {
    goals: { query: Pick<GoalsQueryApi, "getRelation" | "listRelations">; planning: Pick<GoalsPlanningApi, "analyzeChange"> };
    governance: Pick<GovernanceApplicationApi, "records" | "query" | "provenance">;
    query: GoalTreeQueryApplication; inputs: GoalTreeInputReader;
  }) {
  return {
    goalTreeSemanticReview(projectId: string, changedGoalIds: string[]): GoalTreeSemanticReview | null {
    const changed = [...new Set(changedGoalIds)].sort();
    if (changed.length === 0) return null;
    const impact = ports.goals.planning.analyzeChange(projectId, changed);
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
  },
    createGoalTreeProposalRevision(projectId: string, proposal: GoalTreeProposalRecord, revisions: Array<NormalizedGoalTreeProposalDecision & { revised_item: NormalizedGoalTreeProposalItem }>, authority: GoalTreeProposalDecisionAuthority, runtimeActorId: string | null, at: string): GoalTreeProposalRecord {
    const proposalId = `goal-tree-proposal-${randomUUID()}`;
    const itemIds = new Set<string>();
    for (const revision of revisions) {
      if (itemIds.has(revision.revised_item.item_id)) {
        throw treeErrors["goals.goal_tree_proposal.revision_item_id_duplicate"]("Duplicate item ID in proposed revision", { key: "common.error.invalid" });
      }
      itemIds.add(revision.revised_item.item_id);
      const existing = ports.governance.records.findGoalTreeItemOwner(
        revision.revised_item.item_id,
      );
      if (existing) {
        throw treeErrors["goals.goal_tree_proposal.revision_item_id_exists"]("Revised item ID already in use", { key: "common.error.invalid" });
      }
    }
    const version = proposal.version + 1;
    const summary = tryUiText("goals.proposal.revision-summary", { version: proposal.version, reasons: listArg(revisions.map((item) => item.reason)) })
      ?? `User requested revision v${proposal.version}: ${revisions.map((item) => item.reason).join("; ")}`;
    ports.governance.records.insertGoalTreeProposal({
      proposal_id: proposalId,
      project_id: projectId,
      root_goal_id: proposal.root_goal_id,
      submitted_by: runtimeActorId ?? authority.actor_id,
      submitted_session_id: proposal.submitted_session_id,
      state: "pending",
      version,
      supersedes_proposal_id: proposal.proposal_id,
      base_event_cursor: ports.governance.query.eventCursor(projectId),
      summary,
      narrative: proposal.narrative,
      created_at: at,
      updated_at: at,
    });
    for (const [index, revision] of revisions.entries()) {
      const item = revision.revised_item;
      const baselineVersions = item.affected_objects.map((object) => ports.query.baselines.objectVersion(projectId, object));
      ports.governance.records.insertGoalTreeProposalItem({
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
    ports.governance.records.recordGoalTreeRevision({
      project_id: projectId, proposal_id: proposalId, authority, supersedes_proposal_id: proposal.proposal_id,
      supersedes_item_ids: revisions.map(item => item.item_id), at,
    });
    return ports.query.readNative(projectId, proposalId);
  },
  };
}
export type GoalTreeDecisionFollowup = ReturnType<typeof createGoalTreeDecisionFollowup>;

export function createGoalTreeCheckApplication(ports: {
    goals: { query: Pick<GoalsQueryApi, "getGoal">; planning: Pick<GoalsPlanningApi, "proposalGraphIssues"> };
    governance: Pick<GovernanceApplicationApi, "records" | "query">;
    query: GoalTreeQueryApplication;
    materialization: GoalTreeMaterializationApplication;
    clock: () => Date;
  }): Pick<GoalTreeApplicationApi, "checkGoalTreeProposal"> {
  function requiredText(value: string, code: TreeErrorCode, message: string): string {
    const text = value.trim();
    if (!text) throw treeErrors[code](message, { key: "common.error.invalid" });
    return text;
  }
  return {
    checkGoalTreeProposal(input: GoalTreeProposalCheckInput): GoalTreeProposalCheckResult {
    const actorId = requiredText(
      input.actor_id,
      "goals.goal_tree_proposal.actor_required",
      "Missing actor ID for proposal check",
    );
    const proposalId = requiredText(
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
      const planningIssues = ports.goals.planning.proposalGraphIssues(input.project_id, proposal.items);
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

/**
 * What makes two decisions the same request: who decided, from which entry, and what was decided. Which message carried it (the page's
 * one-time key, a management command's evidence) is an audit locator the entry names, not part of what was decided, so the same decision
 * retried under another transport key is still the same request and replays its result.
 */
function decisionIdentity<A extends { conversation_ref: string; message_ref: string }>(authority: A): Omit<A, "conversation_ref" | "message_ref"> {
  const { conversation_ref: _conversation, message_ref: _message, ...decider } = authority;
  return decider;
}

/** Applies a subset or a pristine whole proposal under the original all-owner transaction. */
export function createGoalTreeDecisionApplication(ports: {
    goals: Pick<GoalsApplicationApi, "planning" | "lifecycle"> & { query: GoalsQueryApi };
    governance: Pick<GovernanceApplicationApi, "records">;
    query: GoalTreeQueryApplication; inputs: GoalTreeInputReader; normalizer: GoalTreeDecisionNormalizer;
    conflicts: GoalTreeMaterializationConflicts; materialization: GoalTreeMaterializationApplication;
    followup: GoalTreeDecisionFollowup; clock: () => Date;
    attention?: Pick<GoalDecisionAttentionSync, "settleProposal">;
  }): Pick<GoalTreeApplicationApi, "decideGoalTreeProposal"> {
  const plan = createGoalTreeDecisionPlan(ports);
  function requireGoalsLibrary(projectId: string): void {
    if (!ports.goals.query.getBoard(projectId)) throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
  }
  function requiredText(value: string, code: TreeErrorCode, message: string): string {
    const text = value.trim();
    if (!text) throw treeErrors[code](message, { key: "common.error.invalid" });
    return text;
  }
  return {
    decideGoalTreeProposal(input: GoalTreeProposalDecideInput): GoalTreeProposalDecisionResult {
    const authority = ports.normalizer.normalizeAuthority(input.authority);
    const wholeConfirmation = input.confirm_all_pending === true;
    const proposalId = requiredText(
      input.proposal_id,
      "goals.goal_tree_proposal.id_required",
      "Missing proposal ID for decision",
    );
    const runtimeActorId = nullableDialogueText(input.runtime_actor_id);
    const hash = requestHash({
      project_id: input.project_id,
      proposal_id: proposalId,
      runtime_actor_id: runtimeActorId,
      authority: decisionIdentity(authority),
      decisions: input.decisions ?? [],
      reason: input.reason ?? null,
      confirm_all_pending: wholeConfirmation,
    });
    const result = ports.governance.records.executeGoalTreeDecision({
      project_id: input.project_id, actor_id: authority.actor_id, idempotency_key: input.idempotency_key, request_hash: hash,
    }, () => {
      requireGoalsLibrary(input.project_id);
      const proposal = ports.query.readNative(input.project_id, proposalId);
      if (proposal.state !== "pending" && proposal.state !== "partially_applied") {
        throw treeErrors["goals.goal_tree_proposal.decision_not_pending"]("Proposal has no pending decisions", { key: "goals.error.proposal-closed" });
      }
      const { decisions, itemsById, planningConflicts } = plan.prepare(input, proposal, authority);

      const now = ports.clock().toISOString();
      const appliedItemIds: string[] = [];
      const rejectedItemIds: string[] = [];
      const revisedItemIds: string[] = [];
      const conflictItemIds: string[] = [];
      const confirmed: Array<{ item: GoalTreeProposalItemRecord; decision: NormalizedGoalTreeProposalDecision }> = [];

      for (const decision of decisions) {
        const item = itemsById.get(decision.item_id)!;
        if (decision.decision === "reject") {
          ports.governance.records.recordGoalTreeItemDecision({
            project_id: input.project_id,
            proposal_id: proposal.proposal_id,
            item,
            item_state: "rejected",
            decision: "rejected",
            authority,
            runtime_actor_id: runtimeActorId,
            reason: decision.reason,
            conflict: null,
            materialized_objects: [],
            revision_proposal_id: null,
            at: now,
          });
          rejectedItemIds.push(item.item_id);
          continue;
        }
        if (decision.decision === "revise") continue;
        const planningConflict = planningConflicts.get(item.item_id);
        if (planningConflict) {
          const conflict = {
            ...goalTreeConflict(planningConflict.code, planningErrors[planningConflict.code].key),
            goal_ids: planningConflict.goal_ids,
            relation_ids: planningConflict.relation_ids,
            path: planningConflict.path,
          };
          if (wholeConfirmation) plan.abortWholeConfirmation(item, conflict);
          ports.governance.records.recordGoalTreeItemDecision({
            project_id: input.project_id,
            proposal_id: proposal.proposal_id,
            item,
            item_state: "conflict",
            decision: "conflict",
            authority,
            runtime_actor_id: runtimeActorId,
            reason: decision.reason,
            conflict,
            materialized_objects: [],
            revision_proposal_id: null,
            at: now,
          });
          conflictItemIds.push(item.item_id);
          continue;
        }
        const conflicts = ports.query.baselines.itemConflicts(input.project_id, item);
        if (conflicts.length > 0) {
          if (wholeConfirmation) {
            plan.abortWholeConfirmation(item, {
              code: "goals.goal_tree_proposal.baseline_changed",
              message: "Proposal item baseline changed",
              objects: conflicts,
            });
          }
          ports.governance.records.recordGoalTreeItemDecision({
            project_id: input.project_id,
            proposal_id: proposal.proposal_id,
            item,
            item_state: "conflict",
            decision: "conflict",
            authority,
            runtime_actor_id: runtimeActorId,
            reason: decision.reason,
            conflict: { objects: conflicts },
            materialized_objects: [],
            revision_proposal_id: null,
            at: now,
          });
          conflictItemIds.push(item.item_id);
          continue;
        }
        confirmed.push({ item, decision });
      }

      const confirmedById = new Map(confirmed.map(entry => [entry.item.item_id, entry]));
      const materializationOrder = goalTreeMaterializationGroups(confirmed.map(entry => entry.item));
      for (const group of materializationOrder) {
        for (const orderedItem of group) {
          const entry = confirmedById.get(orderedItem.item_id)!;
          const conflict = ports.conflicts.read(input.project_id, entry.item);
          if (conflict) {
            if (wholeConfirmation) plan.abortWholeConfirmation(entry.item, conflict);
            ports.governance.records.recordGoalTreeItemDecision({
              project_id: input.project_id,
              proposal_id: proposal.proposal_id,
              item: entry.item,
              item_state: "conflict",
              decision: "conflict",
              authority,
              runtime_actor_id: runtimeActorId,
              reason: entry.decision.reason,
              conflict,
              materialized_objects: [],
              revision_proposal_id: null,
              at: now,
            });
            conflictItemIds.push(entry.item.item_id);
            continue;
          }
          let materializedObjects: ProposalAffectedObject[];
          try {
            materializedObjects = ports.materialization.materialize(
              input.project_id,
              entry.item,
              authority.actor_id,
              entry.decision.reason,
              now,
            );
          } catch (error) {
            if (wholeConfirmation && error instanceof ActionError) {
              plan.abortWholeConfirmation(entry.item, {
                ...error.details,
                ...goalTreeConflict(error.code, error.text_key ?? "common.error.invalid", error.text_args),
              });
            }
            throw error;
          }
          ports.governance.records.recordGoalTreeItemDecision({
            project_id: input.project_id,
            proposal_id: proposal.proposal_id,
            item: entry.item,
            item_state: "applied",
            decision: "confirmed",
            authority,
            runtime_actor_id: runtimeActorId,
            reason: entry.decision.reason,
            conflict: null,
            materialized_objects: materializedObjects,
            revision_proposal_id: null,
            at: now,
          });
          appliedItemIds.push(entry.item.item_id);
        }
      }

      if (appliedItemIds.length > 0) {
        const graph = ports.goals.planning.validateBoardGraph(input.project_id);
        const blocking = graph.issues.filter((issue) =>
          issue.code === "goals.planning.part_of_cycle" || issue.code === "goals.planning.dependency_cycle" || issue.code === "goals.planning.execution_cycle");
        if (blocking[0]) {
          const failure = planningErrors[blocking[0].code];
          throw treeErrors[blocking[0].code as "goals.planning.part_of_cycle" | "goals.planning.dependency_cycle" | "goals.planning.execution_cycle"](failure.message, { key: failure.key }, {
            goal_ids: blocking[0].goal_ids,
            relation_ids: blocking[0].relation_ids,
          });
        }
      }

      const revisionInputs = decisions.filter(
        (decision): decision is NormalizedGoalTreeProposalDecision & { revised_item: NormalizedGoalTreeProposalItem } =>
          decision.decision === "revise" && decision.revised_item != null,
      );
      const revisionProposals = revisionInputs.length > 0
        ? [
            ports.followup.createGoalTreeProposalRevision(
              input.project_id,
              proposal,
              revisionInputs,
              authority,
              runtimeActorId,
              now,
            ),
          ]
        : [];
      const revisionProposal = revisionProposals[0] ?? null;
      for (const decision of revisionInputs) {
        const item = itemsById.get(decision.item_id)!;
        ports.governance.records.recordGoalTreeItemDecision({
          project_id: input.project_id,
          proposal_id: proposal.proposal_id,
          item,
          item_state: "superseded",
          decision: "revised",
          authority,
          runtime_actor_id: runtimeActorId,
          reason: decision.reason,
          conflict: null,
          materialized_objects: [],
          revision_proposal_id: revisionProposal?.proposal_id ?? null,
          at: now,
        });
        revisedItemIds.push(item.item_id);
      }

      const changedGoalIds = confirmed
        .filter((entry) => appliedItemIds.includes(entry.item.item_id))
        .flatMap((entry) => entry.item.affected_objects)
        .filter((object) => object.object_type === "goal")
        .map((object) => object.object_id);
      const semanticReview = ports.followup.goalTreeSemanticReview(input.project_id, changedGoalIds);
      ports.governance.records.refreshGoalTreeProposalState(
        input.project_id,
        proposal.proposal_id,
        authority.actor_id,
        now,
        semanticReview,
      );
      const cursor = ports.governance.records.recordGoalTreeDecision({
        project_id: input.project_id, proposal_id: proposal.proposal_id, authority, runtime_actor_id: runtimeActorId,
        applied_item_ids: appliedItemIds, rejected_item_ids: rejectedItemIds, revised_item_ids: revisedItemIds,
        conflict_item_ids: conflictItemIds, revision_proposal_ids: revisionProposals.map(item => item.proposal_id),
        semantic_review: semanticReview, at: now,
      });
      const outcome: Omit<GoalTreeProposalDecisionResult, "replayed"> = {
        proposal: ports.query.readNative(input.project_id, proposal.proposal_id),
        revision_proposals: revisionProposals.map((item) => ports.query.readNative(input.project_id, item.proposal_id)),
        applied_item_ids: appliedItemIds,
        rejected_item_ids: rejectedItemIds,
        revised_item_ids: revisedItemIds,
        conflict_item_ids: conflictItemIds,
        semantic_review: semanticReview,
        transitions: [],
        observed_event_cursor: cursor,
      };
      return { value: outcome, at: now };
    });
    ports.attention?.settleProposal(input.project_id, result.proposal);
    for (const revision of result.revision_proposals) {
      ports.attention?.settleProposal(input.project_id, revision);
    }
    return result;
  },
  };
}
export type GoalTreeDecisionApplication = ReturnType<typeof createGoalTreeDecisionApplication>;

function nullableDialogueText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const text = value.trim();
  return text || null;
}
