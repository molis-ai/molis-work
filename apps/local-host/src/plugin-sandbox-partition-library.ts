import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { PartitionPluginDatabaseDeclaration, PluginProjectStatements } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertPluginHomeSchema, upgradePluginHomeLibrary, type PluginInstance, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { applySqliteBaseline, bindDatabaseSpace, ensureStorageSpace, openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { partitionLibraryPath, type PartitionPluginScope } from "./partition-plugin-assembly.js";
import { pluginLibraryUpgradeInspector } from "./plugin-library-inspection.js";
import { isolatedProjectStatements } from "./plugin-project-isolation.js";
import { ProjectStatementProcess, type StatementLimits } from "./project-statement-process.js";

/**
 * A signed sandboxed package's own library in the partition it runs in (`databases.partition`, `sdk.database`, batch 109-3): the same file a
 * built-in per-partition plugin opens, `<partition root>/libraries/<store>.db`, derived from the partition the platform runs in and never from
 * the package (S-partition-isolation). What differs is who runs its SQL: the package's schema, its declared upgrade steps and every statement
 * after run in a process of their own that the Host kills when one runs too long or takes too much memory (`ProjectStatementProcess`, S-59),
 * with the checks of the Host's own client (`isolatedProjectStatements`). The Host makes the directory and then holds no connection to the file.
 *
 * Each partition's library is brought to the installation's version the first time that partition's instance opens it after an upgrade, by the
 * package's own declared steps (the platform's `upgradePluginHomeLibrary`, all or nothing); a library that cannot be brought there stays as it
 * was and the package does not start in that partition.
 */
export async function openSandboxPartitionLibrary(scope: PartitionPluginScope, home: string, declaration: PartitionPluginDatabaseDeclaration,
  authorize: (permission: string) => void, instance: PluginInstance, limits: Partial<StatementLimits> = {}): Promise<{ statements: PluginProjectStatements; close(): void; exited(): Promise<void> }> {
  assertPluginHomeSchema(declaration.schema);
  authorize("storage:private");
  const file = scope.libraryPath(declaration.store_name);
  // Checked before the directory is made (a link swapped in must not have it made elsewhere) and again after.
  scope.assertOwnPath(dirname(file));
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  scope.assertOwnPath(file);
  const preparation = new ProjectStatementProcess(file, null, limits);
  try {
    const result = await preparation.prepareHome({ op: "initialize-partition-library", home: realpathSync(home), path: file, plugin_id: scope.plugin_id, declaration });
    if (!result.ok) throw result.error;
  } finally { preparation.dispose(); }
  authorize("storage:private");
  scope.assertOwnPath(file);
  let closed = false;
  const processes = new ProjectStatementProcess(file, null, limits);
  return { statements: isolatedProjectStatements(processes, declaration, authorize, instance, () => closed),
    close() { closed = true; processes.dispose(); }, exited: () => processes.exited() };
}

/**
 * SQL Worker only (`initialize-partition-library`): creates the package's library from its schema, or brings an existing one from the version
 * it is at to the declared one through the package's own steps, then checks the result against the declaration and binds it to the Home's
 * storage space. The path is the Host's, derived from the partition root; the worker checks again that it names the declared store.
 */
export function initializeSandboxPartitionLibrary(home: string, path: string, pluginId: string, declaration: PartitionPluginDatabaseDeclaration): void {
  if (basename(path) !== `${declaration.store_name}.db` || basename(dirname(path)) !== "libraries") throw new Error("分区独立库的位置不是平台派生的那一个");
  assertPluginHomeSchema(declaration.schema);
  const db = openHomeSqliteFile(path);
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    const found = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (found > 0 && found < declaration.version) {
      upgradePluginHomeLibrary(db as unknown as PluginRuntimeDatabase, { plugin_id: pluginId, declaration, schema: declaration.schema }, pluginLibraryUpgradeInspector, {
        path: `libraries/${basename(path)}`,
      });
    }
    applySqliteBaseline(db, path, declaration);
    bindDatabaseSpace(db, ensureStorageSpace(home));
    db.exec("PRAGMA journal_mode = WAL");
    try { chmodSync(path, 0o600); } catch { /* Mode is best-effort on this volume. */ }
  } finally { db.close(); }
}

/**
 * An uninstall that does not keep the data (batch 109-3): the installation is one row of the Home's install table whichever partitions ran it,
 * so its library goes from every partition that has one, with its WAL side files. A partition root, or its `libraries` folder, that is a link is
 * not the Host's to empty, and is left as it is. The store name is the one the verified Manifest declared, never the package's say-so at the time.
 */
export function discardSandboxPartitionLibraries(home: string, storeName: string): void {
  for (const root of partitionRootsOnDisk(realpathSync(home))) {
    const libraries = join(root, "libraries");
    try { if (lstatSync(root).isSymbolicLink() || lstatSync(libraries).isSymbolicLink()) continue; } catch { continue; }
    const file = partitionLibraryPath(root, storeName);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  }
}
