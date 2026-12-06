import { feedPageSelection, feedSortColumn, type FeedItemPage } from "./page.js";
import { pageOf } from "../../pagination.js";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { randomUUID } from "node:crypto";
import { feedErrors } from "../../contract/feed.js";
import type {
  FeedEvent,
  FeedItemRecord,
  FeedMaterialRecord,
} from "../../contract/feed.js";
import { FeedGoalLinks } from "./goal-links.js";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { mapFeedItem, mapFeedMaterial, text, type Row } from "./rows.js";
import type { FeedSql } from "../sql.js";
import type { FeedModuleOptions } from "./types.js";

/** Reads of the Feed tables and the one place an item event is written; the write paths build on it. */
export class FeedRecords {
  constructor(
    readonly db: FeedSql,
    readonly goalLinks: FeedGoalLinks,
    private readonly options: FeedModuleOptions,
  ) {}

  now(): Date {
    return this.options.now?.() ?? new Date();
  }

  window(page: FeedItemPage) {
    const { where, values, order } = feedPageSelection(page);
    const column = feedSortColumn[page.sort ?? "newest"];
    const rows = this.db.all<{ item_id: string; value: string }>(`SELECT item_id, ${column} AS value FROM feed_items${where} ORDER BY ${order} LIMIT ?`, ...values, page.limit + 1);
    const result = pageOf(rows, page.limit, row => JSON.stringify([row.value, row.item_id]));
    return { items: result.items.map(row => row.item_id), next_cursor: result.next_cursor };
  }

  list(projectId: string, page: FeedItemPage): FeedItemRecord[] {
    const selected = feedPageSelection(page);
    // Lists never need article bodies; select their metadata before material hydration.
    const columns = "item_id,source_id,signal_id,signal_revision,kind,title,summary,source_kind,source_label,external_id,url,origin_status,priority,tags_json,author,disposition,read_at,revision,source_created_at,source_updated_at,imported_at,updated_at";
    const items = this.db.all(`SELECT ${columns} FROM feed_items${selected.where} ORDER BY ${selected.order} LIMIT ? OFFSET ?`, ...selected.values, Math.max(1, page.limit), Math.max(0, page.offset)) as Row[];
    if (!items.length) return [];
    // One owner query for this page: no full ledger scan and no per-item authorization/query loop.
    const links = this.goalLinks.list(projectId, items.map(row => text(row.item_id)));
    return items.map(row => mapFeedItem(row, projectId, [], links.get(text(row.item_id)) ?? null));
  }

  get(projectId: string, itemId: string, page?: { cursor?: string | null; limit: number }): FeedItemRecord {
    const row = this.db.get("SELECT * FROM feed_items WHERE item_id = ?", itemId) as Row | undefined;
    if (!row) throw feedErrors.item_not_found("找不到这个 Feed Item");
    const materials: FeedMaterialRecord[] = [];
    // Complete-content callers retain all materials, but every SQL read is bounded.
    // Readers supply a page and never hydrate the remaining materials.
    if (page) return mapFeedItem(row, projectId, this.materials(projectId, itemId, page.cursor ?? null, page.limit), this.goalLinks.get(projectId, itemId));
    for (let offset = 0;; offset += 200) {
      const batch = (this.db.all("SELECT * FROM feed_materials WHERE item_id = ? ORDER BY updated_at DESC, material_id LIMIT ? OFFSET ?", itemId, 200, offset) as Row[]).map(row => mapFeedMaterial(row, projectId));
      materials.push(...batch);
      if (batch.length < 200) break;
    }
    return mapFeedItem(row, projectId, materials, this.goalLinks.get(projectId, itemId));
  }

  materials(projectId: string, itemId: string, cursor: string | null, limit: number): FeedMaterialRecord[] {
    return (this.db.all(`SELECT * FROM feed_materials WHERE item_id = ?${cursor === null ? "" : " AND material_id > ?"} ORDER BY material_id LIMIT ?`,
      itemId, ...(cursor === null ? [] : [cursor]), limit) as Row[]).map(row => mapFeedMaterial(row, projectId));
  }

  hasPackage(sourceId: string, externalId: string, hash: string): boolean {
    return Boolean(this.db.get(`SELECT 1 FROM feed_materials WHERE item_id IN
      (SELECT item_id FROM feed_items WHERE source_id = ? AND external_id = ?)
      AND json_extract(provenance_json, '$.manifest_sha256') = ? LIMIT 1`, sourceId, externalId, hash));
  }

  facets(): { source_id: string; label: string; count: number }[] {
    return this.db.all<{ source_id: string; label: string; count: number }>(`SELECT COALESCE(source_id, '') AS source_id,
      COALESCE(NULLIF(source_label, ''), source_kind) AS label, COUNT(*) AS count FROM feed_items GROUP BY source_id, label ORDER BY source_id, label`);
  }

  exists(itemId: string): boolean {
    return Boolean(this.db.get("SELECT 1 FROM feed_items WHERE item_id = ?", itemId));
  }

  countBySource(sourceId: string): number {
    return Number((this.db.get(`
      SELECT COUNT(*) AS count FROM feed_items WHERE source_id = ?
    `, sourceId) as { count?: number } | undefined)?.count ?? 0);
  }

  findByLinkedGoal(projectId: string, goalId: string, itemId?: string): FeedItemRecord | null {
    const linked = this.goalLinks.find(projectId, goalId).filter((id) => itemId == null || id === itemId);
    if (!linked.length) return null;
    const found = this.db.get(`SELECT item_id FROM feed_items
      WHERE item_id IN (SELECT value FROM json_each(?))
      ORDER BY updated_at DESC, item_id LIMIT 1`, JSON.stringify(linked)) as { item_id: string } | undefined;
    return found ? this.get(projectId, found.item_id) : null;
  }

  listEvents(projectId: string, itemId?: string): FeedEvent[] {
    const rows = itemId == null
      ? this.db.all("SELECT * FROM feed_item_events ORDER BY at, rowid")
      : this.db.all(`
          SELECT * FROM feed_item_events
          WHERE item_id = ? ORDER BY at, rowid
        `, itemId);
    return (rows as Row[]).map((row) => ({
      event_id: text(row.event_id),
      project_id: projectId,
      item_id: text(row.item_id),
      type: text(row.type) as FeedEvent["type"],
      payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
      at: text(row.at),
    }));
  }

  appendEvent(
    projectId: string,
    itemId: string,
    type: FeedEvent["type"],
    journalType: string,
    reason: string,
    payload: Record<string, unknown>,
    at: string,
    listedBeforeDeletion = true,
  ): void {
    this.db.run(`
      INSERT INTO feed_item_events (
        event_id, item_id, type, payload_json, at
      ) VALUES (?, ?, ?, ?, ?)
    `, `feed-event-${randomUUID()}`, itemId, type, JSON.stringify(payload), at);
    this.options.eventSink?.({ project_id: projectId, item_id: itemId, type: journalType, reason, payload, at });
    if (!this.db.changed) return;
    const current = type === "feed_item.deleted" ? undefined : this.db.get<{ source_id: string | null; disposition: string }>(
      "SELECT source_id, disposition FROM feed_items WHERE item_id = ?", itemId);
    const topics: InvalidateTopic[] = ["self"];
    if (type === "feed_item.deleted" ? listedBeforeDeletion : type === "feed_item.archived" || current?.disposition !== "archived") topics.push("search", "home");
    if (["feed_item.created", "feed_item.updated", "feed_item.promoted", "feed_item.deleted"].includes(type)) topics.push("mainline");
    this.db.changed("feed_item", itemId, topics);
    if (type === "feed_item.created" || type === "feed_item.updated" || type === "feed_item.deleted") {
      const sourceId = payload.source_id ?? current?.source_id;
      if (typeof sourceId === "string") this.db.changed("source", sourceId, ["self"]);
    }
  }
}
