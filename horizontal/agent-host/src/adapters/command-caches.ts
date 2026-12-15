import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { hitsHardSensitive } from "@prologue/sdk";

/**
 * The package managers' caches every sandboxed command may write (decision 99): sandboxed commands read and run the whole disk and
 * write only their workspace, their own temporary directory and these caches. Only caches that exist now, and none the Host would
 * refuse (the home directory or anything above it, the Host's store, a `.git` or `node_modules` tree, a protected path). A cache
 * that is, holds or sits in a PATH entry is never writable: a command could plant a program the person later runs outside the
 * sandbox (pnpm's global bin lives in its home, so only its store is a cache).
 */
export function commandCaches(input: { readonly path: string | undefined; readonly storageRoot: string; readonly home?: string; readonly platform?: NodeJS.Platform }) {
  const real = (path: string) => { try { return statSync(path).isDirectory() ? realpathSync(path) : undefined; } catch { return undefined; } };
  const within = (path: string, root: string) => path === root || path.startsWith(root + "/");
  const home = real(input.home ?? homedir());
  const store = real(input.storageRoot) ?? input.storageRoot;
  const onPath = (input.path ?? "").split(":").filter(entry => isAbsolute(entry)).flatMap(entry => real(entry) ?? []);
  const writable = (path: string | undefined): path is string => path !== undefined && home !== undefined && !within(home, path)
    && !within(path, store) && !within(store, path) && !hitsHardSensitive(path)
    && !segments(path).some(part => part === ".git" || part === "node_modules")
    && !onPath.some(dir => within(dir, path) || within(path, dir));
  const caches: string[] = [];
  if (home) for (const relative of PACKAGE_CACHES[input.platform ?? process.platform] ?? PACKAGE_CACHES.linux!) {
    const cache = real(join(home, relative));
    if (writable(cache) && !caches.includes(cache)) caches.push(cache);
  }
  return { commandCaches: caches };
}

const segments = (path: string) => path.toLowerCase().split("/");
/** The package managers' caches under the home directory, as each platform keeps them. */
const PACKAGE_CACHES: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  darwin: [".npm", "Library/pnpm/store", "Library/Caches/pnpm", "Library/Caches/pip", "Library/Caches/Yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", "Library/Caches/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
  linux: [".npm", ".local/share/pnpm/store", ".cache/pnpm", ".cache/pip", ".cache/yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", ".cache/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
};
