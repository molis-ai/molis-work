import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  FeedItemRecord,
  FeedMaterialRecord,
  IngestFeedItemInput,
} from "../../contract/feed.js";
import type { FeedRecords } from "./records.js";
import type { FeedAttentionPort } from "./types.js";
import { mapFeedItem, mapFeedMaterial, type Row } from "./rows.js";
import { feedSourceUiKind } from "../../source-presentation.js";

/** Writes that bring an item or its material into the Feed: ingest, and the material upsert it shares. */
export class FeedIngest {
  constructor(private readonly records: FeedRecords, private readonly attention: FeedAttentionPort) {}

  ingest(input: IngestFeedItemInput): {
    item: FeedItemRecord;
    created: boolean;
    updated: boolean;
  } {
    const { db } = this.records;
    const timestamp = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
    const createdAt = timestamp(input.source_created_at === undefined ? input.occurred_at : input.source_created_at);
    const updatedAt = timestamp(input.source_updated_at === undefined ? input.occurred_at : input.source_updated_at);
    const provider = input.provider ?? feedSourceUiKind({ kind: input.source_kind });
    return db.transaction(() => {
      const existingRow = db.get(`
        SELECT * FROM feed_items
        WHERE source_id = ? AND external_id = ?
      `, input.source_id, input.external_id) as Row | undefined;
      const attention = input.attention === false ? null : input.attention ?? null;
      if (existingRow) {
        const existing = mapFeedItem(existingRow, input.project_id, []);
        // A newer Signal revision updates the item. A source without Signals (a package republished under the same
        // id) says so with `refresh`, and the item then changes together with the material it carries.
        const shouldUpdate = input.refresh === true || (input.signal != null
          && (existing.signal_id !== input.signal.signal_id
            || existing.signal_revision == null
            || input.signal.revision > existing.signal_revision));
        if (shouldUpdate) {
          const at = this.records.now().toISOString();
          db.run(`
            UPDATE feed_items SET
              signal_id = ?, signal_revision = ?, kind = ?, title = ?, summary = ?, body = ?,
              source_kind = ?, source_label = ?, provider = ?, url = ?, priority = ?, tags_json = ?, author = ?,
              revision = revision + 1, source_created_at = COALESCE(source_created_at, ?), source_updated_at = COALESCE(?, source_updated_at), updated_at = ?
            WHERE item_id = ?
          `, input.signal?.signal_id ?? existing.signal_id, input.signal?.revision ?? existing.signal_revision, input.kind ?? "update", input.title.trim(), input.summary.trim(), input.body ?? null, input.source_kind, input.source_label, provider, input.url ?? null, input.priority ?? "medium", JSON.stringify(input.tags ?? [input.source_kind]), input.author ?? null, createdAt, updatedAt, at, existing.item_id);
          this.records.appendEvent(
            input.project_id,
            existing.item_id,
            "feed_item.updated",
            "feed_item.updated",
            input.signal ? "Signal revision updated the feed item" : "Source content revision updated the feed item",
            input.signal ? { signal_id: input.signal.signal_id, signal_revision: input.signal.revision } : { refreshed: true },
            at,
          );
        }
        if (input.material) {
          this.upsertMaterial({
            ...input.material,
            project_id: input.project_id,
            item_id: existing.item_id,
            imported_at: this.records.now().toISOString(),
            updated_at: this.records.now().toISOString(),
          });
        }
        // A source seeing an ignored item again does not bring it back to the Inbox; the person restores it.
        if (attention && existing.disposition !== "archived") {
          this.attention.commands.ensureFeedItem(
            input.project_id,
            existing.item_id,
            attention.reason,
            attention.detail,
          );
        }
        return { item: this.records.get(input.project_id, existing.item_id), created: false, updated: shouldUpdate };
      }

      const at = this.records.now().toISOString();
      const itemId = `feeditem-${randomUUID()}`;
      db.run(`
        INSERT INTO feed_items (
          item_id, source_id, signal_id, signal_revision,
          kind, title, summary, body, source_kind, source_label, provider, external_id,
          url, origin_status, priority, tags_json, author, disposition,
          read_at, revision, source_created_at, source_updated_at,
          imported_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'inbox', ?, ?, ?, 'inbox', NULL, 1, ?, ?, ?, ?)
      `, itemId, input.source_id, input.signal?.signal_id ?? null, input.signal?.revision ?? null, input.kind ?? "update", input.title.trim(), input.summary.trim(), input.body ?? null, input.source_kind, input.source_label, provider, input.external_id, input.url ?? null, input.priority ?? "medium", JSON.stringify(input.tags ?? [input.source_kind]), input.author ?? null, createdAt, updatedAt, at, at);
      if (input.material) {
        this.upsertMaterial({
          ...input.material,
          project_id: input.project_id,
          item_id: itemId,
          imported_at: at,
          updated_at: at,
        });
      }
      if (attention) {
        this.attention.commands.ensureFeedItem(
          input.project_id,
          itemId,
          attention.reason,
          attention.detail,
        );
      }
      this.records.appendEvent(
        input.project_id,
        itemId,
        "feed_item.created",
        "feed_source.item_ingested",
        `Imported feed item from ${input.source_label}`,
        { source_id: input.source_id, signal_id: input.signal?.signal_id ?? null },
        at,
      );
      return { item: this.records.get(input.project_id, itemId), created: true, updated: false };
    });
  }

  upsertMaterial(material: FeedMaterialRecord): FeedMaterialRecord {
    this.records.get(material.project_id, material.item_id);
    const readMaterial = () => this.records.db.get<Row>("SELECT * FROM feed_materials WHERE material_id = ?", material.material_id);
    const previous = this.records.db.changed && readMaterial();
    this.records.db.run(`
      INSERT INTO feed_materials (
        material_id, item_id, canonical_url, title, source_name,
        published_at, preview, content_hash, content_ref, content_available,
        content_type, character_count, captured_at, provenance_json,
        imported_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(material_id) DO UPDATE SET
        item_id = excluded.item_id,
        canonical_url = excluded.canonical_url,
        title = excluded.title,
        source_name = excluded.source_name,
        published_at = excluded.published_at,
        preview = excluded.preview,
        content_hash = excluded.content_hash,
        content_ref = CASE
          WHEN excluded.content_available = 1 THEN excluded.content_ref
          ELSE feed_materials.content_ref
        END,
        content_available = MAX(feed_materials.content_available, excluded.content_available),
        content_type = excluded.content_type,
        character_count = excluded.character_count,
        captured_at = excluded.captured_at,
        provenance_json = excluded.provenance_json,
        imported_at = excluded.imported_at,
        updated_at = excluded.updated_at
    `, material.material_id, material.item_id, material.canonical_url, material.title, material.source_name, material.published_at, material.preview, material.content_hash, material.content_ref, material.content_available ? 1 : 0, material.content_type, material.character_count, material.captured_at, JSON.stringify(material.provenance), material.imported_at, material.updated_at);
    const saved = readMaterial()!;
    if (this.records.db.changed && !isDeepStrictEqual(previous, saved)) {
      this.records.db.changed("feed_item", material.item_id, ["self", "mainline"]);
      if (previous && previous.item_id !== material.item_id) this.records.db.changed("feed_item", String(previous.item_id), ["self", "mainline"]);
    }
    return mapFeedMaterial(saved, material.project_id);
  }
}
