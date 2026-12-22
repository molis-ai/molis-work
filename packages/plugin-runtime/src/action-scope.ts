import { AsyncLocalStorage } from "node:async_hooks";
import {
  ActionError,
  defineErrorCodes,
  isReadOnlyEffects,
  requireSynchronous,
  type ActionCallContext,
  type ActionDefinition,
  type ActionExecutionContext,
  type ActionSceneDefinition,
  type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionRevokedEvent } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  PLUGIN_PROJECTS_EXIST_LIMITS,
  PLUGIN_PROJECTS_EXIST_PERMISSION,
  type PluginContribution,
  type PluginProjectsClient,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  platformRefusal,
  type PluginActiveInstance,
  type PluginContributionSource,
} from "./lifecycle.js";

/**
 * One running instance of a Plugin: a service compares both `install_id` and `installation_generation`, so a handle an earlier activation
 * holds is not the current one's.
 */
export interface PluginInstance {
  readonly install_id: string;
  readonly installation_generation: string;
}

/** Whether a call's scope runs for this very instance: the same installation and the same generation. */
export function inPluginInstance(scope: PluginInstance | undefined, instance: PluginInstance): boolean {
  return !!scope && scope.install_id === instance.install_id && scope.installation_generation === instance.installation_generation;
}

/**
 * The action a Plugin's code is running for, as the Runtime knows it: which instance, which declaration, and the call's own
 * control (its signal and `beforeEffect`). A Plugin never passes any of this to a service; the service asks here, so a call
 * cannot be made to look like it comes from an action it does not run in.
 */
export interface PluginActionScope extends PluginInstance {
  /** The original activation object, distinct even if two restored Homes have the same stored installation identifiers. */
  readonly activation?: PluginInstance;
  readonly definition: ActionDefinition;
  /**
   * The very context the dispatcher handed this call: the Host and the kernel know a call by this object (a trusted decision's
   * reservation, the dispatch it runs in), so it is never copied here. What the call runs with is `signal`.
   */
  readonly caller: ActionExecutionContext;
  /**
   * The signal this call runs with, taken when it begins: its caller's and, for an action handler or a writable scene callback, its
   * activation's too (`pluginCallSignal`, C-09). Every service and nested call asks this one, never `caller.signal`.
   */
  readonly signal: AbortSignal | undefined;
  /** Where this call stands in the order this process began calls in (`lastBegunPluginInvocation`). */
  readonly begun: number;
  /**
   * Set once a final authority check of this call passed: its own `beforeEffect` returned, or the Host saw one right before a write
   * (`markPluginActionChecked`). From then on the call may keep a job (PG-038). Work that carries the call on shares it.
   */
  readonly checked?: { passed: boolean };
  /**
   * The action this handler runs, as the dispatcher resolved it for this very registration, with `direct_person_entry` when the call
   * entered here as the person's own (BL-803). The Host's action directory hands it to the targets of this handler's calls, one hop
   * only (`delegated_action`). Work that carries the call on (a background execution) does not carry it.
   */
  readonly source?: Readonly<ExactActionReference & { readonly direct_person_entry?: true }>;
}

interface PluginSceneScope extends PluginInstance {
  readonly activation: PluginInstance;
  readonly scene: ActionSceneDefinition;
  readonly read_only: boolean;
  readonly caller: ActionCallContext;
  /** As `PluginActionScope.signal`; a read-only callback runs with its caller's alone. */
  readonly signal: AbortSignal | undefined;
  readonly begun: number;
  /**
   * Set only when the `beforeEffect` the callback was handed returned (`pluginSceneBeforeEffect`), never by a service's own check: a
   * writable scene callback writes through a platform service only after the plugin waited for the kernel's recheck of the binding,
   * the judgment and the caller (PG-032 P4, user decision 2026-10-26). Read-only callbacks have none.
   */
  readonly effect?: { passed: boolean };
}

/**
 * A job an activation keeps (`services.background.keep`, PG-038). Its caller is the installation itself in the job's project, with the
 * job's own lifetime and checks: it names neither the call that kept the job nor that call's audience.
 */
interface PluginJobScope extends PluginInstance {
  readonly activation?: PluginInstance;
  readonly job: string;
  readonly caller: ActionCallContext;
  /** The job's own (its caller's). */
  readonly signal: AbortSignal | undefined;
  readonly begun: number;
  readonly permission_checks?: object;
}

type PluginInvocationScope = PluginActionScope | PluginSceneScope | PluginJobScope;
const running = new AsyncLocalStorage<PluginInvocationScope>();
let lastBegun = 0;

/**
 * The place of the last call begun so far: every call begun later has a greater `begun`. A background job keeps the place of the
 * action that accepted it, and a call made inside another one (a nested action, a scene its handler asks for) the place of the call
 * it is part of. A service that must refuse whatever was already under way at some moment (the library of a project being deleted)
 * takes this then and refuses every scope whose `begun` is not greater.
 */
export function lastBegunPluginInvocation(): number {
  return lastBegun;
}

const place = (begun: number | undefined) => begun ?? running.getStore()?.begun ?? ++lastBegun;

/**
 * A route an activation offers is a call of its own (BL-403), with no caller of its own for a service to ask: `currentPluginInvocation`
 * still reads it as outside every action, and only `insideOpenPluginCall` sees it. It is open until its handler settles or the
 * activation that offered it is withdrawn (`endPluginRoute`), whichever comes first.
 */
export interface PluginRouteCall {
  readonly route_id: string;
  readonly instance?: PluginInstance;
  readonly caller?: { readonly locale?: string; readonly signal?: AbortSignal; readonly beforeEffect?: () => Promise<void> };
  readonly parent?: PluginInvocationScope;
}
const routes = new AsyncLocalStorage<PluginRouteCall>();
const permissionCalls = new AsyncLocalStorage<PluginInstance>();

/** Calls whose handler has returned, thrown or settled (`pluginInvocationOpen`), and routes ended before theirs did. */
const ended = new WeakSet<object>();

/** A persisted installation can have several successive activations. This check belongs to the original object. */
export function pluginActivationOpen(activation: PluginInstance): boolean {
  return !ended.has(activation);
}

/**
 * What an activation's calls follow besides their caller's own signal (C-09): ended with the activation, so a handler still waiting when the
 * plugin is switched off, uninstalled or its Home or project closes hears it at once and its later writes are refused; and swapped for a
 * fresh one when a grant of the plugin is revoked (`abortPluginActivationCalls`), so the calls then under way end and the instance's next
 * calls are checked against its grants anew. Kept per activation object, and by plugin for the revocation.
 */
type ActivationGrant = Pick<PermissionRevokedEvent, "scopeKey" | "capability">;
const grantKey = (grant: ActivationGrant) => JSON.stringify([grant.scopeKey, grant.capability]);
const activationCalls = new WeakMap<object, { current: AbortController; grants: Map<string, AbortController>; listeners: Set<() => void> }>();
const activationPlugins = new WeakMap<object, string>();
const openActivations = new Map<string, Set<PluginInstance>>();

/** Registers a new activation of the plugin `pluginId` (its UUID): its calls follow it from now until `endPluginActivation`. */
export function beginPluginActivation(activation: PluginInstance, pluginId: string): void {
  activationCalls.set(activation, { current: new AbortController(), grants: new Map(), listeners: new Set() });
  activationPlugins.set(activation, pluginId);
  const open = openActivations.get(pluginId);
  if (open) open.add(activation); else openActivations.set(pluginId, new Set([activation]));
}

/** Subscribes to revocation or end events on `activation` so kept background jobs stop immediately without polling (`S-52` / `C-09`). */
export function onPluginActivationRevoked(activation: PluginInstance | undefined, listener: () => void): () => void {
  const calls = activation && activationCalls.get(activation);
  if (!calls) return () => {};
  calls.listeners.add(listener);
  return () => { calls.listeners.delete(listener); };
}

/** Ends the activation, and with it every call of it still under way: they hear `actions.plugin_unavailable`, the same as its background work. */
export function endPluginActivation(activation: PluginInstance): void {
  ended.add(activation);
  advanceReadCheckGeneration();
  const pluginId = activationPlugins.get(activation), open = pluginId === undefined ? undefined : openActivations.get(pluginId);
  if (open?.delete(activation) && open.size === 0) openActivations.delete(pluginId!);
  const calls = activationCalls.get(activation);
  activationCalls.delete(activation);
  // A listener that throws is reported by the event target itself and does not stop the abort or the end.
  if (calls) {
    const reason = platformRefusal(new ActionError("actions.plugin_unavailable", "The plugin instance stopped", { text_key: "common.error.plugin-unavailable" }));
    calls.current.abort(reason);
    for (const grant of calls.grants.values()) grant.abort(reason);
    for (const listener of [...calls.listeners]) try { listener(); } catch { /* Each listener isolates its own refusal. */ }
    calls.listeners.clear();
  }
}

/**
 * A grant of the plugin `pluginId` was revoked (C-09): every call its activations have under way ends with `reason`; the activations keep
 * running, and a call begun after this is checked against the grants as they now are.
 */
export function abortPluginActivationCalls(pluginId: string, reason: unknown, revoked: ActivationGrant): void {
  advanceReadCheckGeneration();
  const key = grantKey(revoked);
  for (const activation of [...openActivations.get(pluginId) ?? []]) {
    const calls = activationCalls.get(activation);
    if (!calls) continue;
    const previous = calls.current, grant = calls.grants.get(key);
    calls.current = new AbortController();
    calls.grants.delete(key);
    grant?.abort(reason);
    previous.abort(reason);
    for (const listener of [...calls.listeners]) try { listener(); } catch { /* Each listener isolates its own refusal. */ }
  }
}

/** Pending reviews follow their particular grant and activation. Running calls follow every revocation for the plugin. */
export function pluginCallSignal(activation: PluginInstance | undefined, signal: AbortSignal | undefined, grant?: ActivationGrant): AbortSignal | undefined {
  const calls = activation && activationCalls.get(activation);
  let own = calls?.current.signal;
  if (calls && grant) {
    const key = grantKey(grant);
    let controller = calls.grants.get(key);
    if (!controller) { controller = new AbortController(); calls.grants.set(key, controller); }
    own = controller.signal;
  }
  return own && signal ? AbortSignal.any([signal, own]) : own ?? signal;
}

/**
 * The context a handler of `activation` is shown: the caller with `pluginCallSignal` for its signal, and the very same object when that
 * is unchanged. Only for the handler's own view: the scope keeps the caller itself (`PluginActionScope.caller`).
 */
export function pluginCallCaller<C extends { readonly signal?: AbortSignal }>(activation: PluginInstance | undefined, caller: C): C {
  const signal = pluginCallSignal(activation, caller.signal);
  return signal === caller.signal ? caller : { ...caller, signal };
}

/** Text reads follow the innermost plugin call; an ended call still marks the boundary of an inherited page language. */
export function currentPluginTextCall() {
  const action = running.getStore(), route = routes.getStore();
  if (route && route.parent === action) {
    return pluginTextCall(route, route.instance, route.caller);
  }
  return action ? pluginTextCall(action, action.activation, action.caller) : undefined;
}

function pluginTextCall(token: object, activation: PluginInstance | undefined, caller: PluginRouteCall["caller"]) {
  const available = !caller?.signal?.aborted && (!activation || pluginActivationOpen(activation));
  const live = available && !ended.has(token);
  return { token, activation: available ? activation : undefined, available, live, locale: live ? caller?.locale : undefined };
}

/** Runs `handle` in `scope`; once what it returned settles, the call is over for whatever it left running. */
function runOpen<S extends object, T>(store: AsyncLocalStorage<S>, scope: S, handle: () => T): T {
  const end = () => { ended.add(scope); };
  let result: T;
  try { result = checkedPermissionResult(scope, store.run(scope, handle)) as T; } catch (error) { end(); throw error; }
  if (typeof (result as { then?: unknown } | null | undefined)?.then === "function") void (result as PromiseLike<unknown>).then(end, end);
  else end();
  return result;
}

/**
 * Whether the call a scope belongs to is still under way: its handler has not yet returned or settled, so whoever called it hears
 * what its code does. A timer or a listener set up during a call keeps the call's scope after the call ended (BL-411).
 */
export function pluginInvocationOpen(scope: PluginInvocationScope): boolean {
  return !ended.has(scope);
}

/** Runs a route's handler as the call `route` (`PluginRouteCall`). */
export function runInPluginRoute<T>(route: PluginRouteCall, handle: () => T): T {
  return runOpen(routes, route, handle);
}

/** Ends the call `route` before its handler settles: the activation that offered the route was withdrawn. */
export function endPluginRoute(route: PluginRouteCall): void {
  ended.add(route);
}

/**
 * Whether the calling code runs for a call still under way: an action, scene or job whose handler has not yet settled
 * (`pluginInvocationOpen`), or a route that is still open (`PluginRouteCall`), whichever instance's it is.
 */
export function insideOpenPluginCall(): boolean {
  const scope = running.getStore(), route = routes.getStore();
  return (!!scope && !ended.has(scope)) || (!!route && !ended.has(route));
}

/**
 * The `beforeEffect` a writable scene callback is given: the kernel's own, and once it returns the callback has passed the recheck
 * its scene's writes need (`pluginSceneEffectPassed`). `signal` is the one the callback runs with (`pluginCallSignal`): its caller's and
 * its activation's, so a callback whose plugin was stopped or had a grant revoked does not pass (C-09).
 */
export function pluginSceneBeforeEffect(before: () => Promise<void>, effect: { passed: boolean }, signal: AbortSignal | undefined): () => Promise<void> {
  return async () => { signal?.throwIfAborted(); await before(); signal?.throwIfAborted(); assertHeldPluginResults(effect); effect.passed = true; };
}

/** Whether the callback `scope` runs for is a scene callback whose `beforeEffect` already returned. */
export function pluginSceneEffectPassed(scope: PluginInvocationScope): boolean {
  return "scene" in scope && scope.effect?.passed === true;
}

/** Scene callbacks retain their real declaration and control, never an invented action. */
export function runInPluginScene<T>(scope: Omit<PluginSceneScope, "begun" | "signal"> & { readonly signal?: AbortSignal }, handle: () => T): T {
  return runOpen(running, { ...scope, signal: scope.signal ?? scope.caller.signal, begun: place(undefined) }, handle);
}

/** Common authority for services and nested calls, whether the caller is an action or a scene callback. */
export function currentPluginInvocation(): PluginInvocationScope | undefined {
  return running.getStore();
}

/** Only the captured Runtime context and declared callback purpose determine this narrowing. */
export function pluginInvocationReadOnly(scope: PluginInvocationScope | undefined): true | undefined {
  return scope && (scope.caller.query_only || isReadOnlyEffects(scope.caller.allowed_effects) || ("scene" in scope && scope.read_only)
    || ("definition" in scope && scope.definition.operation === "query")) ? true : undefined;
}

/**
 * Runs a Plugin's action handler inside its scope. The scope follows the handler's promises and timers, and its authority ends with
 * nothing: the call's `beforeEffect` is what says the action is over (`pluginInvocationOpen` only tells whether the handler still
 * runs). A call begun outside every other one gets the next place in the order; work that carries on an accepted call (a
 * background job) passes that call's `begun` along.
 */
export function runInPluginAction<T>(scope: Omit<PluginActionScope, "begun" | "signal"> & { readonly begun?: number; readonly signal?: AbortSignal }, handle: () => T): T {
  return runOpen(running, { ...scope, signal: scope.signal ?? scope.caller.signal, begun: place(scope.begun) }, handle);
}

/**
 * Takes the place the call about to run gets in the order, before it waits for anything: a handler that is started after an `await`
 * (`pluginActionProvider` reads the project list first) passes it to `runInPluginAction`, so the wait does not move the call past a moment
 * a service refuses everything already under way at (`lastBegunPluginInvocation`).
 */
export function reservePluginInvocationPlace(): number {
  return place(undefined);
}

/** Runs a job's work in its own scope: services ask the job's checks, never those of the call that kept it. */
export function runInPluginJob<T>(scope: Omit<PluginJobScope, "begun" | "signal"> & { readonly begun?: number }, handle: () => T): T {
  return runOpen(running, { ...scope, signal: scope.caller.signal, begun: place(scope.begun) }, handle);
}

/**
 * Runs what the Runtime does on its own behalf (starting or stopping a Plugin, delivering an event or an input change) outside
 * every action and route. Otherwise it keeps the scope of whichever call set it off: a subscriber would answer to the publisher's
 * caller, and a timer set up in a lazily started Plugin's `start` would answer to it for good.
 */
export function outsidePluginAction<T>(run: () => T): T {
  return running.exit(() => routes.exit(() => permissionCalls.exit(run)));
}

/** The action the calling code is running for, or nothing outside every action (`start`, a route, a timer set up elsewhere). */
export function currentPluginAction(): PluginActionScope | undefined {
  const scope = running.getStore();
  return scope && "definition" in scope ? scope : undefined;
}

/**
 * Asked by a service right before it writes for a Plugin: the original caller of the action that code runs for must still be
 * current, its call not cancelled and its authority not revoked or moved to another provider. The answer is synchronous, so
 * nothing runs between it and the write; what may take time was waited for before it (`awaitPluginEffect`), and the Plugin passes no
 * caller of its own. `instance` is the instance the service writes for: inside another installation's action, that action's caller
 * never asked this one to write, so the write is refused. Inside a job
 * (`runInPluginJob`) the job's own checks are asked. Outside every action and job (`start`, a route, a timer set up there) there is
 * no caller to ask, and the installation's live grants, which each service checks itself, decide alone.
 */
export function assertPluginActionCurrent(instance: PluginInstance, destination?: "private-storage"): void {
  const scope = currentPluginInvocation();
  if (!scope) return;
  const report = scope.caller.plugin_round_report;
  const reportStorage = destination === "private-storage" && report && "definition" in scope && scope.definition.operation === "command"
    && scope.definition.capability_id === report.capability_id && scope.caller.current_action?.provider_id === report.provider_id;
  if (!reportStorage && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "A read-only scene cannot write business records", { text_key: "common.error.forbidden" });
  assertCapturedPluginActionCurrent(scope, instance);
  markPluginActionChecked(scope);
}

/**
 * Waited by a service right before it writes for a Plugin, ahead of `assertPluginActionCurrent`: the running call's own `beforeEffect`,
 * which may ask what only an asynchronous check can (a remote grant, a discussion's members). Inside an action it is the action's; on a
 * page's route outside every action, the request's. A scene callback waits for its own (`pluginSceneEffectPassed`), a job's checks are
 * all synchronous, and elsewhere there is no caller to ask.
 */
export async function awaitPluginEffect(): Promise<void> {
  const scope = running.getStore(), route = routes.getStore();
  if (scope) { if ("definition" in scope) await scope.caller.beforeEffect(); }
  else if (route && !ended.has(route)) await route.caller?.beforeEffect?.();
}

/**
 * Asked by a service right before it reads for a Plugin, and again before it hands back what a read in another process returned
 * (BL-943, BCC-10): the original caller must still be current, as for a write, but a read-only call may read and the read does not count
 * as the write's check. Outside every action and job the installation's live grants, which each service checks itself, decide alone.
 */
export function assertPluginReadCurrent(instance: PluginInstance): void {
  const scope = currentPluginInvocation(), turn = currentTurn();
  // What the caller's checks look at (grants, the Home's catalog, a discussion's members) changes only from another request, which runs
  // in a task of its own: within one turn the first read's answer holds for the rest, and only the call's own signal is asked again.
  // A write still asks everything before every statement.
  const checked = scope ? readCheckedIn.get(scope) : undefined;
  if (scope && checked?.turn === turn && checked.generation === readCheckGeneration && inPluginInstance(scope, instance)) {
    scope.signal?.throwIfAborted(); return;
  }
  assertCapturedPluginActionCurrent(scope, instance, { includeHeldResults: false });
  if (scope) readCheckedIn.set(scope, { turn, generation: readCheckGeneration });
}

const readCheckedIn = new WeakMap<PluginInvocationScope, { turn: object; generation: number }>();
let turn: object | undefined;
let readCheckGeneration = 0;

/** Bumped by every writer that changes authorization, enablement, display or the catalog. A read cache keyed by (turn, generation)
 *  stops relying on which microtask queued first (BL-read-check-generation). */
export function advanceReadCheckGeneration(): void { readCheckGeneration += 1; }
export function currentReadCheckGeneration(): number { return readCheckGeneration; }

/**
 * The turn the code now running is in: the same object until the microtasks queued so far have run. Anything another request changes is
 * changed in a later turn, so a check answered in this one holds until it ends.
 */
export function currentTurn(): object {
  if (turn) return turn;
  const started = turn = {};
  queueMicrotask(() => { if (turn === started) turn = undefined; });
  return started;
}

/**
 * A nested call retains the original invocation's authority; query-only narrowing travels separately to its dispatcher. The
 * provider outcomes this call uses are checked again here too (`holdPluginResult`), before anything based on them is committed.
 */
export function assertCapturedPluginActionCurrent(
  scope: PluginInvocationScope | undefined,
  instance: PluginInstance,
  options?: { readonly includeHeldResults?: boolean },
): void {
  if (!scope) return;
  if (!inPluginInstance(scope, instance)) throw new ActionError("actions.forbidden", "The write belongs to another plugin instance", { text_key: "common.error.forbidden" });
  scope.signal?.throwIfAborted();
  requireSynchronous(scope.caller.assert_authority_current?.(), "Final authority check must be synchronous");
  scope.signal?.throwIfAborted();
  if (options?.includeHeldResults === false) assertPluginPermissionChecks(heldKey(scope));
  else assertHeldPluginResults(heldKey(scope));
}

/**
 * Each provider outcome a call uses, as the check that its provider remains current. Kept under
 * the call's `checked` record where it has one, which work that carries the call on shares, else under the scope itself.
 */
const heldResults = new WeakMap<object, Array<() => void>>();
const heldKey = (scope: object): object => {
  if ("checked" in scope && scope.checked && typeof scope.checked === "object") return scope.checked;
  if ("effect" in scope && scope.effect && typeof scope.effect === "object") return scope.effect;
  if ("permission_checks" in scope && scope.permission_checks && typeof scope.permission_checks === "object") return scope.permission_checks;
  return scope;
};
const permissionResults = new WeakMap<object, Map<string, () => void>>();

function permissionScope(instance: PluginInstance): object | undefined {
  const invocation = running.getStore(), route = routes.getStore(), call = permissionCalls.getStore();
  return inPluginInstance(invocation, instance) ? invocation : inPluginInstance(route?.instance, instance) ? route : inPluginInstance(call, instance) ? call : undefined;
}

/** A permission's producer check is captured once for this source call; later grants cannot replace it. */
export function requirePluginPermission(instance: PluginInstance, permission: string, capture: () => (() => void) | undefined): void {
  const scope = permissionScope(instance);
  // A nested action of the same instance cannot shadow the source route/SDK call's already accepted permissions.
  const route = routes.getStore(), call = permissionCalls.getStore();
  if (route && route !== scope && inPluginInstance(route.instance, instance)) assertPluginPermissionChecks(heldKey(route));
  if (call && call !== scope && inPluginInstance(call, instance)) assertPluginPermissionChecks(heldKey(call));
  if (!scope) { capture()?.(); return; }
  const key = heldKey(scope);
  assertPluginPermissionChecks(key);
  let held = permissionResults.get(key);
  const previous = held?.get(permission);
  if (previous) { previous(); return; }
  const check = capture();
  if (!check) return;
  check();
  if (!held) { held = new Map(); permissionResults.set(key, held); }
  held.set(permission, check);
  const results = heldResults.get(key);
  if (results) results.push(check); else heldResults.set(key, [check]);
}

export function assertPluginPermissionChecks(key: object): void {
  for (const check of permissionResults.get(key)?.values() ?? []) check();
}

/** The Host's original route control retains its identity and asks the active request's permission fence. */
export function assertPluginRoutePermissions(): void {
  const route = routes.getStore();
  if (route) assertPluginPermissionChecks(route);
}

/** Whether `value` is the active route call's Host-issued execution control, so ExtensionHost IPC preserves its Host identity. */
export function isActivePluginRouteControl(value: unknown): boolean {
  const route = routes.getStore();
  return !!route && route.caller !== undefined && route.caller === value;
}

function checkedPermissionResult(scope: object, result: unknown): unknown {
  const check = () => assertPluginPermissionChecks(heldKey(scope));
  if (typeof (result as { then?: unknown } | null | undefined)?.then === "function") {
    return Promise.resolve(result).then(value => { check(); return value; }, error => { check(); throw error; });
  }
  check(); return result;
}

/** An SDK consume call outside an action/scene/job/route still owns a request-local permission fence. */
export function withPluginPermissionChecks<T>(instance: PluginInstance, run: () => T): T {
  const scope = permissionScope(instance);
  if (scope) return checkedPermissionResult(scope, run()) as T;
  return runOpen(permissionCalls, { install_id: instance.install_id, installation_generation: instance.installation_generation }, run);
}

/**
 * Holds a provider's outcome for this invocation, including a pending request or an ordinary failure. Every platform write and nested
 * call (`assertCapturedPluginActionCurrent`), and the action's own `beforeEffect` returning (`pluginActionBeforeEffect`), recheck it.
 * The validator checks the producer only: calling the consumer's checks here would recurse into this same held result.
 */
export function holdPluginResult(scope: PluginInvocationScope, validate: () => void): void {
  const key = heldKey(scope), held = heldResults.get(key);
  if (held) held.push(validate); else heldResults.set(key, [validate]);
}

function assertHeldPluginResults(key: object): void {
  for (const validate of heldResults.get(key) ?? []) validate();
}

/**
 * The `beforeEffect` a plugin's action handler is given: the call's own, and once it returns, every provider outcome the call holds
 * checked again (`holdPluginResult`). Returning is one way the call passes its last authority check (`checked`). `signal` is the one
 * the call runs with (`pluginCallSignal`): a call whose plugin was stopped or had a grant revoked does not pass (C-09).
 */
export function pluginActionBeforeEffect(before: () => Promise<void>, checked: { passed: boolean }, signal: AbortSignal | undefined): () => Promise<void> {
  return async () => {
    signal?.throwIfAborted();
    await before();
    signal?.throwIfAborted();
    assertHeldPluginResults(checked);
    checked.passed = true;
  };
}

/**
 * Notes that the call passed its last authority check (`PluginActionScope.checked`). Only the Host says so, and only once something
 * went out: a service's check right before its write (`assertPluginActionCurrent`), or a command the call made (a nested action, a
 * Host capability) that returned. The check a nested call makes at its entry is not one: the kernel asks the same function there
 * and before the effect alike, so the Host notes the command's answer, not its checks.
 */
export function markPluginActionChecked(scope: PluginInvocationScope | undefined): void {
  if (scope && "checked" in scope && scope.checked) scope.checked.passed = true;
}

/** Whether this call passed a final authority check (`PluginActionScope.checked`). */
export function pluginActionChecked(scope: PluginActionScope): boolean {
  return scope.checked?.passed === true;
}

/** Inside one of this installation's own calls or kept jobs, for a pure read: no Manifest list on the calling action stands in front of it. */
export function enterPluginRead(gate: PluginInstance & { assertActive(): void; requireGrant(permission: string): void; requireRead?(permission: string): void },
  permission: string, refused: (message: string) => Error): () => void {
  const scope = currentPluginInvocation();
  if (!scope || !inPluginInstance(scope, gate) || "scene" in scope) throw refused("Read requires an action or job of this plugin");
  const current = () => { gate.assertActive(); if (gate.requireRead) gate.requireRead(permission); else gate.requireGrant(permission); assertCapturedPluginActionCurrent(scope, gate); };
  current();
  return current;
}

// ── Non-blocking IPC dispatch slots (formerly non-blocking.ts) ────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn = (...args: any[]) => any;

export interface NonBlockingCallOptions {
  /** Reject when the remote function returns a Promise/thenable, preserving sync-only contracts (e.g. `availability`). */
  readonly requireSynchronous?: boolean;
}

type NonBlockingCaller = (args: readonly unknown[], options?: NonBlockingCallOptions) => Promise<unknown>;

const NON_BLOCKING_SLOT = Symbol.for("molis.work.non-blocking-calls.v1");

function registry(): WeakMap<AnyFn, NonBlockingCaller> {
  const existing = Reflect.get(globalThis, NON_BLOCKING_SLOT) as WeakMap<AnyFn, NonBlockingCaller> | undefined;
  if (existing) return existing;
  const created = new WeakMap<AnyFn, NonBlockingCaller>();
  Object.defineProperty(globalThis, NON_BLOCKING_SLOT, { value: created, enumerable: false, writable: false, configurable: false });
  return created;
}

/** Attach a non-blocking async counterpart to a function that would otherwise block synchronously across IPC. */
export function attachNonBlockingCall<T extends AnyFn>(
  fn: T,
  callAsync: (args: Parameters<T>, options?: NonBlockingCallOptions) => Promise<Awaited<ReturnType<T>>>,
): T {
  registry().set(fn, callAsync as NonBlockingCaller);
  return fn;
}

/** Invoke `fn` via its non-blocking counterpart when present; otherwise returns `undefined`. */
export function tryNonBlockingCall<T extends AnyFn>(
  fn: T,
  args: Parameters<T>,
  options?: NonBlockingCallOptions,
): Promise<Awaited<ReturnType<T>>> | undefined {
  const callAsync = registry().get(fn);
  return callAsync ? callAsync(args, options) as Promise<Awaited<ReturnType<T>>> : undefined;
}

/** True when `fn` has an attached non-blocking counterpart. */
export function hasNonBlockingCall(fn: unknown): boolean {
  return typeof fn === "function" && registry().has(fn as AnyFn);
}

// ── Projects existence service (formerly projects.ts) ──────────────────────

const errors = defineErrorCodes("plugin", { projects_input_invalid: "invalid" });

/** What the Host answers with: which of these ids are projects of the Home right now. It is asked nothing else. */
export interface PluginProjectsPort {
  existing(ids: readonly string[], options: { readonly signal?: AbortSignal }): Promise<ReadonlySet<string>>;
}
export interface PluginProjectsGate {
  assertActive(): void;
  requireGrant(permission: string): void;
}

/**
 * `services.projects` (BL-680, S-96): whether project ids the plugin already holds still exist. Every call checks that the instance is
 * still the one running and that the permission service still lets it use `projects:exist`, before it asks and again before
 * it answers. The answer is built here from the ids that were passed in, one boolean each: what the Host's port returns beyond
 * membership of those ids never reaches the plugin.
 */
export function createPluginProjectsClient(port: PluginProjectsPort, gate: PluginProjectsGate): PluginProjectsClient {
  const permit = () => {
    gate.assertActive();
    gate.requireGrant(PLUGIN_PROJECTS_EXIST_PERMISSION);
  };
  return Object.freeze({
    async exist(ids: readonly string[], options: { readonly signal?: AbortSignal } = {}) {
      permit();
      const asked = projectIdsAsked(ids);
      options.signal?.throwIfAborted();
      const entries: [string, boolean][] = [];
      const size = PLUGIN_PROJECTS_EXIST_LIMITS.ids;
      for (let offset = 0; offset < asked.length; offset += size) {
        const page = asked.slice(offset, offset + size);
        const found = await port.existing(page, options.signal ? { signal: options.signal } : {});
        permit();
        options.signal?.throwIfAborted();
        for (const id of page) entries.push([id, found.has(id)]);
      }
      return Object.freeze(Object.fromEntries(entries));
    },
  });
}

function projectIdsAsked(ids: readonly string[]): readonly string[] {
  if (!Array.isArray(ids)) throw errors.projects_input_invalid("Expected an array of project IDs", { key: "common.error.invalid" });
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || id.length === 0 || id.includes("\0")) throw errors.projects_input_invalid("Project ID must be a nonempty string without NUL", { key: "common.error.invalid" });
    unique.add(id);
  }
  return [...unique];
}

// ── Supervisor active-instance view (formerly supervisor-instance.ts) ──────

/** A passive view of the current activation, sharing the same token used by active lifecycle admission. */
export function currentPluginInstance(input: {
  pluginId: string;
  enabled(): boolean;
  state(): { status: string; install_id: string | null } | undefined;
  tokens: Map<string, symbol>;
  contribution(installId: string, source?: (source: PluginContributionSource) => void): PluginContribution | null | undefined;
  /** Subscribes to the Supervisor's changes for this Plugin (revoked, failed, blocked, replaced); returns the unsubscribe. */
  changes(listener: () => void): () => void;
}): PluginActiveInstance | undefined {
  if (!input.enabled()) return undefined;
  const state = input.state();
  if (!state || state.status !== "running" || state.install_id === null) return undefined;
  let origin: PluginContributionSource | undefined;
  const installId = state.install_id, contribution = input.contribution(installId, source => { origin = source; });
  if (!contribution) return undefined;
  let token = input.tokens.get(input.pluginId);
  if (token === undefined) { token = Symbol(input.pluginId); input.tokens.set(input.pluginId, token); }
  const active = () => input.tokens.get(input.pluginId) === token && input.enabled()
    && input.contribution(installId) === contribution && input.state()?.status === "running";
  // Told on the Supervisor's own changes and on the end of the activation that offered it (stopped, uninstalled, replaced), never by a timer.
  const watch = (stopped: () => void) => {
    let open = true;
    const check = () => {
      if (!open || active() && (!origin || pluginActivationOpen(origin.activation))) return;
      end();
      stopped();
    };
    const stopChanges = input.changes(check), stopActivation = onPluginActivationRevoked(origin?.activation, check);
    function end(): void {
      if (!open) return;
      open = false;
      stopChanges();
      stopActivation();
    }
    return end;
  };
  return { install_id: installId, contribution, active, watch, source: () => origin && active() && pluginActivationOpen(origin.activation) ? origin : undefined };
}
