import { randomUUID } from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  EVALUATION_SETS,
  EVALUATION_SETS_APART,
  type EvaluationRoundComparison,
  type EvaluationRoundDetail,
  type EvaluationRoundQuestion,
  type EvaluationRoundScope,
  type EvaluationRoundStartInput,
  type EvaluationRoundState,
  type EvaluationRoundStop,
  type EvaluationRoundView,
  type EvaluationRunExecuteInput,
  type EvaluationRunUsage,
  type EvaluationRunView,
  type EvaluationSampleInput,
  type EvaluationSampleView,
  type EvaluationTally,
  type EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { EvaluationBench } from "./run-executor.js";
import { evaluationErrors } from "./schema.js";
import { queryCursorPage, readRow, readable, rowsAs, type EvaluationStore } from "./store.js";
import { addUsage } from "./unknown-and-funnel.js";

/** One question of a round: which one, at which version, and the runs it has had in it. What a run cost is kept beside it, so a list needs no run. */
interface RoundQuestion {
  readonly sample_id: string;
  readonly sample_version: number;
  readonly runs: readonly { readonly run_id: string; readonly usage: EvaluationRunUsage }[];
}

/** A round as it is stored. Its counts are not: a review changes them, so they are read from the runs each time. */
interface StoredRound extends Omit<EvaluationRoundView, "tally" | "usage" | "state" | "stopped_by"> {
  readonly state: EvaluationRoundState;
  readonly stopped_by?: EvaluationRoundStop;
  readonly questions: readonly RoundQuestion[];
}

const ROUND_PAGE_SIZE = 20;

const parseRound = (row: { readonly round_json: string }): StoredRound => JSON.parse(row.round_json) as StoredRound;

function putRound(store: EvaluationStore, round: StoredRound): void {
  store.use(db => {
    db.prepare("INSERT INTO evaluation_rounds (round_id, started_at, round_json) VALUES (?, ?, ?) ON CONFLICT (round_id) DO UPDATE SET round_json = excluded.round_json")
      .run(round.round_id, round.started_at, JSON.stringify(round));
  });
}

function getRound(store: EvaluationStore, roundId: string): StoredRound {
  const row = store.use(db => rowsAs<{ readonly round_json: string }>(db.prepare("SELECT round_json FROM evaluation_rounds WHERE round_id = ?").all(roundId))[0]);
  if (!row) throw evaluationErrors.not_found("Evaluation round not found", { key: "workbench.evaluation.error.round-missing" });
  return readRow(row, parseRound);
}

function listRounds(store: EvaluationStore, reader: string, input: { readonly cursor?: string | null; readonly page_size?: number }) {
  return store.use(db => {
    const page = queryCursorPage<{ readonly round_json: string; readonly started_at: string } & Record<string, SQLOutputValue>>(db, {
      table: "evaluation_rounds", columns: "round_json, started_at", timeColumn: "started_at",
      reader, scope: ["evaluation.rounds"], cursor: input.cursor, pageSize: input.page_size, defaultSize: ROUND_PAGE_SIZE,
    });
    return { ...readable(page.items, parseRound), next_cursor: page.next_cursor };
  });
}

interface EvaluationRoundsOptions {
  readonly store: EvaluationStore;
  /** The questions the platform ships. */
  readonly bank: readonly EvaluationSampleInput[];
  readonly titles: ReadonlyMap<string, OwnedTextRef>;
  readonly expectationTexts: ReadonlyMap<string, Readonly<Record<string, OwnedTextRef>>>;
  readonly bench: () => EvaluationBench | undefined;
  readonly nowIso: () => string;
  readonly platformVersion: () => string;
  /** Does one question once, as the person and through the action, so what they allow is asked again for each. */
  readonly doQuestion: (input: EvaluationRunExecuteInput, signal: AbortSignal) => Promise<EvaluationRunView>;
  /** Something about a round can be read anew. */
  readonly changed?: () => void;
}

interface Live {
  readonly abort: AbortController;
  why: EvaluationRoundStop;
  since: string;
  settled: Promise<void>;
}

const NO_TALLY: EvaluationTally = { total: 0, passed: 0, failed: 0, unknown: 0 };
const tallyOf = (verdicts: readonly (EvaluationVerdict | null)[]): EvaluationTally => verdicts.reduce<EvaluationTally>(
  (tally, verdict) => ({ ...tally, total: tally.total + 1, ...(verdict ? { [verdict]: tally[verdict] + 1 } : {}) }), NO_TALLY);

const comparedOver = (pairs: readonly { readonly before: EvaluationVerdict; readonly after: EvaluationVerdict }[]): EvaluationRoundComparison["compared"] =>
  ({ before: tallyOf(pairs.map(pair => pair.before)), after: tallyOf(pairs.map(pair => pair.after)) });

/** Rounds of questions, done one after another in the background. What a round found is in its runs; here is only which questions, and how far it got. */
export class EvaluationRounds {
  private readonly live = new Map<string, Live>();

  constructor(private readonly options: EvaluationRoundsOptions) {}

  /** Built-in questions are put on record when a round does them: what it was asked then stays readable after a later release changed it. */
  private questionsOf(scope: EvaluationRoundScope): readonly EvaluationSampleView[] {
    const { store, bank } = this.options;
    const shipped = (wanted: (sample: EvaluationSampleInput) => boolean) => bank.filter(sample => sample.task && !sample.awaits && wanted(sample))
      .map(sample => store.putSample(sample, { holdId: null, heldCount: 0 }, this.options.nowIso()).sample);
    const own = () => store.listSamples({ purpose: "own" }).items.filter(sample => sample.task);
    switch (scope.kind) {
      case "all": return shipped(({ set_id }) => !set_id || !EVALUATION_SETS_APART.has(set_id));
      case "set": return shipped(sample => sample.set_id === scope.set_id && (scope.sample_ids?.includes(sample.sample_id) ?? true));
      case "own": return own();
      case "failed": {
        const missed = new Set(this.questions(getRound(store, scope.round_id)).flatMap(question => question.verdict === "failed" ? [question.sample_id] : []));
        return [...shipped(sample => missed.has(sample.sample_id)), ...own().filter(sample => missed.has(sample.sample_id))];
      }
      case "samples": {
        const wanted = new Set(scope.sample_ids), found = [...shipped(sample => wanted.has(sample.sample_id)), ...own().filter(sample => wanted.has(sample.sample_id))];
        if (found.length !== wanted.size) throw evaluationErrors.not_found("Evaluation sample not found", { key: "workbench.evaluation.error.sample-missing" });
        return found;
      }
    }
  }

  async start(input: EvaluationRoundStartInput, beforeWrite?: () => Promise<void>): Promise<EvaluationRoundView> {
    const bench = this.benchOrRefuse();
    const model = await bench.resolveModel(input.model);
    // A judge's model that is not set up would leave every point unjudged: refused before anything is done.
    if (input.judge?.model) await bench.resolveModel(input.judge.model);
    await beforeWrite?.();
    this.refuseSecond();
    const questions = this.questionsOf(input.scope);
    if (!questions.length) throw evaluationErrors.invalid("No question to do", { key: "workbench.evaluation.error.no-questions" });
    bench.refuse?.(questions);
    const round: StoredRound = {
      round_id: `evalround-${randomUUID()}`, scope: input.scope, state: "running", model, times: input.times ?? 1, ...(input.judge ? { judge: input.judge } : {}),
      platform_version: this.options.platformVersion(), started_at: this.options.nowIso(), ended_at: null,
      questions: questions.map(sample => ({ sample_id: sample.sample_id, sample_version: sample.version, runs: [] })),
    };
    putRound(this.options.store, round);
    this.go(round);
    return this.view(round);
  }

  /** A stopped round goes on with the model and questions it had. */
  async resume(roundId: string, beforeWrite?: () => Promise<void>): Promise<EvaluationRoundView> {
    const held = getRound(this.options.store, roundId);
    if (this.live.has(roundId) || held.state === "completed") return this.view(held);
    const bench = this.benchOrRefuse();
    await bench.resolveModel(held.model);
    if (held.judge?.model) await bench.resolveModel(held.judge.model);
    await beforeWrite?.();
    const latest = getRound(this.options.store, roundId);
    if (this.live.has(roundId) || latest.state === "completed") return this.view(latest);
    this.refuseSecond();
    bench.refuse?.(latest.questions.flatMap(({ sample_id, sample_version, runs }) => runs.length < latest.times ? this.options.store.getSample(sample_id, sample_version) ?? [] : []));
    const { stopped_by: _, ...rest } = latest, round: StoredRound = { ...rest, state: "running", ended_at: null };
    putRound(this.options.store, round);
    this.go(round);
    return this.view(round);
  }

  async stop(roundId: string): Promise<EvaluationRoundView> {
    const running = this.live.get(roundId);
    if (running) {
      running.why = "person";
      running.abort.abort();
      await running.settled;
    }
    return this.view(getRound(this.options.store, roundId));
  }

  get(roundId: string, against?: string): EvaluationRoundDetail {
    const round = getRound(this.options.store, roundId), questions = this.questions(round);
    const past = against === undefined ? undefined : this.compare(round, questions, getRound(this.options.store, against));
    const sets = EVALUATION_SETS.flatMap(set_id => {
      const own = questions.filter(question => question.set_id === set_id);
      if (!own.length) return [];
      const compared = past && comparedOver(past.pairs.filter(pair => pair.set_id === set_id));
      return [{ set_id, tally: tallyOf(own.map(question => question.verdict)), ...(compared ? { compared } : {}) }];
    });
    return { round: this.view(round), questions, sets, ...(past ? { against: past.comparison } : {}) };
  }

  list(reader: string, input: { readonly cursor?: string | null; readonly page_size?: number }) {
    const { items, ...page } = listRounds(this.options.store, reader, input);
    return { ...page, items: items.map(round => this.view(round)) };
  }

  /** Ends what is under way. The rounds keep what they have and can go on when the Home opens again. */
  async close(): Promise<void> {
    const ending = [...this.live.values()];
    for (const running of ending) { running.why = "host_closed"; running.abort.abort(); }
    await Promise.all(ending.map(running => running.settled));
  }

  private benchOrRefuse(): EvaluationBench {
    const bench = this.options.bench();
    if (!bench) throw evaluationErrors.bench_unavailable("No environment to do a question in", { key: "workbench.evaluation.error.bench-unavailable" });
    return bench;
  }

  private refuseSecond(): void {
    if (this.live.size) throw evaluationErrors.round_running("Another round is under way", { key: "workbench.evaluation.error.round-running" });
  }

  private go(round: StoredRound): void {
    const running: Live = { abort: new AbortController(), why: "failed", since: this.options.nowIso(), settled: Promise.resolve() };
    this.live.set(round.round_id, running);
    running.settled = this.work(round, running).finally(() => { this.live.delete(round.round_id); this.options.changed?.(); });
    this.options.changed?.();
  }

  private async work(started: StoredRound, running: Live): Promise<void> {
    const { signal } = running.abort;
    let round = started, retried = false;
    const keep = (next: StoredRound) => { round = next; putRound(this.options.store, next); this.options.changed?.(); };
    const end = (stopped_by?: EvaluationRoundStop) => keep({ ...round, state: stopped_by ? "stopped" : "completed", ...(stopped_by ? { stopped_by } : {}), ended_at: this.options.nowIso() });
    try {
      for (let at = 0; at < round.questions.length;) {
        if (signal.aborted) return end(running.why);
        const question = round.questions[at]!;
        if (question.runs.length >= round.times) { at++; continue; }
        running.since = this.options.nowIso();
        try {
          const run = await this.options.doQuestion({ sample_id: question.sample_id, sample_version: question.sample_version, round_id: round.round_id,
            model: { provider_id: round.model.provider_id, model_id: round.model.model_id }, ...(round.judge ? { judge: round.judge } : {}) }, signal);
          retried = false;
          keep({ ...round, questions: round.questions.map((item, index) => index === at ? { ...question, runs: [...question.runs, { run_id: run.run_id, usage: run.usage }] } : item) });
        } catch (error) {
          if (signal.aborted) return end(running.why);
          const code = error instanceof ActionError ? error.code : undefined;
          // Deleted while the round ran: the round goes on without it.
          if (code === "evaluation.not_found") keep({ ...round, questions: round.questions.filter((_, index) => index !== at) });
          // One refusal can be a passing one; a second in a row means every question after it would go the same way.
          else if (code === "evaluation.model_unavailable" && !retried) retried = true;
          else return end(code === "evaluation.model_unavailable" ? "model_unavailable" : "failed");
        }
      }
      end();
    } catch {
      // The Home's storage closed under the round. What was kept is kept; it reads as stopped from now on.
    }
  }

  private verdicts(round: StoredRound): ReadonlyMap<string, EvaluationVerdict> {
    return this.options.store.verdictsOf(round.questions.flatMap(question => question.runs.map(run => run.run_id)));
  }

  /** Right only when it was right every time; not settled until it has been done as often as the round asks. A question whose runs are gone is left out. */
  private verdictOf(round: StoredRound, question: RoundQuestion, verdicts: ReadonlyMap<string, EvaluationVerdict>): EvaluationVerdict | null | undefined {
    const had = question.runs.flatMap(run => verdicts.get(run.run_id) ?? []);
    if (had.length < question.runs.length) return undefined;
    if (had.length < round.times) return null;
    return had.includes("failed") ? "failed" : had.includes("unknown") ? "unknown" : "passed";
  }

  private view(stored: StoredRound, verdicts = this.verdicts(stored)): EvaluationRoundView {
    const { questions, ...round } = stored;
    const results = questions.flatMap(question => { const verdict = this.verdictOf(stored, question, verdicts); return verdict === undefined ? [] : [verdict]; });
    const live = this.live.get(round.round_id), orphaned = round.state === "running" && !live;
    return { ...round, ...(live ? { question_since: live.since } : {}), ...(orphaned ? { state: "stopped" as const, stopped_by: "host_closed" as const } : {}), tally: tallyOf(results), usage: addUsage(questions.flatMap(question => question.runs.map(run => run.usage))) };
  }

  private questions(round: StoredRound, verdicts = this.verdicts(round)): readonly EvaluationRoundQuestion[] {
    const { store } = this.options;
    return round.questions.flatMap((question): EvaluationRoundQuestion[] => {
      const sample = store.getSample(question.sample_id, question.sample_version), verdict = this.verdictOf(round, question, verdicts);
      if (!sample || verdict === undefined) return [];
      const run_ids = question.runs.map(run => run.run_id);
      const unknown_reasons = verdict === "unknown" ? [...new Set(store.getRuns(run_ids).flatMap(run => run.unknown_reasons))] : [];
      const expectation_texts = this.options.expectationTexts.get(`${sample.sample_id}@${sample.version}`);
      return [{ sample_id: sample.sample_id, sample_version: sample.version, set_id: sample.set_id ?? null, purpose: sample.purpose, title: sample.title,
        ...(this.options.titles.has(sample.sample_id) ? { title_text: this.options.titles.get(sample.sample_id)! } : {}), ...(expectation_texts ? { expectation_texts } : {}), ...(sample.origin ? { origin: sample.origin } : {}), verdict, run_ids, unknown_reasons }];
    });
  }

  /**
   * What these runs were scored by: each fixed check's revision and the judge's instructions. A question nobody answered was scored by none,
   * and a run that cannot be read says nothing here: it must not keep the page from opening.
   */
  private scoredBy(run_ids: readonly string[]): ReadonlyMap<string, ReadonlySet<string>> {
    const by = new Map<string, Set<string>>(), add = (key: string, revision: string) => by.set(key, (by.get(key) ?? new Set()).add(revision));
    for (const run_id of run_ids) {
      let run: EvaluationRunView | null;
      try { run = this.options.store.getRun(run_id); }
      catch (error) { if (errorCode(error) === "evaluation.record_unreadable") continue; throw error; }
      for (const result of run?.expectation_results ?? []) {
        if (result.source === "deterministic" && !result.unknown_reasons.includes("not_answered")) add(result.rule_id, result.rule_version);
        if (result.judge) add("judge", result.judge.prompt_hash);
      }
    }
    return by;
  }

  /** Whether a question both rounds did was scored by another revision of a fixed check or of the judge's instructions: its verdict may then differ though the Assistant did the same. */
  private rulesChanged(pairs: readonly (readonly [EvaluationRoundQuestion, EvaluationRoundQuestion])[]): boolean {
    return pairs.some(([after, was]) => {
      const before = this.scoredBy(was.run_ids);
      return [...this.scoredBy(after.run_ids)].some(([key, now]) => {
        const then = before.get(key);
        return then !== undefined && (then.size !== now.size || [...now].some(revision => !then.has(revision)));
      });
    });
  }

  private compare(round: StoredRound, questions: readonly EvaluationRoundQuestion[], other: StoredRound) {
    const verdicts = this.verdicts(other);
    const before = new Map(this.questions(other, verdicts).map(question => [question.sample_id, question]));
    const pairs = questions.flatMap(after => {
      const was = before.get(after.sample_id);
      if (!was || was.sample_version !== after.sample_version || !was.verdict || !after.verdict) return [];
      // Open the trial that determined the verdict, using the same human reviews as the tally.
      const before_run_id = was.run_ids.find(id => verdicts.get(id) === was.verdict)!;
      return [{ sample_id: after.sample_id, set_id: after.set_id, before: was.verdict, after: after.verdict, before_run_id }];
    });
    const sameQuestions = questions.length === before.size && questions.every(question => before.get(question.sample_id)?.sample_version === question.sample_version);
    const sameJudgeModel = round.judge?.model?.provider_id === other.judge?.model?.provider_id
      && round.judge?.model?.model_id === other.judge?.model?.model_id;
    const comparison: EvaluationRoundComparison = {
      round: this.view(other, verdicts), compared: comparedOver(pairs),
      differences: [
        ...(round.model.provider_id !== other.model.provider_id || round.model.model_id !== other.model.model_id ? ["model" as const] : []),
        ...(round.times !== other.times ? ["times" as const] : []),
        ...((round.judge?.trials ?? 1) !== (other.judge?.trials ?? 1) || (round.judge?.swap_order ?? false) !== (other.judge?.swap_order ?? false) || !sameJudgeModel ? ["judge" as const] : []),
        ...(this.rulesChanged(questions.flatMap(after => {
          const was = before.get(after.sample_id);
          return was && was.sample_version === after.sample_version ? [[after, was] as const] : [];
        })) ? ["rules" as const] : []),
        ...(sameQuestions ? [] : ["questions" as const]),
      ],
      changed: pairs.filter(pair => pair.before !== pair.after).map(({ set_id: _, ...pair }) => pair),
    };
    return { comparison, pairs };
  }
}
