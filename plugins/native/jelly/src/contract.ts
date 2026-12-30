/** Jelly's personal calendar and notes, one row per entry. Calendar days are YYYY-MM-DD civil dates; times are minutes after midnight. */
import type { OtherEditMark, RecurrenceRule } from "@molis-ai/molis-work-plugin-sdk";

export const JELLY_PLUGIN_ID = "180d8725-84a4-4575-b313-1b2bc156db5b";
/**
 * `other_name`: the name another writer gave it after the person read it, when the person's save renamed it differently
 * (roadmap item 75). The person's name stays in `name`; this one is shown beside it until the person next saves a name.
 */
export interface JellyCategory { id: string; name: string; color: string; sort_index: number; revision: number; other_name: string | null }
/** An all-day entry has no times. `time_zone` is where its times were meant (an IANA name); `null` is the clock of whichever computer shows it. */
export interface JellySchedule { start_date: string; end_date: string; start_time: number | null; end_time: number | null; time_zone: string | null; reminder_minutes: number | null }
/** One calendar entry. Every write bumps `revision`; a change writes only the fields it changes, on the entry as it is now (C-12 handles devices writing at once). */
export interface JellyItem extends JellySchedule {
  id: string; title: string; kind: "task" | "event"; category_id: string; notes: string;
  completed_at: string | null; revision: number; created_at: string; updated_at: string;
}
/** What one occurrence of a series may change: everything but its identity and its repeat rule. */
export type JellyOccurrencePatch = Partial<Pick<JellyItem, "title" | "kind" | "category_id" | "notes" | "start_date" | "end_date" | "start_time" | "end_time" | "reminder_minutes">>;
/** A repeating entry. The platform's rule says when; `exceptions` and `completions` are keyed by an occurrence's original date. */
export interface JellySeries extends Omit<JellyItem, "completed_at"> {
  rule: RecurrenceRule;
  exceptions: Record<string, { deleted?: true; patch?: JellyOccurrencePatch }>;
  completions: Record<string, string>;
}
/** One day's entry as the calendar shows it: a one-off item, or a series' occurrence (`series_id` and `original_date` set). */
export interface JellyOccurrence extends JellyItem { series_id: string | null; original_date: string | null }
/**
 * A plain-text or Markdown note, kept for a day or on its own. A save made on an older read merges by line (roadmap item
 * 75): `body_marks` are the lines another writer put in that the person had not seen, kept right after the person's
 * version (each write keeps only those still in the body), and `other_title` is another writer's title when both changed
 * it differently (cleared by the person's next title save). Neither is written into the title or body.
 */
export interface JellyNote { id: string; title: string; body: string; day: string | null; revision: number; created_at: string; updated_at: string; other_title: string | null; body_marks: OtherEditMark[] }
export type JellyRestoreRows = { categories?: JellyCategory[]; items?: JellyItem[]; series?: JellySeries[]; notes?: JellyNote[] };
/** Pass the receipt returned by the removing action back to restore, including checks for rows it modified in place. */
export type JellyRestoreReceipt = JellyRestoreRows & { modified?: { kind: "item" | "series"; id: string; digest: string }[] };
/** What a change that made or edited rows replaced. `after` names every row it wrote as it left it (null: gone); one with no row here was made by it. */
export type JellyUndoReceipt = JellyRestoreRows & { after: { kind: "category" | "item" | "series" | "note"; id: string; digest: string | null }[] };
