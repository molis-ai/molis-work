import type { GoalEventStateView } from "./contract/goal-events.js";
import type { GoalRecord } from "./contract/goals.js";
import { GOALS_PLUGIN_ID } from "./identity.js";

/**
 * The text `goals.subject.read` gives for one Goal: what it is for, what has been settled, and how a caller moves it forward.
 * A compound parent finished by its children says so instead, and points to a child.
 */
export function goalSubjectText(goal: GoalRecord, state: GoalEventStateView): string {
  const facts = [
    state.intent.title, state.intent.why, state.intent.business_logic, goal.outcome,
    `当前工作状态：${state.work_status}`,
    state.agreement.outcome ? `当前约定：${state.agreement.outcome}` : "",
    state.progress_summary?.summary, state.progress_summary?.next_step ? `下一步：${state.progress_summary.next_step}` : "",
    state.pending_decisions.length ? `待决定：${state.pending_decisions.map(item => item.question).join("; ")}` : "",
    state.current_decisions.length ? `已决定：${state.current_decisions.map(item => item.conclusion).join("; ")}` : "",
  ];
  const parent = goal.decomposition_state === "closed_compound" && !state.owner;
  const how = parent
    ? "这条上层 Goal 由子 Goal 共同完成，不直接推进。请选择一个具体的子 Goal。"
    : `推进这个 Goal：先读当前状态（约定、决定、最近结果和时效），再用 acceptance.read 读它的要求（主体 provider_id「${GOALS_PLUGIN_ID}」、kind「goal」、id「${goal.goal_id}」），按差距继续。交付时用 acceptance.deliveries.record 记下确切版本，再用 acceptance.reports.submit 逐项报告核对了什么；认可只有用户本人能做。已决定的内容不要再问。不要改别的 Goal。`;
  return [...facts, how].filter(Boolean).join("\n\n");
}
