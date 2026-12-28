import { actionPermission, createHostPermissions, recordInstallConsent } from "@molis-ai/molis-work-app-local-host/testing";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";

/**
 * The kernel's permission port (`ActionService`'s `pluginPermits`, batch 113 P 0a) for a test of the kernel's dispatch alone: the Host's
 * answer inside one space, where an enabled plugin reaches another's action by default (PW-6). A test of a Host uses `hostPluginPermits`,
 * so the rules it meets are the Host's own and change with them.
 */
export const permitsInOneSpace = (): boolean => true;

/**
 * A Home-less Host's own permission chain, for a test of `LocalHost`: `actionPermission` over the permission service in an in-memory library
 * (`createHostPermissions(undefined, …)`), as a Host without a Home builds it. The named plugins count as enabled (C-09) in every partition
 * and in the Home, as a supervisor would count them; `deny` records the person's refusal of one action to one plugin in one space (PW-4).
 */
export function hostPluginPermits(...enabled: readonly string[]) {
  const ids = new Set(enabled), held = new Map<string, readonly string[]>();
  const running = { enabledPluginIds: () => [...ids], grantsOf: (id: string) => held.get(id),
    manifest: (id: string) => held.has(id) ? { permissions: held.get(id)!.map(permission => ({ permission, reason: "" })) } as never : undefined };
  const permissions = createHostPermissions(undefined, { partition: () => [running], home: () => running });
  return {
    pluginPermits: actionPermission(() => permissions.service),
    service: permissions.service,
    enable: (...more: readonly string[]) => { for (const id of more) ids.add(id); },
    /** What the plugin's Manifest declares, and its installation was given with it. */
    declares: (id: string, permissions: readonly string[]) => { held.set(id, permissions); },
    /** Records the person's refusal and answers how to withdraw it, as the person does from the permission settings. */
    deny: async (pluginUuid: string, partitionId: string, capabilityId: string): Promise<() => Promise<void>> => {
      const person = { principal: { kind: "human", entry: "workbench" }, project_id: partitionId } as const;
      const { grantId } = await permissions.service.recordGrant(person,
        { scope: { kind: "partition", partitionId }, subjectKey: `plugin:${pluginUuid}`, capability: capability.action(capabilityId), origin: "explicit_grant", effect: "deny" });
      return () => permissions.service.revoke(person, grantId);
    },
    /** Records the person's agreement to platform services this plugin declares, as their enable does (`recordInstallConsent`). */
    allow: (pluginUuid: string, partitionId: string | null, granted: readonly string[]) => recordInstallConsent(permissions.service,
      { plugin_uuid: pluginUuid, permissions: granted.map(permission => ({ permission, reason: "test" })) }, partitionId, { principal: { kind: "human", entry: "workbench" }, project_id: partitionId }),
    close: () => permissions.close(),
  };
}
