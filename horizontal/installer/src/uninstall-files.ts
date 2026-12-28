import { createHash } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import type { ProjectRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { acquireStorageOwner, assertStorageOwner, hasOnlyStorageOwnerFiles, type HomeStoreRegistry, type StorageOwner } from "@molis-ai/molis-work-storage";
import { hostErrors, readWorkbenchText, exists, lstatOrNull, readTextOrNull } from "@molis-ai/molis-work-host-base";
import { digest, installerErrors, type InstallerFailure } from "./errors.js";
import { CURRENT_LAUNCHER_NAMES, installerDirectory, isCurrentInstallManifest, isCurrentReleaseManifest, isOwnedLauncherText } from "./home-contract.js";
import { isInstallLeftover } from "./home-release.js";
import type { InstallerHost, RunningHost } from "./installer-host.js";
import type { RuntimeIntegrationService } from "./runtime-integration.js";
import type { RuntimeIntegrationPlan } from "./runtime-integration-contract.js";
import type { MolisWorkWebServiceManager } from "./web-service.js";
import type { MolisWorkWebServicePlan } from "./web-service-platform.js";

// ── Uninstall contracts ──────────────────────────────────────────────────────

export const UNINSTALL_OWNER = "molis-work-uninstall-v1";

export interface MolisWorkUninstallChange {
  kind: "runtime" | "web_service" | "control_token" | "launcher" | "release" | "install_manifest" | "user_data";
  target: string;
  description: string;
}

export interface MolisWorkUninstallPlan {
  plan_id: string;
  status: "ready" | "no_change" | "conflict";
  home_directory: string;
  purge_user_data: boolean;
  user_project_count: number;
  changes: MolisWorkUninstallChange[];
  preserved_paths: string[];
  conflicts: string[];
  confirmation: string;
  message: string;
}

export interface MolisWorkUninstallResult {
  status: "uninstalled" | "purged" | "unchanged" | "declined";
  home_directory: string;
  removed_paths: string[];
  preserved_paths: string[];
  receipt_path: string | null;
  message: string;
}

export interface MolisWorkUninstallServiceOptions {
  homeDirectory?: string;
  /** The Host the person uninstalls from, when one is running in this process. */
  runningHost?: RunningHost;
  projects: UninstallProjectAccess;
  runtimeIntegrationService?: RuntimeIntegrationService;
  webServiceManager?: MolisWorkWebServiceManager;
}

export interface PreparedUninstallPlan {
  purgeRegistry?: HomeStoreRegistry;
  publicPlan: MolisWorkUninstallPlan;
  projectIds: string[];
  snapshotHash: string;
  runtimePlans: RuntimeIntegrationPlan[];
  webPlan: MolisWorkWebServicePlan;
  ownedPaths: string[];
  purgeDataPaths: string[];
  snapshotPaths: string[];
}

interface CatalogInspection {
  projects: ProjectRecord[];
  conflict: string | null;
}

export interface UninstallReceipt {
  schema_version: 1;
  owner: typeof UNINSTALL_OWNER;
  plan_id: string;
  home_directory: string;
  purge_user_data: boolean;
  preserved_projects: Array<{ project_id: string; display_name: string }>;
  completed_steps: string[];
  removed_paths: string[];
  state: "in_progress" | "complete" | "failed";
  error: InstallerFailure | null;
  updated_at: string;
}

export interface UninstallProjectAccess {
  inspect(): Promise<CatalogInspection>;
}

// ── Owned asset inspection & path fingerprinting (S-12) ──────────────────────

export async function inspectOwnedHomeAssets(host: InstallerHost, homeDirectory: string): Promise<{
  ownedPaths: string[];
  snapshotPaths: string[];
  conflicts: string[];
}> {
  const ownedPaths: string[] = [], snapshotPaths: string[] = [], conflicts: string[] = [];
  const manifestPath = path.join(homeDirectory, "config", "installation.json");
  const controlTokenPath = host.controlTokenPath(homeDirectory);
  const manifestText = await readTextOrNull(manifestPath);
  snapshotPaths.push(manifestPath, controlTokenPath);
  if (manifestText != null) {
    if (isCurrentInstallManifest(parseOwnedJson(manifestText))) ownedPaths.push(manifestPath);
    else conflicts.push(readWorkbenchText("workbench.installer.error.removal-unowned", undefined, textArgs({ path: manifestPath })));
  }
  const controlToken = await readTextOrNull(controlTokenPath);
  if (controlToken != null) {
    const token = controlToken.trim();
    if (token.length >= 32 && token.length <= 512 && !/[\r\n\0]/.test(token)) ownedPaths.push(controlTokenPath);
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
  // What an installation cut short left here is ours too, unless an installation is writing it now.
  const abandoned = entries.some(isInstallLeftover) && (await lstatOrNull(releasesDirectory))?.isDirectory() === true
    && !await installationRunning(homeDirectory);
  for (const entry of entries) {
    const releasePath = path.join(releasesDirectory, entry.name);
    const releaseManifestPath = path.join(releasePath, "release.json");
    const releaseManifestText = entry.isDirectory() ? await readTextOrNull(releaseManifestPath) : null;
    snapshotPaths.push(releaseManifestPath);
    const manifest = releaseManifestText == null ? null : parseOwnedJson(releaseManifestText);
    if (isInstallLeftover(entry) ? abandoned : entry.isDirectory() && isCurrentReleaseManifest(manifest)) ownedPaths.push(releasePath);
    else conflicts.push(readWorkbenchText("workbench.installer.error.removal-unowned", undefined, textArgs({ path: releasePath })));
  }
  return { ownedPaths, snapshotPaths, conflicts };
}

async function installationRunning(home: string): Promise<boolean> {
  const directory = installerDirectory(home);
  if (!(await lstatOrNull(directory))?.isDirectory()) return false;
  try { acquireStorageOwner(directory).release(); return false; }
  catch (error) {
    if (error instanceof ActionError && error.code === "storage.owner.busy") return true;
    throw error;
  }
}

export function assetKind(host: InstallerHost, home: string, target: string): MolisWorkUninstallChange["kind"] {
  if (target === host.controlTokenPath(home)) return "control_token";
  if (target === path.join(home, "config", "installation.json")) return "install_manifest";
  if (path.dirname(target) === path.join(home, "releases")) return "release";
  return "launcher";
}

export function assetKindLabel(kind: MolisWorkUninstallChange["kind"]): string {
  if (kind === "control_token") return readWorkbenchText("workbench.installer.asset.control-token");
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
  try { await fs.rmdir(target); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") return false;
    throw error;
  }
}

function parseOwnedJson(text: string): unknown {
  return parseJson(text, null);
}

// ── Storage ownership & purge safety guards (S-07, S-12) ─────────────────────

/** Admission and retention are synchronous; the existing Host close waits for the operation's final settlement. */
export async function withUninstallOwner<T>(host: InstallerHost, home: string, running: RunningHost | undefined, operation: (owner: StorageOwner) => Promise<T>, purge = false): Promise<T> {
  if (!running || purge) {
    let owner: StorageOwner;
    try { owner = purge ? acquireStorageOwner(host.agentRuntimeDirectory(home)) : host.acquireHome(home); }
    catch (error) {
      if (purge && error instanceof ActionError && error.code === "storage.owner.busy") {
        throw new ActionError(error.code, "Storage owner busy before purge", { kind: error.kind, cause: error, text_key: "workbench.installer.error.purge-busy" });
      }
      throw error;
    }
    try { return await operation(owner); }
    finally { owner.release(); }
  }
  if (!running.running()) throw hostErrors.closed("Host closed before uninstall", { key: "workbench.installer.error.uninstall-closed" });
  const owner = running.ownHome(home);
  let settled!: () => void;
  const pending = new Promise<void>(resolve => { settled = resolve; });
  const forget = running.retain(() => pending);
  try { return await operation(owner); }
  finally { settled(); forget(); }
}

const ownerFiles = new Set([
  ".molis-runtime-owner.db", ".molis-runtime-owner.db-journal", ".molis-runtime-owner.db-wal", ".molis-runtime-owner.db-shm",
]);

export function purgePathFingerprint(host: InstallerHost, home: string, target: string, registry: HomeStoreRegistry): Promise<string | null> {
  const store = registry.get(path.relative(home, target).split(path.sep).join("/"));
  if (!store) return pathFingerprint(target);
  return pathFingerprint(target, (name, info) => {
    if (!info.isFile() || info.nlink !== 1) return false;
    if (target === host.agentRuntimeDirectory(home) && ownerFiles.has(name)) return true;
    const sidecar = /^(.*)-(shm|wal)$/u.exec(name);
    if (!sidecar || (sidecar[2] === "wal" && info.size !== 0)) return false;
    const file = sidecar[1]!;
    return /\.(?:db|sqlite)$/u.test(file) || file === (store.library?.file ?? store.path + ".db");
  });
}

export async function inspectPurgeInventory(host: InstallerHost, home: string, planned: readonly string[], receipt: string): Promise<string[]> {
  const runtime = host.agentRuntimeDirectory(home), roots = new Set(["config", "bin", "releases"]), conflicts: string[] = [];
  const covered = [...planned, receipt];
  const visit = async (target: string): Promise<void> => {
    const info = await fs.lstat(target);
    if (target === runtime) {
      if (!info.isDirectory() || info.isSymbolicLink()) { conflicts.push(readWorkbenchText("workbench.installer.error.purge-directory")); return; }
      for (const name of await fs.readdir(runtime)) {
        const item = await fs.lstat(path.join(runtime, name));
        if (ownerFiles.has(name)) {
          if (!item.isFile() || item.nlink !== 1) conflicts.push(readWorkbenchText("workbench.installer.error.purge-link", undefined, textArgs({ path: `agent-runtime/${name}` })));
        } else if (!planned.includes(runtime)) conflicts.push(readWorkbenchText("workbench.installer.error.purge-unplanned", undefined, textArgs({ path: `agent-runtime/${name}` })));
      }
      return;
    }
    if (covered.some(owned => target === owned || target.startsWith(owned + path.sep))) return;
    if (roots.has(path.relative(home, target)) && info.isDirectory() && !info.isSymbolicLink()) {
      for (const name of await fs.readdir(target)) await visit(path.join(target, name));
      return;
    }
    conflicts.push(readWorkbenchText("workbench.installer.error.purge-unplanned", undefined, textArgs({ path: path.relative(home, target) })));
  };
  const entries = await fs.readdir(home).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of entries) await visit(path.join(home, name));
  return conflicts;
}

export async function purgeRegisteredPath(host: InstallerHost, home: string, target: string, owner: StorageOwner): Promise<string[]> {
  if (target !== host.agentRuntimeDirectory(home)) {
    await fs.rm(target, { recursive: true, force: true });
    return [target];
  }
  assertStorageOwner(target, owner);
  const removed: string[] = [];
  for (const name of await fs.readdir(target)) {
    if (ownerFiles.has(name)) continue;
    assertStorageOwner(target, owner);
    const file = path.join(target, name);
    await fs.rm(file, { recursive: true, force: true });
    removed.push(file);
  }
  if (!hasOnlyStorageOwnerFiles(target, owner)) throw installerErrors["installer.uninstall.conflict"]("User data remains in the runtime directory after purge", { key: "workbench.installer.error.purge-incomplete" });
  return removed;
}

export async function assertPurgeComplete(host: InstallerHost, home: string, owner: StorageOwner): Promise<void> {
  const runtime = host.agentRuntimeDirectory(home);
  assertStorageOwner(runtime, owner);
  if ((await fs.readdir(home)).some(name => name !== "agent-runtime")
    || (await fs.readdir(runtime)).some(name => !ownerFiles.has(name)) || !hasOnlyStorageOwnerFiles(runtime, owner)) {
    throw installerErrors["installer.uninstall.conflict"]("Unexpected files remain after purge", { key: "workbench.installer.error.purge-incomplete" });
  }
}
