import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * What a path takes: a file's size, a link's own size (it is never followed), or everything in a folder apart from the paths in `except`.
 * Something that is not there, or goes while it is measured, takes nothing; anything else that cannot be read throws. One entry is looked at
 * after another, so a large folder never fills the thread pool the Host's other file work waits in.
 */
export async function bytesIn(path: string, options: { readonly signal?: AbortSignal; readonly except?: ReadonlySet<string> } = {}): Promise<number> {
  options.signal?.throwIfAborted();
  try {
    const info = await lstat(path);
    if (!info.isDirectory()) return info.size;
    let total = 0;
    for (const name of await readdir(path)) {
      const inner = join(path, name);
      if (!options.except?.has(inner)) total += await bytesIn(inner, options);
    }
    return total;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}
