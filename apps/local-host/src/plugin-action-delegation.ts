import { resolveActionLibraryWords, type ActionLocaleReaders } from "./action-words.js";
import { artifactReadCallers } from "./plugin-callers.js";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, delegationPersonEntry, requireSynchronous, withControlChecks, type ActionView, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginExecutionControl, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput, pluginPrincipalCall } from "@molis-ai/molis-work-kernel";
import { assertCapturedPluginActionCurrent, currentPluginAction, inPluginInstance, enclosingPluginsOf } from "@molis-ai/molis-work-plugin-runtime";
import { pluginActionProvider, pluginActionView } from "./plugin-action-provider.js";
import { snapshotDraftInput } from "./plugin-model-output.js";
import { checkedReference, stripPluginDelegatedFields } from "./plugin-action-query.js";
import { ACTIONS_DELEGATE_PERMISSION } from "./plugin-service-permissions.js";
import { activeLocale } from "./web-locale.js";

export const declaresActionDelegation = (manifest: PluginManifest): boolean => manifest.permissions.some(item => item.permission === ACTIONS_DELEGATE_PERMISSION);

/**
 * `services.actions.directory` (S-43): the Host's action directory, reached from inside this plugin's own running action as the action's
 * original caller under the workflow audience. The kernel checks the original caller and the live permissions of its intermediary
 * plugins. A direct person entry carries its proof from the running scope.
 * What this adds on top: the installation's `actions:delegate` grant on every call and again after every await, the action's own cancellation
 * and lifetime, and the plugin's `plugin_id` in `delegated_by` so the call log shows both parties. Nothing here works outside a running action.
 *
 * An original caller that is itself another plugin (audience `plugin`, its own grants) is not widened to the workflow audience (user decision
 * 2026-10-26, option A): the nested call stays that plugin's own call, with its audience, grants and installation identity, and is decided by
 * the Host's permission service as that plugin's new call of the target (batch 113 P 0a). The delegating plugin's own check narrows that decision.
 */
export function pluginActionDirectory(context: PluginStartContext, manifest: PluginManifest,
  options: { client: ActionClient; projectReaders?: ActionLocaleReaders; project_id?: string; assertActive(): void; pluginCaller: HostPluginCaller }): PluginActionDirectory {
  const grant = () => { options.assertActive(); context.requireGrant(ACTIONS_DELEGATE_PERMISSION); };
  /** The running action of this installation whose caller the call is made for; the grant first, so a revoked grant is said as one. */
  const originOf = () => {
    grant();
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, context) || !scope.caller.retainAuthority) throw new ActionError("actions.forbidden", "动作目录只能由本插件正在执行的动作使用");
    if (options.project_id !== undefined && scope.caller.project_id !== options.project_id) throw new ActionError("actions.scope_mismatch", "调用所在的项目与插件实例不一致");
    return scope;
  };
  const delegate = (scope: NonNullable<ReturnType<typeof currentPluginAction>>, control?: PluginExecutionControl) => {
    const original = scope.caller;
    // The original's identity and authority stay; what only the original dispatch owns (its own effect fence and retained authority) does not
    // travel to the nested caller. A person's, agent's, MCP client's or workflow's call is reached as workflow and carries no plugin identity.
    // A plugin's own call (audience `plugin`) keeps its audience and its installation and Host caller: the Host checks them as it checks them
    // for that plugin's direct call, so the nested call can reach what that plugin could reach and nothing the delegating plugin can.
    const plugin = original.audience === "plugin";
    // A plugin's own call names the one action it pinned (the delegating plugin's); the nested call is a new call of that plugin's, decided
    // as its direct call is: by the permission service on the target found here (batch 113 P 0a), not by the outer call's pin.
    const { plugin_install_id, host_plugin, ...rawInherited } = original;
    const { allowed_actions: _outerPin, ...unpinned } = rawInherited;
    // A generated home page's list is what it was approved for, not a pin: it stays.
    const own = pluginPrincipalCall(original);
    const inherited = stripPluginDelegatedFields(own ? unpinned : rawInherited);
    const source = () => { grant(); assertCapturedPluginActionCurrent(scope, context); };
    const check = async () => { source(); await original.beforeEffect(); source(); };
    // The call's own signal (its caller's and its activation's, C-09), so a stop or a revoked grant ends the nested call too.
    const signal = control?.signal && scope.signal ? AbortSignal.any([scope.signal, control.signal]) : control?.signal ?? scope.signal;
    // The grant and the original's own fence go first, then the plugin's control, then the original's checks of the target: joined
    // by the same `withControlChecks` every client that forwards a control uses.
    // The plugin's control is the delegating handler's own (Workflows reads its run's status in it): it runs in that handler's scope,
    // taken here, so the read checks of BL-943 see the delegating plugin and not the target the nested call is running in.
    const delegating = AsyncLocalStorage.snapshot();
    const fence = { beforeEffect: async () => { await check(); if (control) await delegating(() => control.beforeEffect()); },
      assert_authority_current: () => { source(); requireSynchronous(control?.assert_authority_current ? delegating(() => control.assert_authority_current!()) : undefined); } };
    const checks: ActionCallContext = { ...inherited, ...artifactReadCallers(original, options.pluginCaller), validate_authority: async target => { await original.validate_authority?.(target); source(); },
      assert_authority_current: original.assert_authority_current };
    const caller: ActionCallContext = { ...inherited, ...artifactReadCallers(original, options.pluginCaller), ...(plugin ? { plugin_install_id, host_plugin } : { audience: "workflow" as const }), locale: activeLocale() ?? undefined,
      // Who handed the call on is asked about what the target names (C-11, 统筹 12-05 security review), and so are the plugins the original
      // call came through, an earlier delegating plugin among them.
      delegated_by: manifest.plugin_uuid, ...enclosingPluginsOf(original, manifest.plugin_uuid), delegated_audience: original.audience,
      delegated_from_person: delegationPersonEntry(original, scope.source?.direct_person_entry === true),
      ...(scope.source ? { delegated_action: scope.source } : {}),
      ...(signal ? { signal } : {}), ...(control?.query_only ? { query_only: true as const } : {}), ...withControlChecks(checks, fence),
      validate_permissions: async permissions => { source(); await original.validate_permissions?.(permissions); source(); } };
    return { caller, check, source, retain: plugin ? undefined : { audience: "workflow" as const } };
  };
  // Project only the person-facing directory. The checked target, schema, model descriptions and provider ids stay intact.
  const present = (views: readonly ActionView[], caller: ActionCallContext) => {
    if (caller.delegated_audience !== "user") return views;
    const words = resolveActionLibraryWords(views, { projectReaders: options.projectReaders, locale: caller.locale });
    return views.map(view => ({ ...view,
      provider: { ...view.provider, title: words.providers.get(view) ?? view.provider.title },
      action: { ...view.action, title: words.titles.get(view) ?? view.action.title, description: words.descriptions.get(view) ?? view.action.description },
    }));
  };
  return {
    discover: async () => {
      const { caller, source } = delegate(originOf());
      source();
      const views = await options.client.discover(caller);
      source();
      return present(views, caller);
    },
    discoverOne: async (reference: ActionReference) => {
      const ref = checkedReference(reference), { caller, source } = delegate(originOf());
      source();
      const view = await options.client.discoverOne(caller, ref);
      source();
      return view && present([view], caller)[0];
    },
    invoke: async <Output>(reference: ActionReference, input: unknown, control?: PluginExecutionControl) => {
      const ref = checkedReference(reference), scope = originOf(), original = scope.caller, { caller, check, source, retain } = delegate(scope, control);
      const request = snapshotDraftInput(ref, input);
      await check();
      const pinned = { ...ref, provider_id: await pluginActionProvider(options.client, caller, ref) };
      await check();
      // The guard admits the target as the nested call sees it, the audience it is called under: workflow, not narrowed to the original
      // caller's own audience (user decision 2026-10-20); a plugin's own call keeps the plugin audience it is called under (2026-10-26) and is
      // a new call of that plugin's to this target (113 P 0a). A target reloaded or made unavailable during the call still keeps its
      // result from the plugin.
      const retained = original.retainAuthority!([pinned], retain);
      await retained(); source();
      const result = await options.client.invoke(caller, pinned, request);
      await retained(); await check(); retained.assertCurrent(); source();
      return result as Output;
    },
    // The target `invoke` would pin, reached the same way, the original caller's own checks of that target that dispatch asks (a client's
    // withdrawn grant, an action switched off for an assistant), and the input schema check dispatch makes; nothing runs, nothing is logged
    // and no guard is kept, so a plugin can refuse a bad input before it records an attempt.
    check: async (reference: ActionReference, input: unknown) => {
      const ref = checkedReference(reference), scope = originOf(), original = scope.caller, { caller, source } = delegate(scope);
      source();
      const view = await pluginActionView(options.client, caller, ref), pinned = { ...ref, provider_id: view.provider.provider_id };
      source();
      await original.validate_authority?.(pinned);
      requireSynchronous(caller.assert_authority_current?.(pinned, view.action.permissions));
      assertActionInput(view.action.input_schema, input);
    },
  };
}
