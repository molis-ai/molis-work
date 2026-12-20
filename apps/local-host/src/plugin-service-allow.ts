import {
  capability, permissionScopeKey, type EffectClass, type PermissionRevokedEvent, type PermissionScope,
  type PermissionScopeKey, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";

/**
 * The platform services a plugin uses only on the person's stored allow (`service:<permission>`, recorded by the install sheet's agreement,
 * turned off on the plugin's settings), on one Home's permission service: `createHostPermissions` makes it with that service and hands it to
 * the Host's plugin services through the Home a platform is given (`PluginPlatformHome.storedServiceAllows`).
 */
export interface StoredServiceAllows {
  /**
   * Something a call is about to start that keeps running on the plugin's stored allow of `permission` in the space its Runtime asks in
   * (a partition, or the Home for a Home instance; C-09): asks for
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

interface RunningAllow {
  readonly scopeKey: PermissionScopeKey;
  readonly pluginUuid: string;
  readonly space: string | null;
  readonly permission: string;
  readonly effect: EffectClass;
  readonly end: () => void;
}

const HOME_SCOPE_KEY = permissionScopeKey({ kind: "home" });
// The space the call works in, as the Host's service answers ask it (`servicePermission`): the personal owner is the personal space.
const callScope = (projectId: string | null | undefined): PermissionScope => projectId ? { kind: "partition", partitionId: projectId } : { kind: "home" };
const subjectCapKey = (subjectKey: string, capabilityName: string) => JSON.stringify([subjectKey, capabilityName]);

export function createStoredServiceAllows(service: UnifiedPermissionService): StoredServiceAllows {
  let closed = false;
  /** What keeps running on a stored allow once a call is done (a terminal's program), indexed by plugin and capability so Home revocations reach partition entries. */
  const running = new Map<string, Set<RunningAllow>>();
  const stillAllowed = (pluginUuid: string, space: string | null, permission: string, effect: EffectClass): boolean => {
    if (closed) return false;
    // The permission service's one answer for a platform service (`holdsService`), the same every other Host path asks.
    try {
      return service.holdsService({ plugin_uuid: pluginUuid, space, permission, effect });
    } catch {
      return false;
    }
  };
  const assert = (pluginUuid: string, projectId: string | null | undefined, permission: string, effect: EffectClass) => {
    if (!stillAllowed(pluginUuid, projectId || null, permission, effect)) {
      throw pluginErrors.grant_denied(`Plugin lacks the stored grant for ${permission}`, { key: "workbench.plugin-runtime.error.permission-required" });
    }
  };
  return {
    whileAllowed(pluginUuid, projectId, permission, effect, end) {
      assert(pluginUuid, projectId, permission, effect);
      const space = projectId || null;
      const entry: RunningAllow = {
        scopeKey: permissionScopeKey(callScope(projectId)),
        pluginUuid,
        space,
        permission,
        effect,
        end,
      };
      const key = subjectCapKey(pluginSubjectKey(pluginUuid), capability.service(permission));
      const entries = running.get(key) ?? new Set<RunningAllow>();
      entries.add(entry);
      running.set(key, entries);
      return () => {
        entries.delete(entry);
        if (entries.size === 0 && running.get(key) === entries) running.delete(key);
      };
    },
    end(event) {
      const key = subjectCapKey(event.subjectKey, event.capability), entries = running.get(key);
      if (!entries) return;
      const matched: RunningAllow[] = [];
      for (const entry of [...entries]) {
        const affected = event.scopeKey === HOME_SCOPE_KEY
          ? entry.scopeKey === HOME_SCOPE_KEY || !stillAllowed(entry.pluginUuid, entry.space, entry.permission, entry.effect)
          : entry.scopeKey === event.scopeKey;
        if (!affected) continue;
        entries.delete(entry);
        matched.push(entry);
      }
      if (entries.size === 0 && running.get(key) === entries) running.delete(key);
      const endErrors: unknown[] = [];
      for (const entry of matched) {
        try { entry.end(); } catch (error) { endErrors.push(error); }
      }
      if (endErrors.length) throw endErrors[0];
    },
    close() {
      closed = true;
      running.clear();
    },
  };
}

/** The stored allows of the Home a service runs in, read on each call; none (no Home, no Host permission service yet) refuses every ask. */
export type StoredServiceAllowsOf = () => StoredServiceAllows | undefined;

/** `whileAllowed` on the Home's stored allows, or `plugin.grant_denied` when there are none. */
export function whileStoredServiceAllowed(allows: StoredServiceAllowsOf, pluginUuid: string, projectId: string | null | undefined, permission: string,
  effect: EffectClass, end: () => void): () => void {
  return storedAllowsOrRefuse(allows, permission).whileAllowed(pluginUuid, projectId, permission, effect, end);
}

function storedAllowsOrRefuse(allows: StoredServiceAllowsOf, permission: string): StoredServiceAllows {
  const current = allows();
  if (!current) throw pluginErrors.grant_denied(`Stored service grants unavailable for ${permission}`, { key: "common.error.invalid" });
  return current;
}
