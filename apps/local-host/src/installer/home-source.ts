import { lstatOrNull } from "../file-reads.js";
import { installerErrors } from "./errors.js";
import { createHash } from "node:crypto";
import path from "node:path";
import { computeBuildSourceDigest, digestPaths, type MolisWorkBuildManifest } from "./fingerprint.js";
import { REQUIRED_RELEASE_SKILL_FILES } from "./home-contract.js";
import type { InspectedSource, RuntimeDependencyPackage } from "./home-contract.js";
import { readText as readSourceFile, readJsonIfPresent } from "./home-files.js";
import { collectRuntimeDependencies, removedByOverrides } from "./home-dependencies.js";
import { runtimeDependencyReleaseEntries } from "./package-release-files.js";
import { releaseAssetPaths } from "./release-assets.js";

export async function inspectSource(
  sourceDirectory: string,
  requestedVersion: string | undefined,
): Promise<InspectedSource> {
  const sourceState = await lstatOrNull(sourceDirectory);
  if (!sourceState?.isDirectory()) {
    throw installerErrors["installer.source.invalid"]("Installation source is not a directory", { key: "workbench.installer.error.source-missing", args: { path: sourceDirectory } });
  }
  const packageJson = path.join(sourceDirectory, "package.json");
  const packageText = await readSourceFile(packageJson, "installer.source.asset_missing");
  let packageMetadata: {
    version?: unknown;
    license?: unknown;
    dependencies?: Record<string, unknown>;
    optionalDependencies?: Record<string, unknown>;
  };
  try {
    packageMetadata = JSON.parse(packageText) as typeof packageMetadata;
  } catch {
    throw installerErrors["installer.source.invalid"]("Cannot parse installation package metadata", { key: "common.error.invalid" });
  }
  const packageVersion = String(packageMetadata.version ?? "").trim();
  const version = (requestedVersion ?? packageVersion).trim();
  safeReleaseName(version);

  for (const asset of [
    "dist/cli/main.js",
    "dist/mcp/server.js",
    "dist/web/server.js",
    ...REQUIRED_RELEASE_SKILL_FILES,
  ]) {
    const assetPath = path.join(sourceDirectory, asset);
    if (!(await lstatOrNull(assetPath))) {
      throw installerErrors["installer.source.asset_missing"](`Missing installation asset ${asset}`, { key: "workbench.installer.error.source-incomplete" });
    }
  }
  await assertFreshRepositoryBuild(sourceDirectory);
  const removed = await removedByOverrides(sourceDirectory);
  const runtimeDependencies = await collectRuntimeDependencies(packageJson, packageMetadata, removed);
  const bundledNodeCandidate = path.join(sourceDirectory, "runtime", "node");
  const bundledNodeState = await lstatOrNull(bundledNodeCandidate);
  if (bundledNodeState && !bundledNodeState.isFile()) {
    throw installerErrors["installer.source.invalid"]("Bundled Node is not a file", { key: "common.error.invalid" });
  }
  const bundledNodePath = bundledNodeState ? bundledNodeCandidate : null;
  const contentDigest = await computeSourceContentDigest(
    sourceDirectory,
    runtimeDependencies,
    bundledNodePath != null,
  );
  const license = typeof packageMetadata.license === "string" ? packageMetadata.license : undefined;
  return { directory: sourceDirectory, version, license, runtimeDependencies, removedDependencies: [...removed].sort(), bundledNodePath, contentDigest };
}

export async function assertFreshRepositoryBuild(sourceDirectory: string): Promise<void> {
  const srcState = await lstatOrNull(path.join(sourceDirectory, "src"));
  const launchersState = await lstatOrNull(path.join(sourceDirectory, "apps/desktop/launchers"));
  if (!srcState?.isDirectory() && !launchersState?.isDirectory()) return;
  const manifestPath = path.join(sourceDirectory, "dist", ".molis-work-build.json");
  const manifest = await readJsonIfPresent<MolisWorkBuildManifest>(manifestPath);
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
    "dist",
    "skills",
    "package.json",
    ...await releaseAssetPaths(sourceDirectory),
    ...(includesBundledNode ? ["runtime/node"] : []),
  ]);
  const dependencies: Array<{ name: string; version: string; digest: string }> = [];
  const visit = async (dependency: RuntimeDependencyPackage): Promise<void> => {
    dependencies.push({
      name: dependency.name,
      version: dependency.version,
      digest: await digestPaths(dependency.directory, await runtimeDependencyReleaseEntries(dependency.directory)),
    });
    for (const nested of dependency.nests ?? []) await visit(nested);
  };
  for (const dependency of runtimeDependencies) await visit(dependency);
  return createHash("sha256")
    .update(JSON.stringify({ root_digest: rootDigest, dependencies }))
    .digest("hex");
}

export function safeReleaseName(version: string): string {
  if (!version || !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(version)) {
    throw installerErrors["installer.version.invalid"]("Invalid installation version", { key: "workbench.installer.error.version-invalid" });
  }
  return `molis-work-${version}`;
}
