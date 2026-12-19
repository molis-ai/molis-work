import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { JellyCategory, JellyItem, JellyNote, JellyOccurrence, JellySeries } from "../contract.js";

export type { JellyCategory, JellyItem, JellyNote, JellyOccurrence, JellySeries };
/** What the workbench hands the Jelly page: its own actions, the shared toast (with 「撤销」), and how a refused read is said. */
type PageHost = UiPluginClientHost<HTMLElement, HTMLDialogElement>;
export type JellyHost = Pick<PageHost, "root" | "scope" | "invokeAction" | "showToast" | "readRefusal" | "onRefresh" | "confirmBox">;
/** A failed action: the Host's Error with its `code`, HTTP `status` and, for a conflict, which row and its revision now. */
export type Failure = Error & { status?: number; code?: string; details?: { id?: string; revision?: number } };
export type NoteSummary = Pick<JellyNote, "id" | "title" | "day" | "revision" | "updated_at"> & { /** What lists call it: its title, or its first line. */ name: string; excerpt: string };
export type { JellyRestoreRows as Rows, JellyRestoreReceipt } from "../contract.js";
export type Scope = "onlyThis" | "thisAndFuture" | "all";

/** The entry being written in the side panel: a new one, a one-off entry, or one occurrence of a series. */
export interface Draft {
  occurrence: JellyOccurrence | null;
  title: string; kind: "task" | "event"; allDay: boolean;
  start_date: string; end_date: string; start_time: string; end_time: string; reminder_minutes: string;
  originalRule?: { weekdays: number[]; until: string };
  repeat: boolean; weekdays: number[]; until: string;
  category_id: string; notes: string; scope: Scope;
  /** Set when the save met a newer version of this entry: the page says so and offers the latest. */
  conflict: boolean; error: unknown; busy: boolean;
  /** The field the error is about, by its name in the form. */
  invalid?: string;
  /** What the form held when it opened, to tell whether leaving it loses anything. */
  opened: string;
}

/** A note open for writing, in the day rail or on the notes tab. Saved a moment after typing stops. */
/** `open`: a new note is being written (its editor shows before anything is typed). */
/**
 * `base`: what the text being edited stands on when that is not `note` — the person typed on while a save that merged in
 * another writer's lines was under way, so the next save sends this read and the store merges again (roadmap item 75).
 */
export interface NoteEditor { note: JellyNote | null; day: string | null; body: string; dirty: boolean; saving: boolean; conflict: boolean; timer: number; /** The last save did not go through: the words are only on screen. */ failed?: boolean; open?: boolean; base?: { revision: number; body: string } }

export interface JellyState {
  tab: "calendar" | "notes"; mode: "month" | "week" | "list";
  /** The day the period is drawn around and the day the rail shows. */
  anchor: string; selected: string;
  categories: JellyCategory[]; occurrences: JellyOccurrence[]; loaded: { start: string; end: string } | null;
  filter: Set<string>; query: string;
  load: "loading" | "ready" | "failed"; error: unknown;
  draft: Draft | null;
  /** The rail's note for the selected day and the notes tab's open note. */
  dayNote: NoteEditor; note: NoteEditor;
  notes: NoteSummary[]; notesCursor: string | null; noteQuery: string; noteRead: boolean; /** The list has been read once, so an empty one is empty. */ notesRead: boolean;
  categoriesOpen: boolean;
  /** Keep the refused read until the next click so a repaint keeps its diagnostic controls. */
  notice: { error: unknown } | null;
}
