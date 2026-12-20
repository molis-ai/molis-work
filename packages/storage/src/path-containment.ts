import { realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPathWithin } from "./path-within.js";

function canonicalizePath(targetPath: string): string | null {
  if (!targetPath || targetPath.includes("\0")) return null;
  const resolved = resolve(targetPath);
  try {
    return realpathSync.native(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") return null;
  }
  const missing: string[] = [];
  let current = resolved;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return null;
    missing.unshift(current.slice(parent.endsWith(sep) ? parent.length : parent.length + sep.length));
    current = parent;
    try {
      const ancestor = realpathSync.native(current);
      return resolve(ancestor, join(...missing));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return null;
    }
  }
}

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
 * Whether `candidatePath` lies at or inside `rootPath` after resolving symlinks (`realpathSync.native`)
 * and normalizing relative segments. Fails closed on NUL bytes, broken permissions, symlink loops,
 * sibling prefix collisions (`/root-evil`), or escaping symlinks.
 */
export function isPathInsideRoot(rootPath: string, candidatePath: string): boolean {
  const canonicalRoot = canonicalizePath(rootPath);
  const canonicalCandidate = canonicalizePath(candidatePath);
  if (canonicalRoot === null || canonicalCandidate === null) return false;
  return isPathWithin(canonicalRoot, canonicalCandidate);
}
