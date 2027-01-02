import { randomUUID } from "node:crypto";
import {
  retainActionAuthority,
  type ActionCallContext,
  type ActionClient,
  type ActionDefinition,
  type ActionExecutionContext,
  type ActionHandlerBinding,
  type ActionProviderRegistration,
  type ActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { assertDirectLocalPerson, createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import {
  EVALUATION_PROVIDER_ID,
  evaluationActions,
  type EvaluationExperimentDecideInput,
  type EvaluationExperimentListOutput,
  type EvaluationExperimentRecordInput,
  type EvaluationExperimentView,
  type EvaluationHumanReview,
  type EvaluationMetricsSummary,
  type EvaluationReviewRecordInput,
  type EvaluationReviewRecordOutput,
  type EvaluationRoundDetail,
  type EvaluationRoundListOutput,
  type EvaluationRunComparison,
  type EvaluationRunExecuteInput,
  type EvaluationRunListOutput,
  type EvaluationRunView,
  type EvaluationSampleDraft,
  type EvaluationSampleInput,
  type EvaluationSampleListOutput,
  type EvaluationSamplePutOutput,
  type EvaluationSampleRemoveInput,
  type EvaluationSampleRemoveOutput,
  type EvaluationSampleView,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { OBSERVATION_SERVICE_PREFIXES } from "@molis-ai/molis-work-contracts/services/observation";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { forgetHomeProject } from "@molis-ai/molis-work-storage";
import { EVALUATION_BANK, EVALUATION_BANK_EXPECTATION_TEXTS, EVALUATION_BANK_TITLES } from "./bank/index.js";
import { compareEvaluationRuns, scoreExperiment, summarizeEvaluationMetrics } from "./comparison-and-metrics.js";
import {
  assertEvaluationUse,
  commitEvaluationSampleHold,
  draftSample,
  readSampleHold,
  releaseEvaluationSampleHolds,
  resolveSampleHoldRecordIds,
  sampleHoldTarget,
  summarizeRunEvidence,
} from "./observation-bridge.js";
import { EvaluationRounds } from "./rounds.js";
import { isPluginDeliveryRole, type EvaluationJudge } from "./rules.js";
import { executeSampleEvaluationRun, type EvaluationBench, type EvaluationReplayScenario } from "./run-executor.js";
import { EVALUATION_HOME_TABLES, evaluationErrors } from "./schema.js";
import { EvaluationStore, normalizeMetricsWindow, redactSampleSecrets } from "./store.js";
import { workModeExpectsReply } from "./unknown-and-funnel.js";

export interface EvaluationServiceOptions {
  readonly home: string;
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
  readonly runInReplayScope?: <T>(fn: () => Promise<T>, replayId: string) => Promise<T>;
  readonly now?: () => Date;
  /** The Home's judging model as it is set now; undefined when there is none. */
  readonly judge?: () => EvaluationJudge | undefined;
  /** Where the Assistant does a question's task. Without it only samples about existing records can be run. */
  readonly bench?: () => EvaluationBench | undefined;
  /** The local person as a round acts for them once the call that started it is over; `signal` ends with the round. */
  readonly person?: (signal: AbortSignal) => Promise<ActionCallContext>;
  readonly platformVersion?: string;
  /** A round got further, or ended. */
  readonly onRoundChanged?: () => void;
}

function assertPersonCaller(caller: ActionCallContext): void {
  assertDirectLocalPerson(caller, () => evaluationErrors.forbidden("Evaluation requires the direct user", { key: "workbench.evaluation.error.person-only" }));
}

/** A write: the person, still present, and asked again right before any DB write or child-process launch (`C-09`). */
async function confirmCaller(caller: ActionExecutionContext): Promise<void> {
  caller.signal?.throwIfAborted();
  await caller.beforeEffect();
  caller.signal?.throwIfAborted();
}

function originOf(caller: ActionCallContext, fallback: ActionDefinition): ActionReference {
  const exec = caller as Partial<ActionExecutionContext>;
  return exec.current_action ?? { capability_id: fallback.capability_id, provider_id: EVALUATION_PROVIDER_ID };
}

function validateWindow(window: EvaluationSampleInput["window"]): void {
  if (!window) return;
  const keys = {
    since: "workbench.evaluation.error.start-invalid",
    until: "workbench.evaluation.error.end-invalid",
    observation_cutoff_at: "workbench.evaluation.error.cutoff-invalid",
  } as const;
  for (const [label, raw] of [["since", window.since], ["until", window.until], ["observation_cutoff_at", window.observation_cutoff_at]] as const) {
    if (raw !== undefined && Number.isNaN(Date.parse(raw))) {
      throw evaluationErrors.invalid(`Invalid sample timestamp: ${label}`, { key: keys[label], args: { value: raw } });
    }
  }
  if (window.since && window.until && Date.parse(window.since) > Date.parse(window.until)) {
    throw evaluationErrors.invalid("Sample window starts after its end", { key: "workbench.observation.error.time-order" });
  }
}

function validateDeliverySources(input: EvaluationSampleInput): void {
  const platformPrefixes = Object.values(OBSERVATION_SERVICE_PREFIXES);
  const ids = new Set<string>();
  for (const exp of input.expectations) {
    if (ids.has(exp.expectation_id)) throw evaluationErrors.invalid("Duplicate expectation ID in sample", { key: "workbench.evaluation.error.duplicate-expectation" });
    ids.add(exp.expectation_id);
    if (exp.stage !== "delivery") continue;
    let facts: readonly string[], role: string | undefined, requiresReply = false;
    if (exp.source === "evaluator" && exp.rule.evidence_source) {
      facts = [exp.rule.evidence_source.fact];
      role = exp.rule.evidence_source.role;
      requiresReply = exp.rule.required_facts?.includes("agent.reply") ?? false;
    } else if (exp.source === "deterministic" && exp.rule.check === "evidence_text") {
      facts = exp.rule.facts ?? (exp.rule.fact ? [exp.rule.fact] : []);
      role = exp.rule.evidence_role;
      requiresReply = facts.includes("agent.reply") || (!facts.length && (workModeExpectsReply(input.work_mode) || input.query.fact === "agent.reply"));
    } else continue;
    if (!facts.length && input.query.fact) facts = [input.query.fact];
    const judgesReply = requiresReply || facts.some(fact => platformPrefixes.some(prefix => fact.startsWith(prefix + ".")));
    if (judgesReply && ((role !== undefined && role !== "reply") || facts.some(fact => fact !== "agent.reply"))) {
      throw evaluationErrors.invalid("Model delivery requires agent.reply evidence with the reply role", { key: "workbench.evaluation.error.reply-required" });
    }
    if (!judgesReply && role !== undefined && !isPluginDeliveryRole(role) && !(facts.length === 0 && input.work_mode === "mixed" && role === "reply")) {
      throw evaluationErrors.invalid("Plugin delivery requires output or body evidence", { key: "workbench.evaluation.error.output-required" });
    }
  }
}

const left = (unreadable: number) => unreadable ? { unreadable_rows: unreadable } : {};

async function commitWithHold<T>(
  clientFor: (caller: ActionCallContext) => ActionClient,
  caller: ActionExecutionContext,
  origin: ActionReference,
  sample: EvaluationSampleInput,
  ids: readonly string[],
  commit: (hold: { holdId: string | null; heldCount: number }) => T,
): Promise<T> {
  const client = clientFor(caller);
  const previous = ids.length ? await readSampleHold(client, retainActionAuthority(caller, origin), sample) : undefined;
  await confirmCaller(caller);
  if (!ids.length) return commit({ holdId: null, heldCount: 0 });
  const target = sampleHoldTarget(sample.sample_id, sample.version);
  const nested = retainActionAuthority(caller, origin, caller.beforeEffect);
  const details = { project_id: sample.project_id, expires_at: sample.hold_expires_at, note: `Evaluation sample hold: ${sample.title}` };
  let written = false, heldCount = 0;
  try {
    for (let offset = 0; offset < ids.length; offset += 500) {
      const hold = await commitEvaluationSampleHold(client, nested, target, details, ids.slice(offset, offset + 500), true);
      written = true;
      heldCount = hold.active_record_count;
    }
    await confirmCaller(caller);
    return commit({ holdId: target.hold_id, heldCount });
  } catch (error) {
    if (!written) throw error;
    // Keep the caller's live authority/permission validators (QRF-02: a revoked caller must NOT mutate holds during
    // cleanup; the hold is recovered later once authority returns via samples.remove), while stripping only the
    // aborted outer signal and execution-scoped `assert_authority_current` closure so pure AbortSignal cancellation
    // rolls back cleanly and never hides `error`.
    const cleanup: ActionCallContext = {
      actor_id: caller.actor_id, audience: caller.audience, principal: caller.principal, project_id: caller.project_id, permissions: caller.permissions,
      ...(caller.locale !== undefined ? { locale: caller.locale } : {}),
      ...(caller.validate_authority ? { validate_authority: caller.validate_authority } : {}),
      ...(caller.validate_permissions ? { validate_permissions: caller.validate_permissions } : {}),
    };
    try {
      if (previous && previous.record_ids.length > 0) {
        const { note, expires_at, record_ids } = previous;
        for (let offset = 0; offset < record_ids.length; offset += 500) {
          await commitEvaluationSampleHold(client, cleanup, target, { note, project_id: sample.project_id, expires_at }, record_ids.slice(offset, offset + 500), offset > 0);
        }
      } else await releaseEvaluationSampleHolds(client, cleanup, [target]);
    } catch {
      // Keep the original refusal/cancellation error when the host itself is already closed.
    }
    throw error;
  }
}

export class EvaluationService {
  private readonly store: EvaluationStore;
  private readonly collectingRuns = new Set<EvaluationSampleView>();
  private readonly sampleWrites = createKeyedQueue();
  private readonly scenarios = new Map<string, EvaluationReplayScenario>();
  private readonly rounds: EvaluationRounds;

  constructor(private readonly options: EvaluationServiceOptions) {
    this.store = new EvaluationStore(options.home);
    this.rounds = new EvaluationRounds({
      store: this.store, bank: EVALUATION_BANK, titles: EVALUATION_BANK_TITLES, expectationTexts: EVALUATION_BANK_EXPECTATION_TEXTS, bench: () => options.bench?.(),
      nowIso: () => this.nowIso(), platformVersion: () => options.platformVersion ?? "unknown",
      doQuestion: async (input, signal) => {
        if (!options.person) throw evaluationErrors.bench_unavailable("No one to do a round for", { key: "workbench.evaluation.error.bench-unavailable" });
        const caller = await options.person(signal);
        return await options.clientFor(caller).invoke(caller, evaluationActions.runsExecute, input) as EvaluationRunView;
      },
      changed: options.onRoundChanged,
    });
  }

  registerReplayScenario(id: string, scenario: EvaluationReplayScenario): () => void {
    this.scenarios.set(id, scenario);
    return () => { if (this.scenarios.get(id) === scenario) this.scenarios.delete(id); };
  }

  private nowIso(): string { return (this.options.now ? this.options.now() : new Date()).toISOString(); }

  /** A sample can be deleted while a replay is collecting evidence. Serialize only its final writes. */
  private writeSample<T>(id: string, operation: () => Promise<T>): Promise<T> { return this.sampleWrites.run(id, operation); }

  async putSample(caller: ActionExecutionContext, input: EvaluationSampleInput): Promise<EvaluationSamplePutOutput> {
    assertPersonCaller(caller);
    validateWindow(input.window);
    validateDeliverySources(input);
    caller.signal?.throwIfAborted();
    const sanitized = redactSampleSecrets(input);
    this.store.assertSampleImmutable(sanitized);
    const origin = originOf(caller, evaluationActions.samplesPut);
    const ids = sanitized.hold_records ? await resolveSampleHoldRecordIds(this.options.clientFor(caller), retainActionAuthority(caller, origin), sanitized) : [];
    return this.writeSample(sanitized.sample_id, () => {
      this.store.assertSampleImmutable(sanitized);
      return commitWithHold(this.options.clientFor, caller, origin, sanitized, ids, hold => this.store.putSample(sanitized, hold, this.nowIso()));
    });
  }

  async removeSample(caller: ActionExecutionContext, input: EvaluationSampleRemoveInput): Promise<EvaluationSampleRemoveOutput> {
    assertPersonCaller(caller);
    return this.writeSample(input.sample_id, () => this.removeSampleVersions(caller, input));
  }

  private async removeSampleVersions(caller: ActionExecutionContext, input: EvaluationSampleRemoveInput): Promise<EvaluationSampleRemoveOutput> {
    caller.signal?.throwIfAborted();
    const pending = this.store.inspectSampleRemoval(input.sample_id, input.version);
    await caller.beforeEffect();
    caller.signal?.throwIfAborted();
    const releasedHoldIds = input.release_holds !== false
      ? await releaseEvaluationSampleHolds(this.options.clientFor(caller), retainActionAuthority(caller, originOf(caller, evaluationActions.samplesRemove), caller.beforeEffect), pending.targets, input)
      : [];
    // The first beforeEffect is the commit point for release + delete. Rechecking after the release would strand the
    // sample without its hold if the caller cancelled in between; a cancelled call therefore stops before either write.
    if (pending.versions.length || input.delete_runs) {
      this.store.removeSample(input.sample_id, input.version, input.delete_runs);
      for (const sample of this.collectingRuns) {
        if (sample.sample_id === input.sample_id && pending.versions.includes(sample.version)) this.collectingRuns.delete(sample);
      }
    }
    return { removed_versions: pending.versions, released_hold_ids: releasedHoldIds };
  }

  async executeRun(caller: ActionExecutionContext, input: EvaluationRunExecuteInput): Promise<EvaluationRunView> {
    assertPersonCaller(caller);
    caller.signal?.throwIfAborted();
    const sample = this.store.getSample(input.sample_id, input.sample_version);
    if (!sample) {
      throw evaluationErrors.not_found("Evaluation sample not found", input.sample_version !== undefined
        ? { key: "workbench.evaluation.error.version-missing", args: { version: input.sample_version } }
        : { key: "workbench.evaluation.error.sample-missing" });
    }
    validateDeliverySources(sample);
    this.collectingRuns.add(sample);
    try { return await this.evaluateAndCommit(caller, input, sample); }
    finally { this.collectingRuns.delete(sample); }
  }

  private async evaluateAndCommit(caller: ActionExecutionContext, input: EvaluationRunExecuteInput, sample: EvaluationSampleView): Promise<EvaluationRunView> {
    const origin = originOf(caller, evaluationActions.runsExecute);
    const { runView, outcomeCounts, holdRecordIds, package: bundle } = await executeSampleEvaluationRun({
      caller, origin, clientFor: this.options.clientFor, sample, input, scenarios: this.scenarios,
      runInReplayScope: this.options.runInReplayScope, nowIso: () => this.nowIso(), judge: this.options.judge?.(), bench: this.options.bench?.(),
    });
    return this.writeSample(sample.sample_id, async () => {
      const checkSample = () => {
        const current = this.store.getSample(sample.sample_id, sample.version);
        if (!this.collectingRuns.has(sample) || current?.frozen_digest !== sample.frozen_digest || current.created_at !== sample.created_at) {
          throw evaluationErrors.not_found("Sample removed or replaced during evaluation", { key: "workbench.evaluation.error.sample-changed" });
        }
      };
      checkSample();
      return commitWithHold(this.options.clientFor, caller, origin, sample, holdRecordIds, hold => {
        checkSample();
        this.store.insertRun(runView, outcomeCounts, hold, bundle);
        return runView;
      });
    });
  }

  async recordReview(caller: ActionExecutionContext, input: EvaluationReviewRecordInput): Promise<EvaluationReviewRecordOutput> {
    assertPersonCaller(caller);
    await confirmCaller(caller);
    const review: EvaluationHumanReview = {
      review_id: `evalrev-${randomUUID()}`, run_id: input.run_id, expectation_id: input.expectation_id ?? null, reviewer_actor_id: caller.actor_id,
      verdict: input.verdict, ...(input.stage ? { stage: input.stage } : {}), rationale: input.rationale ?? "", cited_record_ids: input.cited_record_ids ?? [], created_at: this.nowIso(),
    };
    return { review, run: this.store.appendReview(review) };
  }

  /** Scored once, from what the runs hold now: later clean-up or a new judge does not change what this change was decided on. */
  async recordExperiment(caller: ActionExecutionContext, input: EvaluationExperimentRecordInput): Promise<EvaluationExperimentView> {
    assertPersonCaller(caller);
    const baseline_run_ids = [...new Set(input.baseline_run_ids)], candidate_run_ids = [...new Set(input.candidate_run_ids)];
    const score = scoreExperiment(this.store.getRuns(baseline_run_ids), this.store.getRuns(candidate_run_ids));
    await confirmCaller(caller);
    const view: EvaluationExperimentView = {
      experiment_id: `evalexp-${randomUUID()}`, title: input.title, hypothesis: input.hypothesis, changes: input.changes, project_id: input.project_id ?? null,
      baseline_run_ids, candidate_run_ids, ...score, decision: "undecided", created_at: this.nowIso(),
    };
    this.store.putExperiment(view);
    return view;
  }

  async decideExperiment(caller: ActionExecutionContext, input: EvaluationExperimentDecideInput): Promise<EvaluationExperimentView> {
    assertPersonCaller(caller);
    if (input.decision === "kept" && !input.note && !this.store.getExperiment(input.experiment_id).gate.admitted) {
      throw evaluationErrors.experiment_note_required("Keeping a change the gate did not admit needs a note", { key: "workbench.evaluation.error.note-required" });
    }
    await confirmCaller(caller);
    const { decision_note: _, ...held } = this.store.getExperiment(input.experiment_id);
    const view: EvaluationExperimentView = { ...held, decision: input.decision, decided_at: this.nowIso(), ...(input.note ? { decision_note: input.note } : {}) };
    this.store.putExperiment(view);
    return view;
  }

  actions(): { readonly definitions: readonly ActionDefinition[]; readonly handlers: readonly ActionHandlerBinding[] } {
    const writing = async <T>(caller: ActionExecutionContext, act: () => Promise<T>): Promise<T> => {
      assertPersonCaller(caller);
      await confirmCaller(caller);
      return act();
    };
    const needRun = (runId: string, message: string, key: "workbench.evaluation.error.run-missing" | "workbench.evaluation.error.baseline-missing" | "workbench.evaluation.error.candidate-missing") => {
      const run = this.store.getRun(runId);
      if (!run) throw evaluationErrors.not_found(message, { key });
      return run;
    };
    const bound = [
      defineAction(evaluationActions.samplesPut, (caller, input) => this.putSample(caller, input)),
      defineAction(evaluationActions.samplesList, (caller, input): EvaluationSampleListOutput => {
        assertPersonCaller(caller);
        const { items, unreadable } = this.store.listSamples(input);
        return { samples: items, ...(input.with_results ? { results: this.store.lastResults(items) } : {}), ...left(unreadable) };
      }),
      defineAction(evaluationActions.samplesRemove, (caller, input) => this.removeSample(caller, input)),
      defineAction(evaluationActions.runsExecute, (caller, input) => this.executeRun(caller, input)),
      defineAction(evaluationActions.runsGet, (caller, input): EvaluationRunView => {
        assertPersonCaller(caller);
        return needRun(input.run_id, `Evaluation run not found: ${input.run_id}`, "workbench.evaluation.error.run-missing");
      }),
      defineAction(evaluationActions.runsPackage, (caller, input) => {
        assertPersonCaller(caller);
        const bundle = this.store.packageOf(input.run_id);
        if (!bundle) throw evaluationErrors.not_found(`No plugin is kept with this run: ${input.run_id}`, { key: "workbench.evaluation.error.package-missing" });
        return { bundle };
      }),
      defineAction(evaluationActions.runsList, (caller, input): EvaluationRunListOutput => {
        assertPersonCaller(caller);
        const page = this.store.listRuns(caller.actor_id, input);
        return { runs: page.items, next_cursor: page.next_cursor, ...left(page.unreadable) };
      }),
      defineAction(evaluationActions.runsCompare, (caller, input): EvaluationRunComparison => {
        assertPersonCaller(caller);
        return compareEvaluationRuns(
          needRun(input.baseline_run_id, `Baseline run not found: ${input.baseline_run_id}`, "workbench.evaluation.error.baseline-missing"),
          needRun(input.candidate_run_id, `Candidate run not found: ${input.candidate_run_id}`, "workbench.evaluation.error.candidate-missing"),
        );
      }),
      defineAction(evaluationActions.reviewsRecord, (caller, input) => this.recordReview(caller, input)),
      defineAction(evaluationActions.metricsSummarize, async (caller, input): Promise<EvaluationMetricsSummary> => {
        assertPersonCaller(caller);
        const normalized = normalizeMetricsWindow(input);
        const { runs, sampleCount, unreadable } = this.store.queryRunsForMetrics(normalized);
        const evidence = await summarizeRunEvidence(this.options.clientFor(caller), retainActionAuthority(caller, originOf(caller, evaluationActions.metricsSummarize)), runs.flatMap(run => run.view.answer ? [] : [run.view]));
        return { ...summarizeEvaluationMetrics(normalized, runs, sampleCount, evidence), ...left(unreadable) };
      }),
      defineAction(evaluationActions.experimentsRecord, (caller, input) => this.recordExperiment(caller, input)),
      defineAction(evaluationActions.experimentsDecide, (caller, input) => this.decideExperiment(caller, input)),
      defineAction(evaluationActions.experimentsList, (caller, input): EvaluationExperimentListOutput => {
        assertPersonCaller(caller);
        const page = this.store.listExperiments(caller.actor_id, input);
        return { experiments: page.items, next_cursor: page.next_cursor, ...left(page.unreadable) };
      }),
      defineAction(evaluationActions.roundsStart, (caller, input) => writing(caller, async () => {
        await assertEvaluationUse(this.options.clientFor(caller), retainActionAuthority(caller, originOf(caller, evaluationActions.roundsStart)));
        await confirmCaller(caller);
        return this.rounds.start(input, () => confirmCaller(caller));
      })),
      defineAction(evaluationActions.roundsStop, (caller, input) => writing(caller, () => this.rounds.stop(input.round_id))),
      defineAction(evaluationActions.roundsResume, (caller, input) => writing(caller, async () => {
        await assertEvaluationUse(this.options.clientFor(caller), retainActionAuthority(caller, originOf(caller, evaluationActions.roundsResume)));
        await confirmCaller(caller);
        return this.rounds.resume(input.round_id, () => confirmCaller(caller));
      })),
      defineAction(evaluationActions.roundsGet, (caller, input): EvaluationRoundDetail => {
        assertPersonCaller(caller);
        return this.rounds.get(input.round_id, input.against);
      }),
      defineAction(evaluationActions.roundsList, (caller, input): EvaluationRoundListOutput => {
        assertPersonCaller(caller);
        const page = this.rounds.list(caller.actor_id, input);
        return { rounds: page.items, next_cursor: page.next_cursor, ...left(page.unreadable) };
      }),
      defineAction(evaluationActions.samplesDraft, (caller, input): Promise<EvaluationSampleDraft> => {
        assertPersonCaller(caller);
        return draftSample(this.options.clientFor, retainActionAuthority(caller, originOf(caller, evaluationActions.samplesDraft)), input);
      }),
    ];
    return { definitions: bound.map(item => item.definition as ActionDefinition), handlers: bound.map(item => item.handler) };
  }

  provider(): ActionProviderRegistration {
    const { definitions, handlers } = this.actions();
    return { provider: { provider_id: EVALUATION_PROVIDER_ID, title: "End-to-end evaluation", title_text: { owner: "workbench", key: "workbench.provider.evaluation" }, kind: "system" }, definitions, handlers };
  }

  /** A project was deleted: its rows go as the tables declare it (`forgetProject`), and the runs this service still collects for it. */
  clearProject(projectId: string): void {
    forgetHomeProject(this.options.home, EVALUATION_HOME_TABLES, projectId);
    for (const sample of this.collectingRuns) {
      if (sample.project_id === projectId) this.collectingRuns.delete(sample);
    }
  }

  async close(): Promise<void> {
    await this.rounds.close();
    this.store.close();
  }
}
