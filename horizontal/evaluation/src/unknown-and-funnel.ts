import { parseLocalDayBoundary } from "@molis-ai/molis-work-contracts/platform/local-date";
import type {
  EvaluationEvidencePointer,
  EvaluationFunnelCounts,
  EvaluationObservedConditions,
  EvaluationRunUsage,
  EvaluationSampleView,
  EvaluationUnknownReason,
  EvaluationWorkMode,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import {
  OBSERVATION_SERVICE_PREFIXES,
  type ObservationCoverageGetOutput,
  type ObservationEvidenceItemView,
  type ObservationModelSummary,
  type ObservationOutcome,
  type ObservationQueriedRecord,
  type ObservationService,
  type ObservationSourceClass,
  type ObservationWorkSummary,
} from "@molis-ai/molis-work-contracts/services/observation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { words } from "./words.js";

const ACTION_COMMAND_SERVICE: ObservationService = "gateway";
const AGENT_DELIVERY_SERVICE: ObservationService = "agent";
const REPLY_EXPECTED_WORK_MODES: ReadonlySet<EvaluationWorkMode> = new Set<EvaluationWorkMode>(["assistant"]);

export function isActionCommandRecord(
  record: ObservationQueriedRecord,
  service: ObservationService = ACTION_COMMAND_SERVICE,
): boolean {
  return record.owner.kind === "service"
    && record.owner.id === service
    && record.fact === `${OBSERVATION_SERVICE_PREFIXES[service]}.call`
    && record.detail.operation === "command";
}

/**
 * The attempts at an action that were refused before they reached its owner: the exit has no `action.call` of them, so the failed tool call that
 * names the action is all there is. One that did reach its owner is that owner's `action.call`, and is not given again here. The two are joined by
 * the round they were made in, the call's number there and the action: a model may use a number twice in one round.
 */
export function attemptsRefusedOnTheWay(records: readonly ObservationQueriedRecord[]): readonly ObservationQueriedRecord[] {
  const key = (record: ObservationQueriedRecord, provider_id: unknown, action: unknown) => JSON.stringify([record.work.run_id, record.detail.tool_call_id, provider_id ?? null, action]);
  const reached = new Set(records.flatMap(record => record.fact === "action.call" ? [key(record, record.provider_id, record.detail.action)] : []));
  return records.filter(record => record.fact === "agent.tool" && record.outcome === "failed" && typeof record.detail.capability_id === "string"
    && !reached.has(key(record, record.detail.provider_id, record.detail.capability_id)));
}

export function isAgentReplyRecord(record: ObservationQueriedRecord): boolean {
  return record.owner.kind === "service"
    && record.owner.id === AGENT_DELIVERY_SERVICE
    && record.fact === `${OBSERVATION_SERVICE_PREFIXES[AGENT_DELIVERY_SERVICE]}.reply`;
}

export function workModeExpectsReply(workMode: EvaluationWorkMode): boolean {
  return REPLY_EXPECTED_WORK_MODES.has(workMode);
}

/**
 * The funnel as the platform's one summary counts it (`observation.records.summarize`, 63-1). Evaluation keeps no list of stages, owners or units of
 * its own, so a run's funnel, the statistics page and the records behind them can be checked against each other.
 */
export function funnelOf(work: ObservationWorkSummary | undefined): EvaluationFunnelCounts {
  const n = (stage: Exclude<keyof EvaluationFunnelCounts, "execution_basis">) => work?.[stage] ?? 0;
  return {
    execution_basis: "owner_work", presented: n("presented"), viewed: n("viewed"), selected: n("selected"), executed: n("executed"), completed: n("completed"),
    adopted: n("adopted"), modified_after_adoption: n("modified_after_adoption"), undone_or_reworked: n("undone_or_reworked"),
  };
}

/** What a run's work cost, from the platform's own count (`observation.records.summarize`) and the times on its records. */
export function usageOf(model: ObservationModelSummary | undefined, records: readonly Pick<ObservationQueriedRecord, "occurred_at">[]): EvaluationRunUsage {
  const times = records.map(record => Date.parse(record.occurred_at));
  return {
    elapsed_ms: times.length ? times.reduce((a, b) => Math.max(a, b)) - times.reduce((a, b) => Math.min(a, b)) : null,
    model_requests: model?.requests ?? 0,
    requests_without_usage: model?.requests_without_usage ?? 0,
    input_tokens: model?.tokens.prompt.known ?? 0,
    output_tokens: model?.tokens.output.known ?? 0,
    cache_read_tokens: model?.tokens.cache_read.known ?? 0,
    matched_prompt_tokens: model?.tokens.matched_prompt.known ?? 0,
    matched_cache_read_tokens: model?.tokens.matched_read.known ?? 0,
    requests_without_cache_pair: model?.tokens.matched_prompt.unknown ?? 0,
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
    matched_prompt_tokens: sum("matched_prompt_tokens"), matched_cache_read_tokens: sum("matched_cache_read_tokens"),
    requests_without_cache_pair: sum("requests_without_cache_pair"),
  };
}

export function extractObservedConditions(records: readonly ObservationQueriedRecord[]): EvaluationObservedConditions {
  const platformSet = new Set<string>();
  const modelMap = new Map<string, { readonly provider: string; readonly model_id: string }>();
  const skillIds = new Set<string>();
  const pluginIds = new Set<string>();
  const sourceSet = new Set<ObservationSourceClass>();
  for (const record of records) {
    sourceSet.add(record.source_class);
    platformSet.add(record.conditions.platform_version);
    if (record.conditions.model) {
      const key = `${record.conditions.model.provider}:${record.conditions.model.model_id}`;
      modelMap.set(key, { provider: record.conditions.model.provider, model_id: record.conditions.model.model_id });
    }
    for (const skill of record.conditions.skills ?? []) skillIds.add(skill.id);
    if (record.conditions.plugin) pluginIds.add(record.conditions.plugin.id);
  }
  return {
    platform_versions: Array.from(platformSet).sort(),
    models: Array.from(modelMap.values()),
    skills: Array.from(skillIds, id => ({ id })),
    plugins: Array.from(pluginIds, id => ({ id })),
    record_count: records.length,
    source_classes: Array.from(sourceSet),
  };
}

export function countWorkOutcomes(records: readonly ObservationQueriedRecord[]): Readonly<Partial<Record<ObservationOutcome, number>>> {
  const counts: Partial<Record<ObservationOutcome, number>> = {};
  for (const record of records) counts[record.outcome] = (counts[record.outcome] ?? 0) + 1;
  return counts;
}

const ENTRY_GAP_LABELS = {
  expired: ["coverage_gap_expired", "workbench.evaluation.limit.entry-expired"],
  purged: ["coverage_gap_purged", "workbench.evaluation.limit.entry-purged"],
  lost: ["coverage_gap_lost", "workbench.evaluation.limit.entry-lost"],
} as const satisfies Record<string, readonly [EvaluationUnknownReason, string]>;

export function deriveRunCoverageUnknowns(
  coverage: ObservationCoverageGetOutput,
  sample: EvaluationSampleView,
  evaluatedAt: string,
): {
  readonly unknownReasons: readonly EvaluationUnknownReason[];
  readonly limitations: readonly OwnedTextRef[];
} {
  const reasons = new Set<EvaluationUnknownReason>();
  const limitations: OwnedTextRef[] = [];
  if (sample.window?.observation_cutoff_at) {
    const cutoffMs = Date.parse(sample.window.observation_cutoff_at);
    const evalMs = Date.parse(evaluatedAt);
    if (!Number.isNaN(cutoffMs) && !Number.isNaN(evalMs) && evalMs < cutoffMs) {
      reasons.add("window_incomplete");
      limitations.push(words("workbench.evaluation.limit.window-open", { until: sample.window.observation_cutoff_at }));
    }
  }
  const since = sample.query.since ?? sample.window?.since;
  const until = sample.query.until ?? sample.window?.until;
  const parseBoundary = (raw: string | undefined, endOfDay: boolean): number => {
    if (raw === undefined) return Date.parse(evaluatedAt);
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
      const iso = parseLocalDayBoundary(trimmed, endOfDay);
      return iso === null ? Number.NaN : Date.parse(iso);
    }
    return Date.parse(trimmed);
  };
  const untilMs = parseBoundary(until, true);
  const pausedAt = coverage.recording.paused_at;
  if (coverage.recording.state === "paused" && (!pausedAt || Date.parse(pausedAt) <= untilMs)
      && (!since || parseBoundary(since, false) <= Date.parse(evaluatedAt))) {
    reasons.add("coverage_gap_paused");
    limitations.push(words("workbench.evaluation.limit.recording-paused"));
  }
  for (const gap of coverage.gaps) {
    if (gap.state === "expired") {
      reasons.add("coverage_gap_expired");
      limitations.push(words("workbench.evaluation.limit.gap-expired", { owner: gap.owner, fact: gap.fact, count: gap.count }));
    } else if (gap.state === "purged") {
      reasons.add("coverage_gap_purged");
      limitations.push(words("workbench.evaluation.limit.gap-purged", { owner: gap.owner, fact: gap.fact, count: gap.count }));
    } else if (gap.state === "lost" || gap.state === "unavailable") {
      reasons.add("coverage_gap_lost");
      limitations.push(words("workbench.evaluation.limit.gap-lost", { owner: gap.owner, fact: gap.fact, reason: gap.reason }));
    } else if (gap.state === "by_rule" && gap.reason === "recording_paused") {
      reasons.add("coverage_gap_paused");
      limitations.push(words("workbench.evaluation.limit.gap-paused", { from: gap.started_at, to: gap.ended_at }));
    }
  }
  for (const entry of coverage.entries) {
    const mapped = entry.state in ENTRY_GAP_LABELS ? ENTRY_GAP_LABELS[entry.state as keyof typeof ENTRY_GAP_LABELS] : undefined;
    if (mapped && !reasons.has(mapped[0])) {
      reasons.add(mapped[0]);
      limitations.push(words(mapped[1], { owner: entry.owner, fact: entry.fact }));
    }
  }
  return { unknownReasons: Array.from(reasons), limitations };
}

export function buildEvidencePointers(
  record: ObservationQueriedRecord,
  items: readonly ObservationEvidenceItemView[] | undefined,
): readonly EvaluationEvidencePointer[] {
  const base = {
    record_id: record.record_id,
    seq: record.seq,
    fact: record.fact,
    occurred_at: record.occurred_at,
    outcome: record.outcome,
    source_class: record.source_class,
  };
  if (!items?.length) return [base];
  return items.map((item): EvaluationEvidencePointer => {
    const withRole: EvaluationEvidencePointer = { ...base, role: item.role };
    if (item.status === "available") return { ...withRole, snapshot: item.ref };
    if (item.status === "owner_ref") return { ...withRole, owner_ref: item.ref, owner_resolvable: item.owner_resolvable };
    return { ...withRole, missing_reason: item.reason };
  });
}

/**
 * A missing evidence snapshot is this, even when the snapshot's own reason is expired or purged: `coverage_gap_*` is for missing records,
 * not for an existing record whose snapshot cannot be unsealed (design §4.2).
 */
export const MISSING_EVIDENCE: EvaluationUnknownReason = "evidence_missing";
