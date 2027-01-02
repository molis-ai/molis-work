import { documentProviderNames, resolveActionLibraryWords, type ActionLocaleReaders } from "./action-words.js";
import { artifactReadCallers } from "./plugin-callers.js";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { ActionError, delegationPersonEntry, requireSynchronous, wasSetOffByItself, withControlChecks, withPluginWork, type ActionView, type ActionCallContext, type ActionClient, type ActionReference, type ExactActionReference, type RetainedActionAuthority, serviceOutcomeUnknown } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginExecutionControl, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput, callerAskedPerson, pluginPrincipalCall } from "@molis-ai/molis-work-kernel";
import { assertCapturedPluginActionCurrent, currentPluginAction, inPluginInstance, enclosingPluginsOf, forModelOf, pluginInvocationOpen } from "@molis-ai/molis-work-plugin-runtime";
import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { checkedReference, pluginActionProvider, pluginActionView } from "./plugin-action-query.js";
import { ACTIONS_DELEGATE_PERMISSION, setOffByPluginPage } from "./plugin-callers.js";
import { approvedSend } from "./project-review-commands.js";

type DelegatingScope = NonNullable<ReturnType<typeof currentPluginAction>>;

/** Whether `scope` can share an in-flight delegated command with another concurrent call of the same command and principal. */
function canShareScope(scope: DelegatingScope): boolean {
  const caller = scope.caller;
  // Work an action accepted for the background stands on its own call only: another run of the same step never keeps it going, or takes its place.
  return scope.source !== undefined && scope.definition.operation === "command"
    && scope.definition.action.scheduling === "concurrent"
    && !scope.definition.action.requires_trusted_decision
    && !caller.reviewed_account
    && !caller.selected_files
    && !caller.original_file
    && !caller.original_input
    && !caller.plugin_round_report
    && !caller.account_visible;
}

/**
 * Strict identity and trust-envelope equality between two Host-issued scopes so a co-sponsoring scope can never
 * inherit broader permissions, a different actor/principal, a trusted UI entry (`setOffByPluginPage`), or a direct-person flag (S-15 / S-43).
 */
function sameDelegationPrincipal(a: DelegatingScope, b: DelegatingScope, pluginUuid: string): boolean {
  if (!canShareScope(a) || !canShareScope(b)) return false;
  const ca = a.caller, cb = b.caller;
  if (ca.project_id !== cb.project_id || ca.actor_id !== cb.actor_id || ca.audience !== cb.audience) return false;
  if (!isDeepStrictEqual(ca.principal, cb.principal)) return false;
  if (ca.plugin_install_id !== cb.plugin_install_id || ca.host_plugin?.plugin_id !== cb.host_plugin?.plugin_id) return false;
  if (Boolean(ca.query_only) !== Boolean(cb.query_only)) return false;
  if (Boolean(ca.user_action) !== Boolean(cb.user_action)) return false;
  if (ca.user_action?.source !== cb.user_action?.source
    || ca.user_action?.whole_confirmation_prompted !== cb.user_action?.whole_confirmation_prompted
    || ca.user_action?.prompted_subject_id !== cb.user_action?.prompted_subject_id) return false;
  // Another conversation's call works on other things (`context_reader`, S-plugin-context): its answer is not this one's.
  if (ca.runtime_session_id !== cb.runtime_session_id || Boolean(ca.runtime_session_missing) !== Boolean(cb.runtime_session_missing)) return false;
  if (setOffByPluginPage(ca) !== setOffByPluginPage(cb)) return false;
  if (!isDeepStrictEqual(ca.acting_for, cb.acting_for)) return false;
  if (!isDeepStrictEqual(ca.judgment_use, cb.judgment_use)) return false;
  if (!isDeepStrictEqual(ca.allowed_effects, cb.allowed_effects)) return false;
  if (delegationPersonEntry(ca, a.source?.direct_person_entry === true) !== delegationPersonEntry(cb, b.source?.direct_person_entry === true)) return false;
  if (callerAskedPerson(ca) !== callerAskedPerson(cb) || wasSetOffByItself(ca.pieces_of_work) !== wasSetOffByItself(cb.pieces_of_work)) return false;
  if (!isDeepStrictEqual(enclosingPluginsOf(ca, pluginUuid), enclosingPluginsOf(cb, pluginUuid))) return false;
  if (!isDeepStrictEqual(ca.answers_plugins, cb.answers_plugins) || !isDeepStrictEqual(ca.reads_without, cb.reads_without) || ca.person_only !== cb.person_only) return false;
  if (!ca.permissions.every(permission => cb.permissions.includes(permission))) return false;
  if (cb.allowed_actions !== undefined && !isDeepStrictEqual(ca.allowed_actions, cb.allowed_actions)) return false;
  return true;
}

function delegationKey(scope: DelegatingScope, pinned: ExactActionReference): string {
  return JSON.stringify([scope.definition.capability_id, scope.caller.project_id ?? null, pinned.capability_id, pinned.provider_id]);
}

function defaultAbortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

export const declaresActionDelegation = (manifest: PluginManifest): boolean => manifest.permissions.some(item => item.permission === ACTIONS_DELEGATE_PERMISSION);

type DirectoryOptions = {
  client: ActionClient;
  projectReaders?: ActionLocaleReaders;
  project_id?: string;
  assertActive(): void;
  pluginCaller: HostPluginCaller;
  /** Keeps another plugin of this partition running until released, starting it when it is asleep. */
  startPeer?(pluginId: string): Promise<{ release(): void } | undefined>;
};

type DelegationParticipant = {
  readonly scope: DelegatingScope;
  readonly delegating: <T>(fn: () => T) => T;
  retained?: RetainedActionAuthority;
  readonly source: () => void;
  readonly check: () => Promise<void>;
  readonly onAbort: () => void;
};

type ActiveInvocation = {
  key?: string;
  readonly leaderScope: DelegatingScope;
  readonly request: unknown;
  readonly sharedController: AbortController;
  readonly participants: Set<DelegationParticipant>;
  leader?: DelegationParticipant;
  settled: boolean;
  active: boolean;
  join(scope: DelegatingScope, delegating: <T>(fn: () => T) => T, retained?: RetainedActionAuthority): DelegationParticipant;
  detach(participant: DelegationParticipant): void;
  pruneAndAbortIfEmpty(reason: unknown): void;
};

type PendingCheck = {
  readonly key: string;
  readonly scope: DelegatingScope;
  readonly delegating: <T>(fn: () => T) => T;
  readonly pinned: ExactActionReference;
  readonly request: unknown;
  readonly retain: { readonly audience: "workflow" } | undefined;
  readonly onAbort: () => void;
};

interface DelegationPool {
  readonly activeInvokes: Map<string, Set<ActiveInvocation>>;
  readonly pendingChecks: Map<string, Set<PendingCheck>>;
  readonly pendingByScope: WeakMap<DelegatingScope, PendingCheck>;
  /**
   * 1-to-1 peer sponsorship conservation: a scope co-sponsors at most one other caller's active shared invocation at a time
   * (via `check()` / `register()`), while still allowing a single scope to run multiple of its own concurrent `invoke()` calls
   * (e.g. `Promise.all(entries.map(fetched))` in `inbox.evaluateJudgment`).
   */
  readonly peerSponsored: WeakMap<DelegatingScope, { readonly invocation: ActiveInvocation; readonly participant: DelegationParticipant }>;
}

function buildDelegatedBase(scope: DelegatingScope, manifest: PluginManifest, pluginCaller: HostPluginCaller) {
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
  const inherited = callFieldsFor<ActionCallContext>(pluginPrincipalCall(original) ? unpinned : rawInherited, "nested");
  const base: ActionCallContext = {
    ...inherited,
    ...artifactReadCallers(original, pluginCaller),
    ...(plugin ? { plugin_install_id, host_plugin } : { audience: "workflow" as const }),
    locale: activeLocale() ?? undefined,
    // Who handed the call on is asked about what the target names (C-11, 统筹 12-05 security review), and so are the plugins the original
    // call came through, an earlier delegating plugin among them.
    delegated_by: manifest.plugin_uuid,
    ...enclosingPluginsOf(original, manifest.plugin_uuid),
    ...forModelOf(original),
    delegated_audience: original.audience,
    delegated_from_person: delegationPersonEntry(original, scope.source?.direct_person_entry === true),
    ...(callerAskedPerson(original) && !wasSetOffByItself(original.pieces_of_work) ? { delegated_asks_person: true as const } : {}),
    ...(scope.source ? { delegated_action: scope.source } : {}),
  };
  return { original, inherited, base, retain: plugin ? undefined : ({ audience: "workflow" as const }) };
}

function buildDirectDelegate(context: PluginStartContext, manifest: PluginManifest, options: DirectoryOptions, grant: () => void, scope: DelegatingScope) {
  const { original, inherited, base, retain } = buildDelegatedBase(scope, manifest, options.pluginCaller);
  const source = () => { grant(); assertCapturedPluginActionCurrent(scope, context); };
  const check = async () => { source(); await original.beforeEffect(); source(); };
  const checks: ActionCallContext = {
    ...inherited,
    ...artifactReadCallers(original, options.pluginCaller),
    validate_authority: async target => { await original.validate_authority?.(target); source(); },
    assert_authority_current: original.assert_authority_current,
  };
  const caller: ActionCallContext = {
    ...base,
    ...(scope.signal ? { signal: scope.signal } : {}),
    ...withControlChecks(checks, { beforeEffect: check, assert_authority_current: source }),
    validate_permissions: async permissions => { source(); await original.validate_permissions?.(permissions); source(); },
  };
  return { caller, source, retain };
}

function removeActiveInvoke(pool: DelegationPool, invocation: ActiveInvocation): void {
  if (!invocation.active || !invocation.key) return;
  invocation.active = false;
  const bucket = pool.activeInvokes.get(invocation.key);
  if (!bucket) return;
  bucket.delete(invocation);
  if (bucket.size === 0) pool.activeInvokes.delete(invocation.key);
}

function removePendingCheck(pool: DelegationPool, entry: PendingCheck): void {
  entry.scope.signal?.removeEventListener("abort", entry.onAbort);
  if (pool.pendingByScope.get(entry.scope) === entry) pool.pendingByScope.delete(entry.scope);
  const bucket = pool.pendingChecks.get(entry.key);
  if (!bucket) return;
  bucket.delete(entry);
  if (bucket.size === 0) pool.pendingChecks.delete(entry.key);
}

function prunePendingChecks(pool: DelegationPool): void {
  for (const bucket of [...pool.pendingChecks.values()]) {
    for (const entry of [...bucket]) {
      if (!pluginInvocationOpen(entry.scope) || entry.scope.signal?.aborted || pool.peerSponsored.has(entry.scope)) {
        removePendingCheck(pool, entry);
      }
    }
  }
}

function rememberPendingCheck(pool: DelegationPool, key: string, info: Omit<PendingCheck, "key" | "onAbort">): void {
  const existing = pool.pendingByScope.get(info.scope);
  if (existing) removePendingCheck(pool, existing);
  prunePendingChecks(pool);
  const entry: PendingCheck = { ...info, key, onAbort: () => removePendingCheck(pool, entry) };
  let bucket = pool.pendingChecks.get(key);
  if (!bucket) { bucket = new Set(); pool.pendingChecks.set(key, bucket); }
  bucket.add(entry);
  pool.pendingByScope.set(info.scope, entry);
  info.scope.signal?.addEventListener("abort", entry.onAbort, { once: true });
}

function findMatchingActiveInvocation(pool: DelegationPool, pluginUuid: string, key: string, scope: DelegatingScope, request: unknown): ActiveInvocation | undefined {
  const bucket = pool.activeInvokes.get(key);
  if (!bucket) return undefined;
  for (const candidate of [...bucket]) {
    if (candidate.settled || candidate.sharedController.signal.aborted) { removeActiveInvoke(pool, candidate); continue; }
    if (isDeepStrictEqual(candidate.request, request) && sameDelegationPrincipal(candidate.leaderScope, scope, pluginUuid)) return candidate;
  }
  return undefined;
}

function participantLiveSync(participant: DelegationParticipant): boolean {
  if (participant.scope.signal?.aborted || !pluginInvocationOpen(participant.scope)) return false;
  try { participant.source(); participant.retained?.assertCurrent(); return true; } catch { return false; }
}

function createActiveInvocation(pool: DelegationPool, context: PluginStartContext, grant: () => void, scope: DelegatingScope, request: unknown): { invocation: ActiveInvocation; leader: DelegationParticipant } {
  const sharedController = new AbortController();
  const participants = new Set<DelegationParticipant>();
  const invocation: ActiveInvocation = {
    leaderScope: scope,
    request,
    sharedController,
    participants,
    settled: false,
    active: false,
    detach(participant) {
      if (!participants.delete(participant)) return;
      participant.scope.signal?.removeEventListener("abort", participant.onAbort);
      participant.retained?.dispose?.();
      if (pool.peerSponsored.get(participant.scope)?.participant === participant) pool.peerSponsored.delete(participant.scope);
    },
    pruneAndAbortIfEmpty(reason) {
      for (const participant of [...participants]) if (!participantLiveSync(participant)) invocation.detach(participant);
      if (participants.size === 0 && !invocation.settled) {
        removeActiveInvoke(pool, invocation);
        if (!sharedController.signal.aborted) sharedController.abort(reason);
      }
    },
    join(memberScope, delegating, retained) {
      const memberOriginal = memberScope.caller;
      const memberSource = () => {
        grant();
        if (!pluginInvocationOpen(memberScope)) throw new ActionError("actions.expired", "The originating call expired before the effect", { text_key: "common.error.conflict" });
        assertCapturedPluginActionCurrent(memberScope, context);
      };
      const participant: DelegationParticipant = {
        scope: memberScope,
        delegating,
        retained,
        source: memberSource,
        check: async () => { memberSource(); await memberOriginal.beforeEffect(); memberSource(); },
        onAbort: () => {
          invocation.detach(participant);
          invocation.pruneAndAbortIfEmpty(memberScope.signal?.reason ?? defaultAbortError());
        },
      };
      participants.add(participant);
      if (memberScope !== scope) pool.peerSponsored.set(memberScope, { invocation, participant });
      if (memberScope.signal?.aborted) participant.onAbort();
      else memberScope.signal?.addEventListener("abort", participant.onAbort, { once: true });
      return participant;
    },
  };
  const leader = invocation.join(scope, AsyncLocalStorage.snapshot());
  invocation.leader = leader;
  return { invocation, leader };
}

function buildSharedInvocationRunners(pool: DelegationPool, invocation: ActiveInvocation, leader: DelegationParticipant) {
  const { participants, sharedController } = invocation;
  const abortIfEmpty = (lastError: unknown) => {
    if (participants.size === 0 && !invocation.settled) {
      removeActiveInvoke(pool, invocation);
      if (!sharedController.signal.aborted) sharedController.abort(lastError ?? defaultAbortError());
    }
  };
  const requireLiveSync = <T>(test: (participant: DelegationParticipant) => T, pruneOnError: boolean) => {
    let lastError: unknown;
    for (const participant of [...participants]) {
      try { return { participant, value: test(participant) }; } catch (error) {
        lastError = error;
        if (pruneOnError || participant.scope.signal?.aborted || !pluginInvocationOpen(participant.scope)) invocation.detach(participant);
      }
    }
    abortIfEmpty(lastError);
    if (lastError !== undefined) throw lastError;
    const value = test(leader);
    sharedController.signal.throwIfAborted();
    return { participant: leader, value };
  };
  const requireLiveAsync = async <T>(test: (participant: DelegationParticipant) => Promise<T>, pruneOnError: boolean) => {
    let lastError: unknown;
    for (const participant of [...participants]) {
      try { return { participant, value: await test(participant) }; } catch (error) {
        lastError = error;
        if (pruneOnError || participant.scope.signal?.aborted || !pluginInvocationOpen(participant.scope)) invocation.detach(participant);
      }
    }
    abortIfEmpty(lastError);
    if (lastError !== undefined) throw lastError;
    const value = await test(leader);
    sharedController.signal.throwIfAborted();
    return { participant: leader, value };
  };
  return { requireLiveSync, requireLiveAsync };
}

function registerSharedInvocation(pool: DelegationPool, context: PluginStartContext, pluginUuid: string, invocation: ActiveInvocation, scope: DelegatingScope, request: unknown, pinned: ExactActionReference): void {
  if (!canShareScope(scope) || invocation.settled || invocation.sharedController.signal.aborted) return;
  const key = delegationKey(scope, pinned);
  invocation.key = key;
  invocation.active = true;
  let bucket = pool.activeInvokes.get(key);
  if (!bucket) { bucket = new Set(); pool.activeInvokes.set(key, bucket); }
  bucket.add(invocation);
  prunePendingChecks(pool);
  const queued = pool.pendingChecks.get(key);
  if (!queued) return;
  for (const pending of [...queued]) {
    if (pending.scope === scope || pool.peerSponsored.has(pending.scope) || !pluginInvocationOpen(pending.scope) || pending.scope.signal?.aborted) continue;
    if (!isDeepStrictEqual(pending.request, request) || !sameDelegationPrincipal(scope, pending.scope, pluginUuid)) continue;
    removePendingCheck(pool, pending);
    try {
      assertCapturedPluginActionCurrent(pending.scope, context);
      const peerRetained = pending.scope.caller.retainAuthority!([pinned], pending.retain);
      peerRetained.assertCurrent();
      if (!invocation.settled && !invocation.sharedController.signal.aborted && pluginInvocationOpen(pending.scope) && !pending.scope.signal?.aborted) {
        invocation.join(pending.scope, pending.delegating, peerRetained);
      }
    } catch { /* Stale or revoked pending check cannot join and never affects the leader's own invoke. */ }
  }
}

/**
 * Builds a Host-verified invocation whose signal and authority checks follow the live set of genuine `PluginActionScope`
 * participants for the same concurrent command, target, input, and principal (S-inflight-dedupe / C-09 / S-43).
 */
function createSharedInvocation(pool: DelegationPool, context: PluginStartContext, manifest: PluginManifest, options: DirectoryOptions, grant: () => void, scope: DelegatingScope, request: unknown, control?: PluginExecutionControl) {
  const { original, inherited, base, retain } = buildDelegatedBase(scope, manifest, options.pluginCaller);
  const { invocation, leader } = createActiveInvocation(pool, context, grant, scope, request);
  const { requireLiveSync, requireLiveAsync } = buildSharedInvocationRunners(pool, invocation, leader);
  const source = () => requireLiveSync(participant => { participant.source(); participant.retained?.assertCurrent(); }, true).participant;
  const check = async () => (await requireLiveAsync(async participant => {
    await participant.check();
    if (participant.retained) { await participant.retained(); participant.retained.assertCurrent(); participant.source(); }
  }, true)).participant;
  const verifyPostAwait = async () => {
    await requireLiveAsync(async participant => {
      await participant.retained!();
      await participant.check();
      participant.retained!.assertCurrent();
      participant.source();
    }, true);
  };
  const signal = control?.signal ? AbortSignal.any([invocation.sharedController.signal, control.signal]) : invocation.sharedController.signal;
  const fence = {
    beforeEffect: async () => {
      const active = await check();
      if (control) await active.delegating(() => control.beforeEffect());
    },
    assert_authority_current: () => {
      const active = source();
      requireSynchronous(control?.assert_authority_current ? active.delegating(() => control.assert_authority_current!()) : undefined);
    },
  };
  const checks: ActionCallContext = {
    ...inherited,
    ...artifactReadCallers(original, options.pluginCaller),
    validate_authority: async target => {
      await requireLiveAsync(async participant => { await participant.scope.caller.validate_authority?.(target); participant.source(); }, false);
    },
    assert_authority_current: (target, requiredPermissions) => {
      requireLiveSync(participant => {
        participant.source();
        requireSynchronous(participant.scope.caller.assert_authority_current?.(target, requiredPermissions));
      }, false);
    },
  };
  const caller: ActionCallContext = {
    ...base,
    signal,
    ...(control?.query_only ? { query_only: true as const } : {}),
    ...(control?.work ? { pieces_of_work: withPluginWork(original.pieces_of_work, manifest.plugin_uuid, control.work) } : {}),
    ...withControlChecks(checks, fence),
    validate_permissions: async permissions => {
      await requireLiveAsync(async participant => {
        participant.source();
        await participant.scope.caller.validate_permissions?.(permissions);
        participant.source();
      }, false);
    },
  };
  return {
    invocation, leader, caller, check, source, verifyPostAwait, retain,
    register: (pinned: ExactActionReference) => registerSharedInvocation(pool, context, manifest.plugin_uuid, invocation, scope, request, pinned),
    finish: () => {
      invocation.settled = true;
      removeActiveInvoke(pool, invocation);
      for (const participant of [...invocation.participants]) invocation.detach(participant);
    },
  };
}

/**
 * `services.actions.directory` (S-43): the Host's action directory, reached from inside this plugin's own running action as the action's
 * original caller under the workflow audience. The kernel checks the original caller and the live permissions of its intermediary
 * plugins. A direct person entry carries its proof from the running scope.
 * What this adds on top: the installation's `actions:delegate` grant on every call and again after every await, the action's own cancellation
 * and lifetime, and the plugin's `plugin_id` in `delegated_by` so the call log shows both parties. Nothing here works outside a running action, or
 * the background execution one accepted (`services.background.start`): there every target is asked of the entry that accepted it, the call carries no
 * proof that the person pressed anything, and it ends with the execution, a cancel or a withdrawn grant.
 *
 * An original caller that is itself another plugin (audience `plugin`, its own grants) is not widened to the workflow audience (user decision
 * 2026-10-26, option A): the nested call stays that plugin's own call, with its audience, grants and installation identity, and is decided by
 * the Host's permission service as that plugin's new call of the target (batch 113 P 0a). The delegating plugin's own check narrows that decision.
 */
export function pluginActionDirectory(context: PluginStartContext, manifest: PluginManifest, options: DirectoryOptions): PluginActionDirectory {
  const grant = () => { options.assertActive(); context.requireGrant(ACTIONS_DELEGATE_PERMISSION); };
  const pool: DelegationPool = { activeInvokes: new Map(), pendingChecks: new Map(), pendingByScope: new WeakMap(), peerSponsored: new WeakMap() };
  /** The running action of this installation whose caller the call is made for; the grant first, so a revoked grant is said as one. */
  const originOf = () => {
    grant();
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, context) || !scope.caller.retainAuthority) throw new ActionError("actions.forbidden", "Plugin directory access requires an active call from this instance", { text_key: "common.error.forbidden" });
    if (options.project_id !== undefined && scope.caller.project_id !== options.project_id) throw new ActionError("actions.scope_mismatch", "Call project does not match the plugin instance", { text_key: "common.error.forbidden" });
    return scope;
  };
  const delegate = (scope: DelegatingScope) => buildDirectDelegate(context, manifest, options, grant, scope);
  /**
   * Work the person let run with nobody there comes to plugins that are asleep: the ones its grant names, enabled in this partition, are started for
   * the call and kept up until it answered (S-partition-wake-scope). Any other caller's targets are up already, or are not reached.
   */
  const awake = async <T>(scope: DelegatingScope, references: readonly ActionReference[] | undefined, run: () => T | Promise<T>): Promise<T> => {
    const { principal, allowed_actions = [] } = scope.caller;
    if (principal?.kind !== "workflow" || !options.startPeer) return run();
    const named = allowed_actions.filter(allowed => !references || references.some(asked => asked.capability_id === allowed.capability_id && (!asked.provider_id || asked.provider_id === allowed.provider_id)));
    const owners = [...new Set(named.flatMap(({ provider_id }) => provider_id && isPluginUuid(provider_id) && provider_id !== manifest.plugin_uuid ? [provider_id] : []))];
    const held: ({ release(): void } | undefined)[] = [];
    try {
      // One that cannot be started is not there: its own step says so, and the others go on.
      for (const owner of owners) held.push(await options.startPeer(owner).catch(() => undefined));
      grant();
      return await run();
    } finally { for (const lease of held) lease?.release(); }
  };
  // Project only the person-facing directory: its titles, and the names of an action's blanks and of a search source's object kinds. The checked target, what a schema asks for, model
  // descriptions and provider ids stay intact.
  const present = (views: readonly ActionView[], caller: ActionCallContext) => {
    if (caller.delegated_audience !== "user") return views;
    const words = resolveActionLibraryWords(views, { projectReaders: options.projectReaders, locale: caller.locale, fields: true });
    return views.map(view => ({ ...view,
      provider: { ...view.provider, title: words.providers.get(view) ?? view.provider.title },
      action: { ...view.action, title: words.titles.get(view) ?? view.action.title, description: words.descriptions.get(view) ?? view.action.description, ...words.fields.get(view),
        ...(words.sources.has(view) ? { search_source: words.sources.get(view) } : {}),
        ...(words.resultViews.has(view) ? { result_view: words.resultViews.get(view) } : {}) },
    }));
  };
  return {
    discover: async (of, display) => {
      const scope = originOf(), { caller, source } = delegate(scope);
      source();
      const views = await awake(scope, undefined, () => options.client.discover(caller));
      source();
      const selected = of ? views.filter(view => view.provider.plugin_id === of.plugin_id) : views;
      const listed = present(selected, caller);
      if (display?.provider_titles !== "all-locales") return listed;
      // Keep the declared action and model-facing title intact. These names belong only to the document being saved.
      const names = documentProviderNames(selected, options.projectReaders);
      return listed.map(view => {
        const labels = names.get(view.provider.provider_id);
        return labels ? { ...view, provider: { ...view.provider, title_locales: labels } } : view;
      });
    },
    discoverOne: async (reference: ActionReference) => {
      const ref = checkedReference(reference), scope = originOf(), { caller, source } = delegate(scope);
      source();
      const view = await awake(scope, [ref], () => options.client.discoverOne(caller, ref));
      source();
      return view && present([view], caller)[0];
    },
    invoke: async <Output>(reference: ActionReference, input: unknown, control?: PluginExecutionControl) => {
      const ref = checkedReference(reference), scope = originOf(), original = scope.caller;
      const existingPending = pool.pendingByScope.get(scope);
      if (existingPending) removePendingCheck(pool, existingPending);
      const owned = pool.peerSponsored.get(scope);
      if (owned) { owned.invocation.detach(owned.participant); owned.invocation.pruneAndAbortIfEmpty(scope.signal?.reason ?? defaultAbortError()); }
      return awake(scope, [ref], async () => {
      const shared = createSharedInvocation(pool, context, manifest, options, grant, scope, input, control);
      try {
        await shared.check();
        const pinned = { ...ref, provider_id: await pluginActionProvider(options.client, shared.caller, ref) };
        await shared.check();
        // The guard admits the target as the nested call sees it, the audience it is called under: workflow, not narrowed to the original
        // caller's own audience (user decision 2026-10-20); a plugin's own call keeps the plugin audience it is called under (2026-10-26) and is
        // a new call of that plugin's to this target (113 P 0a). A target reloaded or made unavailable during the call still keeps its
        // result from the plugin.
        const retained = original.retainAuthority!([pinned], shared.retain);
        shared.leader.retained = retained;
        await retained(); shared.source();
        shared.register(pinned);
        // The one send the person's protected decision approved carries the Host's proof of it, and is their own act; every other call carries neither.
        const effect = scope.definition.action.trusted_send ? (await options.client.discoverOne(shared.caller, pinned))?.action.effect : undefined;
        await shared.check();
        const reviewed_account = effect && approvedSend(scope, { reference: pinned, effect }, input);
        // It names this installation, whose own account the person may have picked for it (C-09): the card offered that one.
        const result = await options.client.invoke(reviewed_account ? { ...shared.caller, reviewed_account, delegated_from_person: true, plugin_install_id: context.install_id } : shared.caller, pinned, input);
        try { await shared.verifyPostAwait(); }
        // An approved send that was answered has gone out, whatever changed about its caller or its target meanwhile (C-08).
        catch (cause) { throw reviewed_account ? serviceOutcomeUnknown() : cause; }
        return result as Output;
      } finally { shared.finish(); }
      });
    },
    // The target `invoke` would pin, reached the same way, the original caller's own checks of that target that dispatch asks (a client's
    // withdrawn grant, an action switched off for an assistant), and the input schema check dispatch makes; nothing runs, nothing is logged
    // and no guard is kept, so a plugin can refuse a bad input before it records an attempt.
    check: async (reference: ActionReference, input: unknown) => {
      const ref = checkedReference(reference), scope = originOf(), original = scope.caller, { caller, source, retain } = delegate(scope);
      source();
      const view = await awake(scope, [ref], () => pluginActionView(options.client, caller, ref)), pinned = { ...ref, provider_id: view.provider.provider_id };
      source();
      await original.validate_authority?.(pinned);
      requireSynchronous(caller.assert_authority_current?.(pinned, view.action.permissions));
      assertActionInput(view.action.input_schema, input);
      if (!canShareScope(scope) || !pluginInvocationOpen(scope) || scope.signal?.aborted || pool.peerSponsored.has(scope)) return;
      const key = delegationKey(scope, pinned), delegating = AsyncLocalStorage.snapshot();
      prunePendingChecks(pool);
      const active = findMatchingActiveInvocation(pool, manifest.plugin_uuid, key, scope, input);
      if (active && active.leaderScope !== scope) {
        const peerRetained = original.retainAuthority!([pinned], retain);
        await peerRetained();
        source();
        if (!active.settled && !active.sharedController.signal.aborted && pluginInvocationOpen(scope) && !scope.signal?.aborted && !pool.peerSponsored.has(scope)) {
          active.join(scope, delegating, peerRetained);
        }
        return;
      }
      rememberPendingCheck(pool, key, { scope, delegating, pinned, request: input, retain });
    },
  };
}
