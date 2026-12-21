import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LOCAL_PERSON_ACTOR_ID, actionReachesAudience, type ActionCallContext, type ActionMetadata } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_REVIEW_PERMISSION_PREFIX } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { hostErrors } from "@molis-ai/molis-work-host-base";

/**
 * The plugin callers the Host has issued and not yet withdrawn (S-15): a started session's (project or Home), the copy a Home
 * session gets for a project its call is routed into, and the sandbox broker's for one call. Membership is process-local and
 * comes only from the Host building the caller, never from a plugin id or a serialized caller, so a copied, forged or
 * withdrawn object (a stopped, disabled, uninstalled or revoked installation, a closed project, a Host restart) is not one.
 */
const issued = new WeakMap<HostPluginCaller, { readonly held: ReadonlySet<string>; readonly current?: (permission: string) => boolean; readonly routes: Map<string, HostPluginCaller> }>();
const activeIssued = new Set<WeakRef<HostPluginCaller>>();

/** Registers a caller the Host built, with the permissions it holds; the returned release withdraws it and its routed copies. */
export function issuePluginCaller(caller: HostPluginCaller, held: Iterable<string>, current?: (permission: string) => boolean): () => void {
  const entry = { held: new Set(held), current, routes: new Map<string, HostPluginCaller>() };
  issued.set(caller, entry);
  const ref = new WeakRef(caller);
  activeIssued.add(ref);
  return () => {
    activeIssued.delete(ref);
    for (const route of entry.routes.values()) issued.delete(route);
    issued.delete(caller);
  };
}

/**
 * Active callers currently issued by the Host for `projectId`, among the plugins `include` keeps: each one kept is asked whether it is still
 * active (its installation's state), so a caller asks only about the plugins it needs.
 */
export function activeIssuedPluginCallers(projectId: string | null, include: (pluginId: string) => boolean):
  readonly { readonly plugin_id: string; readonly manifest: PluginManifest; readonly grants: readonly string[] }[] {
  const live: Array<{ readonly plugin_id: string; readonly manifest: PluginManifest; readonly grants: readonly string[] }> = [];
  for (const ref of activeIssued) {
    const caller = ref.deref();
    const entry = caller ? issued.get(caller) : undefined;
    if (!caller || !entry) { activeIssued.delete(ref); continue; }
    if (caller.project_id !== projectId || !include(caller.plugin_id)) continue;
    try { caller.assertActive(); } catch { continue; }
    live.push({ plugin_id: caller.plugin_id, manifest: caller.declaration.manifest, grants: [...entry.held] });
  }
  return live;
}

/** What a started plugin holds: the permissions its Manifest declares that its installation was also granted. */
export function heldPermissions(manifest: Pick<PluginManifest, "permissions">, grants: readonly string[]): string[] {
  return manifest.permissions.map(item => item.permission).filter(permission => grants.includes(permission));
}

/**
 * A Home session's caller for the project its call was routed into: the same plugin, installation, person and permissions,
 * withdrawn together with the session. Any other caller is returned as it is, and the gateway checks it as it is.
 */
export function routedPluginCaller(caller: HostPluginCaller, projectId: string | null): HostPluginCaller {
  const entry = issued.get(caller);
  if (!entry || caller.project_id !== null || projectId === null) return caller;
  const known = entry.routes.get(projectId);
  if (known) return known;
  const route: HostPluginCaller = Object.freeze({ ...caller, project_id: projectId });
  entry.routes.set(projectId, route); issued.set(route, { held: entry.held, current: entry.current, routes: new Map() });
  return route;
}

/**
 * The installation starting a person-reviewed operation (PG-009, S-50): the plugin whose issued caller made this call. It holds the
 * operation while its caller is still issued and active, its own Manifest declares the kind (`reviews.kinds`) and it holds
 * `review:<kind>`, asked when the review is created, before it is published, when a person approves and right before the operation
 * runs. Revoking, disabling, stopping or upgrading the installation withdraws the caller, so an operation it asked for is refused
 * from then on, never run. A call no plugin made cannot start one.
 */
export function reviewAuthority(caller: HostPluginCaller | undefined, kind: string, signal?: AbortSignal) {
  if (!caller) throw hostErrors.plugin_caller_invalid("Only plugins can request host operations for human review", { key: "common.error.forbidden" });
  const permission = PLUGIN_REVIEW_PERMISSION_PREFIX + kind;
  const declared = caller.declaration.manifest.reviews?.kinds.some(entry => entry.kind === kind) === true;
  // Unknown effects may still need a later settlement notification. Keeping that origin must not retain its old caller.
  const original = new WeakRef(caller);
  return { plugin_id: caller.plugin_id, install_id: caller.install_id, kind, signal, holds(): boolean {
    const active = original.deref();
    const entry = active && issued.get(active);
    if (!declared || signal?.aborted || !active || !entry?.held.has(permission)) return false;
    try { active.assertActive(); return entry.current?.(permission) ?? true; } catch { return false; }
  } };
}

/**
 * Who a dependency check asks as (PG-035). A plugin asks whether a Host action it calls is registered and ready, not whether it
 * may call it: who calls and what it holds are checked on the call (S-15). So an action offered to plugins is asked as the plugin
 * audience holding what the action needs; an action not offered to plugins is asked as the person.
 */
export function dependencyCaller(projectId: string, definition: { readonly capability_id: string; readonly action?: ActionMetadata }, consumer: "plugin" | undefined): ActionCallContext {
  const action = consumer === "plugin" && definition.action && actionReachesAudience(definition.action, "plugin") ? definition.action : undefined;
  // A project's plugins act for its person (batch 109: every plugin runs in a partition, as `LOCAL_PERSON_ACTOR_ID`), so a plugin's action
  // that serves only its own person (`bindOwnerPluginAction`, the writer actions among them) is asked as that person, not as the Host.
  // Asking whether an action is ready is the Host's own question, whoever it is asked for (113 W1-e): no call runs on it.
  return { actor_id: action ? LOCAL_PERSON_ACTOR_ID : "local-host", project_id: projectId, audience: action ? "plugin" : "user", principal: { kind: "system" }, permissions: action ? [...action.permissions] : [] };
}

/**
 * The action gateway's check of who is calling (S-15). A plugin-audience call, or any call that names a plugin, must carry a
 * caller the Host issued and has not withdrawn, still active, issued to this call's person, project and installation, and only
 * a plugin-audience call carries one. A plugin's permissions are narrowed to what it holds, whatever the call claims.
 */
export function verifiedCaller(caller: ActionCallContext): ActionCallContext {
  if (caller.audience !== "plugin" && !caller.host_plugin) return caller;
  const held = issuedTo(caller);
  return { ...caller, permissions: caller.permissions.filter(permission => held.has(permission)) };
}

/**
 * Before admission and again before each effect: the caller is still issued and active (S-15). Whether a plugin calling as itself may use
 * the action is the Host's permission service, asked by the ActionService (`pluginPermits`, batch 113 P 0a), never the permission strings it
 * holds.
 */
export function admitPluginCall(caller: ActionCallContext, _action: Pick<ActionMetadata, "effect" | "plugin" | "audiences" | "permissions">): void {
  if (caller.audience !== "plugin" && !caller.host_plugin) return;
  issuedTo(caller);
}

function issuedTo(caller: ActionCallContext): ReadonlySet<string> {
  const plugin = caller.host_plugin, entry = plugin ? issued.get(plugin) : undefined;
  if (!plugin || !entry) throw hostErrors.plugin_caller_invalid("Plugin caller lacks a valid host identity", { key: "common.error.forbidden" });
  plugin.assertActive();
  if (plugin.actor_id !== caller.actor_id || plugin.project_id !== caller.project_id || plugin.install_id !== caller.plugin_install_id) {
    throw hostErrors.plugin_caller_mismatch("Plugin caller does not match the issued user, project or installation", { key: "common.error.forbidden" });
  }
  // The principal of a call that carries a plugin's issued caller is that plugin (113 W1-e, C-05): an issued caller riding on a call that
  // names another principal (the person, the assistant, another plugin) would let that call speak as the plugin, or the plugin as it.
  if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== plugin.plugin_id) {
    throw hostErrors.plugin_caller_mismatch("Caller principal does not match the issued plugin identity", { key: "common.error.forbidden" });
  }
  // A plugin's issued caller speaks only for a plugin-audience call: carried by a person's, an Agent's or a workflow's call,
  // it would let that call answer as the plugin, or the plugin's identity ride on an audience it was never checked for.
  if (caller.audience !== "plugin") throw hostErrors.plugin_caller_mismatch("Plugin identity used outside a plugin call", { key: "common.error.forbidden" });
  return entry.current ? new Set([...entry.held].filter(entry.current)) : entry.held;
}


/** Preserve exact installations across routing/delegation: neither a UUID nor a different Host's live instance can lend its Manifest. */
export function artifactReadCallers(caller: ActionCallContext | undefined, current: HostPluginCaller): Pick<ActionCallContext, "artifact_read_callers"> {
  return { artifact_read_callers: Object.freeze([...new Set([...(caller?.artifact_read_callers ?? []), ...(caller?.host_plugin ? [caller.host_plugin] : []), current])]) };
}

/** The original installation must still be issued, even if another activation with the same UUID is running. */
export function assertIssuedArtifactReader(caller: HostPluginCaller, projectId: string): void {
  if (!issued.has(caller) || caller.project_id !== null && caller.project_id !== projectId) throw hostErrors.plugin_caller_invalid("Artifact reader installation is no longer valid", { key: "common.error.forbidden" });
  caller.signal?.throwIfAborted();
  caller.assertActive();
}
