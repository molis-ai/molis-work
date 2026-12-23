import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize as validatePageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { addLocalDays, finishCursorPage, isIsoTimestamp, isTimeZone, moveRecurrence, parseJsonTupleCursor, recurrenceDates, recurrenceIncludes, recurrenceProblem, sameRecurrenceDays, type RecurrenceRule } from "@molis-ai/molis-work-plugin-sdk";
import type { JellySeriesPatch } from "./actions.js";
import type { JellyItem, JellyOccurrence, JellyOccurrencePatch, JellySchedule, JellySeries } from "./contract.js";

/**
 * Jelly's own error codes, every one `jelly.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status, so Jelly keeps
 * no status table of its own: an edit over a newer revision of the same entry is 409, an entry that is not there 404, a damaged row 500.
 */
export const jellyErrors = defineErrorCodes("jelly", {
  /** The entry changed since it was read; `details` names it and its current revision. Only that entry is affected. */
  conflict: "conflict",
  /** A stored row failed its shape; nothing is written over it. */
  corrupt: "internal",
  invalid: "invalid",
  not_found: "not_found",
});

/** Whether a failure is Jelly's own (read by its code, not its class: another copy of the contracts makes another class). */
export function isJellyFailure(error: unknown): error is ActionError {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && code.startsWith("jelly.");
}

type JellyRaiser = (message: string, text: { key: string; args?: Record<string, string | number> }, details?: Record<string, unknown>) => ActionError;

/**
 * A check on a request or on stored data: when it fails, the failure is the raiser's (a request that cannot be done, unless the caller says otherwise).
 * `key` is a `jelly.error.*` locale key: the person reads it in their language, and the developer-facing `message` is the key itself.
 */
export function jellyAssert(condition: unknown, key: string, raise: JellyRaiser = jellyErrors.invalid, args?: Record<string, string | number>): asserts condition {
  if (!condition) throw raise(key, { key, ...(args ? { args } : {}) });
}

export const JELLY_PAGE_SIZE = 100;

export function pageSize(request: PageRequest): number {
  // Leave room for the lookahead row in SQLite's LIMIT.
  return Math.min(validatePageSize(request.page_size, JELLY_PAGE_SIZE), Number.MAX_SAFE_INTEGER - 1);
}

/** The caller reads one extra row to distinguish a full final page from a page with a successor. */
export function pageOf<T>(rows: T[], size: number, cursorOf: (row: T) => string): Page<T> {
  return finishCursorPage(rows, size, cursorOf);
}

export function cursorFields(cursor: string): unknown[] {
  return parseJsonTupleCursor(
    cursor,
    raw => (Array.isArray(raw) ? raw : null),
    () => { throw jellyErrors.invalid("jelly.error.cursor-invalid", { key: "jelly.error.cursor-invalid" }); },
  ) ?? [];
}

/** The one category that is always there and cannot be renamed or deleted; entries of a deleted category move to it. */
export const JELLY_UNCATEGORIZED_ID = "uncategorized";
const DAY = 86_400_000;

export function jellyDate(value: unknown): string {
  jellyAssert(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value), "jelly.error.date-format");
  const timestamp = Date.parse(`${value}T12:00:00.000Z`);
  jellyAssert(Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value && value >= "0001-01-01", "jelly.error.date-invalid");
  return value;
}
export function jellyDaysBetween(start: string, end: string): number { return (Date.parse(`${jellyDate(end)}T12:00:00Z`) - Date.parse(`${jellyDate(start)}T12:00:00Z`)) / DAY; }
export function jellyAddDays(day: string, count: number): string {
  jellyAssert(Number.isSafeInteger(count), "jelly.error.days-invalid");
  return jellyDate(addLocalDays(jellyDate(day), count));
}

function validateSchedule(schedule: JellySchedule): void {
  jellyDate(schedule.start_date); jellyDate(schedule.end_date);
  jellyAssert(schedule.end_date >= schedule.start_date, "jelly.error.end-before-start-date");
  jellyAssert((schedule.start_time === null) === (schedule.end_time === null), "jelly.error.times-together");
  for (const minute of [schedule.start_time, schedule.end_time]) jellyAssert(minute === null || (Number.isInteger(minute) && minute >= 0 && minute < 1440), "jelly.error.minute-range");
  if (schedule.start_date === schedule.end_date && schedule.start_time !== null && schedule.end_time !== null) jellyAssert(schedule.end_time > schedule.start_time, "jelly.error.end-before-start");
  const before = schedule.reminder_minutes;
  jellyAssert(before == null || (Number.isInteger(before) && before >= 0 && before <= 10_080), "jelly.error.reminder-week");
  jellyAssert(schedule.time_zone === null || (typeof schedule.time_zone === "string" && isTimeZone(schedule.time_zone)), "jelly.error.time-zone-invalid");
}
/** The category ids an entry may name; sync, where a category may arrive after its entries, passes one that has every id. */
export type JellyCategoryIds = Pick<ReadonlySet<string>, "has">;
/** What every entry and every occurrence must be. `categories` are the ids that exist. */
export function validateJellyEntry(entry: Omit<JellyItem, "completed_at"> & { completed_at?: string | null }, categories: JellyCategoryIds): void {
  jellyAssert(typeof entry.id === "string" && entry.id.length > 0 && [...entry.id].length <= 200 && !entry.id.includes("@"), "jelly.error.entry-id-invalid");
  jellyAssert(typeof entry.title === "string" && entry.title.trim().length > 0, "jelly.error.entry-title-empty");
  jellyAssert(entry.kind === "task" || entry.kind === "event", "jelly.error.entry-kind-invalid");
  jellyAssert(categories.has(entry.category_id), "jelly.error.category-missing");
  jellyAssert(typeof entry.notes === "string", "jelly.error.entry-notes-invalid");
  jellyAssert((entry.completed_at === undefined || entry.completed_at === null || isIsoTimestamp(entry.completed_at)) && isIsoTimestamp(entry.created_at) && isIsoTimestamp(entry.updated_at), "jelly.error.entry-timestamp-invalid");
  jellyAssert(Number.isSafeInteger(entry.revision) && entry.revision >= 1, "jelly.error.entry-revision-invalid");
  validateSchedule(entry);
}
/** Whether `date` is an occurrence the series shows: the rule falls on it and it was not deleted. */
export function jellyOccurs(series: JellySeries, date: string): boolean {
  return !series.exceptions[date]?.deleted && recurrenceIncludes(series.rule, series.start_date, date);
}
export function validateJellySeries(series: JellySeries, categories: JellyCategoryIds): void {
  validateJellyEntry(series, categories);
  const problem = recurrenceProblem(series.rule, series.start_date);
  jellyAssert(problem !== "until", "jelly.error.repeat-until-before-start");
  jellyAssert(problem !== "never", "jelly.error.series-empty");
  jellyAssert(problem === null, "jelly.error.repeat-invalid");
  for (const [date, exception] of Object.entries(series.exceptions)) {
    jellyAssert(recurrenceIncludes(series.rule, series.start_date, jellyDate(date)), "jelly.error.exception-out-of-range");
    jellyAssert(exception && (exception.deleted === true) !== !!exception.patch, "jelly.error.exception-invalid");
    if (exception.patch) validateJellyEntry({ ...occurrenceOf(series, date), id: series.id }, categories);
  }
  for (const [date, completed] of Object.entries(series.completions)) jellyAssert(jellyOccurs(series, jellyDate(date)) && isIsoTimestamp(completed), "jelly.error.completion-orphan");
}

/** One occurrence of a series as the calendar shows it. Its id is `<series id>@<original date>`. */
export function occurrenceOf(series: JellySeries, date: string): JellyOccurrence {
  const { rule: _rule, exceptions, completions, ...base } = series;
  const length = jellyDaysBetween(series.start_date, series.end_date);
  return { ...base, start_date: date, end_date: jellyAddDays(date, length), ...exceptions[date]?.patch, id: `${series.id}@${date}`, series_id: series.id, original_date: date, completed_at: completions[date] ?? null };
}
const intersects = (entry: JellySchedule, start: string, end: string): boolean => entry.start_date <= end && entry.end_date >= start;
/** The same total order as the SQLite page query: multi-day first, then all-day, time, date, creation and id. */
export type OccurrenceOrder = readonly [number, number, string, string, string];
export function occurrenceOrder(entry: JellyOccurrence): OccurrenceOrder {
  return [Number(entry.start_date === entry.end_date), entry.start_time ?? -1, entry.start_date, entry.created_at, entry.id];
}
function binaryOrder(a: string, b: string): number {
  return a === b ? 0 : Buffer.compare(Buffer.from(a), Buffer.from(b));
}
export function compareOccurrenceOrder(a: OccurrenceOrder, b: OccurrenceOrder): number {
  return a[0] - b[0] || a[1] - b[1] || binaryOrder(a[2], b[2]) || binaryOrder(a[3], b[3]) || binaryOrder(a[4], b[4]);
}
export function compareJellyOccurrences(a: JellyOccurrence, b: JellyOccurrence): number {
  return compareOccurrenceOrder(occurrenceOrder(a), occurrenceOrder(b));
}
export function assertJellyDateRange(start: string, end: string): void {
  const span = jellyDaysBetween(start, end);
  jellyAssert(span >= 0 && span <= 400, "jelly.error.calendar-range");
}

/** Every entry and occurrence that touches `start`..`end` (both included). */
export function jellyOccurrences(items: readonly JellyItem[], series: readonly JellySeries[], start: string, end: string): JellyOccurrence[] {
  assertJellyDateRange(start, end);
  const result: JellyOccurrence[] = items.filter(item => intersects(item, start, end)).map(item => ({ ...item, series_id: null, original_date: null }));
  for (const value of series) {
    const length = jellyDaysBetween(value.start_date, value.end_date);
    // A changed occurrence may have been moved into this period from any other.
    const candidates = new Set([...Object.keys(value.exceptions), ...recurrenceDates(value.rule, value.start_date, jellyAddDays(start, -length), end)]);
    for (const day of candidates) if (jellyOccurs(value, day)) { const occurrence = occurrenceOf(value, day); if (intersects(occurrence, start, end)) result.push(occurrence); }
  }
  return result.sort(compareJellyOccurrences);
}

export type JellySeriesScope = "onlyThis" | "thisAndFuture" | "all";
/** What a change to a series leaves: the series as it is now (`null` when nothing of it is left) and, for "this and following", the new series split off. */
export interface JellySeriesChange { series: JellySeries | null; created: JellySeries | null }
const OCCURRENCE_FIELDS = ["title", "kind", "category_id", "notes", "start_date", "end_date", "start_time", "end_time", "reminder_minutes"] as const;
/** What a change says about one occurrence, field by field: the title trimmed, a field left out still left out. */
export function pickOccurrence(patch: Pick<JellySeriesPatch, (typeof OCCURRENCE_FIELDS)[number]>): JellyOccurrencePatch {
  return Object.fromEntries(OCCURRENCE_FIELDS.filter(key => patch[key] !== undefined).map(key => [key, key === "title" ? patch.title!.trim() : patch[key]]));
}
const withoutEnd = ({ until: _until, count: _count, ...days }: RecurrenceRule): RecurrenceRule => days;
/** Ends the series before `boundary`; `null` when no occurrence is left before it. */
function endBefore(series: JellySeries, boundary: string): JellySeries | null {
  if (boundary <= series.start_date) return null;
  const until = jellyAddDays(boundary, -1);
  const kept = { ...series, rule: { ...series.rule, until: series.rule.until !== undefined && series.rule.until < until ? series.rule.until : until },
    exceptions: Object.fromEntries(Object.entries(series.exceptions).filter(([day]) => day < boundary)),
    completions: Object.fromEntries(Object.entries(series.completions).filter(([day]) => day < boundary)) };
  return recurrenceDates(kept.rule, kept.start_date, kept.start_date, until).some(day => !kept.exceptions[day]?.deleted) ? kept : null;
}
/** Single-date records moved with the series: the date they are kept under, and by as many days any date a kept change names. One with no place left goes. */
function moveExceptions(exceptions: JellySeries["exceptions"], dateOf: (date: string) => string | null): JellySeries["exceptions"] {
  return Object.fromEntries(Object.entries(exceptions).flatMap(([day, value]) => {
    const to = dateOf(day);
    if (to === null) return [];
    const days = jellyDaysBetween(day, to);
    return [[to, value.patch ? { patch: {
      ...value.patch,
      ...(value.patch.start_date !== undefined ? { start_date: jellyAddDays(value.patch.start_date, days) } : {}),
      ...(value.patch.end_date !== undefined ? { end_date: jellyAddDays(value.patch.end_date, days) } : {}),
    } } : value]];
  }));
}
/**
 * One change to a repeating series at the occurrence originally on `date`. `patch` absent deletes; `patch.completed` alone marks or clears that
 * one occurrence. A new `start_date` moves from where the occurrence is now (a single-date move included); "all" moves the whole series by as
 * many days, "this and following" ends the series before `date` and starts `newId` moved by as many days. A `rule` counts as new days only
 * when it falls on others: one that changes just its end moves along (`moveRecurrence`). Single-date changes and completions move along, and
 * only those that no longer fall on the series are dropped.
 */
export function changeJellySeries(series: JellySeries, date: string, scope: JellySeriesScope, patch: JellySeriesPatch | null, now: string, newId: string): JellySeriesChange {
  jellyAssert(jellyOccurs(series, jellyDate(date)), "jelly.error.occurrence-missing");
  const touched = (value: JellySeries): JellySeries => ({ ...value, revision: value.revision + 1, updated_at: now });
  const fields = patch ? pickOccurrence(patch) : {};
  const current = occurrenceOf(series, date);
  // Moving only the start moves the end along, as `jelly.item.update` does.
  const moved = fields.start_date === undefined ? 0 : jellyDaysBetween(current.start_date, fields.start_date);
  if (fields.start_date !== undefined && fields.end_date === undefined) fields.end_date = jellyAddDays(current.end_date, moved);
  const rule = patch && (patch.rule !== undefined || patch.time_zone !== undefined);
  if (patch?.completed !== undefined) {
    jellyAssert(scope === "onlyThis" && !rule && Object.keys(fields).length === 0, "jelly.error.completion-single");
    const completions = { ...series.completions };
    if (patch.completed) completions[date] = completions[date] ?? now; else delete completions[date];
    return { series: touched({ ...series, completions }), created: null };
  }
  if (scope === "onlyThis") {
    jellyAssert(!rule, "jelly.error.rule-with-only-this");
    const exceptions = { ...series.exceptions, [date]: patch ? { patch: { ...series.exceptions[date]?.patch, ...fields } } : { deleted: true as const } };
    const completions = { ...series.completions }; if (!patch) delete completions[date];
    return { series: touched({ ...series, exceptions, completions }), created: null };
  }
  if (scope === "all" && !patch) return { series: null, created: null };
  const kept = scope === "thisAndFuture" ? endBefore(series, date) : null;
  if (!patch) return { series: kept && touched(kept), created: null };
  const { start_date: _start, end_date: _end, ...rest } = fields;
  // The edited occurrence's new length, against what it was, changes every occurrence's length alike; an occurrence stretched on its own and
  // shortened back cannot take the series below one day.
  const nextStart = fields.start_date ?? current.start_date, nextEnd = fields.end_date ?? current.end_date;
  const nextSpan = jellyDaysBetween(nextStart, nextEnd);
  jellyAssert(nextSpan >= 0, "jelly.error.end-before-start-date");
  const resized = nextSpan - jellyDaysBetween(current.start_date, current.end_date);
  const length = Math.max(0, jellyDaysBetween(series.start_date, series.end_date) + resized);
  const newDays = patch.rule !== undefined && !sameRecurrenceDays(patch.rule, series.rule);
  const move = moveRecurrence(series.rule, date, jellyAddDays(date, moved));
  const from = scope === "all" ? recurrenceDates(series.rule, series.start_date, series.start_date, date)[0]! : date;
  const dateOf = newDays ? (day: string) => jellyAddDays(day, moved) : move.dateOf;
  let start = dateOf(from) ?? jellyAddDays(from, moved);
  // The end stays the one the person set; when only the days moved, its last date and what is left of its count go with them.
  const { until, count, ...days } = patch.rule ?? series.rule;
  const past = scope === "all" ? 0 : recurrenceDates(series.rule, series.start_date, series.start_date, date).length - 1;
  const left = count === undefined ? undefined : patch.rule && count !== series.rule.count ? count : count - past;
  const last = until === undefined || (patch.rule && until !== series.rule.until) ? until : jellyAddDays(until, moved);
  const nextRule: RecurrenceRule = { ...(newDays ? days : withoutEnd(move.rule)), ...(last === undefined ? {} : { until: last }), ...(left === undefined ? {} : { count: left }) };
  const own = (day: string) => scope === "all" || day >= date;
  const editedKey = dateOf(date) ?? date;
  // Every few weeks on several days, a day moved past Sunday changes which weeks count: keep the weeks the edited one is in.
  if (!newDays && nextRule.unit === "week" && !recurrenceIncludes(nextRule, start, editedKey)) {
    const span = nextRule.every * 7;
    start = jellyAddDays(editedKey, -Math.floor(jellyDaysBetween(start, editedKey) / span) * span);
  }
  const exceptions = moveExceptions(Object.fromEntries(Object.entries(series.exceptions).filter(([day]) => own(day))), dateOf);
  // The edited occurrence now follows the series for what was just set; a single-date move it had keeps its new dates.
  const edited = exceptions[editedKey];
  if (edited?.patch) {
    const left = Object.fromEntries(Object.entries(edited.patch).filter(([key]) => !(key in rest)));
    const nextPatch = {
      ...left,
      ...(left.start_date !== undefined || left.end_date !== undefined
        ? { start_date: fields.start_date ?? jellyAddDays(current.start_date, moved), end_date: fields.end_date ?? jellyAddDays(current.end_date, moved) } : {}),
    };
    if (Object.keys(nextPatch).length > 0) exceptions[editedKey] = { patch: nextPatch };
    else delete exceptions[editedKey];
  }
  const next: JellySeries = { ...series, ...rest, start_date: start, end_date: jellyAddDays(start, length), rule: nextRule,
    ...(patch.time_zone === undefined ? {} : { time_zone: patch.time_zone }), exceptions: {}, completions: {} };
  next.exceptions = Object.fromEntries(Object.entries(exceptions).filter(([day]) => recurrenceIncludes(next.rule, next.start_date, day)));
  next.completions = Object.fromEntries(Object.entries(series.completions).flatMap(([day, value]) => {
    const to = own(day) ? dateOf(day) : null;
    return to !== null && jellyOccurs(next, to) ? [[to, value]] : [];
  }));
  if (scope === "all") return { series: touched(next), created: null };
  return { series: kept && touched(kept), created: { ...next, id: newId, revision: 1, created_at: now, updated_at: now } };
}
