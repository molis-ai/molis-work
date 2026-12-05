import { resolve } from "node:path";
import { capability, permissionSubjectOf, type CallPrincipal, type EffectClass, type PermissionScope, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";

/** The Host's one permission service of each Home it serves (by resolved path): `createHostPermissions` binds it, its `close` unbinds it. */
const homeServices = new Map<string, UnifiedPermissionService>();

/** Binds `service` as the Home's one permission service; the returned function unbinds it, only if it is still the one bound. */
export function bindHomePermissionService(home: string, service: UnifiedPermissionService): () => void {
  const key = resolve(home);
  homeServices.set(key, service);
  return () => { if (homeServices.get(key) === service) homeServices.delete(key); };
}

/**
 * A platform service a plugin uses only on the person's stored allow (`service:<permission>`, recorded by the install sheet's agreement,
 * turned off on the plugin's settings): asked of the Home's one permission service at every call, in the space the call works in, so turning
 * it off refuses the very next call (C-09) and a plugin that never had the agreement is refused in every space (C-11). Only an `allow`
 * passes: a refusal, a prompt, a check that throws, a call with no space, or a process without the Home's permission service is refused.
 */
export function assertStoredServiceAllow(home: string | undefined, pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass): void {
  const service = home === undefined ? undefined : homeServices.get(resolve(home));
  let allowed = false;
  if (service) {
    const principal = { kind: "plugin", plugin_uuid: pluginUuid } as CallPrincipal;
    const scope: PermissionScope = projectId ? { kind: "partition", partitionId: projectId } : { kind: "home" };
    try {
      allowed = service.check({ scope, subject: permissionSubjectOf(principal), caller: { principal, project_id: projectId ?? null }, capability: capability.service(permission), effect }).verdict === "allow";
    } catch {
      allowed = false;
    }
  }
  if (!allowed) throw pluginErrors.grant_denied(`插件没有 ${permission} 授权`);
}
