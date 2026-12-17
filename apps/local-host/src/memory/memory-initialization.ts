import { type Dirent, existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { defaultPrefs, isCompletePrefs, memoryErrors, savePreferenceLayer,
  hasMemoryLedger, initializeMemoryForgetting, inspectMemoryForgetting, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner, hasOnlyStorageOwnerFiles, hasStorageBusinessFiles, readStorageSpace, type StorageOwner } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";

/** Reject an obviously invalid Home without creating owner files; initialization still requires the locked checks below. */
export function preflightMemoryHome(home: string): void {
  if (hasMemoryLedger(home) || !existsSync(home)) return;
  const runtime = agentRuntimeDirectory(home);
  if (homeBusinessEntries(home).some(entry => entry !== basename(runtime)) || hasStorageBusinessFiles(runtime)) {
    throw memoryErrors.unavailable("Nonempty Home lacks a memory ledger", { key: "common.error.unavailable" });
  }
}

/** Initialize only a fresh Home's complete product prefs; an existing ledger must already contain current prefs. */
export function prepareMemoryHome(home: string, owner?: StorageOwner): boolean {
  const hasLedger = hasMemoryLedger(home);
  const newHome = !hasLedger && freshMemoryHome(home, owner);
  if (!hasLedger && !newHome) throw memoryErrors.unavailable("Nonempty Home lacks a memory ledger", { key: "common.error.unavailable" });
  return preparePreferences(home, newHome, owner);
}

/** An installer can leave its program files in place across a failed first start.
 * Only it has the validated installation pair. Normal Host opens keep the stricter preflight. */
export function prepareMemoryForInstall(home: string, ownsInstallDirectories: (entries: readonly Dirent[]) => boolean): boolean {
  // Acquiring and releasing storage ownership leaves its lock behind, even when
  // the locked recheck rejected an interrupted first install. Only storage can
  // classify those files. initializeMemoryForgetting repeats the check under lock.
  const runtime = agentRuntimeDirectory(home);
  const entries = readdirSync(home, { withFileTypes: true });
  const remaining = entries.filter(entry => entry.name !== basename(runtime) || !entry.isDirectory());
  if (!ownsInstallDirectories(remaining)) return false;
  if (remaining.length !== entries.length && (hasStorageBusinessFiles(runtime) || !readdirSync(runtime).length)) return false;
  return preparePreferences(home, true, undefined, ownsInstallDirectories);
}

function preparePreferences(home: string, newHome: boolean, owner?: StorageOwner, ownsInstallDirectories?: (entries: readonly Dirent[]) => boolean): boolean {
  if (newHome) {
    const held = owner ?? acquireStorageOwner(agentRuntimeDirectory(home));
    try { initializeMemoryForgetting({ homeDirectory: home, storageOwner: held, assertCurrent() {} }, ownsInstallDirectories); }
    finally { if (!owner) held.release(); }
  } else {
    inspectMemoryForgetting(home);
  }
  const ledger = openMemoryLedger({ homeDirectory: home });
  let initialized = false;
  try {
    if (newHome) ledger.transaction(() => {
      // A concurrent supported entry may have initialized the same fresh Home first; never overwrite its choice.
      if (ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal") || ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project-default")) return;
      savePreferenceLayer(ledger, LOCAL_PERSON_ACTOR_ID, "personal", defaultPrefs("personal", "reviewed"), false);
      savePreferenceLayer(ledger, LOCAL_PERSON_ACTOR_ID, "project-default", defaultPrefs("project", "reviewed"), false);
      initialized = true;
    });
    if (!isCompletePrefs(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal"))
      || !isCompletePrefs(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project-default"))) {
      throw memoryErrors.unavailable("Home lacks complete memory settings", { key: "common.error.unavailable" });
    }
    return initialized;
  } finally { ledger.close(); }
}

/** Early ownership adds only technical files; an SDK entry, unknown file or existing ledger never becomes fresh. */
export function freshMemoryHome(home: string, owner: StorageOwner | undefined): boolean {
  if (!existsSync(home)) return true;
  const entries = homeBusinessEntries(home);
  if (entries.length === 0) return true;
  const runtime = agentRuntimeDirectory(home);
  return owner !== undefined && entries.length === 1 && entries[0] === basename(runtime) && hasOnlyStorageOwnerFiles(runtime, owner);
}

function homeBusinessEntries(home: string): string[] {
  return readdirSync(home).filter(entry => entry !== "storage-space.json" || readStorageSpace(home) === null);
}
