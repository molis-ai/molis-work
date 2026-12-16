import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginLocaleFilePaths, type PluginLocaleRead } from "@molis-ai/molis-work-plugin-runtime";

/**
 * A name from the Host's build registry, not the plugin's Manifest or a browser request. It may name an export of the package (Shelf's
 * runtime is `@molis-ai/molis-work-module-shelf/surface`, 44B): the directory is the package's own, whose name is the specifier's first part.
 */
export function registeredPackageDirectory(name: string): string {
  const root = name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/");
  let directory = dirname(fileURLToPath(import.meta.resolve(name)));
  for (;;) {
    const file = join(directory, "package.json");
    if (existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as { name?: unknown }).name === root) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error("Registered plugin package directory missing");
    directory = parent;
  }
}

export function registeredPluginLocaleFiles(packageName: string, manifest: PluginManifest): PluginLocaleRead {
  const allowed = new Set(pluginLocaleFilePaths(manifest)), sources = new Map<string, string | null>();
  let directory: string | undefined;
  return path => {
    if (!allowed.has(path)) return null;
    if (sources.has(path)) return sources.get(path)!;
    const file = join(directory ??= registeredPackageDirectory(packageName), path);
    const source = existsSync(file) ? readFileSync(file, "utf8") : null;
    sources.set(path, source);
    return source;
  };
}
