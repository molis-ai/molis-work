import { ActionError, bindActionHandler, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalsCommandApi } from "./contract/goals.js";
import { goalActor, isDirectGoalHuman } from "./action-contract.js";
import { goalEntryActions } from "./contract/goal-actions.js";
export type { InitializeBoardOutput } from "./contract/goal-actions.js";

/** What board initialization needs from the Goals owner. */
export interface GoalsBoardPorts {
  initializeBoard: GoalsCommandApi["initializeBoard"];
}
function requireManagement(caller: ActionCallContext): void {
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || caller.user_action?.source !== "management" || !caller.user_action.conversation_ref.trim() || !caller.user_action.message_ref.trim()) {
    throw new ActionError("goals.management_required", "Board initialization requires a local management action", { text_key: "goals.error.management-required" });
  }
}
export const goalsBoardActions = {
  initialize: goalEntryActions.initialize,
} as const;
export function createGoalsBoardActionHandlers(projectId: string, ports: GoalsBoardPorts): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsBoardActions.initialize, (input, caller) => {
      requireManagement(caller);
      return ports.initializeBoard({ ...input, project_id: projectId, actor_id: goalActor(caller).actor_id });
    }, { availability(caller) {
      try { requireManagement(caller); return { available: true }; }
      catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
    } }),
  ];
}
