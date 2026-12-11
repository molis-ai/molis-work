import type { AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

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

export function parseCodingPlan(value: unknown, defaultEstimateSource?: "agent" | "human"): CodingPlanContent {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Object.assign(new Error("计划格式无效"), { codingKey: "coding.server.plan-shape" });
  const entry = value as Record<string, unknown>;
  const text = (value: unknown, label: string, max: number, optional = false): string => {
    if (typeof value !== "string" || value.length > max || !optional && !value.trim()) throw Object.assign(new Error(`${label}无效或过长`), { codingKey: "coding.server.field-invalid", codingValues: { label: { key: label }, maximum: max } });
    return value.trim();
  };
  // The planner lists what is unresolved, [] when nothing is: "none" is the empty list, never a word to recognise
  // (decision 90). A person's edit sends the field's text as it stands.
  const blockersOf = (value: unknown): string => {
    if (!Array.isArray(value)) return text(value ?? "", "coding.field.plan-blockers", 2000, true);
    const items = value.map(item => text(item, "coding.field.plan-blockers", 2000, true)).filter(Boolean);
    return text(items.join("\n"), "coding.field.plan-blockers", 2000, true);
  };
  if (!Array.isArray(entry.steps) || !entry.steps.length || entry.steps.length > 20) throw Object.assign(new Error("计划需包含 1–20 个有序步骤"), { codingKey: "coding.server.plan-steps-count" });
  const content: CodingPlanContent = { title: text(entry.title, "coding.field.plan-title", 200), steps: entry.steps.map((step: unknown, index: number) => {
    if (!step || typeof step !== "object" || Array.isArray(step)) throw Object.assign(new Error("计划步骤无效"), { codingKey: "coding.server.plan-step-shape" });
    const one = step as Record<string, unknown>;
    const parsed: CodingPlanStep = { title: text(one.title, "coding.field.plan-step", 1000), acceptance: text(one.acceptance, "coding.field.plan-acceptance", 1000) };
    if (one.after !== undefined && one.after !== null) {
      if (!Array.isArray(one.after) || one.after.some(n => !Number.isSafeInteger(n) || n < 1 || n > index) || new Set(one.after).size !== one.after.length)
        throw Object.assign(new Error(`第 ${index + 1} 步的前置步骤只能是它之前的步骤编号，且不能重复`), { codingKey: "coding.server.plan-after", codingValues: { step: index + 1 } });
      parsed.after = [...one.after as number[]].sort((a, b) => a - b);
    }
    if (one.parent !== undefined && one.parent !== null) {
      if (!Number.isSafeInteger(one.parent) || (one.parent as number) < 1 || (one.parent as number) > index)
        throw Object.assign(new Error(`第 ${index + 1} 步的父步骤只能是它之前的步骤编号`), { codingKey: "coding.server.plan-parent", codingValues: { step: index + 1 } });
      parsed.parent = one.parent as number;
    }
    // A value off the Fibonacci scale stays as the planner gave it: the plan keeps it and the page notes it, rather than
    // refusing the whole answer (BP coding plan story points). Only a positive number reads as points at all.
    if (typeof one.story_points === "number" && Number.isFinite(one.story_points) && one.story_points > 0) {
      parsed.story_points = one.story_points;
      const source = defaultEstimateSource === "agent" ? "agent" : one.estimate_source ?? defaultEstimateSource;
      if (source === "agent" || source === "human") parsed.estimate_source = source;
    }
    if (one.estimate_reason !== undefined && one.estimate_reason !== null) {
      const reason = text(one.estimate_reason, "coding.field.plan-estimate-reason", 500, true);
      if (reason) parsed.estimate_reason = reason;
    }
    return parsed;
  }), blockers: blockersOf(entry.blockers), change_reason: text(entry.change_reason ?? "", "coding.field.plan-change-reason", 2000, true) };
  if (JSON.stringify(content).length > 12_000) throw Object.assign(new Error("计划正文超过 12,000 字符，请保留具体步骤与完成条件"), { codingKey: "coding.server.plan-long" });
  return content;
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

/** The page and the draft writer both require a completed planner round and a valid submitted proposal. */
export function submittedPlan(run: { phase: string; frozen: { role_id: string }; submitted_result?: Record<string, unknown> }): CodingPlanContent | undefined {
  if (run.phase !== "completed" || run.frozen.role_id !== "planner" || !Array.isArray(run.submitted_result?.blockers)) return undefined;
  try { return parseCodingPlan(run.submitted_result, "agent"); } catch { return undefined; }
}
