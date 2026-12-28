import type { AgentBoardGoal } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, renderProgress } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ReadText } from "./types.js";

/** The top of the board while the conversation has completion criteria: the person's words, how far it is, and what holds it up. */
export function boardGoalHtml(goal: AgentBoardGoal, titleOf: (task: string) => string | undefined, say: ReadText): string {
  const first = goal.open[0], stuck = goal.state === "stalled" && first !== undefined ? titleOf(first) : undefined;
  const note = goal.state === "met" ? goal.stopped ? say("workbench.assistant-goal.met-except", { n: goal.stopped }) : say("workbench.assistant-goal.met")
    : stuck ? say("workbench.assistant-goal.stalled", { title: stuck }) : "";
  const count = say("workbench.assistant-goal.count", { done: goal.done, total: goal.total });
  return `<button type="button" class="assistant-board-goal" data-board-goal data-state="${goal.state}" title="${escapeHtml(say("workbench.assistant-goal.edit"))}"><span class="assistant-board-goal__name">${escapeHtml(say("workbench.assistant-goal.title"))}</span>`
    + (goal.total ? `<span class="mw-num" aria-label="${escapeHtml(count)}">${goal.done}/${goal.total}</span>` : "")
    + `<span class="assistant-board-goal__words">${escapeHtml(goal.description)}</span>`
    + (goal.total ? renderProgress({ value: goal.done, max: goal.total, label: count }) : "")
    + (note ? `<span class="assistant-board-goal__note">${escapeHtml(note)}</span>` : "") + "</button>";
}
