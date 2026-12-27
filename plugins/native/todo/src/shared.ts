import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { TodoBatch, TodoBatchNoteEntry, TodoCandidate, TodoRawReply } from "./contract.js";

/** The store and the reminder heading use the same threshold. */
export const REMINDER_LATE_MINUTES = 30;

/** The kind of object an organizing batch is: Todo's own, read by its organizing and onboarding actions, not part of its public contract. */
export const TODO_BATCH_SUBJECT_KIND = "todo_batch";

type ExistingRelation = NonNullable<TodoCandidate["existing"]>["relation"];

/** What applying a candidate does: add it, or change the todo it meets. */
export type ApplyAction = "add" | "merge" | "update" | "complete" | "reopen";
const ACTION_OF: Record<ExistingRelation, Exclude<ApplyAction, "add">> = { same: "merge", update: "update", conflict: "update", maybe_done: "complete", reopen: "reopen" };

export const actionFor = (candidate: TodoCandidate): ApplyAction => (candidate.existing ? ACTION_OF[candidate.existing.relation] : "add");

/**
 * Whether a line shows anything at all: not only spaces and format marks (a zero-width space, a joiner, a direction mark). It guards the
 * floor "a to-do has a title" and never reads what the words say (decision 90); a title that shows something is kept exactly as typed.
 */
export const showsText = (text: string): boolean => /[^\s\p{Cf}]/u.test(text);

/** The shape of an address, so that a name or a note is never written to; whether it exists only its mail server knows. */
export const isMailAddress = (value: string): boolean => /^[^\s@<>,;]+@[^\s@<>,;]+$/u.test(value);

/** One date the quick entry found in a line, as the page shows it: a chip the person can drop before saving. */
export interface TodoQuickPart {
  /** Which field the words fill. */
  readonly field: "due_date" | "planned_date" | "remind_at";
  /** The words as the person wrote them; they stay in the title, the date only fills its own field. */
  readonly phrase: string;
  readonly date: string;
  /** HH:MM when a time came with it. */
  readonly time: string | null;
  /** Why the words could also mean another day, as the model said it; null when they are plain. */
  readonly note: string | null;
}

export interface TodoQuickRead {
  readonly parts: readonly TodoQuickPart[];
  readonly raw_reply?: string;
  readonly json_invalid?: true;
  readonly truncated?: true;
}

/** Display reference for a batch note stored as structured data. */
export function batchNoteRef(entry: TodoBatchNoteEntry, untitledMaterial?: string): Extract<TextRef, { key: string }> {
  if (entry.kind === "ignored_again") return { key: "todo.batch.note.ignored-again", args: [{ name: "count", kind: "number", number: entry.count }] };
  if (entry.kind === "handled_again") return { key: "todo.batch.note.handled-again", args: [{ name: "count", kind: "number", number: entry.count }] };
  if (entry.kind === "unread_replies") return { key: "todo.batch.note.unread-replies", args: [{ name: "count", kind: "number", number: entry.count }] };
  const title = entry.title || untitledMaterial || `Material ${entry.index}`;
  const key = entry.read === "failed"
    ? (entry.note ? "todo.batch.note.material-failed-note" : "todo.batch.note.material-failed")
    : (entry.note ? "todo.batch.note.material-truncated-note" : "todo.batch.note.material-truncated");
  const args = [{ name: "title", kind: "text" as const, text: title }, ...(entry.note ? [{ name: "note", kind: "text" as const, text: entry.note }] : [])];
  return { key, args };
}

/** The label over a reply Todo kept as written. A cut reply gets the platform's notice separately, even if the unfinished text also failed validation. */
export function todoReplyLabel(batch: TodoBatch, reply: TodoRawReply, untitledMaterial?: (index: number) => string) {
  const key = reply.truncated ? "todo.review.reply-for" : reply.json_invalid ? "todo.review.invalid-reply" : "todo.review.raw-reply";
  return { key, titles: reply.materials.map(index => {
    const material = batch.materials[index - 1]!;
    return material.title || untitledMaterial?.(material.index) || `Material ${material.index}`;
  }) };
}
