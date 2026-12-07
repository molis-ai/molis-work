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

/**
 * Reads the persisted Manifest stored alongside an installation record when it still matches the record's UUID and manifest digest.
 * Replaces the retired release-artifact archive (`SLIM-14`) without keeping historical code bundles.
 */
export function readInstalledManifest(
  db: Pick<PluginRuntimeDatabase, "prepare">,
  record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest"> & { readonly install_id?: string },
): PluginManifest | null {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_installs'").get()) return null;
  const row = db.prepare("SELECT manifest_json FROM plugin_runtime_installs WHERE install_id = ?").get(record.install_id ?? record.plugin_id) as
    { manifest_json: string | null } | undefined;
  if (!row?.manifest_json) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(row.manifest_json); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const manifest = parsed as PluginManifest;
  if (manifest.plugin_uuid !== record.plugin_id) return null;
  try {
    return pluginManifestDigest(manifest) === record.manifest_digest ? manifest : null;
  } catch {
    return null;
  }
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

  list(): PluginInstanceRecord[] {
    const rows = (this.allRows ??= this.db.prepare(`SELECT install_id, record_json FROM ${this.table} ORDER BY install_id`)).all() as Array<{ install_id: string; record_json: string }>;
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
