import type { DiffLine, DiffOp, TextDiff, TextDiffRow, SplitPair } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { AgentTextReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * How much work one comparison may do (L5-08). Two middles whose line counts multiply to `DIFF_STEP_BUDGET` or less are
 * always lined up exactly. Larger ones may take a number of steps that grows with their length, up to a ceiling: enough
 * for long texts that differ in a few thousand lines, while an unrelated pair stops early.
 */
export const DIFF_STEP_BUDGET = 200_000;
const DIFF_STEPS_PER_LINE = 100;
const DIFF_STEP_CEILING = 4_000_000;

export function splitLines(text: string): DiffLine[] {
  if (text.length === 0) return [];
  const lines: DiffLine[] = [];
  let index = 0;
  while (index < text.length) {
    const start = index;
    while (index < text.length && text[index] !== "\n" && text[index] !== "\r") index += 1;
    const content = text.slice(start, index);
    let ending = "";
    if (index < text.length) {
      if (text[index] === "\r" && text[index + 1] === "\n") {
        ending = "\r\n";
        index += 2;
      } else {
        ending = text[index]!;
        index += 1;
      }
    }
    lines.push({ text: content, ending });
  }
  return lines;
}

export function joinLines(lines: readonly DiffLine[]): string {
  let text = "";
  for (const line of lines) text += line.text + line.ending;
  return text;
}

/** Rebuild both sides from the ops, so a round trip can be asserted. */
export function reconstructSides(ops: readonly DiffOp[]): { before: string; after: string } {
  const before: DiffLine[] = [];
  const after: DiffLine[] = [];
  for (const op of ops) {
    if (op.kind !== "insert") before.push(op.line);
    if (op.kind !== "delete") after.push(op.line);
  }
  return { before: joinLines(before), after: joinLines(after) };
}

/**
 * Identity of a line, ending included — which is what keeps CRLF visible.
 *
 * Putting the ending first needs no separator: it is made only of CR and LF,
 * and `splitLines` guarantees the text contains neither, so the boundary is
 * exactly where the leading run of CR/LF stops. Two different lines therefore
 * cannot collide on one key.
 */
function lineKey(line: DiffLine): string {
  return line.ending + line.text;
}

export function compareTexts(before: string, after: string): TextDiff {
  if (before === after) {
    const lines = splitLines(before);
    return {
      identical: true,
      empty: before.length === 0,
      coarse: false,
      ops: lines.map((line, index) => ({
        kind: "equal" as const,
        line,
        before: index + 1,
        after: index + 1,
      })),
    };
  }

  return compareChangedLines(splitLines(before), splitLines(after));
}

/** Compare two different texts after the caller has chosen its line boundaries. */
export function compareChangedLines(a: DiffLine[], b: DiffLine[]): TextDiff {
  const keysA = a.map(lineKey);
  const keysB = b.map(lineKey);
  let a0 = 0;
  let a1 = a.length;
  let b0 = 0;
  let b1 = b.length;
  const head: DiffOp[] = [];
  while (a0 < a1 && b0 < b1 && keysA[a0] === keysB[b0]) {
    head.push({ kind: "equal", line: a[a0]!, before: a0 + 1, after: b0 + 1 });
    a0 += 1;
    b0 += 1;
  }
  const tail: DiffOp[] = [];
  while (a0 < a1 && b0 < b1 && keysA[a1 - 1] === keysB[b1 - 1]) {
    a1 -= 1;
    b1 -= 1;
    tail.push({ kind: "equal", line: a[a1]!, before: a1 + 1, after: b1 + 1 });
  }
  tail.reverse();
  const middle = diffMiddle(a, b, keysA, keysB, a0, a1, b0, b1);
  return {
    identical: false,
    empty: false,
    coarse: middle.coarse,
    ops: [...head, ...middle.ops, ...tail],
  };
}

function diffMiddle(
  a: readonly DiffLine[],
  b: readonly DiffLine[],
  keysA: readonly string[],
  keysB: readonly string[],
  a0: number,
  a1: number,
  b0: number,
  b1: number,
): { coarse: boolean; ops: DiffOp[] } {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) return { coarse: false, ops: insertRange(b, b0, b1) };
  if (m === 0) return { coarse: false, ops: deleteRange(a, a0, a1) };
  const matches = matchLines(keysA.slice(a0, a1), keysB.slice(b0, b1));
  if (!matches) return { coarse: true, ops: [...deleteRange(a, a0, a1), ...insertRange(b, b0, b1)] };

  const ops: DiffOp[] = [];
  let i = a0;
  let j = b0;
  for (const [x, y] of matches) {
    for (; i < a0 + x; i += 1) ops.push({ kind: "delete", line: a[i]!, before: i + 1 });
    for (; j < b0 + y; j += 1) ops.push({ kind: "insert", line: b[j]!, after: j + 1 });
    ops.push({ kind: "equal", line: a[i]!, before: i + 1, after: j + 1 });
    i += 1;
    j += 1;
  }
  return { coarse: false, ops: [...ops, ...deleteRange(a, i, a1), ...insertRange(b, j, b1)] };
}

/** The longest sequence of lines both sides hold in the same order, as index pairs; null when lining them up is past the budget. */
function matchLines(a: readonly string[], b: readonly string[]): Array<readonly [number, number]> | null {
  const small = a.length * b.length <= DIFF_STEP_BUDGET;
  // A line only one side holds matches nothing. Leaving it out keeps the cost to the lines that could.
  const ids = new Map<string, number>();
  for (const key of b) if (!ids.has(key)) ids.set(key, ids.size);
  const inA = new Set(a);
  const atA = a.flatMap((key, index) => ids.has(key) ? [index] : []);
  const atB = b.flatMap((key, index) => inA.has(key) ? [index] : []);
  if (atA.length === 0) return small ? [] : null;

  const swap = atA.length > atB.length;
  const [short, long] = swap ? [atB, atA] : [atA, atB];
  const s = Int32Array.from(short, index => ids.get((swap ? b : a)[index]!)!);
  const l = Int32Array.from(long, index => ids.get((swap ? a : b)[index]!)!);
  const budget = small ? Infinity : Math.max(DIFF_STEP_BUDGET, Math.min(DIFF_STEP_CEILING, DIFF_STEPS_PER_LINE * (a.length + b.length)));
  const runs = matchingRuns(s, l, budget);
  if (!runs) return null;
  const matches: Array<readonly [number, number]> = [];
  for (const [x, y, length] of runs) {
    for (let at = 0; at < length; at += 1) {
      const [i, j] = [short[x + at]!, long[y + at]!];
      matches.push(swap ? [j, i] : [i, j]);
    }
  }
  return matches;
}

/**
 * Wu, Manber, Myers and Miller's O(NP) comparison: `p` is how many lines of the shorter side stay unmatched, and for each
 * `p` every diagonal `k = y - x` in reach goes as far as it can. The cost follows the number of differences rather than
 * the product of the lengths. Only runs of equal lines are kept, each as four numbers (`y`, `k`, its length, the run before it)
 * in one array of integers: a hard pair of texts can leave a million of them. Null when `budget` runs out.
 */
function matchingRuns(short: Int32Array, long: Int32Array, budget: number): Array<readonly [x: number, y: number, length: number]> | null {
  const delta = long.length - short.length;
  const origin = short.length + 1;
  const furthest = new Int32Array(short.length + long.length + 3).fill(-1);
  const lastRun = new Int32Array(furthest.length).fill(-1);
  let runs = new Int32Array(4096);
  let used = 0;
  let steps = 0;
  const advance = (k: number) => {
    const at = origin + k;
    const fromLong = furthest[at - 1]! + 1 > furthest[at + 1]!;
    const start = fromLong ? furthest[at - 1]! + 1 : furthest[at + 1]!;
    let y = start;
    while (y < long.length && y - k < short.length && short[y - k] === long[y]) y += 1;
    const previous = lastRun[fromLong ? at - 1 : at + 1]!;
    furthest[at] = y;
    lastRun[at] = previous;
    steps += 1 + y - start;
    if (y === start) return;
    if (used === runs.length) {
      const grown = new Int32Array(runs.length * 2);
      grown.set(runs);
      runs = grown;
    }
    runs[used] = start;
    runs[used + 1] = k;
    runs[used + 2] = y - start;
    runs[used + 3] = previous;
    lastRun[at] = used;
    used += 4;
  };
  for (let p = 0; furthest[origin + delta] !== long.length; p += 1) {
    for (let k = -p; k < delta && steps <= budget; k += 1) advance(k);
    for (let k = delta + p; k > delta && steps <= budget; k -= 1) advance(k);
    if (steps > budget) return null;
    advance(delta);
  }
  const path: Array<readonly [number, number, number]> = [];
  for (let at = lastRun[origin + delta]!; at >= 0; at = runs[at + 3]!) {
    const y = runs[at]!;
    path.push([y - runs[at + 1]!, y, runs[at + 2]!]);
  }
  return path.reverse();
}

function deleteRange(lines: readonly DiffLine[], start: number, end: number): DiffOp[] {
  const ops: DiffOp[] = [];
  for (let index = start; index < end; index += 1) {
    ops.push({ kind: "delete", line: lines[index]!, before: index + 1 });
  }
  return ops;
}

function insertRange(lines: readonly DiffLine[], start: number, end: number): DiffOp[] {
  const ops: DiffOp[] = [];
  for (let index = start; index < end; index += 1) {
    ops.push({ kind: "insert", line: lines[index]!, after: index + 1 });
  }
  return ops;
}

export function textDiffRow(op: DiffOp): TextDiffRow {
  return {
    kind: op.kind,
    before_number: op.kind === "insert" ? undefined : op.before,
    after_number: op.kind === "delete" ? undefined : op.after,
    text: op.line.text,
    ending: op.line.ending,
  };
}

/** What a line of a comparison is marked with, beside its text. */
export const DIFF_SIGN: Readonly<Record<DiffOp["kind"], string>> = { insert: "+", delete: "−", equal: " " };

/**
 * How a line of a comparison ends when that is not the ordinary row break: a changed terminator is part of the change and would otherwise look
 * identical. `none`: the words for a last line without one.
 */
export function diffLineEnding(op: DiffOp, none: string): string {
  const { ending } = op.line;
  // R8: CR and CRLF are standard line terminators. LF is the ordinary row break in a unified diff.
  return ending === "\n" ? "" : ending === "\r\n" ? "CRLF" : ending === "\r" ? "CR" : none;
}

// R8: C6 permits a first view of 600 lines. It is a display page size; every line stays reachable.
export const DIFF_PAGE_LINES = 600;

/** A whole comparison as plain text, page after page: every line of it is on one of them. `noNewline`: as in `diffLineEnding`. */
export function textDiffPages(diff: TextDiff, noNewline: string): Array<{ first: number; last: number; total: number; text: string }> {
  const total = diff.ops.length, size = DIFF_PAGE_LINES;
  return Array.from({ length: Math.ceil(total / size) }, (_, page) => {
    const rows = diff.ops.slice(page * size, (page + 1) * size);
    return { first: page * size + 1, last: page * size + rows.length, total, text: rows.map(op => {
      const ending = diffLineEnding(op, noNewline);
      return `${DIFF_SIGN[op.kind]} ${op.line.text}${ending ? `\n\\ ${ending}` : ""}`;
    }).join("\n") };
  });
}

/**
 * Collect a run of changes into two columns and zip them.
 *
 * Pairing adjacent delete/insert one at a time would align `A,B` deleted and
 * `C,D` inserted as (A,C), then B alone, then D alone. Collecting the whole run
 * first aligns (A,C) and (B,D), which is what the change actually looks like.
 */
export function alignSplitRows(rows: readonly TextDiffRow[]): SplitPair[] {
  const pairs: SplitPair[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index]!;
    if (row.kind === "equal") {
      pairs.push({ left: row, right: row });
      index += 1;
      continue;
    }
    const deletions: TextDiffRow[] = [];
    const insertions: TextDiffRow[] = [];
    while (index < rows.length && rows[index]!.kind !== "equal") {
      const current = rows[index]!;
      if (current.kind === "delete") deletions.push(current);
      else insertions.push(current);
      index += 1;
    }
    const count = Math.max(deletions.length, insertions.length);
    for (let offset = 0; offset < count; offset += 1) {
      pairs.push({ left: deletions[offset], right: insertions[offset] });
    }
  }
  return pairs;
}

export interface ReviewTextChange {
  readonly proposed: TextDiff;
  readonly asWritten?: TextDiff;
}

/** C-08: both the card and the approval owner must be able to produce the change from the original proposal. */
export function reviewTextChange(document: AgentTextReviewDocument): ReviewTextChange | null {
  if (typeof document.target_path !== "string" || typeof document.exists !== "boolean" || typeof document.after_text !== "string"
    || (document.workspace_path !== undefined && typeof document.workspace_path !== "string")
    || (document.exists ? typeof document.before_text !== "string" : document.before_text !== null)) return null;
  const before = document.before_text ?? "";
  const formatting = document.checks?.formatting;
  try {
    if (formatting?.state === "formatted" && typeof formatting.as_written !== "string") return null;
    return { proposed: compareTexts(before, document.after_text),
      ...(formatting?.state === "formatted" ? { asWritten: compareTexts(before, formatting.as_written) } : {}) };
  } catch {
    return null;
  }
}
