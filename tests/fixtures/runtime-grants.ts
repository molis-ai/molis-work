import { capability, type PermissionScope, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { recordInstallConsent } from "@molis-ai/molis-work-app-local-host/testing";
import { THEIR_OWN_SERVICES } from "@molis-ai/molis-work-service-permissions";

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

/**
 * A fixture plugin is in every space without an install sheet. What it declares to read of the person's own (the project's files, conversations in other AI
 * tools, originals) is agreed to in this one, as the sheet does for a plugin that is installed; a test that is about its absence switches it off.
 */
export async function agreeToTheirOwn(service: Parameters<typeof recordInstallConsent>[0] | undefined, fixtures: readonly (PluginDefinition | { readonly definition: PluginDefinition })[] = [], projectId: string): Promise<void> {
  if (service) for (const fixture of fixtures) {
    const { plugin_uuid, permissions } = ("definition" in fixture ? fixture.definition : fixture).manifest, theirs = permissions.filter(({ permission }) => THEIR_OWN_SERVICES.includes(permission));
    if (theirs.length) await recordInstallConsent(service, { plugin_uuid, permissions: theirs }, projectId, { principal: { kind: "human", entry: "workbench" }, project_id: projectId });
  }
}

/** Nothing is stored any more about these, as in a space where nobody has been asked yet: no agreement, and no refusal either. */
export function neverAsked(service: Pick<Parameters<typeof recordInstallConsent>[0], "listGrantsSync" | "revokeSync">, pluginUuid: string, projectId: string, permissions: readonly string[]): void {
  const caller = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: projectId }, names = permissions.map(capability.service);
  for (const row of service.listGrantsSync({ subjectKey: `plugin:${pluginUuid}` })) if (names.includes(row.capability) && row.scope.kind === "partition" && row.scope.partitionId === projectId) service.revokeSync(caller, row.grantId);
}

/** Every permission the plugin declares switched as `granted` lists: on when listed, off when not (`setServiceSwitch`). */
export async function switchServicesTo(service: Pick<UnifiedPermissionService, "patchToggle">, pluginUuid: string, projectId: string | null,
  declared: readonly string[], granted: readonly string[]): Promise<void> {
  for (const permission of declared) await setServiceSwitch(service, pluginUuid, projectId, permission, granted.includes(permission));
}
