import { feedErrors, type FeedItemRecord, type FeedMaterialRecord } from "../contract/feed.js";
import { mapFeedItem, mapFeedMaterial, type Row } from "./items/rows.js";
import type { FeedSql } from "./sql.js";

type ItemMetadata = Pick<FeedItemRecord, "item_id" | "source_id" | "title" | "source_label" | "read_at" | "revision" | "updated_at">;
export type FeedItemBriefRow = { item_id: string; title: string; source_label: string | null; source_kind: string | null; summary: string; disposition: string };
export type FeedSourceBriefRow = { source_id: string; name: string };

const SQL_CHUNK = 200;

export function feedPresentationRecords(sql: FeedSql) {
  return {
    item: (id: string) => sql.get(`SELECT item_id, source_id, title, source_label, read_at, revision, updated_at
      FROM feed_items WHERE item_id = ? AND disposition != 'archived'`, id) as ItemMetadata | undefined,
    items: (ids: readonly string[]) => {
      const result = new Map<string, ItemMetadata>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += SQL_CHUNK) {
        const chunk = unique.slice(i, i + SQL_CHUNK);
        const rows = sql.all(`SELECT item_id, source_id, title, source_label, read_at, revision, updated_at
          FROM feed_items WHERE item_id IN (${chunk.map(() => "?").join(", ")}) AND disposition != 'archived'`, ...chunk) as ItemMetadata[];
        for (const row of rows) result.set(row.item_id, row);
      }
      return result;
    },
    recent: (limit: number) => sql.all(`SELECT item_id FROM feed_items WHERE disposition != 'archived'
      ORDER BY updated_at DESC, item_id LIMIT ?`, limit) as Pick<ItemMetadata, "item_id">[],
    briefItems: (ids: readonly string[]) => {
      const result = new Map<string, FeedItemBriefRow>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += SQL_CHUNK) {
        const chunk = unique.slice(i, i + SQL_CHUNK);
        const rows = sql.all(`SELECT item_id, title, source_label, source_kind, summary, disposition
          FROM feed_items WHERE item_id IN (${chunk.map(() => "?").join(", ")})`, ...chunk) as Row[];
        for (const row of rows) {
          const itemId = String(row.item_id ?? "");
          result.set(itemId, {
            item_id: itemId,
            title: row.title == null ? "" : String(row.title),
            source_label: row.source_label == null ? null : String(row.source_label),
            source_kind: row.source_kind == null ? null : String(row.source_kind),
            summary: row.summary == null ? "" : String(row.summary),
            disposition: row.disposition == null ? "" : String(row.disposition),
          });
        }
      }
      return result;
    },
    briefSources: (ids: readonly string[]) => {
      const result = new Map<string, FeedSourceBriefRow>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += SQL_CHUNK) {
        const chunk = unique.slice(i, i + SQL_CHUNK);
        const rows = sql.all(`SELECT source_id, name FROM feed_sources
          WHERE source_id IN (${chunk.map(() => "?").join(", ")})`, ...chunk) as Row[];
        for (const row of rows) {
          const sourceId = String(row.source_id ?? "");
          result.set(sourceId, { source_id: sourceId, name: row.name == null ? "" : String(row.name) });
        }
      }
      return result;
    },
    contentItem: (projectId: string, itemId: string): FeedItemRecord => {
      const row = sql.get("SELECT * FROM feed_items WHERE item_id = ?", itemId) as Row | undefined;
      if (!row) throw feedErrors.item_not_found("找不到这个 Feed Item");
      const materials: FeedMaterialRecord[] = [];
      for (let offset = 0;; offset += 200) {
        const batch = (sql.all("SELECT * FROM feed_materials WHERE item_id = ? ORDER BY updated_at DESC, material_id LIMIT ? OFFSET ?", itemId, 200, offset) as Row[])
          .map(entry => mapFeedMaterial(entry, projectId));
        materials.push(...batch);
        if (batch.length < 200) break;
      }
      return mapFeedItem(row, projectId, materials, null);
    },
    sourceRecentTitles: (sourceIds: readonly string[], limit: number): Record<string, string[]> => {
      const result: Record<string, string[]> = Object.fromEntries(sourceIds.map(id => [id, []]));
      const unique = [...new Set(sourceIds)];
      const UNION_CHUNK = 50;
      for (let i = 0; i < unique.length; i += UNION_CHUNK) {
        const chunk = unique.slice(i, i + UNION_CHUNK);
        const branch = "SELECT source_id, title, source_updated_at, item_id FROM (SELECT source_id, title, source_updated_at, item_id FROM feed_items WHERE source_id = ? ORDER BY source_updated_at DESC, item_id ASC LIMIT ?)";
        const params: (string | number)[] = [];
        for (const sourceId of chunk) params.push(sourceId, limit);
        const rows = sql.all(
          `SELECT source_id, title FROM (${chunk.map(() => branch).join(" UNION ALL ")}) ORDER BY source_id ASC, source_updated_at DESC, item_id ASC`,
          ...params,
        ) as Row[];
        for (const row of rows) {
          const sourceId = String(row.source_id ?? "");
          const list = result[sourceId];
          if (list) list.push(row.title == null ? "" : String(row.title));
        }
      }
      return result;
    },
  };
}
