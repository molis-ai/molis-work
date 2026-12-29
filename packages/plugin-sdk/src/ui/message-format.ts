import { type TextArg, type TextDateOptions, type TextDateStyle, type TextNumberStyle, type UiMessage } from "@molis-ai/molis-work-contracts/platform/ui";
import { isTimeZone, localDate } from "../local-date.js";
import { fillMessage } from "../json-value.js";

// One sentence, formatted (specs/font-and-skin-system/a-section-contract.md §3.5). The plural form is chosen and the values are written with
// `Intl`; `fillMessage` still does the replacing, so there is one way of filling a message. Nothing here escapes: the callers do that once, on the whole text.

export interface MessageFormatOptions {
  /** The moment `relative` counts from; tests fix it. */
  readonly now?: number;
  /** Told when an argument cannot be shown as asked: a bad date, a plural whose argument is not a number. */
  readonly problem?: (code: string) => void;
}

type Locale = string | undefined;

const NUMBER_OPTIONS: Readonly<Record<TextNumberStyle, Intl.NumberFormatOptions>> = {
  decimal: {},
  percent: { style: "percent" },
  compact: { notation: "compact" },
};

const DATE_OPTIONS: Readonly<Record<Exclude<TextDateStyle, "relative">, Intl.DateTimeFormatOptions>> = {
  date: { dateStyle: "medium" },
  time: { timeStyle: "short" },
  datetime: { dateStyle: "medium", timeStyle: "short" },
  "datetime-numeric": { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false },
  "time-with-seconds": { hour: "numeric", minute: "numeric", second: "numeric" },
  "datetime-with-seconds": { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" },
  weekday: { weekday: "long" },
  "weekday-narrow": { weekday: "narrow" },
  "month-day": { month: "long", day: "numeric" },
  "month-day-time": { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" },
  "weekday-month-day": { weekday: "short", month: "long", day: "numeric" },
  "year-month": { year: "numeric", month: "long" },
};

const SECONDS_IN: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [["year", 31_536_000], ["month", 2_592_000], ["day", 86_400], ["hour", 3_600], ["minute", 60]];

/** ISO 8601 only, so the runtime's own guesses at other spellings cannot differ between a server and a browser. */
const ISO_AT = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/u;

interface Moment { readonly ms: number; readonly dateOnly: boolean }

function momentOf(at: string): Moment | null {
  const match = ISO_AT.exec(at);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  if (match[4] === undefined) return { ms: calendar.getTime(), dateOnly: true };
  const ms = new Date(at).getTime();
  return Number.isNaN(ms) ? null : { ms, dateOnly: false };
}

function todayUtcDay(now: number, timeZone?: string): number {
  // A bare ISO calendar date parses at UTC midnight, so DST never shortens or lengthens the comparison day.
  return Date.parse(localDate(new Date(now), timeZone));
}

function relativeText(moment: Moment, locale: Locale, now: number, timeZone?: string): string {
  // A date without a time counts whole days from today's date in the requested zone (or where the reader is).
  const seconds = (moment.dateOnly ? moment.ms - todayUtcDay(now, timeZone) : moment.ms - now) / 1000;
  const size = Math.abs(seconds);
  const smallest: readonly [Intl.RelativeTimeFormatUnit, number] = moment.dateOnly ? ["day", 86_400] : ["second", 1];
  const [unit, length] = SECONDS_IN.find(([, inUnit]) => size >= inUnit) ?? smallest;
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.round(seconds / length), unit);
}

function dateText(moment: Moment, style: TextDateStyle, locale: Locale, now: number, timeZone?: string): string {
  if (style === "relative") return relativeText(moment, locale, now, timeZone);
  const options = DATE_OPTIONS[style];
  // A date without a time is shown as it is written: no zone can move it to another day, and it has no time to show.
  if (moment.dateOnly) return new Intl.DateTimeFormat(locale, { ...(options.hour || options.timeStyle ? DATE_OPTIONS.date : options), timeZone: "UTC" }).format(moment.ms);
  return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(moment.ms);
}

/** A date in the language. A value that cannot be read is shown as written and reported: one bad row does not fail a whole render. */
export function formatDate(at: string, style: TextDateStyle, locale: Locale, options: MessageFormatOptions & TextDateOptions = {}): string {
  const timeZone = options.time_zone;
  if (timeZone !== undefined && !isTimeZone(timeZone)) { options.problem?.("ui.text_bad_time_zone"); return at; }
  try {
    const moment = momentOf(at);
    // With an explicit zone, a time must be an instant, not an unqualified local wall time.
    if (moment !== null && (timeZone === undefined || moment.dateOnly || /(?:Z|[+-]\d{2}:\d{2})$/u.test(at))) {
      return dateText(moment, style, locale, options.now ?? Date.now(), timeZone);
    }
  } catch {
    // `Intl` refusing it (a year out of its range) is the same bad value as one that does not parse: reported below.
  }
  options.problem?.("ui.text_bad_date");
  return at;
}

/** A number in the language. No style means `decimal`, which groups digits. */
export function formatNumber(value: number, locale: Locale, style: TextNumberStyle = "decimal"): string {
  return new Intl.NumberFormat(locale, NUMBER_OPTIONS[style]).format(value);
}

/** Keep ordinary four-place USD receipts ungrouped. Show extra digits for costs smaller than the last displayed place. */
export function formatCostAmount(amount: number, locale: Locale, minimumFractionDigits: 2 | 4 = 2): string {
  const magnitude = Math.abs(amount);
  const tiny = magnitude > 0 && magnitude < 10 ** -minimumFractionDigits;
  if (!tiny && minimumFractionDigits === 4) return amount.toFixed(4);
  const maximumFractionDigits = tiny ? Math.min(18, 2 - Math.floor(Math.log10(magnitude))) : minimumFractionDigits;
  const options: Intl.NumberFormatOptions = { minimumFractionDigits, maximumFractionDigits };
  if (tiny && magnitude < 1e-17) options.notation = "scientific";
  return new Intl.NumberFormat(locale, options).format(amount);
}

/** A list the way the language joins one, with its own separator ("A、B、C", "A, B, C"). */
export function formatList(items: readonly string[], locale: Locale): string {
  return new Intl.ListFormat(locale, { style: "narrow", type: "conjunction" }).format(items);
}

function argText(arg: TextArg, locale: Locale, options: MessageFormatOptions): string {
  if (arg.kind === "text") return arg.text;
  if (arg.kind === "list") return formatList(arg.items, locale);
  if (arg.kind === "date") return formatDate(arg.at, arg.style, locale, { ...options, time_zone: arg.time_zone });
  // A plain number may be a year, a port or a version, and none of those are grouped: grouping is asked for by a style.
  return arg.style === undefined ? new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 20 }).format(arg.number) : formatNumber(arg.number, locale, arg.style);
}

function pluralText(message: Exclude<UiMessage, string>, args: readonly TextArg[], locale: Locale, options: MessageFormatOptions): string {
  const arg = args.find((candidate) => candidate.name === message.plural_arg);
  if (arg?.kind !== "number") {
    options.problem?.("ui.text_plural_arg");
    return message.forms.other;
  }
  return message.forms[new Intl.PluralRules(locale).select(arg.number)] ?? message.forms.other;
}

/** The text of a message in a language: the plural form chosen by the number's value, then every argument written in. */
export function formatMessage(message: UiMessage, args: readonly TextArg[] = [], locale?: string, options: MessageFormatOptions = {}): string {
  const text = typeof message === "string" ? message : pluralText(message, args, locale, options);
  return fillMessage(text, Object.fromEntries(args.map((arg) => [arg.name, argText(arg, locale, options)])));
}
