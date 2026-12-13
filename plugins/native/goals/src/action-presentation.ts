import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WORK_STATE_LABEL } from "./goal-state-copy.js";
import type { GoalDisplayStatus } from "./tree-order.js";
import type { GoalStatusTranslate } from "./goal-state-explanation.js";

export const GOAL_DISPLAY_STATUSES: readonly GoalDisplayStatus[] = [
  "continue",
  "in_progress",
  "waiting_user",
  "waiting",
  "blocked",
  "completed",
  "cancelled",
];

const STATUS_LABELS: Record<GoalDisplayStatus, string> = {
  continue: WORK_STATE_LABEL.execution_pending,
  in_progress: WORK_STATE_LABEL.executing,
  waiting_user: WORK_STATE_LABEL.waiting_for_human,
  waiting: "goals.action-presentation.waiting",
  blocked: WORK_STATE_LABEL.execution_blocked,
  completed: WORK_STATE_LABEL.satisfied,
  cancelled: WORK_STATE_LABEL.invalidated,
};

export function createGoalActionPresenter(_L: GoalStatusTranslate) {
  function goalDisplayStatusLabel(status: GoalDisplayStatus): string {
    return uiText.text(STATUS_LABELS[status]);
  }
  return { goalDisplayStatusLabel };
}
