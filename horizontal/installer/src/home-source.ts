import { sha256Json, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { lstatOrNull } from "@molis-ai/molis-work-host-base";
import { installerErrors } from "./errors.js";
import { lstatContained, readJsonIfPresent, readText as readSourceFile, REQUIRED_RELEASE_FILES, type InspectedSource, type RuntimeDependencyPackage } from "./home-contract.js";

// ── Build fingerprinting ─────────────────────────────────────────────────────

/** The desktop reads this file too (`apps/desktop/adapters/tauri/src/web_service.rs`, `read_build_time`): a new version of it changes both. */
export interface MolisWorkBuildManifest {
  schema_version: 1;
  source_digest: string;
  created_at: string;
}

const BUILD_INPUTS = ["package.json", "tsconfig.json"] as const;
const WORKSPACE_MANIFESTS = [
  "apps/*/package.json",
  "packages/*/package.json",
  "modules/*/package.json",
  "horizontal/*/package.json",
  "plugins/native/*/package.json",
  "plugins/official-integrations/*/package.json",
  "tooling/plugin-cli/package.json",
];
const ROOT_BUILD_INPUTS = [
  "src", "apps/desktop/launchers", "plugins/content", "pnpm-workspace.yaml", "pnpm-lock.yaml",
  "tsconfig.base.json", "tsconfig.package.json", "scripts", "tooling/minify-styles.mjs", "tooling/release",
] as const;
const PACKAGE_BUILD_INPUTS = [
  "src", "tooling", "bin", "tsconfig.json", "tsconfig.browser.json", "tsconfig.editor.json",
  "resources", "prompts", "locales", "methods", "manifest.json", "fonts", "providers", "public",
  "native/materials/THIRD-PARTY-NOTICES.md", "native/materials/licenses",
] as const;

export async function computeBuildSourceDigest(packageRoot: string): Promise<string> {
  const inputs: string[] = [...BUILD_INPUTS];
  for (const file of ROOT_BUILD_INPUTS) {
    if (await lstatOrNull(path.join(packageRoot, file))) inputs.push(file);
  }
  for await (const manifest of fs.glob(WORKSPACE_MANIFESTS, { cwd: packageRoot })) {
    const directory = path.dirname(manifest);
    inputs.push(manifest);
    for (const entry of PACKAGE_BUILD_INPUTS) {
      const relative = path.join(directory, entry);
      if (await lstatOrNull(path.join(packageRoot, relative))) inputs.push(relative);
    }
    for await (const native of fs.glob(["native/**/*.swift", "native/**/*.sh", "native/**/*.mjs", "native/**/Package.resolved"], {
      cwd: path.join(packageRoot, directory), exclude: ["**/.build/**", "**/.swiftpm/**", "**/bin/**"],
    })) inputs.push(path.join(directory, native));
  }
  return digestPaths(packageRoot, [...new Set(inputs)]);
}

export async function writeMolisWorkBuildManifest(packageRoot: string): Promise<MolisWorkBuildManifest> {
  const manifest: MolisWorkBuildManifest = {
    schema_version: 1,
    source_digest: await computeBuildSourceDigest(packageRoot),
    created_at: new Date().toISOString(),
  };
  await fs.writeFile(path.join(packageRoot, "dist", ".molis-work-build.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

export async function digestPaths(root: string, entries: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const entry of [...entries].sort()) {
    await appendPath(hash, root, path.join(root, entry));
  }
  return hash.digest("hex");
}

/**
 * node-pty ships this macOS helper without its execute bit, and the terminal adds the bit on first use, possibly in the very source being
 * installed. So a release always carries the helper executable, and the digest reads it that way in both states.
 */
const isTerminalHelper = (file: string) => path.basename(file) === "spawn-helper";

/** Makes the terminal's helpers in one copied package executable, so the terminal never has to change an installed release. */
export async function makeTerminalHelpersExecutable(directory: string): Promise<void> {
  for (const entry of await fs.readdir(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && isTerminalHelper(entry.name)) await fs.chmod(path.join(entry.parentPath, entry.name), 0o755);
  }
}

async function appendPath(hash: ReturnType<typeof createHash>, root: string, target: string): Promise<void> {
  const relative = path.relative(root, target).split(path.sep).join("/");
  const state = await fs.lstat(target);
  if (state.isDirectory()) {
    hash.update(`directory\0${relative}\0`);
    for (const child of (await fs.readdir(target)).sort()) await appendPath(hash, root, path.join(target, child));
    return;
  }
  if (state.isSymbolicLink()) {
    hash.update(`symlink\0${relative}\0${await fs.readlink(target)}\0`);
    return;
  }
  if (!state.isFile()) return;
  hash.update(`file\0${relative}\0${isTerminalHelper(target) ? 0o755 : state.mode & 0o777}\0`);
  hash.update(await fs.readFile(target));
  hash.update("\0");
}

// ── Release assets & package file lists ──────────────────────────────────────

const BUNDLED_VENDOR_PACKAGES = new Set(["prologue-sdk", "search-evidence-layer"]);
const OPTIONAL_RELEASE_DOCS = ["LICENSE", "README.md"] as const;

/** Source-side distribution assets, copied and fingerprinted by the same release owner. */
export async function releaseAssetPaths(sourceDirectory: string): Promise<string[]> {
  const assets = await vendorReleaseAssetPaths(sourceDirectory);
  for (const entry of ["LICENSE", "README.md", "README.zh.md"]) {
    if (await lstatOrNull(path.join(sourceDirectory, entry))) assets.push(entry);
  }
  return assets;
}

/** SDK and vendored packages are bundled as runtime dependencies; their source archives are not runtime assets. */
export async function vendorReleaseAssetPaths(sourceDirectory: string): Promise<string[]> {
  if (!(await lstatOrNull(path.join(sourceDirectory, "vendor")))) return [];
  const assets: string[] = [];
  const visitBundledVendor = async (relative: string): Promise<void> => {
    for (const entry of await fs.readdir(path.join(sourceDirectory, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) await visitBundledVendor(child);
      else if (!entry.name.endsWith(".tgz")) assets.push(child);
    }
  };
  for (const entry of await fs.readdir(path.join(sourceDirectory, "vendor"), { withFileTypes: true })) {
    const relative = path.join("vendor", entry.name);
    if (BUNDLED_VENDOR_PACKAGES.has(entry.name) && entry.isDirectory()) await visitBundledVendor(relative);
    else assets.push(relative);
  }
  return assets.sort();
}

function isUnsupportedReleaseFileEntry(entry: string): boolean {
  return path.isAbsolute(entry) || entry.split(/[\\/]/).includes("..") || /[*?\[\]{}]/.test(entry);
}

export async function declaredReleaseFileEntries(source: string, metadata: { name: string; files?: unknown }): Promise<string[]> {
  if (!Array.isArray(metadata.files) || metadata.files.length === 0) {
    throw installerErrors["installer.source.invalid"](`Unsupported release files declaration in ${metadata.name}`, { key: "common.error.invalid" });
  }
  const declared: string[] = [];
  for (const entry of metadata.files) {
    if (typeof entry !== "string" || isUnsupportedReleaseFileEntry(entry)) {
      throw installerErrors["installer.source.invalid"](`Unsupported release files entry in ${metadata.name}: ${entry}`, { key: "common.error.invalid" });
    }
    declared.push(entry);
  }
  const entries: string[] = [];
  for (const entry of new Set([...declared, ...OPTIONAL_RELEASE_DOCS])) {
    if (!(await lstatOrNull(path.join(source, entry)))) {
      if (!declared.includes(entry)) continue;
      throw installerErrors["installer.source.asset_missing"](`Missing release asset in ${metadata.name}: ${entry}`, { key: "workbench.installer.error.source-incomplete" });
    }
    if (entry === "vendor") entries.push(...await vendorReleaseAssetPaths(source));
    else entries.push(entry);
  }
  return entries;
}

export async function copyReleaseEntries(source: string, destination: string, entries: readonly string[]): Promise<void> {
  await fs.mkdir(destination, { recursive: true });
  for (const entry of entries) {
    await fs.cp(path.join(source, entry), path.join(destination, entry), {
      recursive: true, dereference: true, errorOnExist: true, force: false,
    });
  }
}

/** Same relative paths Home/App copy and fingerprint for one runtime dependency. */
export async function runtimeDependencyReleaseEntries(directory: string): Promise<string[]> {
  try {
    const realDirectory = await fs.realpath(directory);
    if (realDirectory.split(path.sep).includes("node_modules")) {
      return (await fs.readdir(directory)).filter((entry) => entry !== "node_modules").sort();
    }
    const metadata = JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8")) as { name?: unknown; files?: unknown };
    const declared = await declaredReleaseFileEntries(directory, { name: String(metadata.name ?? path.basename(directory)), files: metadata.files });
    return [...new Set(["package.json", ...declared])].sort();
  } catch (error) {
    if (error instanceof ActionError && ["installer.home.not_directory", "installer.source.invalid", "installer.source.asset_missing", "installer.source.build_stale", "installer.version.invalid", "installer.home.unknown_file", "installer.release.conflict"].includes(error.code)) throw error;
    throw installerErrors["installer.source.invalid"]("Invalid release file list for runtime dependency", { key: "common.error.invalid" });
  }
}

// ── Runtime dependency resolution ────────────────────────────────────────────

/** Dependencies the workspace removes with a pnpm override (`parent>child: '-'`). */
export async function removedByOverrides(sourceDirectory: string): Promise<Set<string>> {
  let text: string;
  try { text = await fs.readFile(path.join(sourceDirectory, "pnpm-workspace.yaml"), "utf8"); }
  catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    const release = JSON.parse(await fs.readFile(path.join(sourceDirectory, "package.json"), "utf8")) as { "molis-work"?: { removed_dependencies?: unknown } };
    const listed = release["molis-work"]?.removed_dependencies;
    return new Set(Array.isArray(listed) ? listed.filter((pair): pair is string => typeof pair === "string" && /^[^>\s]+>[^>\s]+$/u.test(pair)) : []);
  }
  const removed = new Set<string>();
  let inOverrides = false;
  for (const line of text.split("\n")) {
    if (/^\S/u.test(line)) inOverrides = /^overrides:\s*(?:#.*)?$/u.test(line);
    const pair = inOverrides ? line.match(/^\s+['"]?([^'"\s>]+)>([^'"\s:]+)['"]?:\s*['"]-['"](?:\s+#.*)?\s*$/u) : null;
    if (pair) removed.add(`${pair[1]}>${pair[2]}`);
  }
  return removed;
}

export async function collectRuntimeDependencies(
  rootPackageJson: string,
  rootMetadata: { name?: unknown; dependencies?: Record<string, unknown>; optionalDependencies?: Record<string, unknown> },
  removed: ReadonlySet<string> = new Set(),
): Promise<RuntimeDependencyPackage[]> {
  const packages = new Map<string, RuntimeDependencyPackage>();
  const byDirectory = new Map<string, RuntimeDependencyPackage>();
  const pending: Array<{ name: string; fromPackageJson: string; optional: boolean }> = [];
  const enqueue = (metadata: { name?: unknown; dependencies?: Record<string, unknown>; optionalDependencies?: Record<string, unknown> }, fromPackageJson: string) => {
    for (const name of Object.keys(metadata.dependencies ?? {})) {
      if (!removed.has(`${String(metadata.name)}>${name}`)) pending.push({ name, fromPackageJson, optional: false });
    }
    for (const name of Object.keys(metadata.optionalDependencies ?? {})) {
      if (!(name in (metadata.dependencies ?? {}))) pending.push({ name, fromPackageJson, optional: true });
    }
  };
  enqueue(rootMetadata, rootPackageJson);

  while (pending.length > 0) {
    const candidate = pending.shift()!;
    let resolvedPackageJson: string;
    try {
      resolvedPackageJson = await fs.realpath(await resolveDependencyPackageJson(candidate.name, candidate.fromPackageJson));
    } catch {
      if (candidate.optional) continue;
      throw installerErrors["installer.source.asset_missing"](`Missing runtime dependency ${candidate.name}`, { key: "workbench.installer.error.source-incomplete" });
    }
    let metadata: { name?: unknown; version?: unknown; dependencies?: Record<string, unknown>; optionalDependencies?: Record<string, unknown> };
    try { metadata = JSON.parse(await fs.readFile(resolvedPackageJson, "utf8")) as typeof metadata; }
    catch { throw installerErrors["installer.source.invalid"](`Cannot parse package metadata for ${candidate.name}`, { key: "common.error.invalid" }); }
    const name = String(metadata.name ?? candidate.name);
    const version = String(metadata.version ?? "").trim();
    if (name !== candidate.name || !version) {
      throw installerErrors["installer.source.invalid"](`Invalid runtime package identity for ${candidate.name}`, { key: "common.error.invalid" });
    }
    const directory = path.dirname(resolvedPackageJson);
    const existing = packages.get(name);
    if (existing) {
      if (existing.version !== version) {
        const parent = byDirectory.get(path.dirname(candidate.fromPackageJson));
        if (!parent) throw installerErrors["installer.source.invalid"](`Cannot flatten ${name} versions ${existing.version} and ${version}`, { key: "common.error.invalid" });
        const nests = parent.nests ?? [];
        if (!nests.some((item) => item.name === name && item.version === version)) {
          const shared = byDirectory.get(directory) ?? { name, version, directory, nests: [] };
          parent.nests = [...nests, shared];
          if (!byDirectory.has(directory)) {
            byDirectory.set(directory, shared);
            enqueue(metadata, resolvedPackageJson);
          }
        }
      }
      continue;
    }
    const record = { name, version, directory, nests: [] as RuntimeDependencyPackage[] };
    packages.set(name, record);
    byDirectory.set(directory, record);
    enqueue(metadata, resolvedPackageJson);
  }

  return [...packages.values()].sort((left, right) => left.name.localeCompare(right.name));
}

async function walkAncestorPackageJson(start: string, name: string, candidateOf: (dir: string) => string): Promise<string | null> {
  let directory = start;
  while (true) {
    const candidate = candidateOf(directory);
    try {
      const metadata = JSON.parse(await fs.readFile(candidate, "utf8")) as { name?: unknown };
      if (metadata.name === name) return await fs.realpath(candidate);
    } catch (error) {
      if (errorCode(error) !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

async function resolveDependencyPackageJson(name: string, fromPackageJson: string): Promise<string> {
  const resolver = createRequire(fromPackageJson);
  const nearest = (dir: string) => walkAncestorPackageJson(dir, name, d => path.join(d, "package.json"));
  let metadataPath: string;
  try {
    metadataPath = await fs.realpath(resolver.resolve(`${name}/package.json`));
  } catch (packageJsonError) {
    const segments = name.split("/");
    const discovered = await walkAncestorPackageJson(path.dirname(fromPackageJson), name, d => path.join(d, "node_modules", ...segments, "package.json"));
    if (discovered) return discovered;
    let resolvedEntry: string;
    try { resolvedEntry = resolver.resolve(name); } catch { throw packageJsonError; }
    const owner = await nearest(path.dirname(resolvedEntry));
    if (owner) return owner;
    throw packageJsonError;
  }
  return await nearest(path.dirname(metadataPath)) ?? metadataPath;
}

// ── Source inspection & release content digest ───────────────────────────────

export async function inspectSource(sourceDirectory: string, requestedVersion: string | undefined): Promise<InspectedSource> {
  const sourceState = await lstatOrNull(sourceDirectory);
  if (!sourceState?.isDirectory()) {
    throw installerErrors["installer.source.invalid"]("Installation source is not a directory", { key: "workbench.installer.error.source-missing", args: { path: sourceDirectory } });
  }
  const packageJson = path.join(sourceDirectory, "package.json");
  const packageText = await readSourceFile(packageJson, "installer.source.asset_missing");
  let packageMetadata: { version?: unknown; license?: unknown; dependencies?: Record<string, unknown>; optionalDependencies?: Record<string, unknown> };
  try { packageMetadata = JSON.parse(packageText) as typeof packageMetadata; }
  catch { throw installerErrors["installer.source.invalid"]("Cannot parse installation package metadata", { key: "common.error.invalid" }); }
  const version = (requestedVersion ?? String(packageMetadata.version ?? "").trim()).trim();
  safeReleaseName(version);

  for (const asset of REQUIRED_RELEASE_FILES) {
    if (!(await lstatContained(sourceDirectory, asset))?.isFile()) {
      throw installerErrors["installer.source.asset_missing"](`Missing or invalid installation file ${asset}`, { key: "workbench.installer.error.source-incomplete" });
    }
  }
  await assertFreshRepositoryBuild(sourceDirectory);
  const removed = await removedByOverrides(sourceDirectory);
  const runtimeDependencies = await collectRuntimeDependencies(packageJson, packageMetadata, removed);
  const bundledNodeCandidate = path.join(sourceDirectory, "runtime", "node");
  const rawBundledNode = await lstatOrNull(bundledNodeCandidate);
  const bundledNodeState = rawBundledNode ? await lstatContained(sourceDirectory, "runtime/node") : null;
  if (rawBundledNode && !bundledNodeState?.isFile()) {
    throw installerErrors["installer.source.invalid"]("Bundled Node is not a file", { key: "common.error.invalid" });
  }
  const bundledNodePath = bundledNodeState ? bundledNodeCandidate : null;
  const contentDigest = await computeSourceContentDigest(sourceDirectory, runtimeDependencies, bundledNodePath != null);
  const license = typeof packageMetadata.license === "string" ? packageMetadata.license : undefined;
  return { directory: sourceDirectory, version, license, runtimeDependencies, removedDependencies: [...removed].sort(), bundledNodePath, contentDigest };
}

export async function assertFreshRepositoryBuild(sourceDirectory: string): Promise<void> {
  const srcState = await lstatOrNull(path.join(sourceDirectory, "src"));
  const launchersState = await lstatOrNull(path.join(sourceDirectory, "apps/desktop/launchers"));
  if (!srcState?.isDirectory() && !launchersState?.isDirectory()) return;
  const manifest = await readJsonIfPresent<MolisWorkBuildManifest>(path.join(sourceDirectory, "dist", ".molis-work-build.json"));
  const currentDigest = await computeBuildSourceDigest(sourceDirectory);
  if (manifest?.schema_version === 1 && manifest.source_digest === currentDigest) return;
  throw installerErrors["installer.source.build_stale"]("Build digest does not match the source", { key: "workbench.installer.error.build-stale", args: { command: "pnpm install:local" } });
}

export async function computeSourceContentDigest(
  sourceDirectory: string,
  runtimeDependencies: readonly RuntimeDependencyPackage[],
  includesBundledNode: boolean,
): Promise<string> {
  const rootDigest = await digestPaths(sourceDirectory, [
    "dist", "skills", "package.json", ...await releaseAssetPaths(sourceDirectory),
    ...(includesBundledNode ? ["runtime/node"] : []),
  ]);
  const dependencies: Array<{ name: string; version: string; digest: string }> = [];
  const visit = async (dependency: RuntimeDependencyPackage): Promise<void> => {
    dependencies.push({
      name: dependency.name, version: dependency.version,
      digest: await digestPaths(dependency.directory, await runtimeDependencyReleaseEntries(dependency.directory)),
    });
    for (const nested of dependency.nests ?? []) await visit(nested);
  };
  for (const dependency of runtimeDependencies) await visit(dependency);
  return sha256Json({ root_digest: rootDigest, dependencies });
}

/** The name `safeReleaseName` gives a release directory. */
export const isReleaseName = (name: string): boolean => /^molis-work-[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(name);

export function safeReleaseName(version: string): string {
  const name = `molis-work-${version}`;
  if (!isReleaseName(name)) {
    throw installerErrors["installer.version.invalid"]("Invalid installation version", { key: "workbench.installer.error.version-invalid" });
  }
  return name;
}
