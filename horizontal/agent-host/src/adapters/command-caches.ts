import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { stripNtfsPathDecorations } from "./prologue-protected-paths.js";

/**
 * The package managers' caches every sandboxed command may write (decision 99): sandboxed commands read and run the whole disk and
 * write only their workspace, their own temporary directory and these caches. Only caches that exist now, and none the Host would
 * refuse (the home directory or anything above it, the Host's store, a `.git` or `node_modules` tree, a protected path). A cache
 * that is, holds or sits in a PATH entry is never writable: a command could plant a program the person later runs outside the
 * sandbox (pnpm's global bin lives in its home, so only its store is a cache).
 */
export function commandCaches(input: { readonly path: string | undefined; readonly storageRoot: string; readonly home?: string; readonly platform?: NodeJS.Platform }) {
  const realpathNative = realpathSync.native ?? realpathSync;
  const platform = input.platform ?? process.platform;
  const fold = (p: string) => {
    const slash = platform === "win32" ? p.replaceAll("\\", "/") : p;
    return platform === "darwin" || platform === "win32" ? slash.toLowerCase() : slash;
  };
  const realDir = (target: string) => { try { return statSync(target).isDirectory() ? realpathNative(target) : undefined; } catch { return undefined; } };
  const canonicalPath = (target: string): string | undefined => {
    let current = resolve(target);
    const missing: string[] = [];
    for (;;) {
      try {
        const resolved = realpathNative(current);
        return missing.length ? join(resolved, ...missing.reverse()) : resolved;
      } catch {
        const parent = dirname(current);
        if (parent === current) return undefined;
        missing.push(current.slice(parent.length + (parent.endsWith("/") || parent.endsWith("\\") ? 0 : 1)));
        current = parent;
      }
    }
  };
  const within = (candidate: string, root: string) => {
    const a = fold(candidate), b = fold(root);
    return a === b || a.startsWith(b.endsWith("/") ? b : `${b}/`);
  };
  const home = realDir(input.home ?? homedir());
  const store = canonicalPath(input.storageRoot) ?? input.storageRoot;
  const pathEntries = (input.path ?? "").split(platform === "win32" ? ";" : ":")
    .filter(entry => isAbsolute(entry))
    .flatMap(entry => canonicalPath(entry) ?? entry);
  const writable = (candidate: string | undefined): candidate is string => candidate !== undefined && home !== undefined && !within(home, candidate)
    && !within(candidate, store) && !within(store, candidate)
    && !isCredentialPath(candidate) && !isCredentialPath(stripNtfsPathDecorations(candidate.replaceAll("\\", "/")))
    && !segments(candidate).some(part => part === ".git" || part === "node_modules")
    && !pathEntries.some(dir => within(dir, candidate) || within(candidate, dir));
  const caches: string[] = [];
  if (home) for (const relative of PACKAGE_CACHES[platform] ?? PACKAGE_CACHES.linux!) {
    const cache = realDir(join(home, relative));
    if (writable(cache) && !caches.includes(cache)) caches.push(cache);
  }
  return { commandCaches: caches };
}

const segments = (path: string) => stripNtfsPathDecorations(path.replaceAll("\\", "/")).toLowerCase().split("/");
/** The package managers' caches under the home directory, as each platform keeps them. */
const PACKAGE_CACHES: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  darwin: [".npm", "Library/pnpm/store", "Library/Caches/pnpm", "Library/Caches/pip", "Library/Caches/Yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", "Library/Caches/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
  linux: [".npm", ".local/share/pnpm/store", ".cache/pnpm", ".cache/pip", ".cache/yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", ".cache/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
};
