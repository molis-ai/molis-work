import type {
  EvaluationAnswer, EvaluationModelChoice, EvaluationRecordedCapability, EvaluationSampleView, EvaluationStep,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type {
  ObservationCoverageGetOutput, ObservationEvidenceItemView, ObservationQueriedRecord, ObservationSummaryTotals,
} from "@molis-ai/molis-work-contracts/services/observation";
import type { ModelApiFormat } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { isActionCommandRecord } from "./unknown-and-funnel.js";
import type { CommandReceipt } from "./observation-bridge.js";

/** Everything the rules read about one piece of work, taken out of wherever it was recorded. Plain data: it can come from another process. */
export interface CollectedWork {
  readonly records: readonly ObservationQueriedRecord[];
  readonly evidence: ReadonlyMap<string, readonly ObservationEvidenceItemView[]>;
  readonly coverage: ObservationCoverageGetOutput;
  readonly totals?: ObservationSummaryTotals;
  readonly retryReceipts?: ReadonlyMap<string, CommandReceipt>;
}

export interface EvaluationBenchRequest {
  readonly sample: EvaluationSampleView;
  /** Absent: the model the Assistant uses now. */
  readonly model?: EvaluationModelChoice;
  readonly signal?: AbortSignal;
}

export interface EvaluationBenchResult {
  readonly work: CollectedWork;
  readonly answer: Omit<EvaluationAnswer, "steps">;
  readonly model: EvaluationModelChoice & { readonly api_format?: ModelApiFormat };
}

/**
 * Where a question's task is done: an environment of its own with the person's model and nothing else of theirs, gone when this settles. The
 * Host gives it; the evaluation neither starts a process nor reaches a model.
 */
export interface EvaluationBench {
  do(request: EvaluationBenchRequest): Promise<EvaluationBenchResult>;
  /** The model a round will use and its provider's name, so the round can say so before its first answer. Refuses when there is none. */
  resolveModel(choice?: EvaluationModelChoice): Promise<EvaluationModelChoice & { readonly provider_name?: string }>;
}

/** The bench could not do the question. `model_unavailable`: no model is set up, or it refused or failed the request. */
export class EvaluationBenchFailure extends Error {
  override readonly name = "EvaluationBenchFailure";
  constructor(readonly reason: "model_unavailable" | "failed", message: string) { super(message); }
}

const textOf = (items: readonly ObservationEvidenceItemView[] | undefined, role: string): string | undefined => {
  const item = items?.find(entry => entry.role === role);
  return item?.status === "available" ? item.text : undefined;
};

/**
 * What the Assistant did, in order: each action it called and each tool of its own that brought something in. The board's own tools are left
 * out, the board itself says what came of them. An action refused before it reached its owner has only the tool attempt's record, so that counts.
 */
export function stepsOf(work: CollectedWork, capabilities: readonly EvaluationRecordedCapability[] = []): readonly EvaluationStep[] {
  const recorded = new Map(capabilities.map(item => [`${item.provider_id}:${item.capability_id}`, item]));
  const called = new Set(work.records.flatMap(record => record.fact === "action.call" && record.detail.tool_call_id !== undefined ? [String(record.detail.tool_call_id)] : []));
  return work.records.flatMap((record): EvaluationStep[] => {
    const items = work.evidence.get(record.record_id), input = textOf(items, "input"), result = textOf(items, "result");
    const failure = typeof record.detail.failure_class === "string" ? { failure_class: record.detail.failure_class } : {};
    const content = { ...(input === undefined ? {} : { input }), ...(result === undefined ? {} : { result }) };
    if (record.fact === "action.call" && typeof record.detail.action === "string") {
      const known = recorded.get(`${record.provider_id}:${record.detail.action}`);
      return [{ action: record.detail.action, ...(record.provider_id ? { provider_id: record.provider_id } : {}), ...(known ? { title: known.title, recorded: true } : {}),
        change: isActionCommandRecord(record), outcome: record.outcome, ...failure, ...content }];
    }
    if (record.fact !== "agent.tool" || !record.stage) return [];
    const { capability_id, provider_id, calls_action, tool_call_id } = record.detail;
    if (capability_id !== undefined || calls_action === true) {
      if (record.outcome !== "failed" || called.has(String(tool_call_id)) || typeof capability_id !== "string") return [];
      const known = recorded.get(`${provider_id}:${capability_id}`);
      return [{ action: capability_id, ...(typeof provider_id === "string" ? { provider_id } : {}), ...(known ? { title: known.title, recorded: true } : {}),
        change: known ? known.effect !== "read" : false, outcome: record.outcome, ...failure }];
    }
    return record.stage.startsWith("board-") ? [] : [{ action: record.stage, change: false, outcome: record.outcome, ...failure, ...content }];
  });
}
