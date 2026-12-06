import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, LOCAL_PERSON_ACTOR_ID, actionReachesAudience, type ActionCallContext, type ActionMetadata, type ExactActionReference, type HomePageSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_REVIEW_PERMISSION_PREFIX } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { hostErrors } from "./host-errors.js";

/**
 * The plugin callers the Host has issued and not yet withdrawn (S-15): a started session's (project or Home), the copy a Home
 * session gets for a project its call is routed into, and the sandbox broker's for one call. Membership is process-local and
 * comes only from the Host building the caller, never from a plugin id or a serialized caller, so a copied, forged or
 * withdrawn object (a stopped, disabled, uninstalled or revoked installation, a closed project, a Host restart) is not one.
 */
const issued = new WeakMap<HostPluginCaller, { readonly held: ReadonlySet<string>; readonly current?: (permission: string) => boolean; readonly routes: Map<string, HostPluginCaller> }>();

/**
 * Process-local Host-issued generated home-page subjects (`home-page` and `home-page-preview`, S-home-page-authority).
 * A forged or revoked `HomePageSubject` object is absent from this WeakMap and refused before any action runs.
 */
const issuedHomePages = new WeakMap<HomePageSubject, { readonly approved: readonly ExactActionReference[]; readonly held: ReadonlySet<string>; readonly assertActive: () => void }>();

/** Registers a Host-issued generated home-page subject; the returned callback withdraws it immediately upon close/revocation. */
export function issueHomePageCaller(subject: HomePageSubject, held: Iterable<string>, assertActive: () => void, approved: readonly ExactActionReference[] = []): () => void {
  issuedHomePages.set(subject, { held: new Set(held), approved: approved.map(ref => Object.freeze({ ...ref })), assertActive });
  return () => { issuedHomePages.delete(subject); };
}

/** Only the live page whose version the person approved can supply a nested presentation read. */
export function approvedHomePageActions(subject: HomePageSubject): readonly ExactActionReference[] {
  const entry = issuedHomePages.get(subject);
  if (!entry || subject.kind !== "home-page") throw hostErrors.plugin_caller_invalid("需要已采用的生成首页");
  entry.assertActive();
  return entry.approved;
}

/** Registers a caller the Host built, with the permissions it holds; the returned release withdraws it and its routed copies. */
export function issuePluginCaller(caller: HostPluginCaller, held: Iterable<string>, current?: (permission: string) => boolean): () => void {
  const entry = { held: new Set(held), current, routes: new Map<string, HostPluginCaller>() };
  issued.set(caller, entry);
  return () => { for (const route of entry.routes.values()) issued.delete(route); issued.delete(caller); };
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
  if (!caller) throw hostErrors.plugin_caller_invalid("需要人审查的宿主操作只能由插件发起");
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
  if (caller.audience !== "plugin" && !caller.host_plugin && !caller.home_page) return caller;
  const held = issuedTo(caller);
  return { ...caller, permissions: caller.permissions.filter(permission => held.has(permission)) };
}

/**
 * Before admission and again before each effect: the caller is still issued and active (S-15). Whether a plugin calling as itself may use
 * the action is the Host's permission service, asked by the ActionService (`pluginPermits`, batch 113 P 0a), never the permission strings it
 * holds. A generated home page still needs every permission an action offered to plugins names, until P3a gives pages a principal; an
 * action not offered to plugins is left to the availability check, which refuses it as unseen.
 */
export function admitPluginCall(caller: ActionCallContext, action: Pick<ActionMetadata, "effect" | "plugin" | "audiences" | "permissions">): void {
  if (caller.audience !== "plugin" && !caller.host_plugin && !caller.home_page) return;
  const held = issuedTo(caller);
  if (!caller.home_page || !actionReachesAudience(action, "plugin")) return;
  if (action.permissions.some(permission => !held.has(permission))) throw new ActionError("actions.plugin_permission", "插件没有声明或没有获得这项动作所需的授权");
}

function issuedTo(caller: ActionCallContext): ReadonlySet<string> {
  if (caller.home_page) {
    if (caller.host_plugin) throw hostErrors.plugin_caller_mismatch("不能同时携带插件与生成首页身份");
    const entry = issuedHomePages.get(caller.home_page);
    if (!entry) throw hostErrors.plugin_caller_invalid("生成首页调用没有宿主发出的有效身份");
    entry.assertActive();
    if (caller.audience !== "plugin") throw hostErrors.plugin_caller_mismatch("生成首页身份只能用于页面动作调用");
    if (caller.home_page.project_id !== caller.project_id) throw hostErrors.plugin_caller_mismatch("生成首页调用的项目与宿主发出的身份不一致");
    return entry.held;
  }
  const plugin = caller.host_plugin, entry = plugin ? issued.get(plugin) : undefined;
  if (!plugin || !entry) throw hostErrors.plugin_caller_invalid("插件调用没有宿主发出的有效身份");
  plugin.assertActive();
  if (plugin.actor_id !== caller.actor_id || plugin.project_id !== caller.project_id || plugin.install_id !== caller.plugin_install_id) {
    throw hostErrors.plugin_caller_mismatch("插件调用的用户、项目或安装与宿主发出的身份不一致");
  }
  // The principal of a call that carries a plugin's issued caller is that plugin (113 W1-e, C-05): an issued caller riding on a call that
  // names another principal (the person, the assistant, another plugin) would let that call speak as the plugin, or the plugin as it.
  if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== plugin.plugin_id) {
    throw hostErrors.plugin_caller_mismatch("插件调用的主体与宿主发出的插件身份不一致");
  }
  // A plugin's issued caller speaks only for a plugin-audience call: carried by a person's, an Agent's or a workflow's call,
  // it would let that call answer as the plugin, or the plugin's identity ride on an audience it was never checked for.
  if (caller.audience !== "plugin") throw hostErrors.plugin_caller_mismatch("宿主发出的插件身份只能用于插件调用");
  return entry.current ? new Set([...entry.held].filter(entry.current)) : entry.held;
}
