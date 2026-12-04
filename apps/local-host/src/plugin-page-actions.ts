import { randomUUID } from "node:crypto";
import { ActionError, bindActionClient, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginActionClient, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { checkedReference } from "./plugin-action-query.js";
import { pluginActionView } from "./plugin-action-provider.js";
import { projectRouteControl } from "./plugin-actions-client.js";
import { routedPluginCaller } from "./plugin-callers.js";
import { pluginRouteControl } from "./plugin-route-control.js";
import { declaresActionDelegation } from "./plugin-action-delegation.js";
import { ACTIONS_DELEGATE_PERMISSION } from "./plugin-service-permissions.js";
import { withPluginPermissionChecks } from "@molis-ai/molis-work-plugin-runtime";
import type { installedComponentSubmit } from "./installed-action-registration.js";
import { activeLocale } from "./web-locale.js";

export type PageActionRequest = ({
  reference: ActionReference;
  input: unknown;
  mode?: "availability";
} | {
  mode: "component_submit";
  component_id: string;
  payload: unknown;
  onEvent?(localName: string): void;
}) & {
  project_id: string | null;
  signal: AbortSignal;
  assertCurrent(): void;
  beforeEffect(): Promise<void>;
  beforeBackgroundEffect(): Promise<void>;
  /** The person whose page this is, as the Host's own local entry builds them. Read only for a plugin that holds `actions:delegate` (S-43). */
  person?(): Promise<ActionCallContext>;
};

type PageActionOptions = {
  client: ActionClient;
  actions: PluginActionClient | undefined;
  caller: HostPluginCaller;
  provider: string;
  submit?: ReturnType<typeof installedComponentSubmit>;
};

function submitComponent(request: Extract<PageActionRequest, { mode: "component_submit" }>, context: PluginStartContext, options: PageActionOptions) {
  const submit = options.submit;
  if (!submit) throw new ActionError("actions.forbidden", "此页面没有已安装的组件提交入口");
  return withPluginPermissionChecks(context, async () => {
    await request.beforeEffect();
    const { reference, operationId, input, uiEvent, ownPermissions, permissions, assertCurrent } = submit(request.component_id, request.payload);
    const check = (_reference?: ActionReference, needed: readonly string[] = []) => {
      request.assertCurrent();
      for (const permission of ownPermissions) context.requireGrant(permission);
      assertCurrent();
      if (!needed.every(permission => permissions.includes(permission))) throw new ActionError("actions.provider_changed", "原组件动作的权限已变化");
    };
    check();
    // The installation's own grants and exact capability approvals have both been proved. Only this action can use its exposure policy.
    // The page is the plugin's script: its principal is the plugin, with the person's audience (113 W1-e).
    const caller: ActionCallContext = { actor_id: options.caller.actor_id, project_id: request.project_id,
      audience: "user", principal: { kind: "plugin", plugin_uuid: options.caller.plugin_id }, permissions, allowed_actions: [reference], signal: request.signal, locale: activeLocale() ?? undefined, assert_authority_current: check };
    const view = await pluginActionView(options.client, caller, reference);
    const scope = options.caller.project_id;
    if (view.provider.kind !== "plugin" || view.provider.plugin_id !== context.plugin_id || view.provider.plugin_install_id !== context.install_id
      || (view.provider.project_id ?? null) !== scope || view.action.scope !== (scope === null ? "home" : "project") || view.action.local_id !== operationId)
      throw new ActionError("actions.provider_changed", "这项提交不属于原页面的安装");
    if (!view.availability.available)
      throw new ActionError(view.availability.code ?? "actions.unavailable", view.availability.reason ?? "组件提交当前不可用", { kind: view.availability.kind });
    check(reference, view.action.permissions);
    // The Kernel checks the current registration after its async policy checks and carries this exact page into sandbox effects.
    const result = await bindActionClient(options.client, () => caller).invoke({ ...reference, operation: view.operation, action: view.action }, input,
      { beforeEffect: request.beforeEffect, assert_authority_current: request.assertCurrent });
    check();
    if (uiEvent) request.onEvent?.(uiEvent);
    return result;
  });
}

/** Resolve public metadata under the installation's grants, then use its existing Runtime action client. */
export function pluginPageActions(manifest: PluginManifest, context: PluginStartContext, options: PageActionOptions) {
  return async (request: PageActionRequest): Promise<unknown> => {
    if (request.mode === "component_submit") return submitComponent(request, context, options);
    const reference = checkedReference(request.reference);
    const own = manifest.actions?.find(action => action.capability_id === reference.capability_id && action.version === reference.version);
    if (own && reference.provider_id && reference.provider_id !== options.provider)
      throw new ActionError("actions.forbidden", "这项动作不是此插件提供的");
    if (!options.actions) throw new ActionError("actions.unavailable", "插件没有动作服务");
    const check = (_reference?: ActionReference, permissions: readonly string[] = []) => {
      request.assertCurrent();
      for (const permission of permissions) context.requireGrant(permission);
    };
    const roleRefs: ActionReference[] = own?.action.required_roles?.length
      ? (await options.client.discover({ actor_id: options.caller.actor_id, project_id: request.project_id, permissions: context.grants, audience: "user", principal: { kind: "plugin", plugin_uuid: options.caller.plugin_id }, signal: request.signal }))
        .filter(candidate => own.action.required_roles!.some(role => candidate.action.input_type === role.input_type && candidate.action.output_type === role.output_type))
        .map(candidate => ({ capability_id: candidate.capability_id, version: candidate.version, provider_id: candidate.provider.provider_id }))
      : [];
    const caller: ActionCallContext = { actor_id: options.caller.actor_id, project_id: request.project_id, permissions: context.grants,
      // The page is the plugin's own script, so the Host cannot prove a person clicked: the principal is always the plugin (113 W1-e).
      // Calling its own action keeps the person's audience (what the action is offered to); another plugin's is a plugin call (P3).
      audience: own ? "user" : "plugin", principal: { kind: "plugin", plugin_uuid: options.caller.plugin_id }, signal: request.signal, locale: activeLocale() ?? undefined,
      ...(!own ? { host_plugin: routedPluginCaller(options.caller, request.project_id), plugin_install_id: context.install_id } : {}),
      // Another provider's action is the permission service's answer for this plugin (batch 113 P 0a). Finding it names no list: an entry with
      // no provider matches only the Host's own (system) providers; the call below is pinned to the exact provider found.
      ...(own ? { allowed_actions: [{ ...reference, provider_id: options.provider }, ...(own.action.required_actions ?? []), ...roleRefs] } : {}),
      validate_authority: async () => { await request.beforeEffect(); check(); }, assert_authority_current: check };
    await request.beforeEffect();
    const view = await pluginActionView(options.client, caller, { ...reference, ...(own ? { provider_id: options.provider } : {}) });
    await request.beforeEffect();
    check(undefined, own ? view.action.permissions : []);
    if (request.mode === "availability") return view.availability;
    // The page's call of this installation's own action is the person's, as it is on the plugin's own routes: what the action then
    // reaches through its directory is checked against the person, never against the page. Only for an installation the person granted
    // `actions:delegate` (user decision 2026-11-14, S-43); any other page keeps running with the installation's grants alone.
    const person = own && request.person && declaresActionDelegation(manifest) && context.grants.includes(ACTIONS_DELEGATE_PERMISSION)
      ? await request.person() : undefined;
    if (person) { await request.beforeEffect(); check(undefined, view.action.permissions); }
    const route = projectRouteControl(pluginRouteControl(request.signal, options.caller.assertActive, request.assertCurrent),
      request.project_id, options.client, request.beforeBackgroundEffect, person, { id: randomUUID() }, { plugin_id: manifest.plugin_uuid });
    try {
      const result = await options.actions.invoke({ capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id,
        operation: view.operation, action: view.action }, request.input, route.control);
      await request.beforeEffect(); return result;
    } finally { route.end(); }
  };
}
