import { PLUGIN_PACKAGE_FILES, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertPluginLocales, assertPluginPackagePath, parsePluginPackage, pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";
import { agentPromptPath, manifestAdvisories, manifestSvgIconPaths, parsePluginPackageManifest, skillTranslationPath, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bundlePluginEntry } from "./bundle-entry.js";

export async function readPluginPackageFile(file: string): Promise<PluginPackageBundle> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Plugin bundle 必须为不超过 64 MiB 的普通文件");
  return parsePluginPackage(JSON.parse(await readFile(file, "utf8")) as unknown);
}

export async function writePluginPackageFile(file: string, bundle: PluginPackageBundle): Promise<void> {
  const encoded = JSON.stringify(bundle, null, 2) + "\n";
  if (Buffer.byteLength(encoded) > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Plugin bundle 超过 64 MiB");
  await writeFile(file, encoded, { flag: "wx" });
}

/** Reads only explicitly named regular files below one package root. */
export async function packageFileReader(directory: string): Promise<(name: string, limit?: number) => Promise<Buffer>> {
  const root = await realpath(directory);
  let bytesRead = 0;
  return async (name: string, limit = SKILL_LIMITS.packageBytes): Promise<Buffer> => {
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
      if (!stat.isFile() || stat.size > limit || bytesRead + stat.size > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Plugin 文件或总量超过大小限制");
      const buffer = Buffer.alloc(stat.size + 1), { bytesRead: length } = await handle.read(buffer, 0, buffer.length, 0);
      if (length !== stat.size) throw pluginErrors.package_invalid("Plugin 文件在读取时改变");
      bytesRead += length;
      return buffer.subarray(0, length);
    } finally { await handle.close(); }
  };
}

/** A declared language's file, or `null` when it is not there: the rules in `locale-packs.ts` say what that means. A link or anything else that is no plain file is still refused. */
export async function readLocaleFileOrNull(read: Awaited<ReturnType<typeof packageFileReader>>, name: string): Promise<Buffer | null> {
  return readFileOrNull(read, name);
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
    if (bundled.byteLength > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Plugin 打包后入口超过大小限制：" + packagedPath);
    return { path: packagedPath, content_base64: bundled.toString("base64") };
  };
  const files: PluginPackageBundle["payload"]["files"] = [manifestFile];
  const entry = await resolveEntry(PLUGIN_PACKAGE_FILES.entry, "src/index.ts", "node", true);
  if (entry) files.push(entry);
  const client = await resolveEntry(PLUGIN_PACKAGE_FILES.client, "src/client.ts", "browser", false);
  if (client) files.push(client);
  const packedPaths = new Set(files.map(item => item.path));
  const addTextFile = async (path: string, required: boolean): Promise<void> => {
    if (packedPaths.has(path)) return;
    const bytes = required ? await read(path) : await readFileOrNull(read, path);
    if (bytes === null) return;
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw pluginErrors.package_invalid(path + " 不是有效的 UTF-8"); }
    packedPaths.add(path);
    files.push({ path, content_base64: bytes.toString("base64") });
  };
  // Package declared agent prompts (`prompts/<prompt_id>.md` + optional per-locale translations) using the shared `agentPromptPath`.
  const locales = manifest.ui?.locales?.available ?? [];
  for (const prompt of manifest.agent?.prompts ?? []) {
    await addTextFile(agentPromptPath(prompt.prompt_id), true);
    for (const locale of locales) await addTextFile(agentPromptPath(prompt.prompt_id, locale), false);
  }
  // Package declared skill methods (`manifest.methods` & `manifest.agent.skills`: `skills/<skill_id>/SKILL.md`, translations, and resources).
  for (const skill of [...(manifest.methods ?? []), ...(manifest.agent?.skills ?? [])]) {
    for (const path of [...(skill.body ? [skill.body] : []), ...(skill.locales ?? []).map(locale => skillTranslationPath(skill.skill_id, locale)),
      ...(skill.resources ?? []).map(resource => resource.path)]) {
      if (packedPaths.has(path)) continue;
      packedPaths.add(path);
      files.push(await file(path));
    }
  }
  // Package declared SVG icons (`ui.icon`, `ui.views[].icon`, `ui.views[].toolbar_actions[].icon`, Decision 87 A3).
  for (const svgPath of manifestSvgIconPaths(manifest)) {
    await addTextFile(svgPath, true);
  }
  // The Manifest already says which language files ship; nothing has to repeat them.
  await packDeclaredLocales(manifest, files, read);
  const bundle = parsePluginPackage({ payload: { manifest, files } });
  if (report) {
    report(manifestAdvisories(manifest, authoredSources));
  }
  return bundle;
}
