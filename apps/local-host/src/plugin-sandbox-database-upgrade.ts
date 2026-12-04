import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { pluginErrors, type PluginDatabaseVersionSwitch } from "@molis-ai/molis-work-contracts/platform/plugin";
import { advanceReadCheckGeneration } from "@molis-ai/molis-work-plugin-runtime";
import { assertUpgradeDiskSpace, captureUpgradeSnapshot, openHomeSqliteFile, retainStorageOwner } from "@molis-ai/molis-work-storage";
import { hostLog } from "./host-log.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import type { PluginPlatformHome } from "./home-side.js";
import { checkUpgradeInput, installedLibraryUpgradeFile } from "./installed-plugin-libraries.js";
import { assertNoInstalledHomeUpgrade, finishInstalledHomeUpgrade, installedUpgradeRunId, recoverArmedInstalledHomeUpgrade, recordInstalledHomeUpgrade } from "./installed-home-upgrade-recovery.js";
import { ProjectStatementProcess, type StatementLimits } from "./project-statement-process.js";
import type { DatabaseUpgradeCall } from "./project-statement-protocol.js";

/** Upgrades can rewrite entire tables. Use a separate bound from ordinary, interactive writes (S-59). */
export const INSTALLED_UPGRADE_LIMITS: Partial<StatementLimits> = { transactionMs: 45_000, rssMb: 512, heapMb: 128 };

/**
 * `authorize` runs before the Worker starts and again at its commit gate; `atCommitGate` runs only at the gate, after `authorize`, while the
 * Worker holds its transaction, and a throw there keeps the transaction from committing.
 *
 * The Worker may write the Home install row in its own process, where this process's read-check stamp does not move; the stamp moves here
 * once the Worker has gone, committed or not, so no listing keeps a row from before the switch.
 */
export async function commitInstalledDatabaseUpgrade(request: DatabaseUpgradeCall, authorize: () => void,
  limits: Partial<StatementLimits> = INSTALLED_UPGRADE_LIMITS, atCommitGate?: () => void): Promise<void> {
  const worker = new ProjectStatementProcess("", null, limits);
  let started = false;
  try {
    const result = await worker.prepareHome(request, undefined, () => {
      authorize();
      // `prepareHome` authorizes once before it starts the Worker, then once at the gate.
      if (started) atCommitGate?.();
      started = true;
    });
    if (!result.ok) throw result.error;
  } finally {
    // A close that throws still moves the stamp; it moves only once the Worker can write no more.
    try { await worker.close(); } finally { advanceReadCheckGeneration(); }
  }
}

/** A Home library has its own file, so preserve its exact checkpointed bytes before a version switch. */
export async function withInstalledHomeSnapshot(home: PluginPlatformHome, change: PluginDatabaseVersionSwitch, apply: () => Promise<void>): Promise<void> {
  change.assertCurrent();
  const root = realpathSync(home.directory), lockDirectory = agentRuntimeDirectory(root), owner = home.assertStorageOwner();
  const retained = retainStorageOwner(lockDirectory, owner);
  try {
    assertNoInstalledHomeUpgrade(root);
    const previous = change.previous.databases?.home;
    if (!previous) throw pluginErrors.upgrade_validation_failed("缺少已装 Home 库的清单");
    const file = checkUpgradeInput(() => installedLibraryUpgradeFile(root, change.current, previous, home.stores));
    const relativePath = relative(root, file);
    assertUpgradeDiskSpace(root, [relativePath]);
    const unit = { home: root, lockDirectory, owner, runId: installedUpgradeRunId(randomUUID()), relativePath };
    const snapshot = captureUpgradeSnapshot(unit, openHomeSqliteFile);
    recordInstalledHomeUpgrade(unit, snapshot.sha256, change);
    try { await apply(); }
    catch (error) {
      // The worker has exited. A lost reply after COMMIT is decided by replaying the owned group, never by the IPC error.
      recoverArmedInstalledHomeUpgrade(unit);
      throw error;
    }
    try { finishInstalledHomeUpgrade(unit); }
    catch { hostLog.warn("host", "installed_plugin_upgrade_snapshot_retained", undefined, { owner: change.current.plugin_id }); }
  } finally { retained.release(); }
}
