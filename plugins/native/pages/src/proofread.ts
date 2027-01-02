import type { Mark, Node } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";

export interface ProofreadSegment {
  /** Document positions of the trimmed text core inside one contiguous inline text run. */
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const MAX_LCS_CELLS = 200_000;

/**
 * Collect every editable inline text run outside code blocks. Splitting around inline atoms
 * (hard breaks, page mentions) and descending into containers/tables keeps non-text nodes untouched.
 */
export function collectProofreadSegments(doc: Node): ProofreadSegment[] {
  const segments: ProofreadSegment[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (!node.isTextblock) return true;
    let runStart = -1;
    let runText = "";
    const flush = () => {
      if (runStart < 0) return;
      const leading = runText.length - runText.trimStart().length;
      const trimmed = runText.trim();
      if (trimmed) {
        const from = pos + 1 + runStart + leading;
        segments.push({ from, to: from + trimmed.length, text: trimmed });
      }
      runStart = -1;
      runText = "";
    };
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        if (runStart < 0) runStart = offset;
        runText += child.text;
      } else {
        flush();
      }
    });
    flush();
    return false;
  });
  return segments;
}

export function proofreadSourceText(doc: Node): string {
  return collectProofreadSegments(doc).map(segment => segment.text).join("\n\n");
}

// A text node can contain its own blank lines. Split the two sides alike but never
// replace a source separator or the whitespace around it with the model's formatting.
function proofreadParts(source: string, at = 0): ProofreadSegment[] {
  const parts: ProofreadSegment[] = [];
  for (const part of source.split(/((?:\r\n|\r(?!\n)|\n){2,})/u)) {
    const text = part.trim();
    if (text) {
      const from = at + part.indexOf(text);
      parts.push({ text, from, to: from + text.length });
    }
    at += part.length;
  }
  return parts;
}

function codePoints(value: string): { chars: string[]; offsets: number[] } {
  const chars: string[] = [];
  const offsets: number[] = [0];
  let offset = 0;
  for (const ch of value) {
    chars.push(ch);
    offset += ch.length;
    offsets.push(offset);
  }
  return { chars, offsets };
}

/** Minimal UTF-16-safe edit hunks transforming `before` into `after` without splitting surrogate pairs. */
function diffTextEdits(before: string, after: string): TextEdit[] {
  if (before === after) return [];
  const a = codePoints(before);
  const b = codePoints(after);
  let prefix = 0;
  while (prefix < a.chars.length && prefix < b.chars.length && a.chars[prefix] === b.chars[prefix]) prefix += 1;
  let aEnd = a.chars.length;
  let bEnd = b.chars.length;
  while (aEnd > prefix && bEnd > prefix && a.chars[aEnd - 1] === b.chars[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  if (prefix === aEnd) {
    const at = a.offsets[prefix]!;
    return [{ start: at, end: at, text: after.slice(b.offsets[prefix], b.offsets[bEnd]) }];
  }
  if (prefix === bEnd) {
    return [{ start: a.offsets[prefix]!, end: a.offsets[aEnd]!, text: "" }];
  }
  const m = aEnd - prefix;
  const n = bEnd - prefix;
  if (m * n > MAX_LCS_CELLS) {
    return [{ start: a.offsets[prefix]!, end: a.offsets[aEnd]!, text: after.slice(b.offsets[prefix], b.offsets[bEnd]) }];
  }
  const width = n + 1;
  const dp = new Int32Array((m + 1) * width);
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i * width + j] = a.chars[prefix + i] === b.chars[prefix + j]
        ? dp[(i + 1) * width + j + 1]! + 1
        : Math.max(dp[(i + 1) * width + j]!, dp[i * width + j + 1]!);
    }
  }
  const edits: TextEdit[] = [];
  let pending: { start: number; end: number; text: string } | null = null;
  const flush = () => {
    if (pending) {
      edits.push(pending);
      pending = null;
    }
  };
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && a.chars[prefix + i] === b.chars[prefix + j]) {
      flush();
      i += 1;
      j += 1;
    } else if (i < m && (j === n || dp[(i + 1) * width + j]! >= dp[i * width + j + 1]!)) {
      pending ??= { start: a.offsets[prefix + i]!, end: a.offsets[prefix + i]!, text: "" };
      pending.end = a.offsets[prefix + i + 1]!;
      i += 1;
    } else {
      pending ??= { start: a.offsets[prefix + i]!, end: a.offsets[prefix + i]!, text: "" };
      pending.text += b.chars[prefix + j]!;
      j += 1;
    }
  }
  flush();
  return edits;
}

function marksForEdit(doc: Node, from: number, to: number): readonly Mark[] {
  if (to > from) {
    let found: readonly Mark[] | undefined;
    doc.nodesBetween(from, to, node => {
      if (found !== undefined) return false;
      if (node.isText) {
        found = node.marks;
        return false;
      }
      return true;
    });
    return found ?? [];
  }
  const $pos = doc.resolve(from);
  const before = $pos.nodeBefore?.isText ? $pos.nodeBefore.marks : [];
  const after = $pos.nodeAfter?.isText ? $pos.nodeAfter.marks : [];
  return before.filter(mark => mark.type.spec.inclusive !== false || after.some(other => other.eq(mark)));
}

/**
 * Patch proofread corrections directly into matching text runs so headings, lists, tables,
 * code blocks, images, cards, block IDs, inline atoms and marks stay intact.
 */
export function applyProofreadToTransaction(
  tr: Transaction, revised: string, { from, to } = { from: 0, to: tr.doc.content.size },
): { ok: true; changed: boolean } | { ok: false; reason: "structure_mismatch" } {
  const doc = tr.doc;
  // New paragraphs before or after the frozen document were never part of the request.
  const segments = collectProofreadSegments(doc).flatMap(segment =>
    segment.from >= from && segment.to <= to ? proofreadParts(segment.text, segment.from) : []);
  if (!segments.length) return { ok: true, changed: false };
  const parts = proofreadParts(revised);
  if (parts.length !== segments.length) return { ok: false, reason: "structure_mismatch" };
  const edits: Array<{ from: number; to: number; text: string }> = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const breaks = segment.text.match(/\r\n?|\n/gu);
    let line = 0;
    const next = parts[index]!.text.replace(/\r\n?|\n/gu, match => breaks?.[line++] ?? match);
    if (next === segment.text) continue;
    for (const edit of diffTextEdits(segment.text, next)) {
      edits.push({ from: segment.from + edit.start, to: segment.from + edit.end, text: edit.text });
    }
  }
  edits.sort((left, right) => right.from - left.from || right.to - left.to);
  for (const edit of edits) {
    if (!edit.text) tr.delete(edit.from, edit.to);
    else tr.replaceWith(edit.from, edit.to, doc.type.schema.text(edit.text, marksForEdit(doc, edit.from, edit.to)));
  }
  return { ok: true, changed: tr.docChanged };
}
