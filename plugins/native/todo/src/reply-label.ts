import type { TodoBatch, TodoRawReply } from "./contract.js";

/** The label over a reply Todo kept as written. A cut reply gets the platform's notice separately, even if the unfinished text also failed validation. */
export function todoReplyLabel(batch: TodoBatch, reply: TodoRawReply) {
  const key = reply.truncated ? "todo.review.reply-for" : reply.json_invalid ? "todo.review.invalid-reply" : "todo.review.raw-reply";
  return { key, titles: reply.materials.map(index => batch.materials[index - 1]!.title) };
}
