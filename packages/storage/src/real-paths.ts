import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * One name per Home, however its path is spelled: through a link above it (macOS `/var` and `/private/var`), in another case on a
 * case-insensitive disk, and the same name before the folder is made as after. A key for tables and registries, never a check: what
 * cannot be read keeps its resolved spelling, and nothing is refused. Whether a path is inside a folder is `isPathInsideRoot`'s answer.
 * The key is in the disk's own letter case, while `resolveHomeDirectory` and `realPathThroughExisting` keep the case that was typed: never
 * compare the two as strings, and give other owners the Home's path, not its key.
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
