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
    `Current work status: ${state.work_status}`,
    parent ? "This parent goal is completed collectively by its child goals." : "",
    state.agreement.outcome ? `Current agreement: ${state.agreement.outcome}` : "",
    state.progress_summary?.summary, state.progress_summary?.next_step ? `Next step: ${state.progress_summary.next_step}` : "",
    state.pending_decisions.length ? `Pending decisions: ${state.pending_decisions.map(item => item.question).join("; ")}` : "",
    state.current_decisions.length ? `Settled decisions: ${state.current_decisions.map(item => item.conclusion).join("; ")}` : "",
  ].filter(Boolean).join("\n\n");
}
