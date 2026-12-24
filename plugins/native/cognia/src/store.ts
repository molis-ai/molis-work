import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ObjectChanges, parseJsonTupleCursor } from "@molis-ai/molis-work-plugin-sdk";
import { mergeWritten } from "@molis-ai/molis-work-plugin-sdk/merge";
import { randomUUID } from "node:crypto";
import type { CreateMaterialInput, Filters, ImportInput, UpdateMaterialInput } from "./actions.js";
import { contentHash, decodeFile, ignoredPath, linksFor, materialRole, metadata, safeRelativePath } from "./content.js";
import { COGNIA_LIMITS, SKIP_REASON, answerFlags, canEditMaterial, cogniaErrors, importSkipReason, isBuiltInSource, requireCognia, requireImportFile, stringField, type AnswerFlags, type Domain, type Draft, type DraftSummary, type ImportEntry, type Material, type Preview, type Receipt, type Reference, type Source } from "./types.js";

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
` };

interface Staged { path: string; data: string; base_hash: string | null; material: Material }
interface SavedPreview extends Preview { files: Staged[] }
/** A draft row: the draft, plus the materials it was adopted as before that have since been deleted. */
export interface StoredDraft extends Draft { earlier_ids?: string[] }

type Row = Readonly<Record<string, unknown>>;
const MANUAL_SOURCE: Source = { id: "manual", name: "manual", locator: "manual", kind: "markdown", domain_id: null };
const KNOWLEDGE_SOURCE: Source = { id: "knowledge", name: "knowledge", kind: "markdown", locator: "knowledge", domain_id: null };
const ensureSource = (db: CogniaSql, source: Source): void => { db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [source.id, JSON.stringify(source)]); };
function makeMaterial(id: string, source: Source, path: string, title: string, body: string, domain_id: string | null, role: Material["role"], bytes: Buffer, mime: string): Material {
  return { ...metadata(body, title), title, id, source_id: source.id, path, domain_id, role, revision: 1, hash: contentHash(bytes), bytes: bytes.length, body, mime, updated_at: new Date().toISOString() };
}
const parseBody = <T>(row: Row): T => JSON.parse(String(row.body)) as T;
const parse = <T>(row: unknown): T | null => row ? parseBody<T>(row as Row) : null;
const sizeOf = (request: PageRequest) => Math.min(request.page_size ?? 50, Number.MAX_SAFE_INTEGER - 1);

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
    json_remove(d.body, '$.body', '$.references', '$.earlier_ids') AS summary, json_array_length(d.body, '$.references') AS cited, m.id AS saved_id
    FROM cognia_drafts d LEFT JOIN cognia_materials m ON m.id = json_extract(d.body, '$.saved_id')
    WHERE archived = 0 AND (? IS NULL OR d.rowid < CAST(? AS INTEGER)) ORDER BY d.rowid DESC LIMIT ?`, cursors[3], size,
    row => ({ ...JSON.parse(String(row.summary)) as DraftSummary, saved_id: row.saved_id == null ? null : String(row.saved_id), cited: Number(row.cited) }));
  const next = [materials.next_cursor, domains.next_cursor, sources.next_cursor, drafts.next_cursor];
  return { items: materials.items, context_complete: next.slice(1).every(value => value === null), domains: domains.items, sources: sources.items, drafts: drafts.items, next_cursor: next.some(value => value !== null) ? JSON.stringify(next) : null };
}

const listDomains = (db: CogniaSql): Domain[] => db.all("SELECT id,name FROM cognia_domains ORDER BY name") as unknown as Domain[];
const listSources = (db: CogniaSql): Source[] => db.all("SELECT body FROM cognia_sources ORDER BY rowid DESC").map(parseBody<Source>);
const allDrafts = (db: CogniaSql): StoredDraft[] => db.all("SELECT body FROM cognia_drafts ORDER BY rowid DESC").map(parseBody<StoredDraft>);
const materialAtPath = (db: CogniaSql, sourceId: string, path: string): Material | null => parse<Material>(db.get("SELECT body FROM cognia_materials WHERE source_id=? AND path=?", [sourceId, path]));
const revisionOf = (db: CogniaSql, id: string): number | null => { const row = db.get("SELECT json_extract(body, '$.revision') AS revision FROM cognia_materials WHERE id=?", [id]); return row ? Number(row.revision) : null; };
const versionData = (db: CogniaSql, material: Material): string => db.get("SELECT data FROM cognia_versions WHERE material_id=? AND revision=?", [material.id, material.revision])!.data as string;
const directorySource = (db: CogniaSql, locator: string): Source | undefined => locator.startsWith("local:") ? listSources(db).find(s => s.locator === locator) : undefined;
const adoptedFrom = (draft: StoredDraft, materialId: string): boolean => draft.saved_id === materialId || draft.earlier_ids?.includes(materialId) === true;

function requireDomain(db: CogniaSql, id: string): void {
  requireCognia(listDomains(db).some(d => d.id === id), "Domain not found", { key: "cognia.error.domain-not-found" }, cogniaErrors.not_found);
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
function viewDrafts(db: CogniaSql): Draft[] {
  const kept = new Set(db.all("SELECT id FROM cognia_materials").map(m => String(m.id)));
  return db.all("SELECT body FROM cognia_drafts WHERE archived=0 ORDER BY rowid DESC").map(row => {
    const { earlier_ids: _earlier, ...draft } = parseBody<StoredDraft>(row);
    return draft.saved_id && !kept.has(draft.saved_id) ? { ...draft, saved_id: null } : draft;
  });
}

export class CogniaStore {
  constructor(private readonly db: CogniaSql, private readonly transaction: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}) {}
  /** What this write did to the materials, for whoever waits for one of them. */
  readonly changes = new ObjectChanges();
  private put(material: Material, data: string): void { putMaterial(this.db, material, data); this.changes.changed("cognia_material", material.id); }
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
    this.db.run("INSERT INTO cognia_domains VALUES (?,?)", [domain.id, domain.name]);
    return domain;
  }
  copySource(id: string, name: string, kind: Source["kind"]): Source {
    const prior = listSources(this.db).find(s => s.id === id);
    if (prior) return prior;
    const source: Source = { id, name, kind, locator: "upload", domain_id: null };
    this.db.run("INSERT INTO cognia_sources VALUES (?,?)", [id, JSON.stringify(source)]);
    return source;
  }
  renameDomain(id: string, name: string): Domain {
    const clean = stringField(name, "A domain needs a name", { key: "cognia.error.domain-name-required" });
    requireDomain(this.db, id);
    requireCognia(!listDomains(this.db).some(d => d.name === clean && d.id !== id), "Domain name already in use", { key: "cognia.error.domain-name-taken" }, cogniaErrors.conflict);
    this.db.run("UPDATE cognia_domains SET name=? WHERE id=?", [clean, id]);
    return { id, name: clean };
  }
  deleteDomain(id: string): void { this.transaction(() => {
    requireDomain(this.db, id);
    for (const material of this.materials().filter(m => m.domain_id === id)) {
      this.put({ ...material, domain_id: null, revision: material.revision + 1, updated_at: new Date().toISOString() }, versionData(this.db, material));
    }
    for (const source of listSources(this.db).filter(s => s.domain_id === id)) this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify({ ...source, domain_id: null }), source.id]);
    for (const draft of allDrafts(this.db).filter(d => d.domain_id === id)) this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify({ ...draft, domain_id: null }), draft.id]);
    removePreviewsFor(this.db, preview => preview.source.domain_id === id);
    this.db.run("DELETE FROM cognia_domains WHERE id=?", [id]);
  }); }
  sources(): Source[] { return listSources(this.db); }
  userSource(id: string): Source {
    const source = listSources(this.db).find(s => s.id === id);
    requireCognia(source && !isBuiltInSource(id), "Source is missing or built in", { key: "cognia.error.source-unavailable" }, cogniaErrors.not_found);
    return source;
  }
  renameSource(id: string, name: string): Source {
    const updated = { ...this.userSource(id), name: stringField(name, "A source needs a name", { key: "cognia.error.source-name-required" }) };
    this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify(updated), id]);
    return updated;
  }
  deleteSource(id: string): void { this.transaction(() => { this.userSource(id); removePreviewsFor(this.db, preview => preview.source.id === id); for (const row of this.db.all("SELECT id FROM cognia_materials WHERE source_id=?", [id])) this.changes.gone("cognia_material", String(row.id)); this.db.run("DELETE FROM cognia_materials WHERE source_id=?", [id]); this.db.run("DELETE FROM cognia_sources WHERE id=?", [id]); }); }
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
  /** Citations as they stand now: each says whether its material has a later version than the one cited. */
  citedNow(references: readonly Reference[]): Reference[] {
    return references.map(reference => { const now = revisionOf(this.db, reference.material_id); return now !== null && now > reference.revision ? { ...reference, changed: true as const } : reference; });
  }
  /** `current_revision`: the version the library holds now, `null` once the material is out of it; a fixed version stays readable. */
  detail(id: string, revision?: number): AnswerFlags & { material: Material; current_revision: number | null; outgoing: ReturnType<typeof linksFor>; incoming: Material[]; references: Draft["references"] } {
    const material = this.read(id, revision), all = this.materials();
    const draft = allDrafts(this.db).find(d => adoptedFrom(d, id));
    // A later edit may have finished or replaced the answer. Only mark the original text.
    const flags = draft?.body === material.body ? answerFlags(draft) : {};
    return { material, current_revision: revision === undefined ? material.revision : revisionOf(this.db, id), outgoing: linksFor(material, all), incoming: all.filter(m => m.id !== id && linksFor(m, all).some(l => l.material_id === id)), references: this.citedNow(draft?.references ?? []), ...flags };
  }
  download(id: string, revision?: number): { material: Material; bytes: Buffer } {
    const material = this.read(id, revision);
    return { material, bytes: Buffer.from(versionData(this.db, material), "base64") };
  }
  preview(input: ImportInput & Required<Pick<ImportInput, "locator">>): Preview {
    const existing = input.source_id ? this.userSource(stringField(input.source_id, "Invalid source id", { key: "common.error.invalid" })) : directorySource(this.db, input.locator);
    requireCognia(!existing || existing.locator === input.locator, "Source locator mismatch", { key: "cognia.error.source-folder-mismatch" });
    const source: Source = existing ?? { id: randomUUID(), name: stringField(input.name, "A source needs a name", { key: "cognia.error.source-name-required" }),
      kind: input.kind, locator: input.locator, domain_id: resolveDomain(this.db, input.domain_id) };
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
    const { files: _, ...visible } = preview; return visible;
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
      const receipt: Receipt = { id, source_id: source.id, added: 0, updated: 0, unchanged: 0, kept: 0, skipped: preview.entries.filter(e => e.status === "skipped").length, material_ids: [], entries: structuredClone(preview.entries) };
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
    const kept = read && title === read.title ? current.title : title;
    const domain_id = read && (input.domain_id ?? null) === read.domain_id ? current.domain_id : resolveDomain(this.db, input.domain_id);
    const body = read ? mergeWritten({ base: read.body, mine, theirs: current.body }) : mine;
    const next = { ...current, title: kept, domain_id, revision: current.revision + 1, updated_at: new Date().toISOString() };
    if (current.role === "attachment") {
      requireCognia(body === current.body, "Attachment content is read-only", { key: "cognia.error.attachment-fields-only" });
      this.put(next, versionData(this.db, current));
      return next;
    }
    assertTextSize(body);
    const material: Material = { ...next, ...metadata(body, kept), title: kept, body, hash: contentHash(body), bytes: Buffer.byteLength(body), ...(imported ? { edited: true as const } : {}) };
    this.put(material, Buffer.from(body).toString("base64")); return material;
  }); }
  deleteMaterial(id: string): void {
    assertOneRow(this.db.run("DELETE FROM cognia_materials WHERE id=?", [id]), "Material not found", "cognia.error.material-not-found");
    this.changes.gone("cognia_material", id);
  }
  drafts(): Draft[] { return viewDrafts(this.db); }
  addDraft(draft: Draft): Draft { return this.transaction(() => {
    // Domain deletion during generation must not reintroduce a dangling classification.
    resolveDomain(this.db, draft.domain_id);
    this.db.run("INSERT INTO cognia_drafts (id,body) VALUES (?,?)", [draft.id, JSON.stringify(draft)]); return draft;
  }); }
  archiveDraft(id: string): void {
    assertOneRow(this.db.run("UPDATE cognia_drafts SET archived=1 WHERE id=? AND archived=0", [id]), "Active draft not found", "cognia.error.draft-not-found");
  }
  saveDraft(id: string): Material {
    return this.transaction(() => {
      const draft = parse<StoredDraft>(this.db.get("SELECT body FROM cognia_drafts WHERE id=? AND archived=0", [id]));
      requireCognia(draft, "Active draft not found", { key: "cognia.error.draft-not-found" }, cogniaErrors.not_found);
      if (draft.saved_id && this.db.get("SELECT 1 FROM cognia_materials WHERE id=?", [draft.saved_id])) return this.read(draft.saved_id);
      const materialId = randomUUID(), bytes = Buffer.from(draft.body);
      const material = makeMaterial(materialId, KNOWLEDGE_SOURCE, materialId + ".md", draft.title, draft.body, draft.domain_id, "wiki", bytes, "text/plain; charset=utf-8");
      ensureSource(this.db, KNOWLEDGE_SOURCE);
      this.put(material, bytes.toString("base64"));
      const next: StoredDraft = { ...draft, saved_id: material.id, ...(draft.saved_id ? { earlier_ids: [...(draft.earlier_ids ?? []), draft.saved_id] } : {}) };
      this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify(next), id]);
      return material;
    });
  }
}
