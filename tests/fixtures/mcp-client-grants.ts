import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf, type PermissionScope, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";

/**
 * What a client may call is the Host's permission service's answer (batch 113 BLIND-14, user 12-06 「每个空间一个开关（推荐）」): an
 * outside client's switch in a space (`client:use`), and the person's allow or refusal of a provider's exact action, as
 * the person's own settings write them. These helpers write the same rows through the running Host's service, so the Host sees them at once.
 */
type PermissionsHost = { readonly permissions?: { readonly service: UnifiedPermissionService } };

const person = (projectId: string | null) => ({ principal: { kind: "human" as const, entry: "workbench" as const }, project_id: projectId });
const serviceOf = (host: PermissionsHost) => {
  if (!host.permissions) throw new Error("the test Host has no permission service");
  return host.permissions.service;
};
const subject = (clientId: string) => subjectKeyOf({ kind: "mcp_client", clientId });

/** Turns an outside client's switch in one space on or off. */
export async function setClientSwitch(host: PermissionsHost, clientId: string, projectId: string, on: boolean): Promise<void> {
  await serviceOf(host).patchToggle(person(projectId), { scope: { kind: "partition", partitionId: projectId }, subjectKey: subject(clientId),
    capability: capability.clientUse, enabled: on });
}

/** An action as the access page names it; `scope` is where it runs (a Home-wide action is allowed at the Home). */
export type ClientAction = { readonly capability_id: string; readonly action?: { readonly scope?: "home" | "project" } }
  & ({ readonly provider_id: string } | { readonly provider: { readonly provider_id: string } });

/**
 * Allows (or, with `enabled: false`, refuses) single actions of a client, and turns its switch on in `projectId` first (an outside client
 * only; the Host's own Agent `agent:*` has none). A Home-wide action is kept at the Home.
 */
export async function allowClientActions(host: PermissionsHost, clientId: string, projectId: string | null, actions: readonly ClientAction[],
  enabled = true): Promise<void> {
  const service = serviceOf(host);
  if (projectId && !clientId.startsWith("agent:") && enabled) await setClientSwitch(host, clientId, projectId, true);
  for (const row of actions) {
    const scope: PermissionScope = row.action?.scope === "home" || !projectId ? { kind: "home" } : { kind: "partition", partitionId: projectId };
    const providerId = "provider_id" in row ? row.provider_id : row.provider.provider_id;
    await service.patchToggle(person(projectId), { scope, subjectKey: subject(clientId), capability: capability.mcpAction(providerId, row.capability_id), enabled });
  }
}

/** Every stored grant of a client, for assertions. */
export async function clientGrants(host: PermissionsHost, clientId: string) {
  const page = await serviceOf(host).listGrants({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: [] }, { subjectKey: subject(clientId) });
  return page.items;
}
