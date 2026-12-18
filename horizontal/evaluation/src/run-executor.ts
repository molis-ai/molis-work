import { randomUUID } from "node:crypto";
import {
  retainActionAuthority,
  type ActionCallContext,
  type ActionClient,
  type ActionExecutionContext,
  type ActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  EvaluationAnswer,
  EvaluationExpectationResult,
  EvaluationReplayReceipt,
  EvaluationRunExecuteInput,
  EvaluationRunView,
  EvaluationSampleView,
  EvaluationUnknownReason,
  EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type {
  ObservationOutcome,
  ObservationQueriedRecord,
  ObservationQueryInput,
} from "@molis-ai/molis-work-contracts/services/observation";
import { evaluationErrors } from "./errors.js";
import { EvaluationBenchFailure, stepsOf, type CollectedWork, type EvaluationBench, type EvaluationBenchResult } from "./bench.js";
import type { EvaluationJudge } from "./judge.js";
import { usageOf } from "./usage.js";
import {
  assertEvaluationUse,
  effectiveQueryForSample,
  fetchObservationEvidenceMap,
  queryAllObservationRecords,
  readObservationCoverage,
  readRetryReceipts,
  readSampleHold,
  summarizeRunRecords,
} from "./observation-bridge.js";
import { executeIsolatedReplay, type EvaluationReplayScenario } from "./replay.js";
import { evaluateExpectation } from "./rules.js";
import {
  funnelOf,
  countWorkOutcomes,
  deriveRunCoverageUnknowns,
  extractObservedConditions,
} from "./unknown-and-funnel.js";

export interface RunExecutionContext {
  readonly caller: ActionExecutionContext;
  readonly origin: ActionReference;
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
  readonly sample: EvaluationSampleView;
  readonly input: EvaluationRunExecuteInput;
  readonly scenarios: ReadonlyMap<string, EvaluationReplayScenario>;
  readonly runInReplayScope?: <T>(fn: () => Promise<T>, replayId: string) => Promise<T>;
  readonly nowIso: () => string;
  readonly judge?: EvaluationJudge;
  readonly bench?: EvaluationBench;
}

type ExecutionKind = NonNullable<EvaluationRunExecuteInput["execution_kind"]>;
type Executed = {
  readonly runView: EvaluationRunView;
  readonly holdRecordIds: readonly string[];
  readonly outcomeCounts: Readonly<Partial<Record<ObservationOutcome, number>>>;
};

async function collectEvaluationRecords(
  ctx: RunExecutionContext,
  client: ActionClient,
  readNested: ActionCallContext,
  executionKind: ExecutionKind,
): Promise<{
  readonly records: readonly ObservationQueriedRecord[];
  readonly replayReceipt?: EvaluationReplayReceipt;
  readonly missingPinnedCount: number;
}> {
  const { caller, origin, clientFor, sample, input } = ctx;
  if (executionKind === "isolated_replay") {
    const scenarioId = input.replay_scenario_id ?? sample.sample_id;
    const scenario = ctx.scenarios.get(scenarioId);
    if (!scenario || !ctx.runInReplayScope) {
      throw evaluationErrors.replay_unavailable(`Replay scenario unavailable: ${scenarioId}`, { key: "workbench.evaluation.error.replay-unavailable" });
    }
    const replayId = `replay-${randomUUID()}`;
    const executed = await executeIsolatedReplay({
      replayId,
      scenario,
      sample,
      caller,
      origin,
      clientFor,
      runInReplayScope: ctx.runInReplayScope,
    });
    const records = await queryAllObservationRecords(
      client,
      readNested,
      effectiveQueryForSample(sample, {
        replay_id: replayId,
        include_simulated: true,
        source_classes: ["replay"],
      }),
    );
    return {
      records,
      missingPinnedCount: 0,
      replayReceipt: {
        replay_id: replayId,
        source_class: "replay",
        blocked_external_effects: executed.blockedExternalEffects,
        replay_record_ids: records.map((r) => r.record_id),
      },
    };
  }

  const simulatedSources = ["trial", "replay", "demo", "system_check"] as const;
  const extra: Partial<ObservationQueryInput> = executionKind === "simulated"
    ? {
        include_simulated: true,
        ...(sample.query.source_classes === undefined ? { source_classes: [...simulatedSources] } : {}),
      }
    : sample.query.source_classes === undefined && sample.query.include_simulated === undefined
      ? { include_simulated: false }
      : {};
  const queried = await queryAllObservationRecords(client, readNested, effectiveQueryForSample(sample, extra));
  if (sample.pinned_record_ids === undefined) {
    return { records: queried, missingPinnedCount: 0 };
  }
  const pinnedSet = new Set(sample.pinned_record_ids);
  const records = queried.filter((r) => pinnedSet.has(r.record_id));
  const foundIds = new Set(records.map((r) => r.record_id));
  const missingPinnedCount = Array.from(pinnedSet).filter((id) => !foundIds.has(id)).length;
  return { records, missingPinnedCount };
}

/** What the rules read, out of the Home whose `client` this is: a person's own records for an audit, or the environment a question was done in. */
export async function collectWork(client: ActionClient, caller: ActionCallContext, clientFor: (caller: ActionCallContext) => ActionClient,
  sample: Pick<EvaluationSampleView, "project_id" | "query" | "window" | "expectations">, records: readonly ObservationQueriedRecord[]): Promise<CollectedWork> {
  const evidence = await fetchObservationEvidenceMap(client, caller, records);
  const coverage = await readObservationCoverage(client, caller, sample);
  const totals = await summarizeRunRecords(client, caller, sample, records);
  const retryReceipts = sample.expectations.some(exp => exp.source === "deterministic" && exp.rule.check === "no_self_certifying_success")
    ? await readRetryReceipts(clientFor, caller, records, evidence) : undefined;
  return { records, evidence, coverage, ...(totals ? { totals } : {}), ...(retryReceipts ? { retryReceipts } : {}) };
}

/** What the Assistant's rounds left in the environment of one question. What was set up before it spoke has no round and is left out. */
export async function collectTaskWork(client: ActionClient, caller: ActionCallContext, clientFor: (caller: ActionCallContext) => ActionClient, sample: EvaluationSampleView,
  project_id: string): Promise<CollectedWork> {
  const here = { project_id, query: {}, expectations: sample.expectations };
  const records = await queryAllObservationRecords(client, caller, { project_id });
  return collectWork(client, caller, clientFor, here, records.filter(record => record.work.run_id !== undefined));
}

/** A question nobody answered: every expectation stays open, for that reason and no other. */
function unanswered(sample: EvaluationSampleView): readonly EvaluationExpectationResult[] {
  return sample.expectations.map((item): EvaluationExpectationResult => ({
    expectation_id: item.expectation_id, stage: item.stage, source: item.source, rule_id: item.expectation_id, rule_version: String(sample.version),
    automated_verdict: "unknown", effective_verdict: "unknown", verdict_source: "automated", unknown_reasons: ["not_answered"], rationale: "这道题没有做成", evidence_refs: [],
  }));
}

/** The Assistant does the sample's task in an environment of its own, and the run is scored on what that left behind. */
async function doTask(ctx: RunExecutionContext, startedMs: number): Promise<Executed> {
  const { sample, input, caller } = ctx;
  await assertEvaluationUse(ctx.clientFor(caller), retainActionAuthority(caller, ctx.origin));
  if (!ctx.bench) throw evaluationErrors.bench_unavailable("No environment to do a question in", { key: "workbench.evaluation.error.bench-unavailable" });
  let done: EvaluationBenchResult;
  try {
    done = await ctx.bench.do({ sample, ...(input.model ? { model: input.model } : {}), ...(caller.signal ? { signal: caller.signal } : {}) });
  } catch (error) {
    caller.signal?.throwIfAborted();
    if (!(error instanceof EvaluationBenchFailure)) throw error;
    if (error.reason === "model_unavailable") throw evaluationErrors.model_unavailable("The model gave no answer", { key: "workbench.evaluation.error.model-unavailable" });
    const runView = runViewOf(ctx, "live_model", startedMs, { results: unanswered(sample), unknowns: ["not_answered"], limitations: [], records: [], funnel: funnelOf(undefined), usage: usageOf(undefined, []) });
    return { runView, outcomeCounts: {}, holdRecordIds: [] };
  }
  const answer = { ...done.answer, steps: stepsOf(done.work, sample.task!.capabilities) };
  const scored = await score(ctx, done.work, deriveRunCoverageUnknowns(done.work.coverage, sample, ctx.nowIso()), answer);
  const unknowns = answer.ended === "timed_out" ? [...scored.unknowns, "not_answered" as const] : scored.unknowns;
  const runView = { ...runViewOf(ctx, "live_model", startedMs, { ...scored, unknowns }), answer, model_run_info: { mode: "live" as const, provider: done.model.provider_id, model_id: done.model.model_id,
    ...(done.model.api_format ? { api_format: done.model.api_format } : {}) } };
  return { runView, outcomeCounts: countWorkOutcomes(done.work.records), holdRecordIds: [] };
}

interface Scored {
  readonly results: readonly EvaluationExpectationResult[];
  readonly unknowns: readonly EvaluationUnknownReason[];
  readonly limitations: readonly string[];
  readonly records: readonly ObservationQueriedRecord[];
  readonly funnel: EvaluationRunView["funnel"];
  readonly usage: EvaluationRunView["usage"];
}

async function score(ctx: RunExecutionContext, work: CollectedWork, coverage: ReturnType<typeof deriveRunCoverageUnknowns>, answer?: EvaluationAnswer): Promise<Scored> {
  const { sample, caller } = ctx, { records } = work, funnel = funnelOf(work.totals?.work);
  const limitations = records.length && !funnel.completed && !answer ? [...coverage.limitations, "本次未读到业务主人确认完成的工作。完成数只计有据可查的交付。"] : coverage.limitations;
  // One at a time: each expectation with points is a model call.
  const results: EvaluationExpectationResult[] = [];
  for (const expectation of sample.expectations) {
    results.push(await evaluateExpectation(expectation, {
      records, evidenceByRecord: work.evidence, retryReceipts: work.retryReceipts, funnel, runCoverageUnknowns: coverage.unknownReasons, workMode: sample.work_mode,
      request: sample.task?.turns.join("\n\n") ?? sample.initial_intent, judge: ctx.judge, judgeOptions: ctx.input.judge, ...(answer ? { answer } : {}), caller,
    }));
  }
  return { results, unknowns: coverage.unknownReasons, limitations, records, funnel, usage: usageOf(work.totals?.model, records) };
}

function runViewOf(ctx: RunExecutionContext, executionKind: ExecutionKind, startedMs: number, scored: Scored): EvaluationRunView {
  const { sample, input } = ctx, { results } = scored;
  const failed_stages = [...new Set(results.filter(result => result.automated_verdict === "failed").map(result => result.stage))];
  const unknown_reasons = [...new Set<EvaluationUnknownReason>([...scored.unknowns, ...results.flatMap(result => result.automated_verdict === "unknown" ? result.unknown_reasons : [])])];
  const verdict: EvaluationVerdict = failed_stages.length ? "failed" : unknown_reasons.length || results.some(result => result.automated_verdict === "unknown") ? "unknown" : "passed";
  return {
    run_id: `evalrun-${randomUUID()}`, sample_id: sample.sample_id, sample_version: sample.version, sample_purpose: sample.purpose, work_mode: sample.work_mode, project_id: sample.project_id ?? null,
    execution_kind: executionKind, ...(input.model_run_info ? { model_run_info: input.model_run_info } : {}), ...(input.round_id ? { round_id: input.round_id } : {}),
    automated_verdict: verdict, effective_verdict: verdict, verdict_source: "automated", unknown_reasons, failed_stages, coverage_limitations: scored.limitations,
    observed_conditions: extractObservedConditions(scored.records), funnel: scored.funnel, usage: scored.usage, expectation_results: results, human_reviews: [],
    evaluated_at: ctx.nowIso(), duration_ms: Math.max(0, Date.now() - startedMs),
  };
}

export async function executeSampleEvaluationRun(ctx: RunExecutionContext): Promise<Executed> {
  const { caller, origin, clientFor, sample, input } = ctx, startedMs = Date.now();
  if (sample.awaits) throw evaluationErrors.not_ready("What this question tests is not built yet", { key: "workbench.evaluation.error.not-ready" });
  if (sample.task) return doTask(ctx, startedMs);
  const client = clientFor(caller), executionKind = input.execution_kind ?? "evidence_audit", readNested = retainActionAuthority(caller, origin);
  const { records, replayReceipt, missingPinnedCount } = await collectEvaluationRecords(ctx, client, readNested, executionKind);
  const work = await collectWork(client, readNested, clientFor, sample, records);
  const base = deriveRunCoverageUnknowns(work.coverage, sample, ctx.nowIso());
  let unknownReasons: readonly EvaluationUnknownReason[] = missingPinnedCount > 0 ? [...new Set<EvaluationUnknownReason>([...base.unknownReasons, "evidence_missing"])] : base.unknownReasons;
  const limitations = missingPinnedCount > 0 ? [...base.limitations, `样本固定的 ${missingPinnedCount} 条工作记录在采集层已缺失`] : base.limitations;

  // Only a frozen, fully retained selection proves that a project-wide cleanup affected other records.
  const pinned = sample.pinned_record_ids;
  const retentionGap = (reason: EvaluationUnknownReason) => reason === "coverage_gap_expired" || reason === "coverage_gap_purged";
  if (executionKind !== "isolated_replay" && pinned?.length && missingPinnedCount === 0 && unknownReasons.some(retentionGap)) {
    const hold = await readSampleHold(client, readNested, sample);
    if (hold && !hold.expired) {
      const members = new Set(hold.record_ids), missing = new Set(hold.missing_record_ids);
      if (hold.active_record_count === members.size - missing.size && pinned.every(id => members.has(id) && !missing.has(id))) {
        unknownReasons = unknownReasons.filter(reason => !retentionGap(reason));
      }
    }
  }
  const scored = await score(ctx, work, { unknownReasons, limitations });
  return {
    runView: { ...runViewOf(ctx, executionKind, startedMs, scored), ...(replayReceipt ? { replay: replayReceipt } : {}) },
    outcomeCounts: countWorkOutcomes(records), holdRecordIds: input.hold_records ? records.map(record => record.record_id) : [],
  };
}
