import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { assertPluginLocales, pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";
import { manifestAdvisories, parsePluginManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import type { LocaleSetProblem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { declaresOnly, PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { packageFileReader, readLocaleFileOrNull } from "./package-files.js";

/** Return the effective manifest. An authoring caller may also collect notes about the JSON as written and any readable code. */
export async function validatePluginManifestFile(filePath: string, report?: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginManifest> {
  const authored: unknown = JSON.parse(await readFile(filePath, "utf8"));
  const manifest = parsePluginManifest(authored);
  if (report) {
    const files = new Map<string, string>();
    if (!declaresOnly(manifest)) {
      const read = await packageFileReader(dirname(filePath)).catch(() => null);
      const entries = manifest.entrypoints.map(({ entrypoint }) => entrypoint.replace(/^\.\//u, ""));
      if (read) for (const path of new Set([...entries, PLUGIN_PACKAGE_FILES.client])) {
        const bytes = await read(path).catch(() => null);
        if (bytes) files.set(path, bytes.toString("utf8"));
      }
    }
    report(manifestAdvisories(authored, files));
  }
  return manifest;
}

/** Validates every language file declared in `ui.locales.available` (e.g. en/zh/ja) beside a Manifest under packaging rules. Refuses blocking issues and returns non-blocking notes. */
export async function validatePluginLocaleFiles(filePath: string, manifest: PluginManifest): Promise<readonly LocaleSetProblem[]> {
  const paths = pluginLocaleFilePaths(manifest);
  if (paths.length === 0) return [];
  const read = await packageFileReader(dirname(filePath));
  const texts = new Map(await Promise.all(paths.map(async (path) => [path, (await readLocaleFileOrNull(read, path))?.toString("utf8") ?? null] as const)));
  return assertPluginLocales(manifest, (path) => texts.get(path) ?? null);
}
