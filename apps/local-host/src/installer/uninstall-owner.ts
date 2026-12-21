import { acquireStorageOwner, type StorageOwner } from "@molis-ai/molis-work-storage";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";
import { acquireHomeOwner, ensureHomeStorageOwner, retainHomeStorageResources } from "../home-storage-lifetime.js";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import type { MolisWorkLocalHost } from "../project-host.js";

/** Admission and retention are synchronous; the existing Host close waits for the operation's final settlement. */
export async function withUninstallOwner<T>(home: string, host: MolisWorkLocalHost | undefined, operation: (owner: StorageOwner) => Promise<T>, purge = false): Promise<T> {
  if (!host || purge) {
    let owner: StorageOwner;
    // Purging removes the data outright: neither a failed upgrade nor a full disk may stand in its way.
    try { owner = purge ? acquireStorageOwner(agentRuntimeDirectory(home)) : acquireHomeOwner(home); }
    catch (error) {
      if (purge && error instanceof ActionError && error.code === "storage.owner.busy") {
        throw new ActionError(error.code, "Storage owner busy before purge", { kind: error.kind, cause: error, text_key: "workbench.installer.error.purge-busy" });
      }
      throw error;
    }
    try { return await operation(owner); }
    finally { owner.release(); }
  }
  if (host.lifecycle() !== "running") throw hostErrors.closed("Host closed before uninstall", { key: "workbench.installer.error.uninstall-closed" });
  const owner = ensureHomeStorageOwner(host, home);
  let settled!: () => void;
  const pending = new Promise<void>(resolve => { settled = resolve; });
  const forget = retainHomeStorageResources(host, () => pending);
  try { return await operation(owner); }
  finally { settled(); forget(); }
}
