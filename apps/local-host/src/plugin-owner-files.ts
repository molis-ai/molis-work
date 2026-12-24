import { constants as bufferConstants } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmdirSync, type Stats, unlinkSync, writeFileSync } from "node:fs";
import { open as openAsync } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { type PluginDefinition, pluginErrors, type PluginOwnerFilesClient, type PluginOwnerFilesDeclaration, type PluginOwnerFilesWriter, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginOrPlatformId, isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionRoot, partitionRootsOnDisk } from "@molis-ai/molis-work-module-projects";
import { createPluginOwnerFilesClient } from "@molis-ai/molis-work-plugin-runtime";
import { isOwnerFilesSegment, OWNER_FILES_DIRECTORY, preparedOwnerFilesBase, removeOwnerFiles } from "@molis-ai/molis-work-storage";
import type { PluginPlatformHome } from "./home-side.js";

export const ownerFileErrors = defineErrorCodes("host", {
  owner_file_invalid: "invalid", owner_file_unsafe: "forbidden", owner_file_exists: "conflict", owner_file_changed: "conflict",
  owner_file_no_space: "unavailable", owner_file_busy: "conflict",
});
export const ownerFileHasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;
export const unsafeOwnerFile = () => ownerFileErrors.owner_file_unsafe("Unsafe owner file path or node type", { key: "workbench.plugin-owner-files.error.unsafe" });

export function ownerFileSegments(relative: string): string[] {
  if (typeof relative !== "string" || /[\\\u0000]/u.test(relative) || /^[a-z]:/iu.test(relative)) throw ownerFileErrors.owner_file_invalid("Owner file path must be relative", { key: "common.error.invalid" });
  const parts = relative.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) throw ownerFileErrors.owner_file_invalid("Owner file path contains an empty or dot segment", { key: "common.error.invalid" });
  return parts;
}

export function ownerFileNode(file: string): Stats | null {
  let stat: Stats;
  try { stat = lstatSync(file); }
  catch (error) { if (ownerFileHasCode(error, "ENOENT")) return null; throw error; }
  assertOwnerFileNode(stat);
  return stat;
}

function assertOwnerFileNode(stat: Stats): void {
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || (stat.isFile() && stat.nlink > 1)) throw unsafeOwnerFile();
}

/** NOFOLLOW and fstat precede every read, truncation, write and chmod. */
export function withOwnerFile<Result>(file: string, flags: number, kind: "file" | "directory", run: (fd: number, stat: Stats) => Result): Result {
  const fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = fstatSync(fd);
    assertOwnerFileNode(stat);
    if (kind === "file" ? !stat.isFile() : !stat.isDirectory()) throw unsafeOwnerFile();
    return run(fd, stat);
  } finally { closeSync(fd); }
}

/**
 * The declared entries under one owner's folder (`base`, `<root>/plugin-files/<owner>/` from `packages/storage`). Binding is read-only. Only
 * an authorized writer asks for directory creation, the owner's folder included: it is checked like every folder below it, so a link or a
 * file in its place is refused, and it does not exist until something is written.
 */
export function ownerFilePaths(base: string, declaration: PluginOwnerFilesDeclaration) {
  const parent = realpathSync(dirname(base)), owner = basename(base), root = join(parent, owner);
  const entries = new Map(declaration.entries.map(entry => [entry.name, entry.kind]));
  const parse = (relative: string, kind?: "file" | "directory") => {
    const parts = ownerFileSegments(relative), top = entries.get(parts[0]!);
    if (!top || (top === "file" && parts.length > 1) || (parts.length === 1 && kind && top !== kind)) {
      throw ownerFileErrors.owner_file_invalid("Owner file path or type is not declared", { key: "common.error.invalid" });
    }
    return { parts, path: join(root, ...parts), top };
  };
  const directories = (parts: readonly string[], create: boolean): boolean => {
    let current = parent;
    for (const part of [owner, ...parts]) {
      current = join(current, part);
      let stat = ownerFileNode(current);
      if (!stat && create) {
        try { mkdirSync(current, { mode: 0o700 }); }
        catch (error) { if (!ownerFileHasCode(error, "EEXIST")) throw error; }
        stat = ownerFileNode(current);
      }
      if (!stat) return false;
      if (!stat.isDirectory()) throw unsafeOwnerFile();
    }
    return true;
  };
  const inspect = (relative: string, kind?: "file" | "directory") => {
    const target = parse(relative, kind);
    const stat = directories(target.parts.slice(0, -1), false) ? ownerFileNode(target.path) : null;
    const expected = kind ?? (target.parts.length === 1 ? target.top : undefined);
    if (stat && expected && (expected === "file" ? !stat.isFile() : !stat.isDirectory())) throw unsafeOwnerFile();
    return { ...target, stat };
  };
  return { inspect, directories };
}

export interface PluginOwnerFilesEntry {
  readonly definition: PluginDefinition;
}

/**
 * The Home-level definitions' files, checked before any managed owner IO or initializer (Shelf, `ShelfPart`; a project plugin that declares
 * them is refused by `assertHomeOnlyDeclarations`). A definition's files are what its Manifest declares (`owner_files`), in its own folder
 * `<root>/plugin-files/<plugin_uuid>/`: the UUID alone places them, so no two plugins can share one and nothing here needs a registry.
 */
export function assertOwnerFilesEntries(homeEntries: readonly PluginOwnerFilesEntry[], home: PluginPlatformHome | null): void {
  for (const entry of homeEntries) {
    const { definition } = entry, files = definition.manifest.owner_files;
    if (!files) continue;
    const id = definition.manifest.plugin_uuid;
    if (!home) throw new Error(`Owner files for plugin ${id} require a Home`);
    const permissions = new Set(definition.manifest.permissions.map(item => item.permission));
    for (const permission of ["storage:private", files.read_permission, files.write_permission]) {
      if (!permission || !permissions.has(permission)) throw pluginErrors.declaration_invalid(`Plugin ${id} did not declare file permission ${permission}`, { key: "common.error.invalid" });
    }
    if (!Array.isArray(files.entries) || !files.entries.length) throw pluginErrors.declaration_invalid("Owner files require at least one top-level entry", { key: "common.error.invalid" });
    const names = new Set<string>();
    for (const item of files.entries) {
      if (ownerFileSegments(item.name).length !== 1 || !["file", "directory"].includes(item.kind) || names.has(item.name)) {
        throw pluginErrors.declaration_invalid("Owner file entries must be unique top-level files or directories", { key: "common.error.invalid" });
      }
      names.add(item.name);
    }
  }
}

const bytesOf = (bytes: Uint8Array) => {
  if (!(bytes instanceof Uint8Array)) throw ownerFileErrors.owner_file_invalid("Owner file content must be bytes", { key: "common.error.invalid" });
  return bytes;
};
function readOwnerFile(file: string): Uint8Array {
  return withOwnerFile(file, constants.O_RDONLY, "file", fd => {
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
      const part = Buffer.allocUnsafe(65_536), size = readSync(fd, part);
      if (!size) break;
      total += size;
      if (total > bufferConstants.MAX_LENGTH) throw ownerFileErrors.owner_file_invalid("Owner file exceeds the buffer size limit", { key: "workbench.plugin-owner-files.error.too-large" });
      parts.push(part.subarray(0, size));
    }
    return Buffer.concat(parts, total);
  });
}

const OWNER_FILE_PART_BYTES = 256 * 1024;
const sameContent = (left: Stats, right: Stats) =>
  left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs;

/**
 * The content one file had when it was inspected, read in parts. Every stream walks the path again (`inspect`), opens what is there without
 * following a link, and refuses it unless it is that same content before the first part and after the last. Only a running stream holds a descriptor.
 */
export function ownerFileBlob(opened: Stats, inspect: () => { readonly path: string; readonly stat: Stats | null }): BlobSource {
  const changed = () => ownerFileErrors.owner_file_changed("Owner file changed after it was opened", { key: "common.error.conflict" });
  const unchanged = (stat: Stats | null) => {
    if (!stat) throw changed();
    assertOwnerFileNode(stat);
    if (!sameContent(opened, stat)) throw changed();
  };
  return Object.freeze<BlobSource>({
    info: Object.freeze({ size: opened.size }),
    async *stream() {
      const target = inspect();
      unchanged(target.stat);
      const file = await openAsync(target.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: unknown) => {
        if (ownerFileHasCode(error, "ENOENT")) throw changed();
        throw ownerFileHasCode(error, "ELOOP") ? unsafeOwnerFile() : error;
      });
      try {
        unchanged(await file.stat());
        for (;;) {
          const { bytesRead, buffer } = await file.read(Buffer.allocUnsafe(OWNER_FILE_PART_BYTES), 0, OWNER_FILE_PART_BYTES, null);
          if (!bytesRead) break;
          yield buffer.subarray(0, bytesRead);
        }
        unchanged(await file.stat());
      } finally { await file.close(); }
    },
  });
}

/** No retained descriptors, root creation, authority or secondary lifetime lives in this IO port; all of it but an opened file's stream is synchronous. */
export function openPluginOwnerFiles(base: string, declaration: PluginOwnerFilesDeclaration): PluginOwnerFilesWriter {
  const paths = ownerFilePaths(base, declaration);
  const create = (file: string, bytes: Uint8Array) => {
    withOwnerFile(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, "file", fd => writeFileSync(fd, bytes));
  };
  return Object.freeze<PluginOwnerFilesWriter>({
    stat(relative) {
      const { stat } = paths.inspect(relative);
      return !stat ? null : stat.isFile() ? { kind: "file", byte_length: stat.size } : { kind: "directory" };
    },
    read(relative) {
      const target = paths.inspect(relative, "file");
      return target.stat ? readOwnerFile(target.path) : null;
    },
    open(relative) {
      const { stat } = paths.inspect(relative, "file");
      return stat && ownerFileBlob(stat, () => paths.inspect(relative, "file"));
    },
    list(relative) {
      const target = paths.inspect(relative, "directory");
      if (!target.stat) return [];
      return readdirSync(target.path).sort().map(name => {
        const stat = ownerFileNode(join(target.path, name));
        if (!stat) throw unsafeOwnerFile();
        return { name, kind: stat.isDirectory() ? "directory" as const : "file" as const };
      });
    },
    mkdir(relative) {
      const target = paths.inspect(relative, "directory");
      paths.directories(target.parts, true);
    },
    writeFile(relative, bytes, mode) {
      bytesOf(bytes);
      if (mode !== "create" && mode !== "replace") throw ownerFileErrors.owner_file_invalid("Invalid owner file write mode", { key: "common.error.invalid" });
      const target = paths.inspect(relative, "file");
      if (mode === "create") {
        if (target.stat) throw ownerFileErrors.owner_file_exists("Owner file already exists", { key: "workbench.plugin-owner-files.error.exists" });
        paths.directories(target.parts.slice(0, -1), true);
        create(target.path, bytes);
      } else {
        withOwnerFile(target.path, constants.O_WRONLY, "file", fd => { ftruncateSync(fd); writeFileSync(fd, bytes); });
      }
    },
    replaceFileAtomic(relative, bytes) {
      bytesOf(bytes);
      const target = paths.inspect(relative, "file");
      paths.directories(target.parts.slice(0, -1), true);
      const temporary = join(dirname(target.path), `.owner-file-${randomUUID()}.tmp`);
      let created = false;
      try {
        withOwnerFile(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, "file", fd => {
          created = true; writeFileSync(fd, bytes);
        });
        // Recheck the target before rename; no promise of protection against concurrent parent replacement.
        paths.inspect(relative, "file");
        renameSync(temporary, target.path);
        created = false;
      } finally {
        if (created) {
          try { unlinkSync(temporary); }
          catch (error) { if (!ownerFileHasCode(error, "ENOENT")) throw error; }
        }
      }
    },
    copyFile(source, target) {
      const from = paths.inspect(source, "file"), to = paths.inspect(target, "file");
      if (to.stat) throw ownerFileErrors.owner_file_exists("Copy destination already exists", { key: "workbench.plugin-owner-files.error.exists" });
      const bytes = readOwnerFile(from.path);
      paths.directories(to.parts.slice(0, -1), true);
      create(to.path, bytes);
    },
    removeTree(relative) {
      const target = paths.inspect(relative);
      if (target.parts.length === 1 && target.top === "directory") throw ownerFileErrors.owner_file_invalid("Cannot remove a declared top-level directory", { key: "workbench.plugin-owner-files.error.root" });
      const plan: { path: string; directory: boolean }[] = [];
      const visit = (file: string) => {
        const stat = ownerFileNode(file);
        if (!stat) return;
        if (stat.isDirectory()) for (const name of readdirSync(file)) visit(join(file, name));
        plan.push({ path: file, directory: stat.isDirectory() });
      };
      if (target.stat) visit(target.path);
      for (const node of plan) {
        if (node.directory) rmdirSync(node.path);
        else unlinkSync(node.path);
      }
    },
    setAccess(relative, access) {
      if (access !== "readonly" && access !== "readwrite") throw ownerFileErrors.owner_file_invalid("Invalid owner file access mode", { key: "common.error.invalid" });
      const target = paths.inspect(relative), directory = target.stat?.isDirectory() === true;
      withOwnerFile(target.path, constants.O_RDONLY, directory ? "directory" : "file", fd => {
        // Only the user the Host runs as: no group or other bits on a plugin's files, read-only or not (V-30).
        fchmodSync(fd, directory ? access === "readonly" ? 0o500 : 0o700 : access === "readonly" ? 0o400 : 0o600);
      });
    },
  });
}

/** Targets a file is arriving for in this process: a second one for the same target would write into the first one's part. */
const arriving = new Set<string>();

/**
 * Keeps one file as it arrives from outside (`services.sourcePull.connector.saveAttachment`), under a plugin's declared entries and nowhere
 * else. It is written beside its target and takes the target's name only after its last byte and after `commit`, so a reader finds the
 * whole file or the one before it. The part has one name per target: a Host that ended in the middle leaves at most that one, which the
 * next try writes over and which goes with the folder it sits in. The path is walked again before the rename, as `replaceFileAtomic` does.
 */
export async function receiveOwnerFile(base: string, declaration: PluginOwnerFilesDeclaration, relative: string, body: AsyncIterable<Uint8Array>,
  commit: () => Promise<void>): Promise<{ byte_length: number }> {
  const paths = ownerFilePaths(base, declaration), target = paths.inspect(relative, "file");
  const part = join(dirname(target.path), `.owner-file-${createHash("sha256").update(basename(target.path)).digest("hex").slice(0, 32)}.part`);
  if (arriving.has(target.path)) throw ownerFileErrors.owner_file_busy("Owner file is already being received", { key: "workbench.plugin-owner-files.error.busy" });
  arriving.add(target.path);
  try {
    paths.directories(target.parts.slice(0, -1), true);
    const old = ownerFileNode(part);
    if (old && !old.isFile()) throw unsafeOwnerFile();
    if (old) unlinkSync(part);
    let byte_length = 0, kept = false;
    const file = await openAsync(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try {
        for await (const chunk of body) {
          await file.writeFile(bytesOf(chunk));
          byte_length += chunk.byteLength;
        }
        await file.sync();
      } catch (error) {
        if (ownerFileHasCode(error, "ENOSPC") || ownerFileHasCode(error, "EDQUOT")) throw ownerFileErrors.owner_file_no_space("No space left for the file", { key: "workbench.plugin-owner-files.error.no-space" });
        throw error;
      } finally { await file.close(); }
      await commit();
      paths.inspect(relative, "file");
      renameSync(part, target.path);
      kept = true;
      return { byte_length };
    } finally {
      if (!kept) {
        try { unlinkSync(part); }
        catch (error) { if (!ownerFileHasCode(error, "ENOENT")) throw error; }
      }
    }
  } finally { arriving.delete(target.path); }
}

/** The trusted shell receives paths only after checking the current owner's declaration, grants and filesystem. */
export function pluginPageFiles(base: string, declaration: PluginOwnerFilesDeclaration, authorize: (permission: string) => void) {
  const files = ownerFilePaths(base, declaration);
  return (paths: readonly string[]): readonly string[] => {
    authorize("storage:private"); authorize(declaration.read_permission);
    if (!Array.isArray(paths) || !paths.length) throw new ActionError("actions.input_invalid", "No files selected for copy or drag", { text_key: "workbench.plugin-page.error.choose-files" });
    return paths.map(relative => {
      const file = files.inspect(relative, "file");
      if (!file.stat) throw new ActionError("actions.input_invalid", "Selected file no longer exists", { text_key: "workbench.native-files.file-no-longer-exists" });
      return file.path;
    });
  };
}

// The declared files of a plugin (`owner_files`, S-64): the one path rule for an owner's files, `<root>/plugin-files/<owner>/` in `packages/storage`
// (`ownerFilesBase`), with the plugin's UUID as the owner and the declared entries directly inside. In a partition the root is the partition
// (`partitionRoot`: projects/personal/ or projects/<project>/; deleting it deletes the files with it); for a Home instance it is the Home. The folder
// belongs to the UUID. Runtime records that ownership across package replacements and retained-data uninstalls.
// A discard removes its directories across the Home and its partitions (S-64).

/** Where an installation runs: a partition, or the Home (`project_id: null`). */
export interface PluginOwnerFilesScope {
  readonly home?: { readonly directory: string } | null;
  readonly project_id: string | null;
}

/**
 * The root an installation's files sit under: its project's partition, or the Home for the Home Runtime (`project_id: null`). Resolved through
 * the Home's real path, so the containment checks in `packages/storage` compare real paths.
 */
export function ownerFilesRoot(homeDirectory: string, projectId: string | null): string {
  const home = realpathSync(homeDirectory);
  if (projectId === null) return home;
  if (!isOwnerFilesSegment(projectId)) throw pluginErrors.declaration_invalid("The owner files root requires a project ID that is a single directory name", { key: "common.error.invalid" });
  return partitionRoot(home, projectId);
}

/**
 * A plugin's declared files (`owner_files`, S-64), for every plugin alike, shipped or installed: under `<root>/plugin-files/<plugin_uuid>/`, where
 * the root is the partition the instance runs in (the Home for a Home instance); the folder is made on the first write, and deleting the
 * partition deletes it with it. A per-partition
 * instance's are its own partition's, never another's. The UUID is the one the Host started this definition under, never one the plugin names.
 * Code run in the ExtensionHost is not told where they are: its `rootPath()` is refused (RAC-354). `base` is for the trusted shell only.
 */
export function pluginOwnerFilesFor(scope: PluginOwnerFilesScope & { readonly partitionScope?: { readonly install_id: string; readonly partition_id: string } },
  definition: PluginDefinition, context: Pick<PluginStartContext, "install_id" | "installation_generation" | "requireGrant">, assertActive: () => void): { readonly client: PluginOwnerFilesClient; readonly base: string } | undefined {
  const declaration = definition.manifest.owner_files;
  if (declaration === undefined) return undefined;
  // The folder's name is its owner: a plugin's UUID, or a platform part's own `system.` id (Shelf's files are `plugin-files/system.shelf/`).
  // No package installs under that prefix (S-reserved-host-prefix), so a package's folder is always its UUID.
  if (!isPluginOrPlatformId(definition.manifest.plugin_uuid)) throw pluginErrors.declaration_invalid("Owner files require a plugin UUID or a platform ID", { key: "common.error.invalid" });
  if (scope.partitionScope && (scope.partitionScope.install_id !== context.install_id || scope.partitionScope.partition_id !== scope.project_id)) {
    throw pluginErrors.declaration_invalid("Owner files belong to a different plugin installation or partition", { key: "common.error.invalid" });
  }
  if (!scope.home) throw pluginErrors.declaration_invalid("Plugin owner files require a Home", { key: "common.error.invalid" });
  const base = preparedOwnerFilesBase(ownerFilesRoot(scope.home.directory, scope.project_id), definition.manifest.plugin_uuid);
  const { client } = createPluginOwnerFilesClient(definition.manifest, declaration, openPluginOwnerFiles(base, declaration),
    { install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: permission => context.requireGrant(permission) },
    definition.execution === "sandbox" ? undefined : base);
  return { client, base };
}

/**
 * Every root an owner's folder may sit under: the Home, and each partition root on disk (`partitionRootsOnDisk`, the personal space and every
 * project, staging and deletion directories too). A partition root that is a link is skipped, as `discardPartitionLibraries` skips it: it is not
 * one of the Home's own, so nothing outside the Home is touched.
 */
export function ownerFilesRoots(homeDirectory: string): string[] {
  const home = realpathSync(homeDirectory);
  return [home, ...partitionRootsOnDisk(home).filter(root => lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink() === false)];
}

/**
 * Every root (`ownerFilesRoots`), each checked before any is touched: a root whose `plugin-files/` is a link or resolves anywhere else is refused,
 * whether or not the owner's folder sits behind it, so a cleanup across roots never removes one root's folder and then meets a link into it from
 * another (S-partition-isolation, S-64). The refusal is this installation's to fix; nothing is moved or removed before it.
 */
export function checkedOwnerFilesRoots(homeDirectory: string): string[] {
  const roots = ownerFilesRoots(homeDirectory);
  for (const root of roots) {
    const folder = join(root, OWNER_FILES_DIRECTORY);
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || realpathSync(folder) !== folder)) {
      throw pluginErrors.declaration_invalid("Owner files root is a link or resolves outside the partition", { key: "workbench.partition.error.unsafe-folder" });
    }
  }
  return roots;
}

/**
 * The platform's cleanup when the folder's owner is uninstalled or discarded and keeps no private data (S-64): the plugin's folder in every root
 * goes, and nothing else. An installation may run in several partitions and write in each, and only its owner writes there, so none of it is left
 * without an owner. Every root is checked first (`checkedOwnerFilesRoots`) and a refusal removes nothing; then every root is tried, and the first
 * failure is thrown once all are tried, so the owner stays the owner (`holds_owner_files`) and a retry can finish it.
 */
export function removePluginOwnerFiles(homeDirectory: string, pluginUuid: string): void {
  // Only an installed package's folder is cleaned up, and a package installs under a UUID only: no other name reaches the delete.
  if (!isPluginUuid(pluginUuid)) throw pluginErrors.declaration_invalid("Removing owner files requires a plugin UUID", { key: "common.error.invalid" });
  const cleanupErrors: unknown[] = [];
  for (const root of checkedOwnerFilesRoots(homeDirectory)) {
    try {
      removeOwnerFiles(root, pluginUuid);
    } catch (error) {
      cleanupErrors.push(error instanceof ActionError && error.code === "actions.forbidden"
        ? pluginErrors.declaration_invalid("Owner files cleanup refused a folder outside its space", { key: "workbench.storage.error.folder-outside" })
        : error);
    }
  }
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
}
