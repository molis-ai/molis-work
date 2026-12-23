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

const int = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
const note = (value: unknown): string | null => typeof value === "string" && value.trim() ? [...value.trim()].slice(0, 200).join("") : null;

/** The model's expression checked for shape; anything else is no expression. */
export function todoDateExpression(value: unknown): TodoDateExpression | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const extra = { time: isTodoTime(raw.time) ? raw.time : null, ambiguity: note(raw.ambiguity) };
  const offset = typeof raw.offset === "number" && Number.isSafeInteger(raw.offset) ? raw.offset : null;
  const weekday = int(raw.weekday, 1, 7), day = int(raw.day, 1, 31), month = int(raw.month, 1, 12);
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
const clock = { type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" } as const;
const optTime = nullable(clock), optDate = nullable({ type: "string", format: "date" });
const offsetSchema = { type: "integer" } as const;
const weekdaySchema = { type: "integer", minimum: 1, maximum: 7 } as const;
const daySchema = { type: "integer", minimum: 1, maximum: 31 } as const;
const materialIdx = { type: "integer", minimum: 1 } as const;

const whenSchema = { anyOf: [
  object({ kind: { enum: ["date"] }, year: nullable({ type: "integer", minimum: 1900, maximum: 2999 }), month: { type: "integer", minimum: 1, maximum: 12 }, day: daySchema, time: optTime }, ["kind", "month", "day"]),
  object({ kind: { enum: ["days"] }, offset: offsetSchema, time: optTime }, ["kind", "offset"]),
  object({ kind: { enum: ["week"] }, offset: offsetSchema, weekday: weekdaySchema, time: optTime }, ["kind", "offset", "weekday"]),
  object({ kind: { enum: ["weekday"] }, weekday: weekdaySchema, time: optTime }, ["kind", "weekday"]),
  object({ kind: { enum: ["month"] }, offset: offsetSchema, day: { anyOf: [daySchema, { enum: ["last"] }] }, time: optTime }, ["kind", "offset", "day"]),
  object({ kind: { enum: ["month_day"] }, day: daySchema, time: optTime }, ["kind", "day"]),
  object({ kind: { enum: ["time"] }, time: clock }),
] } as const;

export const TODO_DATES_REPLY_SCHEMA = object({ dates: array(object({
  phrase: text, when: whenSchema, by: bool, remind: bool, ambiguity: nullable(text),
}, ["phrase", "when"])) });
export type TodoDatesReply = InferActionInput<typeof TODO_DATES_REPLY_SCHEMA>;

const changes = object({ title: nullable(text), due_date: optDate, due_time: optTime, planned_date: optDate, notes: nullable(text) }, []);
const candidate = object({
  ref: text, kind: { enum: ["request", "commitment", "waiting", "suggestion"] }, title: { ...text, pattern: "\\S" }, why: text,
  owner: object({ who: text, stated: bool }), due: nullable(object({ phrase: nullable(text), date: optDate, time: optTime, when: nullable(whenSchema), ambiguity: nullable(text) }, [])),
  suggested_date: optDate, topic: nullable(text), waiting: nullable(object({ who: text, what: text, address: nullable(text) }, ["who", "what"])),
  evidence: array(object({ material: materialIdx, excerpt: text })), uncertain: array(text), depends_on: array(text),
  existing: nullable(object({ id: text, relation: { enum: ["same", "update", "conflict", "maybe_done"] }, changes, reason: text }, ["id", "relation"])),
}, ["kind", "title"]);

export const TODO_ORGANIZE_REPLY_SCHEMA = object({ candidates: array(candidate), reference_only: array(object({ material: materialIdx, summary: text })) });
export type TodoOrganizeReply = InferActionInput<typeof TODO_ORGANIZE_REPLY_SCHEMA>;

const partSchema = object({ field: { enum: ["due_date", "planned_date", "remind_at"] }, phrase: text, date, time: nullable(time), note: nullable(text) });
const MORNING = "09:00";
const readInput = object({ text: { ...text, minLength: 1, title: "这一句待办" },
  now: { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$", title: "此刻（本人所在地的日期和时间）" } }, ["text"]);

export const todoDateActions = {
  read: createActionDefinition<InferActionInput<typeof readInput>, TodoQuickRead>("todo.dates.read", "query", {
    title: "读出一句待办里的日期", description: "Read planned dates, deadlines and reminders from a one-line to-do and resolve their dates without saving anything.",
    scope: "project", audiences: ["user"], permissions: ["todo:read", "model:invoke"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" },
    input_schema: readInput,
    output_schema: object({ parts: array(partSchema), raw_reply: text, json_invalid: { const: true }, truncated: { const: true } }, ["parts"]),
  }),
};

export function readQuickDates(reply: TodoDatesReply, line: string, now: Date): TodoQuickRead {
  const parts: TodoQuickPart[] = [];
  for (const value of reply.dates) {
    const phrase = value.phrase.trim();
    if (!phrase || !line.includes(phrase)) continue;
    const expression = todoDateExpression({ ...value.when, ambiguity: value.ambiguity });
    const field: TodoQuickPart["field"] = value.remind === true ? "remind_at" : value.by === true ? "due_date" : "planned_date";
    if (!expression || (expression.kind === "time" && field !== "remind_at") || parts.some(other => other.field === field)) continue;
    const reading = resolveTodoDate(expression, now);
    if (!reading) continue;
    parts.push({ field, phrase, date: reading.date, time: field === "remind_at" ? reading.time ?? MORNING : reading.time, note: expression.ambiguity });
  }
  return { parts };
}

export function createTodoDateHandlers(ports: { complete?: TodoModelCall; modelAvailability(): ActionAvailability; now?(): Date }): ActionHandlerBinding[] {
  return [bindActionHandler(todoDateActions.read, async (input, caller) => {
    if (!ports.complete) throw actionErrorFromAvailability(todoModelRequired());
    const now = (input.now ? wallClock(input.now) : null) ?? ports.now?.() ?? new Date();
    const prompt: PromptCall = { prompt_id: "todo.dates.read", data: "", materials: { source: "todo.quick-entry", ...anchorText(now), text: input.text } };
    const reply = await ports.complete(prompt, { signal: caller.signal, output: { schema: TODO_DATES_REPLY_SCHEMA, name: "todo_dates" } });
    await caller.beforeEffect();
    if (reply.json_invalid || reply.truncated) return { parts: [], raw_reply: reply.text, ...replyFlags(reply) };
    return readQuickDates(reply.value as TodoDatesReply, input.text, now);
  }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) })];
}
