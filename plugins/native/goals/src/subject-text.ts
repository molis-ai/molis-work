import type { GoalEventStateView } from "./contract/goal-events.js";
import type { GoalRecord } from "./contract/goals.js";

/**
 * The text `goals.subject.read` gives for one Goal: what it is for and what has been settled, as facts only.
 * A compound parent finished by its children says so as a fact.
 */
export function goalSubjectText(goal: GoalRecord, state: GoalEventStateView): string {
  const parent = goal.decomposition_state === "closed_compound" && !state.owner;
  return [
    state.intent.title, state.intent.why, state.intent.business_logic, goal.outcome,
    `当前工作状态：${state.work_status}`,
    parent ? "这条上层 Goal 由子 Goal 共同完成。" : "",
    state.agreement.outcome ? `当前约定：${state.agreement.outcome}` : "",
    state.progress_summary?.summary, state.progress_summary?.next_step ? `下一步：${state.progress_summary.next_step}` : "",
    state.pending_decisions.length ? `待决定：${state.pending_decisions.map(item => item.question).join("; ")}` : "",
    state.current_decisions.length ? `已决定：${state.current_decisions.map(item => item.conclusion).join("; ")}` : "",
  ].filter(Boolean).join("\n\n");
}
