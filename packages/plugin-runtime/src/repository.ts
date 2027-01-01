import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PartitionPluginDatabaseDeclaration,
  PluginInstanceRecord,
  PluginManifest,
  PluginRuntimeRepository,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { movedSchemaProblems, partitionSchemaProblems, refuseDeclarations, rollbackPreservingError } from "@molis-ai/molis-work-plugin-sdk";
import { advanceReadCheckGeneration } from "./action-scope.js";
import { deepFreeze, freezeManifestWithDigest, pluginManifestDigest } from "./lifecycle.js";
import { cloneRecord } from "./runtime-rules.js";

export interface PluginRuntimeDatabase {
  readonly isTransaction?: boolean;
  readonly inTransaction?: boolean;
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

/** Read one existing installation record by primary key without scanning the table. */
export function readPluginRuntimeRecord(db: Pick<PluginRuntimeDatabase, "prepare">, installId: string): PluginInstanceRecord | null {
  const row = db.prepare("SELECT record_json FROM plugin_runtime_installs WHERE install_id = ?").get(installId) as
    { record_json: string } | undefined;
  return row ? (JSON.parse(row.record_json) as PluginInstanceRecord) : null;
}

interface CachedInstalledManifest {
  readonly raw: string;
  readonly manifest: PluginManifest;
}

/**
 * Verified Manifests by their digest, for every connection of this process: a Home's table is read through many (a partition's readers open
 * one for each read), and what a digest was verified over is the same text through any of them. The least recently used go first.
 */
const installedManifestCache = new Map<string, CachedInstalledManifest>();
const INSTALLED_MANIFESTS_KEPT = 256;

/**
 * Reads the persisted Manifest stored alongside an installation record when it still matches the record's UUID and manifest digest.
 * Replaces the retired release-artifact archive (`SLIM-14`) without keeping historical code bundles.
 *
 * Always queries SQLite live so any tampering or update in `plugin_runtime_installs` takes effect immediately; only skips
 * repeated `JSON.parse` + SHA-256 verification when the live `manifest_json` text is the one this digest was verified over.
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
    // SQLite reports missing tables and other SQL errors alike. Only an absent install table means no manifest.
    if (error instanceof Error && "errcode" in error && error.errcode === 1
      && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'plugin_runtime_installs'").get()) return null;
    throw error;
  }
  if (!row?.manifest_json) return null;
  const cached = installedManifestCache.get(record.manifest_digest);
  if (cached && cached.raw === row.manifest_json && cached.manifest.plugin_uuid === record.plugin_id) {
    installedManifestCache.delete(record.manifest_digest);
    installedManifestCache.set(record.manifest_digest, cached);
    return cached.manifest;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(row.manifest_json); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const manifest = parsed as PluginManifest;
  if (manifest.plugin_uuid !== record.plugin_id) return null;
  try {
    if (pluginManifestDigest(manifest) !== record.manifest_digest) return null;
  } catch { return null; }
  // Frozen with the digest just computed from it, so every later identity check of this object reads it instead of serializing it again.
  freezeManifestWithDigest(manifest, record.manifest_digest);
  deepFreeze(manifest);
  installedManifestCache.set(record.manifest_digest, { raw: row.manifest_json, manifest });
  if (installedManifestCache.size > INSTALLED_MANIFESTS_KEPT) installedManifestCache.delete(installedManifestCache.keys().next().value!);
  return manifest;
}

function readRecords(db: Pick<PluginRuntimeDatabase, "prepare">, table: string): PluginInstanceRecord[] {
  return db.prepare(`SELECT record_json FROM ${table} ORDER BY install_id`).all()
    .map(row => JSON.parse((row as { record_json: string }).record_json) as PluginInstanceRecord);
}

/** Runs `run` in a savepoint of its own: kept as a whole, or undone as a whole when it throws. */
export function withSavepoint<T>(db: Pick<PluginRuntimeDatabase, "exec">, name: string, run: () => T): T {
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = run();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    rollbackPreservingError(error, () => db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`));
    throw error;
  }
}

/** Appends only a trusted caller's SQLite attached schema name to a fixed table name. */
export function qualifyRuntimeTable(schema: string, table: string): string {
  if (!schema) return table;
  if (!/^[a-z][a-z0-9_]*$/u.test(schema)) throw pluginErrors.state_invalid("Invalid runtime database schema name", { key: "common.error.invalid" });
  return `"${schema}".${table}`;
}

interface InstallRow { readonly raw: string; decoded?: PluginInstanceRecord }
type InstallRows = Map<string, InstallRow>;

function decode(row: InstallRow): PluginInstanceRecord {
  return row.decoded ??= deepFreeze(JSON.parse(row.raw) as PluginInstanceRecord);
}

/**
 * Installation records owned by Plugin Runtime; no Goal/Artifact/Provider tables are read here. Only a weak reference can be kept
 * to a prepared statement: it holds its connection, and a repository is cached per connection.
 */
export class SqlitePluginRuntimeRepository implements PluginRuntimeRepository {
  private readonly table: string;
  private readonly version: string;
  private lookup?: WeakRef<ReturnType<PluginRuntimeDatabase["prepare"]>>;
  private versionLookup?: WeakRef<ReturnType<PluginRuntimeDatabase["prepare"]>>;
  private changesLookup?: WeakRef<ReturnType<PluginRuntimeDatabase["prepare"]>>;
  private snapshot?: { version: number; changes: number; records: InstallRows };
  private readonly rows = new Map<string, { version: number; changes: number; row: InstallRow | null }>();

  constructor(private readonly db: PluginRuntimeDatabase, schema = "") {
    this.table = qualifyRuntimeTable(schema, "plugin_runtime_installs");
    this.version = `PRAGMA ${qualifyRuntimeTable(schema, "data_version")}`;
  }

  private stamp(): { version: number; changes: number; committed: boolean } {
    // data_version sees other connections' commits, total_changes sees our own writes. Neither
    // moves on ROLLBACK, so never publish a transaction's view (including a nested savepoint).
    let versionQuery = this.versionLookup?.deref();
    if (!versionQuery) {
      versionQuery = this.db.prepare(this.version);
      this.versionLookup = new WeakRef(versionQuery);
    }
    let changesQuery = this.changesLookup?.deref();
    if (!changesQuery) {
      changesQuery = this.db.prepare("SELECT total_changes() AS writes");
      this.changesLookup = new WeakRef(changesQuery);
    }
    const version = (versionQuery.get() as { data_version: number }).data_version;
    const changes = (changesQuery.get() as { writes: number }).writes;
    const committed = (this.db.isTransaction ?? this.db.inTransaction) === false;
    return { version, changes, committed };
  }

  private records(stamp = this.stamp()): InstallRows {
    if (stamp.committed && this.snapshot?.version === stamp.version && this.snapshot.changes === stamp.changes) return this.snapshot.records;
    const rows = this.db.prepare(`SELECT install_id, record_json FROM ${this.table} ORDER BY install_id`).all() as Array<{ install_id: string; record_json: string }>;
    const records: InstallRows = new Map();
    // A commit can belong to another table. Only identical bytes describe the same frozen record.
    for (const { install_id, record_json } of rows) {
      const prior = this.snapshot?.records.get(install_id) ?? this.rows.get(install_id)?.row ?? undefined;
      records.set(install_id, prior?.raw === record_json ? prior : { raw: record_json });
    }
    if (stamp.committed) {
      this.snapshot = { version: stamp.version, changes: stamp.changes, records };
      this.rows.clear();
    }
    return records;
  }

  get(installId: string): PluginInstanceRecord | null {
    const stamp = this.stamp();
    if (stamp.committed) {
      if (this.snapshot?.version === stamp.version && this.snapshot.changes === stamp.changes) {
        const known = this.snapshot.records.get(installId);
        return known ? decode(known) : null;
      }
      const cached = this.rows.get(installId);
      if (cached && cached.version === stamp.version && cached.changes === stamp.changes) {
        return cached.row ? decode(cached.row) : null;
      }
    }
    // Single-row lookup when the directory snapshot is stale or inside a transaction, keeping unrelated writes cheap.
    let query = this.lookup?.deref();
    if (!query) {
      query = this.db.prepare(`SELECT record_json FROM ${this.table} WHERE install_id = ?`);
      this.lookup = new WeakRef(query);
    }
    const result = query.get(installId) as { record_json: string } | undefined;
    const prior = this.snapshot?.records.get(installId) ?? this.rows.get(installId)?.row ?? undefined;
    const row = result ? (prior?.raw === result.record_json ? prior : { raw: result.record_json }) : null;
    if (stamp.committed) this.rows.set(installId, { version: stamp.version, changes: stamp.changes, row });
    return row ? decode(row) : null;
  }

  list(pluginId?: string): PluginInstanceRecord[] {
    if (pluginId !== undefined) {
      const query = this.db.prepare(`SELECT record_json FROM ${this.table} WHERE json_extract(record_json, '$.plugin_id') = ? ORDER BY install_id`);
      return query.all(pluginId).map(row => deepFreeze(JSON.parse((row as { record_json: string }).record_json) as PluginInstanceRecord));
    }
    return Array.from(this.records().values(), decode);
  }

  save(record: PluginInstanceRecord, manifest?: PluginManifest): void {
    const raw = JSON.stringify(record);
    const manifestJson = manifest ? JSON.stringify(manifest) : null;
    this.db.prepare(`INSERT INTO ${this.table} (install_id, record_json, manifest_json) VALUES (?, ?, ?)
      ON CONFLICT (install_id) DO UPDATE SET record_json = excluded.record_json, manifest_json = COALESCE(excluded.manifest_json, ${this.table}.manifest_json)
      WHERE record_json != excluded.record_json OR (excluded.manifest_json IS NOT NULL AND manifest_json IS NOT excluded.manifest_json)`)
      .run(record.install_id, raw, manifestJson);
    advanceReadCheckGeneration();
  }
}

// ── In-memory runtime repository (formerly memory-repository.ts) ───────────

export class MemoryPluginRuntimeRepository implements PluginRuntimeRepository {
  private readonly records = new Map<string, PluginInstanceRecord>();
  private readonly manifests = new Map<string, PluginManifest>();

  get(installId: string): PluginInstanceRecord | null {
    const record = this.records.get(installId);
    return record ? cloneRecord(record) : null;
  }

  list(pluginId?: string): PluginInstanceRecord[] {
    return [...this.records.values()]
      .filter(record => pluginId === undefined || record.plugin_id === pluginId)
      .map(cloneRecord)
      .sort((left, right) => compareCodeUnits(left.installed_at, right.installed_at)
        || compareCodeUnits(left.install_id, right.install_id));
  }

  save(record: PluginInstanceRecord, manifest?: PluginManifest): void {
    this.records.set(record.install_id, cloneRecord(record));
    if (manifest) this.manifests.set(record.install_id, structuredClone(manifest));
  }
}

// ── Plugin Home SQLite schema checks (formerly project-database.ts) ────────

/** The SQLite version the Host's runtime payload and authorizer boundaries are verified against (matches `.nvmrc` Node 24.15.0). */
export const PLUGIN_STATEMENT_SQLITE_VERSION = "3.51.3";

export const pluginProjectDatabaseErrors = defineErrorCodes("plugin.project_database", {
  declaration_invalid: "invalid",
});

/** One entry of a database's schema table, as storage's `listSqliteObjects` gives it. */
export interface PluginSchemaObject { readonly type: string; readonly name: string; readonly table: string; readonly automatic: boolean }
/** The structure of a database's tables, as storage's `describeSqliteSchema` gives it; compared whole, read here only for foreign keys. */
export interface PluginSchemaShape {
  readonly tables: Readonly<Record<string, { readonly columns: ReadonlyArray<{ readonly name: string; readonly type: string; readonly pk: number }>;
    readonly foreign_keys: ReadonlyArray<{ readonly table: string; readonly to: string | null }>; readonly indexes: ReadonlyArray<{ readonly unique: boolean; readonly columns: readonly string[]; readonly where: string | null }> }>>;
}
/** What the Host lends: an empty in-memory database to try a declaration on (closed after), and storage's two descriptions. */
export interface PluginProjectSchemaInspector {
  scratch(): PluginRuntimeDatabase & { close(): void };
  objects(db: PluginRuntimeDatabase): readonly PluginSchemaObject[];
  shape(db: PluginRuntimeDatabase): PluginSchemaShape;
}

export interface PluginProjectDatabaseRecord {
  readonly plugin_id: string;
  readonly version: number;
  /** The tables and indexes the declaration made, by name; SQLite's own indexes for keys are not listed. */
  readonly objects: readonly string[];
  readonly created_at: string;
}

/** What a declaration makes, tried on an empty database: its tables, its objects by name, and their shape. */
interface DeclaredSchema { readonly tables: readonly string[]; readonly objects: readonly string[]; readonly shape: PluginSchemaShape["tables"] }

const invalid = (message: string) => pluginProjectDatabaseErrors.declaration_invalid(message, { key: "common.error.invalid" });
/** SQLite folds only ASCII letters when it compares names. */
const fold = (name: string) => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());

/** Pure, bounded lexical validation via shared SDK SSOT. The package reader uses this without executing any SQLite. */
export function assertPluginHomeSchema(schema: string): void {
  const problems = partitionSchemaProblems("databases.partition", schema);
  if (problems.length > 0) throw invalid("Partition schema failed declaration checks");
}

/** Validates a plugin library schema on an empty scratch database, and the steps its rows take (`moved`) against it. */
export function inspectPluginHomeSchema(declaration: PartitionPluginDatabaseDeclaration, inspector: PluginProjectSchemaInspector): DeclaredSchema {
  assertPluginHomeSchema(declaration.schema);
  const inspected = inspectSchema(declaration.schema, inspector), problems = movedSchemaProblems(declaration.moved, inspected.shape);
  if (problems.length > 0) refuseDeclarations(problems);
  return inspected;
}

function inspectSchema(schema: string, inspector: PluginProjectSchemaInspector): DeclaredSchema {
  const scratch = inspector.scratch();
  let objects: readonly PluginSchemaObject[], shape: PluginSchemaShape;
  try {
    try { scratch.exec(schema); } catch { throw invalid("Plugin schema failed on an empty database"); }
    objects = inspector.objects(scratch);
    shape = inspector.shape(scratch);
  } finally { scratch.close(); }
  for (const object of objects) {
    if (object.type !== "table" && object.type !== "index") throw invalid(`Plugin schema contains unsupported object type ${object.type}`);
    if (fold(object.name) === "sqlite_sequence") throw invalid("Plugin schema must not use AUTOINCREMENT");
    if (!object.automatic && fold(object.name).startsWith("sqlite_")) throw invalid("Plugin schema uses a reserved sqlite_ name");
  }
  const tables = objects.filter(object => object.type === "table").map(object => object.name);
  const own = new Set(tables.map(fold));
  for (const described of Object.values(shape.tables)) {
    for (const key of described.foreign_keys) {
      if (!own.has(fold(key.table))) {
        throw invalid("Foreign key references a table outside the plugin schema");
      }
    }
  }
  return { tables, objects: objects.filter(object => !object.automatic).map(object => object.name).sort(), shape: shape.tables };
}
