import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { promises as fs } from "node:fs";
import path from "node:path";
import { assertStorageOwner, hasOnlyStorageOwnerFiles, type HomeStoreRegistry, type StorageOwner } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";
import { installerErrors } from "./errors.js";
import { pathFingerprint } from "./uninstall-files.js";

// The exact retained paths of the existing owner protocol; not a general exemption for technical-looking files.
const ownerFiles = new Set([
  ".molis-runtime-owner.db", ".molis-runtime-owner.db-journal", ".molis-runtime-owner.db-wal", ".molis-runtime-owner.db-shm",
]);

/** Preview staleness only. Cross-store consistency comes from the actual Home owner, not these metadata checks. */
export function purgePathFingerprint(home: string, target: string, registry: HomeStoreRegistry): Promise<string | null> {
  const store = registry.get(path.relative(home, target).split(path.sep).join("/"));
  if (!store) return pathFingerprint(target);
  return pathFingerprint(target, (name, info) => {
    if (!info.isFile() || info.nlink !== 1) return false;
    if (target === agentRuntimeDirectory(home) && ownerFiles.has(name)) return true;
    const sidecar = /^(.*)-(shm|wal)$/u.exec(name);
    if (!sidecar || sidecar[2] === "wal" && info.size !== 0) return false;
    const file = sidecar[1]!;
    // An idle SQLite file's shared-memory index and empty write-ahead log come and go as it is opened; they say nothing about its contents.
    return /\.(?:db|sqlite)$/u.test(file) || file === (store.library?.file ?? store.path + ".db");
  });
}

/** Unknown root/config/bin content is protected. Registered data directories and owned release directories are removed whole. */
export async function inspectPurgeInventory(home: string, planned: readonly string[], receipt: string): Promise<string[]> {
  const runtime = agentRuntimeDirectory(home), roots = new Set(["config", "bin", "releases"]), conflicts: string[] = [];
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

/** Keep the original lock inode and directory while deleting every SDK/business entry beside it. */
export async function purgeRegisteredPath(home: string, target: string, owner: StorageOwner): Promise<string[]> {
  if (target !== agentRuntimeDirectory(home)) {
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

export async function assertPurgeComplete(home: string, owner: StorageOwner): Promise<void> {
  const runtime = agentRuntimeDirectory(home);
  assertStorageOwner(runtime, owner);
  if ((await fs.readdir(home)).some(name => name !== "agent-runtime")
    || (await fs.readdir(runtime)).some(name => !ownerFiles.has(name)) || !hasOnlyStorageOwnerFiles(runtime, owner)) {
    throw installerErrors["installer.uninstall.conflict"]("Unexpected files remain after purge", { key: "workbench.installer.error.purge-incomplete" });
  }
}
