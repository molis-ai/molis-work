import { constants, existsSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  declaresOnly, PLUGIN_PACKAGE_FILES, pluginErrors,
  type ContentPackageDraft, type PluginLocalesDeclaration, type PluginManifest, type PluginPackageBundle, type PluginPackagePayload,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { assertPluginLocales, assertPluginPackagePath, parsePluginPackage, pluginLocaleFilePaths } from "@molis-ai/molis-work-plugin-runtime";
import {
  blueprintFilePath, codePackageFiles, completeContentPackagePayload, contentPackageDraft, manifestAdvisories,
  parsePluginManifest, parsePluginPackageManifest, skillFromFolder, type ManifestAdvisory,
} from "@molis-ai/molis-work-plugin-sdk";
import type { TranslationIssue } from "@molis-ai/molis-work-translation-check";

// ── Shared path, file-reading, and UTF-8 helpers ──────────────────────────────────────────────────

const packageMiB = SKILL_LIMITS.packageBytes / (1024 * 1024);
// Authored sources do not count towards the package limit. A partial scan still checks every declared locale.
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

function decodeUtf8(bytes: Uint8Array, file: string, message: string): string {
  try { return utf8Decoder.decode(bytes); }
  catch { throw pluginErrors.package_invalid(message, { key: "workbench.plugin-cli.error.utf-8", args: { file } }); }
}

const symlinkError = (file: string) =>
  pluginErrors.package_invalid("Skill pack contains a symlink", { key: "workbench.plugin-cli.error.symlink", args: { file } });

async function assertDirectory(path: string, displayName: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) throw symlinkError(displayName);
  if (!stat.isDirectory()) throw pluginErrors.package_invalid("Skill pack entry is not a directory", { key: "workbench.plugin-cli.error.regular-file", args: { file: displayName } });
}

// Development follows the Host's real-path rule. Packing always checks the authored path itself.
async function developmentFileReader(directory: string) {
  const root = await realpath(directory);
  const read = await packageFileReader(root);
  return async (name: string) => {
    assertPluginPackagePath(name);
    const target = relative(root, await realpath(join(root, name)));
    if (isAbsolute(target) || target === ".." || target.startsWith(`..${sep}`)) {
      throw pluginErrors.package_invalid("Development file resolves outside the project", { key: "workbench.plugin-cli.error.outside-project", args: { file: name } });
    }
    return read(target.split(sep).join("/"));
  };
}

/** Reads only explicitly named regular files below one package root. */
async function packageFileReader(directory: string) {
  const root = await realpath(directory);
  let bytesRead = 0;
  return async (name: string, limit: number = SKILL_LIMITS.packageBytes): Promise<Buffer> => {
    const bytes = await readWithinLimit(root, name, Math.min(limit, SKILL_LIMITS.packageBytes - bytesRead));
    if (!bytes) throw pluginErrors.package_invalid("Plugin file or package exceeds the size limit", { key: "workbench.plugin-cli.error.file-limit", args: { file: name } });
    bytesRead += bytes.length;
    return bytes;
  };
}

/** A size limit is fatal for package bytes, advisory for the separate source scan. */
async function readWithinLimit(root: string, name: string, remaining: number): Promise<Buffer | null> {
  assertPluginPackagePath(name);
  const parts = name.split("/");
  let location = root;
  for (const [index, part] of parts.entries()) {
    location = join(location, part);
    const stat = await lstat(location);
    if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) {
      throw pluginErrors.package_invalid("Package path contains a symlink or unexpected file type", { key: "workbench.plugin-cli.error.regular-file", args: { file: name } });
    }
    if (stat.isFile() && stat.size > remaining) return null;
  }
  const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw pluginErrors.package_invalid("Opened package file is not regular", { key: "workbench.plugin-cli.error.regular-file", args: { file: name } });
    if (stat.size > remaining) return null;
    const buffer = Buffer.alloc(stat.size + 1), { bytesRead: length } = await handle.read(buffer, 0, buffer.length, 0);
    if (length !== stat.size) throw pluginErrors.package_invalid("Plugin file changed while being read", { key: "workbench.plugin-cli.error.file-changed", args: { file: name } });
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}

/** An optional file, or `null` when it is not there; other read errors still propagate. */
async function readFileOrNull(read: Awaited<ReturnType<typeof packageFileReader>>, name: string, limit?: number): Promise<Buffer | null> {
  try { return await read(name, limit); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// ── Plugin entry bundling (C-03 containment) ──────────────────────────────────────────────────────

const PLATFORM_PACKAGES = ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-contracts"] as const;
const matchPlatformPackage = (specifier: string): (typeof PLATFORM_PACKAGES)[number] | undefined =>
  PLATFORM_PACKAGES.find(name => specifier === name || specifier.startsWith(`${name}/`));
const cliDirectory = dirname(fileURLToPath(import.meta.url));
const requireHere = createRequire(import.meta.url);

interface EsbuildBuildResult { outputFiles?: Array<{ text: string }>; }
interface EsbuildOnResolveArgs { path: string; importer: string; resolveDir: string; kind: string; pluginData?: unknown; }
interface EsbuildPlugin {
  name: string;
  setup(builder: {
    onResolve(options: { filter: RegExp }, cb: (args: EsbuildOnResolveArgs) => unknown): void;
    resolve(path: string, options: { kind: string; resolveDir: string; pluginData?: unknown }): Promise<{ path: string; external?: boolean; errors: unknown[] }>;
  }): void;
}
interface EsbuildApi { build(options: Record<string, unknown>): Promise<EsbuildBuildResult>; }

let cachedEsbuild: EsbuildApi | undefined;
function loadEsbuild(): EsbuildApi {
  cachedEsbuild ??= requireHere("esbuild") as EsbuildApi;
  return cachedEsbuild;
}

async function findPackageRoot(startFile: string, expectedName: string): Promise<string | null> {
  let dir = dirname(startFile);
  for (;;) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: unknown };
      if (parsed.name === expectedName) return await realpath(dir);
    } catch { /* walk up to enclosing package.json */ }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function resolvePackageRoot(pkg: string, base: string, within?: string): Promise<string | null> {
  let resolved: string;
  try { resolved = fileURLToPath(import.meta.resolve(pkg, base)); } catch { return null; }
  const realEntry = await realpath(resolved).catch(() => null);
  if (!realEntry || (within && !inside(within, realEntry))) return null;
  const pkgRoot = await findPackageRoot(realEntry, pkg);
  return pkgRoot && (!within || inside(within, pkgRoot)) ? pkgRoot : null;
}

function resolvePlatformSpecifier(specifier: string, projectDir: string): string {
  for (const base of [pathToFileURL(join(cliDirectory, "package.json")).href, pathToFileURL(join(projectDir, "package.json")).href]) {
    try { return fileURLToPath(import.meta.resolve(specifier, base)); } catch { /* try next resolver root */ }
  }
  throw pluginErrors.package_invalid("Cannot resolve the platform package entry", { key: "workbench.plugin-cli.error.package-missing", args: { name: specifier } });
}

async function resolvePlatformRoots(realRoot: string): Promise<Map<string, string>> {
  const roots = new Map<string, string>();
  const cliBase = pathToFileURL(join(cliDirectory, "package.json")).href;
  const projectBase = pathToFileURL(join(realRoot, "package.json")).href;
  for (const pkg of PLATFORM_PACKAGES) {
    const pkgRoot = (await resolvePackageRoot(pkg, cliBase)) ?? (await resolvePackageRoot(pkg, projectBase, realRoot));
    if (pkgRoot) roots.set(pkg, pkgRoot);
  }
  return roots;
}

/**
 * Bundles a plugin entrypoint (`index.mjs`/`src/index.ts` or `client.mjs`/`src/client.ts`) into a self-contained ESM
 * module so `ExtensionHost` and `srcdoc` frames never hit bare `ERR_MODULE_NOT_FOUND` on `@molis-ai/molis-work-{plugin-sdk,contracts}`.
 * Enforces `C-03` containment so direct and transitive imports never escape `directory` or bundle private `@molis-ai/*` packages.
 */
async function bundlePluginEntry(directory: string, entryRelativePath: string, target: "node" | "browser"): Promise<Buffer> {
  const realRoot = await realpath(directory);
  const realEntry = await realpath(join(realRoot, entryRelativePath));
  if (!inside(realRoot, realEntry)) {
    throw pluginErrors.package_invalid("Plugin entry resolves outside the project", { key: "workbench.plugin-cli.error.outside-project", args: { file: entryRelativePath } });
  }
  const platformRoots = await resolvePlatformRoots(realRoot);
  const platformRootList = [...platformRoots.values()];
  const insidePlatform = (candidate: string) => platformRootList.some(root => inside(root, candidate));
  // esbuild returns each resolver's detail with its error. Keep the refusal intact without reading the formatted build log.
  const blocked = (error: ActionError) => ({ errors: [{ text: error.message, detail: error }] });
  const outsidePlatform = (file: string) => blocked(pluginErrors.package_invalid("Platform import outside trusted package roots", {
    key: "workbench.plugin-cli.error.platform-import", args: { file },
  }));
  const outsideProject = (file: string) => blocked(pluginErrors.package_invalid("Import resolves outside the plugin project", {
    key: "workbench.plugin-cli.error.outside-project", args: { file },
  }));
  const containment: EsbuildPlugin = {
    name: "molis-plugin-cli-containment",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === "entry-point" || args.pluginData === "contained") return undefined;
        const platformPkg = matchPlatformPackage(args.path);
        if (platformPkg) {
          try {
            const trustedRoot = platformRoots.get(platformPkg);
            if (!trustedRoot) return outsidePlatform(args.path);
            const targetPath = resolvePlatformSpecifier(args.path, realRoot);
            const realTarget = await realpath(targetPath).catch(() => null);
            if (!realTarget || !inside(trustedRoot, realTarget)) return outsidePlatform(args.path);
            return { path: realTarget };
          } catch (error) {
            return error instanceof ActionError ? blocked(error) : { errors: [{ text: "Platform package resolution failed" }] };
          }
        }
        if (args.path.startsWith("@molis-ai/")) {
          return blocked(pluginErrors.package_invalid("Plugin imports a private platform package", { key: "workbench.plugin-cli.error.private-package", args: { name: args.path } }));
        }
        if (args.path.startsWith("node:")) return { path: args.path, external: true };
        const realImporter = args.importer ? await realpath(args.importer).catch(() => args.importer) : realEntry;
        const fromPlatform = insidePlatform(realImporter);
        if (!fromPlatform && (args.path.startsWith(".") || isAbsolute(args.path)) && !inside(realRoot, resolve(args.resolveDir, args.path))) {
          return outsideProject(args.path);
        }
        const resolved = await builder.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: "contained" });
        if (resolved.errors.length || resolved.external) return resolved;
        const realTarget = await realpath(resolved.path).catch(() => resolved.path);
        if (fromPlatform) {
          if ((args.path.startsWith(".") || isAbsolute(args.path)) && !insidePlatform(realTarget)) return outsidePlatform(args.path);
          return { ...resolved, path: realTarget };
        }
        // C-03: direct and transitive plugin imports (including anything under node_modules) must resolve inside realRoot.
        if (!inside(realRoot, realTarget)) return outsideProject(args.path);
        return { ...resolved, path: realTarget };
      });
    },
  };
  let built: EsbuildBuildResult;
  try {
    built = await loadEsbuild().build({
      entryPoints: [realEntry], absWorkingDir: realRoot, bundle: true, write: false, format: "esm",
      platform: target === "node" ? "node" : "browser", target: target === "node" ? "node24" : "es2022",
      treeShaking: false, logLevel: "silent", tsconfigRaw: "{}", plugins: [containment],
    });
  } catch (error) {
    if (error instanceof Error && "errors" in error && Array.isArray(error.errors)) {
      for (const issue of error.errors) if (issue.detail instanceof ActionError) throw issue.detail;
    }
    throw pluginErrors.package_invalid("Failed to bundle plugin entry", { key: "workbench.plugin-cli.error.bundle-failed", args: { file: entryRelativePath } });
  }
  const output = built.outputFiles?.[0]?.text;
  if (typeof output !== "string") throw pluginErrors.package_invalid("Plugin bundler produced no output", { key: "common.error.invalid" });
  return Buffer.from(output, "utf8");
}

// ── Manifest and locale validation ────────────────────────────────────────────────────────────────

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
      const path = folder ? `${folder}/${item.name}` : item.name;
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
  return [...notes, ...(await validateTranslations(manifest, texts))];
}

/** Check the exact language files being packaged, with authored sources only for code plugins. */
async function validateTranslations(manifest: PluginManifest, texts: ReadonlyMap<string, string>): Promise<readonly TranslationIssue[]> {
  const { checkPluginTranslations } = await import("@molis-ai/molis-work-translation-check");
  const issues = checkPluginTranslations({ files: [...texts.keys()], read: file => texts.get(file) ?? null }, manifest);
  const blocking = issues.filter(issue => issue.blocking);
  if (blocking.length) {
    throw pluginErrors.package_invalid("Plugin translation check failed", {
      key: "workbench.plugin-cli.error.translations", args: { count: blocking.length },
    }, { locale_problems: blocking });
  }
  return issues;
}

// ── Plugin package reading, writing, and packing ──────────────────────────────────────────────────

export async function readPluginPackageFile(file: string): Promise<PluginPackageBundle> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Expected a regular plugin bundle within the size limit", { key: "workbench.plugin-cli.error.bundle-invalid", args: { limit: packageMiB } });
  return parsePluginPackage(JSON.parse(await readFile(file, "utf8")) as unknown);
}

export async function writePluginPackageFile(file: string, bundle: PluginPackageBundle): Promise<void> {
  const encoded = `${JSON.stringify(bundle, null, 2)}\n`;
  if (Buffer.byteLength(encoded) > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Encoded plugin bundle exceeds the size limit", { key: "workbench.plugin-cli.error.bundle-limit", args: { limit: packageMiB } });
  await writeFile(file, encoded, { flag: "wx" });
}

/** Keep the text of the exact bytes being packaged for the caller's locale check. */
async function packDeclaredLocales(manifest: PluginPackageBundle["payload"]["manifest"], files: PluginPackageBundle["payload"]["files"], read: Awaited<ReturnType<typeof packageFileReader>>) {
  const source = new Map<string, string>();
  for (const file of pluginLocaleFilePaths(manifest)) {
    const present = files.find(({ path }) => path === file);
    const bytes = present ? Buffer.from(present.content_base64, "base64") : await readFileOrNull(read, file);
    if (bytes === null) continue;
    source.set(file, decodeUtf8(bytes, file, "Locale file is not UTF-8"));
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
    const raw = direct ?? (await read(sourcePath));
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
      const stylePath = PLUGIN_PACKAGE_FILES.style;
      if (!style.length) throw pluginErrors.package_invalid("Plugin stylesheet is empty", { key: "workbench.plugin-cli.error.empty-file", args: { file: stylePath } });
      decodeUtf8(style, stylePath, "Plugin stylesheet is not UTF-8");
      files.push({ path: stylePath, content_base64: style.toString("base64") });
    }
  }
  const packedPaths = new Set(files.map(item => item.path));
  const { prompts, methods, icons } = codePackageFiles(manifest);
  const addTextFile = async (path: string): Promise<void> => {
    if (packedPaths.has(path)) return;
    const bytes = await read(path);
    decodeUtf8(bytes, path, "Plugin text file is not UTF-8");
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
  if (report) report(manifestAdvisories(manifest, authoredSources));
  return { bundle, localeNotes };
}

// ── Skill content pack building and bundled/system pack outputs ───────────────────────────────────

// A folder of Skill folders (each `<skill_id>/SKILL.md` with its `references/`, `scripts/`, `assets/`) packed into the content package
// of a plugin with only declarations (specs/skill-packs/contract-design.md §3, §4.1): what `pack` makes of a directory with
// `pack-content.json` and `skills/`. The same packer as the Host's Skills import (`skillFromFolder`, `contentPackagePayload`).

export interface PackContentOptions {
  pluginId: string;
  name: string;
  publisherId: string;
  /** `home`: the person's own Skill pack, a member of every partition (user decision 2026-11-28). Only a content pack takes it. */
  scope?: "project" | "home";
  nameText?: PluginManifest["name_text"];
  summary?: string;
  summaryText?: PluginManifest["summary_text"];
  localeSource?: { directory: string; declaration: PluginLocalesDeclaration };
  /** The folder holding `blueprint.json`, when the package carries a scene. It then needs no Skill of its own. */
  blueprintFrom?: string;
}

/** The file beside `skills/` that writes a content pack's publishing choices. */
export const BUNDLED_PACK_OPTIONS_FILE = "pack-content.json";
// `scope: "home"` makes the person's own Skill pack, a member of every partition (user decision 2026-11-28); left out, `project`.
const OPTION_KEYS = new Set(["plugin_uuid", "name", "name_text", "summary", "summary_text", "publisher_id", "locales", "scope", "system"]);

/** How every Skill of a pack that comes with the system starts, before the person changes it. */
export type SystemPackDefault = "auto" | "manual";

/**
 * `system` in `pack-content.json`: this pack is not installed by anyone, it comes with the system (用户 2026-11-14 定) — its Skills are
 * in every Home's catalog from the first start, each in `default_state` (or its `skill_default_states[skill_id]` override) until the
 * person changes it. Absent: an ordinary bundled pack.
 */
export interface SystemPackChoice {
  default_state: SystemPackDefault;
  skill_default_states?: Record<string, SystemPackDefault>;
}
const SYSTEM_KEYS = new Set(["default_state", "skill_default_states"]);
const isSystemPackDefault = (value: unknown): value is SystemPackDefault => value === "auto" || value === "manual";

/** Every regular file under one Skill folder, by its path there; a link, or anything that is neither file nor folder, is refused. */
async function folderFiles(root: string, budget: { files: number; bytes: number }): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const walk = async (directory: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name), entryPath = prefix + name, stat = await lstat(path);
      if (stat.isSymbolicLink()) throw symlinkError(entryPath);
      if (stat.isDirectory()) { await walk(path, `${entryPath}/`); continue; }
      if (!stat.isFile()) throw pluginErrors.package_invalid("Skill pack entry is not a regular file", { key: "workbench.plugin-cli.error.regular-file", args: { file: entryPath } });
      if (++budget.files > SKILL_LIMITS.filesPerPackage) throw pluginErrors.package_invalid("Skill pack file count exceeds the limit", { key: "workbench.plugin-cli.error.file-count", args: { limit: SKILL_LIMITS.filesPerPackage } });
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const size = (await handle.stat()).size;
        if (size > SKILL_LIMITS.fileBytes || (budget.bytes += size) > SKILL_LIMITS.packageBytes) throw pluginErrors.package_invalid("Skill file or package exceeds the size limit", { key: "workbench.plugin-cli.error.file-limit", args: { file: entryPath } });
        files.set(entryPath, await handle.readFile());
      } finally { await handle.close(); }
    }
  };
  await walk(root, "");
  return files;
}

/** The unsigned payload of the content package the Skill folders under `directory` make, written by nothing yet. */
export async function contentPayloadFromFolder(directory: string, options: PackContentOptions): Promise<PluginPackagePayload> {
  return completeContentPackagePayload(await contentDraftFromFolder(directory, options), { publisher_id: options.publisherId });
}

/**
 * The same package before anyone publishes it: its declaration without a publisher and its files without `manifest.json`, the two
 * things whoever signs it writes (`completeContentPackagePayload`). The locale files it declares are packed with it.
 */
export async function contentDraftFromFolder(directory: string | undefined, options: PackContentOptions): Promise<ContentPackageDraft> {
  return (await prepareContentDraft(directory, options, "pack")).draft;
}

/** The scene beside `pack-content.json`: `blueprint.json`, and `blueprint.<locale>.json` for each declared language that has its own. */
async function packedBlueprint(directory: string, locales: PluginLocalesDeclaration | undefined) {
  const read = await packageFileReader(directory), files: [string, Uint8Array][] = [[blueprintFilePath(), await read(blueprintFilePath())]], translated: string[] = [];
  for (const locale of locales?.available ?? []) {
    const path = blueprintFilePath(locale);
    if (locale === locales!.default || !existsSync(join(directory, path))) continue;
    translated.push(locale);
    files.push([path, await read(path)]);
  }
  return { locales: translated, files };
}

/** The pack's `skills/` folder, or none in a pack that carries only a scene. */
const skillsDirectoryOf = async (directory: string, options: PackContentOptions): Promise<string | undefined> =>
  options.blueprintFrom && !existsSync(join(directory, "skills")) ? undefined : assertSkillsDirectory(directory);

/** Verifies `<projectDirectory>/<name>` is a real directory inside `realpath(projectDirectory)` and refuses symlinks. */
async function assertSkillsDirectory(projectDirectory: string, name = "skills"): Promise<string> {
  const projectRoot = await realpath(projectDirectory);
  const candidate = join(projectRoot, name);
  await assertDirectory(candidate, name);
  if (!inside(projectRoot, await realpath(candidate))) {
    throw pluginErrors.package_invalid("Skill pack directory resolves outside the project", { key: "workbench.plugin-cli.error.outside-project", args: { file: name } });
  }
  return candidate;
}

async function prepareContentDraft(directory: string | undefined, options: PackContentOptions, mode: "pack" | "install") {
  if (directory) await assertDirectory(directory, directory);
  const root = directory && await realpath(directory), budget = { files: 0, bytes: 0 }, skills = [];
  for (const name of root ? (await readdir(root)).sort() : []) {
    const path = join(root!, name), stat = await lstat(path);
    if (stat.isSymbolicLink()) throw symlinkError(name);
    if (!stat.isDirectory()) continue;
    skills.push(skillFromFolder(await folderFiles(path, budget)));
  }
  if (!skills.length && !options.blueprintFrom) throw pluginErrors.package_invalid("No skill folders found", { key: "workbench.plugin-cli.error.no-skills" });
  // Only read to check the locale declaration: a draft carries no publisher, so any well-formed one does.
  const publisher = { publisher_id: options.publisherId };
  const localeSource = options.localeSource;
  const draft = contentPackageDraft({
    plugin_uuid: options.pluginId, name: options.name,
    ...(options.nameText !== undefined ? { name_text: options.nameText } : {}), ...(options.summary ? { summary: options.summary } : {}),
    ...(options.summaryText !== undefined ? { summary_text: options.summaryText } : {}),
    ...(localeSource ? { locales: localeSource.declaration } : {}), scope: options.scope ?? "project",
    skills, ...(options.blueprintFrom ? { blueprint: await packedBlueprint(options.blueprintFrom, localeSource?.declaration) } : {}),
  });
  if (!localeSource) return { draft, localeNotes: [] };
  const manifest = parsePluginManifest({ ...draft.manifest, publisher });
  const files = [...draft.files];
  const locales = await packDeclaredLocales(manifest, files, await packageFileReader(localeSource.directory));
  const localeNotes = mode === "pack"
    ? await validateTranslations(manifest, locales)
    : assertPluginLocales(manifest, path => locales.get(path) ?? null);
  return { draft: { ...draft, files }, localeNotes };
}

const optionText = (value: unknown, key: string, required: boolean): string | undefined => {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !value.trim()) throw pluginErrors.package_invalid("Expected nonempty skill pack text", {
    key: "workbench.plugin-cli.error.field-required", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: key },
  });
  return value;
};

async function readBundledPackText(directory: string): Promise<string> {
  const read = await packageFileReader(directory);
  return (await read(BUNDLED_PACK_OPTIONS_FILE)).toString("utf8");
}

async function readBundledPackJson(directory: string): Promise<unknown> {
  try { return JSON.parse(await readBundledPackText(directory)); }
  catch (error) {
    if (error instanceof ActionError && error.code === "plugin.package_invalid") throw error;
    throw pluginErrors.package_invalid("Cannot read or parse skill pack options", { key: "workbench.plugin-cli.error.options-unreadable", args: { file: BUNDLED_PACK_OPTIONS_FILE } });
  }
}

function parseBundledPackOptions(raw: unknown, directory: string): PackContentOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw pluginErrors.package_invalid("Skill pack options must be an object", { key: "workbench.plugin-cli.error.options-object", args: { file: BUNDLED_PACK_OPTIONS_FILE } });
  const fields = raw as Record<string, unknown>;
  for (const key of Object.keys(fields)) if (!OPTION_KEYS.has(key)) throw pluginErrors.package_invalid("Unknown skill pack option", {
    key: "workbench.plugin-cli.error.unknown-field", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: key },
  });
  const summary = optionText(fields.summary, "summary", false);
  if (fields.scope !== undefined && fields.scope !== "project" && fields.scope !== "home") throw pluginErrors.package_invalid("Invalid skill pack scope", {
    key: "workbench.plugin-cli.error.scope", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: "scope", project: "project", home: "home" },
  });
  return {
    pluginId: optionText(fields.plugin_uuid, "plugin_uuid", true)!, name: optionText(fields.name, "name", true)!,
    publisherId: optionText(fields.publisher_id, "publisher_id", true)!,
    ...(fields.name_text !== undefined ? { nameText: fields.name_text as PackContentOptions["nameText"] } : {}),
    ...(fields.summary_text !== undefined ? { summaryText: fields.summary_text as PackContentOptions["summaryText"] } : {}),
    ...(summary ? { summary } : {}), ...(fields.scope !== undefined ? { scope: fields.scope as "project" | "home" } : {}),
    ...(fields.locales !== undefined ? { localeSource: { directory, declaration: fields.locales as PluginLocalesDeclaration } } : {}),
    ...(existsSync(join(directory, blueprintFilePath())) ? { blueprintFrom: directory } : {}),
  };
}

/** The choices `pack-content.json` writes, read strictly: a key it does not take, or a value of the wrong kind, is refused by name. */
export async function readBundledPackOptions(directory: string): Promise<PackContentOptions> {
  return parseBundledPackOptions(await readBundledPackJson(directory), directory);
}

function parseSystemPackChoice(raw: unknown): SystemPackChoice | undefined {
  const system = (raw as { system?: unknown }).system;
  if (system === undefined) return undefined;
  const record = system && typeof system === "object" && !Array.isArray(system) ? (system as Record<string, unknown>) : undefined;
  const state = record && Object.keys(record).every(key => SYSTEM_KEYS.has(key)) ? record.default_state : undefined;
  if (!isSystemPackDefault(state)) throw pluginErrors.package_invalid("Invalid default state for system skill pack", {
    key: "workbench.plugin-cli.error.default-state", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: "system.default_state", auto: "auto", manual: "manual" },
  });
  const overridesRaw = record?.skill_default_states;
  if (overridesRaw === undefined) return { default_state: state };
  if (!overridesRaw || typeof overridesRaw !== "object" || Array.isArray(overridesRaw)) throw pluginErrors.package_invalid("Invalid per-skill default states for system skill pack", {
    key: "workbench.plugin-cli.error.default-state", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: "system.skill_default_states", auto: "auto", manual: "manual" },
  });
  const skill_default_states: Record<string, SystemPackDefault> = {};
  for (const [skillId, value] of Object.entries(overridesRaw as Record<string, unknown>)) {
    if (!skillId.trim() || !isSystemPackDefault(value)) throw pluginErrors.package_invalid("Invalid per-skill default state for system skill pack", {
      key: "workbench.plugin-cli.error.default-state", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: `system.skill_default_states.${skillId}`, auto: "auto", manual: "manual" },
    });
    skill_default_states[skillId] = value;
  }
  return { default_state: state, ...(Object.keys(skill_default_states).length ? { skill_default_states } : {}) };
}

export async function readSystemPackChoice(directory: string): Promise<SystemPackChoice | undefined> {
  return parseSystemPackChoice(JSON.parse(await readBundledPackText(directory)));
}

async function writeBundledOutput(outputDirectory: string, pluginId: string, value: unknown, outputs?: Set<string>): Promise<string> {
  const file = join(outputDirectory, `${pluginId}.json`);
  if (outputs?.has(file)) throw pluginErrors.package_invalid("Duplicate plugin UUID in the same build", { key: "workbench.plugin-cli.error.duplicate-pack" });
  outputs?.add(file);
  await mkdir(outputDirectory, { recursive: true });
  await rm(file, { force: true });
  await writeFile(file, `${JSON.stringify(value)}\n`, { flag: "wx" });
  return file;
}

/**
 * Packs a pack that comes with the system: the same declaration and files as a draft, with how its Skills start, written to
 * `<outputDirectory>/<plugin_uuid>.json` in the Host's build output. The Host reads it as its own content, as it reads a built-in
 * plugin's methods; nobody installs or signs it.
 */
export async function packSystemPack(directory: string, outputDirectory: string, outputs?: Set<string>): Promise<{ draft: ContentPackageDraft; file: string }> {
  const raw = await readBundledPackJson(directory);
  const options = parseBundledPackOptions(raw, directory), system = parseSystemPackChoice(raw);
  if (!system) throw pluginErrors.package_invalid("System skill pack has no system options", { key: "workbench.plugin-cli.error.system-required", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: "system" } });
  const draft = await contentDraftFromFolder(await skillsDirectoryOf(directory, options), options);
  completeContentPackagePayload(draft, { publisher_id: options.publisherId });
  if (system.skill_default_states) {
    const known = new Set(((draft.manifest.methods as Array<{ skill_id: string }> | undefined) ?? []).map(method => method.skill_id));
    for (const skillId of Object.keys(system.skill_default_states)) {
      if (!known.has(skillId)) throw pluginErrors.package_invalid("Unknown skill in system.skill_default_states", {
        key: "workbench.plugin-cli.error.unknown-field", args: { file: BUNDLED_PACK_OPTIONS_FILE, field: `system.skill_default_states.${skillId}` },
      });
    }
  }
  const value = { ...draft, default_state: system.default_state, ...(system.skill_default_states ? { skill_default_states: system.skill_default_states } : {}) };
  const file = await writeBundledOutput(outputDirectory, options.pluginId, value, outputs);
  return { draft, file };
}

/** The content package a directory with `pack-content.json` and `skills/` makes, in memory: what `pack` and `install` make of it. */
export async function bundleContentProject(directory: string): Promise<PluginPackageBundle> {
  return (await prepareContentProject(directory, "pack")).bundle;
}

export async function prepareContentProject(directory: string, mode: "pack" | "install") {
  const options = await readBundledPackOptions(directory);
  const { draft, localeNotes } = await prepareContentDraft(await skillsDirectoryOf(directory, options), options, mode);
  const payload = completeContentPackagePayload(draft, { publisher_id: options.publisherId });
  return { bundle: parsePluginPackage({ payload }), localeNotes };
}

/** Builds the release's ordinary installable content package. */
export async function packBundledContent(directory: string, outputDirectory: string, outputs?: Set<string>): Promise<{ bundle: PluginPackageBundle; file: string }> {
  const bundle = await bundleContentProject(directory);
  const file = await writeBundledOutput(outputDirectory, bundle.payload.manifest.plugin_uuid, bundle, outputs);
  return { bundle, file };
}
