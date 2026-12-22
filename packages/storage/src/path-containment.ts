import { lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";

/**
 * Single SSOT for lexical path containment: whether `candidate` is equal to `root` or strictly inside `root`.
 * Uses `path.relative` so sibling prefixes (`..cache`, `/root-other`) never bypass containment (`C-03`, `P1-19`).
 * Callers validating filesystem containment against symlinks should resolve realpaths first (or use `isPathInsideRoot`).
 */
export function isPathWithin(root: string, candidate: string): boolean {
  if (!root || !candidate || root.includes("\0") || candidate.includes("\0")) return false;
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function assertNotDanglingSymlink(path: string): void {
  let stat;
  try {
    stat = lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw error;
  }
  if (stat?.isSymbolicLink()) {
    throw new ActionError("actions.forbidden", "Path contains a dangling symbolic link", {
      kind: "forbidden",
      text_key: "common.error.forbidden",
    });
  }
}

/**
 * Resolves `targetPath` through its deepest existing ancestor using `realpathSync.native` so symlinked
 * aliases (e.g. `/var` vs `/private/var`) canonicalize identically even before the target exists.
 * Fails closed on NUL bytes, dangling symlinks, and non-`ENOENT`/non-`ENOTDIR` errors such as `ELOOP` or `EACCES`.
 */
export function canonicalHomePath(targetPath: string): string {
  if (!targetPath || targetPath.includes("\0")) {
    throw new ActionError("actions.forbidden", "Invalid path", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  const resolved = resolve(targetPath);
  const missing: string[] = [];
  let current = resolved;
  while (true) {
    try {
      const ancestor = realpathSync.native(current);
      return missing.length === 0 ? ancestor : resolve(ancestor, join(...missing));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      assertNotDanglingSymlink(current);
      const parent = dirname(current);
      if (parent === current) return resolved;
      missing.unshift(current.slice(parent.endsWith(sep) ? parent.length : parent.length + sep.length));
      current = parent;
    }
  }
}

/**
 * One name per Home for tables and registries in memory, however its path is spelled: through a link above it, in another letter case on
 * a disk that does not tell them apart, and the same before its folder is made as after. Unlike `canonicalHomePath` it never refuses, so
 * telling every listener that a permission was revoked still finds them on a Home that has just become unreadable (C-09): the part that
 * can be read is resolved, the rest is kept as given. It decides nothing about a file; opening a store by it goes through
 * `canonicalHomePath`, which refuses. It is in the disk's letter case while `resolveHomeDirectory` and `realPathThroughExisting` keep the
 * case that was typed, so give other owners the Home's own path and never compare the two as strings.
 */
export function homeKey(home: string): string {
  const resolved = resolve(home);
  try { return realpathSync.native(resolved); }
  catch {
    const parent = dirname(resolved);
    return parent === resolved ? resolved : join(homeKey(parent), basename(resolved));
  }
}

/**
 * The real location of a path through its deepest existing ancestor, for a write that must stay where it was given: a link inside the
 * root that points elsewhere resolves outside it. Only "not there yet" is passed over; a dangling symbolic link or any other failure is
 * thrown, so the write is refused.
 */
export function realPathThroughExisting(candidate: string): string {
  const absolute = resolve(candidate);
  const rest: string[] = [];
  let at = absolute;
  for (;;) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      assertNotDanglingSymlink(at);
      const parent = dirname(at);
      if (parent === at) return absolute;
      rest.push(basename(at));
      at = parent;
    }
  }
}

/**
 * Whether `candidatePath` lies at or inside `rootPath` after resolving symlinks (`realpathSync.native`)
 * and normalizing relative segments. Fails closed on NUL bytes, broken permissions, symlink loops,
 * dangling symlinks, sibling prefix collisions (`/root-evil`), or escaping symlinks.
 */
export function isPathInsideRoot(rootPath: string, candidatePath: string): boolean {
  try { return isPathWithin(canonicalHomePath(rootPath), canonicalHomePath(candidatePath)); }
  catch { return false; }
}

/**
 * One owner's files in a partition (or in the Home, for the Home Runtime): `<root>/plugin-files/<owner>/`, the one path rule for them, beside
 * `<root>/libraries/<plugin_uuid>.db`. The caller resolves the root (`partitionRoot` in `modules/projects`, or the Home) and passes it canonical;
 * nothing here knows what a partition is.
 *
 * The owner is one directory name, and nobody picks it freely:
 * - a plugin's is its UUID, taken from the install record the Host holds, never from what the plugin writes; one root has one install record
 *   per UUID, so the folder is that installation's;
 * - a platform package's is its own short name, a constant in its source (the Plugin Studio's drafts use `plugin-studio`).
 * The two never meet: a plugin's name always has the UUID form, and no platform package's name takes it. A plugin cannot steer its owner into
 * a platform package's folder, and a platform package's constant is reviewed with its code. A platform package opens its
 * folder through `ensurePlatformOwnerFilesBase`, which checks the name by its form, not by a list: one in the UUID form is refused.
 */
/** The folder under a root that holds every owner's folder. */
export const OWNER_FILES_DIRECTORY = "plugin-files";
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
export const isOwnerFilesSegment = (value: string) => SEGMENT.test(value) && !value.includes("..");

/** `<root>/plugin-files/<owner>`: the one place the path is made. */
export function ownerFilesBase(root: string, owner: string): string {
  if (typeof owner !== "string" || !isOwnerFilesSegment(owner)) {
    throw new ActionError("actions.input_invalid", "Owner folder must be a single directory name", { kind: "invalid", text_key: "common.error.invalid" });
  }
  return join(root, OWNER_FILES_DIRECTORY, owner);
}

/** Refuses any link escape before an owner's folder is made, opened, staged or removed (C-03, S-partition-isolation, S-64). */
function assertOwnPath(root: string, base: string): void {
  const resolvedParent = realPathThroughExisting(dirname(base));
  const resolvedBase = realPathThroughExisting(base);
  if (
    resolvedParent !== join(root, OWNER_FILES_DIRECTORY)
    || !(resolvedParent + sep).startsWith(root + sep)
    || resolvedBase !== base
    || !(resolvedBase + sep).startsWith(root + sep)
    || lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()
  ) {
    throw new ActionError("actions.forbidden", "Owner path escapes its partition", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
}

/** The owner's folder, checked to be where the rule puts it; it may not exist yet. */
export function checkedOwnerFilesBase(root: string, owner: string): string {
  const base = ownerFilesBase(root, owner);
  assertOwnPath(root, base);
  return base;
}

/** The owner's folder, made if missing (owner-only), and checked again after it is made. */
export function ensureOwnerFilesBase(root: string, owner: string): string {
  const base = checkedOwnerFilesBase(root, owner);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  assertOwnPath(root, base);
  return base;
}

/**
 * The owner's folder for a writer that makes it on its first write: the root's `plugin-files/` is made if missing (owner-only) and the
 * owner's path checked, but the owner's own folder is left alone, so reading or starting leaves nothing on disk.
 */
export function preparedOwnerFilesBase(root: string, owner: string): string {
  const base = checkedOwnerFilesBase(root, owner);
  mkdirSync(dirname(base), { recursive: true, mode: 0o700 });
  assertOwnPath(root, base);
  return base;
}

/** A platform package's folder, made if missing. Its name is its own constant; one in a plugin's UUID form is refused before anything is made. */
export function ensurePlatformOwnerFilesBase(root: string, owner: string): string {
  if (isPluginUuid(owner)) {
    throw new ActionError("actions.input_invalid", "Platform owner folder cannot use a plugin UUID", { kind: "invalid", text_key: "common.error.invalid" });
  }
  return ensureOwnerFilesBase(root, owner);
}

/**
 * Removes the owner's folder and nothing else. A folder whose parent resolves outside the root is refused; a link is unlinked, never what
 * it points at.
 */
export function removeOwnerFiles(root: string, owner: string): void {
  const base = ownerFilesBase(root, owner);
  if (!lstatSync(base, { throwIfNoEntry: false })) return;
  const parent = realpathSync(dirname(base));
  if (parent !== join(root, OWNER_FILES_DIRECTORY) || !(parent + sep).startsWith(root + sep)) {
    throw new ActionError("actions.forbidden", "Owner folder points outside its space", { kind: "forbidden", text_key: "workbench.storage.error.folder-outside" });
  }
  rmSync(base, { recursive: true, force: true });
}
