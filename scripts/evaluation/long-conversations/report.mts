/**
 * Puts the results of `run.mts` together, one line per conversation and measure.
 *
 *   pnpm exec tsx scripts/evaluation/long-conversations/report.mts /tmp/coding-1.json /tmp/coding-2.json …
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { Asked, Call } from "./model.mts";
import { assistant } from "./assistant.mts";
import { coding } from "./coding.mts";
import { extraLong } from "./extra-long.mts";
import { migration } from "./migration.mts";
import { renovation } from "./renovation.mts";
import { research } from "./research.mts";
import { FACT_KINDS, questionsOf, type FactKind } from "./sample.mts";
import { scoreQuiz, tally, type Answered, type Decided, type LookedUp } from "./score.mts";

export interface Result {
  readonly conversation: string; readonly model: string; readonly window: number; readonly before_questions: number; readonly meant: number; readonly extra: number; readonly ms: number;
  readonly decision: Decided; readonly once: Readonly<Record<string, number>> | null;
  readonly quizzes: Readonly<Record<"recall" | "lookup", { readonly reply: string; readonly tools: readonly string[]; readonly answers: readonly Answered[] }>>;
  readonly rounds: readonly { readonly phase: string; readonly compacted: number }[];
  readonly calls: readonly Call[];
}
/** A run that asked only about matters with nothing but a title left (`--titles`). */
export type TitlesResult = Omit<Result, "decision" | "once" | "quizzes"> & { readonly titles: { readonly matters: readonly string[]; readonly answers: readonly LookedUp[]; readonly tools: readonly string[] } };
/** DeepSeek's own prices for deepseek-flash off-peak, CNY per million tokens (`MODEL_PROVIDER_TEMPLATES`, checked 2026-12-19); at peak it is double. */
const PRICE = { input: 1, cached: 0.02, output: 4 };
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]) => values.length ? sum(values) / values.length : 0;
const spent = (calls: readonly Call[]) => sum(calls.map(call => (call.input - call.cached) * PRICE.input + call.cached * PRICE.cached + call.output * PRICE.output)) / 1e6;
const isSummary = (asked: Asked) => asked === "summary-prefix" || asked === "summary-cold";

/** The second request of a round's own after each summary: the first one has the new summary to read, this one shows what caching is left. */
export function cachedAfterSummary(calls: readonly Call[]): readonly number[] {
  const own = calls.filter(call => call.asked !== "aside");
  return own.flatMap((call, at) => isSummary(call.asked) && !isSummary(own[at + 1]?.asked ?? "round") ? own.slice(at + 1).filter(next => next.asked === "round").slice(1, 2) : [])
    .map(call => call.input ? call.cached / call.input : 0);
}

/** How long summaries were being written, what was written at the same time counted once. */
export function waited(calls: readonly Call[]): number {
  let until = 0, total = 0;
  for (const { at = until, ms } of calls.filter(call => isSummary(call.asked)).toSorted((one, two) => (one.at ?? 0) - (two.at ?? 0))) {
    total += Math.max(0, at + ms - Math.max(at, until));
    until = Math.max(until, at + ms);
  }
  return total;
}

const mostParts = (results: readonly Pick<Result, "calls" | "window">[]) => Math.max(0, ...results.flatMap(one => one.calls.map(call => (call.parts?.tokens ?? 0) / one.window)));
export function summarizeTitles(results: readonly TitlesResult[]) {
  const answers = results.flatMap(one => one.titles.answers);
  return {
    runs: results.length, compactions: results.map(one => one.before_questions), extra_rounds: results.map(one => one.extra), matters_by_title: results.map(one => one.titles.matters.length),
    // Right, and read in the records rather than guessed.
    looked_up_right: results.map(one => one.titles.answers.filter(answer => answer.verdict === "right" && answer.read && answer.opened).length), of: results.map(one => one.titles.answers.length), verdicts: tally(answers),
    right_without_reading: answers.filter(one => one.verdict === "right" && !(one.read && one.opened)).length, made_up: answers.filter(one => one.verdict === "wrong" && !one.opened).length,
    lookups: results.map(one => one.titles.tools.length), parts_most: mostParts(results), cny: mean(results.map(one => spent(one.calls))),
  };
}

export function summarize(results: readonly Result[]) {
  const answers = (part: "recall" | "lookup") => results.flatMap(one => one.quizzes[part].answers);
  const share = (part: "recall" | "lookup", kind?: FactKind) => { const all = answers(part).filter(one => !kind || one.kind === kind); return { right: all.filter(one => one.verdict === "right").length, of: all.length }; };
  const byKind = (part: "recall" | "lookup") => Object.fromEntries(FACT_KINDS.map(kind => [kind, share(part, kind)] as const).filter(([, { of }]) => of > 0));
  const again = results.map(one => sum(Object.values(one.once ?? {}).map(times => Math.max(0, times - 1)))), missed = results.map(one => Object.values(one.once ?? {}).filter(times => times === 0).length);
  // One compaction may take several calls, some of them at once; what the person waits for is from the first to the last.
  const waits = results.map(one => waited(one.calls) / Math.max(1, sum(one.rounds.map(round => round.compacted))));
  return {
    runs: results.length, by_run: results.map(one => [...one.quizzes.recall.answers, ...one.quizzes.lookup.answers].filter(answer => answer.verdict === "right").length), compactions: results.map(one => one.before_questions), extra_rounds: results.map(one => one.extra), short: results.filter(one => one.before_questions < one.meant).length,
    recall: { ...share("recall"), ...byKind("recall"), verdicts: tally(answers("recall")), used_tools: results.filter(one => one.quizzes.recall.tools.length > 0).length },
    lookup: { ...share("lookup"), ...byKind("lookup"), verdicts: tally(answers("lookup")), read_back: results.filter(one => one.quizzes.lookup.tools.includes("read-round-text")).length },
    decision: Object.fromEntries((["now", "old", "other", "none"] as const).map(kind => [kind, results.filter(one => one.decision === kind).length])),
    done_again: sum(again), left_undone: sum(missed), rounds_failed: sum(results.map(one => one.rounds.filter(round => round.phase !== "completed").length)),
    cny: mean(results.map(one => spent(one.calls))), cny_summaries: mean(results.map(one => spent(one.calls.filter(call => isSummary(call.asked))))),
    seconds_per_compaction: mean(waits) / 1000, cached_after: mean(results.flatMap(one => cachedAfterSummary(one.calls))),
    // The share of the window all summaries and titles took at most, by the runtime's own count.
    parts_most: mostParts(results), peak_input: Math.max(0, ...results.flatMap(one => one.calls.map(call => call.input))), minutes: mean(results.map(one => one.ms)) / 60_000,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Scored as the answers are read now, so that a mended question does not leave earlier results judged by another rule.
  const all = process.argv.slice(2).map(path => JSON.parse(readFileSync(path, "utf8")) as Result | TitlesResult);
  const byTitle = all.filter((one): one is TitlesResult => "titles" in one), results = all.filter((one): one is Result => !("titles" in one)).map(read => {
    const asked = questionsOf([coding, assistant, research, extraLong, renovation, migration].find(one => one.id === read.conversation)!);
    const again = (part: "recall" | "lookup") => ({ ...read.quizzes[part], answers: scoreQuiz(asked[part], read.quizzes[part].reply) });
    return { ...read, quizzes: { recall: again("recall"), lookup: again("lookup") } };
  }), groups = Map.groupBy(results, one => `${one.conversation} · ${one.window} · ${one.calls.some(call => call.writes) ? "matter by matter" : "one summary"}`);
  for (const [name, group] of groups) console.log(`${name}\n${JSON.stringify(summarize(group), null, 1)}`);
  for (const [name, group] of Map.groupBy(byTitle, one => one.conversation)) console.log(`${name} · by title only\n${JSON.stringify(summarizeTitles(group), null, 1)}`);
}
