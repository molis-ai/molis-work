import type { RealtimeDraftEdit, RealtimeDraftSpan } from "@molis-ai/molis-work-contracts/platform/realtime";
import { isHistoryTransaction } from "prosemirror-history";
import type { Transaction } from "prosemirror-state";

export type TitleInput = {before: string; end: number; inserted: string};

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
    const {before, end, inserted} = input;
    const from = end - inserted.length, priorEnd = before.length - (title.length - end);
    if (from < 0 || priorEnd < from || before.slice(0,from)+inserted+before.slice(priorEnd) !== title) return [];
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
          const text = doc.textBetween(nextFrom,nextTo,"\n");
          if (text && typed.includes(text)) this.add(id,{field:"body",from:nextFrom,text});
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
