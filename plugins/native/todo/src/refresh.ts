import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { TODO_SUBJECT_KIND, type TodoItem } from "./contract.js";
import type { TodoStores } from "./store.js";

/** Every deleted todo disappears from its page and search. Its prior state determines the other projections. */
export const deleteTopics = ["self", "search"] as const;
export type RecordChange = (subject: ActionSubject, topics: readonly InvalidateTopic[]) => void;

/** A batch may write several items, add a backlink, or only decide a suggestion. Notify once, after its transaction commits. */
export function notifyingWrites(stores: TodoStores, ui?: Pick<PluginUiClient, "invalidate">, declared: readonly InvalidateTopic[] = []): TodoStores["write"] {
  if (!ui) return stores.write;
  return async (caller, run) => {
    const topics = new Set<InvalidateTopic>();
    const subjects = new Map<string, ActionSubject>();
    const result = await stores.write(caller, store => run(store.recordingChanges((subject, affected) => {
      const pending = subject.kind === TODO_SUBJECT_KIND ? affected.filter(topic => !declared.includes(topic)) : affected;
      if (!pending.length) return;
      subjects.set(JSON.stringify([subject.kind, subject.id]), subject);
      for (const topic of pending) topics.add(topic);
    })));
    if (subjects.size && !caller.signal?.aborted) ui.invalidate({ topics: [...topics], subjects: [...subjects.values()] });
    return result;
  };
}

/** The index follows the item revision. An acknowledgement changes the overview and due-event projection without changing that revision. */
export function itemWritten(record: RecordChange, before: TodoItem | null, after: TodoItem | null): void {
  const item = after ?? before!;
  const topics: InvalidateTopic[] = ["self"];
  if (before?.revision !== after?.revision) topics.push("search");
  const active = [before, after].filter((row): row is TodoItem => !!row && !row.archived_at && row.status !== "done" && row.status !== "cancelled");
  if (active.length) topics.push("overview");
  if (active.some(row => row.due_date || row.planned_date || (row.remind_at && !row.reminder_acknowledged_at) ||
    (row.status === "waiting" && row.waiting?.follow_up_on))) topics.push("mainline");
  record({ kind: TODO_SUBJECT_KIND, id: item.id }, topics);

  if (before?.links === after?.links) return;
  const linked = (row: TodoItem | null) => new Set(row?.links.filter(link => link.kind === "todo").map(link => link.subject.id));
  const old = linked(before), next = linked(after);
  for (const id of new Set([...old, ...next])) {
    if (old.has(id) !== next.has(id)) record({ kind: TODO_SUBJECT_KIND, id }, ["self"]);
  }
}
