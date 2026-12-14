import { WORK_PROGRESS_CONTINUITY_PROTOCOL, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { goalAction } from "./action-contract.js";
import { goalStateSchema, object, identifier } from "./contract/goal-actions.js";
import type { GoalEventApplication } from "./goal-event-application.js";

const input = objectSchema({ goal_ids: { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: { type: "string", minLength: 1 } } } as const);
const statesAction = goalAction<Array<{ goal_id: string; state: ReturnType<GoalEventApplication["readState"]> }>>()(
  "goals.states.read", "批量读取目标状态", "Reads current status for a selected batch of goals in this project, rejecting the batch if any goal isn’t found.", "query", input,
  { type: "array", maxItems: 100, items: object({ goal_id: identifier, state: goalStateSchema }) });
/** D0027: one provider invocation for the explicitly selected project goals, with no partial result. */
export const goalsStatesAction = { ...statesAction, action: { ...statesAction.action, ...WORK_PROGRESS_CONTINUITY_PROTOCOL["states.read"] } };
export const createGoalsStatesHandler = (events: GoalEventApplication, projectId: string) =>
  bindActionHandler(goalsStatesAction, input => input.goal_ids.map(goal_id => ({ goal_id, state: events.readState(projectId, goal_id) })));
