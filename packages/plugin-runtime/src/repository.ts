import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInstanceRecord, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { advanceReadCheckGeneration } from "./action-scope.js";
import { pluginManifestDigest } from "./identity.js";

export interface PluginRuntimeDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: unknown[]): unknown;
    all(...parameters: unknown[]): unknown[];
    run(...parameters: unknown[]): unknown;
  };
}

/** The installation records table, as one current schema; the host composes it into the Home block. */
export const PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS plugin_runtime_installs (
      install_id TEXT PRIMARY KEY,
      record_json TEXT NOT NULL,
      manifest_json TEXT
    );
`;

/** Read existing installation records without constructing a repository that creates the table. */
export function readPluginRuntimeRecords(db: Pick<PluginRuntimeDatabase, "prepare">): PluginInstanceRecord[] {
  return readRecords(db, "plugin_runtime_installs");
}

interface CachedInstalledManifest {
  readonly raw: string;
  readonly digest: string;
  readonly pluginId: string;
  readonly manifest: PluginManifest;
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

const installedManifestCache = new WeakMap<object, Map<string, CachedInstalledManifest>>();

/**
 * Reads the persisted Manifest stored alongside an installation record when it still matches the record's UUID and manifest digest.
 * Replaces the retired release-artifact archive (`SLIM-14`) without keeping historical code bundles.
 *
 * Always queries SQLite live so any tampering or update in `plugin_runtime_installs` takes effect immediately; only skips
 * repeated `JSON.parse` + SHA-256 verification when the live `manifest_json` text and expected record identity are unchanged.
 */
export function readInstalledManifest(
  db: Pick<PluginRuntimeDatabase, "prepare">,
  record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest"> & { readonly install_id?: string },
): PluginManifest | null {
  const installId = record.install_id ?? record.plugin_id;
  let row: { manifest_json: string | null } | undefined;
  try {
    row = db.prepare("SELECT manifest_json FROM plugin_runtime_installs WHERE install_id = ?").get(installId) as
      { manifest_json: string | null } | undefined;
  } catch (error) {
    // SQLite uses the same generic error code for missing tables and other SQL errors. A missing table grants no manifest.
    if (error instanceof Error && /no such table/i.test(error.message)) return null;
    throw error;
  }
  let cache = installedManifestCache.get(db);
  if (!row?.manifest_json) {
    cache?.delete(installId);
    return null;
  }
  const cached = cache?.get(installId);
  if (cached && cached.raw === row.manifest_json && cached.digest === record.manifest_digest && cached.pluginId === record.plugin_id) {
    return cached.manifest;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(row.manifest_json); } catch { cache?.delete(installId); return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { cache?.delete(installId); return null; }
  const manifest = parsed as PluginManifest;
  if (manifest.plugin_uuid !== record.plugin_id) { cache?.delete(installId); return null; }
  try {
    if (pluginManifestDigest(manifest) !== record.manifest_digest) { cache?.delete(installId); return null; }
  } catch {
    cache?.delete(installId);
    return null;
  }
  deepFreeze(manifest);
  if (!cache) {
    cache = new Map();
    installedManifestCache.set(db, cache);
  }
  cache.set(installId, { raw: row.manifest_json, digest: record.manifest_digest, pluginId: record.plugin_id, manifest });
  return manifest;
}

function readRecords(db: Pick<PluginRuntimeDatabase, "prepare">, table: string): PluginInstanceRecord[] {
  return db.prepare(`SELECT record_json FROM ${table} ORDER BY install_id`).all()
    .map(row => JSON.parse((row as { record_json: string }).record_json) as PluginInstanceRecord);
}

/** Appends only a trusted caller's SQLite attached schema name to a fixed table name. */
export function qualifyRuntimeTable(schema: string, table: string): string {
  if (!schema) return table;
  if (!/^[a-z][a-z0-9_]*$/u.test(schema)) throw pluginErrors.state_invalid("无效的运行库 schema");
  return `"${schema}".${table}`;
}

function cloneInstallRecord(record: PluginInstanceRecord): PluginInstanceRecord {
  return { ...record, grants: [...record.grants] };
}

/** Installation records owned by Plugin Runtime; no Goal/Artifact/Provider tables are read here. */
export class SqlitePluginRuntimeRepository implements PluginRuntimeRepository {
  /** Every action's availability reads its installation's record: the statements are prepared once, the row read live each time. */
  private byId?: ReturnType<PluginRuntimeDatabase["prepare"]>;
  private byPlugin?: ReturnType<PluginRuntimeDatabase["prepare"]>;
  private allRows?: ReturnType<PluginRuntimeDatabase["prepare"]>;
  private saveStmt?: ReturnType<PluginRuntimeDatabase["prepare"]>;
  private readonly parsed = new Map<string, { raw: string; record: PluginInstanceRecord }>();
  private readonly table: string;
  constructor(private readonly db: PluginRuntimeDatabase, schema = "") { this.table = qualifyRuntimeTable(schema, "plugin_runtime_installs"); }

  private decode(installId: string, raw: string): PluginInstanceRecord {
    const cached = this.parsed.get(installId);
    if (cached && cached.raw === raw) return cloneInstallRecord(cached.record);
    const record = JSON.parse(raw) as PluginInstanceRecord;
    this.parsed.set(installId, { raw, record });
    return cloneInstallRecord(record);
  }

  get(installId: string): PluginInstanceRecord | null {
    const row = (this.byId ??= this.db.prepare(`SELECT record_json FROM ${this.table} WHERE install_id = ?`)).get(installId) as { record_json: string } | undefined;
    if (!row) {
      this.parsed.delete(installId);
      return null;
    }
    return this.decode(installId, row.record_json);
  }

  list(pluginId?: string): PluginInstanceRecord[] {
    const rows = (pluginId !== undefined
      ? (this.byPlugin ??= this.db.prepare(`SELECT install_id, record_json FROM ${this.table} WHERE json_extract(record_json, '$.plugin_id') = ? ORDER BY install_id`)).all(pluginId)
      : (this.allRows ??= this.db.prepare(`SELECT install_id, record_json FROM ${this.table} ORDER BY install_id`)).all()) as Array<{ install_id: string; record_json: string }>;
    return rows.map(row => this.decode(row.install_id, row.record_json));
  }

  save(record: PluginInstanceRecord, manifest?: PluginManifest): void {
    const raw = JSON.stringify(record);
    const manifestJson = manifest ? JSON.stringify(manifest) : null;
    (this.saveStmt ??= this.db.prepare(`INSERT INTO ${this.table} (install_id, record_json, manifest_json) VALUES (?, ?, ?)
      ON CONFLICT (install_id) DO UPDATE SET record_json = excluded.record_json, manifest_json = COALESCE(excluded.manifest_json, ${this.table}.manifest_json)`))
      .run(record.install_id, raw, manifestJson);
    this.parsed.set(record.install_id, { raw, record: cloneInstallRecord(record) });
    advanceReadCheckGeneration();
  }
}
