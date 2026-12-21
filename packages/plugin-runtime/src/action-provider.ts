import { platformActionUnavailable, actionErrorFromAvailability, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProviderRegistration, type ActionRegistryPort } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { attachNonBlockingCall, hasNonBlockingCall, tryNonBlockingCall } from "./non-blocking.js";
import type { PluginContribution, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginActionAvailability, pluginActionAvailabilityAsync, pluginReadOnlyCallback } from "./action-availability.js";
import { currentPluginInvocation, currentReadCheckGeneration, pluginActionBeforeEffect, pluginCallCaller, reservePluginInvocationPlace, runInPluginAction, type PluginInstance } from "./action-scope.js";
import { pluginSceneHandler } from "./scene-provider.js";
import { pluginRefusalDoor } from "./plugin-refusal-door.js";
import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import { pluginCallbackContext } from "./callback-context.js";
import { pluginTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Host policy for fully redeemed actions; Runtime owns registration withdrawal on every lifecycle path. */
export interface PluginRuntimeActions {
  registry: ActionRegistryPort;
  project_id?: string;
  /** Host-trusted owner actor for runtimes whose executor does not supply `PluginExecutorHandle.actor_id`. */
  readonly actor_id?: string;
}

const OWNER_MISMATCH: ActionAvailability = {
  available: false,
  code: "actions.owner_mismatch",
  reason: "Caller is not the owner of this plugin's local data",
  text_key: "common.error.owner-only",
};

// Shared with `@molis-ai/molis-work-kernel/src/directory-pass.ts` without adding a package edge (same slot pattern as `non-blocking.ts`).
const DIRECTORY_PASS_SLOT = Symbol.for("molis.work.directory-pass.v1");
type DirectoryPassStore = WeakMap<object, Map<unknown, unknown>>;
type DirectoryPassSlot = { getStore(): DirectoryPassStore | undefined };
interface ProviderPassCache {
  generation: number;
  hasRecord: boolean;
  record: PluginInstanceRecord | null;
  grants: Set<string>;
}
const PROVIDER_PASS_KEY = "plugin-action-provider-state";

/**
 * What a running Plugin offers the action service: the actions and scenes its Manifest declares, each available only while
 * the install runs and holds the grants that action needs. `state` reads the install as it is at the moment of each call.
 * `providerId` is the id the registration carries (`resolveActionProviderId`); `plugin_install_id` always names the installation whose
 * grants it reads.
 * `instance` is the activation's record as it started: its calls run as that instance, and only its services serve them.
 */
export function pluginActionProvider(manifest: PluginManifest, contribution: PluginContribution, instance: PluginInstance, providerId: string, projectId: string | undefined,
  state: { record(): PluginInstanceRecord | null; live(): boolean; checkGrant(permission: string): void; ownerActorId?: string }): ActionProviderRegistration {
  const installId = instance.install_id, { installation_generation } = instance;
  // The name where it is kept and shown later: the Manifest's `name_text` bound to this plugin, falling back to its `name` as written.
  const words = pluginTextOwner(manifest);
  const bound = manifest.name_text === undefined ? null : tryOwnedTextRef(manifest.name_text, words);
  const nameText = bound && ("literal" in bound ? bound : { ...bound, fallback: bound.fallback ?? manifest.name });
  // What it refuses with may name only its own words and the shared refusal words (`pluginRefusalDoor`).
  const refusals = pluginRefusalDoor(words.prefix, instance);
  // Reuse record and allowed grant checks only within one active listing pass (never outside a pass or across revocations/saves).
  const passScope = {};
  const passCache = (): ProviderPassCache | undefined => {
    const pass = (Reflect.get(globalThis, DIRECTORY_PASS_SLOT) as DirectoryPassSlot | undefined)?.getStore();
    if (!pass) return undefined;
    const generation = currentReadCheckGeneration();
    const answers = pass.get(passScope) ?? pass.set(passScope, new Map()).get(passScope)!;
    const existing = answers.get(PROVIDER_PASS_KEY) as ProviderPassCache | undefined;
    if (existing && existing.generation === generation) return existing;
    const fresh: ProviderPassCache = { generation, hasRecord: false, record: null, grants: new Set() };
    answers.set(PROVIDER_PASS_KEY, fresh);
    return fresh;
  };
  const readRecord = (): PluginInstanceRecord | null => {
    const entry = passCache();
    if (!entry) return state.record();
    if (entry.hasRecord) return entry.record;
    const value = state.record();
    entry.hasRecord = true;
    entry.record = value;
    return value;
  };
  const checkGrant = (permission: string): void => {
    const entry = passCache();
    if (!entry) { state.checkGrant(permission); return; }
    if (entry.grants.has(permission)) return;
    state.checkGrant(permission);
    entry.grants.add(permission);
  };
  const grantAvailability = (permissions: readonly string[], own?: (context: ActionCallContext) => ActionAvailability, ownerOnly?: true) => {
    const ownerMismatch = (context: ActionCallContext): ActionAvailability | null =>
      ownerOnly && (!state.ownerActorId || context.actor_id !== state.ownerActorId) ? OWNER_MISMATCH : null;
    const sync = (context: ActionCallContext): ActionAvailability => {
      try { for (const permission of permissions) checkGrant(permission); }
      catch { return platformActionUnavailable("actions.plugin_permission", "Missing required plugin grant"); }
      const mismatch = ownerMismatch(context);
      if (mismatch) return mismatch;
      return own ? refusals.availability(own(callFieldsFor(context, "plugin"))) : { available: true };
    };
    if (!own || !hasNonBlockingCall(own)) return sync;
    return attachNonBlockingCall(sync, async ([context], options) => {
      try { for (const permission of permissions) checkGrant(permission); }
      catch { return platformActionUnavailable("actions.plugin_permission", "Missing required plugin grant"); }
      const mismatch = ownerMismatch(context);
      if (mismatch) return mismatch;
      const stripped = callFieldsFor(context, "plugin");
      const pending = tryNonBlockingCall(own, [stripped], options);
      return refusals.availability(pending ? await pending : own(stripped));
    });
  };
  return {
    provider: { provider_id: providerId, plugin_install_id: installId, plugin_id: manifest.plugin_uuid, title: manifest.name, text_prefix: words.prefix, kind: "plugin",
      ...(manifest.summary ? { summary: manifest.summary } : {}),
      ...(nameText ? { title_text: nameText } : {}), ...(projectId ? { project_id: projectId } : {}) },
    definitions: manifest.actions ?? [], handlers: (contribution.actions ?? []).map(h => {
      const definition = manifest.actions!.find(d => d.capability_id === h.capability_id)!;
      // The Plugin's services ask which action is running; the Host answers, the Plugin does not say. The call's own `beforeEffect`
      // returning is one way it passes its last authority check (`PluginActionScope.checked`).
      return { ...h, handle: (called, input) => {
        if (definition.action.account) {
          const fields = Object.assign({}, input);
          Reflect.deleteProperty(fields, "account");
          input = fields;
        }
        const begun = reservePluginInvocationPlace();
        // The handler, its writes and the calls it makes follow the activation as well as the caller (C-09): stopped or a grant revoked, they
        // end. The scope keeps `called` itself, which the Host and the kernel know the call by; only the handler's view carries the copy.
        const context = pluginCallCaller(instance, called);
        const checked = { passed: false }, source = entrySource(context, definition, providerId);
        const run = () => {
          const provideSubjectState = context.provideSubjectState ? (current: Parameters<NonNullable<ActionExecutionContext["provideSubjectState"]>>[0]) => {
            const authority = context.retainAuthority!([context.current_action!]);
            context.provideSubjectState!(() => pluginReadOnlyCallback(instance, definition,
              { ...context, assert_authority_current: authority.assertCurrent, retain_background_authority: undefined }, () => current()));
          } : undefined;
          const view = pluginCallbackContext(context, copy => ({
            ...copy, provideSubjectState,
            ...(definition.action.account ? { account: context.account, original_input: undefined } : {}),
            ...(context.audience === "plugin" && context.host_plugin ? { calling_plugin_uuid: context.host_plugin.plugin_id, calling_install_id: context.host_plugin.install_id } : {}),
            ...(source?.direct_person_entry ? { direct_person_entry: true as const } : {}),
            ...(copy.beforeEffect ? { beforeEffect: pluginActionBeforeEffect(copy.beforeEffect, checked, context.signal) } : {}),
          }));
          return h.execution === "sync"
            ? h.handle(view, input)
            : (tryNonBlockingCall(h.handle, [view, input]) ?? h.handle(view, input));
        };
        return refusals.guard(() => runInPluginAction({ install_id: installId, installation_generation, activation: instance, definition, caller: called, signal: context.signal, checked, begun, ...(source ? { source } : {}) }, run));
      }, availability: grantAvailability(definition.action.permissions, h.availability ? (() => {
        const own = (caller: ActionCallContext) => pluginActionAvailability(instance, definition, caller, h.availability!);
        return hasNonBlockingCall(h.availability)
          ? attachNonBlockingCall(own, ([caller]) => pluginActionAvailabilityAsync(instance, definition, caller, h.availability!))
          : own;
      })() : undefined, definition.action.owner_only) };
    }),
    scenes: manifest.action_scenes ?? [], scene_handlers: (contribution.action_scenes ?? []).map(h => {
      const declaration = manifest.action_scenes!.find(d => d.scene_id === h.scene_id && d.version === h.version)!;
      return pluginSceneHandler(declaration, h, instance, grantAvailability, refusals);
    }),
    availability: () => {
      const current = readRecord();
      if (!current || current.state !== "running" || !state.live()) {
        return { available: false, code: "actions.plugin_unavailable", reason: "Plugin is stopped or disabled", text_key: "common.error.plugin-unavailable" };
      }
      return { available: true };
    },
  };
}

const OFF_HERE = { available: false, code: "actions.plugin_disabled", reason: "Plugin is disabled in this project", text_key: "common.error.plugin-disabled" } as const;

/**
 * Keep the current manifest's references while the plugin is off in this project (decision 92 ②). The directory offers none of them.
 * A direct call gets the project's refusal before any plugin code runs. Enabling the plugin withdraws this registration.
 */
export function registerPluginOffHere(registry: ActionRegistryPort, manifest: PluginManifest,
  provider: { readonly provider_id: string; readonly plugin_install_id: string; readonly project_id: string }): () => void {
  const refuse = () => { throw actionErrorFromAvailability(OFF_HERE); };
  const actions = manifest.actions ?? [];
  return registry.registerProvider({
    provider: { ...provider, call_refusal: OFF_HERE, plugin_id: manifest.plugin_uuid, title: manifest.name, kind: "plugin", ...(manifest.summary ? { summary: manifest.summary } : {}) },
    definitions: actions,
    handlers: actions.map(definition => ({ capability_id: definition.capability_id, handle: refuse })),
  });
}

/**
 * What this handler runs, from the dispatcher's own record of the call (`current_action`) and only when it names this very registration
 * (BL-803); and whether the call entered here as the person's own: the person's audience, not handed in through another plugin's
 * directory, not a scene's run, and no plugin action, job or scene running around it (asked of the Runtime's scope, never of the call).
 * The person's request a plugin's route forwards to its own action has none around it; a plugin action calling its own other action has.
 */
function entrySource(context: ActionExecutionContext, definition: ActionDefinition, providerId: string) {
  const ran = context.current_action;
  if (!ran || ran.capability_id !== definition.capability_id || ran.provider_id !== providerId) return undefined;
  const person = isDirectHuman(context) && context.audience === "user" && currentPluginInvocation() === undefined;
  return Object.freeze({ capability_id: ran.capability_id, provider_id: ran.provider_id, ...(person ? { direct_person_entry: true as const } : {}) });
}
