import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncBusinessDatabase, PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncBlobReference } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { hasErrorCodePrefix, isIsoTimestamp, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { contentHash, decodeFile, safeRelativePath } from "./content.js";
import type { StoredDraft } from "./store.js";
import { COGNIA_PLUGIN_ID, cogniaErrors, requireCognia, type Domain, type Material, type Source } from "./types.js";

export interface KnowledgeVersion { material: Material; data: string }
export interface KnowledgeGraph { domains: Domain[]; sources: Source[]; materials: Material[]; versions: KnowledgeVersion[]; drafts: { draft: StoredDraft; archived: number }[] }

export function syncObject(value: unknown): Record<string, unknown> {
  requireCognia(isRecord(value), "Expected a knowledge sync object", { key: "common.error.invalid" });
  return value;
}
function exact(value: Record<string, unknown>, keys: readonly string[]) {
  requireCognia(Object.keys(value).sort().join(",") === [...keys].sort().join(","), "Unexpected fields in a knowledge sync record", { key: "common.error.invalid" });
}
const text = (value: unknown, max = 1_000_000) => typeof value === "string" && value.length <= max;
const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
const stamp = isIsoTimestamp;
const strings = (value: unknown) => Array.isArray(value) && value.length <= 10_000 && value.every(v => text(v, 1000));
function unique<T>(values: T[], identity: (v: T) => string) {
  const keys = values.map(identity);
  requireCognia(new Set(keys).size === keys.length, "Duplicate knowledge sync record", { key: "common.error.invalid" });
}
function validateMaterial(value: unknown): Material {
  const m = syncObject(value);
  exact(m, ["id", "source_id", "path", "domain_id", "role", "revision", "hash", "bytes", "updated_at", "mime", "body", "title", "tags", "aliases", "frontmatter", ...(m.edited === undefined ? [] : ["edited"])]);
  requireCognia(id(m.id) && id(m.source_id) && (m.domain_id === null || id(m.domain_id)) && ["material", "wiki", "index", "log", "attachment"].includes(String(m.role)) && Number.isSafeInteger(m.revision) && Number(m.revision) > 0 && Number.isSafeInteger(m.bytes) && Number(m.bytes) >= 0 && text(m.hash, 64) && /^[a-f0-9]{64}$/.test(String(m.hash)) && stamp(m.updated_at) && text(m.title, 10_000) && strings(m.tags) && strings(m.aliases) && text(m.frontmatter, 2_000_000) && text(m.mime, 200) && text(m.body, 2_000_000) && (m.edited === undefined || m.edited === true), "Invalid synced material fields", { key: "common.error.invalid" });
  safeRelativePath(m.path);
  return value as Material;
}

/** One owner-consistent graph: fixed citations, deleted-material versions and draft adoption share identities. */
export function validateKnowledgeGraph(value: unknown): KnowledgeGraph {
  try { return validatedGraph(value); }
  catch (error) {
    if (hasErrorCodePrefix(error, "cognia.")) throw error;
    throw cogniaErrors.invalid("Malformed knowledge sync record", { key: "common.error.invalid" });
  }
}

function validatedGraph(value: unknown): KnowledgeGraph {
  const graph = syncObject(value);
  exact(graph, ["domains", "sources", "materials", "versions", "drafts"]);
  for (const rows of Object.values(graph)) requireCognia(Array.isArray(rows) && rows.length <= 100_000, "Invalid knowledge sync collection", { key: "common.error.invalid" });
  const g = value as KnowledgeGraph;
  unique(g.domains, d => d.id); unique(g.domains, d => d.name); unique(g.sources, s => s.id); unique(g.materials, m => m.id);
  unique(g.versions, v => JSON.stringify([v.material?.id, v.material?.revision])); unique(g.drafts, d => d.draft?.id);
  const domains = new Set(g.domains.map(d => d.id)), sources = new Set(g.sources.map(s => s.id));
  for (const d of g.domains) { exact(syncObject(d), ["id", "name"]); requireCognia(id(d.id) && typeof d.name === "string" && !!d.name.trim(), "Invalid synced domain", { key: "common.error.invalid" }); }
  for (const s of g.sources) { exact(syncObject(s), ["id", "name", "kind", "locator", "domain_id"]); requireCognia(id(s.id) && typeof s.name === "string" && !!s.name.trim() && ["obsidian", "llm-wiki", "markdown"].includes(s.kind) && ["upload", "manual", "knowledge"].includes(s.locator) && (s.domain_id === null || domains.has(s.domain_id)), "Invalid synced source or local directory locator", { key: "common.error.invalid" }); }
  const versions = new Map<string, Material>();
  for (const version of g.versions) {
    exact(syncObject(version), ["material", "data"]);
    const m = validateMaterial(version.material), decoded = decodeFile({ path: m.path, data: version.data });
    requireCognia(decoded.bytes.length === m.bytes && contentHash(decoded.bytes) === m.hash && decoded.body === m.body && decoded.mime === m.mime, "Stored version does not match its original file", { key: "common.error.invalid" });
    versions.set(JSON.stringify([m.id, m.revision]), m);
  }
  unique(g.materials, m => JSON.stringify([m.source_id, m.path]));
  for (const m of g.materials) {
    validateMaterial(m);
    const fixed = versions.get(JSON.stringify([m.id, m.revision]));
    requireCognia(fixed && JSON.stringify(fixed) === JSON.stringify(m) && sources.has(m.source_id) && (m.domain_id === null || domains.has(m.domain_id)), "Current material lacks a matching version, source or domain", { key: "common.error.invalid" });
  }
  for (const entry of g.drafts) {
    exact(syncObject(entry), ["draft", "archived"]);
    const d = syncObject(entry.draft);
    const flags = ["uncited", "json_invalid", "truncated"].filter(key => d[key] !== undefined);
    exact(d, ["id", "title", "body", "domain_id", "references", "mode", "saved_id", "created_at", ...["earlier_ids", "question", "replaces", "replaces_revision", "saved_revision", "checked"].filter(key => d[key] !== undefined), ...flags]);
    requireCognia((d.question === undefined || typeof d.question === "string") && (d.replaces === undefined || id(d.replaces)) && (d.replaces_revision === undefined || Number.isSafeInteger(d.replaces_revision) && Number(d.replaces_revision) > 0)
      && (d.saved_revision === undefined || Number.isSafeInteger(d.saved_revision) && Number(d.saved_revision) > 1) && (d.checked === undefined || Array.isArray(d.checked)), "Invalid synced draft record", { key: "common.error.invalid" });
    for (const checked of entry.draft.checked ?? []) {
      exact(syncObject(checked), ["material_id", "hash"]);
      requireCognia(id(checked.material_id) && typeof checked.hash === "string", "Invalid synced draft record", { key: "common.error.invalid" });
    }
    requireCognia([0, 1].includes(entry.archived) && id(d.id) && typeof d.title === "string" && typeof d.body === "string" && stamp(d.created_at) && ["synthesize", "query"].includes(String(d.mode)) && (d.domain_id === null || domains.has(String(d.domain_id))) && (d.saved_id === null || id(d.saved_id)) && (d.earlier_ids === undefined || Array.isArray(d.earlier_ids) && d.earlier_ids.every(id)) && flags.every(key => d[key] === true) && Array.isArray(d.references), "Invalid synced draft", { key: "common.error.invalid" });
    unique(entry.draft.references, r => r.label);
    for (const reference of entry.draft.references) {
      exact(syncObject(reference), ["label", "material_id", "revision"]);
      requireCognia(typeof reference.label === "string" && /^S[1-9][0-9]*$/.test(reference.label) && versions.has(JSON.stringify([reference.material_id, reference.revision])), "Draft citation does not match a fixed version", { key: "common.error.invalid" });
    }
  }
  return g;
}

const KEY = JSON.stringify(["cognia", "knowledge"]);
const tables = ["cognia_domains", "cognia_sources", "cognia_materials", "cognia_versions", "cognia_drafts"] as const;

function readGraph(db: PluginSyncBusinessDatabase): KnowledgeGraph {
  const bodies = <T>(table: string) => db.prepare(`SELECT body FROM ${table} ORDER BY id`).all().map(r => JSON.parse(String(r.body)) as T);
  return {
    domains: db.prepare("SELECT id,name FROM cognia_domains ORDER BY id").all().map(d => ({ id: String(d.id), name: String(d.name) })),
    sources: bodies<Source>("cognia_sources").map(s => ({ ...s, locator: s.locator === "manual" || s.locator === "knowledge" ? s.locator : "upload" })),
    materials: bodies<Material>("cognia_materials"),
    versions: db.prepare("SELECT body,data FROM cognia_versions ORDER BY material_id,revision").all().map(v => ({ material: JSON.parse(String(v.body)) as Material, data: String(v.data) })),
    drafts: db.prepare("SELECT body,archived FROM cognia_drafts ORDER BY id").all().map(d => ({ draft: JSON.parse(String(d.body)) as StoredDraft, archived: Number(d.archived) })),
  };
}

export const cogniaTracking: PluginSyncCollectionDefinition["tracking"] = tables.map(table => ({ table, key: [{ literal: "cognia" }, { literal: "knowledge" }] }));

export function cogniaCollection(projectId: string): PluginSyncCollectionDefinition {
  return {
    statusScope: "library",
    tracking: cogniaTracking,
    create(db, context) {
      const key = (value: string) => requireCognia(value === KEY, "Unexpected knowledge sync key", { key: "common.error.invalid" });
      return {
        authorizeKey(id) { key(id); context.authorize(); context.project(projectId); },
        canUpload(id) { key(id); return context.canUploadProject(projectId) !== false; },
        belongsToProject(id, target) { key(id); return target === projectId; },
        read(id) { key(id); const graph = readGraph(db); validateKnowledgeGraph(graph); return { format: 1, spaceId: context.spaceId, graph }; },
        apply(id, value) {
          key(id);
          const w = syncObject(value);
          requireCognia(Object.keys(w).sort().join(",") === "format,graph,spaceId" && w.format === 1 && w.spaceId === context.spaceId, "Knowledge sync envelope or space mismatch", { key: "common.error.invalid" });
          const g = validateKnowledgeGraph(w.graph);
          const localPaths = new Map(db.prepare("SELECT id,body FROM cognia_sources").all().map(s => [String(s.id), (JSON.parse(String(s.body)) as Source).locator]));
          for (const table of [...tables].reverse()) db.exec(`DELETE FROM ${table}`);
          for (const d of g.domains) db.prepare("INSERT INTO cognia_domains(id,name) VALUES (?,?)").run(d.id, d.name);
          for (const s of g.sources) db.prepare("INSERT INTO cognia_sources(id,body) VALUES (?,?)").run(s.id, JSON.stringify({ ...s, locator: localPaths.get(s.id) ?? s.locator }));
          for (const m of g.materials) db.prepare("INSERT INTO cognia_materials(id,source_id,path,updated_at,body) VALUES (?,?,?,?,?)").run(m.id, m.source_id, m.path, m.updated_at, JSON.stringify(m));
          for (const v of g.versions) db.prepare("INSERT INTO cognia_versions(material_id,revision,body,data) VALUES (?,?,?,?)").run(v.material.id, v.material.revision, JSON.stringify(v.material), v.data);
          for (const d of g.drafts) db.prepare("INSERT INTO cognia_drafts(id,body,archived) VALUES (?,?,?)").run(d.draft.id, JSON.stringify(d.draft), d.archived);
          db.exec("DELETE FROM cognia_previews WHERE receipt IS NULL");
        },
      };
    },
  };
}

/** Only immutable version bytes use the blob projection; source directories never reach this layer. */
export const cogniaSyncProjection = {
  project(_key: string, input: unknown, put: (bytes: Uint8Array) => SyncBlobReference) {
    const wire = syncObject(input), graph = validateKnowledgeGraph(wire.graph);
    return { ...wire, graph: { ...graph, versions: graph.versions.map(v => ({ ...v, data: v.data ? put(Buffer.from(v.data, "base64")) : "" })) } };
  },
  async restore(_key: string, input: unknown, read: (reference: SyncBlobReference) => Promise<Uint8Array>) {
    const wire = syncObject(input), graph = syncObject(wire.graph);
    requireCognia(Array.isArray(graph.versions) && graph.versions.length <= 100_000, "Invalid synced version list", { key: "common.error.invalid" });
    const versions = [];
    for (const entry of graph.versions) {
      const v = syncObject(entry);
      versions.push({ ...v, data: v.data === "" ? "" : Buffer.from(await read(v.data as SyncBlobReference)).toString("base64") });
    }
    const result = { ...wire, graph: { ...graph, versions } };
    validateKnowledgeGraph(result.graph);
    return result;
  },
};

export const cogniaSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "knowledge", title: "知识材料、历史与草稿", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", location: { surface: COGNIA_PLUGIN_ID, project: false } },
    tracking: cogniaTracking,
    // One record is the whole library.
    subjects: [{ kind: "cognia_material", table: "cognia_materials", id: "id", record: "all" }],
  }],
};
