import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { requireCognia } from "./types.js";
import type { CogniaSql } from "./store.js";
import { contentHash, metadata } from "./content.js";
import type { Draft, Material, Source } from "./types.js";

/** The source every saved draft belongs to. */
export const KNOWLEDGE_SOURCE: Source = { id: "knowledge", name: "知识库", kind: "markdown", locator: "knowledge", domain_id: null };

/** A draft row: the draft, plus the materials it was adopted as before that have since been deleted. */
export interface StoredDraft extends Draft { earlier_ids?: string[] }

/** The drafts people see: a draft counts as saved only while the material it was adopted as still exists. */
const activeDrafts = `FROM cognia_drafts d LEFT JOIN cognia_materials m ON m.id = json_extract(d.body, '$.saved_id')
  WHERE d.archived = 0`;
const visibleBody = `CASE WHEN m.id IS NULL THEN json_set(d.body, '$.saved_id', NULL) ELSE d.body END`;

export function viewDrafts(db: CogniaSql, id?: string): Draft[] {
  return db.all(`SELECT json_remove(${visibleBody}, '$.earlier_ids') AS body ${activeDrafts}
    ${id === undefined ? "" : "AND d.id = ?"} ORDER BY d.rowid DESC`, id === undefined ? [] : [id])
    .map(row => JSON.parse(String(row.body)) as Draft);
}

export function draftPage(db: CogniaSql, page: PageRequest): Page<Omit<Draft, "body" | "references">> {
  const size = page.page_size ?? 30;
  const after = page.cursor == null ? null : Number(page.cursor);
  requireCognia(after === null || Number.isSafeInteger(after) && after > 0, "翻页标记无效");
  const rows = db.all(`SELECT d.rowid AS position, json_remove(${visibleBody}, '$.earlier_ids', '$.body', '$.references') AS summary
    ${activeDrafts} ${after === null ? "" : "AND d.rowid < ?"} ORDER BY d.rowid DESC LIMIT ?`,
    [...(after === null ? [] : [after]), Math.min(size + 1, Number.MAX_SAFE_INTEGER)]);
  return { items: rows.slice(0, size).map(row => JSON.parse(String(row.summary)) as Omit<Draft, "body" | "references">),
    next_cursor: rows.length > size ? String(rows[size - 1]!.position) : null };
}

/** Whether the material (any version of it, deleted or not) was adopted from this draft, so the draft's sources are its sources. */
export const adoptedFrom = (draft: StoredDraft, materialId: string): boolean => draft.saved_id === materialId || draft.earlier_ids?.includes(materialId) === true;

/** The knowledge material a draft becomes when it is saved. */
export function adoptedMaterial(draft: Draft, id: string): Material {
  return { ...metadata(draft.body, draft.title), title: draft.title, id, source_id: KNOWLEDGE_SOURCE.id, path: id + ".md", domain_id: draft.domain_id, role: "wiki", revision: 1, hash: contentHash(draft.body), bytes: Buffer.byteLength(draft.body), body: draft.body, mime: "text/plain; charset=utf-8", updated_at: new Date().toISOString() };
}

/** The draft after it was adopted as a new material; the material it was adopted as before (deleted since) is remembered. */
export const adopted = (draft: StoredDraft, materialId: string): StoredDraft => ({ ...draft, saved_id: materialId, ...(draft.saved_id ? { earlier_ids: [...(draft.earlier_ids ?? []), draft.saved_id] } : {}) });
