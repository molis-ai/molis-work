import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPathWithin } from "./path-within.js";

/**
 * Resolves `targetPath` through its deepest existing ancestor using `realpathSync.native` so symlinked
 * aliases (e.g. `/var` vs `/private/var`) canonicalize identically even before the target exists.
 * Fails closed on NUL bytes and rethrows non-`ENOENT`/non-`ENOTDIR` errors such as `ELOOP` or `EACCES`.
 */
export function canonicalHomePath(targetPath: string): string {
  if (!targetPath || targetPath.includes("\0")) {
    throw new ActionError("actions.forbidden", "Invalid path", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  const resolved = resolve(targetPath);
  try {
    return realpathSync.native(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  const missing: string[] = [];
  let current = resolved;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return resolved;
    missing.unshift(current.slice(parent.endsWith(sep) ? parent.length : parent.length + sep.length));
    current = parent;
    try {
      const ancestor = realpathSync.native(current);
      return resolve(ancestor, join(...missing));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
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
 * root that points elsewhere resolves outside it. Only "not there yet" is passed over; any other failure is thrown, so the write is refused.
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
 * sibling prefix collisions (`/root-evil`), or escaping symlinks.
 */
export function isPathInsideRoot(rootPath: string, candidatePath: string): boolean {
  try { return isPathWithin(canonicalHomePath(rootPath), canonicalHomePath(candidatePath)); }
  catch { return false; }
}
