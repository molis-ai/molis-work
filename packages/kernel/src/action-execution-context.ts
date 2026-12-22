import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import {
  ActionError, READ_ONLY_EFFECTS, SUBJECT_STATE_TYPE, actionErrorFromAvailability, actionReachesAudience, actionReachesSession, delegationPersonEntry,
  isReadOnlyEffects, narrowAllowedEffects, requireSynchronous,
  type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding,
  type ActionInputAuthority, type ActionProvider, type ActionReference, type ActionSceneBinding, type ActionSceneDefinition,
  type ActionSceneExecutionContext, type ActionSceneHandlerBinding, type ActionSubjectCurrentState, type ActionSubjectState,
  type ActionUserAction, type ExactActionReference, type RetainedActionAuthority, type RetainedSubjectState,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk/execution";
import type { CapabilityRegistry } from "./capability-registry.js";
import { assertCallerProvenance, assertCurrentAuthority, effectGuard, noteOutputMismatch, runActionHandler, runningHandlerContext } from "./action-settlement.js";
import { inCheckPass, inCheckPassAsync, outsideDirectoryPass, rememberInDirectoryPass } from "./action-resolution.js";
import { attachNonBlockingCall, hasNonBlockingCall, tryNonBlockingCall } from "./call-scope.js";
import { schemaMismatch, validateActionValue, type ActionValidator } from "./action-schema.js";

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
function actionExecutionContext(context: ActionCallContext, reference: ExactActionReference, permissions: readonly string[],
  assertCurrent: () => void, effect: ((context: ActionCallContext, reference: ActionReference) => void | Promise<void>) | undefined,
  registry: CapabilityRegistry<ActionCallContext>, resolve: (reference: ActionReference) => HostCapabilityDescriptor | undefined,
  assertEnvironment?: (context: ActionCallContext, reference: ActionReference) => void, delegatingPluginId?: string,
  /**
   * The command runs under the person's protected decision to send one thing (`trusted_send`): that send is their own act, whatever card they
   * pressed. The work that goes on after it is asked `afterSend` before its effects, not the decision again, which was used up by the send.
   */
  approvesSend?: { readonly afterSend: typeof effect }): ActionExecutionContext {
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
    return capture(references, background, additionalPermissions, audience);
  };
  /** `accepted`: the authority of work this handler accepted, which reaches a target after the handler has ended. */
  const capture = (references: readonly ActionReference[], background: boolean, additionalPermissions: readonly string[], audience?: "workflow", accepted?: RetainedActionAuthority): RetainedActionAuthority => {
    const required = Object.freeze([...new Set(additionalPermissions)]);
    if (!required.every(permission => context.permissions.includes(permission))) throw new ActionError("actions.forbidden", "Cannot retain permissions the caller lacks", { text_key: "common.error.forbidden" });
    if (accepted && !accepted.forTargets) throw new ActionError("actions.forbidden", "This background authority does not reach other actions", { text_key: "common.error.forbidden" });
    const inherited = accepted ? accepted.forTargets!(references, { permissions: required }) : background ? context.retain_background_authority?.(references, required) : undefined;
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
          delegated_from_person: delegationPersonEntry(retainedContext, !background && (!!approvesSend || !parent) && !retainedContext.enclosing_plugins?.length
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
      if (background) for (const saved of snapshots) await (approvesSend ? approvesSend.afterSend : effect)?.(retainedContext, saved.reference);
      check();
    };
    const signal = inherited ? inherited.signal : context.signal;
    return Object.assign(guard, {
      assertCurrent: check,
      ...(signal ? { signal } : {}),
      ...(inherited?.dispose ? { dispose: inherited.dispose } : {}),
      ...(background ? { forTargets: (targets: readonly ActionReference[], options?: { readonly permissions?: readonly string[]; readonly audience?: "workflow" }) => {
        check();
        return capture(targets, true, options?.permissions ?? [], options?.audience, inherited);
      } } : {}),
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
    && actionReachesSession(d.action, c) && actionReachesAudience(d.action, c.audience) && (pluginPrincipalCall(c) || d.action.permissions.every(p => c.permissions.includes(p)))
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
function prepareSubjectStateResult(execution: ActionExecutionContext, definition: ActionDefinition, provider: ActionProvider, input: unknown,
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

interface Authority {
  readonly actor_id: string;
  readonly project_id: string;
  readonly entry: ActionUserAction;
  readonly action: ExactActionReference;
  readonly input: unknown;
  attachExecution?(execution: ActionExecutionContext): void;
  beforeEffect?(): Promise<void>;
  assertCurrent(): void;
}

interface DecisionDispatch {
  readonly authority: Authority;
  readonly entryHandler: object | undefined;
  used: boolean;
  submitted: boolean;
}
const pending = new AsyncLocalStorage<DecisionDispatch>();
const executing = new WeakMap<ActionExecutionContext, DecisionDispatch>();
const refused = () => new ActionError("actions.forbidden", "Original request lacks a trusted decision", { text_key: "workbench.kernel.error.approval-required" });

function freezeInput(value: unknown): unknown {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeInput(child);
  }
  return value;
}

/**
 * The Host calls this only from the protected decision service around one exact dispatch. The ordinary call context carries audit data.
 * The authority is held here, is consumed by the first matching dispatch, and is never passed to a handler or exposed to a plugin.
 */
export async function withTrustedDecision<T>(authority: Authority, dispatch: (submitted: () => boolean) => Promise<T>): Promise<T> {
  if (pending.getStore()) throw refused();
  const { entry, actor_id, project_id } = authority;
  if (!actor_id || !project_id || (entry.source !== "web" && entry.source !== "management")) throw refused();
  requireSynchronous(authority.assertCurrent(), "Decision authority check must be synchronous");
  const claim = { authority: { ...authority, action: { ...authority.action }, input: structuredClone(authority.input) },
    entryHandler: runningHandlerContext(), used: false, submitted: false };
  try { return await pending.run(claim, dispatch, () => claim.submitted); }
  finally { claim.used = true; }
}

function consumeTrustedDecision(context: ActionCallContext, originalAction: ExactActionReference, input: unknown) {
  const held = pending.getStore();
  const authority = held?.authority;
  if (!held || held.used || !authority || runningHandlerContext() !== held.entryHandler || context.host_plugin || context.delegated_by
    || context.principal.kind !== "human" || context.audience !== "user" || context.scene_binding
    || context.actor_id !== authority.actor_id || context.project_id !== authority.project_id || context.user_action !== authority.entry
    || originalAction.capability_id !== authority.action.capability_id
    || originalAction.provider_id !== authority.action.provider_id || !isDeepStrictEqual(input, authority.input)) throw refused();
  held.used = true;
  const check = () => { requireSynchronous(authority.assertCurrent(), "Decision authority check must be synchronous"); };
  check();
  return { input: freezeInput(structuredClone(authority.input)), check, beforeEffect: authority.beforeEffect,
    attach(execution: ActionExecutionContext) {
      executing.set(execution, held);
      requireSynchronous(authority.attachExecution?.(execution), "Decision attachment must be synchronous");
    } };
}

export function markTrustedDecisionSubmitted(execution: ActionExecutionContext): void {
  const current = executing.get(execution);
  if (!current || current.submitted) throw refused();
  current.submitted = true;
}

/** Only the original SQL writer's definitive refusal can clear a submission. */
export function markTrustedDecisionRolledBack(execution: ActionExecutionContext): void {
  const current = executing.get(execution);
  if (current) current.submitted = false;
}

export interface ActionExecutionEffects {
  /** Host-owned authorization over a schema-checked input, before execution and again before delivering its result. */
  inputAuthority?(context: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown): ActionInputAuthority | undefined;
  beforeEffect?(context: ActionCallContext, reference: ActionReference): void | Promise<void>;
  /** The Host's live runtime check, without yielding after the final authority check. */
  assertCurrent?(context: ActionCallContext, reference: ActionReference): void;
}

interface ExecutionRegistration {
  readonly providerSignal: AbortSignal;
  readonly registeredDefinition: ActionDefinition & { action_provider: ActionProvider };
  readonly handler: ActionHandlerBinding;
  readonly validateInput: ActionValidator;
  readonly validateOutput?: ActionValidator;
  readonly registry: CapabilityRegistry<ActionCallContext>;
  readonly resolve: (caller: ActionCallContext, reference: ActionReference) => HostCapabilityDescriptor | undefined;
  readonly availability: (caller: ActionCallContext) => ActionAvailability;
  readonly effects: ActionExecutionEffects;
}

/** A registered handler owns its call windows. Each invocation holds its own lifetime and exact authority. */
export function registerActionExecution({ registeredDefinition, providerSignal, handler, validateInput, validateOutput, registry, resolve,
  availability, effects }: ExecutionRegistration) {
  const definition = registeredDefinition;
  const provider = registeredDefinition.action_provider;
  const reference = { capability_id: definition.capability_id, provider_id: provider.provider_id };
  let callWindows: Map<string, number[]> | undefined;
  return (context: ActionCallContext, input: unknown) => {
    assertAllowedEffects(context, definition);
    context.signal?.throwIfAborted(); assertCallerProvenance(definition.action, context);
    validateActionValue(validateInput, input, "input");
    const checkInputAuthority = requireSynchronous(effects.inputAuthority?.(context, definition, provider, input), "Input authority lookup must be synchronous");
    requireSynchronous(checkInputAuthority?.assertCurrent(), "Input authority check must be synchronous");
    const checkDecision = definition.action.requires_trusted_decision ? consumeTrustedDecision(context, reference, input) : undefined;
    const policy = definition.action.execution;
    if (policy?.max_calls_per_minute) {
      callWindows ??= new Map();
      const now = Date.now();
      for (const [key, calls] of callWindows) {
        const recent = calls.filter(at => now - at < 60_000);
        if (recent.length) callWindows.set(key, recent); else callWindows.delete(key);
      }
      const key = JSON.stringify([context.actor_id, context.project_id ?? null, context.plugin_install_id ?? null]);
      const recent = callWindows.get(key) ?? [];
      if (recent.length >= policy.max_calls_per_minute) throw new ActionError("actions.rate_limited", "Action exceeded its per-minute call limit", { text_key: "common.error.rate-limited" });
      recent.push(now); callWindows.set(key, recent);
    }
    // The declared deadline ends only the caller's wait. The work goes on and what it commits after is kept: a result that arrives late is
    // still the work's, maybe paid for (decision 70, D-34). Cancelling, revoking and stopping still end it and fence its writes (C-09).
    const clock = policy?.timeout_ms === undefined ? undefined : createExecutionLifetime({ signal: context.signal,
      timeout: { milliseconds: policy.timeout_ms, reason: new ActionError("actions.timeout", "Action wait timed out while execution continued", { text_key: "workbench.kernel.error.wait-timeout", recovery: "check_result" }) } });
    // The work's own signal ends when the work settles or is cancelled, never on the clock.
    const run = clock ? createExecutionLifetime({ ...(context.signal ? { signal: context.signal } : {}) }) : undefined;
    const callerSignal = context.signal;
    const executionSignal = callerSignal ? AbortSignal.any([callerSignal, providerSignal]) : providerSignal;
    const registration = registry.registrationToken(registeredDefinition);
    let executing = true;
    const assertCurrent = () => outsideDirectoryPass(() => {
      if (!executing) throw new ActionError("actions.expired", "Action execution has ended", { text_key: "common.error.conflict" });
      context.signal?.throwIfAborted();
      checkDecision?.check();
      if (registry.registrationToken(registeredDefinition) !== registration) throw new ActionError("actions.provider_changed", "Action registration changed during execution", { text_key: "workbench.kernel.error.action-reloaded" });
      const available = availability(context);
      if (!available.available) throw actionErrorFromAvailability(available);
      requireSynchronous(effects.assertCurrent?.(context, reference), "Execution environment check must be synchronous");
      requireSynchronous(checkInputAuthority?.assertCurrent(), "Input authority check must be synchronous");
    });
    // Copy the context so a concurrent/nested invocation cannot replace this call's check.
    const beforeEffect = (caller: ActionCallContext, target: ActionReference) => effects.beforeEffect?.(caller, target);
    try {
      const execution: ActionExecutionContext = { ...actionExecutionContext(context, reference,
        definition.action.permissions, assertCurrent, checkDecision?.beforeEffect ? async (caller, target) => {
          await checkDecision.beforeEffect!(); await beforeEffect(caller, target);
        } : beforeEffect, registry, ref => resolve(context, ref), effects.assertCurrent, provider.plugin_id, checkDecision && definition.action.trusted_send ? { afterSend: beforeEffect } : undefined), ...(run ? { signal: run.signal } : {}), execution_signal: executionSignal };
      if (checkInputAuthority?.open) {
        Object.assign(execution, { account: checkInputAuthority.open(execution) });
      }
      checkDecision?.attach(execution);
      const checked = prepareSubjectStateResult(execution, definition, provider, input, registry, () => executing, value => checkedActionResult(context, validateOutput, value), () => outsideDirectoryPass(() => {
        assertCurrent();
        assertCurrentAuthority(context, reference, definition.action.permissions);
      }));
      // The call is settled by whoever dispatched it (ActionService.invoke / invokeSync), where refusals before this point are seen too.
      const result = runActionHandler(context, execution, () => executing, () => handler.handle(execution, checkDecision ? checkDecision.input : input));
      if (handler.execution === "sync") {
        try { return checked(requireSynchronous(result, "Synchronous action returned a promise")); }
        finally { executing = false; checkInputAuthority?.dispose?.(); run?.dispose(); clock?.dispose(); }
      }
      const pending = Promise.resolve(result);
      const deliver = async (value: unknown) => {
        if (definition.operation === "query" || definition.action.account) {
          assertCurrent();
          if (definition.action.scheduling === "concurrent" && !context.assert_authority_current) {
            await context.validate_authority?.(reference);
            await context.validate_permissions?.(definition.action.permissions);
          }
        }
        return checked(value);
      };
      // The call stays current until its work settles, whether or not the caller is still waiting for it.
      const settled = pending.then(deliver).finally(() => { executing = false; checkInputAuthority?.dispose?.(); run?.dispose(); });
      if (clock) void settled.catch(() => {});
      const answer = clock ? clock.wait(settled).finally(() => clock.dispose()) : settled;
      return checkInputAuthority?.rethrow ? answer.catch(checkInputAuthority.rethrow) : answer;
    } catch (error) { executing = false; checkInputAuthority?.dispose?.(); run?.dispose(); clock?.dispose(); throw error; }
  };
}

/**
 * An answer that does not fit its `output_schema` is handed over as it is — whether command or query, the work is already done and may
 * have paid for a model call (decision 70, D-34). Where it did not fit goes to the diagnostic call log (`output_mismatch`).
 */
function checkedActionResult(call: object, validateOutput: ActionValidator | undefined, value: unknown): unknown {
  if (!validateOutput || validateOutput(value)) return value;
  noteOutputMismatch(call, schemaMismatch(validateOutput));
  return value;
}

export function assertSceneHandler(definition: ActionSceneDefinition, handler: ActionSceneHandlerBinding): void {
  const key = `${definition.scene_id}@${definition.version}`;
  if ([handler.bind, handler.bindings, handler.consume].some(value => typeof value !== "function")) {
    throw new ActionError("actions.unredeemed", `Scene ${key} lacks a bindings, save or consume handler`, { text_key: "common.error.unavailable" });
  }
  if (handler.targets !== undefined && (!definition.configuration_permissions || typeof handler.targets !== "function")) throw new ActionError("actions.definition_invalid", `Scene ${key} has invalid configuration permissions or targets`, { text_key: "common.error.invalid" });
  if (handler.prepare !== undefined && typeof handler.prepare !== "function") throw new ActionError("actions.unredeemed", `Scene ${key} has a non-callable prepare handler`, { text_key: "common.error.unavailable" });
  if (handler.failed !== undefined && typeof handler.failed !== "function") throw new ActionError("actions.unredeemed", `Scene ${key} has a non-callable failed handler`, { text_key: "common.error.unavailable" });
  if (handler.prepare && !definition.event_schema) throw new ActionError("actions.definition_invalid", `Scene ${key} has a prepare handler without an event schema`, { text_key: "common.error.invalid" });
}

/** The original registration is checked without re-entering the availability callback being inspected. */
export function protectSceneReads(handler: ActionSceneHandlerBinding, registered: () => void): ActionSceneHandlerBinding {
  const read = <T>(caller: ActionCallContext, handle: (context: ActionCallContext) => T | Promise<T>): T | Promise<T> => {
    let active = true;
    // Synchronous, so one directory pass: each installation record its parts read is read once for the check.
    const check = (reference?: ActionReference, permissions?: readonly string[]) => inCheckPass(() => {
      if (!active) throw new ActionError("actions.expired", "Scene callback has ended", { text_key: "common.error.conflict" });
      caller.signal?.throwIfAborted(); registered();
      assertCurrentAuthority(caller, reference, permissions);
      caller.signal?.throwIfAborted(); registered();
    });
    const context: ActionCallContext = { ...caller, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS), retain_background_authority: undefined, assert_authority_current: check };
    try {
      check();
      const result = handle(context);
      if (result && typeof result === "object" && "then" in result) {
        return Promise.resolve(result).finally(() => { active = false; });
      }
      active = false;
      return result;
    } catch (error) { active = false; throw error; }
  };
  const bindings: ActionSceneHandlerBinding["bindings"] = caller => read(caller, context => handler.bindings(context));
  if (hasNonBlockingCall(handler.bindings)) {
    attachNonBlockingCall(bindings, ([caller]) => Promise.resolve(read(caller, context => tryNonBlockingCall(handler.bindings, [context]) ?? handler.bindings(context))));
  }
  const availability = handler.availability ? (() => {
    const sync = (caller: ActionCallContext) => inCheckPass(() => requireSynchronous(read(caller, context => handler.availability!(context)), "Scene availability must be synchronous"));
    return hasNonBlockingCall(handler.availability)
      ? attachNonBlockingCall(sync, ([caller], options) => inCheckPassAsync(() => Promise.resolve(read(caller, context => tryNonBlockingCall(handler.availability!, [context], options) ?? handler.availability!(context)))))
      : sync;
  })() : undefined;
  const configuration_availability = handler.configuration_availability ? (() => {
    const sync = (caller: ActionCallContext) => inCheckPass(() => requireSynchronous(read(caller, context => handler.configuration_availability!(context)), "Configuration availability must be synchronous"));
    return hasNonBlockingCall(handler.configuration_availability)
      ? attachNonBlockingCall(sync, ([caller], options) => inCheckPassAsync(() => Promise.resolve(read(caller, context => tryNonBlockingCall(handler.configuration_availability!, [context], options) ?? handler.configuration_availability!(context)))))
      : sync;
  })() : undefined;
  return { ...handler,
    bindings,
    ...(handler.targets ? { targets: (caller: ActionCallContext) => read(caller, context => handler.targets!(context)) } : {}),
    ...(handler.prepare ? { prepare: (caller: ActionCallContext, event: unknown) => read(caller, context => handler.prepare!(context, event)) } : {}),
    ...(availability ? { availability } : {}),
    ...(configuration_availability ? { configuration_availability } : {}),
  };
}

/** One callback's finite authority; the consumer retains its own atomic revision checks. */
interface SceneEffect {
  reference?: ActionReference; permissions: readonly string[]; assertCurrent(): void; recheck(): Promise<void>;
}
export async function runSceneEffect<T>(caller: ActionCallContext, options: SceneEffect,
  handle: (context: ActionSceneExecutionContext) => T | Promise<T>): Promise<T> {
  let active = true;
  // Guards the consumer's effects, so it reads what is current (C-09), never a directory pass's answer.
  const check = (reference?: ActionReference, permissions: readonly string[] = []) => outsideDirectoryPass(() => {
    if (!active) throw new ActionError("actions.expired", "Scene callback has ended", { text_key: "common.error.conflict" });
    if (caller.query_only || (caller.allowed_effects !== undefined && !caller.allowed_effects.includes("local_write"))) throw new ActionError("actions.forbidden", "Read-only call attempted to change a scene", { text_key: "common.error.forbidden" });
    caller.signal?.throwIfAborted(); options.assertCurrent();
    assertCurrentAuthority(caller, options.reference, options.permissions);
    if (reference || permissions.length) assertCurrentAuthority(caller, reference, permissions);
    caller.signal?.throwIfAborted(); options.assertCurrent();
  });
  const context: ActionSceneExecutionContext = { ...caller, retain_background_authority: undefined, assert_authority_current: check,
    beforeEffect: async () => {
      check();
      await options.recheck();
      check();
    } };
  try { check(); return await handle(context); }
  finally { active = false; }
}

/** Success and failure consumers receive the same finite effect authority after the judgment settles. */
export async function consumeScene(context: ActionCallContext, scene: {
  handler: ActionSceneHandlerBinding; validateInput: ActionValidator; validateResult: ActionValidator;
}, binding: ActionSceneBinding, prepared: { input: unknown; state?: unknown }, effect: SceneEffect,
  invoke: () => Promise<unknown>): Promise<unknown> {
  let result: unknown;
  try {
    validateActionValue(scene.validateInput, prepared.input, "input");
    result = await invoke();
  } catch (error) {
    // With no failure consumer there is no effect to guard: the judgment's own error is what the caller is told.
    if (!scene.handler.failed) throw error;
    await effect.recheck();
    assertCurrentAuthority(context, effect.reference, effect.permissions);
    effect.assertCurrent();
    return runSceneEffect(context, effect, caller => scene.handler.failed!(caller, prepared.input, error, { binding: structuredClone(binding), state: prepared.state }));
  }
  await effect.recheck();
  validateActionValue(scene.validateResult, result, "output");
  assertCurrentAuthority(context, effect.reference, effect.permissions);
  effect.assertCurrent();
  return runSceneEffect(context, effect, caller => scene.handler.consume(caller, prepared.input, result, { binding: structuredClone(binding), state: prepared.state }));
}
