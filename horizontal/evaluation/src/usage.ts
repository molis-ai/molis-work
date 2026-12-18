import type { EvaluationRunUsage } from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationModelSummary, ObservationQueriedRecord } from "@molis-ai/molis-work-contracts/services/observation";

/** What a run's work cost, from the platform's own count (`observation.records.summarize`) and the times on its records. */
export function usageOf(model: ObservationModelSummary | undefined, records: readonly Pick<ObservationQueriedRecord, "occurred_at">[]): EvaluationRunUsage {
  const times = records.map(record => Date.parse(record.occurred_at));
  return {
    elapsed_ms: times.length ? times.reduce((a, b) => Math.max(a, b)) - times.reduce((a, b) => Math.min(a, b)) : null,
    model_requests: model?.requests ?? 0,
    requests_without_usage: model?.tokens.output.unknown ?? 0,
    input_tokens: model?.tokens.prompt.known ?? 0,
    output_tokens: model?.tokens.output.known ?? 0,
    cache_read_tokens: model?.tokens.cache_read.known ?? 0,
  };
}

/** Several runs' costs added up. A run whose work has no time on record adds none, and `timed_runs` says how many did. */
export function addUsage(usages: readonly EvaluationRunUsage[]): EvaluationRunUsage & { readonly timed_runs: number } {
  const sum = (key: Exclude<keyof EvaluationRunUsage, "elapsed_ms">) => usages.reduce((all, usage) => all + usage[key], 0);
  const timed = usages.flatMap(usage => usage.elapsed_ms === null ? [] : [usage.elapsed_ms]);
  return {
    elapsed_ms: timed.length ? timed.reduce((all, ms) => all + ms, 0) : null, timed_runs: timed.length,
    model_requests: sum("model_requests"), requests_without_usage: sum("requests_without_usage"),
    input_tokens: sum("input_tokens"), output_tokens: sum("output_tokens"), cache_read_tokens: sum("cache_read_tokens"),
  };
}
