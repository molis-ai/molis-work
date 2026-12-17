import { ActionError, actionErrorFromAvailability, actionReachesAudience, delegationPersonEntry, isReadOnlyEffects, requireSynchronous, type ActionDefinition, type ActionProvider, type ActionCallContext, type ActionExecutionContext, type ActionReference, type ExactActionReference, type RetainedActionAuthority, SUBJECT_STATE_TYPE, type ActionSubjectCurrentState, type ActionSubjectState, type RetainedSubjectState } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { CapabilityRegistry } from "./capability-registry.js";
import { assertCurrentAuthority, effectGuard, runningHandlerContext } from "./action-settlement.js";
import { rememberInDirectoryPass } from "./directory-pass.js";

/** The original exact registration, shared by retained replies and held Agent proposals. */
export function captureActionRegistration(registry: CapabilityRegistry<ActionCallContext>, resolve: (reference: ActionReference) => HostCapabilityDescriptor | undefined,
  source: ActionReference, context: ActionCallContext, additionalPermissions: readonly string[] = []) {
  const definition = resolve(source);
  if (!definition?.action || !definition.action_provider || !visibleAction(definition as ActionDefinition, definition.action_provider, context)
    || source.provider_id && definition.action_provider.provider_id !== source.provider_id) throw new ActionError("actions.forbidden", "Cannot retain an unauthorized action", { text_key: "common.error.forbidden" });
  const reference = { capability_id: source.capability_id, provider_id: definition.action_provider.provider_id };
  const token = registry.registrationToken(definition), permissions = [...new Set([...definition.action.permissions, ...additionalPermissions])];
  const assertCurrent = () => {
    if (!token || registry.registrationToken(definition) !== token || resolve(reference) !== definition) throw new ActionError("actions.provider_changed", "Retained action registration changed before saving the reply", { text_key: "workbench.kernel.error.reply-source-changed" });
    const availability = registry.availability(context, definition);
    if (!availability.available) throw actionErrorFromAvailability(availability, { code: "actions.unavailable", reason: "Retained action unavailable" });
  };
  return { reference, definition, permissions, assertCurrent };
}

/** A retained guard checks original registrations, without extending a finished handler's effect lifetime. */
export function actionExecutionContext(context: ActionCallContext, reference: ExactActionReference, permissions: readonly string[],
  assertCurrent: () => void, effect: ((context: ActionCallContext, reference: ActionReference) => void | Promise<void>) | undefined,
  registry: CapabilityRegistry<ActionCallContext>, resolve: (reference: ActionReference) => HostCapabilityDescriptor | undefined,
  assertEnvironment?: (context: ActionCallContext, reference: ActionReference) => void, delegatingPluginId?: string): ActionExecutionContext {
  const entry = context.stage_scene_metadata?.entry;
  if (entry && (entry.capability_id !== reference.capability_id || entry.provider_id !== reference.provider_id)) {
    context = { ...context }; Reflect.deleteProperty(context, "stage_scene_metadata");
  }
  // A reference to the running action that names no provider is this registration's own, not whichever provider the directory finds first.
  const ownProvider = (source: ActionReference): ActionReference => !source.provider_id && source.capability_id === reference.capability_id
    ? { ...source, provider_id: reference.provider_id } : { ...source };
  const parent = runningHandlerContext()?.current_action;
  const retain = (references: readonly ActionReference[], background = false, additionalPermissions: readonly string[] = [], audience?: "workflow"): RetainedActionAuthority => {
    assertCurrent();
    const required = Object.freeze([...new Set(additionalPermissions)]);
    if (!required.every(permission => context.permissions.includes(permission))) throw new ActionError("actions.forbidden", "Cannot retain permissions the caller lacks", { text_key: "common.error.forbidden" });
    const inherited = background ? context.retain_background_authority?.(references, required) : undefined;
    const retainedContext = inherited ? { ...context, signal: inherited.signal, assert_authority_current: inherited.assertCurrent,
      validate_authority: () => inherited() } : context;
    // `audience` changes only how a target is seen (visibility and availability); the authority checks stay with the original caller.
    // A plugin calling as itself (`pluginPrincipalCall`) reaches each target as a new call of its own (batch 113 P 0a), pinned to that target
    // alone, as its direct call is; the call's own pin names the action it was made for, not the targets. The Host's permission service
    // still decides each, here and before every effect. Every other caller keeps its call's pin.
    const viewed = audience ? (() => {
      // Directory delegation (`audience: "workflow"`) must strip `stage_scene_metadata` before target availability (T405-FULL17-D S-43).
      const { stage_scene_metadata: _stage, ...withoutStage } = retainedContext;
      return {
        ...withoutStage,
        audience,
        ...(delegatingPluginId ? {
          delegated_by: delegatingPluginId,
          delegated_audience: retainedContext.audience,
          delegated_from_person: delegationPersonEntry(retainedContext, !parent && !retainedContext.enclosing_plugins?.length
            && retainedContext.audience === "user" && retainedContext.principal?.kind === "human" && isDirectHuman(retainedContext)),
          ...(retainedContext.delegated_by || retainedContext.enclosing_plugins?.length
            ? { enclosing_plugins: [...new Set([delegatingPluginId, ...(retainedContext.delegated_by ? [retainedContext.delegated_by] : []), ...(retainedContext.enclosing_plugins ?? [])])] }
            : {}),
        } : {}),
      };
    })()
      : pluginPrincipalCall(context) ? { ...retainedContext, allowed_actions: Object.freeze(references.map(ownProvider)) } : retainedContext;
    let snapshots: ReturnType<typeof captureActionRegistration>[];
    try {
      snapshots = references.map(source => captureActionRegistration(registry, resolve, ownProvider(source), viewed, required));
    } catch (error) {
      inherited?.dispose?.();
      throw error;
    }
    const check = () => {
        if (inherited) requireSynchronous(inherited.assertCurrent(), "Background authority check must be synchronous");
        else context.signal?.throwIfAborted();
        for (const saved of snapshots) {
          if (background) requireSynchronous(assertEnvironment?.(retainedContext, saved.reference), "Retained environment check must be synchronous");
          saved.assertCurrent();
          if (!inherited) assertCurrentAuthority(context, saved.reference, saved.permissions);
        }
    };
    const guard = async () => {
      check();
      if (inherited) await inherited();
      else for (const saved of snapshots) {
        await context.validate_authority?.(saved.reference);
        await context.validate_permissions?.(saved.permissions);
      }
      if (background) for (const saved of snapshots) await effect?.(retainedContext, saved.reference);
      check();
    };
    const signal = inherited ? inherited.signal : context.signal;
    return Object.assign(guard, {
      assertCurrent: check,
      ...(signal ? { signal } : {}),
      ...(inherited?.dispose ? { dispose: inherited.dispose } : {}),
    });
  };
  return { ...context, retain_background_authority: undefined, current_action: Object.freeze({ capability_id: reference.capability_id, provider_id: reference.provider_id }),
    ...(context.plugin_round_report ? { query_only: true as const } : {}),
    ...(parent ? { parent_action: parent } : {}),
    ...effectGuard(context, reference, permissions, assertCurrent, effect),
    retainAuthority: (references, options) => retain(references, false, [], options?.audience), retainBackgroundAuthority: additionalPermissions => retain([reference], true, additionalPermissions) };
}

/** The registrations this caller may see, for naming candidates (`resolveAction`): the same test as the directory's. */
export function callerSees(c: ActionCallContext): (descriptor: HostCapabilityDescriptor) => boolean {
  return descriptor => !!descriptor.action && !!descriptor.action_provider && visibleAction(descriptor as ActionDefinition, descriptor.action_provider, c);
}

export function visibleAction(d: ActionDefinition, provider: ActionProvider, c: ActionCallContext): boolean {
  return (!c.query_only || (d.operation === "query" && d.action.effect === "read" && d.action.execution?.cost !== "metered")) && !!c.actor_id && (!provider.project_id || provider.project_id === c.project_id)
    && actionReachesAudience(d.action, c.audience) && (pluginPrincipalCall(c) || d.action.permissions.every(p => c.permissions.includes(p)))
    && (!c.allowed_actions || allowedAction(c.allowed_actions, d, provider));
}

/**
 * Whether a plugin is calling as itself (batch 113 P 0a): the plugin audience with the plugin as principal. Whether it may call an action is
 * then the Host's one permission service's answer (`ActionService`'s `pluginPermits`, asked by the registration's availability on admission
 * and before every effect), not the permission strings it holds; a plugin sees what is offered to plugins.
 */
export function pluginPrincipalCall(c: ActionCallContext): boolean {
  return c.audience === "plugin" && c.principal?.kind === "plugin";
}

type AllowedIndexState = { first: string; provider: string; index: Map<string, { any: boolean; providers: Set<string> }> | undefined };
const frozenAllowedLists = new WeakMap<readonly ActionReference[], AllowedIndexState | null>();

/**
 * An entry without a provider names the platform's own action only (batch 113 W1-f): a system provider's identity is the only one of its
 * name in its scope (`CapabilityRegistry`), so it cannot widen to a same-named plugin action; a plugin's action is allowed only by name.
 * A directory asks many different actions of the same list, so its second distinct target builds an index.
 * Immutable (frozen) allow-lists reuse their pure membership index across passes; mutable lists scope the index to the active pass.
 */
function allowedAction(list: readonly ActionReference[], d: ActionDefinition, provider: ActionProvider): boolean {
  const key = `${d.capability_id}`, system = provider.kind === "system";
  let cached = frozenAllowedLists.get(list);
  if (cached === undefined && Object.isFrozen(list)) {
    cached = list.every(ref => Object.isFrozen(ref)) ? { first: key, provider: provider.provider_id, index: undefined } : null;
    frozenAllowedLists.set(list, cached);
  }
  const asked: AllowedIndexState = cached ?? rememberInDirectoryPass(list, allowedAction, () => ({ first: key, provider: provider.provider_id, index: undefined }));
  if (!asked.index && asked.first === key && asked.provider === provider.provider_id) {
    return list.some(ref => ref.capability_id === d.capability_id && (ref.provider_id ? ref.provider_id === provider.provider_id : system));
  }
  if (!asked.index) {
    asked.index = new Map();
    for (const ref of list) {
      const refKey = `${ref.capability_id}`;
      const entry = asked.index.get(refKey) ?? asked.index.set(refKey, { any: false, providers: new Set() }).get(refKey)!;
      if (ref.provider_id) entry.providers.add(ref.provider_id); else entry.any = true;
    }
  }
  const entry = asked.index.get(key);
  return !!entry && ((entry.any && system) || entry.providers.has(provider.provider_id));
}

/** Scene preparation and read callbacks can inspect an authorized directory without acquiring permission to execute disallowed effects. */
export function assertAllowedEffects(caller: ActionCallContext, definition: HostCapabilityDescriptor): void {
  const allowed = caller.allowed_effects;
  if (!allowed) return;
  const effect = definition.action?.effect;
  if (!effect || !allowed.includes(effect) || (isReadOnlyEffects(allowed) && definition.action?.execution?.cost === "metered")) {
    throw new ActionError("actions.forbidden", "Read-only callback attempted a write or a metered action", { text_key: "common.error.forbidden" });
  }
}

/** Stage a Host capture locally; only validated JSON and the final query check may hand it out. */
function prepareSubjectStateCapture(context: ActionExecutionContext, definition: ActionDefinition, provider: ActionProvider, input: unknown,
  resolve: (reference: ActionReference) => HostCapabilityDescriptor | undefined, active: () => boolean): {
  provideSubjectState?: ActionExecutionContext["provideSubjectState"]; accept(value: unknown): void;
} {
  const capture = context.subject_state_capture;
  if (!capture) return { accept() {} };
  const invalid = () => new ActionError("actions.subject_mismatch", "Subject state control does not match the action or subject", { text_key: "common.error.invalid" });
  const subject = { ...capture.subject }, reader = { ...capture.reader }, source = { ...capture.source };
  if (definition.operation !== "query" || definition.action.output_type !== SUBJECT_STATE_TYPE
    || !definition.action.subject_kinds.includes(subject.kind) || (input as { subject_id?: unknown } | null)?.subject_id !== subject.id) throw invalid();
  for (const ref of [reader, source]) {
    const found = resolve(ref), owner = found?.action_provider;
    if (!ref.provider_id || !found?.action || !owner || ref.provider_id !== provider.provider_id || owner.provider_id !== provider.provider_id
      || owner.plugin_id !== provider.plugin_id || owner.plugin_install_id !== provider.plugin_install_id || owner.project_id !== provider.project_id
      || !visibleAction(found as ActionDefinition, owner, context)) throw invalid();
  }
  let staged: RetainedSubjectState | undefined, supplied = false;
  const checkedCurrent = (read: () => ActionSubjectCurrentState, authority: RetainedActionAuthority): ActionSubjectCurrentState => {
    requireSynchronous(authority.assertCurrent(), "Subject authority check must be synchronous");
    const value = requireSynchronous(read(), "Subject state read must be synchronous");
    requireSynchronous(authority.assertCurrent(), "Subject authority check must be synchronous");
    const mapped = value?.execution_session;
    if (!value || value.subject?.kind !== subject.kind || value.subject.id !== subject.id || !["active", "archived", "deleted"].includes(value.state)
      || mapped !== null && (!mapped || typeof mapped.runtime_id !== "string" || !mapped.runtime_id || typeof mapped.session_id !== "string" || !mapped.session_id)) throw invalid();
    return { subject: { ...subject }, state: value.state, execution_session: mapped && { runtime_id: mapped.runtime_id, session_id: mapped.session_id } };
  };
  return {
    provideSubjectState(read) {
      if (!active() || supplied || typeof read !== "function" || !context.retainAuthority || !context.current_action) throw invalid();
      supplied = true;
      const authority = context.retainAuthority([context.current_action, reader, source]);
      staged = { authority, current: () => checkedCurrent(read, authority) };
    },
    accept(result) {
      if (!staged) return;
      const value = staged.current(), json = result as ActionSubjectState;
      if (json.subject.kind !== value.subject.kind || json.subject.id !== value.subject.id || json.state !== value.state) throw invalid();
      requireSynchronous(capture.accept(staged), "Subject state capture must be synchronous");
    },
  };
}

/** Complete this newly constructed execution context before entering its handler, then validate and hand out its result. */
export function prepareSubjectStateResult(execution: ActionExecutionContext, definition: ActionDefinition, provider: ActionProvider, input: unknown,
  registry: CapabilityRegistry<ActionCallContext>, active: () => boolean, validate: (value: unknown) => unknown, assertCurrent: () => void): (value: unknown) => unknown {
  const capture = prepareSubjectStateCapture(execution, definition, provider, input, ref => registry.descriptor(ref, execution.project_id, callerSees(execution)), active);
  Object.assign(execution, { subject_state_capture: undefined, provideSubjectState: capture.provideSubjectState });
  return value => {
    // Only the delivery is gated. A query that keeps its own receipt (memory.recall writes a use row inside its handler, under its own
    // beforeEffect and final checks) has already committed it; this check refuses to hand the value over, it does not roll that row back.
    if (definition.operation === "query") assertCurrent();
    const result = validate(value);
    capture.accept(result);
    return result;
  };
}
