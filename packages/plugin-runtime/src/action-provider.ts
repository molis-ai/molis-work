import {
  ActionError,
  READ_ONLY_EFFECTS,
  actionErrorFromAvailability,
  defineErrorCodes,
  narrowAllowedEffects,
  platformActionUnavailable,
  requireSynchronous,
  type ActionAvailability,
  type ActionCallContext,
  type ActionDefinition,
  type ActionExecutionContext,
  type ActionProviderRegistration,
  type ActionRegistryPort,
  type ActionSceneDefinition,
  type ActionSceneExecutionContext,
  type ActionSceneHandlerBinding,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  PLUGIN_LOCAL_TOOLS_PERMISSION,
  type PluginContribution,
  type PluginInstanceRecord,
  type PluginLocalToolsClient,
  type PluginLocalToolsDeclaration,
  type PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  attachNonBlockingCall,
  currentPluginInvocation,
  currentReadCheckGeneration,
  hasNonBlockingCall,
  pluginActionBeforeEffect,
  pluginCallCaller,
  pluginSceneBeforeEffect,
  reservePluginInvocationPlace,
  runInPluginAction,
  runInPluginScene,
  tryNonBlockingCall,
  type PluginInstance,
} from "./action-scope.js";
import {
  platformRefusal,
  pluginRefusalDoor,
  refusalFromAvailability,
  type PluginRefusalDoor,
} from "./lifecycle.js";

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
      return own ? refusals.availability(own(withoutIssuedIdentity(context))) : { available: true };
    };
    if (!own || !hasNonBlockingCall(own)) return sync;
    return attachNonBlockingCall(sync, async ([context], options) => {
      try { for (const permission of permissions) checkGrant(permission); }
      catch { return platformActionUnavailable("actions.plugin_permission", "Missing required plugin grant"); }
      const mismatch = ownerMismatch(context);
      if (mismatch) return mismatch;
      const stripped = withoutIssuedIdentity(context);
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

// ── Action availability callbacks (formerly action-availability.ts) ────────

/** Availability reads the same owner's settings, but never acquires execution or background authority. */
export function pluginActionAvailability(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext,
  read: (context: ActionCallContext) => ActionAvailability): ActionAvailability {
  return pluginReadOnlyCallback(instance, definition, caller, read);
}

/** Non-blocking counterpart to `pluginActionAvailability`: runs the synchronous authority precheck before yielding, then invokes the worker stub without `Atomics.wait`. */
export function pluginActionAvailabilityAsync(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext,
  read: (context: ActionCallContext) => ActionAvailability): Promise<ActionAvailability> {
  return pluginReadOnlyCallbackAsync(instance, definition, caller, read);
}

/** One synchronous callback of the original owner; its services stay read-only and expire on return. */
export function pluginReadOnlyCallback<T>(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext, read: (context: ActionCallContext) => T): T {
  let active = true;
  const check = () => {
    if (!active) throw new ActionError("actions.expired", "The action availability check has ended", { text_key: "common.error.conflict" });
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Availability authority check must be synchronous");
  };
  // A read-only callback never carries a round's report binding: only the report command itself may write (S-task-grant-subjects).
  const context = { ...caller, plugin_round_report: undefined, query_only: true as const, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS),
    retain_background_authority: undefined, assert_authority_current: check,
    beforeEffect: async () => { throw new ActionError("actions.forbidden", "Availability checks cannot perform actions or writes", { text_key: "common.error.forbidden" }); } };
  try {
    check();
    return runInPluginAction({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, definition, caller: context },
      () => requireSynchronous(read(pluginCallbackContext(context)), "Availability check must be synchronous"));
  } finally { active = false; }
}

/** Non-blocking counterpart to `pluginReadOnlyCallback` for ExtensionHost stubs during async directory passes. */
export async function pluginReadOnlyCallbackAsync<T>(instance: PluginInstance, definition: ActionDefinition, caller: ActionCallContext, read: (context: ActionCallContext) => T): Promise<T> {
  let active = true;
  const check = () => {
    if (!active) throw new ActionError("actions.expired", "The action availability check has ended", { text_key: "common.error.conflict" });
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Availability authority check must be synchronous");
  };
  // A read-only callback never carries a round's report binding: only the report command itself may write (S-task-grant-subjects).
  const context = { ...caller, plugin_round_report: undefined, query_only: true as const, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS),
    retain_background_authority: undefined, assert_authority_current: check,
    beforeEffect: async () => { throw new ActionError("actions.forbidden", "Availability checks cannot perform actions or writes", { text_key: "common.error.forbidden" }); } };
  try {
    check();
    const result = await runInPluginAction({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, definition, caller: context }, () => {
      const view = pluginCallbackContext(context);
      const pending = tryNonBlockingCall(read, [view], { requireSynchronous: true });
      return pending ?? requireSynchronous(read(view), "Availability check must be synchronous");
    });
    caller.signal?.throwIfAborted();
    return result;
  } finally { active = false; }
}

// ── Scene handler wrapper (formerly scene-provider.ts) ─────────────────────

/** Every plugin scene callback has its own declared purpose; only the Kernel supplies its execution control. */
export function pluginSceneHandler(declaration: ActionSceneDefinition, handler: ActionSceneHandlerBinding, instance: PluginInstance,
  grantAvailability: (permissions: readonly string[], own?: (context: ActionCallContext) => ActionAvailability) => (context: ActionCallContext) => ActionAvailability,
  refusals: PluginRefusalDoor,
): ActionSceneHandlerBinding {
  const within = <C extends ActionCallContext, T>(called: C, read_only: boolean, handle: (copy: C) => T): T => {
    // A callback that may write is handed a `beforeEffect` that notes it returned; the platform services a scene writes through ask for it.
    const effect = read_only ? undefined : { passed: false };
    // One that may write also follows the activation (C-09): stopped or a grant revoked, it ends. A read-only one (a directory pass runs
    // one per scene) keeps only its caller's signal, and writes nothing either way. The scope keeps `called` itself; only the view is a copy.
    const caller = read_only ? called : pluginCallCaller(instance, called);
    return refusals.guard(() => runInPluginScene({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, scene: declaration, read_only, caller: called, signal: caller.signal, ...(effect ? { effect } : {}) },
      () => {
        const copy = pluginCallbackContext(caller, effect ? view => {
          const before = (view as Partial<ActionSceneExecutionContext>).beforeEffect;
          return before ? { ...view, beforeEffect: pluginSceneBeforeEffect(before, effect, caller.signal) } : view;
        } : undefined);
        return handle(copy);
      }));
  };
  const configuration = grantAvailability(declaration.configuration_permissions ?? []);
  const bindings: ActionSceneHandlerBinding["bindings"] = caller => within(caller, true, copy => handler.bindings(copy));
  if (hasNonBlockingCall(handler.bindings)) {
    attachNonBlockingCall(bindings, ([caller]) => Promise.resolve(within(caller, true, copy => tryNonBlockingCall(handler.bindings, [copy]) ?? handler.bindings(copy))));
  }
  const ownAvailability = handler.availability ? (() => {
    const sync = (caller: ActionCallContext) => within(caller, true, copy => handler.availability!(copy));
    return hasNonBlockingCall(handler.availability)
      ? attachNonBlockingCall(sync, ([caller], options) => Promise.resolve(within(caller, true, copy => tryNonBlockingCall(handler.availability!, [copy], options) ?? handler.availability!(copy))))
      : sync;
  })() : undefined;
  const ownConfigAvailability = handler.configuration_availability ? (() => {
    const sync = (caller: ActionCallContext) => within(caller, true, copy => handler.configuration_availability!(copy));
    return hasNonBlockingCall(handler.configuration_availability)
      ? attachNonBlockingCall(sync, ([caller], options) => Promise.resolve(within(caller, true, copy => tryNonBlockingCall(handler.configuration_availability!, [copy], options) ?? handler.configuration_availability!(copy))))
      : sync;
  })() : undefined;
  return { ...handler,
    bindings,
    availability: grantAvailability(declaration.permissions, ownAvailability ?? (caller => within(caller, true, () => ({ available: true })))),
    configuration_availability: grantAvailability(declaration.configuration_permissions ?? [],
      ownConfigAvailability ?? (caller => within(caller, true, () => ({ available: true })))),
    ...(handler.targets ? { targets: (caller: ActionCallContext) => within(caller, true, async copy => {
      const targets = await (tryNonBlockingCall(handler.targets!, [copy]) ?? handler.targets!(copy)), state = configuration(caller);
      return targets.map(target => {
        const activation = grantAvailability(target.activation_permissions ?? [])(caller);
        const own = target.availability && refusals.availability(target.availability), activationOwn = target.activation_availability && refusals.availability(target.activation_availability);
        return { ...target, ...(own ? { availability: own } : {}), ...(activationOwn ? { activation_availability: activationOwn } : {}),
          ...(!state.available ? { availability: state } : {}), ...(!activation.available ? { activation_availability: activation } : {}) };
      });
    }) } : {}),
    ...(handler.prepare ? { prepare: (caller: ActionCallContext, event: unknown) => within(caller, true, copy => handler.prepare!(copy, event)) } : {}),
    bind: (caller, binding, options) => {
      const state = grantAvailability(options?.required_permissions ?? declaration.configuration_permissions ?? [])(caller);
      if (!state.available) throw refusalFromAvailability(state);
      return within(caller, false, copy => handler.bind(copy, binding, options));
    },
    consume: (caller, input, result, execution) => within(caller, false, copy => handler.consume(copy, input, result, execution)),
    ...(handler.failed ? { failed: (caller, input, error, execution) => within(caller, false, copy => handler.failed!(copy, input, error, execution)) } : {}),
  };
}

// ── Isolated callback context view (formerly callback-context.ts) ──────────

/** Plugin code receives no Host-issued identity and can edit its view without changing the Runtime's original controls. */
export function pluginCallbackContext<C extends ActionCallContext>(caller: C, finish?: (view: C) => C): C {
  // `principal` is copied like every other nested control: a plugin that writes into its view never reaches the Host's caller (W1-e).
  const view = dropIssuedIdentity({ ...caller, permissions: [...caller.permissions],
    ...(caller.principal ? { principal: { ...caller.principal } } : {}),
    ...(caller.page_context ? { page_context: { ...caller.page_context } } : {}),
    ...(caller.user_action ? { user_action: { ...caller.user_action } } : {}),
    ...(caller.scene_binding ? { scene_binding: { ...caller.scene_binding } } : {}),
    ...(caller.assistant_reply ? { assistant_reply: structuredClone(caller.assistant_reply) } : {}),
    ...(caller.original_input ? { original_input: structuredClone(caller.original_input) } : {}),
  });
  Reflect.deleteProperty(view, "delegated_from_person");
  const references = view.allowed_actions ?? caller.allowed_actions;
  if (caller.signal) followSignal(view, caller.signal);
  // Action and scene assembly may spread the view. Install the lazy property only on the object the plugin will see.
  const callback = finish ? finish(view) : view;
  if (references) {
    let own: { readonly value: ActionCallContext["allowed_actions"] } | undefined;
    Object.defineProperty(callback, "allowed_actions", { configurable: true, enumerable: true,
      get: () => (own ??= { value: references.map(reference => ({ ...reference })) }).value,
      set: (value: ActionCallContext["allowed_actions"]) => { own = { value }; } });
  }
  return callback;
}

/**
 * The view's own signal, which follows the Runtime's: made the first time it is read, and the plugin may set it like any field.
 * Each one stays a dependant of the long-lived signal it follows until it is collected, and Node walks all of them as each is
 * (a directory pass hands one to every action's availability check), so a callback that never reads it costs nothing.
 */
function followSignal(view: ActionCallContext, source: AbortSignal): void {
  let own: { readonly signal: AbortSignal | undefined } | undefined;
  Object.defineProperty(view, "signal", { configurable: true, enumerable: true,
    get: () => (own ??= { signal: AbortSignal.any([source]) }).signal, set: (signal?: AbortSignal) => { own = { signal }; } });
}

/**
 * The caller an availability check runs its scope with: only what the Host issues is taken off. Plugin code never sees this one
 * (`pluginActionAvailability` and a scene's own check hand it a `pluginCallbackContext` of its own), and every row of a directory
 * passes here, so nothing else is copied.
 */
export function withoutIssuedIdentity<C extends ActionCallContext>(caller: C): C {
  return dropIssuedIdentity({ ...caller });
}

function dropIssuedIdentity<C extends ActionCallContext>(view: C): C {
  Reflect.deleteProperty(view, "host_plugin");
  Reflect.deleteProperty(view, "account");
  Reflect.deleteProperty(view, "reviewed_account");
  Reflect.deleteProperty(view, "account_visible");
  Reflect.deleteProperty(view, "selected_files");
  Reflect.deleteProperty(view, "artifact_read_callers");
  Reflect.deleteProperty(view, "subject_state_capture");
  Reflect.deleteProperty(view, "assert_memory_sources_current");
  Reflect.deleteProperty(view, "runtime_memory");
  Reflect.deleteProperty(view, "memory_context_selection");
  Reflect.deleteProperty(view, "memory_session");
  Reflect.deleteProperty(view, "stage_scene_metadata");
  // The calling plugin's name: `pluginActionProvider` sets it from the issued caller after this, never from what the call carried.
  Reflect.deleteProperty(view, "calling_plugin_uuid");
  Reflect.deleteProperty(view, "calling_install_id");
  // Who a round's Skill reads are for is the Host's word on its own calls to `system.skills` only (S-skill-delegation); a plugin's code never sees it.
  Reflect.deleteProperty(view, "skill_round");
  Reflect.deleteProperty(view, "plugin_round_report");
  // Whether the call entered as the person's own is the Runtime's word (`pluginActionProvider` sets it after this), never what a caller carried.
  Reflect.deleteProperty(view, "direct_person_entry");
  return view;
}

// ── Local tools service (formerly local-tools.ts) ──────────────────────────

const errors = defineErrorCodes("plugin", {
  local_tools_permission_undeclared: "forbidden", local_tools_custom_undeclared: "forbidden", local_tools_input_invalid: "invalid",
});

/** What the Host answers with: the declared tools' runnable files on this machine, and whether one path is a runnable file. It starts nothing. */
export interface PluginLocalToolsPort {
  find(declaration: PluginLocalToolsDeclaration, options: { readonly signal?: AbortSignal }): Promise<readonly { readonly tool_id: string; readonly executable: string | null }[]>;
  isExecutable(path: string, options: { readonly signal?: AbortSignal }): Promise<boolean>;
  refresh(): void;
}
export interface PluginLocalToolsGate {
  assertActive(): void;
  requireGrant(permission: string): void;
}

const PATH_LIMIT = 4096;

/**
 * Every call checks that the instance is still the one running, that the Manifest declared `local-tools:read` and that the person's grant
 * stands, before it asks and again before it answers: a revoked, stopped or cancelled instance gets nothing back. `isExecutable` is only
 * for a Manifest that declared `custom_executables`, and only for an absolute path.
 */
export function createPluginLocalToolsClient(manifest: PluginManifest, port: PluginLocalToolsPort, gate: PluginLocalToolsGate,
  declaration: PluginLocalToolsDeclaration): PluginLocalToolsClient {
  const declared = manifest.permissions.some(entry => entry.permission === PLUGIN_LOCAL_TOOLS_PERMISSION);
  const permit = () => {
    gate.assertActive();
    if (!declared) throw errors.local_tools_permission_undeclared("Plugin does not declare local tool access", { key: "common.error.forbidden" });
    gate.requireGrant(PLUGIN_LOCAL_TOOLS_PERMISSION);
  };
  const frozen = Object.freeze({ ...declaration });
  return Object.freeze({
    async find(options: { readonly signal?: AbortSignal } = {}) {
      permit();
      options.signal?.throwIfAborted();
      const found = await port.find(frozen, options.signal ? { signal: options.signal } : {});
      permit();
      options.signal?.throwIfAborted();
      return found.map(entry => Object.freeze({ tool_id: entry.tool_id, executable: entry.executable }));
    },
    async isExecutable(path: string, options: { readonly signal?: AbortSignal } = {}) {
      permit();
      if (declaration.custom_executables !== true) throw errors.local_tools_custom_undeclared("Plugin does not declare custom executables", { key: "common.error.forbidden" });
      if (typeof path !== "string" || path.length === 0 || path.length > PATH_LIMIT || path.includes("\0") || !path.startsWith("/")) {
        throw platformRefusal(errors.local_tools_input_invalid("Executable lookup requires an absolute path", { key: "workbench.plugin-runtime.error.absolute-path" }));
      }
      options.signal?.throwIfAborted();
      const runnable = await port.isExecutable(path, options.signal ? { signal: options.signal } : {});
      permit();
      options.signal?.throwIfAborted();
      return runnable === true;
    },
    refresh() { permit(); port.refresh(); },
  });
}
