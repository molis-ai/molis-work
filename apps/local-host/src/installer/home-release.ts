import { lstatOrNull } from "../file-reads.js";
import { installerErrors } from "./errors.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { SCHEMA_VERSION, INSTALLER_ID, REQUIRED_RELEASE_SKILL_FILES, isCurrentReleaseManifest } from "./home-contract.js";
import type { InspectedSource, ReleaseManifest, PromotedRelease, RuntimeDependencyPackage } from "./home-contract.js";
import { writeAtomic, readJsonIfPresent } from "./home-files.js";
import { copyReleaseEntries, runtimeDependencyReleaseEntries } from "./package-release-files.js";
import { releaseAssetPaths } from "./release-assets.js";

export async function createRelease(
  stagingDirectory: string,
  source: InspectedSource,
  version: string,
): Promise<void> {
  await fs.mkdir(stagingDirectory, { recursive: false });
  const embeddedNodeModules = path.join(stagingDirectory, "node_modules");
  await fs.mkdir(embeddedNodeModules, { recursive: true });
  if (source.bundledNodePath) {
    await fs.mkdir(path.join(stagingDirectory, "runtime"), { recursive: true });
  }
  await Promise.all([
    ...(await releaseAssetPaths(source.directory)).map(entry => fs.cp(
      path.join(source.directory, entry), path.join(stagingDirectory, entry),
      { recursive: true, force: false, errorOnExist: true, dereference: true },
    )),
    fs.cp(path.join(source.directory, "dist"), path.join(stagingDirectory, "dist"), {
      recursive: true,
      force: false,
      errorOnExist: true,
      dereference: true,
    }),
    fs.cp(path.join(source.directory, "skills"), path.join(stagingDirectory, "skills"), {
      recursive: true,
      force: false,
      errorOnExist: true,
      dereference: true,
    }),
    ...(source.bundledNodePath
      ? [
          fs.cp(source.bundledNodePath, path.join(stagingDirectory, "runtime", "node"), {
            recursive: false,
            force: false,
            errorOnExist: true,
          }),
        ]
      : []),
  ]);
  if (source.bundledNodePath) {
    const bundledNode = path.join(stagingDirectory, "runtime", "node");
    await fs.chmod(bundledNode, 0o755);
    await copyLoaderLibraries(source.bundledNodePath, bundledNode);
  }
  const copyRuntimeDependency = async (dependency: RuntimeDependencyPackage, target: string): Promise<void> => {
    // Workspace packages keep their declared files. Registry packages stay
    // complete except package-manager node_modules. A second major version is
    // copied under the parent that requires it.
    const entries = await runtimeDependencyReleaseEntries(dependency.directory);
    await assertContainedDependencyLinks(dependency.directory, { onlyEntries: entries });
    await fs.mkdir(path.dirname(target), { recursive: true });
    await copyReleaseEntries(dependency.directory, target, entries);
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
    `${JSON.stringify(
      {
        name: "@molis-ai/molis-work-home-runtime",
        private: true,
        type: "module",
        version,
        license: source.license,
        dependencies: Object.fromEntries(
          source.runtimeDependencies.map((dependency) => [dependency.name, dependency.version]),
        ),
        ...(source.removedDependencies.length ? { "molis-work": { removed_dependencies: source.removedDependencies } } : {}),
      },
      null,
      2,
    )}\n`,
  );
  await writeAtomic(
    path.join(stagingDirectory, "release.json"),
    `${JSON.stringify(
      {
        schema_version: SCHEMA_VERSION,
        installer: INSTALLER_ID,
        version,
        dependencies: "embedded",
        ...(source.bundledNodePath ? { node_runtime: "embedded" as const } : {}),
        content_digest: source.contentDigest,
        created_at: new Date().toISOString(),
      } satisfies ReleaseManifest,
      null,
      2,
    )}\n`,
  );
}

const execFileAsync = promisify(execFile);

/** Homebrew Node resolves @rpath/libnode beside the executable or in ../lib. Keep the library beside the copied binary. */
async function copyLoaderLibraries(binary: string, destinationBinary: string): Promise<void> {
  let listing = "";
  try {
    listing = String((await execFileAsync("otool", ["-L", binary], { env: hostChildEnvironment(process.env), shell: false })).stdout);
  } catch {
    return;
  }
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
  const starts = options.onlyEntries
    ? options.onlyEntries.map((entry) => path.join(rootDirectory, entry))
    : [rootDirectory];
  const visitLink = async (entryPath: string): Promise<void> => {
    const resolvedTarget = await assertLinkStaysInsideRelease(canonicalRoot, entryPath);
    if (!visited.has(resolvedTarget) && (await fs.stat(resolvedTarget)).isDirectory()) {
      visited.add(resolvedTarget);
      pending.push(resolvedTarget);
    }
  };
  for (const start of starts) {
    const state = await fs.lstat(start);
    if (state.isSymbolicLink()) {
      await visitLink(start);
      continue;
    }
    if (state.isDirectory()) {
      const canonicalDir = await fs.realpath(start);
      if (!visited.has(canonicalDir) || start === rootDirectory) {
        visited.add(canonicalDir);
        pending.push(start);
      }
    }
  }
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (directory === rootDirectory && ignoredTopLevelDirectories.has(entry.name)) continue;
        const canonicalDir = await fs.realpath(entryPath);
        if (!visited.has(canonicalDir)) {
          visited.add(canonicalDir);
          pending.push(entryPath);
        }
        continue;
      }
      if (!entry.isSymbolicLink()) continue;
      await visitLink(entryPath);
    }
  }
}

async function assertLinkStaysInsideRelease(canonicalRoot: string, entryPath: string): Promise<string> {
  const target = await fs.readlink(entryPath);
  if (path.isAbsolute(target)) {
    throw installerErrors["installer.source.invalid"]("Dependency symlink escapes the release directory", { key: "workbench.installer.error.external-link", args: { path: entryPath } });
  }
  let resolvedTarget: string;
  try {
    resolvedTarget = await fs.realpath(entryPath);
  } catch {
    throw installerErrors["installer.source.invalid"]("Dependency symlink cannot be resolved inside the release directory", { key: "workbench.installer.error.external-link", args: { path: entryPath } });
  }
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
  const required = [
    "dist/cli/main.js",
    "dist/mcp/server.js",
    "dist/web/server.js",
    ...REQUIRED_RELEASE_SKILL_FILES,
    "node_modules",
    "package.json",
    ...(usesBundledNode ? ["runtime/node"] : []),
  ];
  const states = await Promise.all(required.map((item) => lstatOrNull(path.join(releaseDirectory, item))));
  if (!states.every(Boolean)) return "repairable";
  const nodeModulesState = states[required.indexOf("node_modules")];
  if (!nodeModulesState?.isDirectory() || nodeModulesState.isSymbolicLink()) return "repairable";
  if (usesBundledNode && (!states.at(-1)?.isFile() || (process.platform !== "win32" && !(states.at(-1)!.mode & 0o100)))) return "repairable";
  // Check the same dependency tree the installer copied, including nested versions.
  async function present(source: string, installed: string): Promise<boolean> {
    const copied = await lstatOrNull(installed);
    if (!copied) return false;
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
      const target = path.join(root, "node_modules", ...dependency.name.split("/"));
      if (!(await lstatOrNull(target))?.isDirectory()) return false;
      for (const entry of await runtimeDependencyReleaseEntries(dependency.directory)) {
        if (!await present(path.join(dependency.directory, entry), path.join(target, entry))) return false;
      }
      if (dependency.nests && !await complete(target, dependency.nests)) return false;
    }
    return true;
  }
  if (manifest.content_digest === expectedContentDigest && !await complete(releaseDirectory, dependencies)) return "repairable";
  return manifest.content_digest === expectedContentDigest ? "valid" : "refreshable";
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
