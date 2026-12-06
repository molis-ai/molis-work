import { PLUGIN_PACKAGE_FILES, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertPluginLocales, assertPluginPackagePath, parsePluginPackage, pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";
import { manifestAdvisories, parsePluginPackageManifest, skillTranslationPath, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { UI_FILE_LIMITS } from "@molis-ai/molis-work-contracts/platform/ui";

const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

export async function readPluginPackageFile(file: string): Promise<PluginPackageBundle> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > MAX_BUNDLE_BYTES) throw pluginErrors.package_invalid("Plugin bundle 必须为不超过 64 MiB 的普通文件");
  return parsePluginPackage(JSON.parse(await readFile(file, "utf8")) as unknown);
}

export async function writePluginPackageFile(file: string, bundle: PluginPackageBundle): Promise<void> {
  const encoded = JSON.stringify(bundle, null, 2) + "\n";
  if (Buffer.byteLength(encoded) > MAX_BUNDLE_BYTES) throw pluginErrors.package_invalid("Plugin bundle 超过 64 MiB");
  await writeFile(file, encoded, { flag: "wx" });
}

/** Reads only explicitly named regular files below one package root. */
export async function packageFileReader(directory: string): Promise<(name: string, limit?: number) => Promise<Buffer>> {
  const root = await realpath(directory);
  let bytesRead = 0;
  return async (name: string, limit = MAX_BUNDLE_BYTES): Promise<Buffer> => {
    assertPluginPackagePath(name);
    const parts = name.split("/");
    let location = root;
    for (const [index, part] of parts.entries()) {
      location = join(location, part);
      const stat = await lstat(location);
      if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) {
        throw pluginErrors.package_invalid("打包不接受 symlink 或非普通文件");
      }
      if (index === parts.length - 1) {
        if (stat.size > limit) throw pluginErrors.package_invalid("Plugin 文件超过大小限制：" + name);
      }
    }
    const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit || bytesRead + stat.size > MAX_BUNDLE_BYTES) throw pluginErrors.package_invalid("Plugin 文件或总量超过大小限制");
      const buffer = Buffer.alloc(stat.size + 1), { bytesRead: length } = await handle.read(buffer, 0, buffer.length, 0);
      if (length !== stat.size) throw pluginErrors.package_invalid("Plugin 文件在读取时改变");
      bytesRead += length;
      return buffer.subarray(0, length);
    } finally { await handle.close(); }
  };
}

/** A declared language's file, or `null` when it is not there: the rules in `locale-packs.ts` say what that means. A link or anything else that is no plain file is still refused. */
export async function readLocaleFileOrNull(read: Awaited<ReturnType<typeof packageFileReader>>, name: string): Promise<Buffer | null> {
  return readFileOrNull(read, name, UI_FILE_LIMITS.locale);
}

/** An optional file, or `null` when it is not there; a link or anything else that is no plain file is still refused. */
async function readFileOrNull(read: Awaited<ReturnType<typeof packageFileReader>>, name: string, limit?: number): Promise<Buffer | null> {
  try {
    return await read(name, limit);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A packer reads precisely the locale files the parsed Manifest names. Every packer and the direct developer path use the same rules. */
export async function packDeclaredLocales(manifest: PluginPackageBundle["payload"]["manifest"], files: PluginPackageBundle["payload"]["files"], read: Awaited<ReturnType<typeof packageFileReader>>): Promise<void> {
  const source = new Map<string, string>();
  for (const file of pluginLocaleFilePaths(manifest)) {
    const present = files.find(({ path }) => path === file);
    const bytes = present ? Buffer.from(present.content_base64, "base64") : await readLocaleFileOrNull(read, file);
    if (bytes === null) continue;
    try { source.set(file, new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw pluginErrors.package_invalid(file + " 不是有效的 UTF-8"); }
    if (!present) files.push({ path: file, content_base64: bytes.toString("base64") });
  }
  assertPluginLocales(manifest, file => source.get(file) ?? null);
}

/**
 * Packs a plugin project into the install format (`PLUGIN_PACKAGE_FILES`): `manifest.json`, the built `index.mjs`, an optional
 * `client.mjs`, the language files the Manifest declares, and the files its methods name. Nothing else is read: no `package.json`,
 * no glob, no lifecycle script, and a link or anything that is not a plain file below the project is refused.
 */
export async function packPluginProject(directory: string, output: string, report?: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginPackageBundle> {
  const bundle = await bundlePluginProject(directory, report);
  await writePluginPackageFile(output, bundle);
  return bundle;
}

/** The package `packPluginProject` writes, made in memory: what `install` hands the Host for a source directory. */
export async function bundlePluginProject(directory: string, report?: (notes: readonly ManifestAdvisory[]) => void): Promise<PluginPackageBundle> {
  const read = await packageFileReader(directory);
  const file = async (path: string) => ({ path, content_base64: (await read(path)).toString("base64") });
  const files = [await file(PLUGIN_PACKAGE_FILES.manifest), await file(PLUGIN_PACKAGE_FILES.entry)];
  const client = await readFileOrNull(read, PLUGIN_PACKAGE_FILES.client);
  if (client !== null) files.push({ path: PLUGIN_PACKAGE_FILES.client, content_base64: client.toString("base64") });
  const manifest = parsePluginPackageManifest(JSON.parse(Buffer.from(files[0]!.content_base64, "base64").toString("utf8")) as unknown);
  for (const method of manifest.methods ?? []) {
    for (const path of [...(method.body ? [method.body] : []), ...(method.locales ?? []).map(locale => skillTranslationPath(method.skill_id, locale)),
      ...(method.resources ?? []).map(resource => resource.path)]) files.push(await file(path));
  }
  // The Manifest already says which language files ship; nothing has to repeat them.
  await packDeclaredLocales(manifest, files, read);
  const bundle = parsePluginPackage({ payload: { manifest, files } });
  if (report) {
    const sources = new Map<string, string>();
    for (const { path, content_base64 } of files) {
      if (path === PLUGIN_PACKAGE_FILES.entry || path === PLUGIN_PACKAGE_FILES.client) sources.set(path, Buffer.from(content_base64, "base64").toString("utf8"));
    }
    report(manifestAdvisories(manifest, sources));
  }
  return bundle;
}
