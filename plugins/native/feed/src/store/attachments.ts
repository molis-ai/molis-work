import type { SourceAttachment } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { FeedAttachmentRecord } from "../contract/feed.js";
import type { FeedSql } from "./sql.js";

/**
 * The files a message came with. `feed_attachments` is what the source says there is and goes with the message to the person's other devices;
 * the files do not. `feed_attachment_fetches` is this computer's own: which ones are still to be fetched, which were kept here, and why one could
 * not be. Reading a message goes by it and never by the files, so whoever may read the message needs no leave to read files; using a file does.
 */
export const FEED_ATTACHMENTS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS feed_attachments (
      item_id TEXT NOT NULL,
      attachment_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      media_type TEXT NOT NULL,
      byte_length INTEGER,
      PRIMARY KEY (item_id, attachment_id),
      FOREIGN KEY (item_id) REFERENCES feed_items(item_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS feed_attachment_fetches (
      item_id TEXT NOT NULL,
      attachment_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'here', 'gone', 'no_space', 'account', 'failed')),
      asked_at TEXT NOT NULL,
      PRIMARY KEY (item_id, attachment_id)
    );
`;

/** Why a file is not here: the service has none, this computer has no room, the account cannot be used, or anything else that may pass. */
export type FeedAttachmentFailure = "gone" | "no_space" | "account" | "failed";
/** What became of a file on this computer: still to be fetched, kept here, or why it is not. */
export type FeedAttachmentFetch = "waiting" | "here" | FeedAttachmentFailure;

interface AttachmentRow { item_id: string; attachment_id: string; name: string; media_type: string; byte_length: number | null }
const record = (row: AttachmentRow): FeedAttachmentRecord => ({ attachment_id: row.attachment_id, name: row.name, media_type: row.media_type,
  byte_length: row.byte_length === null ? null : Number(row.byte_length) });

export function listFeedAttachments(db: Pick<FeedSql, "all">, itemId: string): FeedAttachmentRecord[] {
  return db.all<AttachmentRow>("SELECT * FROM feed_attachments WHERE item_id = ? ORDER BY position, attachment_id", itemId).map(record);
}

export function findFeedAttachment(db: Pick<FeedSql, "get">, itemId: string, attachmentId: string): FeedAttachmentRecord | null {
  const row = db.get<AttachmentRow>("SELECT * FROM feed_attachments WHERE item_id = ? AND attachment_id = ?", itemId, attachmentId);
  return row ? record(row) : null;
}

/** The list as the source gives it now replaces the one before. */
export function writeFeedAttachments(db: FeedSql, itemId: string, attachments: readonly SourceAttachment[]): void {
  db.run("DELETE FROM feed_attachments WHERE item_id = ?", itemId);
  attachments.forEach(({ attachment_id, name, media_type, byte_length }, position) =>
    db.run("INSERT OR IGNORE INTO feed_attachments (item_id, attachment_id, position, name, media_type, byte_length) VALUES (?, ?, ?, ?, ?, ?)",
      itemId, attachment_id, position, name, media_type, byte_length));
}

/** Every file of the message is to be fetched. One already asked for keeps its turn. */
export function askForAttachments(db: Pick<FeedSql, "run">, itemId: string, at: string): void {
  db.run("INSERT OR IGNORE INTO feed_attachment_fetches (item_id, attachment_id, asked_at) SELECT item_id, attachment_id, ? FROM feed_attachments WHERE item_id = ?", at, itemId);
}

/** The person asked for this one: it is the next to be fetched, and still is when they have left the page that asked. */
export function askForAttachment(db: Pick<FeedSql, "run">, itemId: string, attachmentId: string): void {
  db.run(`INSERT INTO feed_attachment_fetches (item_id, attachment_id, state, asked_at) VALUES (?, ?, 'waiting', '')
    ON CONFLICT (item_id, attachment_id) DO UPDATE SET state = 'waiting', asked_at = ''`, itemId, attachmentId);
}

/** The next file to fetch, oldest first, without those named (`item/attachment`). A message gone meanwhile has none. */
export function nextAskedAttachment(db: Pick<FeedSql, "get">, except: readonly string[] = []): { item_id: string; attachment_id: string } | null {
  return db.get<{ item_id: string; attachment_id: string }>(`SELECT f.item_id AS item_id, f.attachment_id AS attachment_id FROM feed_attachment_fetches f
    JOIN feed_attachments a ON a.item_id = f.item_id AND a.attachment_id = f.attachment_id
    WHERE f.state = 'waiting' AND f.item_id || '/' || f.attachment_id NOT IN (SELECT value FROM json_each(?)) ORDER BY f.asked_at, f.item_id, a.position LIMIT 1`, JSON.stringify(except)) ?? null;
}

/** What could not be fetched for a reason that may have passed, oldest first. */
export function failedAttachments(db: Pick<FeedSql, "all">): { item_id: string; attachment_id: string }[] {
  return db.all<{ item_id: string; attachment_id: string }>("SELECT item_id, attachment_id FROM feed_attachment_fetches WHERE state = 'failed' ORDER BY asked_at, item_id, attachment_id");
}

export function settleAttachment(db: Pick<FeedSql, "run">, itemId: string, attachmentId: string, state: "here" | FeedAttachmentFailure, at: string): void {
  db.run(`INSERT INTO feed_attachment_fetches (item_id, attachment_id, state, asked_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (item_id, attachment_id) DO UPDATE SET state = excluded.state`, itemId, attachmentId, state, at);
}

/** The message's fetches on this computer. A file with none was never asked for here. */
export function attachmentFetches(db: Pick<FeedSql, "all">, itemId: string): ReadonlyMap<string, FeedAttachmentFetch> {
  return new Map(db.all<{ attachment_id: string; state: FeedAttachmentFetch }>("SELECT attachment_id, state FROM feed_attachment_fetches WHERE item_id = ?", itemId)
    .map(row => [row.attachment_id, row.state]));
}

/** Fetches of messages that are gone: nothing refers to them any more. */
export function dropLeftFetches(db: Pick<FeedSql, "run">): void {
  db.run("DELETE FROM feed_attachment_fetches WHERE NOT EXISTS (SELECT 1 FROM feed_attachments a WHERE a.item_id = feed_attachment_fetches.item_id AND a.attachment_id = feed_attachment_fetches.attachment_id)");
}

export const hasFeedAttachments = (db: Pick<FeedSql, "get">, itemId: string): boolean => Boolean(db.get("SELECT 1 FROM feed_attachments WHERE item_id = ? LIMIT 1", itemId));

/** The files of messages that are not ignored, a page at a time in a fixed order. */
export function pageFeedAttachments(db: Pick<FeedSql, "all">, after: readonly [item: string, attachment: string], limit: number): (FeedAttachmentRecord & { item_id: string; title: string; updated_at: string })[] {
  const [item, attachment] = after;
  return db.all<AttachmentRow & { title: string; updated_at: string }>(`SELECT a.item_id, a.attachment_id, a.name, a.media_type, a.byte_length, i.title, i.updated_at
    FROM feed_attachments a JOIN feed_items i ON i.item_id = a.item_id
    WHERE i.disposition <> 'archived' AND (a.item_id > ? OR (a.item_id = ? AND a.attachment_id > ?)) ORDER BY a.item_id, a.attachment_id LIMIT ?`, item, item, attachment, limit)
    .map(row => ({ ...record(row), item_id: row.item_id, title: row.title, updated_at: row.updated_at }));
}
