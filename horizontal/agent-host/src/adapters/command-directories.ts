import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { hitsHardSensitive } from "@prologue/sdk";

/**
 * What every sandboxed command may use beyond its workspace (decisions 98 and 99, 2026-12-14): the toolchains on the PATH it is
 * given, to read and run, and the package managers' caches, to read and write. A toolchain is the parent of each `bin` entry on
 * that PATH, or that `bin` directory alone where the parent may not be named (the home directory or anything above it) or holds one
 * of the caches (the Host keeps the two apart). The operating system's own trees are left to the sandbox; package-manager trees
 * such as `/opt/homebrew` and `/usr/local` are named like any other, since the sandbox reads only parts of them. Only directories that exist now, and none the
 * Host would refuse (a `.git` tree, a protected path, the Host's store or anything holding it); protected files inside them stay
 * denied by the Host.
 */
export function commandDirectories(input: { readonly path: string | undefined; readonly storageRoot: string; readonly home?: string; readonly platform?: NodeJS.Platform }) {
  const real = (path: string) => { try { return statSync(path).isDirectory() ? realpathSync(path) : undefined; } catch { return undefined; } };
  const within = (path: string, root: string) => path === root || path.startsWith(root + "/");
  const home = real(input.home ?? homedir());
  const store = real(input.storageRoot) ?? input.storageRoot;
  const system = (path: string) => SYSTEM_TREES.some(tree => within(path, tree)) && !within(path, "/usr/local");
  const usable = (path: string | undefined, write: boolean): path is string => path !== undefined && path !== "/"
    && !(home !== undefined && within(home, path)) && !system(path) && !within(path, store) && !within(store, path)
    && !hitsHardSensitive(path) && !segments(path).includes(".git") && !(write && segments(path).includes("node_modules"));
  const caches: string[] = [];
  const onPath = (input.path ?? "").split(":").filter(entry => isAbsolute(entry)).flatMap(entry => real(entry) ?? []);
  if (home) for (const relative of PACKAGE_CACHES[input.platform ?? process.platform] ?? PACKAGE_CACHES.linux!) {
    const cache = real(join(home, relative));
    // A writable directory that is, holds or sits in a PATH entry would let a command plant a program the person later runs
    // outside the sandbox (pnpm's global bin lives in its home), so such a cache is not made writable.
    if (usable(cache, true) && !caches.includes(cache) && !onPath.some(dir => within(dir, cache) || within(cache, dir))) caches.push(cache);
  }
  const overlapsCache = (dir: string) => caches.some(cache => within(cache, dir) || within(dir, cache));
  const toolchains: string[] = [];
  for (const entry of (input.path ?? "").split(":")) {
    if (!isAbsolute(entry) || basename(entry) !== "bin") continue;
    const prefix = real(dirname(entry)), bin = real(entry);
    if (bin === undefined || system(bin)) continue;
    const chosen = usable(prefix, false) && !overlapsCache(prefix) ? prefix : bin;
    if (usable(chosen, false) && !overlapsCache(chosen) && !toolchains.includes(chosen)) toolchains.push(chosen);
  }
  // One inside another is already covered by the outer one.
  return { commandToolchains: toolchains.filter(dir => !toolchains.some(other => other !== dir && within(dir, other))), commandCaches: caches };
}

const segments = (path: string) => path.toLowerCase().split("/");
/** The operating system's own trees: the sandbox reads what commands need from them. `/usr/local` is not one of them. */
const SYSTEM_TREES: readonly string[] = ["/usr", "/bin", "/sbin", "/System", "/Library", "/Applications"];
/** The package managers' caches under the home directory, as each platform keeps them. */
const PACKAGE_CACHES: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  darwin: [".npm", "Library/pnpm/store", "Library/Caches/pnpm", "Library/Caches/pip", "Library/Caches/Yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", "Library/Caches/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
  linux: [".npm", ".local/share/pnpm/store", ".cache/pnpm", ".cache/pip", ".cache/yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", ".cache/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
};
