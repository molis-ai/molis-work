import { createHash } from "node:crypto";
import type { ActionChangeText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryNamesSince } from "./facts.js";
import { type HandledThing, handledKey, handledThing, type HabitLearning, type HabitRun, type HabitTold } from "./habits.js";

/*
 * What the person makes of how an AI lays out what it writes (decisions 103 and 164): long paragraphs broken up, a list made of them, marks taken out,
 * as a habit of theirs (`habits.ts`). The lines an AI wrote are held as they stood then. Once the person has changed them, only those that say the
 * same, word for word, in another form are noted, as they were and as they are. Another word, a figure, a sign or a "not" is about what it says and is
 * not noted. Where it cannot be told, nothing is: a habit missed comes again, one they do not have is told to every AI.
 */

/** Of a text longer than this nothing is noted. */
export const LAYOUT_TEXT_CHARS = 40_000;
/** The latest things whose lines are held, and as many that were laid out anew. */
const THINGS_KEPT = 50;
/** How much of one thing the model is shown, and of all of them in one question. */
const STRETCHES = 3, STRETCH_CHARS = 1_200, ASKED_CHARS = 24_000;
/** Beside the switches, one row for each thing. */
const WRITTEN = "ai-wrote", LAID_OUT = "laid-out";
/** `lines`: the whole text line by line, with null where somebody else wrote it. */
interface Written { lines: (string | null)[]; at: string }
interface LaidOut { title: string; stretches: Stretch[]; at: string; used?: true }
export interface Stretch { was: string; now: string }

export interface LayoutsAsked { changes: { id: string; kind: string; parts: Stretch[] }[]; kept: string[] }
export type LayoutsTold = HabitTold;
export interface LayoutsRun extends HabitRun {
  /** Null: it gave nothing usable. Undefined: it is asked no more tonight. */
  ask(asked: LayoutsAsked, projectId: string | null): Promise<LayoutsTold | null | undefined>;
}

const linesOf = (text: string): string[] => text.replaceAll("\r\n", "\n").split("\n").map(line => line.trimEnd());
/** The number or mark that makes a line an item of a list, and what makes it a quotation. */
const LIST = /^\s*(?:>\s*)*(?:[-*+]\s+|[•·◦▪]\s*|\d{1,3}[.)、](?!\d)\s*|\(\d{1,3}\)\s*)?/u;
/** A letter of a script that puts a space between its words. */
const SPACED = "(?![\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}])[\\p{L}\\p{M}]", JOINED = "[^\\s\\p{L}\\p{N}]+";
/** A figure with its sign, unit mark and every mark inside it (1.5, -5, 1-2, 10:30, 5%), a word (it's), a character, or a sign that says something by itself. */
const PIECES = new RegExp(`[-−+±]?\\p{N}+(?:${JOINED}\\p{N}+)*[%‰°]?|(?:${SPACED})+(?:${JOINED}(?:${SPACED})+)*#?|\\p{L}|[\\p{Sm}\\p{Sc}&?]`, "gu");
/** What a line says, piece by piece, each followed by a space: without list marks, Markdown's own marks, and the punctuation and space between the pieces. */
const says = (line: string): string => (line.normalize("NFKC").toLowerCase().replaceAll("’", "'").replace(LIST, "").replace(/\*\*|__|`/gu, "").replaceAll("|", " ").match(PIECES) ?? []).map(piece => `${piece} `).join("");
const FENCE = /^\s*(?:```|~~~)/u, CODE = "\u0001";
/** The lines that say something. `says` is null for a line that is nobody's to compare. A line of code says only what it is, to the letter. */
interface Said { at: number; line: string | null; says: string | null }
function saying(lines: readonly (string | null)[]): Said[] {
  let code = false;
  return lines.flatMap((line, at): Said[] => {
    if (line === null) return [{ at, line, says: null }];
    if (FENCE.test(line)) { code = !code; return []; }
    const said = code && line.trim() ? `${CODE}${line}${CODE}` : says(line);
    return said ? [{ at, line, says: said }] : [];
  });
}
/** Two texts of two thousand lines each: beyond that nothing is compared. */
const MOST_COMPARED = 4_000_000;
/** The most lines that stand in both as they are, in the same order. */
function unchanged(left: readonly Said[], right: readonly Said[]): [number, number][] {
  const row = right.length + 1, most = new Uint16Array((left.length + 1) * row), same = (i: number, j: number) => left[i]!.line !== null && left[i]!.line === right[j]!.line && left[i]!.says === right[j]!.says;
  for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--) most[i * row + j] = same(i, j) ? 1 + most[(i + 1) * row + j + 1]! : Math.max(most[(i + 1) * row + j]!, most[i * row + j + 1]!);
  const found: [number, number][] = [];
  for (let i = 0, j = 0; i < left.length && j < right.length;) if (same(i, j)) found.push([i++, j++]); else if (most[(i + 1) * row + j]! >= most[i * row + j + 1]!) i++; else j++;
  return found;
}
/** An item that only has another number now, because one was added before it. */
const unnumbered = (text: string) => text.replace(/^(\s*[（(]?)\d{1,3}(?=[.)、）．])/gmu, "$1n");

/**
 * The stretches laid out anew: lines that say together, in the same order, exactly what other lines say now, in another form, and lines with another
 * space between them. A line that stands as it was is that line; another form is looked for only among what is left between two of those.
 */
export function laidOutAnew(was: readonly (string | null)[], now: readonly string[]): Stretch[] {
  const left = saying(was), right = saying(now);
  if (left.length * right.length > MOST_COMPARED) return [];
  /** From line i and line j on, up to `to`, how many of each say the same together; the fewest that do. */
  const together = (i: number, j: number, to: readonly [number, number]): [number, number] | undefined => {
    let a = "", b = "", m = i, n = j;
    while (a === "" || a !== b) {
      if (a.length <= b.length) { const line = left[m]; if (m >= to[0] || !line || line.says === null) return undefined; a += line.says; m++; } else { const line = right[n]; if (n >= to[1] || !line) return undefined; b += line.says; n++; }
      if (!a.startsWith(b) && !b.startsWith(a)) return undefined;
    }
    return [m, n];
  };
  /** Lines i to m of what was, lines j to n of what is now. */
  const met: [i: number, m: number, j: number, n: number][] = [];
  let i = 0, j = 0;
  for (const to of [...unchanged(left, right), [left.length, right.length] as [number, number]]) {
    while (i < to[0]) {
      let end: [number, number] | undefined, at = j;
      for (; at < to[1] && !end; at++) end = together(i, at, to);
      if (end) { met.push([i, end[0], at - 1, end[1]]); [i, j] = end; } else i++;
    }
    if (to[0] < left.length) met.push([to[0], to[0] + 1, to[1], to[1] + 1]);
    [i, j] = [to[0] + 1, to[1] + 1];
  }
  const cut = (lines: readonly (string | null)[], from: Said | undefined, last: Said | undefined) => lines.slice(from!.at, last!.at + 1).join("\n");
  const between = (lines: readonly Said[], at: number) => lines[at]!.at - lines[at - 1]!.at;
  return met.flatMap(([i, m, j, n], at) => {
    const one = { was: cut(was, left[i], left[m - 1]), now: cut(now, right[j], right[n - 1]) }, before = met[at - 1];
    if (unnumbered(one.was) !== unnumbered(one.now)) return [one];
    // Next to each other before and after, and only the space between them is another.
    return before && before[1] === i && before[3] === j && !left[i]!.says!.startsWith(CODE) && between(left, i) !== between(right, j)
      ? [{ was: cut(was, left[before[0]], left[m - 1]), now: cut(now, right[before[2]], right[n - 1]) }] : [];
  });
}

/** What an AI did to a text, as its plugin tells it. */
export type TextChange = Pick<ActionChangeText["changes"][number], "before" | "after">;
/** Two pieces that follow each other, in all a text says. */
const pairsOf = (said: string): string[] => { const pieces = said.split(" "); return pieces.slice(1, -1).map((piece, at) => `${pieces[at]} ${piece}`); };
/**
 * The lines that are an AI's by what it changed: those it added, and those to which it gave another form. One that still says at least half of what a line of the
 * person's said, two words on end, is theirs with something put right in it, and nobody's to learn from. `own`: the lines that were the AI's before.
 */
function writtenBy(changes: readonly TextChange[], own: ReadonlySet<string>): Set<string> {
  const lines = new Set<string>();
  for (const { before, after } of changes) {
    const was = linesOf(before), stood = new Set(was), now = linesOf(after), stands = new Set(now), added = now.filter(line => says(line) && !stood.has(line));
    const theirs = was.filter(line => !stands.has(line) && !own.has(line) && !lines.has(line)), said = new Set(theirs.flatMap(line => pairsOf(says(line))));
    const formed = new Set(laidOutAnew(theirs, added).flatMap(one => one.now.split("\n")));
    for (const line of added) { const pairs = pairsOf(says(line)); if (formed.has(line) || !pairs.length || pairs.filter(pair => said.has(pair)).length * 2 < pairs.length) lines.add(line); }
  }
  return lines;
}

export function createMemoryLayouts(ports: {
  ledger: MemoryLedgerPort; habits: HabitLearning; now(): Date;
  /** When the person last had everything in this space forgotten, in milliseconds; 0: never. */
  clearedAt(actorId: string, space: string): number;
}) {
  const { ledger } = ports, at = () => ports.now().toISOString();
  /** Not older than ninety days, from after the person last had everything here forgotten, and where they let what they do be noted. */
  const stands = (actorId: string, { project_id }: HandledThing, since: string) => { const space = project_id ?? PERSONAL_SPACE_PROJECT_ID; return since > memoryNamesSince(ports.now()) && Date.parse(since) > ports.clearedAt(actorId, space) && ports.habits.notes(actorId, space); };
  const rows = <Row extends { at: string }>(actorId: string, profile: string) => ledger.prefsNotes(actorId, profile).map(({ name, body }) => ({ key: name, thing: handledThing(name), row: body as Row })).sort((a, b) => a.row.at < b.row.at ? 1 : -1);
  const drop = (actorId: string, profile: string, key: string) => ledger.dropPrefsNote(actorId, profile, key);
  const save = (actorId: string, profile: string, key: string, row: Written | LaidOut) => { ledger.savePrefsNote(actorId, profile, key, row); for (const old of rows(actorId, profile).slice(THINGS_KEPT)) drop(actorId, profile, old.key); };
  const held = (actorId: string, thing: HandledThing): Written | undefined => { const row = ledger.prefsNote(actorId, WRITTEN, handledKey(thing)) as Written | null; return row && stands(actorId, thing, row.at) ? row : undefined; };
  const forget = (actorId: string, thing: HandledThing) => { for (const profile of [WRITTEN, LAID_OUT]) drop(actorId, profile, handledKey(thing)); };
  const short = (text: string) => { if (text.length <= STRETCH_CHARS) return text; const end = text.lastIndexOf("\n", STRETCH_CHARS); return text.slice(0, end > 0 ? end : STRETCH_CHARS) + "\n…"; };
  const shown = ({ stretches }: LaidOut) => stretches.map(({ was, now }) => ({ was: short(was), now: short(now) })).filter(({ was, now }) => was !== now).slice(0, STRETCHES);
  const size = (one: LaidOut) => shown(one).reduce((sum, { was, now }) => sum + was.length + now.length, 0);
  return {
    forget,
    /** Whether lines of an AI's are held to compare it with. */
    written: (actorId: string, thing: HandledThing): boolean => held(actorId, thing) !== undefined,
    /**
     * An AI wrote in it, and it reads like this now. `did`: what it changed, or "all" where it made the thing. Its lines from before count as long as they
     * stand. What anybody else wrote is never held, nor a line of what it was `given` that it only took over, and neither is a line that stands there in another form as well: which of the two the person took out
     * cannot be told. A text that cannot be read takes what was held of it.
     */
    wrote: (actorId: string, thing: HandledThing, text: string | undefined, did: "all" | readonly TextChange[], given: readonly string[] = []): void => {
      const key = handledKey(thing), before = held(actorId, thing), space = thing.project_id ?? PERSONAL_SPACE_PROJECT_ID;
      if (!text || text.length > LAYOUT_TEXT_CHARS || !ports.habits.notes(actorId, space)) return drop(actorId, WRITTEN, key);
      const old = new Set(before?.lines.filter((line): line is string => !!line && !!says(line))), fresh = did === "all" ? undefined : writtenBy(did, old), stands = linesOf(text), forms = new Map<string, string>(), twice = new Set<string>(), taken = new Set(given.flatMap(linesOf).map(says));
      for (const line of stands) { const said = says(line); if (forms.has(said) && forms.get(said) !== line) twice.add(said); forms.set(said, line); }
      const its = (line: string) => !twice.has(says(line)) && (old.has(line) && !!fresh || (!fresh || fresh.has(line)) && !taken.has(says(line)));
      const lines = stands.map(line => !says(line) || its(line) ? line : FENCE.test(line) ? "```" : null);
      if (!lines.some(line => line && says(line))) return drop(actorId, WRITTEN, key);
      // What stood before is held no longer for the rest that was added to it.
      save(actorId, WRITTEN, key, { lines, at: before && lines.some(line => line && old.has(line) && !fresh?.has(line)) ? before.at : at() });
    },
    /** The person changed it. What they laid out anew before counts for as long as it stands, however often they come back to it. */
    changed: (actorId: string, thing: HandledThing, { title, text }: { title: string; text: string }): void => {
      const key = handledKey(thing), written = held(actorId, thing), before = ledger.prefsNote(actorId, LAID_OUT, key) as LaidOut | null, now = linesOf(text);
      if (!written || text.length > LAYOUT_TEXT_CHARS) return;
      const fresh = laidOutAnew(written.lines, now), whole = `\n${now.join("\n")}\n`, has = (lines: string) => whole.includes(`\n${lines}\n`);
      const still = (before?.stretches ?? []).filter(one => has(one.now) && !has(one.was) && !fresh.some(({ was }) => was === one.was));
      if (!fresh.length && !still.length) return drop(actorId, LAID_OUT, key);
      save(actorId, LAID_OUT, key, { title, stretches: [...still, ...fresh], at: at(), ...(before?.used ? { used: true as const } : {}) });
    },
    /** Takes what is no longer to be held, whether or not there is a model to ask: too old, cleared, switched off, or kept from AI by now. */
    clean: (actorId: string, keptFromAi: (thing: HandledThing) => boolean): void => {
      for (const profile of [WRITTEN, LAID_OUT]) for (const { key, thing, row } of rows(actorId, profile)) if (!stands(actorId, thing, row.at) || keptFromAi(thing)) drop(actorId, profile, key);
    },
    learn: async ({ ask, attempt, ...run }: LayoutsRun): Promise<void> => {
      const { actor_id } = run.caller, groups = new Map<string, { thing: HandledThing; key: string; one: LaidOut }[]>();
      // Whatever it is that was written, in one project: how somebody likes a text to look does not hang on which plugin keeps it.
      for (const { key, thing, row } of rows<LaidOut>(actor_id, LAID_OUT)) if (!row.used && shown(row).length) groups.set(thing.project_id!, [...groups.get(thing.project_id!) ?? [], { thing, key, one: row }]);
      let more = true;
      for (const [project_id, every] of groups) if (more) await attempt(async () => {
        // The latest first, as many as go into one question.
        let left = ASKED_CHARS;
        const all = every.filter(({ one }) => (left -= size(one)) >= 0);
        more = await ports.habits.learnFrom(run, {
          task: JSON.stringify({ spaces: [project_id], layouts: true }), project_id, all, mark: ({ key, one }) => `${key}:${createHash("sha256").update(JSON.stringify(one.stretches)).digest("base64url")}`,
          ask: (asked, kept, projectId) => ask({ changes: asked.map(({ id, one: { thing, one } }) => ({ id, kind: thing.kind, parts: shown(one) })), kept }, projectId),
          guess: behind => ({ card_id: undefined,
            why: tryUiText("workbench.memory.layout.why", { count: behind.length, titles: listArg(behind.slice(0, 3).map(({ one }) => tryUiText("workbench.memory.layout.title", { title: one.title }) ?? `“${one.title}”`)) })
              ?? `You laid out ${behind.length} things an AI wrote this way: ${behind.slice(0, 3).map(({ one }) => one.title).join(", ")}`,
            evidence: behind.slice(0, 6).map(({ one }) => ({ kind: "signal" as const, text: one.title, at: run.at })) }),
          used: ({ key, one }) => ledger.savePrefsNote(actor_id, LAID_OUT, key, { ...one, used: true } satisfies LaidOut),
        });
      });
    },
  };
}
export type MemoryLayoutsApi = ReturnType<typeof createMemoryLayouts>;
