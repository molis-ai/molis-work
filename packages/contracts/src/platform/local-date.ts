/**
 * Pure local civil date helpers shared across horizontal services (`R6`).
 * Always uses the Gregorian calendar and Latin digits; never slice an ISO UTC string for a local calendar day.
 */
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** Formats `at` as `YYYY-MM-DD` in this computer's local time zone or the given IANA `timeZone`. */
export function formatLocalDate(at: Date = new Date(), timeZone?: string): string {
  if (!Number.isFinite(at.getTime())) throw new RangeError("formatLocalDate needs a valid date");
  if (timeZone === undefined) return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  // Machine-only format for reading the zone's calendar parts: Gregorian calendar, Latin digits.
  const parts = new Intl.DateTimeFormat("en-u-ca-gregory-nu-latn", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(at);
  const part = (type: "year" | "month" | "day") => Number(parts.find(entry => entry.type === type)?.value);
  return `${pad(part("year"), 4)}-${pad(part("month"))}-${pad(part("day"))}`;
}

/**
 * Parse a query timestamp or bare civil date (`YYYY-MM-DD`) into an ISO-8601 UTC instant, or return `null` if invalid.
 * A bare date denotes the local civil day start (`T00:00:00.000`) or end (`T23:59:59.999`) and rejects calendar rollover
 * (e.g. `2026-02-30`). Returning `null` lets each caller throw its own domain-owned error & `text_key` (Decision 97).
 */
export function parseLocalDayBoundary(raw: string, endOfDayForDateOnly = false): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (DATE_ONLY.test(trimmed)) {
    const expanded = endOfDayForDateOnly ? `${trimmed}T23:59:59.999` : `${trimmed}T00:00:00.000`;
    const ms = Date.parse(expanded);
    if (!Number.isFinite(ms) || formatLocalDate(new Date(ms)) !== trimmed) return null;
    return new Date(ms).toISOString();
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}
