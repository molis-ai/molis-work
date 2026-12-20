import { parseLocalDayBoundary } from "@molis-ai/molis-work-contracts/platform/local-date";
import type {
  EvaluationEvidencePointer,
  EvaluationFunnelCounts,
  EvaluationObservedConditions,
  EvaluationSampleView,
  EvaluationUnknownReason,
  EvaluationWorkMode,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import {
  OBSERVATION_SERVICE_PREFIXES,
  type ObservationCoverageGetOutput,
  type ObservationEvidenceItemView,
  type ObservationOutcome,
  type ObservationQueriedRecord,
  type ObservationService,
  type ObservationSourceClass,
  type ObservationWorkSummary,
} from "@molis-ai/molis-work-contracts/services/observation";

/**
 * Declared owner & mode classification helpers shared by funnel attribution, action-command inspection,
 * and delivery-source checks. Defaults preserve existing evaluation semantics while avoiding scattered literals.
 */
export const ACTION_COMMAND_SERVICE: ObservationService = "gateway";
export const AGENT_DELIVERY_SERVICE: ObservationService = "agent";
export const REPLY_EXPECTED_WORK_MODES: ReadonlySet<EvaluationWorkMode> = new Set<EvaluationWorkMode>(["assistant"]);

export function isActionCommandRecord(
  record: ObservationQueriedRecord,
  service: ObservationService = ACTION_COMMAND_SERVICE,
): boolean {
  return record.owner.kind === "service"
    && record.owner.id === service
    && record.fact === `${OBSERVATION_SERVICE_PREFIXES[service]}.call`
    && record.detail.operation === "command";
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
  for (const record of records) {
    counts[record.outcome] = (counts[record.outcome] ?? 0) + 1;
  }
  return counts;
}

export function deriveRunCoverageUnknowns(
  coverage: ObservationCoverageGetOutput,
  sample: EvaluationSampleView,
  evaluatedAt: string,
): {
  readonly unknownReasons: readonly EvaluationUnknownReason[];
  readonly limitations: readonly string[];
} {
  const reasons = new Set<EvaluationUnknownReason>();
  const limitations: string[] = [];
  if (sample.window?.observation_cutoff_at) {
    const cutoffMs = Date.parse(sample.window.observation_cutoff_at);
    const evalMs = Date.parse(evaluatedAt);
    if (!Number.isNaN(cutoffMs) && !Number.isNaN(evalMs) && evalMs < cutoffMs) {
      reasons.add("window_incomplete");
      limitations.push(`观察窗口尚未结束（需至 ${sample.window.observation_cutoff_at}）`);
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
    limitations.push("工作记录当前处于暂停状态");
  }
  for (const gap of coverage.gaps) {
    if (gap.state === "expired") {
      reasons.add("coverage_gap_expired");
      limitations.push(`覆盖缺口：${gap.owner}/${gap.fact} 因到期清理缺失（${gap.count} 条）`);
    } else if (gap.state === "purged") {
      reasons.add("coverage_gap_purged");
      limitations.push(`覆盖缺口：${gap.owner}/${gap.fact} 因插件数据清除缺失（${gap.count} 条）`);
    } else if (gap.state === "lost" || gap.state === "unavailable") {
      reasons.add("coverage_gap_lost");
      limitations.push(`覆盖缺口：${gap.owner}/${gap.fact} 发生记录丢失或不可用（${gap.reason}）`);
    } else if (gap.state === "by_rule" && gap.reason === "recording_paused") {
      reasons.add("coverage_gap_paused");
      limitations.push(`覆盖缺口：窗口内曾暂停记录（${gap.started_at} 至 ${gap.ended_at}）`);
    }
  }
  for (const entry of coverage.entries) {
    if (entry.state === "expired" && !reasons.has("coverage_gap_expired")) {
      reasons.add("coverage_gap_expired");
      limitations.push(`覆盖状态：${entry.owner}/${entry.fact} 存在到期清理`);
    } else if (entry.state === "purged" && !reasons.has("coverage_gap_purged")) {
      reasons.add("coverage_gap_purged");
      limitations.push(`覆盖状态：${entry.owner}/${entry.fact} 已清除插件数据`);
    } else if (entry.state === "lost" && !reasons.has("coverage_gap_lost")) {
      reasons.add("coverage_gap_lost");
      limitations.push(`覆盖状态：${entry.owner}/${entry.fact} 存在丢失记录`);
    }
  }
  return { unknownReasons: Array.from(reasons), limitations };
}

export function buildEvidencePointers(
  record: ObservationQueriedRecord,
  items: readonly ObservationEvidenceItemView[] | undefined,
): readonly EvaluationEvidencePointer[] {
  if (!items || items.length === 0) {
    return [{
      record_id: record.record_id,
      seq: record.seq,
      fact: record.fact,
      occurred_at: record.occurred_at,
      outcome: record.outcome,
      source_class: record.source_class,
    }];
  }
  return items.map((item): EvaluationEvidencePointer => {
    const base: EvaluationEvidencePointer = {
      record_id: record.record_id,
      seq: record.seq,
      fact: record.fact,
      occurred_at: record.occurred_at,
      outcome: record.outcome,
      source_class: record.source_class,
      role: item.role,
    };
    if (item.status === "available") return { ...base, snapshot: item.ref };
    if (item.status === "owner_ref") return { ...base, owner_ref: item.ref, owner_resolvable: item.owner_resolvable };
    return { ...base, missing_reason: item.reason };
  });
}

export function unknownReasonForMissingEvidence(_reason: string): EvaluationUnknownReason {
  // A missing evidence snapshot is `evidence_missing`, even when the snapshot's own reason is expired or purged:
  // `coverage_gap_*` is for missing records, not for an existing record whose snapshot cannot be unsealed (design §4.2).
  return "evidence_missing";
}
