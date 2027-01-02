import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { AgentBoardTask, AgentSavedHistoryRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingErrors } from "./words.js";

/** Active leaf steps only: excludes parent containers (`parent_id` targets), `skipped`, and `scope_removed` steps. */
export function activeLeafSteps<T extends { readonly id: string; readonly parent_id?: string; readonly skipped?: boolean; readonly scope_removed?: boolean }>(nodes: readonly T[]): T[] {
  const parentIds = new Set(nodes.flatMap(node => node.parent_id ? [node.parent_id] : []));
  return nodes.filter(node => !parentIds.has(node.id) && !node.skipped && !node.scope_removed);
}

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

// Merged from plan-content.ts
/**
 * Coding's own estimate scale: a positive Fibonacci integer (1, 2, 3, 5, 8, 13, 21, 34, 55, ...). The platform takes any positive number
 * (batch 113 A-63); this scale is Coding's choice, kept here with its page words and planner prompt.
 */
export function isValidFibonacciStoryPoints(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return false;
  let prev = 1, curr = 1;
  while (curr < value) [prev, curr] = [curr, prev + curr];
  return curr === value;
}

export interface CodingPlanStep {
  title: string;
  acceptance: string;
  after?: number[];
  parent?: number;
  story_points?: number;
  estimate_source?: "agent" | "human";
  estimate_reason?: string;
}

export interface CodingPlanContent {
  title: string;
  /**
   * `after` names the earlier steps (1-based) a step waits for. Left out, a step waits for the one before it;
   * an empty list means it can start right away. Only earlier steps can be named, so the graph has no cycles.
   */
  steps: CodingPlanStep[];
  blockers: string;
  change_reason: string;
}

/** The source round's version only, without its execution reference, board or actions. */
export interface CodingSavedRound extends AgentSavedHistoryRun {
  readonly original_plan?: { revision: number; content: CodingPlanContent } | { error: string };
}

export function parseCodingPlan(value: unknown, defaultEstimateSource?: "agent" | "human"): CodingPlanContent {
  if (!isRecord(value)) throw codingErrors.invalid("Invalid plan object", { key: "common.error.invalid" });
  const entry = value as Record<string, unknown>;
  const text = (value: unknown, label: string, optional = false): string => {
    if (typeof value !== "string" || !optional && !value.trim()) {
      const name = tryUiText(label);
      throw codingErrors.invalid("Invalid plan field", name
        ? { key: "coding.server.plan-field-invalid", args: { label: name } }
        : { key: "common.error.invalid" });
    }
    return value.trim();
  };
  // The planner lists what is unresolved, [] when nothing is: "none" is the empty list, never a word to recognise
  // (decision 90). A person's edit sends the field's text as it stands.
  const blockersOf = (value: unknown): string => {
    if (!Array.isArray(value)) return text(value ?? "", "coding.field.plan-blockers", true);
    const items = value.map(item => text(item, "coding.field.plan-blockers", true)).filter(Boolean);
    return items.join("\n");
  };
  if (!Array.isArray(entry.steps) || !entry.steps.length) throw codingErrors.invalid("Plan has no steps", { key: "coding.server.plan-steps-count" });
  return { title: text(entry.title, "coding.field.plan-title"), steps: entry.steps.map((step: unknown, index: number) => {
    if (!isRecord(step)) throw codingErrors.invalid("Invalid plan step object", { key: "common.error.invalid" });
    const one = step as Record<string, unknown>;
    const parsed: CodingPlanStep = { title: text(one.title, "coding.field.plan-step"), acceptance: text(one.acceptance, "coding.field.plan-acceptance") };
    if (one.after !== undefined && one.after !== null) {
      if (!Array.isArray(one.after) || one.after.some(n => !Number.isSafeInteger(n) || n < 1 || n > index) || new Set(one.after).size !== one.after.length)
        throw codingErrors.invalid("Invalid step dependency", { key: "coding.server.plan-after", args: { step: index + 1 } });
      parsed.after = [...one.after as number[]].sort((a, b) => a - b);
    }
    if (one.parent !== undefined && one.parent !== null) {
      if (!Number.isSafeInteger(one.parent) || (one.parent as number) < 1 || (one.parent as number) > index)
        throw codingErrors.invalid("Invalid parent step", { key: "coding.server.plan-parent", args: { step: index + 1 } });
      parsed.parent = one.parent as number;
    }
    // A value off the Fibonacci scale stays as the planner gave it: the plan keeps it and the page notes it, rather than
    // refusing the whole answer (BP coding plan story points). Only a positive number reads as points at all.
    if (defaultEstimateSource === "agent" && one.story_points !== undefined
      && !(typeof one.story_points === "number" && Number.isFinite(one.story_points) && one.story_points > 0))
      throw codingErrors.invalid("Nonpositive or invalid story points", { key: "coding.server.plan-points-positive" });
    if (typeof one.story_points === "number" && Number.isFinite(one.story_points) && one.story_points > 0) {
      parsed.story_points = one.story_points;
      const source = defaultEstimateSource === "agent" ? "agent" : one.estimate_source ?? defaultEstimateSource;
      if (source === "agent" || source === "human") parsed.estimate_source = source;
    }
    if (one.estimate_reason !== undefined && one.estimate_reason !== null) {
      const reason = text(one.estimate_reason, "coding.field.plan-estimate-reason", true);
      if (reason) parsed.estimate_reason = reason;
    }
    return parsed;
  }), blockers: blockersOf(entry.blockers), change_reason: text(entry.change_reason ?? "", "coding.field.plan-change-reason", true) };
}
/**
 * The steps a confirmed plan runs as: `step-N` ids, and each step's waits as step ids. A step that declares no
 * `after` carries no `depends_on`, so plans written before steps could declare them freeze exactly as they did.
 */
export function executionSteps(content: CodingPlanContent): Array<{
  id: string;
  title: string;
  acceptance: string;
  depends_on?: string[];
  parent_id?: string;
  story_points?: number;
  estimate_source?: "agent" | "human";
  estimate_reason?: string;
}> {
  // The task board weighs only Fibonacci points; a step whose kept value is off the scale runs as not yet estimated.
  return content.steps.map(({ after, parent, story_points, estimate_source, estimate_reason, ...step }, index) => ({
    id: `step-${index + 1}`,
    ...step,
    ...(after ? { depends_on: after.map(n => `step-${n}`) } : {}),
    ...(parent ? { parent_id: `step-${parent}` } : {}),
    ...(isValidFibonacciStoryPoints(story_points) ? { story_points } : {}),
    ...(isValidFibonacciStoryPoints(story_points) && estimate_source ? { estimate_source } : {}),
    ...(estimate_reason ? { estimate_reason } : {}),
  }));
}
/** The planner submits these arguments with its role's result tool. Only the person can set a human estimate. */
export const plannerResultSchema: NonNullable<AgentRoleDeclaration["result_schema"]> = {
  type: "object", additionalProperties: false, required: ["title", "steps", "blockers"],
  properties: {
    title: { type: "string" },
    steps: { type: "array", minItems: 1, items: {
      type: "object", additionalProperties: false, required: ["title", "acceptance"],
      properties: {
        title: { type: "string" }, acceptance: { type: "string" },
        after: { type: "array", items: { type: "integer", minimum: 1 } }, parent: { type: "integer", minimum: 1 },
        story_points: { type: "number" }, estimate_reason: { type: "string" },
      },
    } },
    blockers: { type: "array", items: { type: "string" } }, change_reason: { type: "string" },
  },
};

type PlanSubmission = { phase: string; frozen: { role_id: string }; submitted_result?: Record<string, unknown> };

/** The draft writer reports the domain error from a submitted plan, including the offending step. */
export function parseSubmittedPlan(run: PlanSubmission): CodingPlanContent | undefined {
  if (run.phase !== "completed" || run.frozen.role_id !== "planner" || !Array.isArray(run.submitted_result?.blockers)) return undefined;
  return parseCodingPlan(run.submitted_result, "agent");
}

/** The page offers only a proposal the draft writer can adopt. */
export function submittedPlan(run: PlanSubmission): CodingPlanContent | undefined {
  try { return parseSubmittedPlan(run); } catch { return undefined; }
}
