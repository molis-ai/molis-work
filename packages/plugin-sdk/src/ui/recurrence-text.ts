import { RECURRENCE_VALUE, type RecurrenceRule, type RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { localDate } from "../local-date.js";
import { clockInstant, recurrenceProblem } from "../recurrence.js";
import { activeUiIntlLocale, t } from "./text.js";
import { dateArg, listArg } from "./text-lookup.js";

const NTH = { 1: "common.recurrence.nth-1", 2: "common.recurrence.nth-2", 3: "common.recurrence.nth-3", 4: "common.recurrence.nth-4", 5: "common.recurrence.nth-5", [-1]: "common.recurrence.nth-last" } as const;
const ORDINAL = { one: "common.recurrence.ordinal-one", two: "common.recurrence.ordinal-two", few: "common.recurrence.ordinal-few", other: "common.recurrence.ordinal-other" } as const;

const WEEKDAY = ["common.recurrence.weekday-1", "common.recurrence.weekday-2", "common.recurrence.weekday-3", "common.recurrence.weekday-4", "common.recurrence.weekday-5", "common.recurrence.weekday-6", "common.recurrence.weekday-7"] as const;
const MONTH = ["common.recurrence.month-1", "common.recurrence.month-2", "common.recurrence.month-3", "common.recurrence.month-4", "common.recurrence.month-5", "common.recurrence.month-6",
  "common.recurrence.month-7", "common.recurrence.month-8", "common.recurrence.month-9", "common.recurrence.month-10", "common.recurrence.month-11", "common.recurrence.month-12"] as const;

/** A weekday's name, 1 Monday to 7 Sunday. */
export const recurrenceWeekday = (weekday: number): string => t.text(WEEKDAY[weekday - 1]!);
/** A month's name, 1 to 12. */
export const recurrenceMonth = (month: number): string => t.text(MONTH[month - 1]!);
/** Which one of the month: the first, the last. */
export const recurrenceNth = (nth: number): string => t.text(NTH[nth as keyof typeof NTH]);
const ordinal = (value: number): string => {
  const form = new Intl.PluralRules(activeUiIntlLocale(), { type: "ordinal" }).select(value);
  return t.text(ORDINAL[form as keyof typeof ORDINAL] ?? ORDINAL.other, { value });
};

/** Which months the rule comes up in: "every month", "every 3 months", "every quarter", "every February". */
function monthsText(rule: RecurrenceRule): string {
  const count = rule.every, month = rule.month ?? 1;
  if (rule.unit === "month") return count === 1 ? t.text("common.recurrence.months-1") : t.text("common.recurrence.months-n", { count });
  if (rule.unit === "year") return count === 1 ? t.text("common.recurrence.years-1", { month: recurrenceMonth(month) }) : t.text("common.recurrence.years-n", { count, month: recurrenceMonth(month) });
  // The first Monday of a quarter is in its first month and its last day in its third, so those need no month named.
  const named = !(month === 1 && (rule.day?.on === "date" || (rule.day?.on === "weekday" && rule.day.nth !== -1)) || month === 3 && (rule.day?.on === "last" || (rule.day?.on === "weekday" && rule.day.nth === -1)));
  const quarters = count === 1 ? t.text("common.recurrence.quarters-1") : t.text("common.recurrence.quarters-n", { count });
  return named ? t.text("common.recurrence.month-of-quarter", { quarters, month: ordinal(month) }) : quarters;
}

/** A repeat rule in one line in the interface language, its end left out: "The last day of every month". */
export function recurrenceText(rule: RecurrenceRule): string {
  if (rule.unit === "day") return rule.every === 1 ? t.text("common.recurrence.days-1") : t.text("common.recurrence.days-n", { count: rule.every });
  if (rule.unit === "week") {
    const days = t.text("common.generated.formatted", { value: listArg([...(rule.weekdays ?? [])].sort((a, b) => a - b).map(recurrenceWeekday)) });
    return rule.every === 1 ? t.text("common.recurrence.weeks-1", { days }) : rule.every === 2 ? t.text("common.recurrence.weeks-2", { days }) : t.text("common.recurrence.weeks-n", { count: rule.every, days });
  }
  const months = monthsText(rule), day = rule.day!;
  const said = day.on === "last" ? t.text("common.recurrence.on-last", { months })
    : day.on === "date" ? t.text("common.recurrence.on-date", { months, date: ordinal(day.date) })
    : t.text("common.recurrence.on-weekday", { months, nth: recurrenceNth(day.nth), weekday: recurrenceWeekday(day.weekday) });
  if (rule.missing !== "skip" || day.on === "last") return said;
  return rule.unit === "year" ? t.text("common.recurrence.skip-years", { rule: said }) : t.text("common.recurrence.skip-months", { rule: said });
}

/** When it stops, or an empty string when it does not. */
function recurrenceEndText(rule: RecurrenceRule): string {
  if (rule.until !== undefined && rule.count !== undefined) {
    return t.text("common.recurrence.until-or-count", { date: dateArg(rule.until, "date"), count: rule.count });
  }
  if (rule.until !== undefined) return t.text("common.recurrence.until", { date: dateArg(rule.until, "date") });
  return rule.count === undefined ? "" : t.text("common.recurrence.count", { count: rule.count });
}

/** A zone as people name it, "China Standard Time", in the interface language. */
export const zoneName = (zone: string): string =>
  new Intl.DateTimeFormat(activeUiIntlLocale(), { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(new Date()).find(part => part.type === "timeZoneName")?.value ?? zone;

/**
 * A rule with its clock time, if it has one, and its end, in one line: "Every Monday, 09:00, until June 30, 2027". The zone is said when it is
 * a fixed one, and the start while it is still ahead: the same words must not stand for two different times.
 */
export function recurrenceTimingText({ rule, time, time_zone: zone, start }: { readonly rule: RecurrenceRule; readonly time?: string | null; readonly time_zone?: string | null; readonly start?: string }): string {
  let said = recurrenceText(rule);
  if (time) said = t.text("common.recurrence.with-time", { rule: said, time: dateArg(clockInstant("2024-01-01", time, null), "time") });
  if (time && zone) said = t.text("common.recurrence.with-zone", { rule: said, zone: zoneName(zone) });
  if (start !== undefined && start > localDate(new Date(), zone ?? undefined)) said = t.text("common.recurrence.with-start", { rule: said, date: dateArg(start, "date") });
  const end = recurrenceEndText(rule);
  return end ? t.text("common.recurrence.with-end", { rule: said, end }) : said;
}

/** An action's input as a confirmation shows it, when its schema says it is a repeat rule: in words. Null for any other value, and for a rule that cannot be used. */
export function recurrenceValueText(declared: unknown, value: unknown): string | null {
  const schema = declared as { $comment?: unknown; anyOf?: unknown[]; oneOf?: unknown[] } | null | undefined;
  if (!schema || !value || typeof value !== "object") return null;
  const wrapped = schema.anyOf ?? schema.oneOf;
  if (wrapped) return wrapped.map(option => recurrenceValueText(option, value)).find(Boolean) ?? null;
  const timing = schema.$comment === RECURRENCE_VALUE.timing;
  if (!timing && schema.$comment !== RECURRENCE_VALUE.rule) return null;
  try {
    const rule = timing ? (value as RecurrenceTiming).rule : value as RecurrenceRule;
    // From its own start when it has one; otherwise any day will do to tell whether the rule reads.
    if (recurrenceProblem(rule, timing ? (value as RecurrenceTiming).start : "2024-01-01")) return null;
    return recurrenceTimingText(timing ? value as RecurrenceTiming : { rule });
  } catch { return null; }
}

/** The shared repeat editor's rules (`mountRecurrenceEditor`), for a page to put before its own. */
export const RECURRENCE_EDITOR_STYLES = `
  .mw-rec { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .mw-rec-title { min-height: 1.45em; color: var(--ink); font-size: 19px; font-weight: 620; line-height: 1.45; text-wrap: balance; }
  .mw-rec-say { display: grid; gap: 6px; }
  .mw-rec-hint, .mw-rec-none { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .mw-rec-none { color: var(--ink); font-size: 13px; }
  .mw-rec-note { display: flex; align-items: flex-start; gap: 8px; margin: 0; color: var(--ink-soft); font-size: 13px; line-height: 1.6; > svg { flex: none; width: 15px; height: 15px; margin-top: 3px; color: var(--muted); } }
  .mw-rec-rows { display: grid; grid-template-columns: max-content minmax(0, 1fr); align-items: center; gap: 2px 14px; margin: 8px 0 4px; }
  .mw-rec-row { display: contents; > span { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; min-height: 36px; font-size: 14px; } > span:first-child { color: var(--muted); font-size: 13px; }
    :is(.mw-select, .mw-select-picker, .mw-select-picker__trigger, .mw-input) { width: auto; max-width: 100%; } .mw-rec-count { width: 5.5em; } .mw-toggle { padding-inline: 10px; } }
  .mw-rec-week { display: flex; gap: 4px; }
  .mw-rec-day { width: 30px; height: 30px; padding: 0; border: 0; border-radius: 50%; background: var(--control-fill); color: var(--ink-soft); font: inherit; font-size: 12px; cursor: pointer; &:hover { color: var(--ink); } &[aria-pressed="true"] { background: var(--action); color: var(--action-ink); } }
  .mw-rec-head { margin: 8px 0 0; color: var(--muted); font-size: 12px; font-weight: 500; }
  .mw-rec-next { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; color: var(--ink); font-size: 14px; font-variant-numeric: tabular-nums; li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; min-height: 28px; } small { color: var(--muted); font-size: 12px; } }
  @media (pointer: coarse) { .mw-rec-day { width: 40px; height: 40px; } .mw-rec-row > span { min-height: 44px; } }
`;
