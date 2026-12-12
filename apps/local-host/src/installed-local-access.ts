import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { LocalAccessPolicy } from "./extension-host/launch.js";
import { hasHomePermissionStore, homePermissionServiceFor, onHomePermissionRevoked } from "./permission-host.js";

export interface InstalledLocalAccess {
  readonly policy: LocalAccessPolicy;
  release(): void;
}

/** Resolve the worker's tier and subscribe in the same turn, before any asynchronous process launch (C-09). */
export function installedLocalAccess(home: string, partitionId: string | null | undefined, manifest: PluginManifest,
  revoke: () => Promise<void> | undefined): InstalledLocalAccess | undefined {
  const declared = manifest.local_access;
  if ((!declared?.files && !declared?.network) || !hasHomePermissionStore(home)) return undefined;
  const service = homePermissionServiceFor(home);
  const subjectKey = subjectKeyOf({ kind: "plugin", pluginUuid: manifest.plugin_uuid });
  const scopes = [permissionScopeKey({ kind: "home" }), ...(partitionId ? [permissionScopeKey({ kind: "partition", partitionId })] : [])];
  const granted = (cap: string): boolean => {
    const rows = scopes.flatMap(scopeKey => service.listGrantsSync({ scopeKey, subjectKey, capabilityPrefix: cap }))
      .filter(row => row.capability === cap);
    return rows.some(row => row.effect === "allow") && !rows.some(row => row.effect === "deny");
  };
  const files = declared.files === true && granted(capability.localFiles);
  const network = declared.network === true && granted(capability.localNetwork);
  if (!files && !network) return undefined;

  const release = onHomePermissionRevoked(home, (event, waitUntil) => {
    if (event.subjectKey !== subjectKey || !scopes.includes(event.scopeKey)) return;
    if ((files && event.capability === capability.localFiles) || (network && event.capability === capability.localNetwork)) {
      const ended = revoke();
      if (ended) {
        waitUntil?.(ended);
        // The permission writer receives the original acknowledgement, including a forwarder failure.
        void ended.then(release, release);
      } else release();
    }
  });
  return { policy: { files, network }, release };
}
