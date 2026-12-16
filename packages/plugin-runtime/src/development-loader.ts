import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readFileSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parsePluginManifest, promptBodyPath, readPackagedPrompts, refuseDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginLocaleFilePaths, pluginLocaleReader, type PluginLocaleManifest, type PluginLocaleReader } from "./locale-packs.js";
import { assertPluginPackagePath } from "./package-verification.js";

function assertInsideProject(root: string, file: string, what: string): void {
  const relativePath = relative(root, file);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) throw pluginErrors.package_invalid(`${what} escapes the project directory`, { key: "common.error.invalid" });
}

/** A local project's Manifest alone, parsed as installation parses it; no code of the project is loaded. */
export async function readDevelopmentManifest(directory: string): Promise<PluginManifest> {
  return parsePluginManifest(JSON.parse(await readFile(join(await realpath(directory), "manifest.json"), "utf8")) as unknown);
}

/** Caller must have explicit authority to execute local source; this is not signed-package installation. */
export async function loadDevelopmentPlugin(directory: string): Promise<PluginDefinition> {
  const root = await realpath(directory);
  const manifest = await readDevelopmentManifest(root);
  const entry = manifest.entrypoints.find(value => value.deployment === "local");
  if (!entry) throw pluginErrors.package_invalid("Development package has no local entrypoint", { key: "common.error.invalid" });
  const file = entry.entrypoint.replace(/^\.\//u, "");
  assertPluginPackagePath(file);
  const entryPath = await realpath(join(root, file));
  assertInsideProject(root, entryPath, "Development entrypoint");
  const imported = await import(pathToFileURL(entryPath).href) as { default?: PluginDefinition };
  const definition = imported.default;
  if (!definition || typeof definition.start !== "function" || !isDeepStrictEqual(definition.manifest, manifest)) {
    throw pluginErrors.package_invalid("Development entrypoint must default-export a definition matching its manifest", { key: "common.error.invalid" });
  }
  if (!manifest.prompts?.length) return definition;
  const files = new Map<string, Uint8Array>();
  for (const { prompt_id } of manifest.prompts) {
    const path = promptBodyPath(prompt_id);
    assertPluginPackagePath(path);
    const file = await realpath(join(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!file) continue;
    assertInsideProject(root, file, "Prompt");
    files.set(path, await readFile(file));
  }
  const { bodies, problems } = readPackagedPrompts(manifest, files);
  if (problems.length) refuseDeclarations(problems);
  return { ...definition, prompt_bodies: bodies };
}

/**
 * The languages of a local project, from its directory. Where each file really is gets settled here, so a file that is missing or a link that leaves the project stops
 * the run when it starts, rather than when a word first asks for it. The contents are still read the first time a language is used, and a language not used is not read.
 */
export async function loadDevelopmentLocalePacks(directory: string, manifest: PluginLocaleManifest): Promise<PluginLocaleReader | null> {
  const root = await realpath(directory);
  const located = new Map<string, string>();
  for (const path of pluginLocaleFilePaths(manifest)) {
    assertPluginPackagePath(path);
    const file = await realpath(join(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw pluginErrors.package_invalid("Declared locale file is missing from the development package", { key: "common.error.invalid" });
      throw error;
    });
    assertInsideProject(root, file, "Locale file");
    located.set(path, file);
  }
  return pluginLocaleReader(manifest, (path) => {
    const file = located.get(path);
    return file === undefined ? null : readFileSync(file, "utf8");
  });
}
