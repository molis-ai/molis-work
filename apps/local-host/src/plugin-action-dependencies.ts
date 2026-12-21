import { AsyncResource } from "node:async_hooks";
import { ActionError, requireSynchronous, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginActionDirectory, PluginExecutionControl, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, enclosingPluginsOf, inPluginInstance, pluginHoldsNow, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import { carriedPermissions } from "./plugin-service-permissions.js";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { checkedReference } from "./plugin-action-query.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import { pluginActionView } from "./plugin-action-provider.js";
import { snapshotDraftInput } from "./plugin-model-output.js";
import { artifactReadCallers, routedPluginCaller } from "./plugin-callers.js";

/** Dynamic discovery never borrows the user's permissions or widens the plugin audience. */
export function pluginActionDependencies(context: PluginStartContext, manifest: PluginManifest,
  options: { client: ActionClient; project_id?: string; assertActive(): void; pluginCaller: HostPluginCaller }): PluginActionDirectory | undefined {
  const permission = "actions:invoke";
  if (!manifest.permissions.some(item => item.permission === permission)) return undefined;
  const invocation = (control?: PluginExecutionControl) => {
    const scope = currentPluginInvocation();
    // A nested target runs under its own installation. The originating plugin's checks still use its own services.
    // What the target needs of this plugin is the Host's permission service, asked by the ActionService (batch 113 P 0a); this
    // checks only that the installation still holds this service and that the call it is made in is still current.
    const check = AsyncResource.bind((_reference?: ActionReference) => {
      options.assertActive(); context.requireGrant(permission);
      if (!scope || "scene" in scope || !inPluginInstance(scope, context) || options.project_id !== undefined && scope.caller.project_id !== options.project_id) {
        throw new ActionError("actions.forbidden", "Dynamic actions require an action or job of this installation", { text_key: "common.error.forbidden" });
      }
      assertCapturedPluginActionCurrent(scope, context);
      control?.signal?.throwIfAborted(); requireSynchronous(control?.assert_authority_current?.());
    });
    check();
    const caller: ActionCallContext = { actor_id: options.pluginCaller.actor_id, project_id: scope!.caller.project_id,
      audience: "plugin", principal: { kind: "plugin", plugin_uuid: options.pluginCaller.plugin_id }, permissions: carriedPermissions(context.grants, permission => pluginHoldsNow(context, permission)), plugin_install_id: context.install_id, locale: activeLocale() ?? undefined,
      // The plugins the call it is made in passes through are asked too (C-11, 统筹 12-05 security review): a dependency does not lend this
      // plugin's holding, or what the person left on for it, to the plugin that called it.
      ...enclosingPluginsOf(scope!.caller, options.pluginCaller.plugin_id), ...artifactReadCallers(scope!.caller, options.pluginCaller),
      host_plugin: routedPluginCaller(options.pluginCaller, scope!.caller.project_id), context_reader: scope!.caller.context_reader,
      signal: scope!.signal && control?.signal ? AbortSignal.any([scope!.signal, control.signal]) : control?.signal ?? scope!.signal,
      query_only: pluginInvocationReadOnly(scope) || control?.query_only,
      validate_authority: AsyncResource.bind(async (reference) => { check(reference); await control?.beforeEffect(); check(reference); }),
      validate_permissions: async () => { check(); }, assert_authority_current: check };
    return { caller, check };
  };
  return Object.freeze({
    discover: async () => {
      const { caller, check } = invocation();
      // Reading an installation's callable contracts does not execute them. A query may show a future
      // command in a schedule; invoke below still preserves the original read-only restriction.
      const views = await options.client.discover({ ...caller, query_only: undefined }); check(); return views;
    },
    discoverOne: async (reference: ActionReference) => {
      const { caller, check } = invocation(), ref = checkedReference(reference);
      const view = await options.client.discoverOne({ ...caller, query_only: undefined }, ref);
      check();
      return view;
    },
    invoke: async <Output>(reference: ActionReference, input: unknown, control?: PluginExecutionControl) => {
      const { caller, check } = invocation(control), referenceValue = checkedReference(reference);
      const request = snapshotDraftInput(referenceValue, input);
      const view = await pluginActionView(options.client, caller, referenceValue); check(referenceValue);
      const result = await options.client.invoke(caller, { ...referenceValue, provider_id: view.provider.provider_id }, request);
      check(referenceValue); return result as Output;
    },
    check: async (reference: ActionReference, input: unknown) => {
      const { caller, check } = invocation(), ref = checkedReference(reference);
      const view = await pluginActionView(options.client, caller, ref); check(ref);
      assertActionInput(view.action.input_schema, input);
    },
  });
}
