/**
 * How something repeats on the calendar: the one rule every plugin, the due registry and the shared editor use. A rule counts civil days,
 * never spans of 24 hours, so a clock time stays the same across a daylight saving change. The calculation is the plugin SDK's
 * (`recurrenceDates`, `nextRecurrenceTimes`); no plugin does its own.
 */
import type { InferActionInput } from "./actions.js";

const weekday = { type: "integer", minimum: 1, maximum: 7 } as const;
const civilDate = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;

/** Which day of the month: a date, the last day, or the nth of a weekday (`-1` is the last one). */
const recurrenceDaySchema = { anyOf: [
  { type: "object", properties: { on: { const: "date" }, date: { type: "integer", minimum: 1, maximum: 31 } }, required: ["on", "date"], additionalProperties: false },
  { type: "object", properties: { on: { const: "last" } }, required: ["on"], additionalProperties: false },
  { type: "object", properties: { on: { const: "weekday" }, nth: { enum: [1, 2, 3, 4, 5, -1] }, weekday }, required: ["on", "nth", "weekday"], additionalProperties: false },
] } as const;

export const recurrenceRuleSchema = { type: "object", properties: {
  unit: { enum: ["day", "week", "month", "quarter", "year"] },
  every: { type: "integer", minimum: 1, description: "Repeat every this many units. 1 is every one." },
  weekdays: { type: "array", items: weekday, uniqueItems: true, minItems: 1, description: "For week only. 1 is Monday and 7 is Sunday." },
  month: { type: "integer", minimum: 1, maximum: 12, description: "For year, the month from 1 to 12. For quarter, the month within the quarter from 1 to 3." },
  day: { ...recurrenceDaySchema, description: "For month, quarter and year." },
  missing: { enum: ["last", "skip"], description: "When the month lacks that day: last uses its last such day, skip leaves the month out. Defaults to last." },
  until: { ...civilDate, description: "The last date it may fall on, inclusive. Omit to repeat forever." },
  count: { type: "integer", minimum: 1, description: "How many times in all, counted from the start date. Omit to repeat forever." },
}, required: ["unit", "every"], additionalProperties: false } as const;
export type RecurrenceRule = InferActionInput<typeof recurrenceRuleSchema>;
export type RecurrenceDay = NonNullable<RecurrenceRule["day"]>;

/** A rule with the first date it may fall on, its clock time, and the zone that clock is read in: `null` follows this computer. */
export const recurrenceTimingSchema = { type: "object", properties: {
  rule: recurrenceRuleSchema,
  start: { ...civilDate, description: "The first date it may fall on." },
  time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "Local clock time in HH:MM." },
  time_zone: { type: ["string", "null"], description: "An IANA time zone to keep, or null to follow the computer it runs on." },
}, required: ["rule", "start", "time", "time_zone"], additionalProperties: false } as const;
export type RecurrenceTiming = InferActionInput<typeof recurrenceTimingSchema>;
