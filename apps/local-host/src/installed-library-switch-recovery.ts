import { copyFileSync, fsyncSync, lstatSync, openSync, closeSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, sep } from "node:path";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginProjectTablesVersion, SqlitePluginRuntimeRepository, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { atomicWriteFileSync, openSqliteConnection, syncPath } from "@molis-ai/molis-work-storage";
import { partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { openHomePluginStore, openReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { hostLog } from "./host-log.js";

/**
 * A signed package's version switch that moves a library outside the Home install table, interrupted by the Host going away (power lost, the
 * process killed) between changing the library and settling the Home row (user decision 2026-11-28, 断电恢复 → 自动恢复). The next start puts
 * it right before any partition or project opens, under the Home lock, and the installation keeps running the version it had:
 *
 * - A partition library switch (`upgradeSandboxPartitionLibraries`, ruling (a)) works in `<home>/.partition-library-upgrade-*`: each library's
 *   copy from before, and, once the libraries start to change in place, `plan.json` naming them and the edition the switch writes. A Home row
 *   that names that edition means the switch committed and only the leftover copy goes. Any other row means the libraries are ahead of it:
 *   each is put back from its copy from before. Without `plan.json` no library was changed yet.
 * - A project library switch (`upgrade-project-database`) writes the Home row at the Worker's commit gate, before the Worker commits. The
 *   Host keeps `<home>/.project-library-commit-*.json` (the row before and after) over that gap: a row still at the new edition whose project
 *   tables are not at the new version is put back.
 */
const PARTITION_PREFIX = ".partition-library-upgrade-";
const PROJECT_PREFIX = ".project-library-commit-";
const PLAN = "plan.json";
const VERSION = /* @version format.home.upgrade.installed_library_switch */ 1;

interface PartitionPlan {
  readonly schema_version: typeof VERSION;
  readonly install_id: string;
  readonly store_name: string;
  readonly manifest_digest: string;
  readonly libraries: readonly string[];
}

interface ProjectCommit {
  readonly schema_version: typeof VERSION;
  readonly path: string;
  readonly plugin_id: string;
  readonly declared: number;
  readonly previous: PluginInstanceRecord;
  readonly next: PluginInstanceRecord;
}

/** The package's library in every partition on disk that has one; a partition root or `libraries` folder that is a link is not the Host's. */
export function partitionLibrariesOnDisk(home: string, storeName: string): string[] {
  if (!/^[a-z][a-z0-9-]*$/u.test(storeName)) return [];
  return partitionRootsOnDisk(realpathSync(home)).flatMap(root => {
    const libraries = join(root, "libraries");
    try { if (lstatSync(root).isSymbolicLink() || lstatSync(libraries).isSymbolicLink()) return []; } catch { return []; }
    const file = join(libraries, `${storeName}.db`);
    try { return lstatSync(file).isFile() ? [file] : []; } catch { return []; }
  });
}

/** The partition switch's work directory under the Home, where its copies and plan are; the same prefix the start looks for. */
export function partitionSwitchWorkPrefix(home: string): string { return join(realpathSync(home), PARTITION_PREFIX); }

/** Written once every copy from before exists and before any library changes in place: from here a start that finds it puts them back. */
export function recordPartitionSwitchPlan(work: string, plan: Omit<PartitionPlan, "schema_version">): void {
  atomicWriteFileSync(join(work, PLAN), JSON.stringify({ schema_version: VERSION, ...plan }) + "\n", { mode: 0o600, durable: true });
}

/** The copy from before of the library at `index` in the plan. */
export function partitionSwitchBefore(work: string, index: number): string { return join(work, String(index), "before.db"); }

/** The record of the gap between the Home row and the project Worker's commit; the returned call removes it once the gap is settled. */
export function recordProjectLibraryCommit(home: string, commit: Omit<ProjectCommit, "schema_version">): () => void {
  const file = join(realpathSync(home), `${PROJECT_PREFIX}${randomUUID()}.json`);
  atomicWriteFileSync(file, JSON.stringify({ schema_version: VERSION, ...commit }) + "\n", { mode: 0o600, durable: true });
  return () => { rmSync(file, { force: true }); try { syncPath(dirname(file)); } catch { /* Removal is what counts; the directory sync is best-effort. */ } };
}

/** The version a project library's ledger records for one plugin's tables, read without a write lock; unreadable counts as unknown. */
export function projectTablesVersion(path: string, pluginId: string): number | undefined {
  try {
    const db = openSqliteConnection(path, { readonly: true, timeout: 1000 });
    try { return pluginProjectTablesVersion(db as unknown as PluginRuntimeDatabase, pluginId); } finally { db.close(); }
  } catch { return undefined; }
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; }
}

function validPlan(value: unknown): value is PartitionPlan {
  const plan = value as Partial<PartitionPlan> | undefined;
  return !!plan && plan.schema_version === VERSION && typeof plan.install_id === "string" && typeof plan.store_name === "string"
    && typeof plan.manifest_digest === "string" && Array.isArray(plan.libraries) && plan.libraries.every(path => typeof path === "string");
}

/** Puts one library back from its copy, whole: its WAL side files go first, since the WAL of the changed file must never replay over the copy. */
function putBack(before: string, live: string): void {
  const staged = `${live}.restore-${randomUUID()}`;
  copyFileSync(before, staged);
  const descriptor = openSync(staged, "r+");
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
  for (const suffix of ["-wal", "-shm", "-journal"]) rmSync(live + suffix, { force: true });
  renameSync(staged, live);
  syncPath(dirname(live));
}

function recoverPartitionSwitch(home: string, work: string): void {
  const plan = readJson(join(work, PLAN));
  if (plan === undefined) { rmSync(work, { recursive: true, force: true }); return; }
  if (!validPlan(plan)) throw new Error("分区插件库切换的记录无法核对");
  const runtime = openReadOnlyHomePluginStore(home);
  let row: PluginInstanceRecord | null = null;
  try { row = runtime ? new SqlitePluginRuntimeRepository(runtime).get(plan.install_id) : null; } finally { runtime?.close(); }
  if (row?.manifest_digest !== plan.manifest_digest) {
    // Only the Host's own libraries, where the partitions on disk still have them, are written; a path that is not one of those is left alone.
    const live = new Set(partitionLibrariesOnDisk(home, plan.store_name));
    for (const [index, file] of plan.libraries.entries()) {
      const before = partitionSwitchBefore(work, index);
      if (live.has(file) && lstatSync(before, { throwIfNoEntry: false })?.isFile()) putBack(before, file);
    }
    hostLog.warn("host", "partition_library_switch_restored", undefined, { libraries: plan.libraries.length });
  }
  rmSync(work, { recursive: true, force: true });
}

function recoverProjectCommit(home: string, file: string): void {
  const commit = readJson(file) as Partial<ProjectCommit> | undefined;
  if (!commit || commit.schema_version !== VERSION || typeof commit.path !== "string" || typeof commit.plugin_id !== "string"
    || typeof commit.declared !== "number" || !commit.previous || !commit.next || commit.previous.install_id !== commit.next.install_id
    || !realpathSync(commit.path).startsWith(home + sep)) throw new Error("项目插件库切换的记录无法核对");
  if (projectTablesVersion(commit.path, commit.plugin_id) !== commit.declared) {
    const { db } = openHomePluginStore(home);
    try {
      const rows = new SqlitePluginRuntimeRepository(db), now = rows.get(commit.next.install_id);
      // Only a row still exactly the edition the switch wrote goes back; anything since is the person's later choice.
      if (now && JSON.stringify(now) === JSON.stringify(commit.next)) {
        rows.save(commit.previous);
        hostLog.warn("host", "project_library_switch_restored", undefined, { owner: commit.plugin_id });
      }
    } finally { db.close(); }
  }
  rmSync(file, { force: true });
}

/**
 * At start, with the Home lock held and before any partition, project or plugin opens (`ensureHomeUpgraded`): every switch the Host left
 * unsettled is settled to the version the installation still names. One that cannot be checked is kept for the next start and logged; the
 * package's library then refuses to open at a version its row does not name, so nothing runs on it meanwhile.
 */
export function recoverInterruptedLibrarySwitches(home: string): void {
  const root = realpathSync(home);
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    try {
      if (name.startsWith(PARTITION_PREFIX) && lstatSync(path).isDirectory()) recoverPartitionSwitch(root, path);
      else if (name.startsWith(PROJECT_PREFIX) && name.endsWith(".json") && lstatSync(path).isFile()) recoverProjectCommit(root, path);
    } catch (error) { hostLog.warn("host", "installed_library_switch_recovery_failed", error); }
  }
}
