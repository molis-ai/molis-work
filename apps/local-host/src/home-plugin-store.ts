import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { hostLog } from "./host-log.js";
import { isInstalledPackage } from "./installed-release.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PermissionConsentLedger,
  readInstalledManifest, readPluginRuntimeRecords, SqlitePluginPrivateStorage, type PluginConsentLedger,
} from "@molis-ai/molis-work-plugin-runtime";
import { createPermissionService, PERMISSIONS_HOME_TABLES, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import {
  applySqliteBaseline, homeSqlitePath, onHeldHomeSqliteReleased, openExistingHomeBlockDatabase, openHomeBlockDatabase,
  openSqliteConnection, withHeldHomeSqlite, withHomeDatabase, type HomeStoreDeclaration, type SqliteDatabase,
} from "@molis-ai/molis-work-storage";
import { activePermissionService } from "./permission-host.js";
import { HOME_PLUGIN_RUNTIME_BASELINE, HOME_PLUGIN_RUNTIME_HOME_TABLES } from "./home-table-schemas.js";

export { HOME_PLUGIN_RUNTIME_HOME_TABLES };

/**
 * The install table of a platform without a Home (a test's standalone library, a generated plugin's trial): in a file of its own
 * beside that library (in memory for an in-memory one), so it never mixes into the project library.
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

const homeStoreRefusal = Symbol("Home plugin store refusal");
const refusedHomeStore = <T extends Error>(error: T): T => Object.assign(error, { [homeStoreRefusal]: true });
export const isHomePluginStoreRefusal = (error: unknown): error is ActionError =>
  error instanceof Error && Reflect.get(error, homeStoreRefusal) === true;
const foreignHomeStoreSpace = () => refusedHomeStore(new ActionError("actions.forbidden", "Home 插件运行库不属于当前空间"));

function namedOpenRefusal(error: unknown): unknown {
  if ((error instanceof ActionError && error.code === "storage.space_ownership_mismatch")
    || (error instanceof Error && error.message === "SPACE_OWNERSHIP_MISMATCH")) {
    return foreignHomeStoreSpace();
  }
  return error;
}

const hasInstallsTable = (db: { prepare(sql: string): { get(): unknown } }): boolean =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_installs'").get());

/** Opens the Home's installation records table inside `home/home.db` (`SLIM-05`), preserving `C-11` space ownership. */
export function openHomePluginStore(home: string) {
  let db: ReturnType<typeof openHomeBlockDatabase>;
  try { db = openHomeBlockDatabase(home, HOME_PLUGIN_RUNTIME_HOME_TABLES); }
  catch (error) { throw namedOpenRefusal(error); }
  return { db, storage: new SqlitePluginPrivateStorage(db) };
}

/** An absent store or one that has not created `plugin_runtime_installs` yet returns `undefined`; `C-11` space mismatch is refused. */
export function openReadOnlyHomePluginStore(home: string) {
  let db: ReturnType<typeof openExistingHomeBlockDatabase>;
  try { db = openExistingHomeBlockDatabase(home, HOME_PLUGIN_RUNTIME_HOME_TABLES, { allowUnbound: true }); }
  catch (error) { throw namedOpenRefusal(error); }
  if (!db) return undefined;
  try {
    if (!hasInstallsTable(db)) { db.close(); return undefined; }
    return db;
  } catch (error) { db.close(); throw namedOpenRefusal(error); }
}

type HomePluginDatabase = NonNullable<ReturnType<typeof openExistingHomeBlockDatabase>>;

/** Borrows the Home's held read-only connection to `home/home.db` (`C-11` checked); returns `undefined` if absent or missing `plugin_runtime_installs`. */
export function withReadOnlyHomePluginStore<T>(
  home: string,
  work: (db: HomePluginDatabase, stamp: string) => T,
): T | undefined {
  const file = homeSqlitePath(home, HOME_PLUGIN_RUNTIME_HOME_TABLES.block);
  try { lstatSync(file); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      withHeldHomeSqlite(home, HOME_PLUGIN_RUNTIME_HOME_TABLES.block, HOME_PLUGIN_RUNTIME_BASELINE, () => undefined, { existingOnly: true, allowUnbound: true });
      return undefined;
    }
    throw error;
  }
  let opened = false;
  try {
    return withHeldHomeSqlite(home, HOME_PLUGIN_RUNTIME_HOME_TABLES.block, HOME_PLUGIN_RUNTIME_BASELINE, (db, stamp) => {
      if (!hasInstallsTable(db)) return undefined;
      opened = true;
      return work(db, stamp);
    }, { existingOnly: true, allowUnbound: true });
  } catch (error) {
    throw opened ? error : namedOpenRefusal(error);
  }
}

export const HOME_PLUGIN_RUNTIME_HOME_STORE: HomeStoreDeclaration = { path: "home", library: { baseline: HOME_PLUGIN_RUNTIME_BASELINE } };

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
        const manifest = readInstalledManifest(db, record)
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
