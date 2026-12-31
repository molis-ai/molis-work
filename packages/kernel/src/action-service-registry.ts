import {
  ActionError, actionErrorFromAvailability, platformActionUnavailable as unavailable, readsWithout,
  type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding,
  type ActionProvider, type ActionProviderRegistration, type ActionReference,
  type ActionSchema, type ActionMetadata,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionCrossReferences, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk/execution";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { callerSees, pluginPrincipalCall, registerActionExecution, visibleAction } from "./action-execution-context.js";
import { outsideDirectoryPass, providerReplaced, rememberInDirectoryPass, resolutionAvailability, type ActionResolution } from "./action-resolution.js";
import { createActionSchemaCompiler, freezeActionDeclaration, isActionSnapshot, snapshotActionDeclaration, type ActionValidator } from "./action-schema.js";
import { hasNonBlockingCall, tryNonBlockingCall } from "./call-scope.js";
import type { CapabilityRegistry } from "./capability-registry.js";
import { pluginPermits, projectRequired, resolveActionForCaller, SYSTEM_JUDGMENT_USE_REASON, type ActionServiceState } from "./action-service-access.js";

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
  if (registration.home_only && (registration.provider.kind !== "system" || registration.provider.project_id || registration.judgment_uses?.length)) {
    throw new ActionError("actions.provider_invalid", "Only system actions outside a project can be Home-only", { text_key: "common.error.invalid" });
  }
  const { definitions, judgment_uses } = registration;
  if (registration.provider.kind !== "system" && definitions.some(definition => definition.action.agent_session !== undefined)) {
    throw new ActionError("actions.definition_invalid", "Only system actions belong to one kind of conversation", { text_key: "common.error.invalid" });
  }
  const checked = checkedDefinitions.has(definitions);
  const problems = inspectActionDeclarations(checked ? undefined : definitions, judgment_uses);
  // A command may be replaced independently of its unchanged status or review query.
  // Only an actual registered query of this provider and scope supplies either reference.
  const readers = checked || problems.length ? [] : definitions.flatMap(definition => [
    definition.action.background_job?.status, definition.action.trusted_decision_request,
  ].flatMap(reference => {
    if (!reference || definitions.some(item => item.capability_id === reference.capability_id)) return [];
    const target = registry.descriptors(item => item.capability_id === reference.capability_id && item.operation === "query"
      && item.action?.scope === definition.action.scope && item.action_provider?.provider_id === registration.provider.provider_id
      && item.action_provider?.project_id === registration.provider.project_id)[0];
    return target?.action ? [{ ...target, action: target.action }] : [];
  }));
  if (!checked) problems.push(...inspectActionCrossReferences(readers.length ? [...definitions, ...readers] : definitions));
  if (problems.length) throw new ActionError("actions.definition_invalid", "Invalid action or judgment use declarations", { text_key: "common.error.invalid", cause: problems });
  // References resolved against other registrations have to be looked up again at each registration.
  if (!readers.length && isActionSnapshot(definitions)) checkedDefinitions.add(definitions);
  const { adopts, ...provider } = structuredClone(registration.provider);
  if (!provider.provider_id || !provider.title) throw new ActionError("actions.provider_invalid", "Action provider lacks an ID or title", { text_key: "common.error.invalid" });
  const handlers = exactBindings(registration.definitions, registration.handlers, item => item.capability_id, "Action");
  return { provider, adopts, handlers };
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

type WorkflowIrreversiblePolicy = (context: ActionCallContext, action: Pick<ActionMetadata, "effect" | "deletes">) => ActionAvailability | undefined;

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
    throw new ActionError("actions.unredeemed", `Action ${definition.capability_id} must declare owner_only`, { text_key: "common.error.unavailable" });
  }
  if (typeof handler.handle !== "function") throw new ActionError("actions.unredeemed", `Action ${definition.capability_id} lacks a handler`, { text_key: "common.error.unavailable" });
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
  const precheck = (context: ActionCallContext): ActionAvailability | null => {
    const source = sourceAvailability(context);
    if (!source.available) return source;
    if (!visibleAction(definition, provider, context)) return unavailable("actions.forbidden", "Action not visible to caller");
    if (readsWithout(context, definition.action)) return unavailable("actions.forbidden", "The caller goes without what this action reads by");
    // The originating plugin still answers for an Agent-audience call. The Host also checks every plugin in a delegated chain (C-11).
    const asks = context.principal?.kind === "plugin" || context.delegated_by !== undefined || (context.enclosing_plugins?.length ?? 0) > 0;
    if (asks && !pluginPermits(state.effects, context, definition, provider)) {
      // A kernel given no port at all (one built without a Host: tests, a bare dispatcher) cannot ask the plugins a person's, Agent's or
      // workflow's call passed through, so it refuses that call outright, as forbidden: no plugin's grant was asked (S-home-page-approval:
      // such a call is refused either way). Where the Host gave the port, every refusal is the port's answer, `actions.plugin_permission`,
      // a Host whose permission service is not there among them.
      if (!state.effects.pluginPermits && !pluginPrincipalCall(context)) return unavailable("actions.forbidden", "No permission service for the delegated action");
      return { available: false, code: "actions.plugin_permission", reason: `Plugin lacks an action grant${definition.action.permissions.length ? `; the action names ${definition.action.permissions.join(", ")}` : ""}`, text_key: "workbench.kernel.error.plugin-permission" };
    }
    const waits = workflowRefusal(context, definition.action);
    // The workflow editor needs the specific manual step, not the generic unavailable message.
    if (waits) return waits;
    if (definition.action.scope === "project" && !context.project_id) return projectRequired();
    return null;
  };
  const availability = (context: ActionCallContext): ActionAvailability => {
    const refused = precheck(context);
    if (refused) return refused;
    const own = handler.availability?.(context) ?? { available: true };
    return own.available ? dependencyAvailability(state, context, definition) : own;
  };
  const needsAsyncAvailability = hasNonBlockingCall(handler.availability)
    || (definition.action.required_actions?.length ?? 0) > 0
    || (definition.action.required_roles?.length ?? 0) > 0;
  const availabilityAsync = needsAsyncAvailability
    ? (context: ActionCallContext, ancestors?: ReadonlySet<string>): ActionAvailability | Promise<ActionAvailability> => {
      const refused = precheck(context);
      if (refused) return refused;
      const pending = handler.availability ? tryNonBlockingCall(handler.availability, [context], { requireSynchronous: true }) : undefined;
      if (pending) {
        return pending.then(own => own.available ? dependencyAvailabilityAsync(state, context, definition, ancestors) : own);
      }
      const own = handler.availability?.(context) ?? { available: true };
      return own.available ? dependencyAvailabilityAsync(state, context, definition, ancestors) : own;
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
    ...(availabilityAsync ? {
      availabilityAsync,
      recheckSync: context => outsideDirectoryPass(() => precheck(context)),
    } : {}),
    homeOnly: registration.home_only,
    synchronous: handler.execution === "sync",
  });
}

export function registerActionProvider(
  state: ActionServiceState,
  registration: ActionProviderRegistration,
  workflowRefusal: WorkflowIrreversiblePolicy,
): () => void {
  const { provider, adopts, handlers } = validateProviderRegistration(state.registry, registration);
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
    const frozenProvider = freezeActionDeclaration(provider);
    for (const original of registration.definitions) {
      disposers.push(registerActionDefinition(
        state, registration, provider, adopts, original, handlers.get(original.capability_id)!,
        compile, sourceAvailability, providerLifetime.signal, workflowRefusal,
      ));
    }
    const declared = registration.judgment_uses;
    if (declared?.length) {
      const taken = provider.kind === "system" ? undefined : declared.find(use => state.systemJudgmentUses.has(use.use_id));
      if (taken) throw new ActionError("actions.judgment_use_reserved", `${SYSTEM_JUDGMENT_USE_REASON}: ${taken.use_id}`, { text_key: "common.error.conflict" });
      const uses = { provider: frozenProvider, uses: freezeActionDeclaration(structuredClone(declared)) };
      state.judgmentUses.add(uses);
      disposers.push(() => { state.judgmentUses.delete(uses); });
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}

/** Why a required action is not there: several providers hold it, its provider changed, or it was never registered. */
function unresolvedDependency(state: ActionServiceState, context: ActionCallContext, reference: ActionReference, resolution: Exclude<ActionResolution, { kind: "found" }>): ActionAvailability {
  if (resolution.kind === "ambiguous") return resolutionAvailability(resolution);
  if (providerReplaced(state.registry, context, reference, resolution)) return { available: false, code: "actions.provider_changed", reason: "Required action provider changed", text_key: "workbench.kernel.error.provider-changed" };
  return resolution.code === "actions.missing" ? unavailable("actions.dependency_missing", "Required action not registered") : resolutionAvailability(resolution);
}

function dependencyAvailability(state: ActionServiceState, context: ActionCallContext, definition: ActionDefinition): ActionAvailability {
  const key = JSON.stringify([context.project_id, (definition as HostCapabilityDescriptor).action_provider?.provider_id ?? null, definition.capability_id]);
  const checking = state.checkingDependencies.get(context) ?? state.checkingDependencies.set(context, new Set<string>()).get(context)!;
  if (checking.has(key)) return unavailable("actions.dependency_cycle", "Action dependency cycle"); checking.add(key);
  try {
    for (const reference of definition.action.required_actions ?? []) {
      const resolution = resolveActionForCaller(state.registry, context, reference);
      if (resolution.kind !== "found") return unresolvedDependency(state, context, reference, resolution);
      const status = state.registry.availability(context, resolution.descriptor);
      if (!status.available) return status;
    }
    return definition.action.required_roles?.length ? roleDependencyAvailability(state.registry, context, definition.action.required_roles) : { available: true };
  } finally { checking.delete(key); }
}

async function dependencyAvailabilityAsync(
  state: ActionServiceState,
  context: ActionCallContext,
  definition: ActionDefinition,
  ancestors: ReadonlySet<string> = new Set(),
): Promise<ActionAvailability> {
  if (!definition.action.required_actions?.length && !definition.action.required_roles?.length) return { available: true };
  const key = JSON.stringify([context.project_id, (definition as HostCapabilityDescriptor).action_provider?.provider_id ?? null, definition.capability_id]);
  if (ancestors.has(key)) return unavailable("actions.dependency_cycle", "Action dependency cycle");
  const nextAncestors = new Set(ancestors).add(key);
  for (const reference of definition.action.required_actions ?? []) {
    const resolution = resolveActionForCaller(state.registry, context, reference);
    if (resolution.kind !== "found") return unresolvedDependency(state, context, reference, resolution);
    const status = await state.registry.availabilityAsync(context, resolution.descriptor, nextAncestors);
    if (!status.available) return status;
  }
  return definition.action.required_roles?.length
    ? roleDependencyAvailabilityAsync(state.registry, context, definition.action.required_roles, nextAncestors)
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
): ActionAvailability {
  const byProvider = groupRoleCandidates(registry, context, roles);
  let firstFailure: ActionAvailability | null = null;
  for (const group of byProvider.values()) {
    if (group.size < roles.length) continue;
    let providerFailure: ActionAvailability | null = null;
    for (const candidates of group.values()) {
      let roleFailure: ActionAvailability | null = null;
      const filled = candidates.some(dep => {
        const status = registry.availability(context, dep);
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
        const status = await registry.availabilityAsync(context, dep, ancestors);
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
