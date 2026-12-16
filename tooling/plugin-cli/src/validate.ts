import { readdir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";
import { manifestAdvisories, parsePluginManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { declaresOnly, PLUGIN_PACKAGE_FILES, pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TranslationIssue } from "@molis-ai/molis-work-translation-check";
import { developmentFileReader, readFileOrNull, readWithinLimit } from "./project-reader.js";

/** Return the effective manifest. An authoring caller may also collect notes about the JSON as written and any readable code. */
export async function validatePluginManifestFile(filePath: string, report?: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginManifest> {
  const read = await developmentFileReader(dirname(filePath));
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

// Authored sources do not count towards the package limit. A partial scan still checks every declared locale.
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;

export async function validatePluginLocaleFiles(filePath: string, manifest: PluginManifest, packed?: ReadonlyMap<string, string>): Promise<readonly TranslationIssue[]> {
  const directory = await realpath(dirname(filePath));
  const texts = new Map(packed);
  if (!packed) {
    const read = await developmentFileReader(directory);
    for (const path of pluginLocaleFilePaths(manifest)) {
      const bytes = await readFileOrNull(read, path);
      if (bytes) texts.set(path, bytes.toString("utf8"));
    }
  }
  if (declaresOnly(manifest)) return validateTranslations(manifest, texts);

  const { isSourceDirectory, isSourceFile } = await import("@molis-ai/molis-work-translation-check");
  let remaining = MAX_SOURCE_BYTES;
  const notes: TranslationIssue[] = [];
  async function collect(folder: string) {
    for (const item of await readdir(join(directory, folder), { withFileTypes: true })) {
      const path = folder ? folder + "/" + item.name : item.name;
      if (item.isDirectory() && isSourceDirectory(item.name)) await collect(path);
      else if (item.isFile() && isSourceFile(path)) {
        const bytes = await readWithinLimit(directory, path, remaining);
        if (!bytes) {
          notes.push({ file: path, locale: "", key: null, blocking: false, code: "ui.locale_scan_limit",
            reason: `Skipped source in ${folder || "."} exceeding the 64 MiB scan budget.`, fix: "Move generated files to dist/." });
          continue;
        }
        remaining -= bytes.length;
        texts.set(path, bytes.toString("utf8"));
      }
    }
  }
  await collect("");
  return [...notes, ...await validateTranslations(manifest, texts)];
}

/** Check the exact language files being packaged, with authored sources only for code plugins. */
export async function validateTranslations(manifest: PluginManifest, texts: ReadonlyMap<string, string>): Promise<readonly TranslationIssue[]> {
  const { checkPluginTranslations } = await import("@molis-ai/molis-work-translation-check");
  const issues = checkPluginTranslations({ files: [...texts.keys()], read: file => texts.get(file) ?? null }, manifest);
  const blocking = issues.filter(issue => issue.blocking);
  if (blocking.length) {
    const message = blocking.map(({ file, key, reason, fix }) => `${file} ${key ?? ""}: ${reason} ${fix}`).join("\n");
    throw pluginErrors.package_invalid(message, undefined, { locale_problems: blocking });
  }
  return issues;
}
