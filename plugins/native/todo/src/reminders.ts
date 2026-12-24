import type { PluginDueClient, PluginDueOutcome } from "@molis-ai/molis-work-contracts/platform/plugin";
import { collectPagesSync } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_PLUGIN_ID, type TodoItem } from "./contract.js";
import { findTodo, overviewRemindAt, ringTimes, type TodoSql } from "./store-support.js";
import type { TodoStore } from "./store.js";

/**
 * When a todo rings. Its overview row has room for one time, which the platform registers by itself (`writeTodoOverview`): the person's own
 * reminder, else the day to follow up. With both, the follow-up has a due entry of its own here, `follow:<id>`.
 */
export const NUDGE_CHANNEL_ID = "nudge";
const TASK = "task:", FOLLOW = "follow:";
const MINUTE_MS = 60_000, HALF_DAY_MS = 12 * 3_600_000;

/** The todos whose follow-up a committed change may have moved, each with the time it had before. */
export type FollowUpChanges = Map<string, string | null>;

export function noteFollowUp(changes: FollowUpChanges, before: TodoItem | null, after: TodoItem | null): void {
  const id = (after ?? before)!.id, was = ringTimes(before), is = ringTimes(after);
  if (!changes.has(id) && (was.follow !== is.follow || (is.follow !== null && was.own !== is.own))) changes.set(id, was.follow);
}

/** Whether a follow-up needs its own entry: the row holds the person's reminder, or let this one go once it was past. */
const standsApart = (item: TodoItem | null, rowTime: string | null): boolean => {
  const { own, follow } = ringTimes(item);
  return follow !== null && (own !== null || rowTime === null);
};
/** Whether two times are for the same day to follow up: the minute one was put off by, or the zone the computer was in then, makes no other day of it. */
const sameFollowUp = (at: string, follow: string): boolean => Math.abs(Date.parse(at) - Date.parse(follow)) < HALF_DAY_MS;

/** Puts the entries of these todos right, from what is stored now. Cancelling or moving one also takes down what it told. */
export function keepFollowUps(due: PluginDueClient, db: Pick<TodoSql, "get">, changes: FollowUpChanges, now: Date): void {
  for (const [id, was] of changes) {
    const item = findTodo(db, id), { own, follow } = ringTimes(item), entry_key = FOLLOW + id;
    if (follow === null || !standsApart(item, overviewRemindAt(db, id))) {
      if (was !== null) due.cancel(entry_key);
      continue;
    }
    // At the very same time as the person's own reminder one of the two would be lost.
    const at = Date.parse(follow) + (own !== null && Date.parse(own) === Date.parse(follow) ? MINUTE_MS : 0);
    if (at > now.getTime()) due.register({ entry_key, due_at: new Date(at).toISOString() });
    // One whose day has come is left as it is: what it told holds for as long as the wait does.
    else if (was !== null && !sameFollowUp(was, follow)) due.cancel(entry_key);
  }
  changes.clear();
}

/** On start: puts right what a stop between a write and its entry left, and what came in with a copied project. */
export function sweepFollowUps(due: PluginDueClient, db: Pick<TodoSql, "get" | "all">, now: Date): void {
  const changes: FollowUpChanges = new Map(db.all(`SELECT id FROM todo_items WHERE status = 'waiting' AND archived_at IS NULL
    AND remind_at IS NOT NULL AND reminder_acknowledged_at IS NULL AND waiting_json ->> '$.follow_up_on' IS NOT NULL`).map(row => [String(row.id), null]));
  for (const { entry_key, due_at } of collectPagesSync(cursor => due.list({ cursor }))) if (entry_key.startsWith(FOLLOW)) changes.set(entry_key.slice(FOLLOW.length), due_at);
  keepFollowUps(due, db, changes, now);
}

/** What a time that came says (the platform's `onDue`), if it still stands. One nudge about several things says so once, by the first still waiting. */
export function todoDue(entryKey: string, dueAt: string, store: Pick<TodoStore, "find" | "nudgedTogether" | "overviewRemindAt">): PluginDueOutcome {
  const prefix = [TASK, FOLLOW].find(start => entryKey.startsWith(start));
  const item = prefix ? store.find(entryKey.slice(prefix.length)) : null;
  if (!item) return { reminder: null };
  const { own, follow } = ringTimes(item), rowTime = store.overviewRemindAt(item.id);
  const stands = prefix === FOLLOW ? standsApart(item, rowTime) && sameFollowUp(dueAt, follow!) : rowTime !== null && Date.parse(rowTime) === Date.parse(dueAt);
  if (!stands) return { reminder: null };
  const said = { title: item.title, open: { surface: TODO_PLUGIN_ID, id: item.id } };
  if (prefix === TASK && own !== null) return { reminder: said };
  const { who, nudged_at } = item.waiting!;
  if (nudged_at && store.nudgedTogether(item)[0] !== item.id) return { reminder: null };
  return { reminder: { ...said, channel_id: NUDGE_CHANNEL_ID, body: who ? { key: "todo.notification.nudge-who", args: textArgs({ who }) } : { key: "todo.notification.nudge-reply" } } };
}
