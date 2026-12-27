import { actionAvailabilityForCaller, actionErrorFromAvailability, bindActionHandler, type ActionAvailability, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelRequest, PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { arraySchema as array, createActionDefinition, nullableSchema as nullable, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiIntlLocale, firstDayOfWeek } from "@molis-ai/molis-work-plugin-sdk/ui";
import { date, isTodoDate, isTodoTime, localDate, text, time, todoModelRequired } from "./action-schema.js";
import type { TodoQuickPart, TodoQuickRead } from "./shared.js";

/**
 * Which day some words name, as the model understood them (any language). The model only says what the words mean; the day
 * itself is counted here from an anchor (when the words were written, in the writer's wall clock). Weeks run Monday (1) to Sunday (7).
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

/** A whole number, also one written as text: some models hand every part of a form over as text. */
const whole = (value: unknown): number | null => {
  const number = typeof value === "string" && /^[+-]?\d{1,9}$/u.test(value.trim()) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) ? number : null;
};
const int = (value: unknown, min: number, max: number): number | null => { const number = whole(value); return number !== null && number >= min && number <= max ? number : null; };
/** `HH:MM`, also given as `8:30` or with seconds. Null when no time is given, undefined when what is given names none. */
const clock = (value: unknown): string | null | undefined => {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  const given = typeof value === "string" ? /^(\d{1,2}):(\d{2})(?::[0-5]\d)?$/u.exec(value.trim()) : null, time = given && `${given[1]!.padStart(2, "0")}:${given[2]}`;
  return isTodoTime(time) ? time : undefined;
};
const note = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

/** The model's expression checked for shape; anything else is no expression. Nor is one whose time cannot be read: the day alone would pass for all of it. */
export function todoDateExpression(value: unknown): TodoDateExpression | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const time = clock(raw.time);
  if (time === undefined) return null;
  const extra = { time, ambiguity: note(raw.ambiguity) };
  const offset = whole(raw.offset);
  const weekday = int(raw.weekday, 1, 7), day = int(raw.day, 1, 31), month = int(raw.month, 1, 12);
  switch (raw.kind) {
    case "date": {
      const said = raw.year !== null && raw.year !== undefined && raw.year !== "", year = said ? int(raw.year, 1900, 2999) : null;
      if (month === null || day === null || (said && year === null)) return null;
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
    case "time": return extra.time ? { kind: "time", ...extra } : null;
    default: return null;
  }
}

/** The day (and time) an expression names, counted from `anchor`'s wall-clock fields; null when no such day exists (2月30日). */
export function resolveTodoDate(expression: TodoDateExpression, anchor: Date): { date: string; time: string | null } | null {
  const year = anchor.getFullYear(), month = anchor.getMonth(), dateNum = anchor.getDate();
  const isoWeekday = anchor.getDay() === 0 ? 7 : anchor.getDay();
  const at = (y: number, m: number, d: number) => new Date(y, m, d);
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
        if (day && localDate(day) < localDate(at(year, month, dateNum - 31))) day = exact(year + 1, expression.month - 1, expression.day);
      }
      break;
    case "days": day = at(year, month, dateNum + expression.offset); break;
    case "week": {
      const start = firstDayOfWeek(activeUiIntlLocale());
      day = at(year, month, dateNum - (isoWeekday + 7 - start) % 7 + expression.offset * 7 + (expression.weekday + 7 - start) % 7);
      break;
    }
    case "weekday": day = at(year, month, dateNum + ((expression.weekday - isoWeekday + 7) % 7 || 7)); break;
    case "month": day = expression.day === "last" ? at(year, month + expression.offset + 1, 0) : exact(year, month + expression.offset, expression.day); break;
    case "month_day": {
      const thisMonth = exact(year, month, expression.day);
      day = thisMonth && thisMonth.getDate() < dateNum ? exact(year, month + 1, expression.day) : thisMonth;
      break;
    }
    case "time": {
      const clock = `${String(anchor.getHours()).padStart(2, "0")}:${String(anchor.getMinutes()).padStart(2, "0")}`;
      day = at(year, month, dateNum + (expression.time! <= clock ? 1 : 0));
      break;
    }
  }
  if (!day || !Number.isFinite(day.getTime())) return null;
  const resolved = localDate(day);
  return isTodoDate(resolved) ? { date: resolved, time: expression.time } : null;
}

/** The wall-clock fields of a written time; null when there is none. */
export function wallClock(value: string | null | undefined): Date | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  const written = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/u.exec(value.trim());
  if (written && (!isTodoDate(written[0].slice(0, 10)) || (written[4] && !isTodoTime(written[0].slice(11))))) return null;
  return written ? new Date(Number(written[1]), Number(written[2]) - 1, Number(written[3]), Number(written[4] ?? 12), Number(written[5] ?? 0)) : new Date(value);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The anchor as the model is told it: wall-clock date and time with its weekday. */
export function anchorText(anchor: Date): { now: string; weekday: string } {
  const clock = `${String(anchor.getHours()).padStart(2, "0")}:${String(anchor.getMinutes()).padStart(2, "0")}`;
  return { now: `${localDate(anchor)} ${clock}`, weekday: WEEKDAYS[anchor.getDay()]! };
}

interface WrittenStamp { readonly index: number; readonly at: string }
type StampShape = { readonly pattern: string; readonly order: readonly ("year" | "month" | "day")[]; readonly months: ReadonlyMap<string, number> | null };
const CLOCK = String.raw`(?:[^\d\s]?[T\s,]*(\d{1,2})[:：](\d{2}))?`;
const NUMERIC_STAMP: StampShape = { pattern: String.raw`(\d{4})[^\d\s](\d{1,2})[^\d\s](\d{1,2})` + CLOCK, order: ["year", "month", "day"], months: null };
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const shapesByLocale = new Map<string, StampShape[]>();

/** Learn how a language writes a whole date from `Intl`, without keeping a table of languages. */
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
      months = new Map(Array.from({ length: 12 }, (_, m) => [format.formatToParts(new Date(2026, m, 23)).find(each => each.type === "month")!.value.toLocaleLowerCase(locale), m + 1]));
      return "(" + [...months.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|") + ")";
    }).join("") + CLOCK;
    if (!shapes.some(shape => shape.pattern === pattern)) shapes.push({ pattern, order, months });
  }
  shapesByLocale.set(locale, shapes);
  return shapes;
}

/** Every date written in `text`, in order, as wall-clock fields (`YYYY-MM-DDTHH:MM`). */
export function writtenStamps(value: string, locale: string | undefined = activeUiIntlLocale()): WrittenStamp[] {
  const found: WrittenStamp[] = [];
  for (const shape of [NUMERIC_STAMP, ...(locale ? localeShapes(locale) : [])]) {
    for (const match of value.matchAll(new RegExp(shape.pattern, "giu"))) {
      const field = (name: "year" | "month" | "day") => match[shape.order.indexOf(name) + 1]!;
      const month = shape.months && !/^\d+$/u.test(field("month")) ? shape.months.get(field("month").toLocaleLowerCase(locale)) : Number(field("month"));
      if (!month) continue;
      found.push({ index: match.index, at: `${field("year")}-${String(month).padStart(2, "0")}-${field("day").padStart(2, "0")}T${(match[4] ?? "12").padStart(2, "0")}:${match[5] ?? "00"}` });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

export type TodoModelCall = (prompt: PromptCall, options: Pick<PluginModelRequest, "signal" | "system" | "text_materials"> & { output: PluginModelSchemaOutput }) =>
  Promise<Pick<PluginModelResult, "value" | "text" | "json_invalid" | "truncated"> & Partial<Pick<PluginModelResult, "validateResult">>>;

export const replyFlags = ({ json_invalid, truncated }: Pick<PluginModelResult, "json_invalid" | "truncated">) =>
  ({ ...(json_invalid ? { json_invalid } : {}), ...(truncated ? { truncated } : {}) });

const bool = { type: "boolean" } as const;
const materialIdx = { type: "integer", minimum: 1 } as const;

/**
 * One shape for every form, each part free to be left out: a schema refuses the whole answer, and one empty part of one date must not cost the
 * person every to-do in it. Which parts a form needs is `todoDateExpression`'s to say; what it cannot read is no date.
 */
const part = { anyOf: [{ type: "integer" }, text, { type: "null" }] } as const;
const whenSchema = object({
  kind: { enum: ["date", "days", "week", "weekday", "month", "month_day", "time"], description: "date: month and day, and the year when stated. days: offset. week: offset and weekday. weekday: weekday. month: offset and day. month_day: day. time: time alone." },
  year: part, month: part, day: { ...part, description: "The day of the month, or \"last\" in a month form." }, offset: part, weekday: { ...part, description: "1 is Monday and 7 is Sunday." },
  time: nullable({ ...text, description: "HH:MM on a 24-hour clock." }),
}, []);

export const TODO_DATES_REPLY_SCHEMA = object({ dates: array(object({
  phrase: text, when: whenSchema, by: bool, remind: bool, ambiguity: nullable(text),
}, ["phrase", "when"])) });
export type TodoDatesReply = InferActionInput<typeof TODO_DATES_REPLY_SCHEMA>;

/** The same holds here: only what a candidate is and what it is called are required, and each date is checked when it is read. */
const changes = object({ title: nullable(text), due_date: nullable(text), due_time: nullable(text), planned_date: nullable(text), notes: nullable(text) }, []);
const candidate = object({
  ref: text, kind: { enum: ["request", "commitment", "waiting", "suggestion"] }, title: { ...text, pattern: "\\S" }, why: text,
  owner: object({ who: text, stated: bool }), due: nullable(object({ phrase: nullable(text), date: nullable(text), time: nullable(text), when: nullable(whenSchema), ambiguity: nullable(text) }, [])),
  suggested_date: nullable(text), topic: nullable(text), waiting: nullable(object({ who: text, what: text, address: nullable(text) }, [])),
  evidence: array(object({ material: materialIdx, excerpt: text })), uncertain: array(text), depends_on: array(text),
  existing: nullable(object({ id: text, relation: { enum: ["same", "update", "conflict", "maybe_done"] }, changes, reason: text }, [])),
}, ["kind", "title"]);

export const TODO_ORGANIZE_REPLY_SCHEMA = object({ candidates: array(candidate), reference_only: array(object({ material: materialIdx, summary: text })) });
export type TodoOrganizeReply = InferActionInput<typeof TODO_ORGANIZE_REPLY_SCHEMA>;

const partSchema = object({ field: { enum: ["due_date", "planned_date", "remind_at"] }, phrase: text, date, time: nullable(time), note: nullable(text) });
const MORNING = "09:00";
const readInput = object({ text: { ...text, minLength: 1, title: "To-do text" },
  now: { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$", title: "Current local date and time" } }, ["text"]);

export const todoDateActions = {
  read: createActionDefinition<InferActionInput<typeof readInput>, TodoQuickRead>("todo.dates.read", "query", {
    title: "识别待办中的日期", description: "Read planned dates, deadlines and reminders from a one-line to-do and resolve their dates without saving anything.",
    scope: "project", audiences: ["user"], permissions: ["todo:read", "model:invoke"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" },
    input_schema: readInput,
    output_schema: object({ parts: array(partSchema), raw_reply: text, json_invalid: { const: true }, truncated: { const: true } }, ["parts"]),
  }),
};

/** `raw`: the reply as it came, shown when a date the line does have was given in a form nothing can be read from. */
export function readQuickDates(reply: TodoDatesReply, line: string, now: Date, raw?: string): TodoQuickRead {
  const parts: TodoQuickPart[] = [];
  let unread = false;
  for (const value of reply.dates) {
    const phrase = value.phrase.trim();
    if (!phrase || !line.includes(phrase)) continue;
    const expression = todoDateExpression({ ...value.when, ambiguity: value.ambiguity });
    const field: TodoQuickPart["field"] = value.remind === true ? "remind_at" : value.by === true ? "due_date" : "planned_date";
    if (!expression) unread = true;
    if (!expression || (expression.kind === "time" && field !== "remind_at") || parts.some(other => other.field === field)) continue;
    const reading = resolveTodoDate(expression, now);
    if (!reading) continue;
    parts.push({ field, phrase, date: reading.date, time: field === "remind_at" ? reading.time ?? MORNING : reading.time, note: expression.ambiguity });
  }
  return { parts, ...(unread && raw !== undefined ? { raw_reply: raw } : {}) };
}

export function createTodoDateHandlers(ports: { complete?: TodoModelCall; modelAvailability(): ActionAvailability; now?(): Date }): ActionHandlerBinding[] {
  return [bindActionHandler(todoDateActions.read, async (input, caller) => {
    if (!ports.complete) throw actionErrorFromAvailability(todoModelRequired());
    const now = (input.now ? wallClock(input.now) : null) ?? ports.now?.() ?? new Date();
    const prompt: PromptCall = { prompt_id: "todo.dates.read", data: "", materials: { source: "todo.quick-entry", ...anchorText(now), text: input.text } };
    const reply = await ports.complete(prompt, { signal: caller.signal, output: { schema: TODO_DATES_REPLY_SCHEMA, name: "todo_dates" } });
    await caller.beforeEffect();
    if (reply.json_invalid || reply.truncated) return { parts: [], raw_reply: reply.text, ...replyFlags(reply) };
    return readQuickDates(reply.value as TodoDatesReply, input.text, now, reply.text);
  }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) })];
}
