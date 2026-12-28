import { treeErrors, type TreeErrorCode } from "./proposal-normalizer.js";
export { treeErrors, type TreeErrorCode };
import type { GoalTreeProposalDecisionResult as StoredGoalTreeDecisionResult, GoalTreeProposalCheckResult, GoalTreeProposalRecord, GoalTreeProposalSubmitInput, GoalTreeProposalCheckInput, GoalTreeProposalDecideInput, GoalTreeProposalListQuery, GoalTreeProposalListResult, GoalTreeProposalItemRecord, GovernanceApplicationApi } from "./contract/governance-collaboration.js";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { type GoalsQueryApi, goalRelationTypes, type CreateGoalInput, type GoalRelationRecord, type GoalsCommandApi, type GoalsApplicationApi, type GoalRecord } from "./contract/goals.js";
import { createGoalTreeBaselineQuery } from "./proposal-baselines.js";
import { requestHash } from "./module/command-support.js";
import { randomUUID } from "node:crypto";
import { GoalTreeProposalNormalizer, type NormalizedGoalTreeProposalItem } from "./proposal-normalizer.js";
import type { GoalDecisionAttentionSync } from "./goals-application.js";

export type { GoalTreeSemanticReview } from "./contract/governance-collaboration.js";
export type { GoalTreeProposalCheckResult } from "./contract/governance-collaboration.js";

export type { GoalTreeProposalListQuery, GoalTreeProposalListResult } from "./contract/governance-collaboration.js";

export type GoalTreeProposalDecisionResult = StoredGoalTreeDecisionResult<never>;

export interface GoalTreeApplicationApi {
  submitGoalTreeProposal(input: GoalTreeProposalSubmitInput): { proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number };
  listGoalTreeProposals(input: GoalTreeProposalListQuery): GoalTreeProposalListResult;
  checkGoalTreeProposal(input: GoalTreeProposalCheckInput): GoalTreeProposalCheckResult;
  decideGoalTreeProposal(input: GoalTreeProposalDecideInput): GoalTreeProposalDecisionResult;
}

/** New Goals first, then relations that may point at them. Ordering never grants approval. */
export function goalTreeMaterializationGroups(
  items: readonly GoalTreeProposalItemRecord[],
): GoalTreeProposalItemRecord[][] {
  const goals: GoalTreeProposalItemRecord[] = [];
  const relations: GoalTreeProposalItemRecord[] = [];
  for (const item of items) {
    if (item.kind === "goal") goals.push(item);
    else relations.push(item);
  }
  return [goals, relations];
}

/** Structure proposals read through one view, never a second record store. */
export function createGoalTreeQueryApplication(ports: {
    goals: Pick<GoalsQueryApi, "getBoard" | "getGoal" | "snapshot">;
    governance: Pick<GovernanceApplicationApi, "query" | "provenance">;
  }) {
  const baselines = createGoalTreeBaselineQuery(ports.goals);
  return {
    baselines,
    readNative(projectId: string, proposalId: string) {
    if (!ports.goals.getBoard(projectId)) throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
    const proposal = ports.governance.query.getGoalTreeProposal(projectId, proposalId);
    if (!proposal) throw treeErrors["goals.goal_tree_proposal.not_found"]("Goal tree proposal not found", { key: "goals.error.proposal-missing" });
    return proposal;
  },
    listGoalTreeProposals(input: GoalTreeProposalListQuery): GoalTreeProposalListResult {
    if (!ports.goals.getBoard(input.project_id)) {
      throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
    }
    if (input.root_goal_id && !ports.goals.getGoal(input.project_id, input.root_goal_id)) {
      throw treeErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    }
    const snapshot = ports.governance.query.snapshot(input.project_id);
    const proposals = snapshot.goal_tree_proposals
      .filter(proposal => !input.proposal_id || proposal.proposal_id === input.proposal_id)
      .filter(proposal => !input.root_goal_id || proposal.root_goal_id === input.root_goal_id)
      .sort((left, right) => right.created_at.localeCompare(left.created_at) || left.proposal_id.localeCompare(right.proposal_id));
    return { observed_event_cursor: ports.governance.query.eventCursor(input.project_id), proposals };
  },
  };
}
export type GoalTreeQueryApplication = ReturnType<typeof createGoalTreeQueryApplication>;

const GOAL_RELATION_TYPES = new Set<GoalRelationRecord["type"]>(goalRelationTypes);

/** Reads a proposal item's payload in its one current shape and composes the owner's input validation. */
export function createGoalTreeInputReader(ports: {
    commands: Pick<GoalsCommandApi, "validateGoalInput">;
  }) {
  const self = {
    goalTreePayloadRecord(value: unknown, label: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${label} must be an object`, { key: "common.error.invalid" });
    }
    return value as Record<string, unknown>;
  },
    goalTreeStringArray(value: unknown): string[] {
    return Array.isArray(value)
      ? [...new Set(value.map(String).map((item) => item.trim()).filter(Boolean))]
      : [];
  },
    goalTreeGoalInput(item: Pick<GoalTreeProposalItemRecord, "kind" | "payload">): CreateGoalInput {
    const payload = self.goalTreePayloadRecord(item.payload, "Proposal item payload");
    const raw = payload;
    const definitionState = raw.definition_state == null ? undefined : String(raw.definition_state);
    const decompositionState = raw.decomposition_state == null ? undefined : String(raw.decomposition_state);
    if (definitionState != null && definitionState !== "draft" && definitionState !== "accepted") {
      throw treeErrors["goals.goal_tree_proposal.goal_definition_invalid"]("Invalid goal definition state", { key: "common.error.invalid" });
    }
    if (
      decompositionState != null &&
      !["abstract", "frontier_open", "closed_leaf", "closed_compound"].includes(decompositionState)
    ) {
      throw treeErrors["goals.goal_tree_proposal.goal_decomposition_invalid"]("Invalid goal decomposition state", { key: "common.error.invalid" });
    }
    const acceptance = Array.isArray(raw.acceptance_criteria)
      ? raw.acceptance_criteria.map((criterion) => {
          const value = self.goalTreePayloadRecord(criterion, "Acceptance criterion");
          return {
            ...(value.criterion_id == null ? {} : { criterion_id: String(value.criterion_id) }),
            statement: String(value.statement ?? ""),
            decision_method: String(value.decision_method ?? "inspection") as CreateGoalInput["acceptance_criteria"][number]["decision_method"],
            pass_condition: String(value.pass_condition ?? ""),
            target:
              value.target == null || typeof value.target !== "object" || Array.isArray(value.target)
                ? null
                : value.target as Record<string, unknown>,
            required_evidence: self.goalTreeStringArray(value.required_evidence),
          };
        })
      : [];
    const goal: CreateGoalInput = {
      ...(raw.goal_id == null ? {} : { goal_id: String(raw.goal_id) }),
      title: String(raw.title ?? ""),
      outcome: String(raw.outcome ?? ""),
      why: String(raw.why ?? ""),
      business_logic: String(raw.business_logic ?? ""),
      in_scope: self.goalTreeStringArray(raw.in_scope),
      out_of_scope: self.goalTreeStringArray(raw.out_of_scope),
      constraints: self.goalTreeStringArray(raw.constraints),
      required_inputs: self.goalTreeStringArray(raw.required_inputs),
      promised_outputs: self.goalTreeStringArray(raw.promised_outputs),
      ...(definitionState == null ? {} : { definition_state: definitionState as CreateGoalInput["definition_state"] }),
      ...(decompositionState == null
        ? {}
        : { decomposition_state: decompositionState as CreateGoalInput["decomposition_state"] }),
      ...(typeof raw.priority === "number" ? { priority: raw.priority } : {}),
      acceptance_criteria: acceptance,
    };
    ports.commands.validateGoalInput(goal);
    return goal;
  },
    goalTreeTargetGoalId(item: Pick<GoalTreeProposalItemRecord, "payload">, goal: CreateGoalInput): string {
    const payload = self.goalTreePayloadRecord(item.payload, "Proposal item payload");
    const target = String(payload.goal_id ?? goal.goal_id ?? "").trim();
    if (!target) {
      throw treeErrors["goals.goal_tree_proposal.goal_id_required"]("Missing goal ID for materialization", { key: "common.error.invalid" });
    }
    return target;
  },
    goalTreeRelationEntries(item: GoalTreeProposalItemRecord): Record<string, unknown>[] {
    // One relation per item: its payload is the relation.
    return [self.goalTreePayloadRecord(item.payload, "Relation payload")];
  },
    normalizeGoalTreeRelation(item: GoalTreeProposalItemRecord, relation: Record<string, unknown>): {
    action: "add" | "deactivate";
    relation_id: string | null;
    from_goal_id: string;
    to_goal_id: string;
    type: GoalRelationRecord["type"] | null;
    reason: string;
  } {
    const action = String(relation.action ?? (item.operation === "deactivate" ? "deactivate" : "add"));
    if (action !== "add" && action !== "deactivate") {
      throw treeErrors["goals.goal_tree_proposal.relation_action_invalid"]("Relation action must be add or deactivate", { key: "common.error.invalid" });
    }
    const relationId = String(relation.relation_id ?? "").trim() || null;
    const fromGoalId = String(relation.from_goal_id ?? "").trim();
    const toGoalId = String(relation.to_goal_id ?? "").trim();
    const rawType = String(relation.type ?? "").trim();
    const type = rawType
      ? rawType as GoalRelationRecord["type"]
      : null;
    if (type && !GOAL_RELATION_TYPES.has(type)) {
      throw treeErrors["goals.goal_tree_proposal.relation_type_invalid"]("Invalid goal relation type", { key: "goals.relation-ui.choose-relationship-type" });
    }
    if (action === "add" && (!fromGoalId || !toGoalId || !type)) {
      throw treeErrors["goals.goal_tree_proposal.relation_required"]("New relation lacks endpoints or type", { key: "goals.error.relation-required" });
    }
    if (action === "deactivate" && !relationId && (!fromGoalId || !toGoalId || !type)) {
      throw treeErrors["goals.goal_tree_proposal.relation_required"]("Relation to deactivate is unspecified", { key: "goals.error.relation-to-remove-required" });
    }
    if (fromGoalId && toGoalId && fromGoalId === toGoalId) {
      throw treeErrors["goals.goal_tree_proposal.relation_self_reference"]("A goal cannot link to itself", { key: "goals.error.relation.self-reference" });
    }
    return {
      action,
      relation_id: relationId,
      from_goal_id: fromGoalId,
      to_goal_id: toGoalId,
      type,
      reason: String(relation.reason ?? "").trim(),
    };
  },
  };
  return self;
}
export type GoalTreeInputReader = ReturnType<typeof createGoalTreeInputReader>;

export interface GoalTreeSubmissionPorts {
  goals: Pick<GoalsApplicationApi, "commands" | "planning"> & { query: GoalsQueryApi };
  governance: Pick<GovernanceApplicationApi, "records" | "query" | "provenance">;
  query: GoalTreeQueryApplication;
  clock: () => Date;
  attention?: Pick<GoalDecisionAttentionSync, "settleProposal">;
}

/** The proposal the person reviews must name the same relationship that confirmation will remove. */
export function resolveRelationTarget(projectId: string, item: NormalizedGoalTreeProposalItem, query: Pick<GoalsQueryApi, "getRelation">): void {
  if (item.kind !== "relation" || item.operation !== "deactivate" || !item.payload.relation_id) return;
  const relation = query.getRelation(projectId, String(item.payload.relation_id));
  // A missing or inactive relationship is a reviewable conflict. Preview and confirmation reject that operation.
  if (!relation) return;
  for (const field of ["from_goal_id", "to_goal_id", "type"] as const) {
    if (item.payload[field] != null && item.payload[field] !== relation[field]) {
      throw treeErrors["goals.goal_tree_proposal.relation_required"]("Relation ID and endpoints do not match", { key: "goals.error.relation-mismatch" });
    }
    item.payload[field] = relation[field];
  }
  for (const object_id of [relation.from_goal_id, relation.to_goal_id]) {
    if (!item.affected_objects.some(object => object.object_type === "goal" && object.object_id === object_id)) {
      item.affected_objects.push({ object_type: "goal", object_id });
    }
  }
}

/** Submit a proposal, never materialize its suggested Goal and relation changes. */
export function createGoalTreeSubmissionApplication(ports: GoalTreeSubmissionPorts): Pick<GoalTreeApplicationApi, "submitGoalTreeProposal"> {
  const normalizer = new GoalTreeProposalNormalizer(ports.governance.provenance);
  function requiredText(value: string, code: TreeErrorCode, message: string, text: ActionErrorText): string {
    const trimmed = value.trim();
    if (!trimmed) throw treeErrors[code](message, text);
    return trimmed;
  }
  function requireGoalsLibrary(projectId: string): void {
    if (!ports.goals.query.getBoard(projectId)) throw treeErrors["goals.board.not_found"]("Goal board not initialized for project", { key: "goals.error.board.not-found" });
  }
  function requireGoalOnBoard(projectId: string, goalId: string): GoalRecord {
    const goal = ports.goals.query.getGoal(projectId, goalId);
    if (!goal) throw treeErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    return goal;
  }
  return {
    submitGoalTreeProposal(input: GoalTreeProposalSubmitInput): { proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number } {
    const actorId = requiredText(
      input.actor_id,
      "goals.goal_tree_proposal.actor_required",
      "Missing actor ID for proposal submission", { key: "common.error.invalid" },
    );
    const summary = requiredText(
      input.summary,
      "goals.goal_tree_proposal.summary_required",
      "Missing proposal summary", { key: "goals.error.proposal-summary-required" },
    );
    const items = normalizer.normalizeGoalTreeProposalItems(input.items);
    const narrative = normalizer.normalizeGoalTreeProposalNarrative(input.narrative);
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
    const result = ports.governance.records.executeGoalTreeSubmission({
      project_id: input.project_id, actor_id: actorId, idempotency_key: input.idempotency_key, request_hash: hash,
    }, () => {
      requireGoalsLibrary(input.project_id);
      const currentCursor = ports.governance.query.eventCursor(input.project_id);
      const baseEventCursor = input.base_event_cursor ?? currentCursor;
      if (!Number.isSafeInteger(baseEventCursor) || baseEventCursor < 0 || baseEventCursor > currentCursor) {
        throw treeErrors["goals.goal_tree_proposal.base_cursor_invalid"]("Invalid proposal base event cursor", { key: "common.error.invalid" });
      }

      let previous: GoalTreeProposalRecord | null = null;
      if (supersedesProposalId) {
        previous = ports.query.listGoalTreeProposals({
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
      if (effectiveRootGoalId) requireGoalOnBoard(input.project_id, effectiveRootGoalId);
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
        resolveRelationTarget(input.project_id, item, ports.goals.query);
        const existingItem = ports.governance.records.findGoalTreeItemOwner(item.item_id);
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
      const now = ports.clock().toISOString();
      const version = (previous?.version ?? 0) + 1;
      ports.governance.records.insertGoalTreeProposal({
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
          ports.query.baselines.objectVersion(input.project_id, object),
        );
        ports.governance.records.insertGoalTreeProposalItem({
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
          state: "pending",
          supersedes_item_id: item.supersedes_item_id,
          created_at: now,
          updated_at: now,
        });
      }
      if (previous) ports.governance.records.supersedeGoalTreeProposal(previous.proposal_id, now);
      const cursor = ports.governance.records.recordGoalTreeSubmission({
        project_id: input.project_id, proposal_id: proposalId, actor_id: actorId,
        root_goal_id: effectiveRootGoalId,
        base_event_cursor: baseEventCursor, version, supersedes_proposal_id: canonicalSupersedesProposalId,
        item_ids: items.map(item => item.item_id), at: now,
      });
      const proposal = ports.query.readNative(input.project_id, proposalId);
      const outcome = { proposal, observed_event_cursor: cursor };
      return outcome;
    });
    ports.attention?.settleProposal(input.project_id, result.proposal, !result.replayed);
    return result;
  },
  };
}
export type GoalTreeSubmissionApplication = ReturnType<typeof createGoalTreeSubmissionApplication>;
