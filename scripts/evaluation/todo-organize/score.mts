import type { TodoCandidate, TodoItem } from "@molis-ai/molis-work-plugin-todo";
import type { Gold, OrganizeSample } from "./sample.mts";

type Mistake = { readonly what: "missed" | "false_alarm" | "kind" | "due" | "due_invented" | "who" | "duplicate"; readonly gold?: string; readonly candidate?: string; readonly got?: string | null; readonly want?: string | null };
export interface SampleScore {
  readonly sample_id: string;
  readonly expected: number;
  readonly found: number;
  readonly false_alarms: number;
  readonly mistakes: readonly Mistake[];
}

const plain = (text: string) => text.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
/** How much of the shorter passage the two share, word for word; 0 when neither holds the other's text. */
function shared(a: string, b: string): number {
  const [short, long] = [plain(a), plain(b)].sort((x, y) => x.length - y.length) as [string, string];
  if (!short) return 0;
  if (long.includes(short)) return 1;
  let best = 0;
  for (let start = 0; start < short.length; start += 1) {
    let end = start + best + 1;
    while (end <= short.length && long.includes(short.slice(start, end))) { best = end - start; end += 1; }
  }
  return best / short.length;
}
/** Below this the two passages only share common words. */
const SAME_PASSAGE = 0.6;
const touches = (candidate: TodoCandidate, passage: string) => Math.max(0, ...candidate.evidence.map(entry => shared(entry.excerpt, passage)));
const kindOf = (gold: Gold) => gold.kind === "w" ? "waiting" : "own";
const candidateKind = (candidate: TodoCandidate) => candidate.kind === "waiting" ? "waiting" : "own";

/**
 * What the organizer answered against the marks of one sample. A suggestion is offered and never preselected, so it neither finds an expected
 * thing nor counts as a false alarm. One candidate stands for one expected thing: a second one for the same is a false alarm.
 */
export function scoreSample(sample: OrganizeSample, candidates: readonly TodoCandidate[], existing: ReadonlyMap<string, TodoItem["id"]>): SampleScore {
  const counted = candidates.filter(candidate => candidate.kind !== "suggestion"), pairs: { gold: Gold; candidate: TodoCandidate; score: number }[] = [];
  for (const gold of sample.gold) for (const candidate of counted) {
    const score = touches(candidate, gold.passage);
    // One quoted line can hold a request and a wait: the kind then decides which candidate is which.
    if (score >= SAME_PASSAGE) pairs.push({ gold, candidate, score: score + (kindOf(gold) === candidateKind(candidate) ? 1 : 0) });
  }
  pairs.sort((a, b) => b.score - a.score);
  const matched = new Map<Gold, TodoCandidate>(), used = new Set<TodoCandidate>();
  for (const { gold, candidate } of pairs) if (!matched.has(gold) && !used.has(candidate)) { matched.set(gold, candidate); used.add(candidate); }
  const mistakes: Mistake[] = [];
  for (const gold of sample.gold) {
    const candidate = matched.get(gold);
    if (!candidate) { mistakes.push({ what: "missed", gold: gold.passage }); continue; }
    if (kindOf(gold) !== candidateKind(candidate)) mistakes.push({ what: "kind", gold: gold.passage, want: gold.kind, got: candidate.kind });
    if (gold.due && candidate.due_date !== gold.due) mistakes.push({ what: "due", gold: gold.passage, want: gold.due, got: candidate.due_date });
    if (!gold.due && candidate.due_date && candidate.due_date !== gold.by) mistakes.push({ what: "due_invented", gold: gold.passage, got: candidate.due_date });
    if (gold.who && candidate.kind === "waiting" && !shared(candidate.waiting?.who ?? "", gold.who)) mistakes.push({ what: "who", gold: gold.passage, want: gold.who, got: candidate.waiting?.who ?? null });
    const want = gold.dup ? existing.get(gold.dup) ?? null : null, got = candidate.existing?.item_id ?? null;
    if (want !== got) mistakes.push({ what: "duplicate", gold: gold.passage, want: gold.dup ?? null, got: candidate.existing?.title ?? null });
  }
  for (const candidate of counted) {
    if (used.has(candidate) || sample.either.some(passage => touches(candidate, passage) >= SAME_PASSAGE)) continue;
    mistakes.push({ what: "false_alarm", candidate: candidate.title });
  }
  return { sample_id: sample.id, expected: sample.gold.length, found: matched.size, false_alarms: mistakes.filter(entry => entry.what === "false_alarm").length, mistakes };
}

export interface Tally { readonly samples: number; readonly expected: number; readonly found: number; readonly false_alarms: number; readonly recall: number; readonly precision: number; readonly wrong: Readonly<Record<string, number>> }
export function tally(scores: readonly SampleScore[]): Tally {
  const sum = (of: (score: SampleScore) => number) => scores.reduce((total, score) => total + of(score), 0);
  const expected = sum(score => score.expected), found = sum(score => score.found), false_alarms = sum(score => score.false_alarms), wrong: Record<string, number> = {};
  for (const { what } of scores.flatMap(score => score.mistakes)) wrong[what] = (wrong[what] ?? 0) + 1;
  return { samples: scores.length, expected, found, false_alarms, recall: expected ? found / expected : 1, precision: found + false_alarms ? found / (found + false_alarms) : 1, wrong };
}
