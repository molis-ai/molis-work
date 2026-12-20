import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/** Canonicalizes a Home path by resolving relative segments and symlinks when present on disk. */
export function canonicalHomePath(home: string): string {
  const resolved = resolve(home);
  try { return realpathSync(resolved); } catch { return resolved; }
}
