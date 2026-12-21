import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { exists, readTextOrNull } from "../file-reads.js";
import { createHash } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH } from "../web-control-token.js";
import { CURRENT_LAUNCHER_NAMES, isCurrentInstallManifest, isCurrentReleaseManifest, isOwnedLauncherText } from "./home-contract.js";
import type { MolisWorkUninstallChange } from "./uninstall-contract.js";
export async function inspectOwnedHomeAssets(homeDirectory: string): Promise<{
  ownedPaths: string[];
  snapshotPaths: string[];
  conflicts: string[];
}> {
  const ownedPaths: string[] = [];
  const snapshotPaths: string[] = [];
  const conflicts: string[] = [];
  const manifestPath = path.join(homeDirectory, "config", "installation.json");
  const controlTokenPath = path.join(homeDirectory, WEB_CONTROL_TOKEN_RELATIVE_PATH);
  const manifestText = await readTextOrNull(manifestPath);
  snapshotPaths.push(manifestPath);
  snapshotPaths.push(controlTokenPath);
  if (manifestText != null) {
    const manifest = parseOwnedJson(manifestText);
    if (isCurrentInstallManifest(manifest)) ownedPaths.push(manifestPath);
    else conflicts.push(readWorkbenchText("workbench.installer.error.removal-unowned", undefined, textArgs({ path: manifestPath })));
  }
  const controlToken = await readTextOrNull(controlTokenPath);
  if (controlToken != null) {
    const token = controlToken.trim();
    if (token.length >= 32 && token.length <= 512 && !/[\r\n]/.test(token)) ownedPaths.push(controlTokenPath);
    else conflicts.push(readWorkbenchText("workbench.installer.error.removal-changed", undefined, textArgs({ path: controlTokenPath })));
  }
  for (const launcher of CURRENT_LAUNCHER_NAMES.map((name) => path.join(homeDirectory, "bin", name))) {
    const text = await readTextOrNull(launcher);
    snapshotPaths.push(launcher);
    if (text == null) continue;
    if (isOwnedLauncherText(text)) ownedPaths.push(launcher);
    else conflicts.push(readWorkbenchText("workbench.installer.error.removal-changed", undefined, textArgs({ path: launcher })));
  }
  const releasesDirectory = path.join(homeDirectory, "releases");
  const entries = await fs.readdir(releasesDirectory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    const releasePath = path.join(releasesDirectory, entry.name);
    const releaseManifestPath = path.join(releasePath, "release.json");
    const releaseManifestText = entry.isDirectory() ? await readTextOrNull(releaseManifestPath) : null;
    snapshotPaths.push(releaseManifestPath);
    const manifest = releaseManifestText == null ? null : parseOwnedJson(releaseManifestText);
    if (entry.isDirectory() && isCurrentReleaseManifest(manifest)) ownedPaths.push(releasePath);
    else conflicts.push(readWorkbenchText("workbench.installer.error.removal-unowned", undefined, textArgs({ path: releasePath })));
  }
  return { ownedPaths, snapshotPaths, conflicts };
}

export function assetKind(target: string): MolisWorkUninstallChange["kind"] {
  if (target.endsWith("installation.json")) return "install_manifest";
  if (target.includes(`${path.sep}releases${path.sep}`)) return "release";
  return "launcher";
}

export function assetKindLabel(kind: MolisWorkUninstallChange["kind"]): string {
  if (kind === "install_manifest") return readWorkbenchText("workbench.installer.asset.install-manifest");
  if (kind === "release") return readWorkbenchText("workbench.installer.asset.release");
  return readWorkbenchText("workbench.installer.asset.launcher");
}

export async function pathFingerprint(target: string, omit?: (name: string, info: Stats) => boolean): Promise<string | null> {
  try {
    const state = await fs.lstat(target);
    if (state.isSymbolicLink()) return `link:${digest(await fs.readlink(target))}`;
    if (state.isDirectory()) {
      if (omit) return directoryFingerprint(target, omit);
      const entries = await fs.readdir(target);
      return `directory:${state.mtimeMs}:${entries.sort().join("\0")}`;
    }
    if (!state.isFile()) return `special:${state.dev}:${state.ino}:${state.mode}`;
    return `file:${digest(await fs.readFile(target))}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Metadata only: do not open/close the live ownership inode, follow links, or read key/SDK content. */
async function directoryFingerprint(root: string, omit: (relative: string, info: Stats) => boolean): Promise<string> {
  const hash = createHash("sha256");
  const visit = async (relative: string): Promise<void> => {
    const target = relative ? path.join(root, relative) : root, info = await fs.lstat(target);
    if (relative && omit(relative.split(path.sep).join("/"), info)) return;
    const identity = [relative, info.dev, info.ino, info.mode];
    hash.update(JSON.stringify(info.isDirectory() ? identity : [...identity, info.size, info.mtimeMs, info.ctimeMs]));
    if (info.isDirectory()) for (const name of (await fs.readdir(target)).sort()) await visit(relative ? path.join(relative, name) : name);
  };
  await visit("");
  return `directory:${hash.digest("hex")}`;
}

export async function existingPaths(paths: string[]): Promise<string[]> {
  const checks = await Promise.all(paths.map(async (target) => ({ target, exists: await exists(target) })));
  return checks.filter((item) => item.exists).map((item) => item.target);
}

export async function removeEmptyDirectory(target: string): Promise<boolean> {
  try {
    await fs.rmdir(target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") return false;
    throw error;
  }
}

function parseOwnedJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

export function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
