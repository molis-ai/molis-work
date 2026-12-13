/**
 * A text save without the version check that refused it (decision 70, roadmap item 75): the save lands on the latest
 * text, and what another writer changed after the person's read is merged in by line instead of overwritten.
 *
 * `mergeLines` is a three-way merge over `text-diff` (same line split, same step budget): a stretch only one side
 * changed takes that side; a stretch both changed the same way is taken once; a stretch both changed differently,
 * including two insertions at the same position, keeps the person's version and puts the other right after it (lines the two open or
 * close with alike written once), marked
 * (`OtherEditMark`) so the page can show it. A last line without an ending compares as if it had one, and the merged text
 * ends the way the person's does. Without the text the person read, the lines both sides share stand in
 * for it, so nothing either side holds is lost; a line the other side had deleted can come back. Past the step
 * budget a side compares coarsely and its change covers the whole middle: the result keeps both, marked, and says so.
 *
 * `mergeLine` is the same for a one-line field (a title, a name): the person's stays in the field, the other is
 * returned to be kept beside it. `liveMarks` keeps marks in step with later edits of the text.
 *
 * All three are pure and never refuse or throw. Line endings are kept as they are.
 */
import type { DiffLine, DiffOp } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts, joinLines, splitLines } from "./text-diff.js";

/**
 * Lines another writer put in that the person had not seen, kept right after the person's version: the line they
 * start on in the merged text (counted from 0), and what they are. Kept beside the text, never written into it.
 */
export interface OtherEditMark {
  readonly start: number;
  readonly text: string;
}

export interface LineMergeInput {
  /** The text the person read. Without it the lines both sides share stand in for it. */
  readonly base: string | undefined;
  /** The text the person saves. */
  readonly mine: string;
  /** The text stored now. */
  readonly theirs: string;
}

export interface LineMergeResult {
  readonly text: string;
  readonly marks: OtherEditMark[];
  /** A side was past the step budget, so its change was taken as the whole middle. */
  readonly coarse: boolean;
}

interface Hunk {
  readonly side: "mine" | "theirs";
  readonly start: number;
  end: number;
  readonly lines: DiffLine[];
}

export function mergeLines(input: LineMergeInput): LineMergeResult {
  if (input.mine === input.theirs) return { text: input.mine, marks: [], coarse: false };
  // A last line without an ending compares as if it had one, so a line one side adds after it is not taken as a change
  // to that line. The merged text ends the way the person's does.
  const ending = firstEnding(input.mine) ?? firstEnding(input.theirs) ?? (input.base === undefined ? undefined : firstEnding(input.base)) ?? "\n";
  const close = (text: string) => (text === "" || closed(text) ? text : text + ending);
  const mine = close(input.mine);
  const theirs = close(input.theirs);
  const shared = input.base === undefined ? sharedLines(theirs, mine) : { text: close(input.base), coarse: false };
  if (theirs === shared.text) return { text: input.mine, marks: [], coarse: shared.coarse };
  if (mine === shared.text) return { text: input.theirs, marks: [], coarse: shared.coarse };

  const base = splitLines(shared.text);
  const toMine = compareTexts(shared.text, mine);
  const toTheirs = compareTexts(shared.text, theirs);
  const hunks = [...hunksOf("mine", toMine.ops), ...hunksOf("theirs", toTheirs.ops)].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: DiffLine[] = [];
  const marked: Array<readonly [number, number]> = [];
  let position = 0;
  let index = 0;
  while (index < hunks.length) {
    const group = [hunks[index]!];
    const start = group[0]!.start;
    let end = group[0]!.end;
    index += 1;
    // Base ranges are half-open. Two inserts at the same point compete, adjacent lines are independent.
    while (index < hunks.length && (hunks[index]!.start < end || (start === end && hunks[index]!.end === end))) {
      group.push(hunks[index]!);
      end = Math.max(end, hunks[index]!.end);
      index += 1;
    }
    for (; position < start; position += 1) out.push(base[position]!);
    const ours = group.filter(hunk => hunk.side === "mine");
    const others = group.filter(hunk => hunk.side === "theirs");
    if (others.length === 0) out.push(...sideRange(base, ours, start, end));
    else if (ours.length === 0) out.push(...sideRange(base, others, start, end));
    else {
      const minePart = sideRange(base, ours, start, end);
      const theirsPart = sideRange(base, others, start, end);
      // Lines the two versions open or close with alike are written once; only what differs is kept twice.
      let head = 0;
      while (head < minePart.length && head < theirsPart.length && sameLine(minePart[head]!, theirsPart[head]!)) head += 1;
      let tail = 0;
      while (tail < minePart.length - head && tail < theirsPart.length - head && sameLine(minePart[minePart.length - 1 - tail]!, theirsPart[theirsPart.length - 1 - tail]!)) tail += 1;
      out.push(...minePart.slice(0, minePart.length - tail));
      const theirsRest = theirsPart.slice(head, theirsPart.length - tail);
      if (theirsRest.length > 0) {
        marked.push([out.length, out.length + theirsRest.length]);
        out.push(...theirsRest);
      }
      out.push(...minePart.slice(minePart.length - tail));
    }
    position = end;
  }
  for (; position < base.length; position += 1) out.push(base[position]!);

  const last = input.mine === "" ? input.theirs : input.mine;
  const lines = last !== "" && !closed(last) && out.length > 0 ? [...out.slice(0, -1), { text: out[out.length - 1]!.text, ending: "" }] : out;
  const marks = marked.map(([from, to]) => ({ start: from, text: joinLines(lines.slice(from, to)) }));
  return { text: joinLines(lines), marks, coarse: shared.coarse || toMine.coarse || toTheirs.coarse };
}

/**
 * A one-line field: the person's value stays in the field; `other` is the stored value when the other side changed it
 * too, differently, and is to be kept beside the field. Without the read value, any difference counts as both changed.
 */
export function mergeLine(input: LineMergeInput): { readonly text: string; readonly other: string | null } {
  const { base, mine, theirs } = input;
  if (mine === theirs) return { text: mine, other: null };
  if (base !== undefined && theirs === base) return { text: mine, other: null };
  if (base !== undefined && mine === base) return { text: theirs, other: null };
  return { text: mine, other: theirs };
}

/**
 * The marks that still hold in `text` after later edits: one whose lines are still where it says stays; one whose lines
 * moved (the person added or removed lines above) goes to the nearest place they now stand; one whose lines the person
 * changed or deleted is dropped, and one that lies inside another is said once, by the larger. Lines compare by their
 * text: an ending added once something follows does not count.
 */
export function liveMarks(text: string, marks: readonly OtherEditMark[]): OtherEditMark[] {
  const lines = splitLines(text).map(line => line.text);
  const live: OtherEditMark[] = [];
  for (const mark of marks) {
    const wanted = splitLines(mark.text).map(line => line.text);
    if (wanted.length === 0) continue;
    const holdsAt = (at: number) => at >= 0 && at + wanted.length <= lines.length && wanted.every((line, offset) => lines[at + offset] === line);
    let found = -1;
    for (let distance = 0; found < 0 && (mark.start - distance >= 0 || mark.start + distance < lines.length); distance += 1) {
      if (holdsAt(mark.start - distance)) found = mark.start - distance;
      else if (holdsAt(mark.start + distance)) found = mark.start + distance;
    }
    if (found >= 0) live.push(found === mark.start ? mark : { start: found, text: mark.text });
  }
  // A mark inside another (a later merge marked a run that holds an earlier one) is said once, by the larger.
  const size = (mark: OtherEditMark) => splitLines(mark.text).length;
  live.sort((a, b) => a.start - b.start || size(b) - size(a));
  return live.filter((mark, at) => !live.slice(0, at).some(outer => outer.start + size(outer) >= mark.start + size(mark)));
}

/** The lines both texts hold, in order: what stands in for the read text when the caller did not send it. */
function sharedLines(a: string, b: string): { text: string; coarse: boolean } {
  const diff = compareTexts(a, b);
  return { text: joinLines(diff.ops.filter(op => op.kind === "equal").map(op => op.line)), coarse: diff.coarse };
}

/** Each run of changes between unchanged lines, as the base range it replaces and the lines it puts there. */
function hunksOf(side: Hunk["side"], ops: readonly DiffOp[]): Hunk[] {
  const hunks: Hunk[] = [];
  let position = 0;
  let open: Hunk | null = null;
  for (const op of ops) {
    if (op.kind === "equal") {
      open = null;
      position += 1;
      continue;
    }
    if (!open) {
      open = { side, start: position, end: position, lines: [] };
      hunks.push(open);
    }
    if (op.kind === "delete") {
      open.end += 1;
      position += 1;
    } else open.lines.push(op.line);
  }
  return hunks;
}

/** The base lines from `start` to `end` with one side's changes in that range applied. */
function sideRange(base: readonly DiffLine[], hunks: readonly Hunk[], start: number, end: number): DiffLine[] {
  const lines: DiffLine[] = [];
  let position = start;
  for (const hunk of hunks) {
    for (; position < hunk.start; position += 1) lines.push(base[position]!);
    lines.push(...hunk.lines);
    position = hunk.end;
  }
  for (; position < end; position += 1) lines.push(base[position]!);
  return lines;
}

function sameLine(a: DiffLine, b: DiffLine): boolean {
  return a.text === b.text && a.ending === b.ending;
}

function closed(text: string): boolean {
  return text.endsWith("\n") || text.endsWith("\r");
}

function firstEnding(text: string): string | undefined {
  return splitLines(text).find(line => line.ending !== "")?.ending;
}
