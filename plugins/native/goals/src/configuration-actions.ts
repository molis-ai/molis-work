import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageSchema } from "./pagination.js";
import { affectsGoalSlices } from "./contract/goal-action-definition.js";
import { goalPolicySchema, goalRelationSchema } from "./contract/goal-actions.js";
export { goalPolicySchema, goalPolicyBindingSchema, goalRelationSchema } from "./contract/goal-actions.js";
import { ActionError, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { type GoalPolicy, type GoalRelationRecord, type GoalsCommandApi, type GoalsQueryApi } from "./contract/goals.js";
import { goalAction, isDirectGoalHuman } from "./action-contract.js";
import { addRelationInput, deactivateRelationInput } from "./action-schema.js";
import { identifier, boolean, count, object } from "./contract/goal-actions.js";

function userOperation<I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, audiences: ["user"], permissions: ["goals:decide"] } };
}
function requireUser(caller: ActionCallContext): void {
  const p = caller.user_action;
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || !p?.conversation_ref.trim() || !p.message_ref.trim() || !["web", "management"].includes(p.source)) {
    throw new ActionError("goals.configuration_user_required", "Direct relation edits require a verified user action", { text_key: "goals.error.edit-relations-person-only" });
  }
}
function protectedHandler<I, O>(definition: ActionDefinition<I, O>, run: (input: I, caller: ActionCallContext) => O): ActionHandlerBinding {
  return bindActionHandler(definition, (input, caller) => {
    requireUser(caller);
    return run(input, caller);
  }, { availability(caller) {
    try { requireUser(caller); return { available: true }; }
    catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
  } });
}
/** A Goal's rule is the user's acceptance at closure; quality checks belong to Coding (specs/coding-quality-assurance). */
const policy = goalPolicySchema;
const relation = goalRelationSchema;
export const goalsConfigurationActions = {
  relations: goalAction<Page<GoalRelationRecord> & { observed_event_cursor: number }>()("goals.relations.list", "读取目标关系",
    "Lists incoming and outgoing relationships for the project or a goal, keeping proposed, active, and inactive states.", "query",
    object({ goal_id: identifier, ...pageFields }, []), object({ ...pageSchema(relation).properties, observed_event_cursor: count })),
  relationAdd: affectsGoalSlices(userOperation(goalAction<ReturnType<GoalsCommandApi["addRelation"]>>()("goals.relations.add", "建立目标关系",
    "Create a directed relationship with explicit endpoints and type. The default state is active. Use proposed for a suggestion. Duplicates, self-links, trashed goals and cycles are rejected. Retry with the same key.", "local_write",
    addRelationInput, object({ relation_id: identifier, replayed: boolean, observed_event_cursor: count }))), "home"),
  relationDeactivate: affectsGoalSlices(userOperation(goalAction<ReturnType<GoalsCommandApi["deactivateRelation"]>>()("goals.relations.deactivate", "解除目标关系",
    "Deactivates an active goal relationship, with an optional reason, while preserving the record in history.", "local_write",
    deactivateRelationInput, object({ relation, replayed: boolean, observed_event_cursor: count }))), "home"),
  policyResolve: goalAction<{ policy: GoalPolicy; observed_event_cursor: number }>()("goals.policy.resolve", "读取目标生效规则",
    "Combines project defaults, parent minimums, and goal settings to show the effective review policy. Read-only.", "query",
    object({ goal_id: identifier }), object({ policy, observed_event_cursor: count })),
} as const;
export interface GoalsConfigurationActionPorts {
  commands: Pick<GoalsCommandApi, "addRelation" | "deactivateRelation">;
  query: Pick<GoalsQueryApi, "relationPage" | "resolvePolicy">;
  eventCursor(): number;
}
export function createGoalsConfigurationActionHandlers(ports: GoalsConfigurationActionPorts, projectId: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsConfigurationActions.relations, input => ({
      ...ports.query.relationPage(projectId, input.goal_id, input), observed_event_cursor: ports.eventCursor() })),
    protectedHandler(goalsConfigurationActions.relationAdd, ({ idempotency_key, ...relation }, caller) =>
      ports.commands.addRelation(projectId, relation, { actor_id: caller.actor_id, idempotency_key })),
    protectedHandler(goalsConfigurationActions.relationDeactivate, ({ idempotency_key, ...relation }, caller) =>
      ports.commands.deactivateRelation(projectId, relation, { actor_id: caller.actor_id, idempotency_key })),
    bindActionHandler(goalsConfigurationActions.policyResolve, input => ({
      policy: ports.query.resolvePolicy(projectId, input.goal_id), observed_event_cursor: ports.eventCursor() })),
  ];
}
