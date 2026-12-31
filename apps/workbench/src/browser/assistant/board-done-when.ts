import type { AgentBoardDoneWhen, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, renderProgress } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ReadText } from "./types.js";

/** The top of the board while the conversation has completion criteria: the person's words, how far it is, and what holds it up. */
export function boardDoneWhenHtml(doneWhen: AgentBoardDoneWhen, taskOf: (id: string) => AgentBoardTask | undefined, say: ReadText): string {
  // It stopped at one it could go on with, not at one that waits for the person or its turn.
  const open = doneWhen.open.flatMap(id => taskOf(id) ?? []), stuck = doneWhen.state === "stalled" ? (open.find(task => !["waiting", "queued"].includes(task.state)) ?? open[0])?.title : undefined;
  const note = doneWhen.state === "met" ? doneWhen.stopped ? say("workbench.assistant-done-when.met-except", { n: doneWhen.stopped }) : say("workbench.assistant-done-when.met")
    : doneWhen.state === "unchecked" ? say("workbench.assistant-done-when.unchecked")
    : stuck ? say("workbench.assistant-done-when.stalled", { title: stuck }) : "";
  const count = say("workbench.assistant-done-when.count", { done: doneWhen.done, total: doneWhen.total });
  return `<button type="button" class="assistant-board-done-when" data-board-done-when data-state="${doneWhen.state}" title="${escapeHtml(say("workbench.assistant-done-when.edit"))}"><span class="assistant-board-done-when__name">${escapeHtml(say("workbench.assistant-done-when.title"))}</span>`
    + (doneWhen.total ? `<span class="mw-num" aria-label="${escapeHtml(count)}">${doneWhen.done}/${doneWhen.total}</span>` : "")
    + `<span class="assistant-board-done-when__words">${escapeHtml(doneWhen.description)}</span>`
    + (doneWhen.total ? renderProgress({ value: doneWhen.done, max: doneWhen.total, label: count }) : "")
    + (note ? `<span class="assistant-board-done-when__note">${escapeHtml(note)}</span>` : "") + "</button>";
}
