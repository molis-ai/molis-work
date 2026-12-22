import {
  ActionError, actionErrorFromAvailability, platformActionUnavailable as unavailable,
  type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding,
  type ActionProvider, type ActionProviderRegistration, type ActionSceneDefinition, type ActionSceneHandlerBinding,
  type ActionSchema, type EffectClass,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionCrossReferences, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk/execution";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { assertSceneHandler, callerSees, pluginPrincipalCall, protectSceneReads, registerActionExecution, visibleAction } from "./action-execution-context.js";
import { actionKey, outsideDirectoryPass, providerReplaced, rememberInDirectoryPass, resolutionAvailability } from "./action-resolution.js";
import { createActionSchemaCompiler, freezeActionDeclaration, isActionSnapshot, snapshotActionDeclaration, type ActionValidator } from "./action-schema.js";
import { attachNonBlockingCall, hasNonBlockingCall, tryNonBlockingCall } from "./call-scope.js";
import type { CapabilityRegistry } from "./capability-registry.js";
import {
  allScenes, metadataVisible, pluginPermits, projectRequired, removeScene, resolveActionForCaller, sceneCurrent, sceneKey,
  scenePermitted, scopedSceneKey, SYSTEM_SCENE_REASON, UNRESERVED_SYSTEM_SCENE_REASON,
  type ActionServiceState, type RegisteredScene,
} from "./action-service-access.js";

const checkedDefinitions = new WeakSet<object>();

/** A burst of registrations shares dialect metadata. No handler holds the compiler or its code generation scope. */
let compiler: WeakRef<ReturnType<typeof createActionSchemaCompiler>> | undefined;
function providerSchemaCompiler() {
  let check = compiler?.deref();
  if (!check) compiler = new WeakRef(check = createActionSchemaCompiler());
  const validators = new WeakMap<ActionSchema, ActionValidator>();
  return (original: ActionSchema, snapshot: ActionSchema) => {
    let validator = validators.get(original);
    if (!validator) { validator = check(snapshot); validators.set(original, validator); }
    return validator;
  };
}

/**
 * The descriptor as the registration is stored: a plugin's own `observation_source` declaration is stripped; only a `system`
 * provider's handler binding may classify its calls (a trial replay), so no plugin can hide its calls from reports.
 */
function definitionForRegistration<Input, Output>(
  definition: ActionDefinition<Input, Output>,
  provider: ActionProvider,
  observation: "trial" | undefined,
): ActionDefinition<Input, Output> & { action_provider: ActionProvider; observation_source?: "trial" } {
  const { observation_source: _ignored, ...base } = definition as typeof definition & { observation_source?: "trial" };
  const source = provider.kind === "system" ? observation : undefined;
  return { ...base, action_provider: provider, ...(source ? { observation_source: source } : {}) };
}

function exactBindings<D, H>(definitions: readonly D[], handlers: readonly H[], key: (v: D | H) => string, label: string): Map<string, H> {
  const expected = new Set(definitions.map(key)), result = new Map<string, H>();
  for (const handler of handlers) {
    const id = key(handler);
    if (!expected.has(id) || result.has(id)) throw new ActionError("actions.unredeemed", `${label} handler undeclared or duplicated: ${id}`, { text_key: "common.error.unavailable" });
    result.set(id, handler);
  }
  for (const id of expected) if (!result.has(id)) throw new ActionError("actions.unredeemed", `${label} handler missing: ${id}`, { text_key: "common.error.unavailable" });
  return result;
}

function validateProviderRegistration(
  registry: CapabilityRegistry<ActionCallContext>,
  registration: ActionProviderRegistration,
) {
  if (registration.home_only && (registration.provider.kind !== "system" || registration.provider.project_id || registration.scenes?.length)) {
    throw new ActionError("actions.provider_invalid", "Only system actions outside a project can be Home-only", { text_key: "common.error.invalid" });
  }
  const { definitions, scenes } = registration;
  if (registration.provider.kind !== "system" && definitions.some(definition => definition.action.agent_session !== undefined)) {
    throw new ActionError("actions.definition_invalid", "Only system actions belong to one kind of conversation", { text_key: "common.error.invalid" });
  }
  const checked = checkedDefinitions.has(definitions);
  const problems = inspectActionDeclarations(checked ? undefined : definitions, scenes);
  // A command may be replaced independently of its unchanged status or review query.
  // Only an actual registered query of this provider and scope supplies either reference.
  const readers = checked || problems.length ? [] : definitions.flatMap(definition => [
    definition.action.background_job?.status, definition.action.trusted_decision_request,
  ].flatMap(reference => {
    if (!reference || definitions.some(item => item.capability_id === reference.capability_id)) return [];
    const target = registry.descriptors(item => actionKey(item) === actionKey(reference) && item.operation === "query"
      && item.action?.scope === definition.action.scope && item.action_provider?.provider_id === registration.provider.provider_id
      && item.action_provider?.project_id === registration.provider.project_id)[0];
    return target?.action ? [{ ...target, action: target.action }] : [];
  }));
  if (!checked) problems.push(...inspectActionCrossReferences(readers.length ? [...definitions, ...readers] : definitions));
  if (problems.length) throw new ActionError("actions.definition_invalid", "Invalid action or scene declarations", { text_key: "common.error.invalid", cause: problems });
  // References resolved against other registrations have to be looked up again at each registration.
  if (!readers.length && isActionSnapshot(definitions)) checkedDefinitions.add(definitions);
  const { adopts, ...provider } = structuredClone(registration.provider);
  if (!provider.provider_id || !provider.title) throw new ActionError("actions.provider_invalid", "Action provider lacks an ID or title", { text_key: "common.error.invalid" });
  const handlers = exactBindings(registration.definitions, registration.handlers, actionKey, "Action");
  const sceneHandlers = exactBindings(registration.scenes ?? [], registration.scene_handlers ?? [], sceneKey, "Scene");
  return { provider, adopts, handlers, sceneHandlers };
}

function createSourceAvailability(
  registration: ActionProviderRegistration,
  provider: Omit<ActionProvider, "adopts">,
  isActive: () => boolean,
): (context: ActionCallContext) => ActionAvailability {
  return (context: ActionCallContext): ActionAvailability => {
    if (!isActive()) return { available: false, code: "actions.stopped", reason: "Action provider stopped", text_key: "workbench.scene.owner_disabled" };
    if (!context.actor_id) return unavailable("actions.unauthenticated", "Missing trusted caller identity");
    if ((registration.home_only && context.project_id) || (provider.project_id && context.project_id !== provider.project_id)) return unavailable("actions.scope_mismatch", "Action outside the current project scope");
    const source: ActionAvailability = rememberInDirectoryPass(context, registration, () => registration.availability?.(context) ?? { available: true });
    return source.available ? provider.call_refusal ?? source : source;
  };
}

type WorkflowIrreversiblePolicy = (context: ActionCallContext, effect: EffectClass) => ActionAvailability | undefined;

function registerActionDefinition(
  state: ActionServiceState,
  registration: ActionProviderRegistration,
  provider: Omit<ActionProvider, "adopts">,
  adopts: ActionProvider["adopts"],
  original: ActionDefinition,
  handler: ActionHandlerBinding,
  compile: (original: ActionSchema, snapshot: ActionSchema) => ActionValidator,
  sourceAvailability: (context: ActionCallContext) => ActionAvailability,
  providerSignal: AbortSignal,
  workflowRefusal: WorkflowIrreversiblePolicy,
): () => void {
  const { action, ...identity } = original;
  const definition = { ...identity, action: snapshotActionDeclaration(action) };
  if ("owner_only" in handler && !definition.action.owner_only) {
    throw new ActionError("actions.unredeemed", `Action ${actionKey(definition)} must declare owner_only`, { text_key: "common.error.unavailable" });
  }
  if (typeof handler.handle !== "function") throw new ActionError("actions.unredeemed", `Action ${actionKey(definition)} lacks a handler`, { text_key: "common.error.unavailable" });
  const validateInput = compile(original.action.input_schema, definition.action.input_schema);
  const validateOutput = definition.action.output_schema ? compile(original.action.output_schema!, definition.action.output_schema) : undefined;
  const accepts = adopts?.filter(({ adopt }) => adopt.capability_id === definition.capability_id);
  const owner = accepts?.length ? { ...provider, adopts: accepts } : provider;
  const registeredDefinition = definitionForRegistration(definition, owner, handler.observation_source);
  // A refused registration owns its name and its refusal, never an executable action.
  const refusal = provider.call_refusal;
  if (refusal?.available === false) {
    return state.registry.register(registeredDefinition, () => { throw actionErrorFromAvailability(refusal); },
      { availability: sourceAvailability, homeOnly: registration.home_only, synchronous: handler.execution === "sync" });
  }
  const precheck = (context: ActionCallContext, metadata: boolean): ActionAvailability | null => {
    const source = sourceAvailability(context);
    if (!source.available) return source;
    if (!(metadata ? metadataVisible(definition, provider, context) : visibleAction(definition, provider, context))) return unavailable("actions.forbidden", "Action not visible to caller");
    // The originating plugin still answers for an Agent-audience call. The Host also checks every plugin in a delegated chain (C-11).
    const asks = context.principal?.kind === "plugin" || context.delegated_by !== undefined || (context.enclosing_plugins?.length ?? 0) > 0;
    if (!metadata && asks && !pluginPermits(state.effects, context, definition, provider)) {
      // A kernel given no port at all (one built without a Host: tests, a bare dispatcher) cannot ask the plugins a person's, Agent's or
      // workflow's call passed through, so it refuses that call outright, as forbidden: no plugin's grant was asked (S-home-page-approval:
      // such a call is refused either way). Where the Host gave the port, every refusal is the port's answer, `actions.plugin_permission`,
      // a Host whose permission service is not there among them.
      if (!state.effects.pluginPermits && !pluginPrincipalCall(context)) return unavailable("actions.forbidden", "No permission service for the delegated action");
      return { available: false, code: "actions.plugin_permission", reason: "Plugin lacks an action grant", text_key: "workbench.kernel.error.plugin-permission" };
    }
    const waits = workflowRefusal(context, definition.action.effect);
    // The workflow editor needs the specific manual step, not the generic unavailable message.
    if (waits) return waits;
    if (definition.action.scope === "project" && !context.project_id) return projectRequired();
    return null;
  };
  const availability = (context: ActionCallContext, metadata = false): ActionAvailability => {
    const refused = precheck(context, metadata);
    if (refused) return refused;
    const own = handler.availability?.(context) ?? { available: true };
    return own.available ? dependencyAvailability(state, context, definition, metadata) : own;
  };
  const needsAsyncAvailability = hasNonBlockingCall(handler.availability)
    || (definition.action.required_actions?.length ?? 0) > 0
    || (definition.action.required_roles?.length ?? 0) > 0;
  const availabilityAsync = needsAsyncAvailability
    ? (context: ActionCallContext, metadata = false, ancestors?: ReadonlySet<string>): ActionAvailability | Promise<ActionAvailability> => {
      const refused = precheck(context, metadata);
      if (refused) return refused;
      const pending = handler.availability ? tryNonBlockingCall(handler.availability, [context], { requireSynchronous: true }) : undefined;
      if (pending) {
        return pending.then(own => own.available ? dependencyAvailabilityAsync(state, context, definition, metadata, ancestors) : own);
      }
      const own = handler.availability?.(context) ?? { available: true };
      return own.available ? dependencyAvailabilityAsync(state, context, definition, metadata, ancestors) : own;
    }
    : undefined;
  const execute = registerActionExecution({
    registeredDefinition,
    providerSignal,
    handler,
    validateInput,
    validateOutput,
    registry: state.registry,
    resolve: (context, ref) => state.registry.descriptor(ref, context.project_id, callerSees(context)),
    availability,
    effects: state.effects,
  });
  return state.registry.register(registeredDefinition, execute, {
    availability,
    metadataAvailability: context => availability(context, true),
    ...(availabilityAsync ? {
      availabilityAsync: (context, ancestors) => availabilityAsync(context, false, ancestors),
      metadataAvailabilityAsync: (context, ancestors) => availabilityAsync(context, true, ancestors),
      recheckSync: context => outsideDirectoryPass(() => precheck(context, false)),
    } : {}),
    homeOnly: registration.home_only,
    synchronous: handler.execution === "sync",
  });
}

function registerSceneDefinition(
  state: ActionServiceState,
  provider: Omit<ActionProvider, "adopts">,
  frozenProvider: ActionProvider,
  original: ActionSceneDefinition,
  rawHandler: ActionSceneHandlerBinding,
  compile: (original: ActionSchema, snapshot: ActionSchema) => ActionValidator,
  sourceAvailability: (context: ActionCallContext) => ActionAvailability,
): () => void {
  const definition = freezeActionDeclaration(structuredClone(original));
  const key = scopedSceneKey(definition, provider.project_id), identity = sceneKey(definition), system = provider.kind === "system";
  const handler = protectSceneReads(rawHandler, () => {
    if (!sceneCurrent(state, scene)) throw new ActionError("actions.provider_changed", "Scene stopped or reloaded", { text_key: "workbench.kernel.error.scene-changed" });
  });
  // Plugins may register the same scene id, each under its own provider (decision 94). The same provider twice, or two system
  // providers, in scopes that meet are refused; a Home registration covers every project, so it meets each of them.
  const meeting = allScenes(state).filter(s => sceneKey(s.definition) === identity
    && (!s.provider.project_id || !provider.project_id || s.provider.project_id === provider.project_id));
  if (meeting.some(s => s.provider.provider_id === provider.provider_id || (system && s.provider.kind === "system"))) {
    throw new ActionError("actions.scene_duplicate", `Duplicate scene: ${identity}`, { text_key: "common.error.conflict" });
  }
  if (!system && state.systemScenes.has(identity)) throw new ActionError("actions.scene_duplicate", `${SYSTEM_SCENE_REASON}: ${identity}`, { text_key: "common.error.conflict" });
  // A platform scene the Host did not reserve, arriving after a plugin's of its identity: a Host fault, refused rather than taken over.
  if (system && meeting.length) throw new ActionError("actions.scene_duplicate", `${UNRESERVED_SYSTEM_SCENE_REASON}: ${identity}`, { text_key: "common.error.conflict" });
  assertSceneHandler(definition, rawHandler);
  const sceneConfigPrecheck = (context: ActionCallContext): ActionAvailability | null => {
    const source = sourceAvailability(context);
    if (!source.available) return source;
    if (!handler.targets || !definition.configuration_permissions) return { available: false, code: "actions.configuration_unavailable", reason: "Scene configuration unavailable", text_key: "workbench.scene.undeclared" };
    if (!scenePermitted(state.effects, context, definition, frozenProvider, definition.configuration_permissions, "local_write")) return unavailable("actions.forbidden", "Scene configuration permission required");
    if (definition.scope === "project" && !context.project_id) return projectRequired();
    return null;
  };
  const sceneAvailabilityPrecheck = (context: ActionCallContext): ActionAvailability | null => {
    const source = sourceAvailability(context);
    if (!source.available) return source;
    if (!scenePermitted(state.effects, context, definition, frozenProvider, definition.permissions, "read")) return unavailable("actions.forbidden", "Scene read permission required");
    if (definition.scope === "project" && !context.project_id) return projectRequired();
    return null;
  };
  const configurationAvailability = (context: ActionCallContext): ActionAvailability =>
    sceneConfigPrecheck(context) ?? handler.configuration_availability?.(context) ?? { available: true };
  if (hasNonBlockingCall(handler.configuration_availability)) {
    attachNonBlockingCall(configurationAvailability, async ([context], options) => {
      const refused = sceneConfigPrecheck(context);
      if (refused) return refused;
      return await (tryNonBlockingCall(handler.configuration_availability!, [context], options) ?? handler.configuration_availability!(context));
    });
  }
  const sceneAvailability = (context: ActionCallContext): ActionAvailability =>
    sceneAvailabilityPrecheck(context) ?? handler.availability?.(context) ?? { available: true };
  if (hasNonBlockingCall(handler.availability)) {
    attachNonBlockingCall(sceneAvailability, async ([context], options) => {
      const refused = sceneAvailabilityPrecheck(context);
      if (refused) return refused;
      return await (tryNonBlockingCall(handler.availability!, [context], options) ?? handler.availability!(context));
    });
  }
  const scene: RegisteredScene = {
    definition,
    provider: frozenProvider,
    handler,
    ...(definition.event_schema ? { validateEvent: compile(original.event_schema!, definition.event_schema) } : {}),
    validateInput: compile(original.input_schema, definition.input_schema),
    validateResult: compile(original.result_schema, definition.result_schema),
    configurationAvailability,
    availability: sceneAvailability,
  };
  if (system) state.systemScenes.add(identity);
  state.scenes.set(key, [...state.scenes.get(key) ?? [], scene]);
  state.sceneGeneration += 1;
  return () => { if (sceneCurrent(state, scene)) removeScene(state, scene); };
}

export function registerActionProvider(
  state: ActionServiceState,
  registration: ActionProviderRegistration,
  workflowRefusal: WorkflowIrreversiblePolicy,
): () => void {
  const { provider, adopts, handlers, sceneHandlers } = validateProviderRegistration(state.registry, registration);
  const compile = providerSchemaCompiler();
  const disposers: Array<() => void> = [];
  let active = true;
  const providerLifetime = new AbortController();
  const sourceAvailability = createSourceAvailability(registration, provider, () => active);
  const dispose = () => {
    if (!active) return;
    active = false;
    providerLifetime.abort(new ActionError("actions.provider_changed", "Action provider stopped", { text_key: "workbench.kernel.error.action-reloaded" }));
    for (let i = disposers.length - 1; i >= 0; i--) disposers[i]!();
  };
  try {
    if (registration.deleted) {
      const owner = { provider: freezeActionDeclaration(structuredClone(provider)), deleted: registration.deleted.bind(registration) };
      state.deletionOwners.add(owner);
      disposers.push(() => { state.deletionOwners.delete(owner); });
    }
    const frozenProvider = freezeActionDeclaration(provider);
    for (const original of registration.definitions) {
      disposers.push(registerActionDefinition(
        state, registration, provider, adopts, original, handlers.get(actionKey(original))!,
        compile, sourceAvailability, providerLifetime.signal, workflowRefusal,
      ));
    }
    for (const original of registration.scenes ?? []) {
      disposers.push(registerSceneDefinition(
        state, provider, frozenProvider, original, sceneHandlers.get(sceneKey(original))!,
        compile, sourceAvailability,
      ));
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}

function dependencyAvailability(state: ActionServiceState, context: ActionCallContext, definition: ActionDefinition, metadata = false): ActionAvailability {
  const key = JSON.stringify([context.project_id, (definition as HostCapabilityDescriptor).action_provider?.provider_id ?? null, definition.capability_id]);
  const checking = state.checkingDependencies.get(context) ?? state.checkingDependencies.set(context, new Set<string>()).get(context)!;
  if (checking.has(key)) return unavailable("actions.dependency_cycle", "Action dependency cycle"); checking.add(key);
  try {
    for (const reference of definition.action.required_actions ?? []) {
      const resolution = resolveActionForCaller(state.registry, context, reference);
      if (resolution.kind !== "found") {
        if (resolution.kind === "ambiguous") return resolutionAvailability(resolution);
        if (providerReplaced(state.registry, context, reference, resolution)) return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.kernel.error.provider-changed" };
        return resolution.code === "actions.missing" ? unavailable("actions.dependency_missing", "Required action not registered") : resolutionAvailability(resolution);
      }
      const dependency = resolution.descriptor;
      const status = metadata ? state.registry.metadataAvailability(context, dependency) : state.registry.availability(context, dependency);
      if (!status.available) return status;
    }
    return definition.action.required_roles?.length ? roleDependencyAvailability(state.registry, context, definition.action.required_roles, metadata) : { available: true };
  } finally { checking.delete(key); }
}

async function dependencyAvailabilityAsync(
  state: ActionServiceState,
  context: ActionCallContext,
  definition: ActionDefinition,
  metadata = false,
  ancestors: ReadonlySet<string> = new Set(),
): Promise<ActionAvailability> {
  if (!definition.action.required_actions?.length && !definition.action.required_roles?.length) return { available: true };
  const key = JSON.stringify([context.project_id, (definition as HostCapabilityDescriptor).action_provider?.provider_id ?? null, definition.capability_id]);
  if (ancestors.has(key)) return unavailable("actions.dependency_cycle", "Action dependency cycle");
  const nextAncestors = new Set(ancestors).add(key);
  for (const reference of definition.action.required_actions ?? []) {
    const resolution = resolveActionForCaller(state.registry, context, reference);
    if (resolution.kind !== "found") {
      if (resolution.kind === "ambiguous") return resolutionAvailability(resolution);
      if (providerReplaced(state.registry, context, reference, resolution)) return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.kernel.error.provider-changed" };
      return resolution.code === "actions.missing" ? unavailable("actions.dependency_missing", "Required action not registered") : resolutionAvailability(resolution);
    }
    const dependency = resolution.descriptor;
    const status = await (metadata
      ? state.registry.metadataAvailabilityAsync(context, dependency, nextAncestors)
      : state.registry.availabilityAsync(context, dependency, nextAncestors));
    if (!status.available) return status;
  }
  return definition.action.required_roles?.length
    ? roleDependencyAvailabilityAsync(state.registry, context, definition.action.required_roles, metadata, nextAncestors)
    : { available: true };
}

function groupRoleCandidates(
  registry: CapabilityRegistry<ActionCallContext>,
  context: ActionCallContext,
  roles: readonly { readonly input_type: string; readonly output_type: string }[],
): Map<string, Map<number, ReturnType<typeof registry.descriptors>>> {
  // A provider fills a role when any of its actions of that shape is available; it may offer several.
  const byProvider = new Map<string, Map<number, ReturnType<typeof registry.descriptors>>>();
  for (const descriptor of registry.descriptors(d => !!d.action && (!d.action_provider?.project_id || d.action_provider.project_id === context.project_id), "offered", context.project_id)) {
    const providerId = descriptor.action_provider?.provider_id;
    if (!providerId) continue;
    roles.forEach((role, index) => {
      if (descriptor.action?.input_type === role.input_type && descriptor.action?.output_type === role.output_type) {
        const group = byProvider.get(providerId) ?? new Map();
        group.set(index, [...(group.get(index) ?? []), descriptor]);
        byProvider.set(providerId, group);
      }
    });
  }
  return byProvider;
}

/** Project the selected declarations once; only offer-based compatibility consumes a wider action directory. */
function roleDependencyAvailability(
  registry: CapabilityRegistry<ActionCallContext>,
  context: ActionCallContext,
  roles: readonly { readonly input_type: string; readonly output_type: string }[],
  metadata: boolean,
): ActionAvailability {
  const byProvider = groupRoleCandidates(registry, context, roles);
  let firstFailure: ActionAvailability | null = null;
  for (const group of byProvider.values()) {
    if (group.size < roles.length) continue;
    let providerFailure: ActionAvailability | null = null;
    for (const candidates of group.values()) {
      let roleFailure: ActionAvailability | null = null;
      const filled = candidates.some(dep => {
        const status = metadata ? registry.metadataAvailability(context, dep) : registry.availability(context, dep);
        roleFailure ??= status.available ? null : status;
        return status.available;
      });
      if (!filled) { providerFailure = roleFailure; break; }
    }
    if (!providerFailure) return { available: true };
    firstFailure ??= providerFailure;
  }
  return firstFailure ?? unavailable("actions.dependency_missing", "Required action protocol not registered");
}

async function roleDependencyAvailabilityAsync(
  registry: CapabilityRegistry<ActionCallContext>,
  context: ActionCallContext,
  roles: readonly { readonly input_type: string; readonly output_type: string }[],
  metadata: boolean,
  ancestors: ReadonlySet<string>,
): Promise<ActionAvailability> {
  const byProvider = groupRoleCandidates(registry, context, roles);
  let firstFailure: ActionAvailability | null = null;
  for (const group of byProvider.values()) {
    if (group.size < roles.length) continue;
    let providerFailure: ActionAvailability | null = null;
    for (const candidates of group.values()) {
      let roleFailure: ActionAvailability | null = null;
      let filled = false;
      for (const dep of candidates) {
        const status = await (metadata
          ? registry.metadataAvailabilityAsync(context, dep, ancestors)
          : registry.availabilityAsync(context, dep, ancestors));
        if (status.available) { filled = true; break; }
        roleFailure ??= status;
      }
      if (!filled) { providerFailure = roleFailure; break; }
    }
    if (!providerFailure) return { available: true };
    firstFailure ??= providerFailure;
  }
  return firstFailure ?? unavailable("actions.dependency_missing", "Required action protocol not registered");
}
