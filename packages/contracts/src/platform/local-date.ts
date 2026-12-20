/** Format a Date as `YYYY-MM-DD` in the local timezone (or an explicit IANA `timeZone`). */
export function formatLocalDate(date: Date, timeZone?: string): string {
  if (timeZone) {
    return new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone,
    }).format(date);
  }
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Parse a query timestamp or bare civil date (`YYYY-MM-DD`) into an ISO-8601 UTC instant, or return `null` if invalid.
 * A bare date denotes the local civil day start (`T00:00:00.000`) or end (`T23:59:59.999`) and rejects calendar rollover
 * (e.g. `2026-02-30`). Returning `null` lets each caller throw its own domain-owned error & `text_key` (Decision 97).
 */
export function parseLocalDayBoundary(raw: string, endOfDayForDateOnly = false): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    const expanded = endOfDayForDateOnly ? `${trimmed}T23:59:59.999` : `${trimmed}T00:00:00.000`;
    const ms = Date.parse(expanded);
    if (!Number.isFinite(ms) || formatLocalDate(new Date(ms)) !== trimmed) return null;
    return new Date(ms).toISOString();
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}
