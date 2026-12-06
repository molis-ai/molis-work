import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { CogniaSql, CogniaSqlValue } from "./store.js";
import { cogniaErrors, requireCognia, type Domain, type Draft, type Material, type Source } from "./types.js";

export type Filters = { query?: string; domain_id?: string; source_id?: string };
export const pageFields = { page_size: { type: "integer", minimum: 1 }, cursor: { type: ["string", "null"] } } as const;
const sizeOf = (request: PageRequest) => Math.min(request.page_size ?? 50, Number.MAX_SAFE_INTEGER - 1);

function decode(cursor: string, count: number): (string | null)[] {
  try {
    const parts: unknown = JSON.parse(cursor);
    if (Array.isArray(parts) && parts.length === count && parts.every(v => v === null || typeof v === "string")) return parts;
  } catch { /* invalid cursor */ }
  throw cogniaErrors.invalid("分页游标无效");
}

/** SQLite's lower() is ASCII-only. Match the original Unicode search in bounded batches, before counting matches. */
export function materialPage(db: CogniaSql, filters: Filters, page: PageRequest): Page<Material> {
  const query = filters.query ?? "";
  requireCognia([...query].length <= 500, "搜索词过长");
  const terms = query.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
  const size = sizeOf(page), batch = Math.min(size + 1, 100);
  let after = page.cursor == null ? null : decode(page.cursor, 2);
  requireCognia(!after || after.every(value => typeof value === "string"), "分页游标无效");
  const items: Material[] = [];
  for (;;) {
    const where: string[] = [], args: CogniaSqlValue[] = [];
    if (filters.source_id) { where.push("source_id = ?"); args.push(filters.source_id); }
    if (filters.domain_id) {
      if (filters.domain_id === "unclassified") where.push("json_extract(body, '$.domain_id') IS NULL");
      else { where.push("json_extract(body, '$.domain_id') = ?"); args.push(filters.domain_id); }
    }
    if (after) { where.push("(updated_at, id) < (?, ?)"); args.push(...after); }
    const rows = db.all(`SELECT body FROM cognia_materials ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY updated_at DESC, id DESC LIMIT ?`, [...args, batch]);
    for (const row of rows) {
      const material = JSON.parse(String(row.body)) as Material;
      after = [material.updated_at, material.id];
      if (terms.length) {
        const searchable = [material.title, material.path, material.body, ...material.tags, ...material.aliases].join("\n").toLocaleLowerCase();
        if (!terms.every(term => searchable.includes(term))) continue;
      }
      if (items.length === size) {
        const last = items[size - 1]!;
        return { items, next_cursor: JSON.stringify([last.updated_at, last.id]) };
      }
      items.push(material);
    }
    if (rows.length < batch) return { items, next_cursor: null };
  }
}

type DraftSummary = Omit<Draft, "body" | "references">;
type Row = Readonly<Record<string, unknown>>;
function sidePage<T>(db: CogniaSql, sql: string, cursor: string | null | undefined, size: number, map: (row: Row) => T): Page<T> {
  if (cursor === null) return { items: [], next_cursor: null };
  const rows = db.all(sql, [cursor ?? null, cursor ?? null, size + 1]);
  return { items: rows.slice(0, size).map(map), next_cursor: rows.length > size ? String(rows[size - 1]!.position) : null };
}

/** Each directory advances independently. A finished directory stays exhausted while another still has pages. */
export function workspacePage(db: CogniaSql, filters: Filters, request: PageRequest) {
  const cursors = request.cursor == null ? [] : decode(request.cursor, 4);
  const size = sizeOf(request);
  const materials = cursors[0] === null ? { items: [], next_cursor: null } : materialPage(db, filters, { page_size: size, cursor: cursors[0] });
  const domains = sidePage<Domain>(db, `SELECT id, name, name AS position FROM cognia_domains
    WHERE (? IS NULL OR name > ?) ORDER BY name LIMIT ?`, cursors[1], size, row => ({ id: String(row.id), name: String(row.name) }));
  const sources = sidePage<Source>(db, `SELECT body, rowid AS position FROM cognia_sources
    WHERE (? IS NULL OR rowid < CAST(? AS INTEGER)) ORDER BY rowid DESC LIMIT ?`, cursors[2], size, row => JSON.parse(String(row.body)) as Source);
  const drafts = sidePage<DraftSummary>(db, `SELECT d.rowid AS position,
    json_remove(d.body, '$.body', '$.references', '$.earlier_ids') AS summary, m.id AS saved_id
    FROM cognia_drafts d LEFT JOIN cognia_materials m ON m.id = json_extract(d.body, '$.saved_id')
    WHERE archived = 0 AND (? IS NULL OR d.rowid < CAST(? AS INTEGER)) ORDER BY d.rowid DESC LIMIT ?`, cursors[3], size,
    row => ({ ...JSON.parse(String(row.summary)) as DraftSummary, saved_id: row.saved_id == null ? null : String(row.saved_id) }));
  const next = [materials.next_cursor, domains.next_cursor, sources.next_cursor, drafts.next_cursor];
  return { items: materials.items, context_complete: next.slice(1).every(value => value === null), domains: domains.items, sources: sources.items, drafts: drafts.items, next_cursor: next.some(value => value !== null) ? JSON.stringify(next) : null };
}
