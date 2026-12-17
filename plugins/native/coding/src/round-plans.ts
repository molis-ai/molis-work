import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentRunView, AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";
import { executionSteps } from "./plan-content.js";
import { confirmedPlan, type CodingFixedPlan } from "./plans.js";
import { codingText } from "./words.js";

interface CodingRoundPlan {
  run_id: string;
  revision: number | null;
  plan: CodingFixedPlan | null;
  error: string | null;
  board?: AgentStepBoard;
  board_error?: string;
  verdicts?: Record<string, CodingStepVerdict>;
}

export interface CodingStepVerdict {
  revision: number; status: "accepted" | "needs-work"; notes: string;
  taskboard_id: string; board_version: number; actor: string; at: string;
}
export const stepVerdictKey = (session: string, run: string, step: string) => `step-verdict:${session}:${run}:${step}`;

/** Resolve only this session's original frozen references, never its newer draft. */
export function codingRoundPlans(context: PluginStartContext, sessionId: string, runs: readonly AgentRunView[]): CodingRoundPlan[] {
  return runs.flatMap(run => run.frozen.text_materials.filter(material => material.subject?.kind === "coding_plan" && material.subject.id === sessionId).map(material => {
    const revision = Number(material.read_revision);
    try {
      if (!Number.isSafeInteger(revision) || revision < 1 || !isUuid(material.source_version_uuid)) throw new Error("Invalid frozen plan reference");
      const plan = confirmedPlan(context, sessionId, revision, { version_uuid: material.source_version_uuid });
      const frozen = run.frozen.execution_plan;
      const original = frozen && frozen.source.version_uuid === material.source_version_uuid
        && JSON.stringify(frozen.steps) === JSON.stringify(executionSteps(plan.content));
      const verdicts: Record<string, CodingStepVerdict> = {};
      if (original && run.step_board) for (const node of run.step_board.nodes) {
        const saved = context.services!.storage!.get(stepVerdictKey(sessionId, run.ref.run_id, node.id));
        if (typeof saved === "string") verdicts[node.id] = JSON.parse(saved);
      }
      return { run_id: run.ref.run_id, revision, plan, error: null,
        ...(original ? { board: run.step_board, board_error: run.step_board_error, verdicts } : frozen ? { board_error: codingText("coding.records.plan-steps-differ") } : {}) };
    } catch {
      return { run_id: run.ref.run_id, revision: Number.isSafeInteger(revision) && revision > 0 ? revision : null,
        plan: null, error: codingText("coding.records.plan-original-unreadable") };
    }
  }));
}
