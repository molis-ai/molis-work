import type { AgentBoardTask, AgentSavedHistoryRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodingPlanContent } from "./plan-content.js";

/** The steps a plan still counts: none the person skipped or took off, and no question left to them, which is not work. */
export const activeSteps = <T extends { readonly skipped?: boolean; readonly scope_removed?: boolean; readonly held_by?: "person" }>(nodes: readonly T[]): T[] => nodes.filter(node => !node.skipped && !node.scope_removed && !node.held_by);

/** The plan stands still at a question only the person can answer: one is reached, and nothing else can go on without it. */
export const waitsForAnswer = (nodes: readonly { readonly state: string; readonly held_by?: "person"; readonly unknown_outcome?: boolean }[]): boolean =>
  nodes.some(node => node.held_by && !["not-started", "succeeded", "cancelled"].includes(node.state))
  && nodes.every(node => node.held_by || ["not-started", "succeeded", "cancelled"].includes(node.state) && !node.unknown_outcome);

/** A step of a plan by its first id on the conversation's board: done again, it has another (`rerun--<step>--<n>`), and is still that step. Any other task is only itself. */
export function stepOfTask(task: string): string {
  const [, plan, local = ""] = /^(plan-\d+)\.(.+)$/u.exec(task) ?? [];
  return plan ? `${plan}.${/^rerun--(.+)--\d+$/u.exec(local)?.[1] ?? local}` : task;
}

/** Which doing of its step a task is: none of the plan's own, and counted from there. */
const timesAgain = (task: string): number => stepOfTask(task) === task ? 0 : Number(task.slice(task.lastIndexOf("--") + 2));
/** Another task has the step since: what is made of this one is history. */
export const doneAgain = (task: string, others: readonly string[]): boolean => others.some(other => stepOfTask(other) === stepOfTask(task) && timesAgain(other) > timesAgain(task));

/** A step somebody has worked on has a record to open; one a sub-task handed back has no try of the conversation's own. */
export const hasRecord = (task: Pick<AgentBoardTask, "attempt" | "returned_by"> | undefined): boolean => Boolean(task?.attempt || task?.returned_by);

/**
 * What the person made of a step: kept beside what was reported of it, and never changing it. It is of one handling of the step (`task`, `generation`):
 * done again, the step waits for another.
 */
export interface StepVerdict { readonly status: "accepted" | "needs-work"; readonly notes: string; readonly task: string; readonly generation: number; readonly actor: string; readonly at: string }
/** Where only a plan's own record is at hand, which has no generations: nothing was reported of the step since. */
export const verdictStands = ({ at }: Pick<StepVerdict, "at">, { reports }: { readonly reports: readonly { readonly at_ms?: number }[] }): boolean => (reports.at(-1)?.at_ms ?? 0) <= Date.parse(at);

/** The source round's version only, without its execution reference, board or actions. */
export interface CodingSavedRound extends AgentSavedHistoryRun {
  readonly original_plan?: { revision: number; content: CodingPlanContent } | { error: string };
}
