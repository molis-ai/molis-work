import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { agentErrors } from "./errors.js";
import { isValidStoryPoints, type AgentExecutionPlan, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";

export { isValidStoryPoints };
/** A plan round reads its conversation board, takes each cell up (board-open) and reports on the one it holds. */
export const STEP_TOOLS = ["board-read", "board-open", "board-report"];
/** Host tool attached to rounds that carry a confirmed plan. */
export const STEP_PROGRESS_TOOL = "step-progress";

/** The caller owns plan semantics; Host binds its steps to a frozen material. */
export function freezeExecutionPlan(request: AgentStartRequest): AgentExecutionPlan | undefined {
  if (request.execution_plan === undefined) return undefined;
  const plan = request.execution_plan;
  const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
  const invalid = () => agentErrors.plan_not_admitted("Plan does not match the pinned material or has invalid steps", { key: "workbench.agent-host.error.plan-invalid" });
  if (!plan || !text(plan.title) || !plan.source || !isUuid(plan.source.version_uuid)
    || !request.text_materials?.some(material => material.source_version_uuid === plan.source.version_uuid)
    || !Array.isArray(plan.steps) || !plan.steps.length) throw invalid();
  const earlier = new Set<string>();
  for (const [index, step] of plan.steps.entries()) {
    if (!step || step.id !== `step-${index + 1}` || !text(step.title) || !text(step.acceptance)
      || step.parent_id !== undefined && !earlier.has(step.parent_id)
      || step.story_points !== undefined && step.story_points !== null && !isValidStoryPoints(step.story_points)
      || step.estimate_source !== undefined && step.estimate_source !== "agent" && step.estimate_source !== "human"
      || step.estimate_reason !== undefined && !text(step.estimate_reason)
      || step.depends_on !== undefined && (!Array.isArray(step.depends_on) || new Set(step.depends_on).size !== step.depends_on.length
        || step.depends_on.some(id => !earlier.has(id)))) throw invalid();
    earlier.add(step.id);
  }
  return structuredClone(plan);
}
