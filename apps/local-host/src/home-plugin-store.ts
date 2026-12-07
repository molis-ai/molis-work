import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { hostLog } from "./host-log.js";
import { isInstalledPackage } from "./installed-release.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL,
  PermissionConsentLedger, readPluginReleaseManifest, readPluginRuntimeRecords, SqlitePluginPrivateStorage, type PluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { createPermissionService, PERMISSIONS_HOME_TABLES, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { applySqliteBaseline, openHomeSqliteFile, openSqliteConnection, type SqliteDatabase, checkSqliteBaselineVersion, assertSqliteBaselineShape, withHeldHomeSqlite, withHomeDatabase, onHeldHomeSqliteReleased, readDatabaseSpace, readStorageSpace, homeSqlitePath, isSqliteSchemaStructureMismatch, isSqliteVersionRefusal, openBaselineHomeSqlite, openReadOnlyHomeSqlite, sqliteVersionRefusal,
  type SqliteBaseline, type HomeStoreDeclaration } from "@molis-ai/molis-work-storage";
import { activePermissionService } from "./permission-host.js";

const HOME_PLUGIN_RUNTIME_BASELINE: SqliteBaseline = {
  version: 1,
  schema: PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL + PLUGIN_RELEASE_ARTIFACTS_SCHEMA_SQL + PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL,
};

/**
 * The install table of a platform without a Home (a test's standalone library, a generated plugin's trial): the Home store's own baseline,
 * in a file of its own beside that library (in memory for an in-memory one), so its tables are made the one way every store's are and never
 * in the library itself, which has no install table (batch 109-3).
 */
export function openHomelessInstallStore(libraryFile: string | undefined): SqliteDatabase {
  const file = libraryFile && libraryFile !== ":memory:" ? `${libraryFile}-plugin-installs` : ":memory:";
  const db = openSqliteConnection(file);
  try {
    applySqliteBaseline(db, file, HOME_PLUGIN_RUNTIME_BASELINE);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// Only this store can identify its own refusals. A page must not mistake another database's version error or an arbitrary action failure for these.
const homeStoreRefusal = Symbol("Home plugin store refusal");
const refusedHomeStore = <T extends Error>(error: T): T => Object.assign(error, { [homeStoreRefusal]: true });
export const isHomePluginStoreRefusal = (error: unknown): error is ActionError =>
  error instanceof Error && Reflect.get(error, homeStoreRefusal) === true;
const invalidHomeStoreShape = () => refusedHomeStore(new ActionError("actions.execution_failed", "Home 插件运行库结构与当前基线不一致，请保留故障库并检查其来源"));
const foreignHomeStoreSpace = () => refusedHomeStore(new ActionError("actions.forbidden", "Home 插件运行库不属于当前空间"));
function assertHomeStoreShape(db: Parameters<typeof assertSqliteBaselineShape>[0], home: string, withSpace = readDatabaseSpace(db) !== null): void {
  try { assertSqliteBaselineShape(db, homeSqlitePath(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path),
    HOME_PLUGIN_RUNTIME_BASELINE, { home, mode: "exact", includeSpace: withSpace }); }
  catch (error) { if (isSqliteSchemaStructureMismatch(error)) throw invalidHomeStoreShape(); throw error; }
}

/** The storage baseline refuses a same-version changed structure before opening writable; this store names that refusal itself. */
function namedOpenRefusal(error: unknown): unknown {
  if (isSqliteSchemaStructureMismatch(error)) return invalidHomeStoreShape();
  if (isSqliteVersionRefusal(error)) return refusedHomeStore(error);
  if (error instanceof ActionError && error.code === "storage.space_ownership_mismatch") return foreignHomeStoreSpace();
  return error;
}

function openWritableHomePluginDatabase(home: string) {
  try { return openBaselineHomeSqlite(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path, HOME_PLUGIN_RUNTIME_BASELINE); }
  catch (error) { throw namedOpenRefusal(error); }
}

/** Refuse an existing damaged store (including extra retired tables on an unbound DB) read-only before writable open can touch WAL or space binding. */
function precheckExactHomePluginStore(home: string): void {
  const file = homeSqlitePath(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path);
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat || stat.size === 0) return;
  const closed = !["-wal", "-shm", "-journal"].some(suffix => existsSync(file + suffix));
  const uri = pathToFileURL(file); uri.searchParams.set("immutable", "1");
  let ro: ReturnType<typeof openHomeSqliteFile> | undefined;
  try {
    ro = openHomeSqliteFile(closed ? uri.href : file, { readOnly: true });
    if (!checkSqliteBaselineVersion(ro, file, HOME_PLUGIN_RUNTIME_BASELINE, home)) return;
    assertHomeStoreShape(ro, home);
  } catch (error) {
    if ((error as { errcode?: unknown }).errcode === 776) return;
    throw namedOpenRefusal(error);
  } finally {
    ro?.close();
  }
}

/** Validate the complete current structure before any repository constructor can create a missing table. */
export function openHomePluginStore(home: string) {
  precheckExactHomePluginStore(home);
  const db = openWritableHomePluginDatabase(home);
  try {
    assertHomeStoreShape(db, home);
    return { db, storage: new SqlitePluginPrivateStorage(db) };
  } catch (error) { db.close(); throw error; }
}

/** An absent store has no ledger yet. An existing store must already have the complete current baseline; never repair it here. */
export function openReadOnlyHomePluginStore(home: string) {
  const file = homeSqlitePath(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path);
  try { lstatSync(file); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  const db = openReadOnlyHomeSqlite(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path);
  try {
    db.exec("BEGIN");
    // A read-only open has no creation path: a store with no version is refused by its version, like any other (S-34).
    let current: boolean;
    try { current = checkSqliteBaselineVersion(db, file, HOME_PLUGIN_RUNTIME_BASELINE, home); }
    catch (error) { throw isSqliteVersionRefusal(error) ? refusedHomeStore(error) : error; }
    if (!current) throw refusedHomeStore(sqliteVersionRefusal(file, 0, HOME_PLUGIN_RUNTIME_BASELINE.version, home));
    const bound = readDatabaseSpace(db);
    if (bound && JSON.stringify(bound) !== JSON.stringify(readStorageSpace(home))) {
      throw foreignHomeStoreSpace();
    }
    assertHomeStoreShape(db, home, bound !== null);
    return db;
  } catch (error) { db.close(); throw error; }
}

type HomePluginDatabase = ReturnType<typeof openReadOnlyHomeSqlite>;
const readOnlyStorePreparers = new Map<string, (db: HomePluginDatabase) => void>();
function readOnlyStorePreparer(home: string): (db: HomePluginDatabase) => void {
  const resolved = path.resolve(home);
  let prepare = readOnlyStorePreparers.get(resolved);
  if (!prepare) {
    prepare = db => assertHomeStoreShape(db, resolved);
    readOnlyStorePreparers.set(resolved, prepare);
    while (readOnlyStorePreparers.size > 64) readOnlyStorePreparers.delete(readOnlyStorePreparers.keys().next().value!);
  }
  return prepare;
}

/**
 * Borrows the Home's held read-only connection to `plugin-runtime.db`, validated for version, exact current structure, and
 * space ownership (matching `openReadOnlyHomePluginStore`: missing files return `undefined`, existing 0-byte files are refused
 * as version 0, complete unbound stores are checked against the unbound baseline, and bound stores must match this Home's space).
 */
export function withReadOnlyHomePluginStore<T>(
  home: string,
  work: (db: HomePluginDatabase, stamp: string) => T,
): T | undefined {
  const file = homeSqlitePath(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      withHeldHomeSqlite(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path, HOME_PLUGIN_RUNTIME_BASELINE, () => undefined, { existingOnly: true, allowUnbound: true });
      return undefined;
    }
    throw error;
  }
  if (stat.size === 0) {
    withHeldHomeSqlite(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path, HOME_PLUGIN_RUNTIME_BASELINE, () => undefined, { existingOnly: true, allowUnbound: true });
    throw refusedHomeStore(sqliteVersionRefusal(file, 0, HOME_PLUGIN_RUNTIME_BASELINE.version, home));
  }
  let opened = false;
  try {
    return withHeldHomeSqlite(home, HOME_PLUGIN_RUNTIME_HOME_STORE.path, HOME_PLUGIN_RUNTIME_BASELINE, (db, stamp) => {
      opened = true;
      return work(db, stamp);
    }, { existingOnly: true, allowUnbound: true, prepare: readOnlyStorePreparer(home) });
  } catch (error) {
    throw opened ? error : namedOpenRefusal(error);
  }
}

/** The Home Runtime's store in the Home's store registry (W4-11). */
export const HOME_PLUGIN_RUNTIME_HOME_STORE: HomeStoreDeclaration = { path: "plugin-runtime", library: { baseline: HOME_PLUGIN_RUNTIME_BASELINE } };

export interface HomePluginInstallationManifest {
  readonly install_id: string;
  readonly state: PluginInstanceRecord["state"];
  readonly manifest: PluginManifest;
}

/**
 * Reads installed manifests from the release archive or the installation's approved package without starting plugins.
 * Falls back to `shippedManifest(pluginId)` for host-executed entries in the application registry.
 */
export function readHomePluginInstallations(
  home: string,
  shippedManifest?: (pluginId: string) => PluginManifest | undefined,
  selection: { availableOnly?: boolean; installId?: string; pluginId?: string } = {},
): HomePluginInstallationManifest[] {
  const packages = new PluginPackageStore(home);
  return withReadOnlyHomePluginStore(home, db =>
    readPluginRuntimeRecords(db).flatMap(record => {
      if (record.state === "uninstalled" || (selection.installId && record.install_id !== selection.installId)
        || (selection.pluginId && record.plugin_id !== selection.pluginId)) return [];
      if (selection.availableOnly && (record.state === "disabled" || record.state === "quarantined")) return [];
      try {
        const shipped = shippedManifest?.(record.plugin_id);
        const manifest = readPluginReleaseManifest(db, record)
          ?? (isInstalledPackage(record) ? packages.installedManifest(record) : undefined)
          ?? (!isInstalledPackage(record) ? shipped ?? null : null);
        return manifest ? [{ install_id: record.install_id, state: record.state, manifest }] : [];
      } catch (error) {
        if (!selection.availableOnly) throw error;
        hostLog.warn("plugins", "installation_manifest_unavailable", error, { install_id: record.install_id });
        return [];
      }
    })) ?? [];
}

const standaloneConsentServices = new Map<string, { readonly service: LocalPermissionService; readonly stop: () => void }>();

function consentHomeKey(home: string): string {
  const resolved = path.resolve(home);
  if (!existsSync(resolved)) return resolved;
  try { return realpathSync(resolved); } catch { return resolved; }
}

function resolveConsentPermissionService(home: string): LocalPermissionService {
  const key = consentHomeKey(home);
  const live = activePermissionService(home);
  if (live) {
    const stale = standaloneConsentServices.get(key);
    if (stale) { stale.stop(); standaloneConsentServices.delete(key); }
    return live;
  }
  const existing = standaloneConsentServices.get(key);
  if (existing) return existing.service;
  let stopInvalidation: (() => void) | undefined;
  const service = createPermissionService({
    database: work => withHomeDatabase(home, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined },
    invalidations: stale => {
      stopInvalidation = onHeldHomeSqliteReleased(covers => {
        if (!covers(home)) return;
        stale();
        const entry = standaloneConsentServices.get(key);
        if (entry?.service === service) {
          standaloneConsentServices.delete(key);
          entry.stop();
        }
      });
      return stopInvalidation;
    },
  });
  standaloneConsentServices.set(key, { service, stop: () => stopInvalidation?.() });
  while (standaloneConsentServices.size > 64) {
    const firstKey = standaloneConsentServices.keys().next().value!;
    const removed = standaloneConsentServices.get(firstKey);
    standaloneConsentServices.delete(firstKey);
    removed?.stop();
  }
  return service;
}

/**
 * The Home's consent ledger, converged onto `UnifiedPermissionService` (`permission_grants` in `home.db`, batch 113 P3b).
 * When a Host is active for this Home, uses its live `LocalPermissionService` directly so revocations immediately notify
 * `onRevoked` (`C-09`); when invoked standalone against a Home directory, reads and writes the same `permission_grants` table.
 */
export class HomeConsentLedger implements PluginConsentLedger {
  private readonly ledger: PermissionConsentLedger;
  constructor(private readonly home: string) {
    this.ledger = new PermissionConsentLedger(() => resolveConsentPermissionService(this.home));
  }
  record: PluginConsentLedger["record"] = entry => this.ledger.record(entry);
  consents: PluginConsentLedger["consents"] = pluginId => this.ledger.consents(pluginId);
  consent: PluginConsentLedger["consent"] = consentId => this.ledger.consent(consentId);
  revoke: PluginConsentLedger["revoke"] = (consentId, at) => this.ledger.revoke(consentId, at);
}
