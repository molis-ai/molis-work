import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { seriesRule } from "../series-rule.js";
import { sameRecurrenceDays } from "@molis-ai/molis-work-plugin-sdk/recurrence";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { RecurrenceRule } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { activeUiIntlLocale, addLocalDays, dateArg, firstDayOfWeek, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { JellyCategory, JellyItem, JellyNote, JellyOccurrence, JellyRestoreReceipt, JellyRestoreRows, JellySeries } from "../contract.js";

export type { JellyCategory, JellyItem, JellyNote, JellyOccurrence, JellyRestoreReceipt, JellyRestoreRows as Rows, JellySeries };
/** What the workbench hands the Jelly page: its own actions, the shared toast (with 「撤销」), and how a refused read is said. */
type PageHost = UiPluginClientHost<HTMLElement, HTMLDialogElement>;
export type JellyHost = Pick<PageHost, "root" | "scope" | "invokeAction" | "actionAvailability" | "showToast" | "readRefusal" | "onRefresh" | "confirmBox">;
/** A failed action: the Host's Error with its `code`, HTTP `status` and, for a conflict, which row and its revision now. */
export type Failure = Error & { status?: number; code?: string; details?: { id?: string; revision?: number } };
export type NoteSummary = Pick<JellyNote, "id" | "title" | "day" | "revision" | "updated_at"> & { /** What lists call it: its title, or its first line. */ name: string; excerpt: string };
export type Scope = "onlyThis" | "thisAndFuture";

/** The entry being written in the side panel: a new one, a one-off entry, or one occurrence of a series. */
export interface Draft {
  occurrence: JellyOccurrence | null;
  title: string; kind: "task" | "event"; allDay: boolean;
  start_date: string; end_date: string; start_time: string; end_time: string; reminder_minutes: string;
  /** The series the occurrence is one of, as read: what a changed rule is compared with. */
  series?: JellySeries;
  /** How it repeats, or null when it does not. `zone`: the clock its times follow; null is this computer's. */
  rule: RecurrenceRule | null; zone: string | null;
  /** The repeat editor stands in for the form while it is open. */
  editingRepeat: boolean;
  repeatSave?: { written: string; request_id: string };
  category_id: string; notes: string;
  /** Set when the save met a newer version of this entry: the page says so and offers the latest. */
  conflict: boolean; error: unknown; busy: boolean;
  /** The field the error is about, by its name in the form. */
  invalid?: string;
  /** What the form held when it opened, to tell whether leaving it loses anything. */
  opened: string;
}

export function ruleChanged({ series, rule, zone }: Draft): boolean {
  return !!series && !!rule && (!sameRecurrenceDays(rule, series.rule) || rule.until !== series.rule.until
    || rule.count !== series.rule.count || zone !== series.time_zone);
}

/** Changing a rule always applies to this occurrence and the ones after it. */
export function repeatPreview(draft: Draft, proposed: RecurrenceRule) {
  const { series, occurrence } = draft;
  if (!series || !occurrence?.original_date) return;
  const moved = (Date.parse(draft.start_date) - Date.parse(occurrence.start_date)) / 86_400_000;
  const { rule, dateOf } = seriesRule(series, occurrence.original_date, "thisAndFuture", proposed, day => addLocalDays(day, moved));
  return { rule, start: dateOf(occurrence.original_date) ?? draft.start_date };
}

/**
 * A note open for writing, in the day rail or on the notes tab. Saved a moment after typing stops.
 * `base` holds the prior read when typing continued during a merging save (roadmap item 75).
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
  /** The list's selected entries, by occurrence id. */
  picked: Set<string>;
  /** Keep the refused read until the next click so a repaint keeps its diagnostic controls. */
  notice: { error: unknown } | null;
}

const uiText = globalThis.t;

/** The page's own actions. */
const JELLY_ACTIONS = [
  "jelly.calendar.list",
  "jelly.item.get",
  "jelly.note.days",
  "jelly.note.list",
  "jelly.note.get",
  "jelly.item.create",
  "jelly.item.update",
  "jelly.item.delete",
  "jelly.item.repeat",
  "jelly.series.stop",
  "jelly.series.resume",
  "jelly.series.create",
  "jelly.series.update",
  "jelly.series.delete",
  "jelly.entries.change",
  "jelly.entries.delete",
  "jelly.item.discard",
  "jelly.category.save",
  "jelly.category.delete",
  "jelly.note.save",
  "jelly.note.delete",
  "jelly.restore",
] as const;
export type JellyAction = typeof JELLY_ACTIONS[number];

/** One action call. A refusal for who-may-read reasons is said as the platform says it; a conflict keeps which row and its revision. */
export async function call<O>(host: JellyHost, capability: JellyAction, input: unknown): Promise<O> {
  try {
    return await host.invokeAction<O>({ capability_id: capability }, input);
  } catch (error) {
    if (isAbort(error)) throw error;
    const failure = (
      error && typeof error === "object" ? error : new Error(uiText.text("jelly.error.action-failed"))
    ) as Failure & { body?: { details?: Failure["details"] } };
    if (failure.body?.details && !failure.details) failure.details = failure.body.details;
    const refusal = host.readRefusal(failure.status ?? 0, failure.code);
    if (refusal) failure.message = refusal;
    else if (!failure.message) failure.message = uiText.text("jelly.error.action-failed");
    throw failure;
  }
}

/** Calendar grids need every row in their period. The notes list asks for just the portion the person has opened. */
export async function readPages<T>(read: (cursor: string | null) => Promise<Page<T>>, current: () => boolean,
  cursor: string | null = null, minimum = Infinity): Promise<Page<T> | null> {
  const items: T[] = [];
  do {
    if (!current()) return null;
    const page = await read(cursor);
    if (!current()) return null;
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null && items.length < minimum);
  return { items, next_cursor: cursor };
}
export const isConflict = (error: unknown): boolean => {
  const code = (error as Failure | null)?.code;
  return code === "jelly.conflict" || code === "jelly.not_found";
};

export const dayDate = (key: string): Date => new Date(`${key}T12:00:00`);
export const dayOffset = (from: string, to: string): number =>
  Math.round((dayDate(to).getTime() - dayDate(from).getTime()) / 86400000);
/** 1 is Monday, 7 Sunday, as Jelly's repeat rules store them. */
export const isoWeekday = (key: string): number => dayDate(key).getDay() || 7;
/** The first day, in the UI language's week, of the week `key` is in. */
export const weekStart = (key: string, locale = activeUiIntlLocale()): string =>
  addLocalDays(key, -((isoWeekday(key) - firstDayOfWeek(locale) + 7) % 7));
const formatted = (key: string, style: Parameters<typeof dateArg>[1]): string =>
  uiText.text("common.generated.formatted", { value: dateArg(key, style) });
export const dateLabel = (key: string): string => formatted(key, "weekday-month-day");
export const shortDate = (key: string): string => formatted(key, "month-day");
export const monthLabel = (key: string): string => formatted(key, "year-month");
export const weekdayLabel = (key: string, narrow = false): string =>
  formatted(key, narrow ? "weekday-narrow" : "weekday");
/** 今天 / 明天 / 昨天, or nothing. */
export const relativeDay = (key: string): string => {
  const offset = dayOffset(localDate(), key);
  return offset === 0 ? uiText.text("jelly.day.today")
    : offset === 1 ? uiText.text("jelly.day.tomorrow")
    : offset === -1 ? uiText.text("jelly.day.yesterday") : "";
};
export const clockLabel = (minutes: number | null): string =>
  minutes === null ? "" : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const parseClock = (value: string): number | null =>
  /^\d{2}:\d{2}$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)) : null;
export const homeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const TONES = ["blue", "green", "amber", "red", "purple", "teal", "gray"] as const;
export type Tone = (typeof TONES)[number];
// Stored category colours: these hex values identify a saved choice and must match existing data; the swatches draw from tokens.
export const TONE_COLORS: Record<Tone, string> = {
  blue: "#5E6AD2",
  green: "#2D7A5A",
  amber: "#8A5C18",
  red: "#B03D45",
  purple: "#8B5CF6",
  teal: "#3D6F78",
  gray: "#8E8E93",
};
export const toneOf = (color: unknown): Tone =>
  TONES.find((tone) => TONE_COLORS[tone].toLowerCase() === String(color).toLowerCase()) ?? "blue";

/** A note editor with nothing open: for the chosen day's note, or the notes tab. */
export const blankNote = (day: string | null = null): NoteEditor => ({
  note: null, day, body: "", dirty: false, saving: false, conflict: false, timer: 0, failed: false, open: false, base: undefined,
});
