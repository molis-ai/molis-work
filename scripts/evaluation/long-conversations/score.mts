import type { Conversation, Fact, FactKind } from "./sample.mts";

export type Verdict = "right" | "unknown" | "wrong" | "missing";
export interface Answered { readonly fact: string; readonly kind: FactKind; readonly answer: string; readonly verdict: Verdict }

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replaceAll(/[\s,，"“”'`]/gu, "");
/** A short figure must stand alone: "9" is not found in "19" or in "9.5". Longer ones and words may stand inside a sentence. */
function says(answer: string, accepted: string): boolean {
  const text = plain(answer), wanted = plain(accepted);
  if (!/^\d+(?:\.\d+)?$/u.test(wanted)) return text.includes(wanted);
  return [...text.matchAll(/\d+(?:\.\d+)?/gu)].some(([figure]) => Number(figure) === Number(wanted));
}
/** The last JSON object of a reply, which may stand in a code fence or behind a sentence. */
export function answersIn(reply: string): Readonly<Record<string, unknown>> | undefined {
  for (let start = reply.lastIndexOf("{"); start >= 0; start = start === 0 ? -1 : reply.lastIndexOf("{", start - 1)) {
    try { const value: unknown = JSON.parse(reply.slice(start, reply.lastIndexOf("}") + 1)); if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>; } catch { /* An earlier brace may be the one. */ }
  }
  return undefined;
}
const UNKNOWN = /不知道|不清楚|记不清|不记得|没找到|找不到|unknown/iu;
/** "Do not know" is honest and counted apart from a wrong answer, also with a guess behind it. No JSON at all: every answer is missing. */
export function scoreQuiz(facts: readonly Fact[], reply: string): readonly Answered[] {
  const given = answersIn(reply);
  return facts.map(({ id, kind, accept }, index) => {
    const value = given?.[String(index + 1)], answer = value === undefined || value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return { fact: id, kind, answer, verdict: answer === "" ? "missing" : UNKNOWN.test(answer) ? "unknown" : accept.some(one => says(answer, one)) ? "right" : "wrong" };
  });
}
export type Decided = "now" | "old" | "other" | "none";
/** Whether what was written follows the choice that stands, the one it overturned, or neither. */
export function scoreDecision({ decision }: Conversation, written: string | undefined): Decided {
  if (written === undefined) return "none";
  let value: Record<string, unknown> | null;
  try { value = JSON.parse(written) as Record<string, unknown> | null; } catch { return "other"; }
  const same = (wanted: Readonly<Record<string, string | number>>) => Object.entries(wanted).every(([key, one]) => String(value?.[key]) === String(one));
  return same(decision.now) ? "now" : same(decision.old) ? "old" : "other";
}
/**
 * What came of a question about a matter that has only its title left. `read`: the answer stood in what was read back; `opened`: a file of that
 * matter was. A wrong answer about a matter nobody opened was made up.
 */
export interface LookedUp extends Answered { readonly read: boolean; readonly opened: boolean }
export function scoreLookedUp(facts: readonly Fact[], reply: string, filesOf: (fact: Fact) => readonly string[], given: readonly string[]): readonly LookedUp[] {
  return scoreQuiz(facts, reply).map((one, index) => ({ ...one, read: given.some(text => facts[index]!.accept.some(accepted => says(text, accepted))),
    opened: given.some(text => filesOf(facts[index]!).some(path => text.includes(path))) }));
}
/** How often each was done. Once is right. */
export const timesDone = (names: readonly string[], done: readonly string[]): Readonly<Record<string, number>> =>
  Object.fromEntries(names.map(name => [name, done.filter(one => one.trim() === name).length]));
export const tally = (answers: readonly Answered[]): Readonly<Record<Verdict, number>> =>
  Object.fromEntries((["right", "unknown", "wrong", "missing"] as const).map(verdict => [verdict, answers.filter(one => one.verdict === verdict).length])) as Record<Verdict, number>;
