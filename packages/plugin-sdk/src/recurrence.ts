/**
 * The calendar arithmetic of a repeat rule (`RecurrenceRule` in the contracts): the one copy the plugins, the due registry and the shared
 * editor all use, in the page and in the Host. It counts civil days, so the months' lengths, leap years and daylight saving never move an
 * occurrence; a clock time becomes an instant only at the end (`clockInstant`).
 */
import { RECURRENCE_MAX_COUNT, type RecurrenceDay, type RecurrenceRule, type RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { zonedParts } from "./card-values.js";
import { localDate } from "./local-date.js";

const DAY_MS = 86_400_000;
const LAST_DAY = Date.UTC(9999, 11, 31) / DAY_MS;
/** The Gregorian calendar repeats after 4,800 months, so a rule that met no day in as many periods never will. */
const CALENDAR_CYCLE = 4_800;

const inDays = (rule: RecurrenceRule): boolean => rule.unit === "day" || rule.unit === "week";
const pad = (value: number, width = 2) => String(value).padStart(width, "0");
/** Whole days since 1970-01-01. `setUTCFullYear` rather than `Date.UTC`, which reads the years 0 to 99 as 1900 to 1999. */
const dayNumber = (year: number, monthIndex: number, day: number): number => new Date(0).setUTCFullYear(year, monthIndex, day) / DAY_MS;
const dateOf = (day: number): string => {
  const at = new Date(day * DAY_MS);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
};
/** The day a `YYYY-MM-DD` names, or null when it names none. */
function parseDate(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return null;
  const day = dayNumber(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return dateOf(day) === value ? day : null;
}
const mustDate = (value: string): number => {
  const day = parseDate(value);
  if (day === null) throw new RangeError(`"${value}" is not a calendar date`);
  return day;
};
/** 1 is Monday, 7 Sunday. 1970-01-01 was a Thursday. */
const weekdayOf = (day: number): number => ((day + 3) % 7 + 7) % 7 + 1;

/** What makes a rule unusable; `never` is a rule no date can meet, such as every February 30 with short months left out. */
export type RecurrenceProblem = "date" | "every" | "weekdays" | "month" | "day" | "until" | "count" | "never";

/** Whether the rule can be used from `start`, or the first thing wrong with it. The owner says it in its own words. */
export function recurrenceProblem(rule: RecurrenceRule, start: string): RecurrenceProblem | null {
  const first = parseDate(start);
  if (first === null) return "date";
  if (!Number.isSafeInteger(rule.every) || rule.every < 1) return "every";
  const weekly = rule.unit === "week", monthly = rule.unit === "month" || rule.unit === "quarter" || rule.unit === "year";
  if (weekly !== (rule.weekdays !== undefined)) return "weekdays";
  if (rule.weekdays && (rule.weekdays.length === 0 || new Set(rule.weekdays).size !== rule.weekdays.length || rule.weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7))) return "weekdays";
  const months = rule.unit === "year" ? 12 : rule.unit === "quarter" ? 3 : 0;
  if ((months > 0) !== (rule.month !== undefined)) return "month";
  if (rule.month !== undefined && (!Number.isInteger(rule.month) || rule.month < 1 || rule.month > months)) return "month";
  if (monthly !== (rule.day !== undefined) || (rule.missing !== undefined && !monthly)) return "day";
  if (rule.day?.on === "date" && (!Number.isInteger(rule.day.date) || rule.day.date < 1 || rule.day.date > 31)) return "day";
  if (rule.day?.on === "weekday" && (![1, 2, 3, 4, 5, -1].includes(rule.day.nth) || !Number.isInteger(rule.day.weekday) || rule.day.weekday < 1 || rule.day.weekday > 7)) return "day";
  if (rule.until !== undefined) {
    const until = parseDate(rule.until);
    if (until === null || until < first) return "until";
  }
  if (rule.count !== undefined && (!Number.isSafeInteger(rule.count) || rule.count < 1 || rule.count > RECURRENCE_MAX_COUNT)) return "count";
  return occurrences(rule, start).next().done ? "never" : null;
}

/** One occurrence. `moved`: its month lacks the day asked for, so it fell back to the last one. `skipped`: the months (`YYYY-MM`) just before it that were left out for lacking it. */
export interface RecurrenceDate { readonly date: string; readonly moved: boolean; readonly skipped: readonly string[] }

/** The day a month's rule names; `moved` when it had to fall back, null when that month is left out. */
function dayInMonth(year: number, monthIndex: number, day: RecurrenceDay, missing: RecurrenceRule["missing"]): { day: number; moved: boolean } | null {
  const first = dayNumber(year, monthIndex, 1), last = dayNumber(year, monthIndex + 1, 0);
  if (day.on === "last") return { day: last, moved: false };
  const fallback = day.on === "date" ? last : last - ((weekdayOf(last) - day.weekday + 7) % 7);
  if (day.on === "weekday" && day.nth === -1) return { day: fallback, moved: false };
  const wanted = day.on === "date" ? first + day.date - 1 : first + ((day.weekday - weekdayOf(first) + 7) % 7) + (day.nth - 1) * 7;
  if (wanted <= last) return { day: wanted, moved: false };
  return missing === "skip" ? null : { day: fallback, moved: true };
}

/** Every occurrence from `from` on (from the start when left out), in order, until the rule ends. A rule without an end goes on: take what is needed. */
function* occurrences(rule: RecurrenceRule, start: string, from = start): Generator<RecurrenceDate, void> {
  const first = mustDate(start), wanted = Math.max(first, mustDate(from));
  const until = Math.min(rule.until === undefined ? LAST_DAY : mustDate(rule.until), LAST_DAY);
  const startAt = new Date(first * DAY_MS), startYear = startAt.getUTCFullYear(), startMonth = startYear * 12 + startAt.getUTCMonth();
  const monday = first - (weekdayOf(first) - 1);
  const monthsApart = rule.unit === "month" ? 1 : rule.unit === "quarter" ? 3 : 12;
  // The first month of the period the start falls in, and the month within it that the rule names.
  const base = Math.floor(startMonth / monthsApart) * monthsApart + (rule.month ?? 1) - 1;
  const daysApart = rule.unit === "day" ? 1 : 7;
  const weekdays = [...(rule.weekdays ?? [])].sort((a, b) => a - b);
  if (rule.unit === "week" && weekdays.length === 0) return;
  // An uncounted rule jumps straight to the period `wanted` is in. Counted day/week rules do too: every period's count is exact.
  let period = 0, counted = 0;
  if (rule.count === undefined || inDays(rule)) {
    const at = new Date(wanted * DAY_MS), month = at.getUTCFullYear() * 12 + at.getUTCMonth();
    const steps = inDays(rule) ? (wanted - (rule.unit === "day" ? first : monday)) / (daysApart * rule.every) : (month - base) / (monthsApart * rule.every);
    period = Math.max(0, Math.floor(steps));
    if (rule.count !== undefined && period > 0) {
      counted = rule.unit === "day" ? period : weekdays.filter(weekday => weekday >= weekdayOf(first)).length + (period - 1) * weekdays.length;
      if (counted >= rule.count) return;
    }
  }
  let skipped: string[] = [];
  for (let empty = 0; empty <= CALENDAR_CYCLE; period += 1, empty += 1) {
    const days: { day: number; moved: boolean }[] = [];
    if (rule.unit === "day") days.push({ day: first + period * rule.every, moved: false });
    else if (rule.unit === "week") for (const weekday of weekdays) days.push({ day: monday + period * rule.every * 7 + weekday - 1, moved: false });
    else {
      const month = base + period * rule.every * monthsApart, year = Math.floor(month / 12);
      if (year > 9999) return;
      const found = dayInMonth(year, month - year * 12, rule.day!, rule.missing);
      if (found) days.push(found);
      else if (month >= startMonth) skipped.push(`${pad(year, 4)}-${pad(month - year * 12 + 1)}`);
    }
    for (const { day, moved } of days) {
      if (day < first) continue;
      if (day > until) return;
      counted += 1;
      if (rule.count !== undefined && counted > rule.count) return;
      empty = 0;
      if (day >= wanted) yield { date: dateOf(day), moved, skipped };
      skipped = [];
    }
  }
}

/** The dates the rule falls on from `from` to `to`, both included. */
export function recurrenceDates(rule: RecurrenceRule, start: string, from: string, to: string): string[] {
  const found: string[] = [];
  if (to < start || to < from) return found;
  for (const { date } of occurrences(rule, start, from < start ? start : from)) {
    if (date > to) break;
    found.push(date);
  }
  return found;
}

/** Whether the rule falls on `date`. */
export const recurrenceIncludes = (rule: RecurrenceRule, start: string, date: string): boolean => recurrenceDates(rule, start, date, date).length === 1;

/** Up to `limit` occurrences from `from` on, with what to say about each: the editor's "next three". */
export function nextRecurrenceDates(rule: RecurrenceRule, start: string, from: string, limit: number): RecurrenceDate[] {
  const found: RecurrenceDate[] = [];
  if (limit < 1) return found;
  for (const occurrence of occurrences(rule, start, from < start ? start : from)) {
    found.push(occurrence);
    if (found.length >= limit) break;
  }
  return found;
}

const readers = new Map<string, ReturnType<typeof zonedParts>>();
/** Milliseconds the zone's clock is ahead of UTC at an instant. A zone's formatter is costly to make, so each is made once. */
function offsetAt(at: number, zone: string): number {
  let read = readers.get(zone);
  if (!read) readers.set(zone, read = zonedParts(zone, { seconds: true }));
  const part = read(at);
  return Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day), Number(part.hour), Number(part.minute), Number(part.second)) - Math.floor(at / 1000) * 1000;
}

/**
 * The instant a day and a clock time (`HH:MM`) name in a zone, always one. A time the clock skips in spring moves later by what was skipped
 * (02:30 becomes 03:30), and one the clock shows twice in autumn is the first of the two, so a repeating time never drops an occurrence.
 */
export function clockInstant(date: string, time: string, zone: string | null): string {
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(time);
  if (!clock) throw new RangeError(`"${time}" is not a clock time`);
  const wall = mustDate(date) * DAY_MS + (Number(clock[1]) * 60 + Number(clock[2])) * 60_000;
  // The computer's own zone is asked each time: the computer may have moved since.
  const name = zone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  // The offsets in force on either side of a change close to this time; away from one they are the same.
  const before = wall - offsetAt(wall - DAY_MS, name), after = wall - offsetAt(wall + DAY_MS, name);
  const real = [before, after].filter(at => at + offsetAt(at, name) === wall);
  return new Date(real.length ? Math.min(...real) : before).toISOString();
}

export interface RecurrenceTime extends RecurrenceDate { readonly at: string }

/** Up to `limit` times the rule comes up strictly after `after`; empty once it has ended. */
export function nextRecurrenceTimes(timing: RecurrenceTiming, after: number, limit = 1): RecurrenceTime[] {
  const found: RecurrenceTime[] = [];
  if (limit < 1) return found;
  // One day earlier than the zone's own: a time moved over a clock change can land on the next day.
  const today = mustDate(localDate(new Date(after), timing.time_zone ?? undefined));
  const from = dateOf(Math.max(mustDate(timing.start), today - 1));
  for (const occurrence of occurrences(timing.rule, timing.start, from)) {
    const at = clockInstant(occurrence.date, timing.time, timing.time_zone);
    if (Date.parse(at) <= after) continue;
    found.push({ ...occurrence, at });
    if (found.length >= limit) break;
  }
  return found;
}

const monthOf = (day: number): number => { const at = new Date(day * DAY_MS); return at.getUTCFullYear() * 12 + at.getUTCMonth(); };

/** Two rules that fall on the same days, whatever their ends. */
export function sameRecurrenceDays(a: RecurrenceRule, b: RecurrenceRule): boolean {
  const days = ({ unit, every, month, day, missing, weekdays }: RecurrenceRule) =>
    JSON.stringify([unit, every, month, day && [day.on, "date" in day && day.date, "nth" in day && day.nth, "weekday" in day && day.weekday], day && (missing ?? "last"), [...(weekdays ?? [])].sort()]);
  return days(a) === days(b);
}

/**
 * The rule after its occurrence on `from` was moved to `to`, for all of them alike. Days and weeks move by as many days (Tuesdays moved by
 * one are Wednesdays). Months, quarters and years take the new day of the month in the same way the old one was said: a date stays a date,
 * a second Tuesday becomes the nth weekday it now is. `dateOf` says where any other occurrence went, or null when it has no place any more.
 */
export function moveRecurrence(rule: RecurrenceRule, from: string, to: string): { rule: RecurrenceRule; dateOf(date: string): string | null } {
  const source = mustDate(from), target = mustDate(to), days = target - source;
  if (days === 0) return { rule, dateOf: date => date };
  if (inDays(rule)) {
    const weekdays = rule.weekdays?.map(day => ((day - 1 + days) % 7 + 7) % 7 + 1).sort((a, b) => a - b);
    return { rule: { ...rule, ...(weekdays ? { weekdays } : {}) }, dateOf: date => dateOf(mustDate(date) + days) };
  }
  const month = monthOf(target), year = Math.floor(month / 12), first = dayNumber(year, month - year * 12, 1), last = dayNumber(year, month - year * 12 + 1, 0);
  const nth = Math.floor((target - first) / 7) + 1;
  const day: RecurrenceDay = rule.day!.on === "weekday" ? { on: "weekday", nth: (rule.day!.nth === -1 && target + 7 > last ? -1 : nth) as 1 | 2 | 3 | 4 | 5 | -1, weekday: weekdayOf(target) }
    : rule.day!.on === "last" && target === last ? { on: "last" } : { on: "date", date: target - first + 1 };
  const monthsApart = rule.unit === "month" ? 1 : rule.unit === "quarter" ? 3 : 12, monthsMoved = month - monthOf(source);
  const moved: RecurrenceRule = { ...rule, day, ...(rule.month === undefined ? {} : { month: month % monthsApart + 1 }) };
  return { rule: moved, dateOf: date => {
    const at = monthOf(mustDate(date)) + monthsMoved, atYear = Math.floor(at / 12), found = dayInMonth(atYear, at - atYear * 12, day, rule.missing);
    return found && dateOf(found.day);
  } };
}
