import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ImExcerpt, ImExcerptInput, ImExcerptSource } from "@molis-ai/molis-work-contracts/services/im";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { ImError } from "../errors.js";
import { messageSubjects } from "./subjects.js";

type Db = Pick<SqliteDatabase, "prepare">;

const invalidExcerpts = () => new ImError("im.invalid_excerpts", "Invalid quoted words", 400, { text_key: "common.error.invalid" });

function sourceOf(value: unknown): ImExcerptSource {
  if (isRecord(value)) {
    const keys = Object.keys(value).length;
    if ((value.kind === "assistant" || value.kind === "none") && keys === 1) return { kind: value.kind };
    if (value.kind === "object" && keys === 2) return { kind: "object", subject: messageSubjects([value.subject])[0]! };
  }
  throw invalidExcerpts();
}

/** Words quoted from outside the chat, kept as they were taken. A blank one, or one that says anything else, refuses the whole message. */
export function messageExcerpts(value: unknown): ImExcerptInput[] {
  if (!Array.isArray(value)) throw invalidExcerpts();
  return value.map(excerpt => {
    if (!isRecord(excerpt) || Object.keys(excerpt).length !== 2 || typeof excerpt.text !== "string" || !excerpt.text.trim() || excerpt.text.includes("\u0000")) throw invalidExcerpts();
    return { text: excerpt.text, source: sourceOf(excerpt.source) };
  });
}

/** The objects these words came from, each once: what the sender must be able to read. */
export const excerptSubjects = (excerpts: readonly ImExcerptInput[]): ActionSubject[] =>
  messageSubjects(excerpts.flatMap(({ source }) => source.kind === "object" ? [source.subject] : []));

/** Called inside the message's own transaction. */
export function keepExcerpts(db: Db, messageId: string, excerpts: readonly ImExcerptInput[]): void {
  const insert = db.prepare("INSERT INTO im_message_excerpts(message_id,position,text,source,subject_kind,subject_id) VALUES (?,?,?,?,?,?)");
  excerpts.forEach(({ text, source }, position) => {
    const subject = source.kind === "object" ? source.subject : null;
    insert.run(messageId, position, text, source.kind, subject?.kind ?? null, subject?.id ?? null);
  });
}

/** As everyone in the room reads them: only the sender's own assistant is named, never that an object is behind the words. */
export function readExcerpts(db: Db, ids: readonly string[]) {
  const rows = db.prepare<[string], { message_id: string; text: string; source: ImExcerptSource["kind"] }>(
    "SELECT message_id,text,source FROM im_message_excerpts WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY message_id,position",
  ).all(JSON.stringify(ids));
  const byMessage = new Map<string, ImExcerpt[]>();
  for (const { message_id, text, source } of rows) {
    const entries = byMessage.get(message_id) ?? [];
    entries.push({ text, ...(source === "assistant" ? { source } : {}) });
    byMessage.set(message_id, entries);
  }
  return (id: string): { excerpts?: ImExcerpt[] } => byMessage.has(id) ? { excerpts: byMessage.get(id)! } : {};
}
