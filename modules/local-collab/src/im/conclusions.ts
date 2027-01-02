import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { finishCursorPage } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ImConclusionHead, ImConclusionPage, ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import { ImError, textInput } from "../errors.js";

type Db = Pick<SqliteDatabase, "prepare">;

/** Maximum number of source messages a single conclusion may cite (L5). */
export const MAX_CONCLUSION_SOURCES = 100;

/** What the person asked to keep, checked as far as it can be without reading the room. */
export interface ConclusionInput { body: string; open: boolean; sourceIds: string[]; revisesId: string | null }

export function conclusionInput(value: Record<string, unknown>): ConclusionInput {
  // Words quoted from outside the chat have no place in a conclusion; refused, so none is dropped unseen.
  if (typeof value.open !== "boolean" || value.excerpts !== undefined || (value.source_ids !== undefined && !Array.isArray(value.source_ids))) {
    throw new ImError("im.invalid_input", "Invalid conclusion request", 400, { text_key: "common.error.invalid" });
  }
  const body = textInput(value.body, "conclusion");
  const rawSourceIds = (value.source_ids as unknown[] | undefined) ?? [];
  if (rawSourceIds.length > MAX_CONCLUSION_SOURCES) {
    throw new ImError("im.invalid_input", `Conclusion cannot exceed ${MAX_CONCLUSION_SOURCES} source messages`, 400, {
      text_key: "workbench.local-collab.error.conclusion-too-many-sources", text_args: { max: MAX_CONCLUSION_SOURCES },
    });
  }
  const sourceIds = [...new Set(rawSourceIds.map(id => textInput(id, "id", 100)))];
  if (!sourceIds.length) throw new ImError("im.conclusion_source_required", "Conclusion lacks a source message", 400, { text_key: "workbench.local-collab.error.conclusion-source-required" });
  return { body, open: value.open, sourceIds, revisesId: value.revises_id === undefined ? null : textInput(value.revises_id, "id", 100) };
}

/** Whether these messages may be what a conclusion rests on, and whether this member may revise that version here. */
export function assertConclusion(
  memberId: string,
  threadId: string | null,
  sources: readonly ImMessage[],
  revised: ImMessage | null,
  threadContextIds?: ReadonlySet<string>,
): void {
  if (sources.some(source => source.conclusion || source.shared_reply?.conclusion)) {
    throw new ImError("im.invalid_conclusion_source", "A conclusion cannot rest on another conclusion", 400, { text_key: "workbench.local-collab.error.conclusion-source-invalid" });
  }
  if (revised) {
    if (!revised.conclusion || revised.thread_id !== threadId) {
      throw new ImError("im.invalid_revision", "Revised message holds no conclusion of this conversation", 400, { text_key: "workbench.local-collab.error.conclusion-revision-invalid" });
    }
    if (revised.author.id !== memberId) {
      throw new ImError("im.revision_forbidden", "Only the member who recorded a conclusion may revise it", 403, { text_key: "workbench.local-collab.error.conclusion-revision-owner" });
    }
  }
  if (sources.some(source => source.thread_id !== threadId && !(threadId !== null && threadContextIds?.has(source.id)))) {
    throw new ImError("im.invalid_conclusion_source", "Conclusion source does not belong to this conversation", 400, { text_key: "workbench.local-collab.error.conclusion-source-invalid" });
  }
}

/**
 * Marks a message just written as the next version of a conclusion, inside its own transaction. It follows the newest version
 * whichever one it revises, so what another window saved meanwhile stays and refuses nothing.
 */
export function keepConclusion(db: Db, messageId: string, { open, sourceIds }: ConclusionInput, revised: ImMessage | null): void {
  const conclusionId = revised?.conclusion?.conclusion_id ?? messageId;
  const { version } = db.prepare<unknown[], { version: number }>("SELECT COALESCE(MAX(version),0)+1 AS version FROM im_conclusions WHERE conclusion_id=?").get(conclusionId)!;
  db.prepare("INSERT INTO im_conclusions(message_id,conclusion_id,version,open,revises_id) VALUES (?,?,?,?,?)")
    .run(messageId, conclusionId, version, open ? 1 : 0, revised?.id ?? null);
  const source = db.prepare("INSERT INTO im_conclusion_sources(message_id,source_id,position) VALUES (?,?,?)");
  sourceIds.forEach((id, position) => source.run(messageId, id, position));
}

type ReadMessages = (ids: readonly string[]) => ImMessage[];

/** A source cannot itself be a conclusion. Read each once and restore the order chosen for each conclusion. */
export function conclusionSources(db: Db, ids: string[], read: ReadMessages) {
  const sources = new Map<string, ImMessage[]>();
  if (!ids.length) return sources;
  const links = db.prepare<[string], { message_id: string; source_id: string }>(
    "SELECT message_id,source_id FROM im_conclusion_sources WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY message_id,position",
  ).all(JSON.stringify(ids));
  const messages = new Map(read([...new Set(links.map(link => link.source_id))]).map(message => [message.id, message]));
  for (const { message_id, source_id } of links) {
    const items = sources.get(message_id) ?? [];
    items.push(messages.get(source_id)!);
    sources.set(message_id, items);
  }
  return sources;
}

// CROSS JOIN keeps this order: there are few conclusions, and starting from the messages would walk the whole discussion.
const NEWEST = `FROM im_conclusions c CROSS JOIN im_messages m ON m.id=c.message_id
  WHERE m.room_id=? AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM im_conclusions later JOIN im_messages kept ON kept.id=later.message_id AND kept.deleted_at IS NULL
    WHERE later.conclusion_id=c.conclusion_id AND later.version>c.version)`;

export function conclusionHeads(db: Db, roomId: string): ImConclusionHead[] {
  return db.prepare<unknown[], ImConclusionHead>(`SELECT c.conclusion_id,c.version,c.message_id,m.thread_id ${NEWEST} ORDER BY m.sequence DESC`).all(roomId);
}

/** Open questions come before what is settled, and in each the last saved first. */
const RANK = "c.open*1099511627776+m.sequence";
/** The newest version of each conclusion in that order, `size` at a time; the cursor is the last returned rank. */
export function listConclusions(db: Db, roomId: string, before: number | null, size: number, read: ReadMessages): ImConclusionPage {
  const rows = db.prepare<unknown[], { id: string; rank: number }>(`SELECT m.id,${RANK} AS rank ${NEWEST} AND (? IS NULL OR ${RANK}<?) ORDER BY rank DESC LIMIT ?`)
    .all(roomId, before, before, size + 1);
  const page = finishCursorPage(rows, size, last => String(last.rank));
  return { items: read(page.items.map(row => row.id)), next_cursor: page.next_cursor };
}
