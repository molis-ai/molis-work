/**
 * A model's `board-report` on a step of its conversation's board: the board it was last told is its own (what earlier rounds were told is there too), at the version it last read.
 * `messages` is what the model was sent. A round is kept to its own steps, so it reports each one finished, or blocked with what it waits
 * for, before its last words.
 */
export const boardReport = (messages: string, node: string, state: string, note: string) => ({ name: "board-report", input: {
  board: [...messages.matchAll(/Conversation board: ([\w-]+)/g)].at(-1)?.[1] ?? "", version: Math.max(0, ...[...messages.matchAll(/board (?:[\w-]+ )?at version (\d+)/g)].map(at => Number(at[1]))), node, state, note } });

type Block = { readonly type?: string; readonly text?: string; readonly content?: string | readonly Block[] };
/**
 * How a round that goes on once its sub-tasks are back finishes what they handed back, one model call at a time: it reads the board, then
 * reports each step of its own that can go on now, a part before the step it belongs to, and reads again. A step whose wait ended while
 * another one was held is taken up first, as the round is told to. `undefined`: nothing of its own is left, or what is left is under a
 * step another round goes on with, or is the work itself, which ends with the round; so it says its last words.
 */
export function finishSteps(messages: readonly { readonly content?: unknown }[], state: "succeeded" | "blocked" = "succeeded", note = "Checked."): { name: string; input: object } | undefined {
  const said = JSON.stringify(messages), latest = messages.at(-1)?.content;
  const result = Array.isArray(latest) ? (latest as Block[]).find(block => block.type === "tool_result")?.content : undefined;
  const last = typeof result === "string" ? result : (result ?? []).map(block => block.text ?? "").join("");
  if (last.startsWith("TASKBOARD_NOT_ASSIGNED") || last.includes("it ends with the work, not by a report")) return undefined;
  if (!/^board at version \d+\n/.test(last)) return { name: "board-read", input: { board: boardReport(said, "", "", "").input.board } };
  const steps = [...last.matchAll(/^(\S+) \[([a-z-]+)\] — .*? — owner (.*?)(?: — under (\S+))?(?: — \d+ note\(s\))?$/gm)].map(([, id, at, owner, parent]) => ({ id: id!, at: at!, mine: owner!.startsWith("you"), parent }));
  const open = steps.filter(step => !["succeeded", "failed", "cancelled"].includes(step.at));
  const next = open.find(step => step.mine && ["ready", "running"].includes(step.at) && !open.some(part => part.parent === step.id));
  // What the step above it waited for is here, and no round holds that step: it is taken up first. A round reports only on what it holds.
  const above = next && steps.find(step => step.id === next.parent);
  if (above?.mine && above.at === "ready") return { name: "board-open", input: { node: above.id } };
  return next && boardReport(said, next.id, state, note);
}
