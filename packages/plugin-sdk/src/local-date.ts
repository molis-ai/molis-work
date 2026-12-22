/**
 * Calendar dates as people read them: `YYYY-MM-DD` in this computer's time zone (or a given one), never the UTC day.
 * `new Date().toISOString().slice(0, 10)` is the UTC day, which is yesterday before 08:00 in Shanghai and tomorrow
 * on an American evening; use `localDate()` for "today" and `addLocalDays()` to step whole days.
 */

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/**
 * The calendar date of `at` as `YYYY-MM-DD`: in this computer's time zone by default, or in the IANA `timeZone` given
 * (for example a person's saved zone). Throws `RangeError` for an unknown zone or an invalid date. It uses nothing from
 * its module, so a page script can carry it whole (`(${localDate.toString()})()`).
 */
export function localDate(at: Date = new Date(), timeZone?: string): string {
  const two = (value: number, width = 2) => String(value).padStart(width, "0");
  if (!Number.isFinite(at.getTime())) throw new RangeError("localDate needs a valid date");
  if (timeZone === undefined) return `${two(at.getFullYear(), 4)}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  // Machine-only format for reading the zone's parts: Gregorian calendar, Latin digits. Never shown to a person.
  const parts = new Intl.DateTimeFormat("en-u-ca-gregory-nu-latn", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(at);
  const part = (type: "year" | "month" | "day") => Number(parts.find(entry => entry.type === type)?.value);
  return `${two(part("year"), 4)}-${two(part("month"))}-${two(part("day"))}`;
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

/** Parse a 24-hour clock input (`9`, `930`, `9:30`, `09:30`, `9：30`, `9.30`) into `HH:MM`, or `null` when invalid. */
export function parseClockTime(text: string): string | null {
  const match = /^(\d{1,2})(?:[:：.]?(\d{2}))?$/u.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]), minutes = Number(match[2] ?? 0);
  return hours < 24 && minutes < 60 ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}` : null;
}
