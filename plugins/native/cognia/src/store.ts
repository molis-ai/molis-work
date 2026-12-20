import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { materialPage, workspacePage } from "./pagination.js";
import type { CreateMaterialInput, Filters, ImportInput, UpdateMaterialInput } from "./action-schema.js";
import { randomUUID } from "node:crypto";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { adopted, adoptedFrom, adoptedMaterial, KNOWLEDGE_SOURCE, viewDrafts, type StoredDraft } from "./drafts.js";
import { contentHash, decodeFile, ignoredPath, linksFor, materialRole, metadata, safeRelativePath } from "./content.js";
import { COGNIA_LIMITS, answerFlags, canEditMaterial, cogniaErrors, importSkipReason, requireCognia, requireImportFile, stringField, type AnswerFlags, type Domain, type Draft, type ImportEntry, type Material, type Preview, type Receipt, type Reference, type Source } from "./types.js";
import { SKIP_REASON } from "./import-reasons.js";
import { COGNIA_DATABASE } from "./database.js";
export { COGNIA_DATABASE };
interface Staged { path: string; data: string; base_hash: string | null; material: Material }
interface SavedPreview extends Preview { files: Staged[] }
const parse = <T>(row: unknown): T | null => row ? JSON.parse((row as { body: string }).body) as T : null;
export type CogniaSqlValue = string | number | null;
export interface CogniaSql {
  get(sql: string, parameters?: readonly CogniaSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly CogniaSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly CogniaSqlValue[]): { changes: number | bigint };
}
export interface CogniaStores {
  read<T>(run: (store: CogniaStore) => T): T;
  write<T>(caller: Pick<ActionExecutionContext, "beforeEffect">, run: (store: CogniaStore) => T): Promise<T>;
}
/** Connections owned by tests or maintenance use the same write boundary as the Runtime. */
export function ownCogniaStores(withStore: <T>(run: (store: CogniaStore) => T) => T): CogniaStores {
  return { read: withStore, async write(caller, run) { await caller.beforeEffect(); return withStore(run); } };
}
export class CogniaStore {
  constructor(private readonly db: CogniaSql, private readonly transaction: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}) {}
  close(): void { this.release(); }
  domains(): Domain[] { return this.db.all("SELECT id,name FROM cognia_domains ORDER BY name") as unknown as Domain[]; }
  createDomain(name: string, copyId?: string): Domain {
    const clean = stringField(name, "A domain needs a name", { key: "cognia.error.domain-name-required" });
    const domains = this.domains();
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
    const prior = this.sources().find(s => s.id === id);
    if (prior) return prior;
    const source: Source = { id, name, kind, locator: "upload", domain_id: null };
    this.db.run("INSERT INTO cognia_sources VALUES (?,?)", [id, JSON.stringify(source)]);
    return source;
  }
  renameDomain(id: string, name: string): Domain {
    const clean = stringField(name, "A domain needs a name", { key: "cognia.error.domain-name-required" });
    requireCognia(this.domains().some(d => d.id === id), "Domain not found", { key: "cognia.error.domain-not-found" }, cogniaErrors.not_found);
    requireCognia(!this.domains().some(d => d.name === clean && d.id !== id), "Domain name already in use", { key: "cognia.error.domain-name-taken" }, cogniaErrors.conflict);
    this.db.run("UPDATE cognia_domains SET name=? WHERE id=?", [clean, id]);
    return { id, name: clean };
  }
  deleteDomain(id: string): void { this.transaction(() => {
    requireCognia(this.domains().some(d => d.id === id), "Domain not found", { key: "cognia.error.domain-not-found" }, cogniaErrors.not_found);
    for (const material of this.materials().filter(m => m.domain_id === id)) {
      const previous = this.db.get("SELECT data FROM cognia_versions WHERE material_id=? AND revision=?", [material.id, material.revision]) as { data: string };
      this.put({ ...material, domain_id: null, revision: material.revision + 1, updated_at: new Date().toISOString() }, previous.data);
    }
    for (const source of this.sources().filter(s => s.domain_id === id)) this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify({ ...source, domain_id: null }), source.id]);
    for (const draft of allDrafts(this.db).filter(d => d.domain_id === id)) this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify({ ...draft, domain_id: null }), draft.id]);
    this.removePreviewsFor(preview => preview.source.domain_id === id);
    this.db.run("DELETE FROM cognia_domains WHERE id=?", [id]);
  }); }
  private domain(id: string | null | undefined): string | null {
    if (id === null || id === undefined || id === "") return null;
    requireCognia(this.domains().some(d => d.id === id), "Domain not found", { key: "cognia.error.domain-not-found" }, cogniaErrors.not_found);
    return id;
  }
  private atPath(sourceId: string, path: string): Material | null { return parse<Material>(this.db.get("SELECT body FROM cognia_materials WHERE source_id=? AND path=?", [sourceId, path])); }
  sources(): Source[] { return this.db.all("SELECT body FROM cognia_sources ORDER BY rowid DESC").map(r => parse<Source>(r)!); }
  userSource(id: string): Source {
    const source = this.sources().find(s => s.id === id);
    requireCognia(source && !["manual", "knowledge"].includes(id), "Source is missing or built in", { key: "cognia.error.source-unavailable" }, cogniaErrors.not_found);
    return source;
  }
  renameSource(id: string, name: string): Source {
    const source = this.userSource(id);
    const updated = { ...source, name: stringField(name, "A source needs a name", { key: "cognia.error.source-name-required" }) };
    this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify(updated), id]);
    return updated;
  }
  deleteSource(id: string): void { this.transaction(() => { this.userSource(id); this.removePreviewsFor(preview => preview.source.id === id); this.db.run("DELETE FROM cognia_materials WHERE source_id=?", [id]); this.db.run("DELETE FROM cognia_sources WHERE id=?", [id]); }); }
  private removePreviewsFor(matches: (preview: SavedPreview) => boolean): void {
    const rows = this.db.all("SELECT id,body FROM cognia_previews") as Array<{ id: string; body: string }>;
    for (const row of rows) if (matches(JSON.parse(row.body) as SavedPreview)) this.db.run("DELETE FROM cognia_previews WHERE id=?", [row.id]);
  }
  materials(query = "", domainId = "", sourceId = ""): Material[] {
    const items: Material[] = [];
    let cursor: string | null = null;
    do {
      const page = this.materialPage({ query, domain_id: domainId, source_id: sourceId }, { cursor });
      for (const material of page.items) items.push(material);
      cursor = page.next_cursor;
    } while (cursor !== null);
    return items;
  }
  materialPage(filters: Filters, request: PageRequest): Page<Material> {
    return materialPage(this.db, filters, request);
  }
  workspacePage(filters: Filters, request: PageRequest) {
    return workspacePage(this.db, filters, request);
  }
  read(id: string, revision?: number): Material {
    const row = revision === undefined ? this.db.get("SELECT body FROM cognia_materials WHERE id=?", [id]) : this.db.get("SELECT body FROM cognia_versions WHERE material_id=? AND revision=?", [id, revision]);
    const value = parse<Material>(row);
    requireCognia(value, "Material or revision not found",
      { key: revision === undefined ? "cognia.error.material-not-found" : "cognia.error.revision-not-found" }, cogniaErrors.not_found);
    return value;
  }
  /** Citations as they stand now: each says whether its material has a later version than the one cited. */
  citedNow(references: readonly Reference[]): Reference[] {
    return references.map(reference => { const now = this.revisionOf(reference.material_id); return now !== null && now > reference.revision ? { ...reference, changed: true as const } : reference; });
  }
  private revisionOf(id: string): number | null {
    const row = this.db.get("SELECT json_extract(body, '$.revision') AS revision FROM cognia_materials WHERE id=?", [id]);
    return row ? Number(row.revision) : null;
  }
  /** `current_revision`: the version the library holds now, `null` once the material is out of it; a fixed version stays readable. */
  detail(id: string, revision?: number): AnswerFlags & { material: Material; current_revision: number | null; outgoing: ReturnType<typeof linksFor>; incoming: Material[]; references: Draft["references"] } {
    const material = this.read(id, revision), all = this.materials(); const draft = allDrafts(this.db).find(d => adoptedFrom(d, id));
    // A later edit may have finished or replaced the answer. Only mark the original text.
    const flags = draft?.body === material.body ? answerFlags(draft) : {};
    return { material, current_revision: revision === undefined ? material.revision : this.revisionOf(id), outgoing: linksFor(material, all), incoming: all.filter(m => m.id !== id && linksFor(m, all).some(l => l.material_id === id)), references: this.citedNow(draft?.references ?? []), ...flags };
  }
  private versionData(material: Material): string {
    const row = this.db.get("SELECT data FROM cognia_versions WHERE material_id=? AND revision=?", [material.id, material.revision]);
    return row!.data as string;
  }
  download(id: string, revision?: number): { material: Material; bytes: Buffer } {
    const material = this.read(id, revision);
    return { material, bytes: Buffer.from(this.versionData(material), "base64") };
  }
  private directorySource(locator: string): Source | undefined {
    return locator.startsWith("local:") ? this.sources().find(s => s.locator === locator) : undefined;
  }
  preview(input: ImportInput & Required<Pick<ImportInput, "locator">>): Preview {
    const existing = input.source_id ? this.userSource(stringField(input.source_id, "Invalid source id", { key: "common.error.invalid" })) : this.directorySource(input.locator);
    requireCognia(!existing || existing.locator === input.locator, "Source locator mismatch", { key: "cognia.error.source-folder-mismatch" });
    const source: Source = existing ?? { id: randomUUID(), name: stringField(input.name, "A source needs a name", { key: "cognia.error.source-name-required" }),
      kind: input.kind, locator: input.locator, domain_id: this.domain(input.domain_id) };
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
        const old = this.atPath(source.id, path), hash = contentHash(decoded.bytes);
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
      const source = this.directorySource(preview.source.locator) ?? preview.source;
      const receipt: Receipt = { id, source_id: source.id, added: 0, updated: 0, unchanged: 0, kept: 0, skipped: preview.entries.filter(e => e.status === "skipped").length, material_ids: [], entries: structuredClone(preview.entries) };
      this.db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [source.id, JSON.stringify(source)]);
      for (const file of preview.files) {
        const current = this.atPath(source.id, file.path);
        if (current?.hash === file.material.hash) { receipt.unchanged++; receipt.material_ids.push(current.id); receipt.entries.find(e => e.path === file.path)!.status = "unchanged"; continue; }
        // A material the person changed here keeps their version; the receipt says so.
        if (current?.edited) { receipt.kept++; receipt.material_ids.push(current.id); receipt.entries.find(e => e.path === file.path)!.status = "kept"; continue; }
        requireCognia((current?.hash ?? null) === file.base_hash, "Material changed after preview",
          { key: "cognia.error.preview-changed", args: { path: file.path } }, cogniaErrors.conflict);
        const material = { ...file.material, source_id: source.id, domain_id: source.domain_id, id: current?.id ?? file.material.id, revision: (current?.revision ?? 0) + 1 };
        this.put(material, file.data); receipt[current ? "updated" : "added"]++; receipt.material_ids.push(material.id);
      }
      this.db.run("UPDATE cognia_previews SET body=?,receipt=? WHERE id=?", [JSON.stringify({ ...preview, files: [] }), JSON.stringify(receipt), id]); return receipt; // the receipt replays a repeated commit; the staged bytes have done their job
    });
  }
  private put(material: Material, data: string): void {
    this.db.run("INSERT INTO cognia_versions VALUES (?,?,?,?)", [material.id, material.revision, JSON.stringify(material), data]);
    this.db.run("INSERT INTO cognia_materials VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at", [material.id, material.source_id, material.path, material.updated_at, JSON.stringify(material)]);
  }
  createMaterial(input: CreateMaterialInput, copyId?: string, attachment?: { data: string; extension: string }): Material {
    if (copyId && this.db.get("SELECT 1 FROM cognia_materials WHERE id=?", [copyId])) return this.read(copyId);
    const title = stringField(input.title, "A material needs a title", { key: "cognia.error.title-required" });
    requireCognia(Buffer.byteLength(input.body) <= COGNIA_LIMITS.text_bytes, "Material text exceeds the size limit",
      { key: "cognia.error.body-too-large", args: { limit: COGNIA_LIMITS.text_bytes / 1_000_000 } });
    const domain_id = this.domain(input.domain_id), id = copyId ?? randomUUID();
    return this.transaction(() => {
      const source: Source = { id: "manual", name: "manual", locator: "manual", kind: "markdown", domain_id: null };
      this.db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [source.id, JSON.stringify(source)]);
      const path = id + (attachment?.extension ?? ".md"), body = input.body;
      const { bytes, mime } = attachment ? decodeFile({ path, data: attachment.data })
        : { bytes: Buffer.from(body), mime: "text/plain; charset=utf-8" };
      const material: Material = { ...metadata(body, title), title, id, source_id: source.id, path, domain_id,
        role: attachment ? "attachment" : "material", revision: 1, hash: contentHash(bytes), bytes: bytes.length, body, mime,
        updated_at: new Date().toISOString() };
      this.put(material, bytes.toString("base64")); return material;
    });
  }
  updateMaterial(id: string, input: Omit<UpdateMaterialInput, "id">): Material { return this.transaction(()=>{
    // An imported material may be edited here too: it is marked as changed here, and importing its source again keeps this version.
    const current = this.read(id), imported = !["manual", "knowledge"].includes(current.source_id);
    requireCognia(canEditMaterial(current), "Imported attachments are read-only", { key: "cognia.error.attachment-edit-source" });
    const title = stringField(input.title, "A material needs a title", { key: "cognia.error.title-required" }), body = input.body;
    const next = { ...current, title, domain_id: this.domain(input.domain_id), revision: current.revision + 1, updated_at: new Date().toISOString() };
    if (current.role === "attachment") {
      requireCognia(body === current.body, "Attachment content is read-only", { key: "cognia.error.attachment-fields-only" });
      this.put(next, this.versionData(current));
      return next;
    }
    requireCognia(Buffer.byteLength(body) <= COGNIA_LIMITS.text_bytes, "Material text exceeds the size limit",
      { key: "cognia.error.body-too-large", args: { limit: COGNIA_LIMITS.text_bytes / 1_000_000 } });
    const material: Material = { ...next, ...metadata(body, title), title, body, hash: contentHash(body), bytes: Buffer.byteLength(body), ...(imported ? { edited: true as const } : {}) };
    this.put(material, Buffer.from(body).toString("base64")); return material;
  }); }
  deleteMaterial(id: string): void {
    const result = this.db.run("DELETE FROM cognia_materials WHERE id=?", [id]);
    requireCognia(Number(result.changes) === 1, "Material not found", { key: "cognia.error.material-not-found" }, cogniaErrors.not_found);
  } // a draft adopted as it keeps its link: the fixed versions keep their sources
  drafts(): Draft[] { return viewDrafts(this.db); }
  addDraft(draft: Draft): Draft { return this.transaction(() => {
    // Domain deletion during generation must not reintroduce a dangling classification.
    this.domain(draft.domain_id);
    this.db.run("INSERT INTO cognia_drafts (id,body) VALUES (?,?)", [draft.id, JSON.stringify(draft)]); return draft;
  }); }
  archiveDraft(id: string): void {
    const result = this.db.run("UPDATE cognia_drafts SET archived=1 WHERE id=? AND archived=0", [id]);
    requireCognia(Number(result.changes) === 1, "Active draft not found", { key: "cognia.error.draft-not-found" }, cogniaErrors.not_found);
  }
  saveDraft(id: string): Material {
    return this.transaction(() => {
      const draft = parse<StoredDraft>(this.db.get("SELECT body FROM cognia_drafts WHERE id=? AND archived=0", [id]));
      requireCognia(draft, "Active draft not found", { key: "cognia.error.draft-not-found" }, cogniaErrors.not_found);
      if (draft.saved_id && this.db.get("SELECT 1 FROM cognia_materials WHERE id=?", [draft.saved_id])) return this.read(draft.saved_id);
      const material = adoptedMaterial(draft, randomUUID());
      this.db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [KNOWLEDGE_SOURCE.id, JSON.stringify(KNOWLEDGE_SOURCE)]);
      this.put(material, Buffer.from(draft.body).toString("base64")); this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify(adopted(draft, material.id)), id]); return material;
    });
  }
}
function allDrafts(db: CogniaSql): StoredDraft[] { return db.all("SELECT body FROM cognia_drafts ORDER BY rowid DESC").map(r => parse<StoredDraft>(r)!); }
