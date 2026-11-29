import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pluginErrors, type PartitionPluginDatabaseDeclaration, type PluginProjectStatements } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertPluginHomeSchema, upgradePluginHomeLibrary, type PluginInstance, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { applySqliteBaseline, backupSnapshotSqlite, bindDatabaseSpace, ensureStorageSpace, openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { partitionLibraryPath, type PartitionPluginScope } from "./partition-plugin-assembly.js";
import { partitionLibrariesOnDisk, partitionSwitchBefore, partitionSwitchWorkPrefix, recordPartitionSwitchPlan } from "./installed-library-switch-recovery.js";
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
 * Each partition's library is brought to a new version when the person confirms the version switch, in every partition that has one at once
 * (`upgradeSandboxPartitionLibraries`, ruling (a)), by the package's own declared steps; a library found at an older version later is refused
 * and the package does not start in that partition.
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
export function initializeSandboxPartitionLibrary(home: string, path: string, pluginId: string, declaration: PartitionPluginDatabaseDeclaration, upgrade = false): void {
  if (basename(path) !== `${declaration.store_name}.db` || basename(dirname(path)) !== "libraries") throw new Error("分区独立库的位置不是平台派生的那一个");
  assertPluginHomeSchema(declaration.schema);
  const db = openHomeSqliteFile(path);
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    const found = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    // Only a confirmed version switch moves a library (ruling (a), batch 109-3): a partition opened later never upgrades it on the way.
    if (found > 0 && found < declaration.version && !upgrade) throw pluginErrors.upgrade_validation_failed("这个空间里的插件库还没有升级到这个版本");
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

/** Runs the package's schema and declared upgrade steps on one library file, in a process the Host can kill (S-59). */
async function upgradeLibraryFile(home: string, file: string, pluginId: string, declaration: PartitionPluginDatabaseDeclaration, limits: Partial<StatementLimits>): Promise<void> {
  const process = new ProjectStatementProcess(file, null, limits);
  try {
    const result = await process.prepareHome({ op: "initialize-partition-library", home: realpathSync(home), path: file, plugin_id: pluginId, declaration, upgrade: true });
    if (!result.ok) throw result.error;
  } finally { process.dispose(); }
}

/**
 * A confirmed version switch of a signed package whose partition library changes version (ruling (a), batch 109-3): every partition on disk
 * that has the package's library is brought to the new version now, never lazily on a later open. First each library is copied and the
 * package's declared steps are run on the copy and checked against the new declaration; one that does not pass refuses the switch with
 * nothing changed. Then each library is upgraded in place, its copy from before kept; one that fails then puts every library back as it
 * was and refuses the switch. The caller calls `restore()` when the switch does not finish after this, and `close()` either way. Before the
 * first library changes in place the plan names them and the edition `commit` writes, so a Host that goes away before the switch settles
 * has them put back at its next start unless the Home row names that edition (`recoverInterruptedLibrarySwitches`, user decision 2026-11-28).
 */
export async function upgradeSandboxPartitionLibraries(home: string, pluginId: string, next: PartitionPluginDatabaseDeclaration,
  commit: { readonly install_id: string; readonly manifest_digest: string }, limits: Partial<StatementLimits> = {}): Promise<{ restore(): Promise<void>; close(): void }> {
  assertPluginHomeSchema(next.schema);
  const live = partitionLibrariesOnDisk(home, next.store_name);
  const work = mkdtempSync(partitionSwitchWorkPrefix(home));
  const close = () => rmSync(work, { recursive: true, force: true });
  const before = live.map((_file, index) => partitionSwitchBefore(work, index));
  const restoreUpTo = async (count: number) => {
    const failures: unknown[] = [];
    for (let index = 0; index < count; index += 1) {
      try { await backupSnapshotSqlite(before[index]!, live[index]!, { online: true }); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "插件库没能全部恢复");
  };
  try {
    for (const [index, file] of live.entries()) {
      const copy = join(work, String(index), "libraries", `${next.store_name}.db`);
      mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
      await backupSnapshotSqlite(file, before[index]!, { online: true });
      await backupSnapshotSqlite(file, copy, { online: true });
      try { await upgradeLibraryFile(home, copy, pluginId, next, limits); }
      catch (error) { throw pluginErrors.upgrade_validation_failed("有一个空间里的插件库没法升级到新版本，没有切换", { cause_code: (error as { code?: unknown })?.code ?? null }); }
    }
    recordPartitionSwitchPlan(work, { install_id: commit.install_id, store_name: next.store_name, manifest_digest: commit.manifest_digest, libraries: live });
    for (const [index, file] of live.entries()) {
      try { await upgradeLibraryFile(home, file, pluginId, next, limits); }
      catch (error) {
        await restoreUpTo(index + 1);
        throw pluginErrors.upgrade_validation_failed("有一个空间里的插件库没法升级到新版本，没有切换", { cause_code: (error as { code?: unknown })?.code ?? null });
      }
    }
  } catch (error) { close(); throw error; }
  return { restore: () => restoreUpTo(live.length), close };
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
