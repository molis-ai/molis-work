import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ObjectChanges, parseJsonTupleCursor, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { mergeWritten } from "@molis-ai/molis-work-plugin-sdk/merge";
import { randomUUID } from "node:crypto";
import type { CreateMaterialInput, Filters, ImportInput, UpdateMaterialInput } from "./actions.js";
import { contentHash, decodeFile, ignoredPath, linksFor, materialRole, metadata, safeRelativePath } from "./content.js";
import { COGNIA_LIMITS, SKIP_REASON, answerFlags, canEditMaterial, cogniaErrors, importSkipReason, isBuiltInSource, requireCognia, requireImportFile, stringField, type AnswerFlags, type Domain, type Draft, type DraftSummary, type ImportEntry, type Material, type MaterialVersion, type Preview, type Receipt, type Recheck, type Reference, type Source } from "./types.js";

/**
 * The Cognia store's one current schema (repository-anti-corruption §4.1): new stores are created from it, existing ones
 * must already be at its version. Each partition it is enabled in keeps its own copy (`<partition>/libraries/<plugin_uuid>.db`,
 * specs/unified-partition-plugins §4.2, batch 108); deleting a project takes the whole file.
 */
export const COGNIA_DATABASE: PartitionPluginDatabaseDeclaration = { read_permission: "cognia:read", write_permission: "cognia:write", version: 1, schema: `
  CREATE TABLE cognia_domains (id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
  CREATE TABLE cognia_sources (id TEXT PRIMARY KEY,body TEXT NOT NULL);
  CREATE TABLE cognia_materials (id TEXT PRIMARY KEY,source_id TEXT NOT NULL,path TEXT NOT NULL,updated_at TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(source_id,path));
  CREATE TABLE cognia_versions (material_id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(material_id,revision));
  CREATE TABLE cognia_previews (id TEXT PRIMARY KEY,body TEXT NOT NULL,expires_at INTEGER NOT NULL,receipt TEXT);
  CREATE TABLE cognia_drafts (id TEXT PRIMARY KEY,body TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
  -- What one change replaced, to take exactly it back. This device's own: it is not synced.
  CREATE TABLE cognia_undos (id TEXT PRIMARY KEY,kept_at INTEGER NOT NULL,body TEXT NOT NULL);
` };

interface Staged { path: string; data: string; base_hash: string | null; material: Material }
interface SavedPreview extends Preview { files: Staged[] }
/**
 * A draft row: the draft, and what only the library needs of it. A citation names the version it cites; its title and text are that version's
 * (`cognia_versions` keeps every one), so nothing cited is written twice. `earlier_ids`: the materials it was adopted as before that have since been
 * deleted. `question`: what was asked, to ask it again. `saved_revision`: the version of the conclusion it became, when not its first.
 * `checked`: the texts of its materials the person has looked at since and found the conclusion unaffected by.
 */
/** `replaces_revision`: the version of the conclusion the draft was written from. */
export interface StoredDraft extends Omit<Draft, "references" | "replaces_changed"> { replaces_revision?: number; references: Pick<Reference, "label" | "material_id" | "revision">[]; earlier_ids?: string[]; question?: string; saved_revision?: number; checked?: { material_id: string; hash: string }[] }

type Row = Readonly<Record<string, unknown>>;
/** How long a change can be taken back. */
const UNDO_KEPT_MS = 30 * 24 * 60 * 60_000;
type UndoKind = "domain" | "source" | "material" | "draft";
/** One record a change touched: as it was, and the digest of what the change left; null where there was, or is, none. A material is named by its version. */
interface UndoRow { kind: UndoKind; id: string; before: Row | null; after: string | null }
const STATE_OF: Record<UndoKind, string> = {
  domain: "SELECT id, name FROM cognia_domains WHERE id=?", source: "SELECT id, body FROM cognia_sources WHERE id=?", draft: "SELECT id, body, archived FROM cognia_drafts WHERE id=?",
  material: "SELECT id, updated_at, json_extract(body, '$.revision') AS revision FROM cognia_materials WHERE id=?",
};
const stateOf = (db: CogniaSql, kind: UndoKind, id: string): Row | null => { const row = db.get(STATE_OF[kind], [id]); return row ? { ...row } : null; };
const digestOf = (state: Row | null): string | null => state && sha256Json(state);
/** A record filed under a domain that is not there, or a material of a source that is not. */
const DANGLING = `SELECT 1 FROM cognia_materials WHERE source_id NOT IN (SELECT id FROM cognia_sources)
  UNION ALL SELECT 1 FROM (SELECT body FROM cognia_materials UNION ALL SELECT body FROM cognia_sources UNION ALL SELECT body FROM cognia_drafts)
    WHERE json_extract(body, '$.domain_id') NOT IN (SELECT id FROM cognia_domains) LIMIT 1`;

const MANUAL_SOURCE: Source = { id: "manual", name: "manual", locator: "manual", kind: "markdown", domain_id: null };
const KNOWLEDGE_SOURCE: Source = { id: "knowledge", name: "knowledge", kind: "markdown", locator: "knowledge", domain_id: null };
const ensureSource = (db: CogniaSql, source: Source): void => { db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [source.id, JSON.stringify(source)]); };
function makeMaterial(id: string, source: Source, path: string, title: string, body: string, domain_id: string | null, role: Material["role"], bytes: Buffer, mime: string): Material {
  return { ...metadata(body, title), title, id, source_id: source.id, path, domain_id, role, revision: 1, hash: contentHash(bytes), bytes: bytes.length, body, mime, updated_at: new Date().toISOString() };
}
const parseBody = <T>(row: Row): T => JSON.parse(String(row.body)) as T;
const parse = <T>(row: unknown): T | null => row ? parseBody<T>(row as Row) : null;
const sizeOf = (request: PageRequest) => pageSize(request.page_size, 50);

export type CogniaSqlValue = string | number | null;
export interface CogniaSql {
  get(sql: string, parameters?: readonly CogniaSqlValue[]): Row | null | undefined;
  all(sql: string, parameters?: readonly CogniaSqlValue[]): readonly Row[];
  run(sql: string, parameters?: readonly CogniaSqlValue[]): { changes: number | bigint };
}
export interface CogniaStores {
  read<T>(run: (store: CogniaStore) => T): T;
  write<T>(run: (store: CogniaStore) => T): Promise<T>;
}

const invalidCursor = (message = "Invalid page cursor"): never => {
  throw cogniaErrors.invalid(message, { key: "common.error.invalid" });
};

/** SQLite's lower() is ASCII-only. Match the original Unicode search in bounded batches, before counting matches. */
function queryMaterialPage(db: CogniaSql, filters: Filters, page: PageRequest): Page<Material> {
  const terms = (filters.query ?? "").toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
  const size = sizeOf(page), batch = Math.min(size + 1, 100);
  let after: [string, string] | null = parseJsonTupleCursor(page.cursor, ["string", "string"], () => invalidCursor("Invalid material cursor"));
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
      const material = parseBody<Material>(row);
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

function sidePage<T>(db: CogniaSql, sql: string, cursor: string | null | undefined, size: number, map: (row: Row) => T): Page<T> {
  if (cursor === null) return { items: [], next_cursor: null };
  const rows = db.all(sql, [cursor ?? null, cursor ?? null, size + 1]);
  return { items: rows.slice(0, size).map(map), next_cursor: rows.length > size ? String(rows[size - 1]!.position) : null };
}

/** Each directory advances independently. A finished directory stays exhausted while another still has pages. */
function queryWorkspacePage(db: CogniaSql, filters: Filters, request: PageRequest) {
  const cursors = parseJsonTupleCursor(request.cursor, ["nullableString", "nullableString", "nullableString", "nullableString"], () => invalidCursor()) ?? [];
  const size = sizeOf(request);
  const materials = cursors[0] === null ? { items: [], next_cursor: null } : queryMaterialPage(db, filters, { page_size: size, cursor: cursors[0] });
  const domains = sidePage<Domain>(db, `SELECT id, name, name AS position FROM cognia_domains
    WHERE (? IS NULL OR name > ?) ORDER BY name LIMIT ?`, cursors[1], size, row => ({ id: String(row.id), name: String(row.name) }));
  const sources = sidePage<Source>(db, `SELECT body, rowid AS position FROM cognia_sources
    WHERE (? IS NULL OR rowid < CAST(? AS INTEGER)) ORDER BY rowid DESC LIMIT ?`, cursors[2], size, parseBody<Source>);
  const drafts = sidePage<DraftSummary>(db, `SELECT d.rowid AS position,
    json_remove(d.body, '$.body', '$.references', '$.earlier_ids', '$.question', '$.replaces_revision', '$.saved_revision', '$.checked') AS summary, json_array_length(d.body, '$.references') AS cited, m.id AS saved_id
    FROM cognia_drafts d LEFT JOIN cognia_materials m ON m.id = json_extract(d.body, '$.saved_id')
    WHERE archived = 0 AND (? IS NULL OR d.rowid < CAST(? AS INTEGER)) ORDER BY d.rowid DESC LIMIT ?`, cursors[3], size,
    row => ({ ...JSON.parse(String(row.summary)) as DraftSummary, saved_id: row.saved_id == null ? null : String(row.saved_id), cited: Number(row.cited) }));
  const next = [materials.next_cursor, domains.next_cursor, sources.next_cursor, drafts.next_cursor];
  return { items: materials.items, context_complete: next.slice(1).every(value => value === null), domains: domains.items, sources: sources.items, drafts: drafts.items, next_cursor: next.some(value => value !== null) ? JSON.stringify(next) : null };
}

const listDomains = (db: CogniaSql): Domain[] => db.all("SELECT id,name FROM cognia_domains ORDER BY name") as unknown as Domain[];
const sourceOf = (db: CogniaSql, id: string): Source | null => parse<Source>(db.get("SELECT body FROM cognia_sources WHERE id=?", [id]));
const listSources = (db: CogniaSql): Source[] => db.all("SELECT body FROM cognia_sources ORDER BY rowid DESC").map(parseBody<Source>);
const allDrafts = (db: CogniaSql): StoredDraft[] => db.all("SELECT body FROM cognia_drafts ORDER BY rowid DESC").map(parseBody<StoredDraft>);
const materialAtPath = (db: CogniaSql, sourceId: string, path: string): Material | null => parse<Material>(db.get("SELECT body FROM cognia_materials WHERE source_id=? AND path=?", [sourceId, path]));
const revisionOf = (db: CogniaSql, id: string): number | null => { const row = db.get("SELECT json_extract(body, '$.revision') AS revision FROM cognia_materials WHERE id=?", [id]); return row ? Number(row.revision) : null; };
const versionData = (db: CogniaSql, material: Material): string => db.get("SELECT data FROM cognia_versions WHERE material_id=? AND revision=?", [material.id, material.revision])!.data as string;
const directorySource = (db: CogniaSql, locator: string): Source | undefined => locator.startsWith("local:")
  ? parse<Source>(db.get("SELECT body FROM cognia_sources WHERE json_extract(body, '$.locator')=? ORDER BY rowid DESC LIMIT 1", [locator])) ?? undefined : undefined;
/** What the version cited says, and what the material says now, by their hashes: a new title or domain is a new version of the same text. */
const hashOf = (db: CogniaSql, id: string, revision?: number): string | null => {
  const row = revision === undefined ? db.get("SELECT json_extract(body, '$.hash') AS hash FROM cognia_materials WHERE id=?", [id])
    : db.get("SELECT json_extract(body, '$.hash') AS hash FROM cognia_versions WHERE material_id=? AND revision=?", [id, revision]);
  return row ? String(row.hash) : null;
};
/** The draft a version of a conclusion was adopted from: each time it was written again, the later draft speaks for the versions after it. */
function draftOf(db: CogniaSql, material: Pick<Material, "id" | "revision">): StoredDraft | undefined {
  const since = (draft: StoredDraft) => draft.saved_id === material.id ? draft.saved_revision ?? 1 : 1;
  return db.all(`SELECT body FROM cognia_drafts WHERE json_extract(body, '$.saved_id') = ?
    OR EXISTS (SELECT 1 FROM json_each(body, '$.earlier_ids') e WHERE e.value = ?) ORDER BY rowid DESC`, [material.id, material.id])
    .map(parseBody<StoredDraft>).filter(draft => since(draft) <= material.revision)
    .sort((a, b) => since(b) - since(a))[0];
}
/**
 * Each citation of a conclusion, by the draft its present version came from, whose material holds other text now than the version cited and
 * than the person last looked at. Read from what the drafts already keep: nothing else records who cites what. (SQLite takes `body` from the row
 * the one `MAX` comes from.)
 */
const CHANGED_CITATIONS = `WITH adopted AS (SELECT body, json_extract(body, '$.saved_id') AS conclusion, MAX(COALESCE(json_extract(body, '$.saved_revision'), 1)) AS since
    FROM cognia_drafts WHERE json_extract(body, '$.saved_id') IS NOT NULL GROUP BY conclusion),
  -- Only a citation with a later version can have changed: the texts of all others are not read.
  later AS MATERIALIZED (SELECT a.conclusion, a.body, r.key, json_extract(r.value, '$.material_id') AS material_id, json_extract(r.value, '$.revision') AS revision
    FROM adopted a JOIN json_each(a.body, '$.references') r
    WHERE EXISTS (SELECT 1 FROM cognia_versions v WHERE v.material_id = json_extract(r.value, '$.material_id') AND v.revision > json_extract(r.value, '$.revision')))
  SELECT c.id, json_extract(c.body, '$.title') AS title, c.updated_at, now.id AS material_id, json_extract(now.body, '$.title') AS source,
    cited.revision, json_extract(now.body, '$.revision') AS current_revision
  FROM later a JOIN cognia_materials c ON c.id = a.conclusion
    JOIN cognia_materials now ON now.id = a.material_id
    JOIN cognia_versions cited ON cited.material_id = now.id AND cited.revision = a.revision
  WHERE json_extract(now.body, '$.hash') <> json_extract(cited.body, '$.hash')
    AND NOT EXISTS (SELECT 1 FROM json_each(a.body, '$.checked') k WHERE json_extract(k.value, '$.material_id') = now.id AND json_extract(k.value, '$.hash') = json_extract(now.body, '$.hash'))
    AND (? IS NULL OR now.id = ?) AND (? IS NULL OR (c.updated_at, c.id) < (?, ?))
  ORDER BY c.updated_at DESC, c.id DESC, a.key`;

function requireDomain(db: CogniaSql, id: string): Domain {
  const domain = listDomains(db).find(d => d.id === id);
  requireCognia(domain, "Domain not found", { key: "cognia.error.domain-not-found" }, cogniaErrors.not_found);
  return domain;
}
function resolveDomain(db: CogniaSql, id: string | null | undefined): string | null {
  if (!id) return null;
  requireDomain(db, id);
  return id;
}
function removePreviewsFor(db: CogniaSql, matches: (preview: SavedPreview) => boolean): void {
  for (const row of db.all("SELECT id,body FROM cognia_previews")) {
    if (matches(parseBody<SavedPreview>(row))) db.run("DELETE FROM cognia_previews WHERE id=?", [String(row.id)]);
  }
}
function putMaterial(db: CogniaSql, material: Material, data: string): void {
  db.run("INSERT INTO cognia_versions VALUES (?,?,?,?)", [material.id, material.revision, JSON.stringify(material), data]);
  db.run("INSERT INTO cognia_materials VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at", [material.id, material.source_id, material.path, material.updated_at, JSON.stringify(material)]);
}
function assertTextSize(body: string): void {
  requireCognia(Buffer.byteLength(body) <= COGNIA_LIMITS.text_bytes, "Material text exceeds the size limit",
    { key: "cognia.error.body-too-large", args: { limit: COGNIA_LIMITS.text_bytes / 1_000_000 } });
}
function assertOneRow(result: { changes: number | bigint }, message: string, key: "cognia.error.material-not-found" | "cognia.error.draft-not-found"): void {
  requireCognia(Number(result.changes) === 1, message, { key }, cogniaErrors.not_found);
}
/** Citations with the title and text of the versions they name. */
const cited = (db: CogniaSql, references: StoredDraft["references"]): Reference[] => references.map(reference => {
  const { title, path, body } = parseBody<Material>(db.get("SELECT body FROM cognia_versions WHERE material_id=? AND revision=?", [reference.material_id, reference.revision])!);
  return { ...reference, title, path, body };
});
/** A draft as it is read: what only the library needs is left out, and so is a material it was adopted as, or would replace, that is gone. */
function viewDraft(db: CogniaSql, { earlier_ids: _earlier, question: _question, saved_revision: _revision, checked: _checked, replaces, replaces_revision, ...draft }: StoredDraft): Draft {
  const kept = (id: string | null | undefined) => id && revisionOf(db, id) !== null ? id : null, target = kept(replaces);
  return { ...draft, references: cited(db, draft.references), saved_id: kept(draft.saved_id), ...(target ? { replaces: target, ...(!draft.saved_id && replaces_revision !== undefined && revisionOf(db, target) !== replaces_revision ? { replaces_changed: true as const } : {}) } : {}) };
}

export class CogniaStore {
  constructor(private readonly db: CogniaSql, private readonly transaction: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}) {}
  /** What this write did to the materials, for whoever waits for one of them. */
  readonly changes = new ObjectChanges();
  private touched: Map<string, Omit<UndoRow, "after">> | null = null;
  /** Called before a record is written: what `undoable` puts it back to. */
  private touch(kind: UndoKind, id: string): void {
    const key = `${kind}:${id}`;
    if (this.touched && !this.touched.has(key)) this.touched.set(key, { kind, id, before: stateOf(this.db, kind, id) });
  }
  /** Runs one change and keeps what it replaced for `restore`. Without `undo_id` it changed nothing. */
  undoable<T extends object>(run: () => T): T & { undo_id?: string } { return this.transaction(() => {
    const touched = this.touched = new Map();
    let result: T;
    try { result = run(); } finally { this.touched = null; }
    const rows = [...touched.values()].map(row => ({ ...row, after: digestOf(stateOf(this.db, row.kind, row.id)) })).filter(row => row.after !== digestOf(row.before));
    if (!rows.length) return result;
    const undo_id = randomUUID();
    this.db.run("DELETE FROM cognia_undos WHERE kept_at < ?", [Date.now() - UNDO_KEPT_MS]);
    this.db.run("INSERT INTO cognia_undos VALUES (?,?,?)", [undo_id, Date.now(), JSON.stringify(rows)]);
    return { ...result, undo_id };
  }); }
  /** Takes one change back, whole or not at all: only while every record it touched is as it left it, and nothing made since needs what it made. */
  restore(undoId: string): void { this.transaction(() => {
    const changed = (): never => { throw cogniaErrors.conflict("The library changed after that change", { key: "cognia.error.undo-changed" }); };
    const kept = this.db.get("SELECT body FROM cognia_undos WHERE id=?", [undoId]);
    const rows = kept ? parseBody<UndoRow[]>(kept) : changed();
    if (rows.some(row => digestOf(stateOf(this.db, row.kind, row.id)) !== row.after)) changed();
    // Materials first: a source goes only once nothing of it is left.
    for (const { id, before } of rows.filter(row => row.kind === "material")) this.restoreMaterial(id, before && Number(before.revision), changed);
    for (const { kind, id, before } of rows) {
      if (kind === "domain") {
        if (!before) this.db.run("DELETE FROM cognia_domains WHERE id=?", [id]);
        else if (listDomains(this.db).some(domain => domain.name === before.name && domain.id !== id)) changed();
        else this.db.run("INSERT INTO cognia_domains VALUES (?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name", [id, String(before.name)]);
      } else if (kind === "source") {
        if (before) this.db.run("INSERT INTO cognia_sources VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body", [id, String(before.body)]);
        // Another import may have added to it since.
        else this.db.run("DELETE FROM cognia_sources WHERE id=? AND id NOT IN (SELECT source_id FROM cognia_materials)", [id]);
      } else if (kind === "draft" && before) this.db.run("UPDATE cognia_drafts SET body=?,archived=? WHERE id=?", [String(before.body), Number(before.archived), id]);
    }
    if (this.db.get(DANGLING)) changed();
    this.db.run("DELETE FROM cognia_undos WHERE id=?", [undoId]);
  }); }
  /** A material as it was: gone, back at the version it was deleted at, or a new version with the earlier content. */
  private restoreMaterial(id: string, revision: number | null, changed: () => never): void {
    if (revision === null) {
      this.deleteMaterial(id);
      // The receipt of the import that made it would answer a repeated commit as if it were still here.
      this.db.run("DELETE FROM cognia_previews WHERE receipt IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(receipt, '$.material_ids') WHERE value=?)", [id]);
      return;
    }
    const earlier = this.read(id, revision), current = revisionOf(this.db, id);
    if (current !== null) { this.put({ ...earlier, revision: current + 1, updated_at: new Date().toISOString() }, versionData(this.db, earlier)); return; }
    if (materialAtPath(this.db, earlier.source_id, earlier.path)) changed();
    this.db.run("INSERT INTO cognia_materials VALUES (?,?,?,?,?)", [id, earlier.source_id, earlier.path, earlier.updated_at, JSON.stringify(earlier)]);
    this.changes.made("cognia_material", id);
  }
  private put(material: Material, data: string): void {
    const fresh = revisionOf(this.db, material.id) === null;
    this.touch("material", material.id);
    putMaterial(this.db, material, data);
    this.changes[fresh ? "made" : "changed"]("cognia_material", material.id);
  }
  close(): void { this.release(); }
  domains(): Domain[] { return listDomains(this.db); }
  createDomain(name: string, copyId?: string): Domain {
    const clean = stringField(name, "A domain needs a name", { key: "cognia.error.domain-name-required" });
    const domains = listDomains(this.db);
    const prior = copyId ? domains.find(d => d.id === copyId) : domains.find(d => d.name === clean);
    if (prior) return prior;
    const domain = { id: copyId ?? randomUUID(), name: clean };
    if (copyId) {
      const names = new Set(domains.map(d => d.name));
      for (let n = 2; names.has(domain.name); n++) domain.name = `${clean} (${n})`;
    }
    this.touch("domain", domain.id);
    this.db.run("INSERT INTO cognia_domains VALUES (?,?)", [domain.id, domain.name]);
    return domain;
  }
  copySource(id: string, name: string, kind: Source["kind"]): Source {
    const prior = sourceOf(this.db, id);
    if (prior) return prior;
    const source: Source = { id, name, kind, locator: "upload", domain_id: null };
    this.db.run("INSERT INTO cognia_sources VALUES (?,?)", [id, JSON.stringify(source)]);
    return source;
  }
  renameDomain(id: string, name: string): Domain {
    const clean = stringField(name, "A domain needs a name", { key: "cognia.error.domain-name-required" });
    requireDomain(this.db, id);
    requireCognia(!listDomains(this.db).some(d => d.name === clean && d.id !== id), "Domain name already in use", { key: "cognia.error.domain-name-taken" }, cogniaErrors.conflict);
    this.touch("domain", id);
    this.db.run("UPDATE cognia_domains SET name=? WHERE id=?", [clean, id]);
    return { id, name: clean };
  }
  deleteDomain(id: string): void { this.transaction(() => {
    requireDomain(this.db, id);
    for (const material of this.materials().filter(m => m.domain_id === id)) {
      this.put({ ...material, domain_id: null, revision: material.revision + 1, updated_at: new Date().toISOString() }, versionData(this.db, material));
    }
    for (const source of listSources(this.db).filter(s => s.domain_id === id)) { this.touch("source", source.id); this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify({ ...source, domain_id: null }), source.id]); }
    for (const draft of allDrafts(this.db).filter(d => d.domain_id === id)) { this.touch("draft", draft.id); this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify({ ...draft, domain_id: null }), draft.id]); }
    removePreviewsFor(this.db, preview => preview.source.domain_id === id);
    this.touch("domain", id);
    this.db.run("DELETE FROM cognia_domains WHERE id=?", [id]);
  }); }
  sources(): Source[] { return listSources(this.db); }
  userSource(id: string): Source {
    const source = sourceOf(this.db, id);
    requireCognia(source && !isBuiltInSource(id), "Source is missing or built in", { key: "cognia.error.source-unavailable" }, cogniaErrors.not_found);
    return source;
  }
  renameSource(id: string, name: string): Source {
    const updated = { ...this.userSource(id), name: stringField(name, "A source needs a name", { key: "cognia.error.source-name-required" }) };
    this.touch("source", id);
    this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify(updated), id]);
    return updated;
  }
  deleteSource(id: string): void { this.transaction(() => {
    this.userSource(id);
    removePreviewsFor(this.db, preview => preview.source.id === id);
    for (const row of this.db.all("SELECT id FROM cognia_materials WHERE source_id=?", [id])) this.deleteMaterial(String(row.id));
    this.touch("source", id);
    this.db.run("DELETE FROM cognia_sources WHERE id=?", [id]);
  }); }
  materials(query = "", domainId = "", sourceId = ""): Material[] {
    const items: Material[] = [];
    let cursor: string | null = null;
    do {
      const page = this.materialPage({ query, domain_id: domainId, source_id: sourceId }, { cursor });
      items.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor !== null);
    return items;
  }
  materialPage(filters: Filters, request: PageRequest): Page<Material> { return queryMaterialPage(this.db, filters, request); }
  workspacePage(filters: Filters, request: PageRequest) { return queryWorkspacePage(this.db, filters, request); }
  read(id: string, revision?: number): Material {
    const row = revision === undefined ? this.db.get("SELECT body FROM cognia_materials WHERE id=?", [id]) : this.db.get("SELECT body FROM cognia_versions WHERE material_id=? AND revision=?", [id, revision]);
    const value = parse<Material>(row);
    requireCognia(value, "Material or revision not found",
      { key: revision === undefined ? "cognia.error.material-not-found" : "cognia.error.revision-not-found" }, cogniaErrors.not_found);
    return value;
  }
  /** Citations as they stand now: each says whether its material still says what it said when it was cited. */
  citedNow(references: readonly Reference[]): Reference[] {
    return references.map(reference => { const now = hashOf(this.db, reference.material_id); return now !== null && now !== hashOf(this.db, reference.material_id, reference.revision) ? { ...reference, changed: true as const } : reference; });
  }
  /** `current_revision`: the version the library holds now, `null` once the material is out of it; a fixed version stays readable. */
  detail(id: string, revision?: number): AnswerFlags & { material: Material; current_revision: number | null; outgoing: ReturnType<typeof linksFor>; incoming: Material[]; references: Draft["references"] } {
    // A link reaches only its own source's materials (`linksFor`), so no other source is read.
    const material = this.read(id, revision), all = this.materials("", "", material.source_id);
    const draft = draftOf(this.db, material);
    // A later edit may have finished or replaced the answer. Only mark the original text.
    const flags = draft?.body === material.body ? answerFlags(draft) : {};
    return { material, current_revision: revision === undefined ? material.revision : revisionOf(this.db, id), outgoing: linksFor(material, all), incoming: all.filter(m => m.id !== id && linksFor(m, all).some(l => l.material_id === id)), references: this.citedNow(cited(this.db, draft?.references ?? [])), ...flags };
  }
  download(id: string, revision?: number): { material: Material; bytes: Buffer } {
    const material = this.read(id, revision);
    return { material, bytes: Buffer.from(versionData(this.db, material), "base64") };
  }
  preview(input: ImportInput & Required<Pick<ImportInput, "locator">>, showDestination = false): Preview {
    const existing = input.source_id ? this.userSource(stringField(input.source_id, "Invalid source id", { key: "common.error.invalid" })) : directorySource(this.db, input.locator);
    requireCognia(!existing || existing.locator === input.locator, "Source locator mismatch", { key: "cognia.error.source-folder-mismatch" });
    const domainId = existing ? existing.domain_id : input.domain_id;
    const domain = domainId ? requireDomain(this.db, domainId) : null;
    const source: Source = existing ?? { id: randomUUID(), name: stringField(input.name, "A source needs a name", { key: "cognia.error.source-name-required" }),
      kind: input.kind, locator: input.locator, domain_id: domain?.id ?? null };
    const preview: SavedPreview = { id: randomUUID(), source, entries: [], files: [], expires_at: Date.now() + 30 * 60_000 };
    const seen = new Set<string>(); let total = 0;
    for (const file of input.files) {
      const path = safeRelativePath(file.path);
      requireCognia(!seen.has(path), "Duplicate path in import batch", { key: "cognia.error.duplicate-path", args: { path } });
      seen.add(path);
      if (file.reason || ignoredPath(path)) {
        preview.entries.push({ path, status: "skipped", reason: file.reason ?? SKIP_REASON.hidden });
        continue;
      }
      try {
        const decoded = decodeFile(file);
        requireImportFile(total + decoded.bytes.length <= COGNIA_LIMITS.batch_bytes, SKIP_REASON.tooLarge,
          "Import batch exceeds the size limit", { key: "cognia.error.batch-too-large", args: { limit: COGNIA_LIMITS.batch_bytes / 1_000_000 } });
        total += decoded.bytes.length;
        const old = materialAtPath(this.db, source.id, path), hash = contentHash(decoded.bytes);
        const status: ImportEntry["status"] = old ? old.hash === hash ? "unchanged" : old.edited ? "kept" : "update" : "new";
        const material: Material = { ...metadata(decoded.body, path), id: old?.id ?? randomUUID(), source_id: source.id, path, domain_id: source.domain_id, role: materialRole(path, decoded.text, source.kind), revision: (old?.revision ?? 0) + 1, hash, bytes: decoded.bytes.length, updated_at: new Date().toISOString(), mime: decoded.mime, body: decoded.body };
        preview.entries.push({ path, status, bytes: material.bytes, role: material.role });
        preview.files.push({ path, data: file.data!, base_hash: old?.hash ?? null, material });
      } catch (error) {
        const reason = importSkipReason(error);
        if (!reason) throw error;
        preview.entries.push({ path, status: "skipped", reason });
      }
    }
    this.db.run("DELETE FROM cognia_previews WHERE expires_at < ? AND receipt IS NULL", [Date.now()]);
    this.db.run("INSERT INTO cognia_previews VALUES (?,?,?,NULL)", [preview.id, JSON.stringify(preview), preview.expires_at]);
    const { files: _, ...visible } = preview;
    if (showDestination) visible.destination = { existing_source: !!existing, domain_name: domain?.name ?? null };
    return visible;
  }
  cancelPreview(id: string): void { this.db.run("DELETE FROM cognia_previews WHERE id=? AND receipt IS NULL", [id]); }
  commit(id: string): Receipt {
    return this.transaction(() => {
      const row = this.db.get("SELECT body,receipt FROM cognia_previews WHERE id=?", [id]) as { body: string; receipt: string | null } | undefined;
      requireCognia(row, "Import preview not found", { key: "cognia.error.preview-not-found" }, cogniaErrors.not_found);
      if (row.receipt) return JSON.parse(row.receipt) as Receipt;
      const preview = JSON.parse(row.body) as SavedPreview;
      requireCognia(preview.files.length > 0, "Preview contains no importable files", { key: "cognia.import.nothing" });
      requireCognia(preview.expires_at > Date.now(), "Import preview expired", { key: "cognia.error.preview-expired" }, cogniaErrors.conflict);
      // Another preview of the same new directory may already have committed.
      const source = directorySource(this.db, preview.source.locator) ?? preview.source;
      requireCognia(source.domain_id === preview.source.domain_id && source.kind === preview.source.kind,
        "The existing directory source has a different domain or format", { key: "cognia.error.preview-source-changed" }, cogniaErrors.conflict);
      const receipt: Receipt = { id, source_id: source.id, added: 0, updated: 0, unchanged: 0, kept: 0, skipped: preview.entries.filter(e => e.status === "skipped").length, material_ids: [], entries: structuredClone(preview.entries) };
      this.touch("source", source.id);
      ensureSource(this.db, source);
      for (const file of preview.files) {
        const current = materialAtPath(this.db, source.id, file.path);
        if (current?.hash === file.material.hash) { receipt.unchanged++; receipt.material_ids.push(current.id); receipt.entries.find(e => e.path === file.path)!.status = "unchanged"; continue; }
        // A material the person changed here keeps their version; the receipt says so.
        if (current?.edited) { receipt.kept++; receipt.material_ids.push(current.id); receipt.entries.find(e => e.path === file.path)!.status = "kept"; continue; }
        requireCognia((current?.hash ?? null) === file.base_hash, "Material changed after preview",
          { key: "cognia.error.preview-changed", args: { path: file.path } }, cogniaErrors.conflict);
        const material = { ...file.material, source_id: source.id, domain_id: source.domain_id, id: current?.id ?? file.material.id, revision: (current?.revision ?? 0) + 1 };
        this.put(material, file.data); receipt[current ? "updated" : "added"]++; receipt.material_ids.push(material.id);
      }
      // The receipt replays a repeated commit; the staged bytes have done their job.
      this.db.run("UPDATE cognia_previews SET body=?,receipt=? WHERE id=?", [JSON.stringify({ ...preview, files: [] }), JSON.stringify(receipt), id]);
      return receipt;
    });
  }
  createMaterial(input: CreateMaterialInput, copyId?: string, attachment?: { data: string; extension: string }): Material {
    if (copyId && this.db.get("SELECT 1 FROM cognia_materials WHERE id=?", [copyId])) return this.read(copyId);
    const title = stringField(input.title, "A material needs a title", { key: "cognia.error.title-required" });
    assertTextSize(input.body);
    const domain_id = resolveDomain(this.db, input.domain_id), id = copyId ?? randomUUID();
    return this.transaction(() => {
      ensureSource(this.db, MANUAL_SOURCE);
      const path = id + (attachment?.extension ?? ".md"), body = input.body;
      const { bytes, mime } = attachment ? decodeFile({ path, data: attachment.data })
        : { bytes: Buffer.from(body), mime: "text/plain; charset=utf-8" };
      const material = makeMaterial(id, MANUAL_SOURCE, path, title, body, domain_id, attachment ? "attachment" : "material", bytes, mime);
      this.put(material, bytes.toString("base64")); return material;
    });
  }
  updateMaterial(id: string, input: Omit<UpdateMaterialInput, "id">): Material { return this.transaction(() => {
    // An imported material may be edited here too: it is marked as changed here, and importing its source again keeps this version.
    const current = this.read(id), imported = !isBuiltInSource(current.source_id);
    requireCognia(canEditMaterial(current), "Imported attachments are read-only", { key: "cognia.error.attachment-edit-source" });
    const title = stringField(input.title, "A material needs a title", { key: "cognia.error.title-required" }), { body: mine, read } = input;
    // What was saved since the writer read it is merged, not overwritten (D6).
    const kept = read && (title === read.title || read.undo_merge && current.title !== read.title) ? current.title : title;
    const domain_id = read && (input.domain_id ?? null) === read.domain_id ? current.domain_id : resolveDomain(this.db, input.domain_id);
    const body = !read ? mine : mine === read.body ? current.body : mergeWritten({ base: read.body, mine, theirs: current.body });
    if (read?.undo_merge && kept === current.title && body === current.body && domain_id === current.domain_id) return current;
    const next = { ...current, title: kept, domain_id, revision: current.revision + 1, updated_at: new Date().toISOString() };
    if (current.role === "attachment") {
      requireCognia(body === current.body, "Attachment content is read-only", { key: "cognia.error.attachment-fields-only" });
      this.put(next, versionData(this.db, current));
      return next;
    }
    // A title or domain edit keeps the exact imported bytes (including the encoding and BOM).
    // Re-encoding the same text would change the download and mark its citations as outdated.
    if (body === current.body) {
      const material: Material = { ...next, ...(imported ? { edited: true as const } : {}) };
      this.put(material, versionData(this.db, current));
      return material;
    }
    assertTextSize(body);
    const material: Material = { ...next, ...metadata(body, kept), title: kept, body, hash: contentHash(body), bytes: Buffer.byteLength(body), ...(imported ? { edited: true as const } : {}) };
    this.put(material, Buffer.from(body).toString("base64")); return material;
  }); }
  deleteMaterial(id: string): void {
    this.touch("material", id);
    assertOneRow(this.db.run("DELETE FROM cognia_materials WHERE id=?", [id]), "Material not found", "cognia.error.material-not-found");
    this.changes.gone("cognia_material", id);
  }
  drafts(): Draft[] { return this.db.all("SELECT body FROM cognia_drafts WHERE archived=0 ORDER BY rowid DESC").map(row => viewDraft(this.db, parseBody<StoredDraft>(row))); }
  draft(id: string): Draft {
    const draft = parse<StoredDraft>(this.db.get("SELECT body FROM cognia_drafts WHERE id=? AND archived=0", [id]));
    requireCognia(draft, "Active draft not found", { key: "cognia.error.draft-not-found" }, cogniaErrors.not_found);
    return viewDraft(this.db, draft);
  }
  /** The conclusions to look at again, the latest first; with `material_id`, only those that cite it. */
  rechecks(filter: { material_id?: string }, request: PageRequest): Page<Recheck> {
    const after = parseJsonTupleCursor(request.cursor, ["string", "string"], () => invalidCursor()), size = sizeOf(request), only = filter.material_id ?? null;
    const found = new Map<string, Recheck>();
    for (const row of this.db.all(CHANGED_CITATIONS, [only, only, after?.[0] ?? null, after?.[0] ?? null, after?.[1] ?? null])) {
      const id = String(row.id), item = found.get(id) ?? { id, title: String(row.title), updated_at: String(row.updated_at), sources: [] };
      item.sources.push({ material_id: String(row.material_id), title: String(row.source), revision: Number(row.revision), current_revision: Number(row.current_revision) });
      found.set(id, item);
    }
    const items = [...found.values()], last = items[size - 1];
    return { items: items.slice(0, size), next_cursor: items.length > size && last ? JSON.stringify([last.updated_at, last.id]) : null };
  }
  /** The person looked at these versions and the conclusion stands; `settled` false takes that back. A later change of the text asks again. */
  settleRecheck(id: string, seen: readonly MaterialVersion[], settled: boolean): void { this.transaction(() => {
    const draft = this.conclusionDraft(id);
    const reviewed = seen.map(({ material_id, revision }) => {
      const hash = hashOf(this.db, material_id, revision);
      requireCognia(hash, "Material or revision not found", { key: "cognia.error.revision-not-found" }, cogniaErrors.not_found);
      return { material_id, hash };
    });
    // A later review of other text on this same source must survive undo of an earlier one.
    const prior = draft.checked ?? [];
    const checked = prior.filter(kept => !reviewed.some(one => one.material_id === kept.material_id && (settled || one.hash === kept.hash)));
    if (settled) checked.push(...reviewed);
    else if (checked.length === prior.length) return;
    this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify({ ...draft, checked }), draft.id]);
  }); }
  private conclusionDraft(id: string): StoredDraft {
    const draft = draftOf(this.db, this.read(id));
    requireCognia(draft?.references.length, "Material is not a conclusion with cited sources", { key: "cognia.error.recheck-uncited" });
    return draft;
  }
  /** What a conclusion is written again from: the same question, and its materials as they are now. One no longer in the library is read as it was cited. */
  recheckBasis(id: string): { revision: number; mode: Draft["mode"]; question: string; domain_id: string | null; materials: Material[] } {
    const draft = this.conclusionDraft(id);
    return { revision: this.read(id).revision, mode: draft.mode, question: draft.question ?? (draft.mode === "query" ? draft.title : ""), domain_id: this.read(id).domain_id,
      materials: draft.references.map(cited => revisionOf(this.db, cited.material_id) === null ? this.read(cited.material_id, cited.revision) : this.read(cited.material_id)) };
  }
  addDraft(draft: Draft & Pick<StoredDraft, "question" | "replaces_revision">): Draft { return this.transaction(() => {
    // Domain deletion during generation must not reintroduce a dangling classification.
    resolveDomain(this.db, draft.domain_id);
    const stored: StoredDraft = { ...draft, references: draft.references.map(({ label, material_id, revision }) => ({ label, material_id, revision })) };
    this.db.run("INSERT INTO cognia_drafts (id,body) VALUES (?,?)", [draft.id, JSON.stringify(stored)]);
    return viewDraft(this.db, stored);
  }); }
  archiveDraft(id: string): void {
    this.touch("draft", id);
    assertOneRow(this.db.run("UPDATE cognia_drafts SET archived=1 WHERE id=? AND archived=0", [id]), "Active draft not found", "cognia.error.draft-not-found");
  }
  saveDraft(id: string): Material {
    return this.transaction(() => {
      const draft = parse<StoredDraft>(this.db.get("SELECT body FROM cognia_drafts WHERE id=? AND archived=0", [id]));
      requireCognia(draft, "Active draft not found", { key: "cognia.error.draft-not-found" }, cogniaErrors.not_found);
      if (draft.saved_id && this.db.get("SELECT 1 FROM cognia_materials WHERE id=?", [draft.saved_id])) return this.read(draft.saved_id);
      this.touch("draft", id);
      const adopt = (saved: Pick<StoredDraft, "saved_id" | "saved_revision">) => this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?",
        [JSON.stringify({ ...draft, ...saved, ...(draft.saved_id ? { earlier_ids: [...(draft.earlier_ids ?? []), draft.saved_id] } : {}) } satisfies StoredDraft), id]);
      const bytes = Buffer.from(draft.body);
      if (draft.replaces && revisionOf(this.db, draft.replaces) !== null) {
        // A name the person gave the conclusion since stays; one still as the answer before it was called follows the new answer.
        const current = this.read(draft.replaces), title = draftOf(this.db, current)?.title === current.title ? draft.title : current.title;
        const next: Material = { ...current, ...metadata(draft.body, title), title, body: draft.body, hash: contentHash(bytes), bytes: bytes.length, revision: current.revision + 1, updated_at: new Date().toISOString() };
        this.put(next, bytes.toString("base64"));
        adopt({ saved_id: next.id, saved_revision: next.revision });
        return next;
      }
      const materialId = randomUUID();
      const material = makeMaterial(materialId, KNOWLEDGE_SOURCE, materialId + ".md", draft.title, draft.body, draft.domain_id, "wiki", bytes, "text/plain; charset=utf-8");
      ensureSource(this.db, KNOWLEDGE_SOURCE);
      this.put(material, bytes.toString("base64"));
      adopt({ saved_id: material.id, saved_revision: undefined });
      return material;
    });
  }
}
