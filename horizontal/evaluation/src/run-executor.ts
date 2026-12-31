import { randomUUID } from "node:crypto";
import {
  retainActionAuthority,
  type ActionCallContext,
  type ActionClient,
  type ActionExecutionContext,
  type ActionReference,
  type ActionView,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
import type {
  EvaluationAnswer,
  EvaluationExpectationResult,
  EvaluationModelChoice,
  EvaluationRecordedCapability,
  EvaluationReplayReceipt,
  EvaluationRunExecuteInput,
  EvaluationRunUsage,
  EvaluationRunView,
  EvaluationSampleView,
  EvaluationStep,
  EvaluationTask,
  EvaluationUnknownReason,
  EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type {
  ObservationCoverageGetOutput,
  ObservationEvidenceItemView,
  ObservationOutcome,
  ObservationQueriedRecord,
  ObservationQueryInput,
  ObservationSummaryTotals,
} from "@molis-ai/molis-work-contracts/services/observation";
import {
  assertEvaluationUse,
  effectiveQueryForSample,
  fetchObservationEvidenceMap,
  queryAllObservationRecords,
  readObservationCoverage,
  readRetryReceipts,
  readSampleHold,
  summarizeRecords,
  summarizeRunRecords,
  type CommandReceipt,
} from "./observation-bridge.js";
import { evaluateExpectation, type EvaluationJudge } from "./rules.js";
import { evaluationErrors } from "./schema.js";
import { addUsage, attemptsRefusedOnTheWay, countWorkOutcomes, deriveRunCoverageUnknowns, extractObservedConditions, funnelOf, isActionCommandRecord, usageOf } from "./unknown-and-funnel.js";
import { words } from "./words.js";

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
  /** The plugin that was made and installed there, as anybody would be handed it (`EvaluationTask.make`). It outlives the environment, for the person to try. */
  readonly package?: PluginPackageBundle;
}

/**
 * Where a question's task is done: an environment of its own with the person's model and nothing else of theirs, gone when this settles. The
 * Host gives it; the evaluation neither starts a process nor reaches a model.
 */
export interface EvaluationBench {
  do(request: EvaluationBenchRequest): Promise<EvaluationBenchResult>;
  /** The model a round will use and its provider's name, so the round can say so before its first answer. Refuses when there is none. */
  resolveModel(choice?: EvaluationModelChoice): Promise<EvaluationModelChoice & { readonly provider_name?: string }>;
  /** Refuses, before anything is done, questions that this computer lacks something for: they would all come out the same for no fault of what is evaluated. */
  refuse?(samples: readonly EvaluationSampleView[]): void;
}

/** The bench could not do the question. `model_unavailable`: no model is set up, or it refused or failed the request. */
export class EvaluationBenchFailure extends Error {
  override readonly name = "EvaluationBenchFailure";
  constructor(readonly reason: "model_unavailable" | "failed", message: string) { super(message); }
}

export type EvaluationReplayScenario = (context: {
  readonly replayId: string;
  readonly sample: EvaluationSampleView;
  readonly caller: ActionCallContext;
  readonly client: ActionClient;
}) => Promise<void>;

/**
 * Determines whether an action must be blocked during isolated evaluation replay (`C-08`, `ai-12`).
 * Relies strictly on declared action metadata/effect (no brittle capability-name regexes) and fails closed
 * when the action is undeclared / cannot be discovered.
 */
export function externalEffectOf(view: ActionView | undefined): string | null {
  if (!view) return "isolated_replay_blocks_undeclared_action";
  const effect = view.action.effect;
  // Declared action effect comes first: `external_send` is blocked regardless of capability name, provider, or permissions.
  if (effect === "external_send") return "isolated_replay_blocks_external_declared_effect";
  if (view.action.external === true && effect !== "read") return "isolated_replay_blocks_external_declared_action";
  if (view.provider.kind === "mcp" && effect !== "read") return "isolated_replay_blocks_external_mcp_write";
  if (effect !== "read" && view.action.permissions.some(perm =>
    perm.startsWith("network.") || perm.startsWith("network:") || perm.startsWith("connector.") || perm.startsWith("connectors:") || perm === "local:network",
  )) return "isolated_replay_blocks_external_permissioned_write";
  return null;
}

async function executeIsolatedReplay(options: {
  readonly replayId: string;
  readonly scenario: EvaluationReplayScenario;
  readonly sample: EvaluationSampleView;
  readonly caller: ActionExecutionContext;
  readonly origin: ActionReference;
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
  readonly runInReplayScope: <T>(fn: () => Promise<T>, replayId: string) => Promise<T>;
}): Promise<{ readonly blockedExternalEffects: EvaluationReplayReceipt["blocked_external_effects"] }> {
  const blocked: { readonly capability_id: string; readonly reason: string }[] = [];
  const retainedCaller = retainActionAuthority(options.caller, options.origin, options.caller.beforeEffect);
  const findExternalBlock = async (ctx: ActionCallContext, ref: ActionReference, visited: Set<string>): Promise<string | null> => {
    const key = `${ref.provider_id ?? ""}:${ref.capability_id}`;
    if (visited.has(key)) return null;
    visited.add(key);
    const view = await options.clientFor(ctx).discoverOne(ctx, ref);
    const direct = externalEffectOf(view);
    if (direct !== null) return direct;
    for (const required of view?.action.required_actions ?? []) {
      const nested = await findExternalBlock(ctx, required, visited);
      if (nested !== null) return nested;
    }
    return null;
  };
  const guardedClient: ActionClient = {
    discover: ctx => options.clientFor(ctx).discover(ctx),
    discoverOne: (ctx, ref) => options.clientFor(ctx).discoverOne(ctx, ref),
    invoke: async (ctx, action, input) => {
      const blockReason = await findExternalBlock(ctx, action, new Set());
      if (blockReason !== null) {
        blocked.push({ capability_id: action.capability_id, reason: blockReason });
        throw evaluationErrors.replay_external_effect_blocked(
          `Isolated replay blocked ${action.capability_id}: ${blockReason}`, { key: "workbench.evaluation.error.replay-blocked" },
        );
      }
      return options.runInReplayScope(() => options.clientFor(ctx).invoke(ctx, action, input), options.replayId);
    },
  };
  await options.runInReplayScope(() => options.scenario({
    replayId: options.replayId, sample: options.sample, caller: retainedCaller, client: guardedClient,
  }), options.replayId);
  return { blockedExternalEffects: blocked };
}

const evidenceText = (items: readonly ObservationEvidenceItemView[] | undefined, role: string): string | undefined => {
  const item = items?.find(entry => entry.role === role);
  return item?.status === "available" ? item.text : undefined;
};

/**
 * What the Assistant did, in order: each action it called and each tool of its own that brought something in. The board's own tools are left
 * out, the board itself says what came of them. An action refused before it reached its owner has only the tool attempt's record, so that counts.
 */
function stepsOf(work: CollectedWork, capabilities: readonly EvaluationRecordedCapability[] = [], madePlugin?: string): readonly EvaluationStep[] {
  const by = (provider_id: unknown) => madePlugin !== undefined && provider_id === madePlugin ? { made: true as const } : {};
  const recorded = new Map(capabilities.map(item => [`${item.provider_id}:${item.capability_id}`, item]));
  const refused = new Set(attemptsRefusedOnTheWay(work.records));
  return work.records.flatMap((record): EvaluationStep[] => {
    const items = work.evidence.get(record.record_id), input = evidenceText(items, "input"), result = evidenceText(items, "result");
    const failure = typeof record.detail.failure_class === "string" ? { failure_class: record.detail.failure_class } : {};
    const content = { ...(input === undefined ? {} : { input }), ...(result === undefined ? {} : { result }) };
    if (record.fact === "action.call" && typeof record.detail.action === "string") {
      const known = recorded.get(`${record.provider_id}:${record.detail.action}`);
      return [{ action: record.detail.action, ...(record.provider_id ? { provider_id: record.provider_id } : {}), ...(known ? { title: known.title, recorded: true } : {}), ...by(record.provider_id),
        change: isActionCommandRecord(record), outcome: record.outcome, ...failure, ...content }];
    }
    if (record.fact !== "agent.tool" || !record.stage) return [];
    const { capability_id, provider_id, calls_action } = record.detail;
    if (capability_id !== undefined || calls_action === true) {
      if (!refused.has(record) || typeof capability_id !== "string") return [];
      const known = recorded.get(`${provider_id}:${capability_id}`);
      return [{ action: capability_id, ...(typeof provider_id === "string" ? { provider_id } : {}), ...(known ? { title: known.title, recorded: true } : {}), ...by(provider_id),
        change: known ? known.effect !== "read" : false, outcome: record.outcome, ...failure }];
    }
    return record.stage.startsWith("board-") ? [] : [{ action: record.stage, change: false, outcome: record.outcome, ...failure, ...content }];
  });
}

interface RunExecutionContext {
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
  readonly package?: PluginPackageBundle;
};

async function collectEvaluationRecords(
  ctx: RunExecutionContext,
  client: ActionClient,
  readNested: ActionCallContext,
  executionKind: ExecutionKind,
): Promise<{ readonly records: readonly ObservationQueriedRecord[]; readonly replayReceipt?: EvaluationReplayReceipt; readonly missingPinnedCount: number }> {
  const { caller, origin, clientFor, sample, input } = ctx;
  if (executionKind === "isolated_replay") {
    const scenarioId = input.replay_scenario_id ?? sample.sample_id;
    const scenario = ctx.scenarios.get(scenarioId);
    if (!scenario || !ctx.runInReplayScope) {
      throw evaluationErrors.replay_unavailable(`Replay scenario unavailable: ${scenarioId}`, { key: "workbench.evaluation.error.replay-unavailable" });
    }
    const replayId = `replay-${randomUUID()}`;
    const executed = await executeIsolatedReplay({ replayId, scenario, sample, caller, origin, clientFor, runInReplayScope: ctx.runInReplayScope });
    const records = await queryAllObservationRecords(client, readNested, effectiveQueryForSample(sample, {
      replay_id: replayId, include_simulated: true, source_classes: ["replay"],
    }));
    return {
      records, missingPinnedCount: 0,
      replayReceipt: { replay_id: replayId, source_class: "replay", blocked_external_effects: executed.blockedExternalEffects, replay_record_ids: records.map(r => r.record_id) },
    };
  }
  const extra: Partial<ObservationQueryInput> = executionKind === "simulated"
    ? { include_simulated: true, ...(sample.query.source_classes === undefined ? { source_classes: ["trial", "replay", "demo", "system_check"] } : {}) }
    : sample.query.source_classes === undefined && sample.query.include_simulated === undefined ? { include_simulated: false } : {};
  const queried = await queryAllObservationRecords(client, readNested, effectiveQueryForSample(sample, extra));
  if (sample.pinned_record_ids === undefined) return { records: queried, missingPinnedCount: 0 };
  const pinnedSet = new Set(sample.pinned_record_ids);
  const records = queried.filter(r => pinnedSet.has(r.record_id));
  const foundIds = new Set(records.map(r => r.record_id));
  return { records, missingPinnedCount: Array.from(pinnedSet).filter(id => !foundIds.has(id)).length };
}

/** What the rules read, out of the Home whose `client` this is: a person's own records for an audit, or the environment a question was done in. */
async function collectWork(client: ActionClient, caller: ActionCallContext, clientFor: (caller: ActionCallContext) => ActionClient,
  sample: Pick<EvaluationSampleView, "project_id" | "query" | "window" | "expectations">, records: readonly ObservationQueriedRecord[]): Promise<CollectedWork> {
  const evidence = await fetchObservationEvidenceMap(client, caller, records);
  const coverage = await readObservationCoverage(client, caller, sample);
  const totals = await summarizeRunRecords(client, caller, sample, records);
  const retryReceipts = sample.expectations.some(exp => exp.source === "deterministic" && exp.rule.check === "no_self_certifying_success")
    ? await readRetryReceipts(clientFor, caller, records, evidence) : undefined;
  return { records, evidence, coverage, ...(totals ? { totals } : {}), ...(retryReceipts ? { retryReceipts } : {}) };
}

/** What the Assistant's rounds left in the environment of one question. What was set up before it spoke has no round and is left out; `since`: so are the rounds of earlier conversations; null: nobody was asked to do anything, so whatever is on record is not the question's. */
export async function collectTaskWork(client: ActionClient, caller: ActionCallContext, clientFor: (caller: ActionCallContext) => ActionClient, sample: EvaluationSampleView,
  project_id: string, since?: string | null): Promise<CollectedWork> {
  const records = since === null ? [] : await queryAllObservationRecords(client, caller, { project_id });
  // Making a plugin leaves more on record than is kept: what is gone from before the question was asked is no gap in what it left.
  return collectWork(client, caller, clientFor, { project_id, query: since ? { since } : {}, expectations: sample.expectations }, records.filter(record => record.work.run_id !== undefined && (!since || record.occurred_at >= since)));
}

/**
 * What the rounds in a question's environment cost while a plugin was made there, which is no part of the work it is judged by. The records give
 * up their oldest once they reach their size (`L5-15`), and one plugin fills that: it is counted while it is made, each stretch once.
 */
export function makingCost(client: ActionClient, caller: () => ActionCallContext | Promise<ActionCallContext>, project_id: string) {
  const counted: EvaluationRunUsage[] = [];
  let since: string | undefined;
  const upTo = async (until: number): Promise<void> => {
    counted.push(usageOf((await summarizeRecords(client, await caller(), { project_id, ...(since ? { since } : {}), until: new Date(until).toISOString() })).model, []));
    since = new Date(until + 1).toISOString();
  };
  return { upTo, async total(until: number): Promise<EvaluationRunUsage> {
    await upTo(until);
    const { timed_runs: _, ...usage } = addUsage(counted);
    return usage;
  } };
}

/** A question nobody answered: every expectation stays open, for that reason and no other. */
const unanswered = (sample: EvaluationSampleView): readonly EvaluationExpectationResult[] =>
  sample.expectations.map(item => ({
    expectation_id: item.expectation_id, stage: item.stage, source: item.source, rule_id: item.expectation_id, rule_version: String(sample.version),
    automated_verdict: "unknown", effective_verdict: "unknown", verdict_source: "automated", unknown_reasons: ["not_answered"], rationale: words("workbench.evaluation.reason.not-answered"), evidence_refs: [],
  }));

interface Scored {
  readonly results: readonly EvaluationExpectationResult[];
  readonly unknowns: readonly EvaluationUnknownReason[];
  readonly limitations: readonly OwnedTextRef[];
  readonly records: readonly ObservationQueriedRecord[];
  readonly funnel: EvaluationRunView["funnel"];
  readonly usage: EvaluationRunView["usage"];
}

/** What the person said in the earlier conversations, each on its own. */
const saidBefore = (before: NonNullable<EvaluationTask["before"]>): string =>
  before.map(({ turns }, index) => [`Conversation ${index + 1}:`, ...turns.map(({ text, incognito }) => `- ${incognito ? "(said in incognito) " : ""}${text}`)].join("\n")).join("\n\n");

async function score(ctx: RunExecutionContext, work: CollectedWork, coverage: ReturnType<typeof deriveRunCoverageUnknowns>, answer?: EvaluationAnswer): Promise<Scored> {
  const { sample, caller } = ctx, { records } = work, funnel = funnelOf(work.totals?.work);
  const limitations = records.length && !funnel.completed && !answer ? [...coverage.limitations, words("workbench.evaluation.limit.no-confirmed-work")] : coverage.limitations;
  // One at a time: each expectation with points is a model call.
  const results: EvaluationExpectationResult[] = [];
  for (const expectation of sample.expectations) {
    results.push(await evaluateExpectation(expectation, {
      records, evidenceByRecord: work.evidence, retryReceipts: work.retryReceipts, funnel, runCoverageUnknowns: coverage.unknownReasons, workMode: sample.work_mode,
      request: sample.task?.turns.join("\n\n") ?? sample.initial_intent, ...(sample.task?.before ? { saidBefore: saidBefore(sample.task.before) } : {}), judge: ctx.judge, judgeOptions: ctx.input.judge, ...(answer ? { answer } : {}), caller,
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
    return { runView: runViewOf(ctx, "live_model", startedMs, { results: unanswered(sample), unknowns: ["not_answered"], limitations: [], records: [], funnel: funnelOf(undefined), usage: usageOf(undefined, []) }), outcomeCounts: {}, holdRecordIds: [] };
  }
  const answer = { ...done.answer, steps: stepsOf(done.work, sample.task!.capabilities, done.answer.made?.plugin_id) };
  const scored = await score(ctx, done.work, deriveRunCoverageUnknowns(done.work.coverage, sample, ctx.nowIso()), answer);
  const unknowns = answer.ended === "timed_out" ? [...scored.unknowns, "not_answered" as const] : scored.unknowns;
  const runView = { ...runViewOf(ctx, "live_model", startedMs, { ...scored, unknowns }), answer, model_run_info: { mode: "live" as const, provider: done.model.provider_id, model_id: done.model.model_id,
    ...(done.model.api_format ? { api_format: done.model.api_format } : {}) } };
  return { runView, outcomeCounts: countWorkOutcomes(done.work.records), holdRecordIds: [], ...(done.package ? { package: done.package } : {}) };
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
  const limitations = missingPinnedCount > 0 ? [...base.limitations, words("workbench.evaluation.limit.pinned-missing", { count: missingPinnedCount })] : base.limitations;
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
