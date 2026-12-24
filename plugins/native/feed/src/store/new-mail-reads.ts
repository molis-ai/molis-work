import type { FeedSql } from "./sql.js";

/** In the list and not opened: the messages whose row in Feed carries the unread ring. */
const UNREAD = "read_at IS NULL AND disposition = 'inbox'";
/** Every pulled message has an external id; naming it lets the reads use the index by source. */
const ARRIVED = "source_id = ? AND external_id IS NOT NULL AND imported_at >= ?";

/** What a source brought in at `since` or later. Asked after every Feed command, so it never goes through the other sources' messages. */
export function newMailReads(sql: FeedSql) {
  return {
    unread: (sourceId: string, since: string): number =>
      Number(sql.get<{ n: number }>(`SELECT COUNT(*) AS n FROM feed_items WHERE ${ARRIVED} AND ${UNREAD}`, sourceId, since)!.n),
    /** Whether any of it was opened or filed. */
    touched: (sourceId: string, since: string): boolean =>
      sql.get(`SELECT 1 AS one FROM feed_items WHERE ${ARRIVED} AND NOT (${UNREAD}) LIMIT 1`, sourceId, since) !== undefined,
    latestTitle: (sourceId: string, since: string): string =>
      sql.get<{ title: string }>(`SELECT title FROM feed_items WHERE ${ARRIVED} AND ${UNREAD}
        ORDER BY coalesce(source_updated_at, source_created_at, imported_at) DESC, item_id LIMIT 1`, sourceId, since)?.title ?? "",
  };
}
