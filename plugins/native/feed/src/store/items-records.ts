import { randomUUID } from "node:crypto";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import {
  feedErrors,
  type FeedEvent,
  type FeedDirectoryPage,
  type FeedItemPage,
  type FeedItemRecord,
  type FeedMaterialRecord,
} from "../contract/feed.js";
import { listFeedAttachments } from "./attachments.js";
import type { FeedSql } from "./sql.js";
import {
  asText,
  feedPageSelection,
  mapFeedItem,
  mapFeedMaterial,
  type FeedGoalLinks,
  type FeedModuleOptions,
  type Row,
} from "./items-model.js";

export function createFeedRecords(db: FeedSql, goalLinks: FeedGoalLinks, options: FeedModuleOptions) {
  const now = (): Date => options.now?.() ?? new Date();
  const materials = (projectId: string, itemId: string, cursor: string | null, limit: number): FeedMaterialRecord[] =>
    (db.all(`SELECT * FROM feed_materials WHERE item_id = ?${cursor === null ? "" : " AND material_id > ?"} ORDER BY material_id LIMIT ?`,
      itemId, ...(cursor === null ? [] : [cursor]), limit) as Row[]).map(row => mapFeedMaterial(row, projectId));
  const get = (projectId: string, itemId: string, page?: { cursor?: string | null; limit: number }): FeedItemRecord => {
    const row = db.get("SELECT * FROM feed_items WHERE item_id = ?", itemId) as Row | undefined;
    if (!row) throw feedErrors.item_not_found("Feed item not found", { key: "feed.error.item-not-found" });
    if (page) return mapFeedItem(row, projectId, materials(projectId, itemId, page.cursor ?? null, page.limit), goalLinks.get(projectId, itemId), listFeedAttachments(db, itemId));
    const allMaterials: FeedMaterialRecord[] = [];
    for (let offset = 0;; offset += 200) {
      const batch = (db.all("SELECT * FROM feed_materials WHERE item_id = ? ORDER BY updated_at DESC, material_id LIMIT ? OFFSET ?", itemId, 200, offset) as Row[]).map(r => mapFeedMaterial(r, projectId));
      allMaterials.push(...batch);
      if (batch.length < 200) break;
    }
    return mapFeedItem(row, projectId, allMaterials, goalLinks.get(projectId, itemId), listFeedAttachments(db, itemId));
  };
  return {
    db,
    goalLinks,
    now,
    get,
    materials,
    // No message content, linked objects or material lookups are needed to fill a directory.
    directory: (page: FeedDirectoryPage) => {
      const { where, values, order } = feedPageSelection(page, page.keepInUnread);
      const count = page.countMatches ? ", COUNT(*) OVER () AS total" : "";
      type Article = { item_id: string; title: string; read_at: string | null };
      const items = db.all<Article & { total?: number }>(
        `SELECT item_id, title, read_at${count} FROM feed_items${where} ORDER BY ${order} LIMIT ?`,
        ...values, page.limit);
      const total = items[0]?.total ?? items.length;
      // Only a full page can displace the open article. Check its id against the same source
      // and filters before giving it the last slot, leaving the other rows in their original order.
      if (page.unread && page.keepInUnread && total > items.length && !items.some(item => item.item_id === page.keepInUnread)) {
        const current = db.get<Article>(
          `SELECT item_id, title, read_at FROM feed_items${where} AND item_id = ? AND read_at IS NOT NULL`,
          ...values, page.keepInUnread);
        if (current) items[items.length - 1] = current;
      }
      return { items, total };
    },
    list: (projectId: string, page: FeedItemPage): FeedItemRecord[] => {
      const selected = feedPageSelection(page);
      const columns = "item_id,source_id,signal_id,signal_revision,kind,title,summary,source_kind,source_label,provider,external_id,url,origin_status,priority,tags_json,author,disposition,body_omitted,read_at,revision,source_created_at,source_updated_at,imported_at,updated_at";
      const items = db.all(`SELECT ${columns} FROM feed_items${selected.where} ORDER BY ${selected.order} LIMIT ? OFFSET ?`, ...selected.values, Math.max(1, page.limit), Math.max(0, page.offset)) as Row[];
      if (!items.length) return [];
      const links = goalLinks.list(projectId, items.map(row => asText(row.item_id)));
      return items.map(row => mapFeedItem(row, projectId, [], links.get(asText(row.item_id)) ?? null));
    },
    hasVersion: (sourceId: string, externalId: string, hash: string): boolean =>
      Boolean(db.get(`SELECT 1 FROM feed_materials WHERE item_id IN
        (SELECT item_id FROM feed_items WHERE source_id = ? AND external_id = ?)
        AND json_extract(provenance_json, '$.version') = ? LIMIT 1`, sourceId, externalId, hash)),
    facets: (): { source_id: string; label: string; count: number; ignored: number }[] =>
      db.all<{ source_id: string; label: string; count: number; ignored: number }>(`SELECT COALESCE(source_id, '') AS source_id,
        COALESCE(NULLIF(source_label, ''), source_kind) AS label, COUNT(*) AS count, SUM(disposition = 'archived') AS ignored
        FROM feed_items GROUP BY source_id, label ORDER BY source_id, label`),
    /** The publication date kept for each of these items, from the material a single item's read takes it from (`get`'s order). */
    publishedDates: (itemIds: readonly string[]): ReadonlyMap<string, string> => {
      const dates = new Map<string, string>();
      for (const row of db.all<{ item_id: string; published_at: string }>(`SELECT item_id, published_at FROM feed_materials
        WHERE item_id IN (SELECT value FROM json_each(?)) AND published_at <> '' ORDER BY updated_at DESC, material_id`, JSON.stringify(itemIds))) {
        if (!dates.has(row.item_id)) dates.set(row.item_id, row.published_at);
      }
      return dates;
    },
    exists: (itemId: string): boolean => Boolean(db.get("SELECT 1 FROM feed_items WHERE item_id = ?", itemId)),
    countBySource: (sourceId: string): number =>
      Number((db.get("SELECT COUNT(*) AS count FROM feed_items WHERE source_id = ?", sourceId) as { count?: number } | undefined)?.count ?? 0),
    findByLinkedGoal: (projectId: string, goalId: string, itemId?: string): FeedItemRecord | null => {
      const linked = goalLinks.find(projectId, goalId).filter(id => itemId == null || id === itemId);
      if (!linked.length) return null;
      const found = db.get(`SELECT item_id FROM feed_items
        WHERE item_id IN (SELECT value FROM json_each(?))
        ORDER BY updated_at DESC, item_id LIMIT 1`, JSON.stringify(linked)) as { item_id: string } | undefined;
      return found ? get(projectId, found.item_id) : null;
    },
    listEvents: (projectId: string, itemId?: string): FeedEvent[] => {
      const rows = itemId == null
        ? db.all("SELECT * FROM feed_item_events ORDER BY at, rowid")
        : db.all("SELECT * FROM feed_item_events WHERE item_id = ? ORDER BY at, rowid", itemId);
      return (rows as Row[]).map(row => ({
        event_id: asText(row.event_id),
        project_id: projectId,
        item_id: asText(row.item_id),
        type: asText(row.type) as FeedEvent["type"],
        payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
        at: asText(row.at),
      }));
    },
    appendEvent: (
      projectId: string,
      itemId: string,
      type: FeedEvent["type"],
      journalType: string,
      reason: string,
      payload: Record<string, unknown>,
      at: string,
      listedBeforeDeletion = true,
    ): void => {
      db.run("INSERT INTO feed_item_events (event_id, item_id, type, payload_json, at) VALUES (?, ?, ?, ?, ?)",
        `feed-event-${randomUUID()}`, itemId, type, JSON.stringify(payload), at);
      options.eventSink?.({ project_id: projectId, item_id: itemId, type: journalType, reason, payload, at });
      if (!db.changed) return;
      const current = type === "feed_item.deleted" ? undefined : db.get<{ source_id: string | null; disposition: string }>(
        "SELECT source_id, disposition FROM feed_items WHERE item_id = ?", itemId);
      const topics: InvalidateTopic[] = ["self"];
      if (type === "feed_item.deleted" ? listedBeforeDeletion : type === "feed_item.archived" || current?.disposition !== "archived") topics.push("search", "home");
      if (["feed_item.created", "feed_item.updated", "feed_item.promoted", "feed_item.deleted"].includes(type)) topics.push("mainline");
      // Read or not is the reader's, and nothing of the item's.
      db.changed("feed_item", itemId, topics, type === "feed_item.deleted" ? "gone" : type === "feed_item.read" ? "same" : undefined);
      if (type === "feed_item.created" || type === "feed_item.updated" || type === "feed_item.deleted") {
        const sourceId = payload.source_id ?? current?.source_id;
        if (typeof sourceId === "string") db.changed("source", sourceId, ["self"]);
      }
    },
  };
}
export type FeedRecords = ReturnType<typeof createFeedRecords>;
