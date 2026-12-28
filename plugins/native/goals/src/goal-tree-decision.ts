import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalsApplicationApi, GoalsPlanningApi, GoalsQueryApi, PlanningGraphIssue } from "./contract/goals.js";
import type {
  GoalTreeProposalDecideInput,
  GoalTreeProposalDecisionAuthority,
  GoalTreeProposalItemRecord,
  GoalTreeProposalRecord,
  GoalTreeSemanticReview,
  GovernanceApplicationApi,
  ProposalAffectedObject,
} from "./contract/governance-collaboration.js";
import {
  createGoalTreeDecisionPlan,
  requiredTreeText,
  type GoalTreeDecisionNormalizer,
  type GoalTreeDecisionPlan,
  type NormalizedGoalTreeProposalDecision,
} from "./goal-tree-check.js";
import { goalTreeConflict, type GoalTreeMaterializationApplication, type GoalTreeMaterializationConflicts } from "./goal-tree-materialization.js";
import { goalTreeMaterializationGroups, resolveRelationTarget, treeErrors, type GoalTreeApplicationApi, type GoalTreeInputReader, type GoalTreeProposalDecisionResult, type GoalTreeQueryApplication } from "./goal-tree-submission.js";
import type { GoalDecisionAttentionSync } from "./goals-application.js";
import { requestHash } from "./module/command-support.js";
import { planningErrors } from "./module/errors.js";
import type { NormalizedGoalTreeProposalItem } from "./proposal-normalizer.js";

export {
  createGoalTreeCheckApplication,
  createGoalTreeDecisionNormalizer,
  createGoalTreeDecisionPlan,
  type GoalTreeCheckApplication,
  type GoalTreeDecisionNormalizer,
  type GoalTreeDecisionPlan,
  type NormalizedGoalTreeProposalDecision,
} from "./goal-tree-check.js";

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
      const reasons = revisions.map(item => item.reason).filter(Boolean);
      const summary = (reasons.length
        ? tryUiText("goals.proposal.revision-summary", { version: proposal.version, reasons: listArg(reasons) })
        : tryUiText("goals.proposal.revision-title", { version: proposal.version })) ?? proposal.summary;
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
        resolveRelationTarget(projectId, item, ports.goals.query);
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

/**
 * What makes two decisions the same request: who decided, from which entry, and what was decided. Which message carried it (the page's
 * one-time key) is an audit locator the entry names, not part of what was decided, so the same decision retried under another transport key
 * is still the same request and replays its result.
 */
function decisionIdentity<A extends { conversation_ref: string; message_ref: string }>(authority: A): Omit<A, "conversation_ref" | "message_ref"> {
  const { conversation_ref: _conversation, message_ref: _message, ...decider } = authority;
  return decider;
}

interface DecisionApplicationPorts {
  goals: Pick<GoalsApplicationApi, "planning" | "lifecycle"> & { query: GoalsQueryApi };
  governance: Pick<GovernanceApplicationApi, "records">;
  query: GoalTreeQueryApplication;
  inputs: GoalTreeInputReader;
  normalizer: GoalTreeDecisionNormalizer;
  conflicts: GoalTreeMaterializationConflicts;
  materialization: GoalTreeMaterializationApplication;
  followup: GoalTreeDecisionFollowup;
  clock: () => Date;
  attention?: Pick<GoalDecisionAttentionSync, "settleProposal">;
}

interface DecisionExecutionContext {
  readonly ports: DecisionApplicationPorts;
  readonly plan: GoalTreeDecisionPlan;
  readonly projectId: string;
  readonly proposal: GoalTreeProposalRecord;
  readonly authority: GoalTreeProposalDecisionAuthority;
  readonly runtimeActorId: string | null;
  readonly wholeConfirmation: boolean;
  readonly now: string;
}

interface ConfirmedEntry {
  readonly item: GoalTreeProposalItemRecord;
  readonly decision: NormalizedGoalTreeProposalDecision;
}

function screenProposalDecisions(
  ctx: DecisionExecutionContext,
  decisions: readonly NormalizedGoalTreeProposalDecision[],
  itemsById: ReadonlyMap<string, GoalTreeProposalItemRecord>,
  planningConflicts: ReadonlyMap<string, PlanningGraphIssue>,
) {
  const rejectedItemIds: string[] = [];
  const conflictItemIds: string[] = [];
  const confirmed: ConfirmedEntry[] = [];
  for (const decision of decisions) {
    const item = itemsById.get(decision.item_id)!;
    if (decision.decision === "reject") {
      ctx.ports.governance.records.recordGoalTreeItemDecision({
        project_id: ctx.projectId, proposal_id: ctx.proposal.proposal_id, item,
        item_state: "rejected", decision: "rejected", authority: ctx.authority,
        runtime_actor_id: ctx.runtimeActorId, reason: decision.reason,
        conflict: null, materialized_objects: [], revision_proposal_id: null, at: ctx.now,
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
      if (ctx.wholeConfirmation) ctx.plan.abortWholeConfirmation(item, conflict);
      ctx.ports.governance.records.recordGoalTreeItemDecision({
        project_id: ctx.projectId, proposal_id: ctx.proposal.proposal_id, item,
        item_state: "conflict", decision: "conflict", authority: ctx.authority,
        runtime_actor_id: ctx.runtimeActorId, reason: decision.reason,
        conflict, materialized_objects: [], revision_proposal_id: null, at: ctx.now,
      });
      conflictItemIds.push(item.item_id);
      continue;
    }
    const conflicts = ctx.ports.query.baselines.itemConflicts(ctx.projectId, item);
    if (conflicts.length > 0) {
      if (ctx.wholeConfirmation) {
        ctx.plan.abortWholeConfirmation(item, {
          code: "goals.goal_tree_proposal.baseline_changed",
          message: "Proposal item baseline changed",
          objects: conflicts,
        });
      }
      ctx.ports.governance.records.recordGoalTreeItemDecision({
        project_id: ctx.projectId, proposal_id: ctx.proposal.proposal_id, item,
        item_state: "conflict", decision: "conflict", authority: ctx.authority,
        runtime_actor_id: ctx.runtimeActorId, reason: decision.reason,
        conflict: { objects: conflicts }, materialized_objects: [], revision_proposal_id: null, at: ctx.now,
      });
      conflictItemIds.push(item.item_id);
      continue;
    }
    confirmed.push({ item, decision });
  }
  return { rejectedItemIds, conflictItemIds, confirmed };
}

function materializeConfirmedItems(ctx: DecisionExecutionContext, confirmed: readonly ConfirmedEntry[], conflictItemIds: string[]) {
  const appliedItemIds: string[] = [];
  const confirmedById = new Map(confirmed.map(entry => [entry.item.item_id, entry]));
  const materializationOrder = goalTreeMaterializationGroups(confirmed.map(entry => entry.item));
  for (const group of materializationOrder) {
    for (const orderedItem of group) {
      const entry = confirmedById.get(orderedItem.item_id)!;
      const conflict = ctx.ports.conflicts.read(ctx.projectId, entry.item);
      if (conflict) {
        if (ctx.wholeConfirmation) ctx.plan.abortWholeConfirmation(entry.item, conflict);
        ctx.ports.governance.records.recordGoalTreeItemDecision({
          project_id: ctx.projectId, proposal_id: ctx.proposal.proposal_id, item: entry.item,
          item_state: "conflict", decision: "conflict", authority: ctx.authority,
          runtime_actor_id: ctx.runtimeActorId, reason: entry.decision.reason,
          conflict, materialized_objects: [], revision_proposal_id: null, at: ctx.now,
        });
        conflictItemIds.push(entry.item.item_id);
        continue;
      }
      let materializedObjects: ProposalAffectedObject[];
      try {
        materializedObjects = ctx.ports.materialization.materialize(
          ctx.projectId, entry.item, ctx.authority.actor_id, entry.decision.reason, ctx.now,
        );
      } catch (error) {
        if (ctx.wholeConfirmation && error instanceof ActionError) {
          ctx.plan.abortWholeConfirmation(entry.item, {
            ...error.details,
            ...goalTreeConflict(error.code, error.text_key ?? "common.error.invalid", error.text_args),
          });
        }
        throw error;
      }
      ctx.ports.governance.records.recordGoalTreeItemDecision({
        project_id: ctx.projectId, proposal_id: ctx.proposal.proposal_id, item: entry.item,
        item_state: "applied", decision: "confirmed", authority: ctx.authority,
        runtime_actor_id: ctx.runtimeActorId, reason: entry.decision.reason,
        conflict: null, materialized_objects: materializedObjects, revision_proposal_id: null, at: ctx.now,
      });
      appliedItemIds.push(entry.item.item_id);
    }
  }
  if (appliedItemIds.length > 0) {
    const graph = ctx.ports.goals.planning.validateBoardGraph(ctx.projectId);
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
  return appliedItemIds;
}

function applyProposalRevisions(
  ctx: DecisionExecutionContext,
  decisions: readonly NormalizedGoalTreeProposalDecision[],
  itemsById: ReadonlyMap<string, GoalTreeProposalItemRecord>,
) {
  const revisionInputs = decisions.filter(
    (decision): decision is NormalizedGoalTreeProposalDecision & { revised_item: NormalizedGoalTreeProposalItem } =>
      decision.decision === "revise" && decision.revised_item != null,
  );
  const revisionProposals = revisionInputs.length > 0
    ? [ctx.ports.followup.createGoalTreeProposalRevision(ctx.projectId, ctx.proposal, revisionInputs, ctx.authority, ctx.runtimeActorId, ctx.now)]
    : [];
  const revisionProposal = revisionProposals[0] ?? null;
  const revisedItemIds: string[] = [];
  for (const decision of revisionInputs) {
    const item = itemsById.get(decision.item_id)!;
    ctx.ports.governance.records.recordGoalTreeItemDecision({
      project_id: ctx.projectId, proposal_id: ctx.proposal.proposal_id, item,
      item_state: "superseded", decision: "revised", authority: ctx.authority,
      runtime_actor_id: ctx.runtimeActorId, reason: decision.reason,
      conflict: null, materialized_objects: [], revision_proposal_id: revisionProposal?.proposal_id ?? null, at: ctx.now,
    });
    revisedItemIds.push(item.item_id);
  }
  return { revisionProposals, revisedItemIds };
}

function runProposalDecisionTransaction(
  ports: DecisionApplicationPorts,
  plan: GoalTreeDecisionPlan,
  input: GoalTreeProposalDecideInput,
  proposalId: string,
  authority: GoalTreeProposalDecisionAuthority,
  runtimeActorId: string | null,
  wholeConfirmation: boolean,
): { value: Omit<GoalTreeProposalDecisionResult, "replayed">; at: string } {
  if (!ports.goals.query.getBoard(input.project_id)) {
    throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
  }
  const proposal = ports.query.readNative(input.project_id, proposalId);
  if (proposal.state !== "pending" && proposal.state !== "partially_applied") {
    throw treeErrors["goals.goal_tree_proposal.decision_not_pending"]("Proposal has no pending decisions", { key: "goals.error.proposal-closed" });
  }
  const { decisions, itemsById, planningConflicts } = plan.prepare(input, proposal, authority);
  const now = ports.clock().toISOString();
  const ctx: DecisionExecutionContext = {
    ports, plan, projectId: input.project_id, proposal, authority, runtimeActorId, wholeConfirmation, now,
  };
  const { rejectedItemIds, conflictItemIds, confirmed } = screenProposalDecisions(ctx, decisions, itemsById, planningConflicts);
  const appliedItemIds = materializeConfirmedItems(ctx, confirmed, conflictItemIds);
  const { revisionProposals, revisedItemIds } = applyProposalRevisions(ctx, decisions, itemsById);
  const changedGoalIds = confirmed
    .filter((entry) => appliedItemIds.includes(entry.item.item_id))
    .flatMap((entry) => entry.item.affected_objects)
    .filter((object) => object.object_type === "goal")
    .map((object) => object.object_id);
  const semanticReview = ports.followup.goalTreeSemanticReview(input.project_id, changedGoalIds);
  ports.governance.records.refreshGoalTreeProposalState(input.project_id, proposal.proposal_id, authority.actor_id, now, semanticReview);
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
}

/** Applies a subset or a pristine whole proposal under the original all-owner transaction. */
export function createGoalTreeDecisionApplication(ports: DecisionApplicationPorts): Pick<GoalTreeApplicationApi, "decideGoalTreeProposal"> {
  const plan = createGoalTreeDecisionPlan(ports);
  return {
    decideGoalTreeProposal(input: GoalTreeProposalDecideInput): GoalTreeProposalDecisionResult {
      const authority = ports.normalizer.normalizeAuthority(input.authority);
      const wholeConfirmation = input.confirm_all_pending === true;
      const proposalId = requiredTreeText(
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
      }, () => runProposalDecisionTransaction(ports, plan, input, proposalId, authority, runtimeActorId, wholeConfirmation));
      ports.attention?.settleProposal(input.project_id, result.proposal, !result.replayed);
      for (const revision of result.revision_proposals) {
        ports.attention?.settleProposal(input.project_id, revision, !result.replayed);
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
