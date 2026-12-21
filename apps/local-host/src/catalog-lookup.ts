import fs, { existsSync, lstatSync, renameSync } from "node:fs";
import path, { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectCatalogErrors } from "@molis-ai/molis-work-contracts/modules/projects";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { listCatalogWorkspaceRoots, listProjectRoots, projectDatabasePath, projectDirectoryPath, stagedProjectDirectoryPath } from "@molis-ai/molis-work-module-projects";
import { openSqliteConnection, readSqliteStore, rollbackPreservingError, sqliteErrorName, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { homeTablesKey } from "./home-tables.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export const CATALOG_SCHEMA_VERSION = 1;
export const CATALOG_OWNER = "molis-work-project-catalog-v1";

export function isOwnedCatalogOwner(owner: string | null | undefined): boolean {
  return owner === CATALOG_OWNER;
}

/**
 * The project catalog's own error codes, every one `catalog.<reason>`. The kind is the sort of failure, and every edge turns it into the
 * status (SDK `actionHttpStatus`), so the catalog keeps no status table of its own: what is not there is `not_found`, a terminal that is
 * still running is a `conflict` the person can resolve, and everything else is the caller's mistake (`invalid`), as the class this
 * replaced answered at every edge.
 */
const hostCatalogErrors = defineErrorCodes("catalog", {
  project_recovery_unsupported_schema: "invalid",
  unknown_database: "invalid",
  database_invalid: "invalid",
  delete_confirmation_required: "invalid",
  project_terminal_live: "conflict",
  project_task_live: "conflict",
  deletion_idempotency_conflict: "invalid",
  sync_catalog_unavailable: "unavailable",
  sync_enablement_unavailable: "unavailable",
  personal_deletion_unavailable: "unavailable",
});
export const catalogErrors = {
  ...hostCatalogErrors,
  invalid_name: projectCatalogErrors.invalid_name,
  project_not_found: projectCatalogErrors.project_not_found,
  plugin_not_found: projectCatalogErrors.plugin_not_found,
  project_storage_invalid: projectCatalogErrors.project_storage_invalid,
  personal_space: projectCatalogErrors.personal_space,
};

export interface CreateMolisWorkProjectInput {
  /** Stable Host-owned identity for recoverable creation. */
  project_id?: string;
  display_name: string;
  actor_id: string;
}

/**
 * A project looked up by id where "no such project" is an answer (a title, an existence check, a brief), not a failure. Only
 * the catalog's own `catalog.project_not_found` reads as absent. Any other error (the catalog cannot be opened or read) is
 * written to the Host log here, once at its source, and goes to the caller, whose edge answers it as its usual 500: a broken
 * catalog is not shown as a project that was deleted (W5-13).
 */
export function projectOrNull<T>(catalog: { getProject(projectId: string): T }, projectId: string): T | null {
  try { return catalog.getProject(projectId); }
  catch (error) {
    if ((error as { code?: unknown } | null)?.code === "catalog.project_not_found") return null;
    hostLog.error("projects", "catalog_lookup_failed", error);
    throw error;
  }
}

export type CatalogCommit = <T>(operation: () => T, beforeAcquire?: () => Promise<void>) => Promise<T>;

/** Wait only for an unstarted transaction. The synchronous commit body is called exactly once. */
export function createCatalogCommit(db: SqliteDatabase, validate: () => void): CatalogCommit {
  let tail = Promise.resolve();
  return (operation, beforeAcquire) => {
    const task = tail.then(async () => {
      const timeout = Number(db.pragma("busy_timeout", { simple: true }));
      const deadline = performance.now() + timeout;
      for (;;) {
        await beforeAcquire?.();
        try {
          // The immediate acquisition must return to the event loop if busy. Restore the connection's normal
          // timeout before yielding or running any business statement; total acquisition patience is unchanged.
          db.pragma("busy_timeout = 0");
          db.exec("BEGIN IMMEDIATE");
          break;
        } catch (error) {
          if (sqliteErrorName(error) !== "SQLITE_BUSY" || performance.now() >= deadline) throw error;
        } finally { db.pragma(`busy_timeout = ${timeout}`); }
        await delay(Math.min(10, Math.max(1, deadline - performance.now())));
      }
      try {
        validate();
        const result = operation();
        if (result instanceof Promise) throw new TypeError("Catalog commit requires a synchronous owner operation");
        db.exec("COMMIT");
        return result;
      } catch (error) { rollbackPreservingError(error, () => db.exec("ROLLBACK")); throw error; }
    });
    tail = task.then(() => undefined, () => undefined);
    return task;
  };
}

/**
 * The linked workspace folders a Home's project catalog lists, per partition and workspace. A leaf module: the extension-host launcher
 * reads it while sandboxing a worker, and must not pull in the permission host (that import closes a cycle back to the integration registry).
 */
export function catalogWorkspaceRoots(home: string): (partitionId?: string, workspaceId?: string) => readonly string[] {
  const catalogPath = join(home, "projects", "catalog.db");
  // The catalog names a project's own output folder under the Home in the disk's letter case (`project-catalog.ts`), and the permission
  // service takes a root only as its own real path (`C-03`): another spelling of the Home must not turn that folder into a refused root.
  const outputsDirectory = join(homeTablesKey(home), "outputs");
  return (partitionId, workspaceId) => {
    if (!existsSync(catalogPath)) return [];
    try {
      return readSqliteStore(catalogPath, db => listCatalogWorkspaceRoots(db, outputsDirectory, partitionId, workspaceId));
    } catch (error) {
      if (partitionId === undefined) throw error;
      return [];
    }
  };
}

export interface LocalProjectStoragePreparation {
  databasePath: string;
  status: "prepared" | "missing";
}

/**
 * The database path a management entry (the CLI, the management MCP) was told to use, or undefined when it was told none:
 * absent, not text, or blank. There is no default. A path guessed from the working directory leaves a stray library
 * wherever the command happens to run.
 */
export function namedDatabasePath(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** Prepare a local storage location without opening a runtime or creating a database. */
export function prepareLocalProjectStorage(
  location: string,
  mode: "create" | "existing",
): LocalProjectStoragePreparation {
  const databasePath = path.resolve(location);
  if (mode === "create") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    return { databasePath, status: "prepared" };
  }
  return { databasePath, status: fs.existsSync(databasePath) ? "prepared" : "missing" };
}

function requireProjectLibrary(projects: string, id: string, directory: string): void {
  const library = join(directory, basename(projectDatabasePath(projects, id)));
  if (!lstatSync(directory).isDirectory() || !lstatSync(library).isFile()) {
    throw catalogErrors.project_storage_invalid("Expected a local directory and regular database file", { key: "common.error.invalid" });
  }
  const db = openSqliteConnection(library, { readonly: true });
  try {
    const roots = listProjectRoots(db);
    if (roots.length !== 1 || roots[0]!.project_id !== id) throw catalogErrors.project_storage_invalid("Staged database belongs to another project", { key: "common.error.invalid" });
  } finally { db.close(); }
}

/** Called under the catalog writer before recording the deletion. The receipt names the stage before anything moves, so a stage
 * with no receipt is never this deletion's: it is left where it is. */
export function planProjectStage(projects: string, id: string): string {
  requireProjectLibrary(projects, id, projectDirectoryPath(projects, id));
  return stagedProjectDirectoryPath(projects, id, randomUUID());
}

/** A process exit after rename leaves the verified stage in place for the next sweep. */
export function stageProjectDirectory(projects: string, id: string, stage: string): void {
  const source = projectDirectoryPath(projects, id);
  if (lstatSync(stage, { throwIfNoEntry: false })) {
    if (lstatSync(source, { throwIfNoEntry: false })) throw catalogErrors.project_storage_invalid("Both original and staged directories exist", { key: "workbench.project.error.both-kept" });
    requireProjectLibrary(projects, id, stage);
    return;
  }
  requireProjectLibrary(projects, id, source);
  renameSync(source, stage);
}

type SyncCatalog = Parameters<Parameters<LocalWebCatalogRunner>[1]>[0];

/** Membership and recycle decisions are reusable only at the exact same committed catalog stamp. */
export function cachedSyncCatalog<T>(read: (catalog: SyncCatalog) => T): (catalog: SyncCatalog) => T {
  const cache = new WeakMap<SyncCatalog, { stamp: string; value: T }>();
  return (catalog: SyncCatalog): T => {
    const stamp = catalog.catalogDataStamp?.() ?? null;
    const prior = cache.get(catalog);
    if (stamp !== null && prior?.stamp === stamp) return prior.value;
    const value = read(catalog);
    if (stamp !== null && stamp === catalog.catalogDataStamp()) cache.set(catalog, { stamp, value });
    return value;
  };
}

export const projectSyncCatalog = cachedSyncCatalog(catalog => [
  ...catalog.listPartitions().map(p => ({ project_id: p.project_id, display_name: p.display_name, database_path: p.database_path, recycled: false })),
  ...catalog.recycle.list().map(p => ({ project_id: p.project_id, display_name: p.display_name, database_path: p.database_path, recycled: true })),
]);

export const projectSyncMap = cachedSyncCatalog(catalog => new Map(projectSyncCatalog(catalog).map(row => [row.project_id, row])));

/** Tenant guidance follows ordinary project partitions, including dormant claims needed for lifecycle admission. */
export const teamProjectSyncMap = cachedSyncCatalog(catalog => {
  const active = new Set(catalog.listPartitions().filter(row => row.data_class === "user").map(row => row.project_id));
  return new Map(
    projectSyncCatalog(catalog)
      .filter(row => row.project_id !== PERSONAL_SPACE_PROJECT_ID && (row.recycled || active.has(row.project_id)))
      .map(row => [row.project_id, row]),
  );
});
