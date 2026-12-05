import { resolve } from "node:path";
import {
  capability, permissionScopeKey, permissionSubjectOf, type CallPrincipal, type EffectClass, type PermissionRevokedEvent, type PermissionScope,
  type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";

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
    try {
      allowed = service.check({ scope: callScope(projectId), subject: permissionSubjectOf(principal), caller: { principal, project_id: projectId ?? null }, capability: capability.service(permission), effect }).verdict === "allow";
    } catch {
      allowed = false;
    }
  }
  if (!allowed) throw pluginErrors.grant_denied(`插件没有 ${permission} 授权`);
}

const callScope = (projectId: string | null | undefined): PermissionScope => projectId ? { kind: "partition", partitionId: projectId } : { kind: "home" };

/** What keeps running on a stored service allow once a call is done (a terminal's program), by Home, space, plugin and capability. */
const runningOnAllow = new Map<string, Set<() => void>>();
const allowKey = (home: string, scopeKey: PermissionScopeKey, subjectKey: string, capabilityName: string) =>
  JSON.stringify([resolve(home), scopeKey, subjectKey, capabilityName]);

/**
 * Something a call is about to start that keeps running on the plugin's stored allow of `permission` in the call's space (C-09): asks for
 * the allow and, in the same synchronous step, registers `end`, so a revocation either comes first (and this throws `plugin.grant_denied`)
 * or comes after and calls `end`; none falls in between. Call it right before the side effect (the spawn), with nothing awaited between,
 * and call the returned function if the effect then fails. `end` is called when the person turns that allow off or revokes it, so the
 * thing stops then, not only at the next call. The returned function forgets it (closed, exited, disposed, failed); calling it more than
 * once is harmless.
 */
export function whileStoredServiceAllowed(home: string, pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass,
  end: () => void): () => void {
  assertStoredServiceAllow(home, pluginUuid, projectId, permission, effect);
  const key = allowKey(home, permissionScopeKey(callScope(projectId)), pluginSubjectKey(pluginUuid), capability.service(permission));
  const ends = runningOnAllow.get(key) ?? new Set();
  ends.add(end);
  runningOnAllow.set(key, ends);
  return () => {
    ends.delete(end);
    if (ends.size === 0 && runningOnAllow.get(key) === ends) runningOnAllow.delete(key);
  };
}

/** The Home's permission service heard a revocation: everything running on that very allow ends now (`createHostPermissions` calls it). */
export function endStoredServiceUses(home: string, event: PermissionRevokedEvent): void {
  const key = allowKey(home, event.scopeKey, event.subjectKey, event.capability), ends = runningOnAllow.get(key);
  if (!ends) return;
  runningOnAllow.delete(key);
  const failures: unknown[] = [];
  for (const end of ends) {
    try { end(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw failures[0];
}
