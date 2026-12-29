import { writeFeedAttachments } from "./attachments.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  FeedItemRecord,
  FeedMaterialRecord,
  IngestFeedItemInput,
} from "../contract/feed.js";
import { isHandInSource } from "../constants.js";
import { feedSourceUiKind, journalReason } from "../helpers.js";
import { mapFeedItem, mapFeedMaterial, type FeedAttentionPort, type Row } from "./items-model.js";
import type { FeedRecords } from "./items-records.js";

const sameMaterial = (kept: FeedMaterialRecord, read: FeedMaterialRecord): boolean => {
  const said = ({ imported_at: _imported, updated_at: _updated, captured_at: _captured, content_ref, content_available, ...rest }: FeedMaterialRecord) => rest;
  // An original that was kept stays when this reading brought none; a new one is a change.
  return isDeepStrictEqual(said(kept), said(read)) && (!read.content_available || kept.content_available && kept.content_ref === read.content_ref);
};

export function upsertFeedMaterial(records: FeedRecords, material: FeedMaterialRecord): FeedMaterialRecord {
  records.get(material.project_id, material.item_id);
  const readMaterial = () => records.db.get<Row>("SELECT * FROM feed_materials WHERE material_id = ?", material.material_id);
  const previous = readMaterial();
  // Read again and found as it was: when it was read is no change of it, and writing that would send it to every other device again.
  if (previous && sameMaterial(mapFeedMaterial(previous, material.project_id), material)) return mapFeedMaterial(previous, material.project_id);
  records.db.run(`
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
  if (records.db.changed && !isDeepStrictEqual(previous, saved)) {
    records.db.changed("feed_item", material.item_id, ["self", "mainline"]);
    if (previous && previous.item_id !== material.item_id) records.db.changed("feed_item", String(previous.item_id), ["self", "mainline"]);
  }
  return mapFeedMaterial(saved, material.project_id);
}

export function ingestFeedItem(records: FeedRecords, attentionPort: FeedAttentionPort, input: IngestFeedItemInput): { item: FeedItemRecord; created: boolean; updated: boolean } {
  const { db } = records;
  const timestamp = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const createdAt = timestamp(input.source_created_at === undefined ? input.occurred_at : input.source_created_at);
  const updatedAt = timestamp(input.source_updated_at === undefined ? input.occurred_at : input.source_updated_at);
  const provider = input.provider ?? feedSourceUiKind({ kind: input.source_kind });
  const tags = input.tags ?? (input.source_kind === "web_query" || isHandInSource(input.source_id) ? [] : [input.source_kind]);
  return db.transaction(() => {
    const existingRow = db.get("SELECT * FROM feed_items WHERE source_id = ? AND external_id = ?", input.source_id, input.external_id) as Row | undefined;
    const attention = input.attention === false ? null : input.attention ?? null;
    if (existingRow) {
      const existing = mapFeedItem(existingRow, input.project_id, []);
      const shouldUpdate = input.refresh === true || (input.signal != null
        && (existing.signal_id !== input.signal.signal_id || existing.signal_revision == null || input.signal.revision > existing.signal_revision));
      if (shouldUpdate) {
        const at = records.now().toISOString();
        db.run(`
          UPDATE feed_items SET
            signal_id = ?, signal_revision = ?, kind = ?, title = ?, summary = ?, body = ?, body_omitted = ?,
            source_kind = ?, source_label = ?, provider = ?, url = ?, priority = ?, tags_json = ?, author = ?,
            revision = revision + 1, source_created_at = COALESCE(source_created_at, ?), source_updated_at = COALESCE(?, source_updated_at), updated_at = ?
          WHERE item_id = ?
        `, input.signal?.signal_id ?? existing.signal_id, input.signal?.revision ?? existing.signal_revision, input.kind ?? "update", input.title.trim(), input.summary.trim(), input.body ?? null, input.body_omitted ? 1 : 0, input.source_kind, input.source_label, provider, input.url ?? null, input.priority ?? "medium", JSON.stringify(tags), input.author ?? null, createdAt, updatedAt, at, existing.item_id);
        writeFeedAttachments(db, existing.item_id, input.attachments ?? []);
        records.appendEvent(
          input.project_id, existing.item_id, "feed_item.updated", "feed_item.updated",
          journalReason("feed.journal.item-updated", { source: input.source_label }),
          input.signal ? { signal_id: input.signal.signal_id, signal_revision: input.signal.revision } : { refreshed: true },
          at,
        );
      }
      if (input.material) {
        const now = records.now().toISOString();
        upsertFeedMaterial(records, { ...input.material, project_id: input.project_id, item_id: existing.item_id, imported_at: now, updated_at: now });
      }
      if (attention && existing.disposition !== "archived") {
        attentionPort.commands.ensureFeedItem(input.project_id, existing.item_id, attention.reason, attention.detail);
      }
      return { item: records.get(input.project_id, existing.item_id), created: false, updated: shouldUpdate };
    }

    const at = records.now().toISOString();
    // The same message has the same id on every device that pulls it, as its signal does, so the two copies are one record.
    const itemId = `feeditem-${createHash("sha256").update(`${input.project_id}\u0000${input.source_id}\u0000${input.external_id}`).digest("hex").slice(0, 32)}`;
    db.run(`
      INSERT INTO feed_items (
        item_id, source_id, signal_id, signal_revision,
        kind, title, summary, body, body_omitted, source_kind, source_label, provider, external_id,
        url, origin_status, priority, tags_json, author, disposition,
        read_at, revision, source_created_at, source_updated_at,
        imported_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'inbox', ?, ?, ?, 'inbox', NULL, 1, ?, ?, ?, ?)
    `, itemId, input.source_id, input.signal?.signal_id ?? null, input.signal?.revision ?? null, input.kind ?? "update", input.title.trim(), input.summary.trim(), input.body ?? null, input.body_omitted ? 1 : 0, input.source_kind, input.source_label, provider, input.external_id, input.url ?? null, input.priority ?? "medium", JSON.stringify(tags), input.author ?? null, createdAt, updatedAt, at, at);
    if (input.attachments?.length) writeFeedAttachments(db, itemId, input.attachments);
    if (input.material) {
      upsertFeedMaterial(records, { ...input.material, project_id: input.project_id, item_id: itemId, imported_at: at, updated_at: at });
    }
    if (attention) {
      attentionPort.commands.ensureFeedItem(input.project_id, itemId, attention.reason, attention.detail);
    }
    records.appendEvent(
      input.project_id, itemId, "feed_item.created", "feed_source.item_ingested",
      journalReason("feed.journal.item-imported", { source: input.source_label }),
      { source_id: input.source_id, signal_id: input.signal?.signal_id ?? null },
      at,
    );
    return { item: records.get(input.project_id, itemId), created: true, updated: false };
  });
}
