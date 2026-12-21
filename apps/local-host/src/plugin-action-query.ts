import { AsyncResource } from "node:async_hooks";
import { type ActionCallContext, type ActionClient, ActionError, type ActionReference, type ActionView, delegationPersonEntry, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginActionDirectory, PluginExecutionControl, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput, pluginPrincipalCall } from "@molis-ai/molis-work-kernel";
import { assertCapturedPluginActionCurrent, currentPluginAction, currentPluginInvocation, enclosingPluginsOf, inPluginInstance, pluginHoldsNow, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import { assertPluginConsentActionEntry } from "./installed-plugin-consent-actions.js";
import { type HostActionClient, resolveForCall } from "./local-host-project-line.js";
import { artifactReadCallers, carriedPermissions, carries, routedPluginCaller, snapshotDraftInput } from "./plugin-callers.js";
import { activeLocale } from "./web-locale.js";

/** Resolve the provider from this caller's real project directory, then pin that exact owner for the invocation. */
export async function pluginActionProvider(client: HostActionClient, caller: ActionCallContext, reference: ActionReference): Promise<string> {
  return (await pluginActionView(client, caller, reference)).provider.provider_id;
}

/** Resolve this call's target so a disabled installation can give its refusal even after its offer is withdrawn. */
export async function pluginActionView(client: HostActionClient, caller: ActionCallContext, reference: ActionReference): Promise<ActionView> {
  caller.signal?.throwIfAborted();
  assertPluginConsentActionEntry(caller, reference);
  const view = await resolveForCall(client, caller, reference);
  caller.signal?.throwIfAborted();
  if (!view || (reference.provider_id && view.provider.provider_id !== reference.provider_id)) {
    throw new ActionError("actions.dependency_missing", "Action or version not registered in the project", { text_key: "workbench.capabilities.capability-selection-unavailable" });
  }
  return view;
}

/**
 * A provider id is only ever matched exactly against the directory, so every id the platform makes must pass here, and none follows one
 * alphabet: an external MCP server's is `system.connectors#mcp:<connection>` or `<plugin_id>#mcp:<server>`, with the server's own id in it.
 * What is refused is what no provider can be named: a blank id, a control character, or one longer than any the platform makes.
 */
const PROVIDER_ID_LIMIT = 512;
const providerId = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value.length <= PROVIDER_ID_LIMIT && !/\p{Cc}/u.test(value);

/** A copy of the reference with only its two fields, or a refusal when the plugin supplied anything else. Shared by the query and directory delegations. */
export function checkedReference(reference: ActionReference): ActionReference {
  const ref = { capability_id: reference?.capability_id, ...(reference?.provider_id !== undefined ? { provider_id: reference.provider_id } : {}) };
  if (typeof ref.capability_id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(ref.capability_id)
    || ref.provider_id !== undefined && !providerId(ref.provider_id)) {
    throw new ActionError("actions.reference_invalid", "Query reference lacks a valid action or provider", { text_key: "common.error.invalid" });
  }
  return ref;
}

/**
 * Hop-scoped Host-issued trust fields that belong solely to the outer call and must never ride along into
 * a plugin's nested query or delegated action call (F-hc2-10).
 */
const HOP_SCOPED_CALLER_FIELDS = [
  "acting_for",
  "memory_session",
  "memory_operation_id",
  "memory_read_mode",
  "memory_context_selection",
  "assert_memory_sources_current",
  "runtime_memory",
  "original_file",
  "original_input",
  "named_skills",
  "skill_round",
  "stage_scene_metadata",
  "subject_state_capture",
  "calling_plugin_uuid",
  "calling_install_id",
  "direct_person_entry",
  "assistant_reply",
  "delegated_action",
  "retain_background_authority",
  "on_progress",
  "scene_binding",
  "provideSubjectState",
  "current_action",
  "parent_action",
  "beforeEffect",
  "retainAuthority",
  "retainBackgroundAuthority",
] as const;

export function stripPluginDelegatedFields<T extends object>(caller: T): T {
  for (const key of HOP_SCOPED_CALLER_FIELDS) Reflect.deleteProperty(caller, key);
  return caller;
}

/** Delegate a query under the active caller, with the source installation's additional restrictions. */
export async function invokePluginQuery<Output>(context: PluginStartContext, manifest: PluginManifest,
  options: { client: ActionClient; project_id?: string; assertActive(): void; pluginCaller: HostPluginCaller }, reference: ActionReference, input: unknown): Promise<Output> {
  const ref = checkedReference(reference);
  const scope = currentPluginAction();
  if (!scope || !inPluginInstance(scope, context) || !scope.caller.retainAuthority) throw new ActionError("actions.forbidden", "Query delegation requires an active call from this instance", { text_key: "common.error.forbidden" });
  if (options.project_id !== undefined && scope.caller.project_id !== options.project_id) throw new ActionError("actions.scope_mismatch", "Query project does not match the plugin instance", { text_key: "common.error.forbidden" });
  const original = scope.caller, declared = new Set(manifest.permissions.map(item => item.permission));
  // A plugin calling as itself makes the query as a new call of its own (113 P 0a): to the exact provider pinned below and decided by the Host's
  // permission service, as its direct call is, not by the outer call's list or the permission strings the target lists.
  const own = pluginPrincipalCall(original);
  // Include permissions of every dispatched child in the final source-grant check, even when that query never calls beforeEffect.
  const used = new Set<string>();
  const source = (permissions: readonly string[] = []) => {
    options.assertActive();
    if (!own) for (const permission of permissions) used.add(permission);
    for (const permission of used) {
      if (!declared.has(permission)) throw new ActionError("actions.forbidden", "Plugin did not declare the required query permission", { text_key: "common.error.forbidden" });
      context.requireGrant(permission);
    }
    requireSynchronous(original.assert_authority_current?.());
  };
  const check = async () => { source(); await original.beforeEffect(); source(); };
  const inherited: ActionCallContext = stripPluginDelegatedFields({ ...original });
  if (own) Reflect.deleteProperty(inherited, "allowed_actions");
  if (original.audience !== "plugin") {
    Reflect.deleteProperty(inherited, "plugin_install_id");
    Reflect.deleteProperty(inherited, "host_plugin");
  }
  // The query runs with the delegating call's own signal (its caller's and its activation's, C-09), not the caller's alone.
  const caller: ActionCallContext = { ...inherited, ...artifactReadCallers(original, options.pluginCaller), ...(scope.signal ? { signal: scope.signal } : {}), delegated_by: manifest.plugin_uuid, ...enclosingPluginsOf(original, manifest.plugin_uuid), delegated_audience: original.audience, query_only: true, locale: activeLocale() ?? undefined,
    delegated_from_person: delegationPersonEntry(original, scope.source?.direct_person_entry === true),
    permissions: original.permissions.filter(permission => declared.has(permission) && carries(permission, held => pluginHoldsNow(context, held))),
    validate_authority: async target => { await check(); await original.validate_authority?.(target); source(); },
    validate_permissions: async permissions => { source(permissions); await original.validate_permissions?.(permissions); source(); },
    assert_authority_current: (target, permissions) => { source(permissions); requireSynchronous(original.assert_authority_current?.(target, permissions)); },
  };
  await check();
  const pinned = { ...ref, provider_id: await pluginActionProvider(options.client, caller, ref) };
  await check();
  const retained = original.retainAuthority!([pinned]);
  await retained(); source();
  const result = await options.client.invoke(caller, pinned, input);
  await retained(); await check(); retained.assertCurrent(); source();
  return result as Output;
}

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
      host_plugin: routedPluginCaller(options.pluginCaller, scope!.caller.project_id),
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
