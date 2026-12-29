import { clockInstant, nextRecurrenceDates, recurrenceIncludes, recurrenceProblem, wallClockIn, type RecurrenceRule } from "@molis-ai/molis-work-plugin-sdk";
import { addDays, todoErrors, type TodoFields } from "./action-schema.js";
import type { TodoItem, TodoRepeat } from "./contract.js";
import { repeatPlan } from "./shared.js";

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** The date a repeating todo moves by: the day it is due, or the day it is planned for when it has no due date. */
const dateField = (item: Pick<TodoItem, "due_date" | "planned_date">) => item.due_date === null && item.planned_date !== null ? "planned_date" : "due_date";

const remindOf = (remindAt: string | null, on: string): TodoRepeat["remind"] => {
  if (remindAt === null) return null;
  const { day, time } = wallClockIn(Date.parse(remindAt), undefined);
  return { days: daysBetween(on, day), time };
};

/** Starts a rule on a todo. A date the caller gave with it stands; otherwise the todo moves to the first date the rule falls on. */
export function startRepeat(item: TodoItem, given: NonNullable<TodoFields["repeat"]>, dated: boolean, day: string): TodoItem {
  const field = dateField(item), date = item[field] ?? day;
  const { rule, start, from } = repeatPlan(item.repeat, given as RecurrenceRule, date);
  const problem = recurrenceProblem(rule, start);
  if (problem === "until" || (rule.until !== undefined && rule.until < date)) throw todoErrors.invalid("The repeat ends before it starts", { key: "todo.error.repeat-until-before-start" });
  if (problem === "never") throw todoErrors.invalid("The repeat never falls on a date", { key: "todo.error.repeat-never" });
  if (problem) throw todoErrors.invalid("Repeat rule cannot be used", { key: "todo.error.repeat-invalid" });
  if (from && item.repeat) return rule.until === item.repeat.rule.until ? item : { ...item, repeat: { ...item.repeat, rule } };
  const stands = dated || recurrenceIncludes(rule, start, start);
  const on = stands ? start : nextRecurrenceDates(rule, start, start < day ? day : start, 1)[0]?.date ?? start;
  return { ...item, [field]: on, repeat: { rule, start, on, remind: remindOf(item.remind_at, on) } };
}

/** A reminder set ahead of time is the one each next todo starts with. Once it has gone off, changing it only puts this one off. */
export function repeatWithReminder(repeat: TodoRepeat, before: string | null, after: string | null, now: Date): TodoRepeat {
  return before !== null && Date.parse(before) <= now.getTime() ? repeat : { ...repeat, remind: remindOf(after, repeat.on) };
}

/** The next todo of a repeating one that was just completed, or null when the rule has ended. Dates it missed meanwhile are not made up for. */
export function nextRepeat(item: TodoItem, now: Date, day: string): Pick<TodoItem, "due_date" | "planned_date" | "due_time" | "remind_at" | "repeat"> | null {
  const { rule, start, on, remind } = item.repeat!;
  const next = nextRecurrenceDates(rule, start, day > on ? day : addDays(on, 1), 1)[0]?.date;
  if (!next) return null;
  const field = dateField(item), remindAt = remind ? clockInstant(addDays(next, remind.days), remind.time, null) : null;
  return { due_date: null, planned_date: null, [field]: next, due_time: field === "due_date" ? item.due_time : null,
    remind_at: remindAt !== null && Date.parse(remindAt) > now.getTime() ? remindAt : null, repeat: { rule, start, on: next, remind } };
}
