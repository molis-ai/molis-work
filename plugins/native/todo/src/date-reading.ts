import { activeUiIntlLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isTodoTime, localDate } from "./dates.js";

/**
 * Which day some words name, as the model understood them (any language). The model only says what the words mean; the day
 * itself is counted here from an anchor (when the words were written, in the writer's wall clock), because a model's calendar
 * arithmetic is not trusted. Weeks run Monday (1) to Sunday (7).
 *
 * - `date`: a calendar date; `year` null means the coming such date (a date up to 31 days ago is taken as still this year's).
 * - `days`: `offset` days from the anchor day (today 0, tomorrow 1).
 * - `week`: `weekday` of the week `offset` weeks from the anchor's week (this week 0, next week 1).
 * - `weekday`: the next `weekday` after the anchor day (a bare "Friday" said on a Friday is the one a week later).
 * - `month`: `day` (or the last day) of the month `offset` months from the anchor's month.
 * - `month_day`: the coming `day` of a month, the anchor day included; null when this month has no such day.
 * - `time`: no day, only a time: the next time the clock shows it after the anchor.
 */
export type TodoDateWhen =
  | { readonly kind: "date"; readonly year: number | null; readonly month: number; readonly day: number }
  | { readonly kind: "days"; readonly offset: number }
  | { readonly kind: "week"; readonly offset: number; readonly weekday: number }
  | { readonly kind: "weekday"; readonly weekday: number }
  | { readonly kind: "month"; readonly offset: number; readonly day: number | "last" }
  | { readonly kind: "month_day"; readonly day: number }
  | { readonly kind: "time" };

export type TodoDateExpression = TodoDateWhen & {
  /** HH:MM on a 24-hour clock when the words give a time. */
  readonly time: string | null;
  /** Set by the model when the words could fairly name another day too; said to the person as it is. */
  readonly ambiguity: string | null;
};

const int = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
const note = (value: unknown): string | null => typeof value === "string" && value.trim() ? [...value.trim()].slice(0, 200).join("") : null;

/** The model's expression checked for shape; anything else is no expression. */
export function todoDateExpression(value: unknown): TodoDateExpression | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const time = isTodoTime(raw.time) ? raw.time : null;
  const extra = { time, ambiguity: note(raw.ambiguity) };
  const offset = int(raw.offset, -120, 120), weekday = int(raw.weekday, 1, 7), day = int(raw.day, 1, 31), month = int(raw.month, 1, 12);
  switch (raw.kind) {
    case "date": {
      const year = raw.year === null || raw.year === undefined ? null : int(raw.year, 1900, 2999);
      if (month === null || day === null || (raw.year !== null && raw.year !== undefined && year === null)) return null;
      return { kind: "date", year, month, day, ...extra };
    }
    case "days": return offset === null ? null : { kind: "days", offset, ...extra };
    case "week": return offset === null || weekday === null ? null : { kind: "week", offset, weekday, ...extra };
    case "weekday": return weekday === null ? null : { kind: "weekday", weekday, ...extra };
    case "month": {
      const which = raw.day === "last" ? "last" as const : day;
      return offset === null || which === null ? null : { kind: "month", offset, day: which, ...extra };
    }
    case "month_day": return day === null ? null : { kind: "month_day", day, ...extra };
    case "time": return time ? { kind: "time", ...extra } : null;
    default: return null;
  }
}

/** The day (and time) an expression names, counted from `anchor`'s wall-clock fields; null when no such day exists (2月30日). */
export function resolveTodoDate(expression: TodoDateExpression, anchor: Date): { date: string; time: string | null } | null {
  const year = anchor.getFullYear(), month = anchor.getMonth(), date = anchor.getDate();
  const isoWeekday = anchor.getDay() === 0 ? 7 : anchor.getDay();
  const at = (y: number, m: number, d: number) => new Date(y, m, d);
  // A day that does not exist in that month is no day (Date would roll 2月30日 into March). The month may run past December.
  const exact = (y: number, m: number, d: number) => {
    const first = at(y, m, 1), value = at(first.getFullYear(), first.getMonth(), d);
    return value.getMonth() === first.getMonth() ? value : null;
  };
  let day: Date | null;
  switch (expression.kind) {
    case "date":
      if (expression.year !== null) day = exact(expression.year, expression.month - 1, expression.day);
      else {
        day = exact(year, expression.month - 1, expression.day);
        if (day && localDate(day) < localDate(at(year, month, date - 31))) day = exact(year + 1, expression.month - 1, expression.day);
      }
      break;
    case "days": day = at(year, month, date + expression.offset); break;
    case "week": day = at(year, month, date - isoWeekday + 1 + expression.offset * 7 + expression.weekday - 1); break;
    case "weekday": day = at(year, month, date + ((expression.weekday - isoWeekday + 7) % 7 || 7)); break;
    case "month": day = expression.day === "last" ? at(year, month + expression.offset + 1, 0) : exact(year, month + expression.offset, expression.day); break;
    case "month_day": {
      const thisMonth = exact(year, month, expression.day);
      day = thisMonth && thisMonth.getDate() < date ? exact(year, month + 1, expression.day) : thisMonth;
      break;
    }
    case "time": {
      const clock = `${String(anchor.getHours()).padStart(2, "0")}:${String(anchor.getMinutes()).padStart(2, "0")}`;
      day = at(year, month, date + (expression.time! <= clock ? 1 : 0));
      break;
    }
  }
  return day ? { date: localDate(day), time: expression.time } : null;
}

/** The wall-clock fields of a written time ("2026-09-28T10:05+08:00" is the 28th, 10:05 wherever it is read); null when there is none. */
export function wallClock(value: string | null | undefined): Date | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  const written = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/u.exec(value.trim());
  return written ? new Date(Number(written[1]), Number(written[2]) - 1, Number(written[3]), Number(written[4] ?? 12), Number(written[5] ?? 0)) : new Date(value);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The anchor as the model is told it: wall-clock date and time with its weekday, so it can tell "this" from "next". */
export function anchorText(anchor: Date): { now: string; weekday: string } {
  const time = `${String(anchor.getHours()).padStart(2, "0")}:${String(anchor.getMinutes()).padStart(2, "0")}`;
  return { now: `${localDate(anchor)} ${time}`, weekday: WEEKDAYS[anchor.getDay()]! };
}

/** A date (and time) written in a material: where it starts in the text, and its wall-clock fields as `YYYY-MM-DDTHH:MM` (noon when no time is written). */
export interface WrittenStamp { readonly index: number; readonly at: string }

/** A time written right after a date: "09:40", " 9:40", "T22:10", "日 09:40", ", 10:05". */
const CLOCK = String.raw`(?:[^\d\s]?[T\s,]*(\d{1,2})[:：](\d{2}))?`;
/** Year, month and day as numbers with one mark between each, in any script: 2026-09-28, 2026/9/28, 2026.9.28, 2026年9月28日. */
type StampShape = { readonly pattern: string; readonly order: readonly ("year" | "month" | "day")[]; readonly months: ReadonlyMap<string, number> | null };
const NUMERIC_STAMP: StampShape = { pattern: String.raw`(\d{4})[^\d\s](\d{1,2})[^\d\s](\d{1,2})` + CLOCK, order: ["year", "month", "day"], months: null };
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const shapesByLocale = new Map<string, StampShape[]>();

/**
 * How a language writes a whole date, learned from `Intl` rather than from a word list (November 23, 2026; 23. November 2026; 23/11/2026):
 * every language a reader may use reads the same way, with no table of languages here.
 */
function localeShapes(locale: string): StampShape[] {
  const known = shapesByLocale.get(locale);
  if (known) return known;
  const shapes: StampShape[] = [];
  for (const dateStyle of ["medium", "long"] as const) {
    let format: Intl.DateTimeFormat;
    try { format = new Intl.DateTimeFormat(locale, { dateStyle }); } catch { break; }
    const parts = format.formatToParts(new Date(2026, 10, 23));
    if (parts.some(part => part.type === "year" && part.value.length !== 4) || parts.some(part => !["year", "month", "day", "literal"].includes(part.type))) continue;
    const order: ("year" | "month" | "day")[] = [];
    let months: Map<string, number> | null = null;
    const pattern = parts.map(part => {
      if (part.type === "literal") return part.value.trim() ? String.raw`\s*` + escapeRegExp(part.value.trim()) + String.raw`\s*` : String.raw`\s+`;
      order.push(part.type as "year" | "month" | "day");
      if (part.type === "year") return String.raw`(\d{4})`;
      if (part.type === "day" || /^\d+$/u.test(part.value)) return String.raw`(\d{1,2})`;
      months = new Map(Array.from({ length: 12 }, (_, month) => [format.formatToParts(new Date(2026, month, 23)).find(each => each.type === "month")!.value.toLocaleLowerCase(locale), month + 1]));
      return "(" + [...months.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|") + ")";
    }).join("") + CLOCK;
    if (!shapes.some(shape => shape.pattern === pattern)) shapes.push({ pattern, order, months });
  }
  shapesByLocale.set(locale, shapes);
  return shapes;
}

/**
 * Every date written in `text`, in order: year-month-day with marks between in any script, and the whole dates of the reader's language
 * as `Intl` writes them. What the person wrote is only read, never changed.
 */
export function writtenStamps(text: string, locale: string | undefined = activeUiIntlLocale()): WrittenStamp[] {
  const found: WrittenStamp[] = [];
  for (const shape of [NUMERIC_STAMP, ...(locale ? localeShapes(locale) : [])]) {
    for (const match of text.matchAll(new RegExp(shape.pattern, "giu"))) {
      const field = (name: "year" | "month" | "day") => match[shape.order.indexOf(name) + 1]!;
      const month = shape.months && !/^\d+$/u.test(field("month")) ? shape.months.get(field("month").toLocaleLowerCase(locale)) : Number(field("month"));
      if (!month) continue;
      const [hour, minute] = [match[4], match[5]];
      found.push({ index: match.index, at: `${field("year")}-${String(month).padStart(2, "0")}-${field("day").padStart(2, "0")}T${(hour ?? "12").padStart(2, "0")}:${minute ?? "00"}` });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

/** The JSON object in a model reply that may carry a code fence or words around it; null when there is none. */
export function replyObject(raw: string): Record<string, unknown> | null {
  const whole = raw.trim().replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, "");
  for (const candidate of [whole, raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)]) {
    try { const value = JSON.parse(candidate); if (value && typeof value === "object" && !Array.isArray(value)) return value; } catch { /* next */ }
  }
  return null;
}
