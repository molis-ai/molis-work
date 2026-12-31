import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, rmSync, statfsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { openDueRegistry } from "@molis-ai/molis-work-service-scheduler";
import { copySqliteInUse, ensureStorageSpace, ownerFilesBase, pluginLibraryFile, readStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { partitionIdsOnDisk } from "../partition-platform-services.js";
import { partitionPluginScope, readPartitionReachSync } from "../partition-plugin-scope.js";
import { copyPersonSettings } from "../person-settings/index.js";

// The copy a version is tried on before it takes the installed one's place (S-studio-sandbox-contained): a Home of its own in the sandbox's
// temporary folder, with what one plugin keeps in one space of the person's and nothing else of theirs. It is laid out as a Home is, so what
// opens a library, a file, a setting or a due entry of an installed plugin opens it here too, and finds only the copy.

/** A space in which the plugin keeps something. */
export interface CopiedSpace { readonly partition_id: string; readonly name: string }

/** A plugin installed on this computer is the same in all of a Home's spaces, by its UUID. */
interface CopiedPlugin { readonly plugin_uuid: string; readonly install_id: string }

export interface PluginCopy {
  readonly home: string;
  readonly space: CopiedSpace;
  /** The plugin's library in it; the file is absent while it keeps none. */
  readonly library: string;
  /** Its files could not be put in without taking their room twice over, and are not there. */
  readonly files_left_out: boolean;
}

/** Less room than the copies of one space take: `short` bytes. */
export class NoRoomForCopy extends Error { constructor(readonly short: number) { super("Not enough room for a copy of the plugin's data"); } }

const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** The person's spaces in which this plugin keeps a library or files. One in the recycle bin is left as it is until it is taken out. */
export function spacesKept(home: string, { plugin_uuid, install_id }: CopiedPlugin): CopiedSpace[] {
  return partitionIdsOnDisk(home).flatMap(partition_id => {
    const reach = readPartitionReachSync(home, partition_id);
    if (reach === null || reach?.recycled) return [];
    const { root } = partitionPluginScope(home, partition_id, plugin_uuid, install_id);
    return present(pluginLibraryFile(root, plugin_uuid)) || present(ownerFilesBase(root, plugin_uuid)) ? [{ partition_id, name: reach?.name ?? "" }] : [];
  });
}

/** Every file of a folder of the plugin's. Only files and folders are taken: a link leads out of what is the plugin's. */
function* filesUnder(folder: string, below = ""): Generator<string> {
  for (const entry of readdirSync(join(folder, below), { withFileTypes: true })) {
    const path = join(below, entry.name);
    if (entry.isDirectory()) yield* filesUnder(folder, path);
    else if (entry.isFile()) yield path;
  }
}

/** Files are shared with the ones they are copied from, not written again. False where the disk cannot, and then none is left behind. */
function shareFiles(from: string, to: string): boolean {
  if (!present(from)) return true;
  try {
    for (const path of filesUnder(from)) {
      mkdirSync(dirname(join(to, path)), { recursive: true, mode: 0o700 });
      copyFileSync(join(from, path), join(to, path), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
    }
    return true;
  } catch (error) {
    // What the plugin took away meanwhile is not in this copy, as it would not be in one made now.
    if (errorCode(error) === "ENOENT") { rmSync(to, { recursive: true, force: true }); return shareFiles(from, to); }
    if (!["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EINVAL"].includes(String(errorCode(error)))) throw error;
    rmSync(to, { recursive: true, force: true });
    return false;
  }
}

const bytesOf = (library: string) => ["", "-wal"].reduce((sum, suffix) => sum + (statSync(library + suffix, { throwIfNoEntry: false })?.size ?? 0), 0);

/**
 * Copies what the plugin keeps in a space into `into`, an empty folder. The plugin goes on meanwhile, and nothing of its own is written to.
 * There has to be room for three of its library: one is kept as it is, one is tried on, and a new table takes the third.
 */
export async function copyPlugin(home: string, plugin: CopiedPlugin, space: CopiedSpace, into: string, signal?: AbortSignal): Promise<PluginCopy> {
  const { plugin_uuid, install_id } = plugin, { partition_id } = space;
  const scope = partitionPluginScope(home, partition_id, plugin_uuid, install_id), library = scope.assertOwnPath(scope.libraryPath()), files = scope.assertOwnPath(ownerFilesBase(scope.root, plugin_uuid));
  const descriptor = readStorageSpace(home), root = partitionRoot(into, partition_id), copied = pluginLibraryFile(root, plugin_uuid);
  if (descriptor) ensureStorageSpace(into, descriptor);
  mkdirSync(dirname(copied), { recursive: true, mode: 0o700 });
  if (present(library)) {
    if (!lstatSync(library).isFile()) throw new ActionError("actions.forbidden", "Plugin library is not a file", { kind: "forbidden", text_key: "common.error.forbidden" });
    const { bavail, bsize } = statfsSync(into), short = bytesOf(library) * 3 - bavail * bsize;
    if (short > 0) throw new NoRoomForCopy(short);
    await copySqliteInUse(library, copied);
  }
  signal?.throwIfAborted();
  const files_left_out = !shareFiles(files, ownerFilesBase(root, plugin_uuid));
  copyPersonSettings(home, into, install_id);
  const from = openDueRegistry(home), to = openDueRegistry(into);
  try { from.copyInto(to, { install_id, partition_id }); } finally { from.close(); to.close(); releaseHeldHomeSqlite(into); }
  return { home: into, space, library: copied, files_left_out };
}

/** Another copy like this one, before anything ran on it. */
export function copyAgain(copy: PluginCopy, into: string): PluginCopy {
  for (const path of filesUnder(copy.home)) {
    mkdirSync(dirname(join(into, path)), { recursive: true, mode: 0o700 });
    copyFileSync(join(copy.home, path), join(into, path), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  }
  return { ...copy, home: into, library: join(into, copy.library.slice(copy.home.length)) };
}
