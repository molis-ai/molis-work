import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { TodoBatch, TodoBatchNoteEntry, TodoRawReply } from "./contract.js";

/** Display reference for a batch note stored as structured data. */
export function batchNoteRef(entry: TodoBatchNoteEntry, untitledMaterial?: string): Extract<TextRef, { key: string }> {
  if (entry.kind === "ignored_again") return { key: "todo.batch.note.ignored-again", args: [{ name: "count", kind: "text", text: String(entry.count) }] };
  if (entry.kind === "handled_again") return { key: "todo.batch.note.handled-again", args: [{ name: "count", kind: "text", text: String(entry.count) }] };
  if (entry.kind === "unread_replies") return { key: "todo.batch.note.unread-replies", args: [{ name: "count", kind: "text", text: String(entry.count) }] };
  const title = entry.title || untitledMaterial || `Material ${entry.index}`;
  if (entry.read === "failed") {
    return entry.note
      ? { key: "todo.batch.note.material-failed-note", args: [{ name: "title", kind: "text", text: title }, { name: "note", kind: "text", text: entry.note }] }
      : { key: "todo.batch.note.material-failed", args: [{ name: "title", kind: "text", text: title }] };
  }
  return entry.note
    ? { key: "todo.batch.note.material-truncated-note", args: [{ name: "title", kind: "text", text: title }, { name: "note", kind: "text", text: entry.note }] }
    : { key: "todo.batch.note.material-truncated", args: [{ name: "title", kind: "text", text: title }] };
}

/** The label over a reply Todo kept as written. A cut reply gets the platform's notice separately, even if the unfinished text also failed validation. */
export function todoReplyLabel(batch: TodoBatch, reply: TodoRawReply) {
  const key = reply.truncated ? "todo.review.reply-for" : reply.json_invalid ? "todo.review.invalid-reply" : "todo.review.raw-reply";
  return { key, titles: reply.materials.map(index => {
    const material = batch.materials[index - 1]!;
    return material.title || `Material ${material.index}`;
  }) };
}
