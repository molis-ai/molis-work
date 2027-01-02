import { constants, lstatSync, mkdirSync, readdirSync, statfsSync, statSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { copySqliteInUse, ensureStorageSpace, ownerFilesBase, pluginLibraryFile, readStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { partitionPluginScope } from "../partition-plugin-scope.js";
import { settleAttempts } from "../plugin-attempts.js";
import { pluginsHeldBack } from "../plugin-install-records.js";
import { type InstalledPlugin, type SpaceKept, spacesKept } from "../plugin-rows.js";
import { copyPersonSettings } from "../person-settings/index.js";
import { mayKnow } from "../team-project-scope.js";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PluginPackageStore } from "../plugin-package-store.js";
import type { InstalledRelease } from "../installed-release.js";

// The copy a version is tried on before it takes the installed one's place (S-studio-sandbox-contained): a Home of its own in the sandbox's
// temporary folder, with what one plugin keeps in one space of the person's and nothing else of theirs. It is laid out as a Home is, so what
// opens a library, a file, a setting or a due entry of an installed plugin opens it here too, and finds only the copy.

/** A space in which the plugin keeps something. `held_back`: it does not run there for now (`pluginsHeldBack`). */
export type CopiedSpace = Pick<SpaceKept, "partition_id" | "name"> & { readonly held_back?: true };

export interface PluginCopy {
  readonly home: string;
  readonly space: CopiedSpace;
  /** The plugin's library in it; the file is absent while it keeps none. */
  readonly library: string;
  /** There was no room for its files as well, should the disk not share them, and they are not there. */
  readonly files_left_out: boolean;
}

/** Less room than the copies of one space take: `short` bytes. */
export class NoRoomForCopy extends Error { constructor(readonly short: number) { super("Not enough room for a copy of the plugin's data"); } }

const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** The package that wrote the data which was kept as the plugin was uninstalled. None where nothing was kept, or where that package cannot be read any more: then there is nothing to hold another version against. */
export function keptCopy(home: string, record: PluginInstanceRecord): InstalledRelease | undefined {
  if (record.state !== "uninstalled" || !record.retain_private_data) return undefined;
  try { return new PluginPackageStore(home).installed(record); } catch { return undefined; }
}

/** The spaces a version is tried for. One in the recycle bin is left as it is until it is taken out, and so is one the person may not open now. */
export const spacesCopied = (home: string, plugin: InstalledPlugin): CopiedSpace[] => spacesKept(home, plugin).flatMap(({ partition_id, name, recycled }) => recycled || !mayKnow(home, partition_id) ? []
  : [{ partition_id, name, ...(pluginsHeldBack(home, partition_id).has(plugin.plugin_uuid) ? { held_back: true as const } : {}) }]);

/** Every file of a folder of the plugin's. Only files and folders are taken: a link leads out of what is the plugin's. */
function* filesUnder(folder: string, below = ""): Generator<string> {
  for (const entry of readdirSync(join(folder, below), { withFileTypes: true })) {
    const path = join(below, entry.name);
    if (entry.isDirectory()) yield* filesUnder(folder, path);
    else if (entry.isFile()) yield path;
  }
}

/** A file is shared with the one it is copied from wherever the disk can do that, and written again where it cannot. */
async function copyFiles(from: string, to: string, paths: Iterable<string>): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(join(to, path)), { recursive: true, mode: 0o700 });
    await copyFile(join(from, path), join(to, path), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  }
}

const bytesOf = (paths: Iterable<string>) => { let sum = 0; for (const path of paths) sum += statSync(path, { throwIfNoEntry: false })?.size ?? 0; return sum; };
/**
 * What a whole copy takes that the person goes on working in: the library twice, for what a version makes of it is as large again at most times,
 * and every file as if the disk shared none.
 */
export function copyTakes(home: string, { plugin_uuid, install_id }: InstalledPlugin, { partition_id }: Pick<CopiedSpace, "partition_id">): number {
  const scope = partitionPluginScope(home, partition_id, plugin_uuid, install_id), library = scope.assertOwnPath(scope.libraryPath()), files = scope.assertOwnPath(ownerFilesBase(scope.root, plugin_uuid));
  return 2 * bytesOf([library, `${library}-wal`]) + (present(files) ? bytesOf([...filesUnder(files)].map(path => join(files, path))) : 0);
}

/** At most so many copies stand at one time: one is kept as it is, one is tried on, and what a version makes of it takes the third. */
const COPIES = 3;

/** Makes `into`, an empty folder, a Home like `home` in which the plugin keeps nothing in this space, and says where its library goes. */
function layOut(home: string, plugin_uuid: string, { partition_id }: CopiedSpace, into: string): string {
  const descriptor = readStorageSpace(home), library = pluginLibraryFile(partitionRoot(into, partition_id), plugin_uuid);
  if (descriptor) ensureStorageSpace(into, descriptor);
  mkdirSync(dirname(library), { recursive: true, mode: 0o700 });
  return library;
}

/**
 * Copies what the plugin keeps in a space into `into`, an empty folder. The plugin goes on meanwhile, and nothing of its own is written to.
 * What a version makes of its files is not what is tried, so they are left out before the rest is.
 */
export async function copyPlugin(home: string, plugin: InstalledPlugin, space: CopiedSpace, into: string, signal?: AbortSignal, copies = COPIES): Promise<PluginCopy> {
  const { plugin_uuid, install_id } = plugin, { partition_id } = space;
  const scope = partitionPluginScope(home, partition_id, plugin_uuid, install_id), library = scope.assertOwnPath(scope.libraryPath()), files = scope.assertOwnPath(ownerFilesBase(scope.root, plugin_uuid));
  const copied = layOut(home, plugin_uuid, space, into), root = partitionRoot(into, partition_id);
  const { bavail, bsize } = statfsSync(into), room = bavail * bsize - copies * bytesOf([library, `${library}-wal`]);
  if (room < 0) throw new NoRoomForCopy(-room);
  if (present(library)) {
    if (!lstatSync(library).isFile()) throw new ActionError("actions.forbidden", "Plugin library is not a file", { kind: "forbidden", text_key: "common.error.forbidden" });
    await copySqliteInUse(library, copied);
  }
  signal?.throwIfAborted();
  // As before the next version goes in: what one that was taken back copied is no part of what they have.
  settleAttempts(into, plugin, new PluginPackageStore(home).record(plugin_uuid)?.package_digest);
  const own = present(files) ? [...filesUnder(files)] : [], files_left_out = copies * bytesOf(own.map(path => join(files, path))) > room;
  // What the plugin took away meanwhile is not in the copy, as it would not be in one made now.
  if (!files_left_out) for (const path of own) await copyFiles(files, ownerFilesBase(root, plugin_uuid), [path]).catch(error => { if (errorCode(error) !== "ENOENT") throw error; });
  copyPersonSettings(home, into, install_id);
  const from = openDueRegistry(home), to = openDueRegistry(into);
  try { from.copyInto(to, { install_id, partition_id }); } finally { from.close(); to.close(); releaseHeldHomeSqlite(into); }
  return { home: into, space, library: copied, files_left_out };
}

/** The same space with nothing of the plugin's in it. */
export function bareCopy(copy: PluginCopy, plugin_uuid: string, into: string): string {
  layOut(copy.home, plugin_uuid, copy.space, into);
  return into;
}

/** Another copy like this one, before anything ran on it. */
export async function copyAgain(copy: PluginCopy, into: string): Promise<PluginCopy> {
  await copyFiles(copy.home, into, filesUnder(copy.home));
  return { ...copy, home: into, library: join(into, copy.library.slice(copy.home.length)) };
}
