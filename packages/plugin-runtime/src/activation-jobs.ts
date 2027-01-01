import { isThenable } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  ActionError,
  defineErrorCodes,
  requireSynchronous,
  type ActionCallContext,
  type ActionExecutionContext,
  type ActionLocale,
  type ActionReference,
  type RetainedActionAuthority,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginBackgroundClient,
  PluginDefinition,
  PluginExecutionControl,
  PluginExecutor,
  PluginInstanceRecord,
  PluginJobControl,
  PluginJobDeclaration,
  PluginKeptJob,
  PluginRuntimeApi,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import {
  assertCapturedPluginActionCurrent,
  assertPluginPermissionChecks,
  beginPluginActivation,
  currentPluginAction,
  currentPluginInvocation,
  endPluginActivation,
  inPluginInstance,
  lastBegunPluginInvocation,
  onPluginActivationRevoked,
  outsidePluginAction,
  pluginActionBeforeEffect,
  pluginActionChecked,
  pluginActivationOpen,
  pluginInvocationReadOnly,
  requirePluginPermission,
  reservePluginInvocationPlace,
  runInPluginAction,
  runInPluginJob,
  type PluginInstance,
  workBehind,
} from "./action-scope.js";
import { enclosingPluginsOf, forModelOf } from "./install-rules.js";
import { platformRefusal, pluginStopped } from "./lifecycle.js";

export const backgroundErrors = defineErrorCodes("plugin", {
  background_action_required: "forbidden", background_undeclared: "forbidden", background_job_origin: "forbidden", background_job_unchecked: "forbidden",
});

function projectStopped(reason: "deleted" | "closed"): ActionError {
  return reason === "deleted"
    ? platformRefusal(new ActionError("actions.cancelled", "Project deletion stopped the background job", { text_key: "workbench.plugin-runtime.error.project-deleted" }))
    : platformRefusal(new ActionError("actions.cancelled", "Project closure stopped the background job", { text_key: "workbench.plugin-runtime.error.project-closed" }));
}

/** What the Host tells one activation's jobs (PG-038). */
export interface ActivationJobGate extends PluginInstance {
  readonly activation?: PluginInstance;
  /** Who the installation acts as in this activation, the Host's word: a job's calls are the installation's, never its caller's. */
  readonly actor_id: string;
  /** The plugin the installation is (Manifest `plugin_uuid`): a job's calls carry it as their principal (113 W1-e). */
  readonly plugin_uuid: string;
  /** The activation's project: a project instance's own; none for a Home instance. */
  readonly project_id?: string;
  readonly declarations: readonly PluginJobDeclaration[];
  assertActive(): void;
  requireGrant(permission: string): void;
  /** Reads the installation's record again: the same installation and generation as at activation, not stopped (its permissions are `requireGrant`'s). */
  assertInstallationCurrent(): void;
  /** Event-driven revocation subscription (e.g. `UnifiedPermissionService.onRevoked`), replacing fixed polling (`P1-11` / `C-09`). */
  subscribe?(onChange: () => void): () => void;
  /**
   * While an install or enable is starting this activation in a project that does not have the plugin on yet: settles once it does, and rejects
   * when that did not come about. What `start()` keeps begins only then: its own actions are refused until it is on, and an enable that is taken
   * back writes nothing (C-09). None when the project has it on already: others may call it then, and a call may wait for such a job.
   */
  enabling?(): Promise<void> | undefined;
  /** Runs a job as an operation of its own (the Host gives it a call id of its own). */
  operation?<T>(run: (locale?: ActionLocale) => Promise<T>): Promise<T>;
}

/** Shared originating-call authority held by a command-kept job and any successor it keeps (`S-52` / `C-09`, User 2026-12-08 A2 ruling). */
interface SharedOriginAuthority {
  readonly signal: AbortSignal | undefined;
  readonly assertCurrent: () => void;
  refs: number;
  readonly dispose?: () => void;
}

/**
 * The jobs one activation keeps (`services.background.keep`). A job is kept only from this installation's command once it passed its
 * last authority check and while it is still current, from the activation's `start()` before it returns (`starting`), or from another
 * of its jobs that still runs; its project comes from there, never from the work. It acts as the installation (never borrowing the
 * originating caller's audience or MCP-only actions), while strictly honoring `C-09` (User 2026-12-08 A2 ruling): cancelling or revoking
 * the originating single call or its MCP grant immediately aborts the job and blocks any further write. Authority is checked synchronously
 * before every write and event-driven via `AbortSignal` and revocation subscriptions (no polling timer, `P1-11`). The job also stops on
 * `stopProject`, `close` or `cancel`, and a call begun before its project was stopped keeps nothing there afterwards.
 */
export function createActivationJobs(gate: ActivationJobGate) {
  let closed = false;
  let unsubscribeRevocations: (() => void) | undefined;
  const window = new AsyncLocalStorage<{ open: boolean }>();
  const jobs = new Map<AbortController, { readonly project: string | null; readonly called: boolean; readonly platform: boolean; readonly check: () => void }>();
  // A cancelled handle settles immediately; its work may still be unwinding. Keep that work until it really exits.
  const settling = new Map<Promise<void>, { readonly project: string | null; readonly called: boolean }>();
  /** By a job's own checks record: whether a command kept it (or a job such a command kept), rather than the activation's `start()`. */
  const keptByCall = new WeakMap<object, boolean>();
  /** By a job's own checks record: the originating command's shared authority, inherited by any successor job it keeps. */
  const originByChecks = new WeakMap<object, SharedOriginAuthority>();
  /** Per project stopped, the last call begun then: a call still under way from before keeps nothing there. */
  const stoppedUpTo = new Map<string, { readonly begun: number; readonly reason: "deleted" | "closed" }>();
  const sweep = () => {
    for (const [controller, job] of [...jobs]) {
      try { job.check(); } catch (error) { controller.abort(error); }
    }
  };
  const ensureSubscribed = () => {
    if (unsubscribeRevocations) return;
    const stopGate = gate.subscribe?.(sweep);
    const stopActivation = onPluginActivationRevoked(gate.activation, sweep);
    unsubscribeRevocations = () => {
      stopGate?.();
      stopActivation();
    };
  };
  const dropSubscriptionIfIdle = () => {
    if (jobs.size === 0 && unsubscribeRevocations) {
      const stop = unsubscribeRevocations;
      unsubscribeRevocations = undefined;
      stop();
    }
  };
  const releaseOrigin = (auth: SharedOriginAuthority | undefined) => {
    if (!auth) return;
    auth.refs -= 1;
    if (auth.refs === 0) auth.dispose?.();
  };
  const origin = (): {
    project: string | null;
    begun?: number;
    called: boolean;
    /** The plugins it came through, whom what it makes answers (a model, other plugins), and the pieces of work it is for. */
    enclosing: ReturnType<typeof enclosingPluginsOf> & ReturnType<typeof forModelOf> & ReturnType<typeof workBehind>;
    originAuth?: SharedOriginAuthority;
  } => {
    const scope = currentPluginInvocation();
    if (!scope) {
      if (!window.getStore()?.open) throw backgroundErrors.background_job_origin("A job must be registered during startup or by a command or job of this plugin", { key: "common.error.forbidden" });
      return { project: gate.project_id ?? null, called: false, enclosing: {} };
    }
    if (!inPluginInstance(scope, gate)) throw backgroundErrors.background_job_origin("A different plugin instance cannot register a job", { key: "common.error.forbidden" });
    if ("job" in scope) {
      // A job stopped since (cancelled, its project closed or deleted) keeps no successor: its own checks answer first.
      assertCapturedPluginActionCurrent(scope, gate);
      const inherited = scope.permission_checks ? originByChecks.get(scope.permission_checks) : undefined;
      if (inherited) inherited.refs += 1;
      return { project: scope.caller.project_id, begun: scope.begun, called: !!scope.permission_checks && keptByCall.get(scope.permission_checks) === true,
        enclosing: { ...enclosingPluginsOf(scope.caller, gate.plugin_uuid), ...forModelOf(scope.caller), ...workBehind(scope.caller) }, originAuth: inherited };
    }
    if (!("definition" in scope) || scope.definition.operation !== "command" || pluginInvocationReadOnly(scope)) {
      throw backgroundErrors.background_job_origin("Only this plugin's own commands can register jobs", { key: "common.error.forbidden" });
    }
    if (!pluginActionChecked(scope)) throw backgroundErrors.background_job_unchecked("Job registration requires a final authority check", { key: "common.error.forbidden" });
    // Having passed once is not enough: a call cancelled or revoked since its check keeps nothing.
    assertCapturedPluginActionCurrent(scope, gate);
    // Capture the originating call's authority so cancelling or revoking that call or its MCP grant immediately aborts the kept job (C-09, A2).
    // When `retainBackgroundAuthority()` is supplied (HTTP routes, MCP, ActionService), follow its retained signal & check directly
    // rather than mixing in the transient HTTP request socket signal (which aborts on normal HTTP 200 completion).
    const retained = scope.caller.retainBackgroundAuthority?.();
    const signal = retained ? retained.signal : scope.signal;
    const assertCurrent = retained
      ? () => {
        requireSynchronous(retained.assertCurrent(), "Originating job authority check must be synchronous");
      }
      : () => {
        scope.signal?.throwIfAborted();
        requireSynchronous(scope.caller.assert_authority_current?.(), "Originating job authority check must be synchronous");
      };
    const originAuth: SharedOriginAuthority = { signal, assertCurrent, refs: 1, dispose: retained?.dispose };
    // The plugins the call that keeps it passes through (another plugin that called this command, and those it came through) stay with the
    // job: what it reaches later is asked of them too, as it would have been in that call (C-11, 统筹 12-05 security review).
    return { project: scope.caller.project_id, begun: scope.begun, called: true, enclosing: { ...enclosingPluginsOf(scope.caller, gate.plugin_uuid), ...forModelOf(scope.caller), ...workBehind(scope.caller) }, originAuth };
  };
  /** `platform`: work the platform gives the activation, which needs no declaration; without one it holds no permission of the plugin's. */
  const keep = (job: string, work: (control: PluginJobControl) => Promise<void>, platform?: true): PluginKeptJob => {
    if (closed) throw pluginStopped("Plugin background execution is closed");
    gate.assertActive();
    const declaration = gate.declarations.find(item => item.job_id === job) ?? (platform && { permissions: [] });
    if (!declaration) throw backgroundErrors.background_undeclared(`Background job ${job} is not declared`, { key: "common.error.forbidden" });
    const { project, begun, called, enclosing, originAuth } = origin();
    const stop = project === null ? undefined : stoppedUpTo.get(project);
    if (stop && begun !== undefined && begun <= stop.begun) {
      releaseOrigin(originAuth);
      throw projectStopped(stop.reason);
    }
    const controller = new AbortController();
    const permission_checks = {};
    keptByCall.set(permission_checks, called);
    if (originAuth) originByChecks.set(permission_checks, originAuth);
    let running = true;
    const check = (): void => outsidePluginAction(() => runInPluginJob(scope, () => {
      if (!running || closed) throw new ActionError("actions.expired", "The background job has ended", { text_key: "common.error.conflict" });
      controller.signal.throwIfAborted();
      gate.assertActive();
      if (gate.activation && !pluginActivationOpen(gate.activation)) throw pluginStopped();
      gate.assertInstallationCurrent();
      assertPluginPermissionChecks(permission_checks);
      for (const permission of declaration.permissions) gate.requireGrant(permission);
      originAuth?.assertCurrent();
    }));
    const caller: ActionCallContext = Object.freeze({ actor_id: gate.actor_id, project_id: project, audience: "plugin", principal: Object.freeze({ kind: "plugin" as const, plugin_uuid: gate.plugin_uuid }), ...enclosing, plugin_install_id: gate.install_id,
      permissions: Object.freeze([...declaration.permissions]), signal: controller.signal, assert_authority_current: () => check() });
    const control: PluginJobControl = Object.freeze({ job, signal: controller.signal, beforeEffect: async () => check(), assert_authority_current: () => check(),
      ...(project ? { project_id: project } : {}) });
    const scope = { install_id: gate.install_id, installation_generation: gate.installation_generation, activation: gate.activation,
      job, caller, permission_checks, begun: begun ?? reservePluginInvocationPlace() };
    try {
      check();
    } catch (error) {
      releaseOrigin(originAuth);
      throw error;
    }
    const onOriginAbort = () => {
      if (!controller.signal.aborted) {
        const reason = originAuth?.signal?.reason;
        controller.abort(reason instanceof Error ? reason : new ActionError("actions.cancelled", "Background job stopped after the originating call was cancelled or revoked", { text_key: "common.error.cancelled" }));
      }
    };
    if (originAuth?.signal) {
      if (originAuth.signal.aborted) onOriginAbort();
      else originAuth.signal.addEventListener("abort", onOriginAbort, { once: true });
    }
    jobs.set(controller, { project, called, platform: !!platform, check });
    ensureSubscribed();
    const run = (locale?: ActionLocale) => outsidePluginAction(() => runInPluginJob({ ...scope, caller: { ...caller, locale } }, () => work(control)));
    const stopped = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
    const begin = () => outsidePluginAction(() => { check(); return gate.operation ? gate.operation(run) : run(); });
    const pending = Promise.resolve().then(() => {
      const enabling = begun === undefined ? gate.enabling?.() : undefined;
      return enabling ? Promise.race([enabling, stopped]).then(begin) : begin();
    });
    settling.set(pending, { project, called });
    void pending.finally(() => settling.delete(pending)).catch(() => undefined);
    const done = Promise.race([pending, stopped]).finally(() => {
      running = false;
      jobs.delete(controller);
      originAuth?.signal?.removeEventListener("abort", onOriginAbort);
      releaseOrigin(originAuth);
      if (!controller.signal.aborted) controller.abort(new ActionError("actions.expired", "The background job has ended", { text_key: "common.error.conflict" }));
      dropSubscriptionIfIdle();
    });
    // The handle may be stored before its owner attaches a handler; a late refusal must still be observed.
    void done.catch(() => undefined);
    return Object.freeze({ done, cancel: () => controller.abort(new ActionError("actions.cancelled", "Background job cancelled", { text_key: "common.error.cancelled" })) });
  };
  /** Until `run` settles, a job may be kept outside every action. */
  const inWindow = <T>(run: () => T): T => {
    const state = { open: true }, close = () => { state.open = false; };
    let result: T;
    try { result = window.run(state, run); } catch (error) { close(); throw error; }
    if (isThenable(result)) void result.then(close, close);
    else close();
    return result;
  };
  return {
    keep: (job: string, work: (control: PluginJobControl) => Promise<void>) => keep(job, work),
    keepForPlatform: (job: string, work: (control: PluginJobControl) => Promise<void>) => inWindow(() => keep(job, work, true)),
    /**
     * Runs the plugin's `start()`, which may keep jobs until it settles. The code of one activation is started again when its worker ended or
     * was renewed: what the earlier code kept is over then, also a job that had not begun, so it never runs beside what this start keeps.
     */
    starting<T>(run: () => T): T {
      for (const [controller, job] of jobs) if (!job.platform) controller.abort(pluginStopped());
      return inWindow(run);
    },
    stopProject(projectId: string, reason: "deleted" | "closed") {
      stoppedUpTo.set(projectId, { begun: lastBegunPluginInvocation(), reason });
      for (const [controller, job] of jobs) {
        if (job.project === projectId) controller.abort(projectStopped(reason));
      }
    },
    /**
     * Whether a job a command kept in the project (or one such a job kept in turn) is still running or settling: work the project's
     * close would cut short. A job the activation's `start()` keeps is not: every opening of the project keeps it again.
     */
    hasProjectWork(projectId: string): boolean {
      for (const job of [...jobs.values(), ...settling.values()]) if (job.called && job.project === projectId) return true;
      return false;
    },
    /** Number of command-kept jobs currently running or unwinding (excludes activation `start()` daemon jobs). */
    activeWorkCount(): number {
      let count = 0;
      for (const job of settling.values()) if (job.called) count += 1;
      return count;
    },
    drainProject(projectId: string): Promise<void> | undefined {
      const pending = [...settling].filter(([, job]) => job.project === projectId).map(([pending]) => pending);
      return pending.length ? Promise.allSettled(pending).then(() => undefined) : undefined;
    },
    close() {
      closed = true;
      for (const controller of jobs.keys()) controller.abort(pluginStopped());
      jobs.clear();
      dropSubscriptionIfIdle();
    },
  };
}

// ── Background execution client (formerly background-service.ts) ───────────

/**
 * No persistence, retries or job state. One installation owns every continuation and revokes it before its cleanup. Each execution
 * keeps the project its action was called in, from the call, never from the work: deleting a project stops that project's executions
 * before the platform clears what the plugin declared (`stopProject`, PG-038). The activation's jobs (`keep`, `createActivationJobs`)
 * stop there too, and also when their project closes (`stopProjectJobs`).
 */
export function createPluginBackgroundClient(gate: PluginInstance & {
  assertActive(): void; requireGrant(permission: string): void;
  /** Declared installation grants; live action permissions additionally include the caller's selected dependency permissions. */
  installationPermissions: readonly string[];
  /** Committed changes to the grants read by requireGrant. */
  subscribeGrantChanges?(check: () => void): () => void;
  /** Supplies the Home's language when retained work begins. */
  withLocale?<T>(run: (locale: ActionLocale) => T): T;
  /** Present when the Manifest declares jobs (`background.jobs`), or when the platform has work of its own for the activation (`runJob`). */
  jobs?: Omit<ActivationJobGate, keyof PluginInstance | "assertActive" | "requireGrant">;
}): { client: PluginBackgroundClient; starting<T>(run: () => T): T; runJob<T>(job: string, work: (control: PluginJobControl) => Promise<T>): Promise<T>; stopProject(projectId: string): Promise<void> | undefined; stopProjectJobs(projectId: string): Promise<void> | undefined; hasProjectWork(projectId: string): boolean; activeWorkCount(): number; close(): void } {
  let closed = false;
  const active = new Map<AbortController, string | null>();
  const jobs = gate.jobs
    ? createActivationJobs({ ...gate.jobs, install_id: gate.install_id, installation_generation: gate.installation_generation, assertActive: gate.assertActive, requireGrant: gate.requireGrant }) : undefined;
  const assertActive = () => {
    if (closed) throw pluginStopped("Plugin background execution is closed");
    gate.assertActive();
  };
  return { client: Object.freeze({
    async start<T>(work: (control: PluginExecutionControl) => Promise<T>, options: { signal?: AbortSignal } = {}) {
      assertActive();
      const scope = currentPluginAction();
      if (!scope || !inPluginInstance(scope, gate) || !scope.caller.retainBackgroundAuthority) {
        throw backgroundErrors.background_action_required("Background execution requires an active action of this plugin", { key: "common.error.forbidden" });
      }
      // The work shares the call's `checked` record, and with it the model answers the call holds (PG-047); a call without one
      // passed its last check once its `beforeEffect` below returns.
      const { definition, caller } = scope, checked = scope.checked ?? { passed: true };
      if (definition.operation !== "command" || definition.action.scheduling !== "concurrent" || !definition.action.background_job) {
        throw backgroundErrors.background_undeclared("Background execution requires a concurrent command and a background_job query", { key: "common.error.forbidden" });
      }
      const controller = new AbortController();
      // Counted before the first wait: deleting the project also stops an execution still being accepted.
      active.set(controller, caller.project_id);
      let lifetime: ReturnType<typeof createExecutionLifetime>, control: ActionExecutionContext, check: () => void, running = true;
      let authority: RetainedActionAuthority | undefined;
      let unsubscribeGrants: (() => void) | undefined;
      const permissions = definition.action.permissions.filter(permission => gate.installationPermissions.includes(permission));
      const checkGrants = () => { for (const permission of permissions) gate.requireGrant(permission); };
      try {
        await caller.beforeEffect();
        scope.caller.signal?.throwIfAborted(); assertActive(); scope.signal?.throwIfAborted(); controller.signal.throwIfAborted();
        authority = caller.retainBackgroundAuthority!();
        check = () => {
          if (!running) throw new ActionError("actions.expired", "Background execution has ended", { text_key: "common.error.conflict" });
          assertActive();
          checkGrants();
          requireSynchronous(authority!.assertCurrent(), "Final background authority check must be synchronous");
        };
        check(); options.signal?.throwIfAborted();
        // A withdrawn installation grant ends this run even when the next grant arrives before its next effect or monitor tick.
        if (permissions.length) unsubscribeGrants = gate.subscribeGrantChanges?.(() => {
          try { outsidePluginAction(checkGrants); } catch (error) { controller.abort(error); }
        });
        const signals = [controller.signal, ...(options.signal ? [options.signal] : []), ...(authority.signal ? [authority.signal] : [])];
        lifetime = createExecutionLifetime({ signal: signals.length === 1 ? signals[0]! : AbortSignal.any(signals),
          // Events cover Home revocations; this interval covers a caller's own pull-only authority (`assert_authority_current`), which only asking can notice.
          monitor: { intervalMs: 200, check } });
        const own = caller.current_action, accepted = authority;
        const reach = (references: readonly ActionReference[], options?: Parameters<NonNullable<RetainedActionAuthority["forTargets"]>>[1]) => {
          if (!accepted.forTargets) throw new ActionError("actions.forbidden", "This background execution reaches no other action", { text_key: "common.error.forbidden" });
          return accepted.forTargets(references, options);
        };
        /** What this work calls for its caller: each target is asked of the entry that accepted the work, and none outlives the work itself. */
        const retainTargets: NonNullable<ActionExecutionContext["retainAuthority"]> = (references, options) => {
          lifetime.assertActive(); check();
          const targets = reach(references, options);
          const assertCurrent = () => { lifetime.assertActive(); check(); requireSynchronous(targets.assertCurrent(), "Final background authority check must be synchronous"); };
          return Object.assign(async () => { assertCurrent(); await authority!(); await targets(); assertCurrent(); }, {
            assertCurrent, signal: targets.signal ? AbortSignal.any([lifetime.signal, targets.signal]) : lifetime.signal, dispose: () => targets.dispose?.() });
        };
        const isOwn = (reference: ActionReference) => !!own && reference.capability_id === own.capability_id && (!reference.provider_id || reference.provider_id === own.provider_id);
        const released = async (retained: RetainedActionAuthority) => { try { await retained(); } finally { retained.dispose?.(); } };
        control = { ...caller, signal: lifetime.signal, on_progress: undefined, original_input: undefined, context_reader: undefined,
          retainAuthority: retainTargets, retainBackgroundAuthority: undefined, retain_background_authority: undefined,
          // A target, or a permission a target names, is asked anew: the call that accepted this work has answered, and its own checks may have ended with it.
          validate_authority: async reference => { lifetime.assertActive(); check(); await (isOwn(reference) ? authority!() : released(retainTargets([reference], { audience: "workflow" }))); lifetime.assertActive(); check(); },
          validate_permissions: async required => { lifetime.assertActive(); check(); await released(reach(own ? [own] : [], { permissions: required })); lifetime.assertActive(); check(); },
          assert_authority_current: (reference, required) => {
            lifetime.assertActive(); check();
            const asked = reference && !isOwn(reference) ? retainTargets([reference], { audience: "workflow" }) : required?.length ? reach(own ? [own] : [], { permissions: required }) : undefined;
            try { requireSynchronous(asked?.assertCurrent(), "Final background authority check must be synchronous"); } finally { asked?.dispose?.(); }
          },
          beforeEffect: pluginActionBeforeEffect(async () => { lifetime.assertActive(); check(); await authority!(); lifetime.assertActive(); check(); }, checked, lifetime.signal) };
      } catch (error) { unsubscribeGrants?.(); authority?.dispose?.(); active.delete(controller); throw error; }
      const pending = Promise.resolve().then(() => {
        control.assert_authority_current!();
        const run = (locale?: ActionLocale) => runInPluginAction({ ...scope, source: undefined, caller: { ...control, locale }, signal: control.signal, checked }, () => work({ signal: control.signal, beforeEffect: control.beforeEffect,
          assert_authority_current: control.assert_authority_current, locale, ...(control.project_id ? { project_id: control.project_id } : {}) }));
        return gate.withLocale ? gate.withLocale(run) : run(control.locale);
      }).then(value => { control.assert_authority_current!(); return value; });
      const result = lifetime.wait(pending).finally(() => { running = false; unsubscribeGrants?.(); active.delete(controller); lifetime.dispose(); authority?.dispose?.(); });
      // The handle may be stored before its owner attaches a handler; a late refusal must still be observed.
      void result.catch(() => undefined);
      return Object.freeze({ result, cancel: () => controller.abort(new ActionError("actions.cancelled", "Background execution cancelled", { text_key: "common.error.cancelled" })) });
    },
    keep(job: string, work: (control: PluginJobControl) => Promise<void>) {
      if (!jobs) throw backgroundErrors.background_undeclared("The plugin has no declared background jobs", { key: "common.error.forbidden" });
      return jobs.keep(job, work);
    },
  }), starting: run => jobs ? jobs.starting(run) : run(),
  /**
   * Work the platform gives this activation (a session that may go on), as the job the plugin declares for it or, with none declared, with no
   * permission of the plugin's: kept from no call, the one it happens to be asked for in included, and stopped as any other.
   */
  async runJob<T>(job: string, work: (control: PluginJobControl) => Promise<T>): Promise<T> {
    if (!jobs) throw backgroundErrors.background_undeclared("The plugin has no declared background jobs", { key: "common.error.forbidden" });
    let result!: T;
    await outsidePluginAction(() => jobs.keepForPlatform(job, async control => { result = await work(control); })).done;
    return result;
  }, stopProject(projectId) {
    for (const [controller, project] of active) {
      if (project === projectId) controller.abort(platformRefusal(new ActionError("actions.cancelled", "Project deletion stopped background execution", { text_key: "workbench.plugin-runtime.error.project-deleted" })));
    }
    jobs?.stopProject(projectId, "deleted");
    return jobs?.drainProject(projectId);
  }, hasProjectWork(projectId) {
    for (const project of active.values()) if (project === projectId) return true;
    return !!jobs?.hasProjectWork(projectId);
  }, activeWorkCount() {
    return active.size + (jobs?.activeWorkCount() ?? 0);
  }, stopProjectJobs(projectId) {
    jobs?.stopProject(projectId, "closed");
    return jobs?.drainProject(projectId);
  }, close() {
    closed = true;
    for (const controller of active.keys()) controller.abort(pluginStopped());
    active.clear();
    jobs?.close();
  } };
}

// ── Activation context and control (formerly activation-context.ts) ────────

/**
 * The Host's one answer to whether a plugin may use a platform service (batch 113 P3): its permission service, asked with `service:<permission>`
 * and the effect the Host's service table gives it. Read live on every use, so a disable or a revoke holds from the next call (C-09).
 */
export type PluginServicePermits = (record: Pick<PluginInstanceRecord, "plugin_id" | "install_id" | "grants">, permission: string, use?: PluginServiceUse) => boolean;

/**
 * How a service is being used. `read`: a pure read of a service otherwise held for running or sending (whether an account is connected,
 * the public-feed vocabulary), asked of the permission service as a read: the space's default serves an enabled plugin, the person's
 * explicit refusal still refuses (总规范 §5.9 统筹口径二十四). What runs a program or sends out is never asked this way.
 */
export interface PluginServiceUse { readonly read?: true }

export const missingGrant = (permission: string) => platformRefusal(
  pluginErrors.grant_denied(`Plugin lacks the ${permission} grant`, { key: "workbench.plugin-runtime.error.permission-required" }),
);

/** Each activation's read-only check, for the platform's own gates (`requirePluginReadGrant`); a plugin's code is never handed it. */
const readChecks = new WeakMap<PluginStartContext, (permission: string) => void>();
/** Each activation's live answer to whether it holds a permission, for the platform's own callers (`pluginHoldsNow`). */
const holdChecks = new WeakMap<PluginStartContext, (permission: string) => boolean>();

/**
 * Whether this activation holds `permission` now: the Host's permission service answers (its `servicePermits`, perm-11b), and an ended
 * activation holds nothing. `context.grants` is only what the installation was installed with (its Manifest's declarations), never the
 * answer. A context no Runtime made (a test's hand-built one) answers from its own list.
 */
export function pluginHoldsNow(context: PluginStartContext, permission: string): boolean {
  const check = holdChecks.get(context);
  return check ? check(permission) : context.grants.includes(permission);
}

/** A pure read of a held service by this activation, as `PluginServiceUse.read` says; refuses like `requireGrant`. */
export function requirePluginReadGrant(context: PluginStartContext, permission: string): void {
  const check = readChecks.get(context);
  if (check) check(permission); else context.requireGrant(permission);
}

/**
 * Every activation owns a fresh grant snapshot and revocation cell, including Home activations. Whether a service may be used is the Host's
 * `permits`; a Runtime given none (a test's bare Runtime) answers from the grants the installation held when it started. Revoking it ends
 * the calls it has under way (`endPluginActivation`), whatever stops it: switched off, uninstalled, its Home or project closing, or a failed
 * start taken back.
 */
export function createActivationContext(record: PluginInstanceRecord, definition: PluginDefinition, providerId: string, hostStartedAt?: string, permits?: PluginServicePermits, home?: string) {
  let active = true;
  const grants = Object.freeze([...record.grants]);
  const holds = (permission: string, use?: PluginServiceUse) => permits ? permits(record, permission, use) : grants.includes(permission);
  const context: PluginStartContext = Object.freeze({
    install_id: record.install_id,
    installation_generation: record.installation_generation,
    provider_id: providerId,
    plugin_id: record.plugin_id,
    deployment: record.deployment,
    ...(hostStartedAt ? { host_started_at: hostStartedAt } : {}),
    grants,
    requireGrant(permission: string) {
      if (!active || !holds(permission)) {
        throw missingGrant(permission);
      }
      requirePluginPermission(context, permission, () => undefined);
    },
  });
  holdChecks.set(context, permission => active && holds(permission));
  readChecks.set(context, permission => {
    if (!active || !holds(permission, { read: true })) throw missingGrant(permission);
  });
  beginPluginActivation(context, record.plugin_id, home);
  return { context, definition, capturePermission(permission: string) {
    if (!active || !holds(permission)) throw missingGrant(permission);
    return () => {
      if (!active || !holds(permission)) throw missingGrant(permission);
    };
  }, revoke() { active = false; endPluginActivation(context); }, revoked() { return !active; } };
}

/** A refusal from `beforeEffect` or `assertCurrent` keeps its original reason through cleanup and cannot become a crash. */
export function captureStartControl(control: Parameters<PluginRuntimeApi["start"]>[1]) {
  const check = control?.beforeEffect;
  const checkCurrent = control?.assertCurrent;
  if (!check && !checkCurrent) return control;
  let refused: { error: unknown } | undefined;
  return {
    ...(check ? {
      async beforeEffect() {
        if (refused) throw refused.error;
        try { await check(); } catch (error) { refused = { error }; throw error; }
      },
    } : {}),
    assertCurrent() {
      if (refused) throw refused.error;
      try { checkCurrent?.(); } catch (error) { refused = { error }; throw error; }
    },
  };
}

/** Lets an activation go with the definition and context it started with. Its own cleanup failing is not the caller's failure. */
export async function stopActivation(activation: { context: PluginStartContext; definition: PluginDefinition } | undefined, executor: PluginExecutor): Promise<void> {
  if (activation) await Promise.allSettled([(async () => outsidePluginAction(() => executor.stop(activation.definition, activation.context)))()]);
}

/** The activation's own cleanup cannot replace the refusal that ended it. */
export async function releaseRejectedActivation(activation: { context: PluginStartContext; definition: PluginDefinition } | undefined,
  executor: PluginExecutor, refusal: unknown): Promise<never> {
  await stopActivation(activation, executor);
  throw refusal;
}

/**
 * A stop that finds no installation record (deleted under the Runtime) still lets go of the instance this process activated: authority
 * withdrawn first, then the executor's stop with the definition and context it started with. Nothing can be recorded, so the missing
 * record is the stop's failure, also when the stop hook throws (T-124).
 */
export async function releaseUnrecorded(activation: { context: PluginStartContext; definition: PluginDefinition } | undefined, executor: PluginExecutor, revoke: () => void): Promise<never> {
  revoke();
  // A failing stop hook has nothing left to mark crashed: the missing record is the failure reported either way.
  // The contract only says the hook returns a promise; an executor may throw before it does, and that must not escape the letting-go step.
  return await releaseRejectedActivation(activation, executor, pluginErrors.definition_missing("Plugin installation not found", { key: "workbench.plugin-runtime.error.not-installed" }));
}
