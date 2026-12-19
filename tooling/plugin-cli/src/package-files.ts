import { declaresOnly, PLUGIN_PACKAGE_FILES, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertPluginLocales, parsePluginPackage, pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";
import { codePackageFiles, manifestAdvisories, parsePluginPackageManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bundlePluginEntry } from "./bundle-entry.js";
import { packageFileReader, readFileOrNull } from "./project-reader.js";
import { validatePluginLocaleFiles } from "./validate.js";

const packageMiB = SKILL_LIMITS.packageBytes / (1024 * 1024);

export async function readPluginPackageFile(file: string): Promise<PluginPackageBundle> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Expected a regular plugin bundle within the size limit", { key: "workbench.plugin-cli.error.bundle-invalid", args: { limit: packageMiB } });
  return parsePluginPackage(JSON.parse(await readFile(file, "utf8")) as unknown);
}

export async function writePluginPackageFile(file: string, bundle: PluginPackageBundle): Promise<void> {
  const encoded = JSON.stringify(bundle, null, 2) + "\n";
  if (Buffer.byteLength(encoded) > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Encoded plugin bundle exceeds the size limit", { key: "workbench.plugin-cli.error.bundle-limit", args: { limit: packageMiB } });
  await writeFile(file, encoded, { flag: "wx" });
}

/** Keep the text of the exact bytes being packaged for the caller's locale check. */
export async function packDeclaredLocales(manifest: PluginPackageBundle["payload"]["manifest"], files: PluginPackageBundle["payload"]["files"], read: Awaited<ReturnType<typeof packageFileReader>>) {
  const source = new Map<string, string>();
  for (const file of pluginLocaleFilePaths(manifest)) {
    const present = files.find(({ path }) => path === file);
    const bytes = present ? Buffer.from(present.content_base64, "base64") : await readFileOrNull(read, file);
    if (bytes === null) continue;
    try { source.set(file, new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw pluginErrors.package_invalid("Locale file is not UTF-8", { key: "workbench.plugin-cli.error.utf-8", args: { file } }); }
    if (!present) files.push({ path: file, content_base64: bytes.toString("base64") });
  }
  return source;
}

/**
 * Packs a plugin project into the install format (`PLUGIN_PACKAGE_FILES`): `manifest.json`, the built `index.mjs`, an optional
 * `client.mjs` and its stylesheet `client.css`, the language files the Manifest declares, and the files its methods name. No other files are bundled: no `package.json`,
 * no glob, no lifecycle script, and a link or anything that is not a plain file below the project is refused.
 */
export async function packPluginProject(directory: string, output: string, report?: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginPackageBundle> {
  const { bundle } = await preparePluginProject(directory, "pack", report);
  await writePluginPackageFile(output, bundle);
  return bundle;
}

/** What `install` hands the Host for a source directory, under runtime validation rules. */
export async function bundlePluginProject(directory: string, report?: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginPackageBundle> {
  return (await preparePluginProject(directory, "install", report)).bundle;
}

export async function preparePluginProject(directory: string, mode: "pack" | "install", report?: (notes: readonly ManifestAdvisory[]) => void) {
  const read = await packageFileReader(directory);
  const file = async (path: string) => ({ path, content_base64: (await read(path)).toString("base64") });
  const manifestFile = await file(PLUGIN_PACKAGE_FILES.manifest);
  const manifest = parsePluginPackageManifest(JSON.parse(Buffer.from(manifestFile.content_base64, "base64").toString("utf8")) as unknown);
  const authoredSources = new Map<string, string>();
  const resolveEntry = async (packagedPath: string, tsFallback: string, target: "node" | "browser", required: boolean): Promise<{ path: string; content_base64: string } | null> => {
    const direct = await readFileOrNull(read, packagedPath);
    const sourcePath = direct !== null ? packagedPath : (await readFileOrNull(read, tsFallback)) !== null ? tsFallback : null;
    if (sourcePath === null) {
      if (required) await read(packagedPath);
      return null;
    }
    const raw = direct ?? await read(sourcePath);
    authoredSources.set(packagedPath, raw.toString("utf8"));
    const bundled = await bundlePluginEntry(directory, sourcePath, target);
    if (bundled.byteLength > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Bundled entry exceeds the package size limit", { key: "workbench.plugin-cli.error.entry-limit", args: { file: packagedPath, limit: packageMiB } });
    return { path: packagedPath, content_base64: bundled.toString("base64") };
  };
  const files: PluginPackageBundle["payload"]["files"] = [manifestFile];
  if (!declaresOnly(manifest)) {
    const entry = await resolveEntry(PLUGIN_PACKAGE_FILES.entry, "src/index.ts", "node", true);
    if (entry) files.push(entry);
    const client = await resolveEntry(PLUGIN_PACKAGE_FILES.client, "src/client.ts", "browser", false);
    if (client) files.push(client);
    // The pages' stylesheet sits in the project where it sits in the package, and is packed as written: plain CSS in UTF-8.
    const style = await readFileOrNull(read, PLUGIN_PACKAGE_FILES.style);
    if (style !== null) {
      const file = PLUGIN_PACKAGE_FILES.style;
      if (!style.length) throw pluginErrors.package_invalid("Plugin stylesheet is empty", { key: "workbench.plugin-cli.error.empty-file", args: { file } });
      try { new TextDecoder("utf-8", { fatal: true }).decode(style); }
      catch { throw pluginErrors.package_invalid("Plugin stylesheet is not UTF-8", { key: "workbench.plugin-cli.error.utf-8", args: { file } }); }
      files.push({ path: file, content_base64: style.toString("base64") });
    }
  }
  const packedPaths = new Set(files.map(item => item.path));
  const { prompts, methods, icons } = codePackageFiles(manifest);
  const addTextFile = async (path: string): Promise<void> => {
    if (packedPaths.has(path)) return;
    const bytes = await read(path);
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw pluginErrors.package_invalid("Plugin text file is not UTF-8", { key: "workbench.plugin-cli.error.utf-8", args: { file: path } }); }
    packedPaths.add(path);
    files.push({ path, content_base64: bytes.toString("base64") });
  };
  for (const path of prompts) await addTextFile(path);
  for (const path of methods) {
    if (packedPaths.has(path)) continue;
    packedPaths.add(path);
    files.push(await file(path));
  }
  for (const path of icons) await addTextFile(path);
  // The Manifest already says which language files ship; nothing has to repeat them.
  const localeTexts = await packDeclaredLocales(manifest, files, read);
  const localeNotes = mode === "pack"
    ? await validatePluginLocaleFiles(join(directory, PLUGIN_PACKAGE_FILES.manifest), manifest, localeTexts)
    : assertPluginLocales(manifest, path => localeTexts.get(path) ?? null);
  const bundle = parsePluginPackage({ payload: { manifest, files } });
  if (report) {
    report(manifestAdvisories(manifest, authoredSources));
  }
  return { bundle, localeNotes };
}
