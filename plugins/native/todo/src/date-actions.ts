import { date, text, time } from "./action-schema.js";
import { replyFlags, TODO_DATES_REPLY_SCHEMA, type TodoDatesReply, type TodoModelCall } from "./model-replies.js";
import { createActionDefinition, nullableSchema as nullable, objectSchema as object, arraySchema, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { actionAvailabilityForCaller, actionErrorFromAvailability, bindActionHandler, type ActionAvailability, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { anchorText, resolveTodoDate, todoDateExpression, wallClock } from "./date-reading.js";
import { todoModelRequired } from "./error.js";
import type { TodoQuickPart, TodoQuickRead } from "./quick-entry.js";

const part = object({ field: { enum: ["due_date", "planned_date", "remind_at"] }, phrase: text, date, time: nullable(time), note: nullable(text) });

/** A reminder asked for without a time rings in the morning. */
const MORNING = "09:00";

const readInput = object({ text: { ...text, minLength: 1, title: "这一句待办" },
  now: { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$", title: "此刻（本人所在地的日期和时间）" } }, ["text"]);

export const todoDateActions = {
  /** The quick entry asks this once typing pauses; it writes nothing, and a newer line simply asks again. */
  read: createActionDefinition<InferActionInput<typeof readInput>, TodoQuickRead>("todo.dates.read", "query", {
    title: "读出一句待办里的日期", description: "Read planned dates, deadlines and reminders from a one-line to-do and resolve their dates without saving anything.",
    scope: "project", audiences: ["user"], permissions: ["todo:read", "model:invoke"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" },
    input_schema: readInput,
    output_schema: object({ parts: arraySchema(part), raw_reply: text, json_invalid: { const: true }, truncated: { const: true } }, ["parts"]),
  }),
};

export function quickDatesPrompt(line: string, now: Date): PromptCall {
  return { prompt_id: "todo.dates.read", data: "", materials: { source: "todo.quick-entry", ...anchorText(now), text: line } };
}

/**
 * The dates of the model's reply that hold up: words that really are in the line and a day that exists. Each field is
 * filled once, by its first such date. The line itself is never changed.
 */
export function readQuickDates(reply: TodoDatesReply, line: string, now: Date): TodoQuickRead {
  const parts: TodoQuickPart[] = [];
  for (const value of reply.dates) {
    const phrase = value.phrase.trim();
    if (!phrase || !line.includes(phrase)) continue;
    const expression = todoDateExpression({ ...value.when, ambiguity: value.ambiguity });
    const field: TodoQuickPart["field"] = value.remind === true ? "remind_at" : value.by === true ? "due_date" : "planned_date";
    // A time alone names a day only for a reminder ("9点提醒我"): due and planned dates need the day itself.
    if (!expression || (expression.kind === "time" && field !== "remind_at") || parts.some(other => other.field === field)) continue;
    const reading = resolveTodoDate(expression, now);
    if (!reading) continue;
    parts.push({ field, phrase, date: reading.date, time: field === "remind_at" ? reading.time ?? MORNING : reading.time, note: expression.ambiguity });
  }
  return { parts };
}

export interface TodoDatePorts {
  complete?: TodoModelCall;
  modelAvailability(): ActionAvailability;
  now?(): Date;
}

export function createTodoDateHandlers(ports: TodoDatePorts): ActionHandlerBinding[] {
  return [bindActionHandler(todoDateActions.read, async (input, caller) => {
    if (!ports.complete) throw actionErrorFromAvailability(todoModelRequired());
    // The page's own wall clock when it sent one: that is where "tomorrow" is.
    const now = (input.now ? wallClock(input.now) : null) ?? ports.now?.() ?? new Date();
    const reply = await ports.complete(quickDatesPrompt(input.text, now), { signal: caller.signal, output: { schema: TODO_DATES_REPLY_SCHEMA, name: "todo_dates" } });
    // Nothing is written; a read that was cancelled while the model answered still hands nothing back (C-09).
    await caller.beforeEffect();
    if (reply.json_invalid || reply.truncated) return { parts: [], raw_reply: reply.text, ...replyFlags(reply) };
    return readQuickDates(reply.value as TodoDatesReply, input.text, now);
  }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) })];
}
