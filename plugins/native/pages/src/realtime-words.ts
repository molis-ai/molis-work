import type { RealtimeDraftEdit, RealtimeDraftSpan } from "@molis-ai/molis-work-contracts/platform/realtime";
import { isHistoryTransaction } from "prosemirror-history";
import type { Transaction } from "prosemirror-state";

export type TitleInput = {before: string; end: number; inserted: string | null; start?: number};

function normalizeWhitespace(value: string): string {
  return value.replace(/\r\n?/gu, "\n").replace(/[ \t\u00a0]+/gu, " ");
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower === "nbsp") return " ";
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

function stripHtmlText(value: string): string {
  const withoutBlocks = value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, "");
  const withBreaks = withoutBlocks.replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote)\b[^>]*>/giu, "\n");
  return normalizeWhitespace(decodeHtmlEntities(withBreaks.replace(/<[^>]+>/gu, "")));
}

function candidateTypedSources(typed: string): string[] {
  const normalized = normalizeWhitespace(typed);
  const sources = [normalized];
  const unescaped = normalized.replace(/\\([\\`*_{}[\]()#+\-.!>~|])/gu, "$1");
  if (unescaped !== normalized) sources.push(unescaped);
  if (/<[a-z!/][^>]*>/iu.test(normalized)) {
    const stripped = stripHtmlText(normalized);
    if (stripped) sources.push(stripped);
  }
  return sources;
}

function orderedInSource(pieces: readonly string[], source: string): boolean {
  let cursor = 0;
  for (const piece of pieces) {
    const found = source.indexOf(piece, cursor);
    if (found < 0) return false;
    cursor = found + piece.length;
  }
  return true;
}

function matchesTypedSlice(doc: Transaction["doc"], nextFrom: number, nextTo: number, text: string, typed: string): boolean {
  const sources = candidateTypedSources(typed);
  const normalizedText = normalizeWhitespace(text);
  if (sources.some(source => source.includes(normalizedText))) return true;
  const pieces: string[] = [];
  doc.nodesBetween(nextFrom, nextTo, (node, pos) => {
    if (!node.isText || !node.text) return;
    const start = Math.max(0, nextFrom - pos);
    const end = Math.min(node.text.length, nextTo - pos);
    if (end <= start) return;
    for (const part of normalizeWhitespace(node.text.slice(start, end)).split("\n")) {
      const piece = part.trim();
      if (piece) pieces.push(piece);
    }
  });
  return pieces.length > 0 && sources.some(source => orderedInSource(pieces, source));
}

/** Ranges refer to the original human operation, even after a later edit splits one in two.
 * Never derive authorship from the room document or the editor's full before/after text. */
export class PendingWords {
  private readonly ranges = new Map<string, RealtimeDraftSpan[]>();
  private readonly changed = new Set<string>();
  restore(id: string, spans: RealtimeDraftSpan[]) { if (spans.length) this.ranges.set(id, spans); }
  acknowledge(id: string) { this.ranges.delete(id); this.changed.delete(id); }

  private changes(): RealtimeDraftEdit[] {
    const edits = Array.from(this.changed, id => ({id, spans: this.ranges.get(id) ?? []}));
    this.changed.clear();
    return edits;
  }

  private replace(field: string, start: number, end: number, size: number) {
    const shift = size - (end - start);
    for (const [id, spans] of this.ranges) {
      const kept: RealtimeDraftSpan[] = [];
      let moved = false;
      for (const span of spans) {
        const {from, text} = span;
        const to = from + text.length;
        if (field !== span.field || to <= start || from >= end && !shift) { kept.push(span); continue; }
        moved = true;
        if (from < start) kept.push({field,from,text:text.slice(0,start-from)});
        if (to > end) kept.push({field,from:Math.max(from,end)+shift,text:text.slice(Math.max(0,end-from))});
      }
      if (moved) {
        this.changed.add(id);
        if (kept.length) this.ranges.set(id, kept);
        else this.ranges.delete(id);
      }
    }
  }

  private add(id: string, span: RealtimeDraftSpan) {
    this.changed.add(id);
    const ranges = this.ranges.get(id) ?? [];
    ranges.push(span);
    this.ranges.set(id,ranges);
  }

  title(id: string, title: string, input?: TitleInput) {
    if (!input) return [];
    const {before, end} = input;
    const priorEnd = before.length - (title.length - end);
    if (end < 0 || end > title.length || priorEnd < 0 || priorEnd > before.length) return [];
    let inserted = input.inserted ?? "";
    let from = input.inserted === null ? -1 : end - inserted.length;
    if (input.inserted === null || from < 0 || priorEnd < from || before.slice(0, from) + inserted + before.slice(priorEnd) !== title) {
      // Paste, drop, or IME commits on <input> often deliver `InputEvent.data === null`; derive the exact span from the trusted before/after boundaries.
      if (before.slice(priorEnd) !== title.slice(end)) return [];
      if (input.start !== undefined && input.start >= 0 && input.start <= priorEnd && input.start <= end
        && before.slice(0, input.start) === title.slice(0, input.start)) {
        from = input.start;
      } else {
        from = 0;
        while (from < priorEnd && from < end && before[from] === title[from]) from += 1;
      }
      // Two different emoji may start with the same UTF-16 unit. Keep the whole inserted character.
      if (from > 0 && from < end && title.codePointAt(from - 1)! > 0xffff) from -= 1;
      inserted = title.slice(from, end);
      if (before.slice(0, from) + inserted + before.slice(priorEnd) !== title) return [];
    }
    this.replace("title",from,priorEnd,inserted.length);
    if (inserted) this.add(id,{field:"title",from,text:inserted});
    return this.changes();
  }

  body(id: string, transactions: readonly Transaction[], input?: string) {
    for (const tr of transactions) {
      const typed = !isHistoryTransaction(tr) && !tr.getMeta("pages-absorbed-blocks") ? input : undefined;
      tr.steps.forEach((step,i) => {
        const doc = tr.docs[i+1] ?? tr.doc;
        step.getMap().forEach((from,to,nextFrom,nextTo) => {
          // Earlier replacements in the same step have already shifted the following ranges.
          this.replace("body",nextFrom,nextFrom+to-from,nextTo-nextFrom);
          if (!typed || nextTo === nextFrom) return;
          // A line break in plain text spans two structural positions between paragraphs (more inside lists).
          // Keep the editor positions of the actual text so a later edit removes only the characters it touched.
          const spans: RealtimeDraftSpan[] = [];
          let first = true;
          doc.nodesBetween(nextFrom, nextTo, (node, pos) => {
            if (node.isTextblock) {
              if (!first) spans.push({ field: "body", from: pos, text: "\n" });
              first = false;
            } else if (node.type.name === "hard_break") {
              spans.push({ field: "body", from: pos, text: "\n" });
            } else if (node.text) {
              const start = Math.max(pos, nextFrom);
              spans.push({ field: "body", from: start, text: node.text.slice(start - pos, nextTo - pos) });
            }
          });
          const text = spans.map(span => span.text).join("");
          if (text && matchesTypedSlice(doc, nextFrom, nextTo, text, typed)) for (const span of spans) this.add(id, span);
        });
      });
    }
    return this.changes();
  }

  /** Rebase positions during replay. No text from the remote transaction becomes a local contribution. */
  rebase(start: number, end: number, nextEnd: number) {
    this.replace("body",start,end,nextEnd-start);
  }
}
