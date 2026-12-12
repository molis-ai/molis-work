import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";
import { manifestAdvisories, parsePluginManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { declaresOnly, PLUGIN_PACKAGE_FILES, pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TranslationIssue } from "@molis-ai/molis-work-translation-check";
import { packageFileReader, readFileOrNull } from "./project-reader.js";

/** Return the effective manifest. An authoring caller may also collect notes about the JSON as written and any readable code. */
export async function validatePluginManifestFile(filePath: string, report?: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginManifest> {
  const read = await packageFileReader(dirname(filePath));
  const authored: unknown = JSON.parse((await read(basename(filePath))).toString("utf8"));
  const manifest = parsePluginManifest(authored);
  if (report) {
    const files = new Map<string, string>();
    if (!declaresOnly(manifest)) {
      const entries = manifest.entrypoints.map(({ entrypoint }) => entrypoint.replace(/^\.\//u, ""));
      for (const path of new Set([...entries, PLUGIN_PACKAGE_FILES.client])) {
        const bytes = await read(path).catch(() => null);
        if (bytes) files.set(path, bytes.toString("utf8"));
      }
    }
    report(manifestAdvisories(authored, files));
  }
  return manifest;
}

/** Scan authored sources, never dependencies, generated bundles or symlink targets. Only declared locales are read. */
export async function validatePluginLocaleFiles(filePath: string, manifest: PluginManifest, packed?: ReadonlyMap<string, string>): Promise<readonly TranslationIssue[]> {
  // Load the TypeScript parser only for author commands, never at app startup.
  const { checkPluginTranslations, isSourceDirectory, isSourceFile } = await import("@molis-ai/molis-work-translation-check");
  const directory = dirname(filePath);
  const read = await packageFileReader(directory);
  const texts = new Map(packed);
  if (!packed) for (const path of pluginLocaleFilePaths(manifest)) {
    const bytes = await readFileOrNull(read, path);
    if (bytes) texts.set(path, bytes.toString("utf8"));
  }
  async function collect(folder: string) {
    for (const item of await readdir(join(directory, folder), { withFileTypes: true })) {
      const path = folder ? folder + "/" + item.name : item.name;
      if (item.isDirectory() && isSourceDirectory(item.name)) await collect(path);
      else if (item.isFile() && isSourceFile(path)) texts.set(path, (await read(path)).toString("utf8"));
    }
  }
  await collect("");
  const issues = checkPluginTranslations({ files: [...texts.keys()], read: file => texts.get(file) ?? null }, manifest);
  const blocking = issues.filter(issue => issue.blocking);
  if (blocking.length) {
    const message = blocking.map(({ file, key, reason, fix }) => `${file} ${key ?? ""}: ${reason} ${fix}`).join("\n");
    throw pluginErrors.package_invalid(message, { locale_problems: blocking });
  }
  return issues;
}
