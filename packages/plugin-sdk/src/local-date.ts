/**
 * Calendar dates as people read them: `YYYY-MM-DD` in this computer's time zone (or a given one), never the UTC day.
 * `new Date().toISOString().slice(0, 10)` is the UTC day, which is yesterday before 08:00 in Shanghai and tomorrow
 * on an American evening; use `localDate()` for "today" and `addLocalDays()` to step whole days.
 */

import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";

/**
 * The calendar date of `at` as `YYYY-MM-DD`: in this computer's time zone by default, or in the IANA `timeZone` given
 * (for example a person's saved zone). Throws `RangeError` for an unknown zone or an invalid date.
 */
export const localDate = formatLocalDate;

/** More names than Intl knows zones; a plugin's own spellings of them (any case, any offset) can still be more, so the set starts over when full. */
const KNOWN_ZONES_LIMIT = 1_024;
const knownZones = new Set<string>();

/**
 * A zone accepted by this runtime's Intl implementation. The caller decides how to handle missing input. Building a formatter is the only way to
 * ask and is slow, and the answer never changes while the process runs, so accepted names are remembered; a refused one is asked again.
 */
export function isTimeZone(value: unknown): boolean {
  if (typeof value !== "string" || !value.length) return false;
  if (knownZones.has(value)) return true;
  try { new Intl.DateTimeFormat(undefined, { timeZone: value }); }
  catch { return false; }
  if (knownZones.size >= KNOWN_ZONES_LIMIT) knownZones.clear();
  knownZones.add(value);
  return true;
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/**
 * Whether `value` is a real Gregorian calendar date written as `YYYY-MM-DD` (rejects impossible dates such as `2026-02-30`).
 * Pure string/UTC check with no time-zone dependence.
 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = CALENDAR_DATE.exec(value);
  if (match === null) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The calendar date `days` whole days after `date` (`YYYY-MM-DD`; negative steps back). Daylight-saving changes never shift the day. */
export function addLocalDays(date: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  if (match === null || !Number.isInteger(days)) throw new RangeError("addLocalDays needs a YYYY-MM-DD date and a whole number of days");
  const next = new Date(0);
  next.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  return `${pad(next.getUTCFullYear(), 4)}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

type WeekInfo = { readonly firstDay?: number };
type LocaleWithWeekInfo = Intl.Locale & { getWeekInfo?: () => WeekInfo; weekInfo?: WeekInfo };

/**
 * The first day of the week for a locale, as `Intl` numbers it: 1 = Monday … 7 = Sunday (en-US starts on Sunday,
 * zh-CN on Monday). Without a locale it uses the runtime's default; in a page, pass `activeUiIntlLocale()`.
 * Falls back to Monday when the engine has no week data or the tag is unusable.
 */
export function firstDayOfWeek(locale?: string): number {
  try {
    const tag = locale ?? new Intl.DateTimeFormat().resolvedOptions().locale;
    const resolved = new Intl.Locale(tag) as LocaleWithWeekInfo;
    const firstDay = resolved.getWeekInfo?.().firstDay ?? resolved.weekInfo?.firstDay;
    return typeof firstDay === "number" && Number.isInteger(firstDay) && firstDay >= 1 && firstDay <= 7 ? firstDay : 1;
  } catch {
    return 1;
  }
}
