import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { hitsHardSensitive } from "@prologue/sdk";

/**
 * What every sandboxed command may use beyond its workspace (decision 98, 2026-12-14): the toolchains on the PATH it is
 * given, to read and run, and the package managers' caches, to read and write. A toolchain is the parent of each `bin`
 * entry on that PATH — never the home directory itself, never a system prefix the sandbox already reads. Only directories
 * that exist now, and none the Host would refuse (a `.git` tree, a protected path, the Host's store or anything holding it);
 * protected files inside them stay denied by the Host.
 */
export function commandDirectories(input: { readonly path: string | undefined; readonly storageRoot: string; readonly home?: string; readonly platform?: NodeJS.Platform }) {
  const real = (path: string) => { try { return statSync(path).isDirectory() ? realpathSync(path) : undefined; } catch { return undefined; } };
  const home = real(input.home ?? homedir());
  const store = real(input.storageRoot) ?? input.storageRoot;
  const usable = (path: string | undefined, write: boolean): path is string => path !== undefined && path !== "/" && path !== home
    && !SYSTEM_PREFIXES.includes(path) && path !== store && !path.startsWith(store + "/") && !store.startsWith(path + "/")
    && !hitsHardSensitive(path) && !segments(path).includes(".git") && !(write && segments(path).includes("node_modules"));
  const toolchains = new Set<string>();
  for (const entry of (input.path ?? "").split(":")) {
    if (!isAbsolute(entry) || !/\/bin\/?$/.test(entry)) continue;
    const prefix = real(entry.replace(/\/bin\/?$/, "") || "/");
    if (usable(prefix, false)) toolchains.add(prefix);
  }
  const caches = new Set<string>();
  if (home) for (const relative of PACKAGE_CACHES[input.platform ?? process.platform] ?? PACKAGE_CACHES.linux!) {
    const cache = real(join(home, relative));
    if (usable(cache, true)) caches.add(cache);
  }
  return { commandToolchains: [...toolchains], commandCaches: [...caches] };
}

const segments = (path: string) => path.toLowerCase().split("/");
/** Read by the sandbox already; naming them again would only widen the grant. */
const SYSTEM_PREFIXES: readonly string[] = ["/usr", "/usr/local", "/opt/homebrew", "/bin", "/sbin"];
/** The package managers' caches under the home directory, as each platform keeps them. */
const PACKAGE_CACHES: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  darwin: [".npm", "Library/pnpm", "Library/Caches/pnpm", "Library/Caches/pip", "Library/Caches/Yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", "Library/Caches/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
  linux: [".npm", ".local/share/pnpm", ".cache/pnpm", ".cache/pip", ".cache/yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", ".cache/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
};
