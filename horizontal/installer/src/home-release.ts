import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { type Dirent, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { lstatOrNull } from "@molis-ai/molis-work-host-base";
import { installerErrors, writeAtomic } from "./errors.js";
import {
  INSTALLER_ID,
  isCurrentReleaseManifest,
  lstatContained,
  readJsonIfPresent,
  readOwnedJson,
  REQUIRED_RELEASE_FILES,
  SCHEMA_VERSION,
  type InspectedSource,
  type InstallManifest,
  type PromotedRelease,
  type ReleaseManifest,
  type RuntimeDependencyPackage,
} from "./home-contract.js";
import { copyReleaseEntries, isReleaseName, makeTerminalHelpersExecutable, releaseAssetPaths, runtimeDependencyReleaseEntries } from "./home-source.js";

export async function createRelease(stagingDirectory: string, source: InspectedSource, version: string): Promise<void> {
  await fs.mkdir(stagingDirectory, { recursive: false });
  const embeddedNodeModules = path.join(stagingDirectory, "node_modules");
  await fs.mkdir(embeddedNodeModules, { recursive: true });
  if (source.bundledNodePath) await fs.mkdir(path.join(stagingDirectory, "runtime"), { recursive: true });
  await Promise.all([
    ...(await releaseAssetPaths(source.directory)).map(entry => fs.cp(
      path.join(source.directory, entry), path.join(stagingDirectory, entry),
      { recursive: true, force: false, errorOnExist: true, dereference: true },
    )),
    fs.cp(path.join(source.directory, "dist"), path.join(stagingDirectory, "dist"), { recursive: true, force: false, errorOnExist: true, dereference: true }),
    fs.cp(path.join(source.directory, "skills"), path.join(stagingDirectory, "skills"), { recursive: true, force: false, errorOnExist: true, dereference: true }),
    ...(source.bundledNodePath
      ? [fs.cp(source.bundledNodePath, path.join(stagingDirectory, "runtime", "node"), { recursive: false, force: false, errorOnExist: true })]
      : []),
  ]);
  if (source.bundledNodePath) {
    const bundledNode = path.join(stagingDirectory, "runtime", "node");
    await fs.chmod(bundledNode, 0o755);
    await copyLoaderLibraries(source.bundledNodePath, bundledNode);
  }
  const copyRuntimeDependency = async (dependency: RuntimeDependencyPackage, target: string): Promise<void> => {
    const entries = await runtimeDependencyReleaseEntries(dependency.directory);
    await assertContainedDependencyLinks(dependency.directory, { onlyEntries: entries });
    await fs.mkdir(path.dirname(target), { recursive: true });
    await copyReleaseEntries(dependency.directory, target, entries);
    if (dependency.name === "node-pty") await makeTerminalHelpersExecutable(target);
    for (const nested of dependency.nests ?? []) {
      await copyRuntimeDependency(nested, path.join(target, "node_modules", ...nested.name.split("/")));
    }
  };
  for (const dependency of source.runtimeDependencies) {
    await copyRuntimeDependency(dependency, path.join(embeddedNodeModules, ...dependency.name.split("/")));
  }
  await assertContainedDependencyLinks(embeddedNodeModules);
  await writeAtomic(
    path.join(stagingDirectory, "package.json"),
    `${JSON.stringify({
      name: "@molis-ai/molis-work-home-runtime",
      private: true,
      type: "module",
      version,
      license: source.license,
      dependencies: Object.fromEntries(source.runtimeDependencies.map((dependency) => [dependency.name, dependency.version])),
      ...(source.removedDependencies.length ? { "molis-work": { removed_dependencies: source.removedDependencies } } : {}),
    }, null, 2)}\n`,
  );
  await writeAtomic(
    path.join(stagingDirectory, "release.json"),
    `${JSON.stringify({
      schema_version: SCHEMA_VERSION,
      installer: INSTALLER_ID,
      version,
      dependencies: "embedded",
      ...(source.bundledNodePath ? { node_runtime: "embedded" as const } : {}),
      content_digest: source.contentDigest,
      created_at: new Date().toISOString(),
    } satisfies ReleaseManifest, null, 2)}\n`,
  );
}

const execFileAsync = promisify(execFile);

/** Homebrew Node resolves @rpath/libnode beside the executable or in ../lib. Keep the library beside the copied binary. */
async function copyLoaderLibraries(binary: string, destinationBinary: string): Promise<void> {
  let listing = "";
  try { listing = String((await execFileAsync("otool", ["-L", binary], { env: hostChildEnvironment(process.env), shell: false })).stdout); }
  catch { return; }
  const origin = path.dirname(binary);
  const destination = path.dirname(destinationBinary);
  const seen = new Set<string>();
  for (const line of listing.split("\n").slice(1)) {
    const spec = line.trim().split(/\s+/u)[0] ?? "";
    if (!spec.startsWith("@rpath/") && !spec.startsWith("@loader_path/")) continue;
    const base = path.basename(spec);
    if (seen.has(base)) continue;
    seen.add(base);
    const candidates = [
      path.join(origin, base),
      path.resolve(origin, "../lib", base),
      spec.replace("@loader_path", origin).replace("@rpath", path.resolve(origin, "../lib")),
    ];
    for (const candidate of candidates) {
      if (!(await lstatOrNull(candidate))?.isFile()) continue;
      await fs.copyFile(candidate, path.join(destination, base));
      break;
    }
  }
}

async function assertContainedDependencyLinks(
  rootDirectory: string,
  options: { ignoredTopLevelDirectories?: readonly string[]; onlyEntries?: readonly string[] } = {},
): Promise<void> {
  const canonicalRoot = await fs.realpath(rootDirectory);
  const ignoredTopLevelDirectories = new Set(options.ignoredTopLevelDirectories ?? []);
  const visited = new Set<string>([canonicalRoot]);
  const pending: string[] = [];
  const starts = options.onlyEntries ? options.onlyEntries.map((entry) => path.join(rootDirectory, entry)) : [rootDirectory];
  const visitLink = async (entryPath: string): Promise<void> => {
    const resolvedTarget = await assertLinkStaysInsideRelease(canonicalRoot, entryPath);
    if (!visited.has(resolvedTarget) && (await fs.stat(resolvedTarget)).isDirectory()) {
      visited.add(resolvedTarget);
      pending.push(resolvedTarget);
    }
  };
  for (const start of starts) {
    const state = await fs.lstat(start);
    if (state.isSymbolicLink()) { await visitLink(start); continue; }
    if (state.isDirectory()) {
      const canonicalDir = await fs.realpath(start);
      if (!visited.has(canonicalDir) || start === rootDirectory) { visited.add(canonicalDir); pending.push(start); }
    }
  }
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (directory === rootDirectory && ignoredTopLevelDirectories.has(entry.name)) continue;
        const canonicalDir = await fs.realpath(entryPath);
        if (!visited.has(canonicalDir)) { visited.add(canonicalDir); pending.push(entryPath); }
        continue;
      }
      if (entry.isSymbolicLink()) await visitLink(entryPath);
    }
  }
}

async function assertLinkStaysInsideRelease(canonicalRoot: string, entryPath: string): Promise<string> {
  const target = await fs.readlink(entryPath);
  if (path.isAbsolute(target)) {
    throw installerErrors["installer.source.invalid"]("Dependency symlink escapes the release directory", { key: "workbench.installer.error.external-link", args: { path: entryPath } });
  }
  let resolvedTarget: string;
  try { resolvedTarget = await fs.realpath(entryPath); }
  catch { throw installerErrors["installer.source.invalid"]("Dependency symlink cannot be resolved inside the release directory", { key: "workbench.installer.error.external-link", args: { path: entryPath } }); }
  const relative = path.relative(canonicalRoot, resolvedTarget);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw installerErrors["installer.source.invalid"]("Dependency symlink escapes the release directory", { key: "workbench.installer.error.external-link", args: { path: entryPath } });
  }
  return resolvedTarget;
}

export async function inspectRelease(
  releaseDirectory: string,
  version: string,
  expectedContentDigest: string,
  expectsBundledNode: boolean,
  dependencies: readonly RuntimeDependencyPackage[],
): Promise<"missing" | "valid" | "refreshable" | "repairable"> {
  const state = await lstatOrNull(releaseDirectory);
  if (!state) return "missing";
  if (!state.isDirectory()) {
    throw installerErrors["installer.release.conflict"]("Unowned file at the release path", { key: "workbench.installer.error.file-not-owned", args: { path: releaseDirectory } });
  }
  const manifest = await readJsonIfPresent<unknown>(path.join(releaseDirectory, "release.json"));
  if (!isCurrentReleaseManifest(manifest) || manifest.version !== version) {
    throw installerErrors["installer.release.conflict"]("Unowned directory at the release path", { key: "workbench.installer.error.file-not-owned", args: { path: releaseDirectory } });
  }
  const usesBundledNode = manifest.node_runtime === "embedded";
  if (manifest.content_digest === expectedContentDigest && usesBundledNode !== expectsBundledNode) {
    throw installerErrors["installer.release.conflict"]("Bundled Node does not match release metadata", { key: "common.error.invalid" });
  }
  const required = [...REQUIRED_RELEASE_FILES, "package.json", ...(usesBundledNode ? ["runtime/node"] : [])];
  const [modules, ...files] = await Promise.all(
    ["node_modules", ...required].map(item => lstatContained(releaseDirectory, item)),
  );
  if (!modules?.isDirectory() || !files.every(file => file?.isFile())) return "repairable";
  if (usesBundledNode && process.platform !== "win32" && !(files.at(-1)!.mode & 0o100)) return "repairable";

  async function present(source: string, installed: string, root?: string, rel?: string): Promise<boolean> {
    const copied = root !== undefined && rel !== undefined ? await lstatContained(root, rel) : await lstatOrNull(installed);
    if (!copied || copied.isSymbolicLink()) return false;
    if (!(await fs.stat(source)).isDirectory()) return copied.isFile();
    if (!copied.isDirectory()) return false;
    const [original, actual] = await Promise.all([fs.readdir(source, { withFileTypes: true }), fs.readdir(installed, { withFileTypes: true })]);
    const byName = new Map(actual.map(item => [item.name, item]));
    for (const item of original) {
      if (item.isFile()) {
        if (!byName.get(item.name)?.isFile()) return false;
      } else if (!await present(path.join(source, item.name), path.join(installed, item.name))) return false;
    }
    return true;
  }
  async function complete(root: string, packages: readonly RuntimeDependencyPackage[]): Promise<boolean> {
    for (const dependency of packages) {
      const rel = path.join("node_modules", ...dependency.name.split("/"));
      const target = path.join(root, rel);
      if (!(await lstatContained(root, rel))?.isDirectory()) return false;
      for (const entry of await runtimeDependencyReleaseEntries(dependency.directory)) {
        if (!await present(path.join(dependency.directory, entry), path.join(target, entry), target, entry)) return false;
      }
      if (dependency.nests && !await complete(target, dependency.nests)) return false;
    }
    return true;
  }
  if (manifest.content_digest === expectedContentDigest && !await complete(releaseDirectory, dependencies)) return "repairable";
  return manifest.content_digest === expectedContentDigest ? "valid" : "refreshable";
}

const INSTALL_ID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
/** The two names a directory of ours has only while one installation runs: `installProgram`'s staging copy and `promoteRelease`'s backup. */
const LEFTOVER = new RegExp(`^(?:\\.staging-(?<staged>.+)|(?<kept>.+)\\.backup)-${INSTALL_ID}$`, "u");

/** Whether an entry of `releases/` is what an installation cut short leaves behind. A link never is, whatever its name. */
export function isInstallLeftover(entry: Dirent): boolean {
  const { staged, kept } = LEFTOVER.exec(entry.name)?.groups ?? {};
  return entry.isDirectory() && isReleaseName(staged ?? kept ?? "");
}

/** Only the installer holding the Home's installation writer calls this, after `recoverRefresh` has taken the copies its journal names. */
export async function removeInstallLeftovers(home: string): Promise<string[]> {
  const releases = path.join(home, "releases");
  if (!(await lstatOrNull(releases))?.isDirectory()) return [];
  const leftovers = (await fs.readdir(releases, { withFileTypes: true })).filter(isInstallLeftover).map(entry => path.join(releases, entry.name));
  for (const leftover of leftovers) await fs.rm(leftover, { recursive: true, force: true });
  return leftovers;
}

export async function promoteRelease(
  stagingDirectory: string,
  releaseDirectory: string,
  repairing: boolean,
  refresh?: { backup: string; afterBackup(): Promise<void> },
): Promise<PromotedRelease> {
  if (!repairing) {
    await fs.rename(stagingDirectory, releaseDirectory);
    return { releaseDirectory, created: true, backupDirectory: null };
  }
  const backupDirectory = refresh?.backup ?? `${releaseDirectory}.backup-${randomUUID()}`;
  await fs.rename(releaseDirectory, backupDirectory);
  try {
    await refresh?.afterBackup();
    await fs.rename(stagingDirectory, releaseDirectory);
    return { releaseDirectory, created: false, backupDirectory };
  } catch (error) {
    await fs.rename(backupDirectory, releaseDirectory);
    throw error;
  }
}

export async function rollbackPromotedRelease(promoted: PromotedRelease): Promise<void> {
  try {
    if (promoted.created) {
      await fs.rm(promoted.releaseDirectory, { recursive: true, force: true });
      return;
    }
    if (promoted.backupDirectory) {
      await fs.rm(promoted.releaseDirectory, { recursive: true, force: true });
      await fs.rename(promoted.backupDirectory, promoted.releaseDirectory);
    }
  } catch {
    // Preserve the original error. A later repair can recover this owned release.
  }
}

// ── Same-version refresh journal & recovery ──────────────────────────────────

const pendingPath = (home: string) => path.join(home, "config", "installation.pending.json");
const refreshConflict = () => installerErrors["installer.release.conflict"]("Cannot verify interrupted release replacement", { key: "common.error.invalid" });

export async function beginRefresh(home: string, previous: InstallManifest, next: string, id: string) {
  const backup = path.join(home, previous.release_path) + ".previous";
  if (await lstatOrNull(backup) || await lstatOrNull(pendingPath(home))) throw refreshConflict();
  const pending = { version: previous.version, from: previous.content_digest, to: next, id };
  await writeAtomic(pendingPath(home), JSON.stringify(pending), 0o600);
  return backup;
}

async function releaseDigest(directory: string, version: string) {
  const state = await lstatOrNull(directory);
  if (!state) return null;
  const file = path.join(directory, "release.json");
  if (!state.isDirectory() || !(await lstatOrNull(file))?.isFile()) throw refreshConflict();
  const release = await readJsonIfPresent<unknown>(file);
  if (!isCurrentReleaseManifest(release) || release.version !== version) throw refreshConflict();
  return release.content_digest;
}

// Only the installer holding the Home's installation writer may recover a refresh.
export async function recoverRefresh(home: string): Promise<void> {
  const file = pendingPath(home);
  const state = await lstatOrNull(file);
  if (!state) return;
  if (!state.isFile() || state.nlink !== 1 || !(await lstatOrNull(path.join(home, "config")))?.isDirectory()
    || !(await lstatOrNull(path.join(home, "releases")))?.isDirectory()) throw refreshConflict();
  const receiptPath = path.join(home, "config", "installation.json");
  if (!(await lstatOrNull(receiptPath))?.isFile()) throw refreshConflict();
  const receipt = await readOwnedJson(receiptPath);
  const pending = await readJsonIfPresent<Record<string, unknown>>(file);
  if (!receipt || !pending || Object.keys(pending).length !== 4 || pending.version !== receipt.version
    || typeof pending.from !== "string" || !/^[0-9a-f]{64}$/.test(pending.from)
    || typeof pending.to !== "string" || !/^[0-9a-f]{64}$/.test(pending.to)
    || typeof pending.id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(pending.id)) throw refreshConflict();
  const { from, to, id } = pending;
  const active = path.join(home, receipt.release_path);
  const backup = active + ".previous";
  const stage = path.join(path.dirname(active), `.staging-${path.basename(active)}-${id}`);
  const [live, old, staged] = await Promise.all([active, backup, stage].map(dir => releaseDigest(dir, receipt.version)));
  if (old !== null && old !== from) throw refreshConflict();
  const committed = receipt.content_digest === to && live === to;
  if (staged !== null && (staged !== (committed ? from : to) || (old && live))) throw refreshConflict();
  let discardStage = !!staged;
  if (committed) {
    if (old) { await fs.rename(backup, stage); discardStage = true; }
  } else if (receipt.content_digest === from) {
    if (old) {
      if (live !== null) {
        if (live !== to || staged) throw refreshConflict();
        await fs.rename(active, stage);
        discardStage = true;
      }
      await fs.rename(backup, active);
    } else if (live !== from) throw refreshConflict();
  } else throw refreshConflict();
  await fs.unlink(file);
  if (discardStage) await fs.rm(stage, { recursive: true });
}
