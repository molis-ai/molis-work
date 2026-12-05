import {
  capability, permissionScopeKey, permissionSubjectOf, type CallPrincipal, type EffectClass, type PermissionRevokedEvent, type PermissionScope,
  type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { spaceOf } from "./personal-space.js";

/**
 * The platform services a plugin uses only on the person's stored allow (`service:<permission>`, recorded by the install sheet's agreement,
 * turned off on the plugin's settings), on one Home's permission service: `createHostPermissions` makes it with that service and hands it to
 * the Host's plugin services through the Home a platform is given (`PluginPlatformHome.storedServiceAllows`).
 */
export interface StoredServiceAllows {
  /**
   * Asked at every call, in the space the call works in, so turning the allow off refuses the very next call (C-09) and a plugin that never
   * had the agreement is refused in every space (C-11). Only an `allow` passes: a refusal, a prompt, a check that throws, a call with no
   * space, or a closed service is refused with `plugin.grant_denied`.
   */
  assert(pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass): void;
  /**
   * Something a call is about to start that keeps running on the plugin's stored allow of `permission` in the call's space (C-09): asks for
   * the allow and, in the same synchronous step, registers `end`, so a revocation either comes first (and this throws `plugin.grant_denied`)
   * or comes after and calls `end`; none falls in between. Call it right before the side effect (the spawn), with nothing awaited between,
   * and call the returned function if the effect then fails. `end` is called when the person turns that allow off or revokes it, so the
   * thing stops then, not only at the next call. The returned function forgets it (closed, exited, disposed, failed); calling it more than
   * once is harmless.
   */
  whileAllowed(pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass, end: () => void): () => void;
  /** The permission service heard a revocation: everything running on that very allow ends now (`createHostPermissions` calls it). */
  end(event: PermissionRevokedEvent): void;
  /** The Host is closing its permission service: every later ask is refused. */
  close(): void;
}

// The space the call works in, as the Host's service answers ask it (`servicePermission`): the personal owner is the personal space.
const callScope = (projectId: string | null | undefined): PermissionScope => projectId ? { kind: "partition", partitionId: spaceOf(projectId) } : { kind: "home" };
const allowKey = (scopeKey: PermissionScopeKey, subjectKey: string, capabilityName: string) => JSON.stringify([scopeKey, subjectKey, capabilityName]);

export function createStoredServiceAllows(service: UnifiedPermissionService): StoredServiceAllows {
  let closed = false;
  /** What keeps running on a stored allow once a call is done (a terminal's program), by space, plugin and capability. */
  const running = new Map<string, Set<() => void>>();
  const assert = (pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass) => {
    let allowed = false;
    if (!closed) {
      const principal = { kind: "plugin", plugin_uuid: pluginUuid } as CallPrincipal;
      try {
        allowed = service.check({ scope: callScope(projectId), subject: permissionSubjectOf(principal), caller: { principal, project_id: projectId ?? null }, capability: capability.service(permission), effect }).verdict === "allow";
      } catch {
        allowed = false;
      }
    }
    if (!allowed) throw pluginErrors.grant_denied(`插件没有 ${permission} 授权`);
  };
  return {
    assert,
    whileAllowed(pluginUuid, projectId, permission, effect, end) {
      assert(pluginUuid, projectId, permission, effect);
      const key = allowKey(permissionScopeKey(callScope(projectId)), pluginSubjectKey(pluginUuid), capability.service(permission));
      const ends = running.get(key) ?? new Set();
      ends.add(end);
      running.set(key, ends);
      return () => {
        ends.delete(end);
        if (ends.size === 0 && running.get(key) === ends) running.delete(key);
      };
    },
    end(event) {
      const key = allowKey(event.scopeKey, event.subjectKey, event.capability), ends = running.get(key);
      if (!ends) return;
      running.delete(key);
      const failures: unknown[] = [];
      for (const end of ends) {
        try { end(); } catch (error) { failures.push(error); }
      }
      if (failures.length) throw failures[0];
    },
    close() { closed = true; },
  };
}

/** The stored allows of the Home a service runs in, read on each call; none (no Home, no Host permission service yet) refuses every ask. */
export type StoredServiceAllowsOf = () => StoredServiceAllows | undefined;

/** `assert` on the Home's stored allows, or `plugin.grant_denied` when there are none. */
export function assertStoredServiceAllow(allows: StoredServiceAllowsOf, pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass): void {
  storedAllowsOrRefuse(allows, permission).assert(pluginUuid, projectId, permission, effect);
}

/** `whileAllowed` on the Home's stored allows, or `plugin.grant_denied` when there are none. */
export function whileStoredServiceAllowed(allows: StoredServiceAllowsOf, pluginUuid: string, projectId: string | null | undefined, permission: string,
  effect: EffectClass, end: () => void): () => void {
  return storedAllowsOrRefuse(allows, permission).whileAllowed(pluginUuid, projectId, permission, effect, end);
}

function storedAllowsOrRefuse(allows: StoredServiceAllowsOf, permission: string): StoredServiceAllows {
  const current = allows();
  if (!current) throw pluginErrors.grant_denied(`插件没有 ${permission} 授权`);
  return current;
}
