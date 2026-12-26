/**
 * How something repeats on the calendar: the one rule every plugin, the due registry and the shared editor use. A rule counts civil days,
 * never spans of 24 hours, so a clock time stays the same across a daylight saving change. The calculation is the plugin SDK's
 * (`recurrenceDates`, `nextRecurrenceTimes`); no plugin does its own.
 */
import type { ActionDefinition, InferActionInput } from "./actions.js";

const weekday = { type: "integer", minimum: 1, maximum: 7 } as const;
const civilDate = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;

/** Which day of the month: a date, the last day, or the nth of a weekday (`-1` is the last one). */
const recurrenceDaySchema = { anyOf: [
  { type: "object", properties: { on: { const: "date" }, date: { type: "integer", minimum: 1, maximum: 31 } }, required: ["on", "date"], additionalProperties: false },
  { type: "object", properties: { on: { const: "last" } }, required: ["on"], additionalProperties: false },
  { type: "object", properties: { on: { const: "weekday" }, nth: { enum: [1, 2, 3, 4, 5, -1] }, weekday }, required: ["on", "nth", "weekday"], additionalProperties: false },
] } as const;

/** R8: Upper bound on a counted recurrence rule so bounded scans stay fast and predictable. */
export const RECURRENCE_MAX_COUNT = 10_000;

/** Marks the two schemas below, so that a confirmation shows such a value in words and not field by field (`recurrenceValueText`). */
export const RECURRENCE_VALUE = { rule: "value:recurrence-rule", timing: "value:recurrence-timing" } as const;
export const recurrenceRuleSchema = { type: "object", $comment: RECURRENCE_VALUE.rule, properties: {
  unit: { enum: ["day", "week", "month", "quarter", "year"] },
  every: { type: "integer", minimum: 1, description: "Repeat every this many units. 1 is every one." },
  weekdays: { type: "array", items: weekday, uniqueItems: true, minItems: 1, description: "For week only. 1 is Monday and 7 is Sunday." },
  month: { type: "integer", minimum: 1, maximum: 12, description: "For year, the month from 1 to 12. For quarter, the month within the quarter from 1 to 3." },
  day: { ...recurrenceDaySchema, description: "For month, quarter and year." },
  missing: { enum: ["last", "skip"], description: "When the month lacks that day: last uses its last such day, skip leaves the month out. Defaults to last." },
  until: { ...civilDate, description: "Inclusive end date. If omitted, count can still limit the series." },
  count: { type: "integer", minimum: 1, maximum: RECURRENCE_MAX_COUNT, description: "Maximum occurrences from the start date. The earlier of the two limits applies. Omit both for an open-ended series." },
}, required: ["unit", "every"], additionalProperties: false } as const;
export type RecurrenceRule = InferActionInput<typeof recurrenceRuleSchema>;
export type RecurrenceDay = NonNullable<RecurrenceRule["day"]>;

/** A rule with the first date it may fall on, its clock time, and the zone that clock is read in: `null` follows this computer. */
export const recurrenceTimingSchema = { type: "object", $comment: RECURRENCE_VALUE.timing, properties: {
  rule: recurrenceRuleSchema,
  start: { ...civilDate, description: "The first date it may fall on." },
  time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "Local clock time in HH:MM." },
  time_zone: { type: ["string", "null"], description: "An IANA time zone to keep, or null to follow the computer it runs on." },
}, required: ["rule", "start", "time", "time_zone"], additionalProperties: false } as const;
export type RecurrenceTiming = InferActionInput<typeof recurrenceTimingSchema>;

/**
 * A plain interval, for work with no clock time of its own (a source read every 30 minutes): first at `from`, then every so many minutes
 * after it. Its missed times are one gap, not a list: only the first is noted.
 */
export interface DueInterval { readonly every_minutes: number; readonly from: string }
/** What an entry of the due registry may repeat by. */
export type DueRepeat = RecurrenceTiming | DueInterval;

const readInput = { type: "object", properties: {
  text: { type: "string", minLength: 1, pattern: "\\S", description: "The person's own sentence about how something repeats." },
  start: { ...civilDate, description: "The date it may first fall on." },
}, required: ["text", "start"], additionalProperties: false } as const;
const readOutput = { type: "object", properties: {
  rule: { anyOf: [recurrenceRuleSchema, { type: "null" }], description: "The rule the sentence states, or null when it could not be told." },
  time: { type: ["string", "null"], description: "The clock time the sentence names in HH:MM, or null when it names none." },
  unclear: { type: ["string", "null"], description: "The words of the sentence that could not be told apart, copied exactly, or null." },
}, required: ["rule", "time", "unclear"], additionalProperties: false } as const;
/** What a sentence about repeating was read as. `rule` null: it could not be told, and `unclear` quotes which words when the model could say. */
export type RecurrenceReading = InferActionInput<typeof readOutput>;

/** The platform reads one sentence into a rule (`system.home`), for the shared editor. It writes nothing: the person sees the rule and keeps or changes it. */
export const recurrenceReadAction: ActionDefinition<InferActionInput<typeof readInput>, RecurrenceReading> = { capability_id: "recurrence.read", operation: "query", action: {
  title: "Read how something repeats", description: "Read one sentence such as \"the first Monday of every quarter at nine\" into a repeat rule. Uses the person's default text model. Changes nothing.",
  kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"], permissions: ["model:invoke"], subject_kinds: [],
  execution: { cost: "metered" }, input_schema: readInput, output_schema: readOutput,
} };
