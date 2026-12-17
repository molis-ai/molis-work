import { treeErrors } from "./goal-tree-errors.js";
import type { GoalsCommandApi, GoalsQueryApi, CreateGoalIntentInput, CreateGoalIntentResult } from "./contract/goals.js";
import type { GoalTreeProposalItemRecord, ProposalAffectedObject } from "./contract/governance-collaboration.js";
import { GoalTreeInputReader } from "./goal-tree-inputs.js";

/** Convert confirmed proposal payloads; Goals retains rules, events and persistence. */
export class GoalTreeFactMaterializer {
  constructor(
    private readonly goals: { commands: Pick<GoalsCommandApi, "applyConfirmedRelations">; query: Pick<GoalsQueryApi, "getGoal"> },
    private readonly inputs: GoalTreeInputReader,
    private readonly createIntent: (input: CreateGoalIntentInput, options?: { hangRequirements?: boolean }) => CreateGoalIntentResult,
  ) {}

  materializeGoalTreeRelations(
    projectId: string,
    item: GoalTreeProposalItemRecord,
    actorId: string,
    reasonText: string,
    at: string,
  ): ProposalAffectedObject[] {
    return this.goals.commands.applyConfirmedRelations({
      project_id: projectId, actor_id: actorId, reason: reasonText, at, source_item_id: item.item_id,
      relations: this.inputs.goalTreeRelationEntries(item).map(raw => this.inputs.normalizeGoalTreeRelation(item, raw)),
    }).map(relation => ({ object_type: "relation", object_id: relation.relation_id }));
  }

  materializeGoalTreeGoal(
    projectId: string,
    item: GoalTreeProposalItemRecord,
    actorId: string,
    _reasonText: string,
    _at: string,
    options?: { preview?: boolean },
  ): ProposalAffectedObject {
    if (item.kind !== "goal" || item.operation !== "create") {
      throw treeErrors["goals.goal_tree_proposal.item_operation_invalid"]("A proposal may only create new goals", { key: "goals.error.proposal-new-goals-only" });
    }
    const goal = this.inputs.goalTreeGoalInput(item);
    const goalId = this.inputs.goalTreeTargetGoalId(item, goal);
    const payload = this.inputs.goalTreePayloadRecord(item.payload, "Goal item");
    const requirements = Array.isArray(payload.requirements)
      ? payload.requirements.map((requirement) => {
          const value = this.inputs.goalTreePayloadRecord(requirement, "Goal requirement");
          return {
            requirement_id: value.requirement_id == null ? undefined : String(value.requirement_id),
            statement: String(value.statement ?? ""),
            human_decision_required: value.human_decision_required === true,
          };
        })
      : undefined;
    this.createIntent({
      project_id: projectId,
      goal_id: goalId,
      title: String(payload.title ?? goal.title),
      outcome: payload.outcome == null ? undefined : String(payload.outcome),
      why: payload.why == null ? undefined : String(payload.why),
      business_logic: payload.business_logic == null ? undefined : String(payload.business_logic),
      priority: typeof payload.priority === "number" ? payload.priority : undefined,
      requirements,
      actor_id: actorId,
      idempotency_key: `tree-goal:${item.item_id}`,
      source_kind: "tree",
    }, { hangRequirements: !options?.preview });
    return { object_type: "goal", object_id: goalId };
  }
}
