import { randomUUID } from "node:crypto";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { adopted, adoptedFrom, adoptedMaterial, KNOWLEDGE_SOURCE, viewDrafts, draftPage, type StoredDraft } from "./drafts.js";
import { contentHash, decodeFile, ignoredPath, linksFor, materialRole, metadata, safeRelativePath } from "./content.js";
import { COGNIA_LIMITS, cogniaErrors, requireCognia, stringField, type Domain, type Draft, type ImportEntry, type ImportFile, type Material, type Preview, type Receipt, type Source } from "./types.js";
import { COGNIA_DATABASE } from "./database.js";
export { COGNIA_DATABASE };
interface Staged { path: string; data: string; base_hash: string | null; material: Material }
interface SavedPreview extends Preview { files: Staged[] }
const parse = <T>(row: unknown): T | null => row ? JSON.parse((row as { body: string }).body) as T : null;
const SKIP_REASON_CODES: Readonly<Record<string, string>> = {
  隐藏或缓存目录: "hidden",
  暂不支持此文件类型: "unsupported",
  超过文件或批次大小限制: "too_large",
  文件超过大小限制: "too_large",
  "批次超过 32 MB，请选择较小目录": "too_large",
  文件编码无效或超过大小限制: "unreadable",
  文件编码无效: "unreadable",
  正文不是有效UTF8: "unreadable",
  "正文不是有效 UTF-8": "unreadable",
  文件读取失败: "unreadable",
  读取失败: "unreadable",
  文件已不存在: "missing",
  "目录太大，已截断": "truncated",
};
const skipReasonCode = (reason?: string): string => (reason ? SKIP_REASON_CODES[reason] ?? reason : "hidden");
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
  createDomain(name: unknown): Domain { const clean = stringField(name, "请输入领域名称", 120); const found = this.domains().find(d => d.name === clean); if (found) return found; const domain = { id: randomUUID(), name: clean }; this.db.run("INSERT INTO cognia_domains VALUES (?,?)", [domain.id, domain.name]); return domain; }
  renameDomain(id: string, name: unknown): Domain { const clean = stringField(name, "请输入领域名称", 120); requireCognia(this.domains().some(d => d.id === id), "领域不存在", cogniaErrors.not_found); requireCognia(!this.domains().some(d => d.name === clean && d.id !== id), "领域名称已存在", cogniaErrors.conflict); this.db.run("UPDATE cognia_domains SET name=? WHERE id=?", [clean, id]); return { id, name: clean }; }
  deleteDomain(id: string, changed?: (material: Material) => void): void { this.transaction(() => {
    requireCognia(this.domains().some(d => d.id === id), "领域不存在", cogniaErrors.not_found);
    for (const material of this.materials("", id)) {
      const previous = this.db.get("SELECT data FROM cognia_versions WHERE material_id=? AND revision=?", [material.id, material.revision]) as { data: string };
      this.put({ ...material, domain_id: null, revision: material.revision + 1, updated_at: new Date().toISOString() }, previous.data);
      changed?.(material);
    }
    for (const source of this.sources().filter(s => s.domain_id === id)) this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify({ ...source, domain_id: null }), source.id]);
    for (const draft of allDrafts(this.db).filter(d => d.domain_id === id)) this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify({ ...draft, domain_id: null }), draft.id]);
    this.removePreviewsFor(preview => preview.source.domain_id === id);
    this.db.run("DELETE FROM cognia_domains WHERE id=?", [id]);
  }); }
  private domain(id: unknown): string | null { if (id === null || id === undefined || id === "") return null; requireCognia(typeof id === "string" && this.domains().some(d => d.id === id), "领域不存在", cogniaErrors.not_found); return id; }
  private atPath(sourceId: string, path: string): Material | null { return parse<Material>(this.db.get("SELECT body FROM cognia_materials WHERE source_id=? AND path=?", [sourceId, path])); }
  sources(): Source[] { return this.db.all("SELECT body FROM cognia_sources ORDER BY rowid DESC").map(r => parse<Source>(r)!); }
  renameSource(id: string, name: unknown): Source { const source = this.sources().find(s => s.id === id); requireCognia(source && !["manual", "knowledge"].includes(id), "来源不存在或由系统管理", cogniaErrors.not_found); const updated = { ...source, name: stringField(name, "请输入来源名称", 200) }; this.db.run("UPDATE cognia_sources SET body=? WHERE id=?", [JSON.stringify(updated), id]); return updated; }
  deleteSource(id: string, changed?: (id: string) => void): void {
    this.transaction(() => {
      const source = this.sources().find(s => s.id === id);
      requireCognia(source && !["manual", "knowledge"].includes(id), "来源不存在或由系统管理", cogniaErrors.not_found);
      this.removePreviewsFor(preview => preview.source.id === id);
      if (changed) {
        for (const row of this.db.all("SELECT id FROM cognia_materials WHERE source_id=? AND json_extract(body,'$.role') <> 'attachment'", [id])) changed(String(row.id));
      }
      this.db.run("DELETE FROM cognia_materials WHERE source_id=?", [id]);
      this.db.run("DELETE FROM cognia_sources WHERE id=?", [id]);
    });
  }
  private removePreviewsFor(matches: (preview: SavedPreview) => boolean): void {
    const rows = this.db.all("SELECT id,body FROM cognia_previews") as Array<{ id: string; body: string }>;
    for (const row of rows) if (matches(JSON.parse(row.body) as SavedPreview)) this.db.run("DELETE FROM cognia_previews WHERE id=?", [row.id]);
  }
  materials(query = "", domainId = "", sourceId = ""): Material[] {
    return [...this.matchingMaterials(query, domainId, sourceId)];
  }

  materialPage(page: PageRequest, query = "", domainId = "", sourceId = ""): Page<Material> {
    const size = page.page_size ?? 30;
    const items: Material[] = [];
    for (const material of this.matchingMaterials(query, domainId, sourceId, page.cursor, size)) {
      if (items.length === size) {
        const last = items[items.length - 1]!;
        return { items, next_cursor: JSON.stringify([last.updated_at, last.id]) };
      }
      items.push(material);
    }
    return { items, next_cursor: null };
  }

  private *matchingMaterials(query: string, domainId: string, sourceId: string, cursor?: string | null, size = 30): Generator<Material> {
    requireCognia([...query].length <= 500, "搜索词过长");
    const terms = query.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
    const filters: string[] = [], params: string[] = [];
    if (domainId === "unclassified") filters.push("json_extract(body, '$.domain_id') IS NULL");
    else if (domainId) { filters.push("json_extract(body, '$.domain_id') = ?"); params.push(domainId); }
    if (sourceId) { filters.push("source_id = ?"); params.push(sourceId); }
    let after: string[] = [];
    if (cursor != null) {
      let key: unknown;
      try { key = JSON.parse(cursor); } catch { /* invalid cursor below */ }
      requireCognia(Array.isArray(key) && key.length === 2 && key.every(part => typeof part === "string"), "翻页标记无效");
      after = key;
    }
    // Read bounded batches even for a sparse Unicode query. The cursor describes the last match actually returned to the caller.
    const batch = Math.min(size + 1, 100);
    for (;;) {
      const where = after.length ? [...filters, "(updated_at, id) < (?, ?)"] : filters;
      const rows = this.db.all(`SELECT body FROM cognia_materials ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY updated_at DESC, id DESC LIMIT ?`, [...params, ...after, batch]);
      for (const row of rows) {
        const m = parse<Material>(row)!;
        after = [m.updated_at, m.id];
        if (!terms.length) { yield m; continue; }
        const haystack = [m.title, m.path, m.body, ...m.tags, ...m.aliases].join("\n").toLocaleLowerCase();
        if (terms.every(term => haystack.includes(term))) yield m;
      }
      if (rows.length < batch) return;
    }
  }
  read(id: string, revision?: number): Material { const row = revision === undefined ? this.db.get("SELECT body FROM cognia_materials WHERE id=?", [id]) : this.db.get("SELECT body FROM cognia_versions WHERE material_id=? AND revision=?", [id, revision]); const value = parse<Material>(row); requireCognia(value, "资料或版本不存在", cogniaErrors.not_found); return value; }
  detail(id: string, revision?: number): { material: Material; etag:string; outgoing: ReturnType<typeof linksFor>; incoming: Material[]; references: Draft["references"] } {
    const material = this.read(id, revision), all = this.materials("", "", material.source_id); const draft = allDrafts(this.db).find(d => adoptedFrom(d, id));
    return { material,etag:contentHash(JSON.stringify(material)), outgoing: linksFor(material, all), incoming: all.filter(m => m.id !== id && linksFor(m, all).some(l => l.material_id === id)), references: draft?.references ?? [] };
  }
  download(id: string, revision?: number): { material: Material; bytes: Buffer } { const material = this.read(id, revision); const row = this.db.get("SELECT data FROM cognia_versions WHERE material_id=? AND revision=?", [id, material.revision]) as { data: string }; return { material, bytes: Buffer.from(row.data, "base64") }; }
  preview(input: { kind: unknown; name: unknown; locator: string; source_id?: unknown; domain_id?: unknown; files: ImportFile[] }): Preview {
    requireCognia(["obsidian", "llm-wiki", "markdown"].includes(String(input.kind)), "请选择来源格式");
    requireCognia(Array.isArray(input.files) && input.files.length <= COGNIA_LIMITS.files, "每批最多 1000 个文件，请选择较小目录");
    const sourceId = input.source_id ? stringField(input.source_id, "来源无效") : input.locator.startsWith("local:") ? contentHash(input.locator) : randomUUID();
    const existing = this.sources().find(s => s.id === sourceId);
    requireCognia(!input.source_id || existing, "来源不存在", cogniaErrors.not_found);
    requireCognia(!existing || existing.locator === input.locator || existing.locator === "upload" && input.locator === "upload", "来源目录不一致");
    const source: Source = existing ?? { id: sourceId, name: stringField(input.name, "请输入来源名称", 200), kind: input.kind as Source["kind"], locator: input.locator, domain_id: this.domain(input.domain_id) };
    const preview: SavedPreview = { id: randomUUID(), source, entries: [], files: [], expires_at: Date.now() + 30 * 60_000 };
    const seen = new Set<string>(); let total = 0;
    for (const file of input.files) {
      const path = safeRelativePath(file.path); requireCognia(!seen.has(path), "同一批次含重复路径：" + path); seen.add(path);
      if (file.reason || ignoredPath(path)) {
        preview.entries.push({ path, status: "skipped", reason: skipReasonCode(file.reason) });
        continue;
      }
      try {
        const decoded = decodeFile(file); requireCognia(total + decoded.bytes.length <= COGNIA_LIMITS.batch_bytes, "批次超过 32 MB，请选择较小目录"); total += decoded.bytes.length;
        const old = this.atPath(source.id, path), hash = contentHash(decoded.bytes);
        const status: ImportEntry["status"] = old ? old.hash === hash ? "unchanged" : "update" : "new";
        const material: Material = { ...metadata(decoded.body, path), id: old?.id ?? randomUUID(), source_id: source.id, path, domain_id: source.domain_id, role: materialRole(path, decoded.text, source.kind), revision: (old?.revision ?? 0) + 1, hash, bytes: decoded.bytes.length, updated_at: new Date().toISOString(), mime: decoded.mime, body: decoded.body };
        preview.entries.push({ path, status, bytes: material.bytes, role: material.role });
        preview.files.push({ path, data: file.data!, base_hash: old?.hash ?? null, material });
      } catch (error) {
        preview.entries.push({ path, status: "skipped", reason: skipReasonCode(error instanceof Error ? error.message : "unreadable") });
      }
    }
    this.db.run("DELETE FROM cognia_previews WHERE expires_at < ? AND receipt IS NULL", [Date.now()]);
    this.db.run("INSERT INTO cognia_previews VALUES (?,?,?,NULL)", [preview.id, JSON.stringify(preview), preview.expires_at]);
    const { files: _, ...visible } = preview; return visible;
  }
  cancelPreview(id: string): void { this.db.run("DELETE FROM cognia_previews WHERE id=? AND receipt IS NULL", [id]); }
  commit(id: string, changed?: (material: Material) => void): Receipt {
    return this.transaction(() => {
      const row = this.db.get("SELECT body,receipt FROM cognia_previews WHERE id=?", [id]) as { body: string; receipt: string | null } | undefined; requireCognia(row, "预览不存在，请重新选择目录", cogniaErrors.not_found);
      if (row.receipt) return JSON.parse(row.receipt) as Receipt;
      const preview = JSON.parse(row.body) as SavedPreview; requireCognia(preview.files.length > 0, "没有可导入的内容，请查看跳过原因并选择 Markdown 导出目录。"); requireCognia(preview.expires_at > Date.now(), "预览已过期，请重新预览", cogniaErrors.conflict);
      const receipt: Receipt = { id, source_id: preview.source.id, added: 0, updated: 0, unchanged: 0, skipped: preview.entries.filter(e => e.status === "skipped").length, material_ids: [], entries: structuredClone(preview.entries) };
      this.db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [preview.source.id, JSON.stringify(preview.source)]);
      for (const file of preview.files) {
        const current = this.atPath(preview.source.id, file.path);
        if (current?.hash === file.material.hash) { receipt.unchanged++; receipt.material_ids.push(current.id); receipt.entries.find(e => e.path === file.path)!.status = "unchanged"; continue; }
        requireCognia((current?.hash ?? null) === file.base_hash, "资料在预览后发生变化，请重新预览：" + file.path, cogniaErrors.conflict);
        const material = { ...file.material, id: current?.id ?? file.material.id, revision: (current?.revision ?? 0) + 1 };
        this.put(material, file.data); changed?.(material); receipt[current ? "updated" : "added"]++; receipt.material_ids.push(material.id);
      }
      this.db.run("UPDATE cognia_previews SET body=?,receipt=? WHERE id=?", [JSON.stringify({ ...preview, files: [] }), JSON.stringify(receipt), id]); return receipt; // the receipt replays a repeated commit; the staged bytes have done their job
    });
  }
  private put(material: Material, data: string): void {
    this.db.run("INSERT INTO cognia_versions VALUES (?,?,?,?)", [material.id, material.revision, JSON.stringify(material), data]);
    this.db.run("INSERT INTO cognia_materials VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at", [material.id, material.source_id, material.path, material.updated_at, JSON.stringify(material)]);
  }
  createMaterial(input: { title: unknown; body: unknown; domain_id?: unknown }): Material {
    const title = stringField(input.title, "请输入标题", 500); requireCognia(typeof input.body === "string" && Buffer.byteLength(input.body) <= COGNIA_LIMITS.text_bytes, "正文无效或超过 2 MB");
    const domain_id = this.domain(input.domain_id), id = randomUUID();
    return this.transaction(() => {
      const source: Source = { id: "manual", name: "手动添加", locator: "manual", kind: "markdown", domain_id: null };
      this.db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [source.id, JSON.stringify(source)]);
      const body = input.body as string, material: Material = { ...metadata(body, title), title, id, source_id: source.id, path: id + ".md", domain_id, role: "material", revision: 1, hash: contentHash(body), bytes: Buffer.byteLength(body), body, mime: "text/plain; charset=utf-8", updated_at: new Date().toISOString() };
      this.put(material, Buffer.from(body).toString("base64")); return material;
    });
  }
  updateMaterial(id: string, input: { title: unknown; body: unknown; domain_id?: unknown },expectedEtag?:string): Material { return this.transaction(()=>{
    const current = this.read(id); requireCognia(["manual", "knowledge"].includes(current.source_id), "导入资料请在来源中修改后重新导入", cogniaErrors.conflict);
    requireCognia(expectedEtag===undefined||expectedEtag===contentHash(JSON.stringify(current)),"资料已更新，请重新打开后编辑",cogniaErrors.conflict);
    const title = stringField(input.title, "请输入标题", 500);
    requireCognia(typeof input.body === "string" && Buffer.byteLength(input.body) <= COGNIA_LIMITS.text_bytes, "正文无效或超过 2 MB");
    const domain_id = this.domain(input.domain_id), body = input.body as string;
    const material: Material = { ...current, ...metadata(body, title), title, body, domain_id, revision: current.revision + 1, hash: contentHash(body), bytes: Buffer.byteLength(body), updated_at: new Date().toISOString() };
    this.put(material, Buffer.from(body).toString("base64")); return material;
  }); }
  deleteMaterial(id: string): void { const result = this.db.run("DELETE FROM cognia_materials WHERE id=?", [id]); requireCognia(Number(result.changes) === 1, "资料不存在", cogniaErrors.not_found); } // a draft adopted as it keeps its link: the fixed versions keep their sources
  drafts(): Draft[] { return viewDrafts(this.db); }
  draft(id: string): Draft {
    const [draft] = viewDrafts(this.db, id);
    requireCognia(draft, "草稿不存在", cogniaErrors.not_found);
    return draft;
  }
  draftPage(page: PageRequest) { return draftPage(this.db, page); }
  addDraft(draft: Draft): Draft { return this.transaction(() => {
    // Domain deletion during generation must not reintroduce a dangling classification.
    this.domain(draft.domain_id);
    this.db.run("INSERT INTO cognia_drafts (id,body) VALUES (?,?)", [draft.id, JSON.stringify(draft)]); return draft;
  }); }
  archiveDraft(id: string): void { const result = this.db.run("UPDATE cognia_drafts SET archived=1 WHERE id=? AND archived=0", [id]); requireCognia(Number(result.changes) === 1, "草稿不存在", cogniaErrors.not_found); }
  saveDraft(id: string, changed?: (material: Material) => void): Material {
    return this.transaction(() => {
      const draft = parse<StoredDraft>(this.db.get("SELECT body FROM cognia_drafts WHERE id=? AND archived=0", [id])); requireCognia(draft, "草稿不存在", cogniaErrors.not_found); if (draft.saved_id && this.db.get("SELECT 1 FROM cognia_materials WHERE id=?", [draft.saved_id])) return this.read(draft.saved_id);
      const material = adoptedMaterial(draft, randomUUID());
      this.db.run("INSERT OR IGNORE INTO cognia_sources VALUES (?,?)", [KNOWLEDGE_SOURCE.id, JSON.stringify(KNOWLEDGE_SOURCE)]);
      this.put(material, Buffer.from(draft.body).toString("base64")); changed?.(material); this.db.run("UPDATE cognia_drafts SET body=? WHERE id=?", [JSON.stringify(adopted(draft, material.id)), id]); return material;
    });
  }
}
function allDrafts(db: CogniaSql): StoredDraft[] { return db.all("SELECT body FROM cognia_drafts ORDER BY rowid DESC").map(r => parse<StoredDraft>(r)!); }
