import { GOALS_PLUGIN_ID } from "./identity.js";
import { pageByKey } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineResumeSummaryAction, type ResumeItem, type ResumeSummary } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalEventDirectoryItem } from "./contract/goal-events.js";

/**
 * Where Goals' own work stands, for an outside Agent picking a session back up (batch 44 C7; it was the MCP app's `buildMcpResumeView`).
 * It derives no lifecycle facts: the order is the one the MCP view used — an open Goal waiting on a decision first, then one that can
 * record progress, other open ones, cancelled, completed; newer before older.
 */
export const goalsResumeSummaryAction = defineResumeSummaryAction("goals.resume.summary", ["goal"], "Goal resume summary", ["goals:read"]);

const STATUS_KEYS = {
  open: "goals.resume.status.open",
  completed: "goals.resume.status.completed",
  cancelled: "goals.resume.status.cancelled",
} as const satisfies Record<GoalEventDirectoryItem["work_status"], string>;
const STATUS_FALLBACK: Record<GoalEventDirectoryItem["work_status"], string> = { open: "In progress", completed: "Completed", cancelled: "Cancelled" };
const rank = (goal: GoalEventDirectoryItem): number => {
  if (goal.work_status === "open" && goal.pending_decision_count > 0) return 0;
  if (goal.work_status === "open" && goal.can_record) return 1;
  if (goal.work_status === "open") return 2;
  if (goal.work_status === "cancelled") return 3;
  return 4;
};
const itemOf = (goal: GoalEventDirectoryItem, detail?: string | null): ResumeItem => ({
  subject: { kind: "goal", id: goal.goal_id },
  title: goal.title,
  next_hint: goal.next_hint,
  status_label: tryUiText(STATUS_KEYS[goal.work_status]) ?? STATUS_FALLBACK[goal.work_status],
  open: { surface: GOALS_PLUGIN_ID, id: goal.goal_id },
  ...(detail ? { detail } : {}),
});

/** The summary over all pages of the project's current Goals; totals and focus cover the complete directory, progress items are paged. */
export function goalsResumeSummary(
  directory: readonly GoalEventDirectoryItem[],
  readDetail?: (goalId: string) => string | null,
  page: PageRequest = {}, reader = "local",
): ResumeSummary {
  const goals = [...directory];
  const ordered = goals.sort((left, right) => rank(left) - rank(right) || right.updated_at.localeCompare(left.updated_at) || left.goal_id.localeCompare(right.goal_id));
  const focused = ordered[0] ?? null;
  const activeBrief = goals.filter(goal => goal.work_status === "open").sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0] ?? focused;
  const focusDetail = activeBrief && readDetail ? readDetail(activeBrief.goal_id) : null;
  const live = goals.filter(goal => goal.work_status !== "cancelled");
  const progress = pageByKey(goals, page, 100, goal => goal.goal_id, reader, ["goals.resume"]);
  const done = live.filter(goal => goal.work_status === "completed").length;
  return {
    title: tryUiText("goals.directory.name") ?? "Goals",
    focus: focused ? itemOf(focused, focused.goal_id === activeBrief?.goal_id ? focusDetail : (readDetail ? readDetail(focused.goal_id) : null)) : null,
    next: ordered.filter(goal => goal.goal_id !== focused?.goal_id && goal.work_status !== "completed").slice(0, 5).map(goal => itemOf(goal)),
    progress: {
      total: live.length,
      done,
      next_cursor: progress.next_cursor,
      items: progress.items.map(goal => ({
        id: goal.goal_id,
        title: goal.title,
        status: goal.work_status,
        next_hint: goal.next_hint,
        pending_decision_count: goal.pending_decision_count,
        updated_at: goal.updated_at,
      })),
    },
  };
}
