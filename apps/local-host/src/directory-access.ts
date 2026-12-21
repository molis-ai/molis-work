import { promises as fs, realpathSync, type Stats } from "node:fs";
import path, { isAbsolute, join, resolve } from "node:path";
import type { DirectoryAccess } from "@molis-ai/molis-work-contracts/modules/projects";
import { defineErrorCodes, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalToolPath } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { PermissionCaller, UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginFolderBusyNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { createPermissionService, PERMISSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-permissions";
import { homeKey, isPathWithin, readVersionedFile, sqliteStoreLabel, withHomeDatabase, type VersionedFile } from "@molis-ai/molis-work-storage";
import { invalidateExecutorOffers } from "./assistant/assistant-executor.js";
import { hostLog } from "./host-log.js";

/**
 * Resolve symlinks and on-disk casing for `target` via its deepest existing ancestor without requiring `target` itself
 * to exist, so symlinked aliases (e.g. `/var` vs `/private/var` on macOS) and trailing slashes canonicalize identically.
 */
export function canonicalizePathWithExistingAncestor(target: string): string {
  const realPathOf = realpathSync.native ?? realpathSync;
  const resolved = path.resolve(target);
  let current = resolved;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realPathOf(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const parent = path.dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Where a Home's project folders keep their 「只读 / 可读写」 switch (batch 113 D-10): the Home's unified permission service, as
 * `dir:write:<workspace_id>` on the project's partition. The Host binds its service when it binds the Home's permissions; a catalog opened
 * on a Home whose Host has not bound one yet reads and writes the same rows through a service opened for that one call, so a stored switch
 * is always what a folder's access is read from, bound or not.
 */
const services = new Map<string, UnifiedPermissionService>();

/** Binds the Home's permission service for its catalogs; the returned function unbinds it (only if it is still the one bound). */
export function bindHomeDirectoryAccess(home: string, service: UnifiedPermissionService): () => void {
  const key = homeKey(home);
  services.set(key, service);
  return () => { if (services.get(key) === service) services.delete(key); };
}

/**
 * The Home's bound service, or one opened on its permission rows for this call alone: it answers only stored switches (no subject is enabled
 * through it and no check is made by it), and is dropped after, so it never holds an index another writer changed since.
 */
function serviceOf(home: string): UnifiedPermissionService {
  const key = homeKey(home);
  return services.get(key) ?? createPermissionService({
    database: work => withHomeDatabase(key, PERMISSIONS_HOME_TABLES, library => work(library.writer)),
    host: { enabled: () => false, pathFloor: () => undefined, holdsPermission: () => false },
  });
}

/** The person's stored switch for a folder in a project, or undefined when none is stored. */
export function storedDirectoryAccess(home: string): (projectId: string, workspaceId: string) => DirectoryAccess | undefined {
  return (projectId, workspaceId) => {
    const mode = serviceOf(home).directoryAccess(projectId, workspaceId);
    return mode === "read-write" ? "read_write" : mode === "read-only" ? "read" : undefined;
  };
}

/** Stores the person's switch for a folder after its change committed in the catalog; the permission service is the only place it is kept. */
export async function writeDirectoryAccess(home: string, caller: PermissionCaller, projectId: string, workspaceId: string, access: DirectoryAccess): Promise<void> {
  await serviceOf(home).setDirectoryAccess(caller, projectId, workspaceId, access === "read_write" ? "read-write" : "read-only");
  invalidateExecutorOffers(home, projectId);
}

/**
 * Folders a plugin's approved operation is changing right now (batch 109-2, design §2(b) B4): an executing review of a kind that declares
 * `writes_workspace`, and the folders it asked to be left alone (`quiet_directories`, a `source_run`'s place). Process-local and kept
 * nowhere: a hold ends with its execution. Other writers (a Characters run, the Agent) read it when they start writing in
 * a folder and show the person the platform's own sentence, naming the plugin by its own `name_text`; platform code never names a plugin.
 */
interface FolderHold { readonly directories: readonly string[]; readonly plugin_text: OwnedTextRef }
const folderHolds = new Map<string, Set<FolderHold>>();

/** The platform's sentence; `{plugin}` is the owner plugin's own name, filled when it is shown. */
export const FOLDER_BUSY_TEXT: OwnedTextRef = Object.freeze({ owner: "workbench", key: "workbench.folder-busy.notice" });

const within = (inner: string, outer: string) => isPathWithin(outer, inner);

/** Marks the folders busy for `home` until the returned release is called (an execution's `finally`). */
export function holdFolders(home: string, input: { readonly directories: readonly string[]; readonly plugin_text: OwnedTextRef }): () => void {
  const key = resolve(home);
  const hold: FolderHold = Object.freeze({ directories: Object.freeze(input.directories.map(directory => resolve(directory))), plugin_text: input.plugin_text });
  let set = folderHolds.get(key);
  if (!set) folderHolds.set(key, set = new Set());
  set.add(hold);
  return () => {
    const current = folderHolds.get(key);
    current?.delete(hold);
    if (current?.size === 0) folderHolds.delete(key);
  };
}

/** The notice for a writer about to write in `directory`: busy when a held folder holds it or lies inside it. Null when nothing holds it. */
export function folderBusyNotice(home: string, directory: string): PluginFolderBusyNotice | null {
  const target = resolve(directory);
  for (const hold of folderHolds.get(resolve(home)) ?? []) {
    if (hold.directories.some(held => within(target, held) || within(held, target))) return { text: FOLDER_BUSY_TEXT, plugin_text: hold.plugin_text };
  }
  return null;
}

function missingOrThrow(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}

export function readTextOrNull(filePath: string): Promise<string | null> {
  return fs.readFile(filePath, "utf8").catch(missingOrThrow);
}

/** Inspect the named entry, including a dangling symbolic link. */
export function lstatOrNull(filePath: string): Promise<Stats | null> {
  return fs.lstat(filePath).catch(missingOrThrow);
}

/** Follow symbolic links to their targets. */
export function statOrNull(filePath: string): Promise<Stats | null> {
  return fs.stat(filePath).catch(missingOrThrow);
}

export async function exists(filePath: string): Promise<boolean> {
  return (await statOrNull(filePath)) !== null;
}

/**
 * What a path takes: a file's size, a link's own size (it is never followed), or everything in a folder apart from the paths in `except`.
 * Something that is not there, or goes while it is measured, takes nothing; anything else that cannot be read throws. One entry is looked at
 * after another, so a large folder never fills the thread pool the Host's other file work waits in.
 */
export async function bytesIn(targetPath: string, options: { readonly signal?: AbortSignal; readonly except?: ReadonlySet<string> } = {}): Promise<number> {
  options.signal?.throwIfAborted();
  try {
    const info = await fs.lstat(targetPath);
    if (!info.isDirectory()) return info.size;
    let total = 0;
    for (const name of await fs.readdir(targetPath)) {
      const inner = join(targetPath, name);
      if (!options.except?.has(inner)) total += await bytesIn(inner, options);
    }
    return total;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

/** A register path on this machine. An environment value counts only when it is absolute. */
export function externalToolPath(target: ExternalToolPath, home: string, env: NodeJS.ProcessEnv): string {
  const override = target.env === undefined ? undefined : env[target.env];
  if (override && isAbsolute(override)) return resolve(override);
  const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? resolve(env.XDG_CONFIG_HOME) : join(home, ".config");
  return join(target.base === "home" ? home : configHome, ...target.segments);
}

/** R8 / L5-01/02: untrusted Office ZIP expansion and XML resource limits. */
export const OFFICE_ARCHIVE_LIMITS = {
  maxEntries: 5_000,
  maxExpandedBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxXmlDepth: 128,
};
export type OfficeArchiveLimits = typeof OFFICE_ARCHIVE_LIMITS;

/** R8 / L5-02: the document import holds the entire batch and its converted text in memory. */
export const DOCUMENT_IMPORT_BYTES = 20 * 1024 * 1024;

/**
 * The partition an activation's platform records are kept under (specs/unified-partition-plugins §4.1): its project, or the personal space for a
 * Home-level activation (`project_id: null`). No '' stands for "every project shares this": every partition is alike, the personal space included.
 */
export function activationPartition(projectId: string | null | undefined): string {
  return projectId?.trim() ? projectId : PERSONAL_SPACE_PROJECT_ID;
}

// One Host process may use separate SQLite connections for UI and sync; the guard is bound to the actual Home.
const activePassiveProjects = new Set<string>();
const passiveSyncErrors = defineErrorCodes("host", { sync_execution_busy: "unavailable" });
const passiveProjectKey = (home: string, project: string) => JSON.stringify([realpathSync(home), project]);

/** A lifecycle reservation blocks new work until the final catalog transaction has settled. */
export function assertPassiveProjectAvailable(home: string, project: string): void {
  if (activePassiveProjects.has(passiveProjectKey(home, project))) {
    throw passiveSyncErrors.sync_execution_busy("Project lifecycle change in progress", { key: "workbench.sync.error.project-busy" }, { sync_waiting: true });
  }
}

export async function withPassiveProjectChange<T>(home: string, project: string, run: () => Promise<T>): Promise<T> {
  const id = passiveProjectKey(home, project);
  if (activePassiveProjects.has(id)) {
    throw passiveSyncErrors.sync_execution_busy("Local operation still running", { key: "workbench.sync.error.operation-busy" }, { sync_waiting: true });
  }
  activePassiveProjects.add(id);
  try { return await run(); } finally { activePassiveProjects.delete(id); }
}

/**
 * For settings a screen can do without: its value, or `fallback` when there is no usable file. That is a value in memory and nothing more: each
 * of these owners refuses to replace a file it could not read (`assertVersionedFileWritable`), and a file that exists and was not used leaves a
 * line in the log, with no content in it.
 */
export function readVersionedFileOr<T>(file: VersionedFile<T>, filePath: string, fallback: () => T, home?: string): T {
  const seen = readVersionedFile(file, filePath);
  if (seen.status === "current") return seen.value;
  if (seen.status !== "absent") hostLog.warn("host", "versioned_file_not_used", undefined, { file: sqliteStoreLabel(filePath, home), status: seen.status });
  return fallback();
}
