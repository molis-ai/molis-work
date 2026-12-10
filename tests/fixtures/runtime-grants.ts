import { capability, type PermissionScope, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";

/**
 * The person's switch for one platform service (or permission a Manifest declares) of one plugin in one space, as the permission settings
 * flip it, in the Host's one `UnifiedPermissionService` (perm-11b: a test changes what a plugin holds only there, never on the installation
 * record). Off stores the explicit deny on `service:<permission>` that every service answer reads (`servicePermission`, `holdsService`) and
 * ends at once the calls the plugin has under way (`onRevoked`, C-09); on lifts it (and is the stored allow a held service needs).
 * `projectId` is the space the plugin runs in, null for the Home.
 */
export async function setServiceSwitch(service: Pick<UnifiedPermissionService, "patchToggle">, pluginUuid: string, projectId: string | null,
  permission: string, enabled: boolean): Promise<void> {
  const scope: PermissionScope = projectId ? { kind: "partition", partitionId: projectId } : { kind: "home" };
  await service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectId },
    { scope, subjectKey: `plugin:${pluginUuid}`, capability: capability.service(permission), enabled });
}

/** Every permission the plugin declares switched as `granted` lists: on when listed, off when not (`setServiceSwitch`). */
export async function switchServicesTo(service: Pick<UnifiedPermissionService, "patchToggle">, pluginUuid: string, projectId: string | null,
  declared: readonly string[], granted: readonly string[]): Promise<void> {
  for (const permission of declared) await setServiceSwitch(service, pluginUuid, projectId, permission, granted.includes(permission));
}
