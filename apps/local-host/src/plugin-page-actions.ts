import { randomUUID } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginActionClient, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginHoldsNow } from "@molis-ai/molis-work-plugin-runtime";
import { checkedReference } from "./plugin-action-query.js";
import { pluginActionView } from "./plugin-action-provider.js";
import { projectRouteControl } from "./plugin-actions-client.js";
import { routedPluginCaller } from "./plugin-callers.js";
import { pluginRouteControl } from "./plugin-route-control.js";
import { declaresActionDelegation } from "./plugin-action-delegation.js";
import { ACTIONS_DELEGATE_PERMISSION, carriedPermissions } from "./plugin-service-permissions.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";

export type PageActionRequest = {
  origin_page?: string;
  reference: ActionReference;
  input: unknown;
  mode?: "availability";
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
};

/** Resolve public metadata under the installation's grants, then use its existing Runtime action client. */
export function pluginPageActions(manifest: PluginManifest, context: PluginStartContext, options: PageActionOptions) {
  return async (request: PageActionRequest): Promise<unknown> => {
    const reference = checkedReference(request.reference);
    const own = manifest.actions?.find(action => action.capability_id === reference.capability_id);
    if (own && reference.provider_id && reference.provider_id !== options.provider)
      throw new ActionError("actions.forbidden", "Action does not belong to this plugin", { text_key: "common.error.forbidden" });
    if (!options.actions) throw new ActionError("actions.unavailable", "Plugin action service is unavailable", { text_key: "common.error.unavailable" });
    const check = (_reference?: ActionReference, permissions: readonly string[] = []) => {
      request.assertCurrent();
      for (const permission of permissions) context.requireGrant(permission);
    };
    const roleRefs: ActionReference[] = own?.action.required_roles?.length
      ? (await options.client.discover({ actor_id: options.caller.actor_id, project_id: request.project_id, permissions: carriedPermissions(context.grants, permission => pluginHoldsNow(context, permission)), audience: "user", principal: { kind: "plugin", plugin_uuid: options.caller.plugin_id }, signal: request.signal }))
        .filter(candidate => own.action.required_roles!.some(role => candidate.action.input_type === role.input_type && candidate.action.output_type === role.output_type))
        .map(candidate => ({ capability_id: candidate.capability_id, provider_id: candidate.provider.provider_id }))
      : [];
    const caller: ActionCallContext = { actor_id: options.caller.actor_id, project_id: request.project_id, permissions: carriedPermissions(context.grants, permission => pluginHoldsNow(context, permission)),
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
    const person = own && request.person && declaresActionDelegation(manifest) && pluginHoldsNow(context, ACTIONS_DELEGATE_PERMISSION)
      ? await request.person() : undefined;
    if (person) { await request.beforeEffect(); check(undefined, view.action.permissions); }
    const pageControl = pluginRouteControl(request.signal, options.caller.assertActive, request.assertCurrent);
    const route = projectRouteControl({ ...pageControl, beforeEffect: async () => {
      await request.beforeEffect();
      await pageControl.beforeEffect();
    } },
      request.project_id, options.client, request.beforeBackgroundEffect, person, { id: randomUUID() }, { plugin_id: manifest.plugin_uuid, origin_page: request.origin_page });
    try {
      const result = await options.actions.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id,
        operation: view.operation, action: view.action }, request.input, route.control);
      await request.beforeEffect(); return result;
    } finally { route.end(); }
  };
}
