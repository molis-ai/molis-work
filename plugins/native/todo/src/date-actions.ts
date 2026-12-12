import { TODO_DATES_REPLY_SCHEMA, type TodoDatesReply, type TodoModelCall } from "./model-replies.js";
import { createActionDefinition, nullableSchema as nullable, objectSchema as object, arraySchema } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, type ActionAvailability, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { anchorText, resolveTodoDate, todoDateExpression, wallClock } from "./date-reading.js";
import { TODO_DATES_READ } from "./prompts.js";
import type { TodoQuickPart, TodoQuickRead } from "./quick-entry.js";

const text = { type: "string" };
const date = { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const time = { ...text, pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" };
const part = object({ field: { enum: ["due_date", "planned_date", "remind_at"] }, phrase: text, date, time: nullable(time), note: nullable(text) });

/** A reminder asked for without a time rings in the morning. */
const MORNING = "09:00";

export const todoDateActions = {
  /** The quick entry asks this once typing pauses; it writes nothing, and a newer line simply asks again. */
  read: createActionDefinition<{ text: string; now?: string }, TodoQuickRead>("todo.dates.read", "query", {
    title: "读出一句待办里的日期", description: "读一句待办里说何时做、何时截止或何时提醒的话，算出对应的日期；不保存任何内容",
    scope: "project", audiences: ["user"], permissions: ["todo:read", "model:invoke"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" },
    input_schema: object({ text: { ...text, minLength: 1, title: "这一句待办" },
      now: { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$", title: "此刻（本人所在地的日期和时间）" } }, ["text"]),
    output_schema: object({ parts: arraySchema(part), raw_reply: text }, ["parts"]),
  }),
};

export function quickDatesPrompt(line: string, now: Date): InstructedPrompt {
  return instructed(TODO_DATES_READ, JSON.stringify({ ...anchorText(now), text: line }));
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
    if (!ports.complete) throw new ActionError("actions.connection_required", "请先配置可用的文字模型");
    // The page's own wall clock when it sent one: that is where "tomorrow" is.
    const now = (input.now ? wallClock(input.now) : null) ?? ports.now?.() ?? new Date();
    const reply = await ports.complete(quickDatesPrompt(input.text, now), { signal: caller.signal, output: { schema: TODO_DATES_REPLY_SCHEMA, name: "todo_dates" } });
    // Nothing is written; a read that was cancelled while the model answered still hands nothing back (C-09).
    await caller.beforeEffect();
    if (reply.json_invalid) return { parts: [], raw_reply: reply.text };
    return readQuickDates(reply.value as TodoDatesReply, input.text, now);
  }, { availability: () => ports.modelAvailability() })];
}
