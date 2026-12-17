import { treeErrors } from "./goal-tree-errors.js";
import { goalRelationTypes, type CreateGoalInput, type GoalRelationRecord, type GoalsCommandApi } from "./contract/goals.js";
import type { GoalTreeProposalItemRecord } from "./contract/governance-collaboration.js";

const GOAL_RELATION_TYPES = new Set<GoalRelationRecord["type"]>(goalRelationTypes);

/** Reads a proposal item's payload in its one current shape and composes the owner's input validation. */
export class GoalTreeInputReader {
  constructor(private readonly ports: {
    commands: Pick<GoalsCommandApi, "validateGoalInput">;
  }) {}

  goalTreePayloadRecord(value: unknown, label: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw treeErrors["goals.goal_tree_proposal.payload_shape_invalid"](`${label} must be an object`, { key: "common.error.invalid" });
    }
    return value as Record<string, unknown>;
  }

  goalTreeStringArray(value: unknown): string[] {
    return Array.isArray(value)
      ? [...new Set(value.map(String).map((item) => item.trim()).filter(Boolean))]
      : [];
  }

  goalTreeGoalInput(
    item: Pick<GoalTreeProposalItemRecord, "kind" | "payload">,
  ): CreateGoalInput {
    const payload = this.goalTreePayloadRecord(item.payload, "Proposal item payload");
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
          const value = this.goalTreePayloadRecord(criterion, "Acceptance criterion");
          return {
            ...(value.criterion_id == null ? {} : { criterion_id: String(value.criterion_id) }),
            statement: String(value.statement ?? ""),
            decision_method: String(value.decision_method ?? "inspection") as CreateGoalInput["acceptance_criteria"][number]["decision_method"],
            pass_condition: String(value.pass_condition ?? ""),
            target:
              value.target == null || typeof value.target !== "object" || Array.isArray(value.target)
                ? null
                : value.target as Record<string, unknown>,
            required_evidence: this.goalTreeStringArray(value.required_evidence),
          };
        })
      : [];
    const goal: CreateGoalInput = {
      ...(raw.goal_id == null ? {} : { goal_id: String(raw.goal_id) }),
      title: String(raw.title ?? ""),
      outcome: String(raw.outcome ?? ""),
      why: String(raw.why ?? ""),
      business_logic: String(raw.business_logic ?? ""),
      in_scope: this.goalTreeStringArray(raw.in_scope),
      out_of_scope: this.goalTreeStringArray(raw.out_of_scope),
      constraints: this.goalTreeStringArray(raw.constraints),
      required_inputs: this.goalTreeStringArray(raw.required_inputs),
      promised_outputs: this.goalTreeStringArray(raw.promised_outputs),
      ...(definitionState == null ? {} : { definition_state: definitionState as CreateGoalInput["definition_state"] }),
      ...(decompositionState == null
        ? {}
        : { decomposition_state: decompositionState as CreateGoalInput["decomposition_state"] }),
      ...(typeof raw.priority === "number" ? { priority: raw.priority } : {}),
      acceptance_criteria: acceptance,
    };
    this.ports.commands.validateGoalInput(goal);
    return goal;
  }

  goalTreeTargetGoalId(
    item: Pick<GoalTreeProposalItemRecord, "payload">,
    goal: CreateGoalInput,
  ): string {
    const payload = this.goalTreePayloadRecord(item.payload, "Proposal item payload");
    const target = String(payload.goal_id ?? goal.goal_id ?? "").trim();
    if (!target) {
      throw treeErrors["goals.goal_tree_proposal.goal_id_required"]("Missing goal ID for materialization", { key: "common.error.invalid" });
    }
    return target;
  }

  goalTreeRelationEntries(item: GoalTreeProposalItemRecord): Record<string, unknown>[] {
    // One relation per item: its payload is the relation.
    return [this.goalTreePayloadRecord(item.payload, "Relation payload")];
  }

  normalizeGoalTreeRelation(
    item: GoalTreeProposalItemRecord,
    relation: Record<string, unknown>,
  ): {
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
  }
}
