import { randomUUID } from "node:crypto";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionUserAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { routedMaterialLinks } from "./material-paste-entry.js";

// Only the Host's settings adapter issues these objects. Their text is audit evidence, never the credential.
// The private membership survives Host queue snapshots; copied or serialized plugin provenance cannot acquire it.
const entries = new WeakSet<ActionUserAction>();
// The project settings page's own door for taking a plugin installed in that project off (S-94, BL-915): a second membership, so a credential
// the Home's consent door issued is not good for it and the other way round.
const permissionEntries = new WeakSet<ActionUserAction>();
type PackageInstallChoice = "discard_kept_data" | "copy_predecessor_grants";
type PackageInstallSelection = Partial<Record<PackageInstallChoice, boolean>>;
const packageInstallEntries = new WeakMap<ActionUserAction, { preview: string; selected: PackageInstallSelection }>();
// The Host settings door for the plugins that run as the Home's own instance (BL-700, S-94), no project; a third membership.
const homePermissionEntries = new WeakSet<ActionUserAction>();
// What a page's own entry door issued for one request (`web-entry-actions.ts`, B9): each door keeps its own membership beside this one.
const webEntries = new WeakSet<ActionUserAction>();

/** Only `webEntryDoor` calls these: the issued object keeps its identity through the Host's queue while its request lasts. */
export function issueWebEntryAction(action: ActionUserAction): void { webEntries.add(action); }
export function revokeWebEntryAction(action: ActionUserAction): void { webEntries.delete(action); }
export function hasProtectedWebAction(action: ActionUserAction | undefined): action is ActionUserAction & { readonly source: "web" } {
  return Boolean(action && action.source === "web" && webEntries.has(action));
}

/** The protected review entry also issues a request-local immutable action to the management transport. */
export async function withProtectedHostAction<T>(action: ActionUserAction, invoke: () => Promise<T>): Promise<T> {
  if (webEntries.has(action)) return invoke();
  webEntries.add(action);
  try { return await invoke(); } finally { webEntries.delete(action); }
}

/** An explicit choice in a trusted installation interface, bound to the displayed preview. */
export async function withPackageInstallEntry<T>(preview: string, selected: PackageInstallSelection,
  invoke: (action: ActionUserAction) => Promise<T>): Promise<T> {
  const action: ActionUserAction = Object.freeze({source: "web", conversation_ref: "web:package-install", message_ref: `web:request:${randomUUID()}`});
  packageInstallEntries.set(action, { preview, selected });
  try { return await withProtectedHostAction(action, () => invoke(action)); }
  finally { packageInstallEntries.delete(action); }
}

export function assertPackageInstallChoice(caller: ActionCallContext | undefined, preview: string, choice: PackageInstallChoice): void {
  const entry = caller?.user_action && packageInstallEntries.get(caller.user_action);
  if (!caller || !entry || entry.preview !== preview || entry.selected[choice] !== true || caller.audience !== "user"
    || caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.principal.kind !== "human"
    || caller.host_plugin || caller.delegated_by || caller.scene_binding) {
    throw new ActionError("actions.forbidden", "只有本人在安装界面才能确认这项选择");
  }
}

export async function withPluginConsentSettingsEntry<Result>(caller: ActionCallContext,
  invoke: (caller: ActionCallContext) => Promise<Result>): Promise<Result> {
  const user_action: ActionUserAction = Object.freeze({ source: "web", conversation_ref: "web:settings:plugin-consents", message_ref: `web:request:${randomUUID()}` });
  entries.add(user_action);
  try { return await invoke({ ...caller, user_action }); }
  finally { entries.delete(user_action); }
}

export async function withPluginPermissionSettingsEntry<Result>(caller: ActionCallContext,
  invoke: (caller: ActionCallContext) => Promise<Result>): Promise<Result> {
  const user_action: ActionUserAction = Object.freeze({ source: "web", conversation_ref: "web:settings:plugin-permissions", message_ref: `web:request:${randomUUID()}` });
  permissionEntries.add(user_action);
  try { return await invoke({ ...caller, user_action }); }
  finally { permissionEntries.delete(user_action); }
}

export async function withHomePluginPermissionSettingsEntry<Result>(caller: ActionCallContext,
  invoke: (caller: ActionCallContext) => Promise<Result>): Promise<Result> {
  const user_action: ActionUserAction = Object.freeze({ source: "web", conversation_ref: "web:settings:home-plugin-permissions", message_ref: `web:request:${randomUUID()}` });
  homePermissionEntries.add(user_action);
  try { return await invoke({ ...caller, user_action }); }
  finally { homePermissionEntries.delete(user_action); }
}

/** Snapshot ordinary audit locators as before; an issued, immutable credential keeps its identity through the Host's queue. */
export function snapshotHostUserAction(action: ActionUserAction): ActionUserAction {
  return entries.has(action) || permissionEntries.has(action) || homePermissionEntries.has(action) || webEntries.has(action)
    || routedMaterialLinks.has(action) ? action : { ...action };
}

export function assertPluginConsentSettingsEntry(caller: ActionCallContext): void {
  if (caller.audience !== "user" || caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.project_id !== null
    || caller.host_plugin || caller.delegated_by || !caller.user_action || !entries.has(caller.user_action)) {
    throw new ActionError("actions.forbidden", "插件授权仅接受本人在「设置」中操作");
  }
}

/** The project settings page's door: the person, in the settings of the project the route names (`project_id` is the Host's, never the request body's). */
export function assertPluginPermissionSettingsEntry(caller: ActionCallContext): void {
  if (caller.audience !== "user" || caller.actor_id !== LOCAL_PERSON_ACTOR_ID || !caller.project_id
    || caller.host_plugin || caller.delegated_by || !caller.user_action || !permissionEntries.has(caller.user_action)) {
    throw new ActionError("actions.forbidden", "卸载或恢复插件仅接受本人在「项目设置」中操作");
  }
}
