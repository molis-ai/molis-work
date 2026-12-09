import { enclosingPluginsOf } from "./enclosing-plugins.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, defineErrorCodes, requireSynchronous, type ActionCallContext, type ActionLocale } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginJobControl, PluginJobDeclaration, PluginKeptJob } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  assertCapturedPluginActionCurrent, assertPluginPermissionChecks, currentPluginInvocation, inPluginInstance, lastBegunPluginInvocation, onPluginActivationRevoked, outsidePluginAction, pluginActionChecked, pluginActivationOpen, pluginInvocationReadOnly, reservePluginInvocationPlace, runInPluginJob,
  type PluginInstance,
} from "./action-scope.js";

export const backgroundErrors = defineErrorCodes("plugin", {
  background_action_required: "forbidden", background_undeclared: "forbidden", background_job_origin: "forbidden", background_job_unchecked: "forbidden",
});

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
  const jobs = new Map<AbortController, { readonly project: string | null; readonly called: boolean; readonly check: () => void }>();
  // A cancelled handle settles immediately; its work may still be unwinding. Keep that work until it really exits.
  const settling = new Map<Promise<void>, { readonly project: string | null; readonly called: boolean }>();
  /** By a job's own checks record: whether a command kept it (or a job such a command kept), rather than the activation's `start()`. */
  const keptByCall = new WeakMap<object, boolean>();
  /** By a job's own checks record: the originating command's shared authority, inherited by any successor job it keeps. */
  const originByChecks = new WeakMap<object, SharedOriginAuthority>();
  /** Per project stopped, the last call begun then: a call still under way from before keeps nothing there. */
  const stoppedUpTo = new Map<string, { readonly begun: number; readonly reason: string }>();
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
    enclosing: ReturnType<typeof enclosingPluginsOf>;
    originAuth?: SharedOriginAuthority;
  } => {
    const scope = currentPluginInvocation();
    if (!scope) {
      if (!window.getStore()?.open) throw backgroundErrors.background_job_origin("后台作业只能在本插件的命令、激活的 start() 或另一个后台作业里登记");
      return { project: gate.project_id ?? null, called: false, enclosing: {} };
    }
    if (!inPluginInstance(scope, gate)) throw backgroundErrors.background_job_origin("这次调用属于另一个插件实例，不能为本插件登记后台作业");
    if ("job" in scope) {
      // A job stopped since (cancelled, its project closed or deleted) keeps no successor: its own checks answer first.
      assertCapturedPluginActionCurrent(scope, gate);
      const inherited = scope.permission_checks ? originByChecks.get(scope.permission_checks) : undefined;
      if (inherited) inherited.refs += 1;
      return { project: scope.caller.project_id, begun: scope.begun, called: !!scope.permission_checks && keptByCall.get(scope.permission_checks) === true,
        enclosing: enclosingPluginsOf(scope.caller, gate.plugin_uuid), originAuth: inherited };
    }
    if (!("definition" in scope) || scope.definition.operation !== "command" || pluginInvocationReadOnly(scope)) {
      throw backgroundErrors.background_job_origin("后台作业只能由本插件的命令登记");
    }
    if (!pluginActionChecked(scope)) throw backgroundErrors.background_job_unchecked("这次调用还没有通过最后一次授权检查，不能登记后台作业");
    // Having passed once is not enough: a call cancelled or revoked since its check keeps nothing.
    assertCapturedPluginActionCurrent(scope, gate);
    // Capture the originating call's authority so cancelling or revoking that call or its MCP grant immediately aborts the kept job (C-09, A2).
    // When `retainBackgroundAuthority()` is supplied (HTTP routes, MCP, ActionService), follow its retained signal & check directly
    // rather than mixing in the transient HTTP request socket signal (which aborts on normal HTTP 200 completion).
    const retained = scope.caller.retainBackgroundAuthority?.();
    const signal = retained ? retained.signal : scope.caller.signal;
    const assertCurrent = retained
      ? () => {
        requireSynchronous(retained.assertCurrent(), "后台作业原调用授权检查必须同步完成");
      }
      : () => {
        scope.caller.signal?.throwIfAborted();
        requireSynchronous(scope.caller.assert_authority_current?.(), "后台作业原调用授权检查必须同步完成");
      };
    const originAuth: SharedOriginAuthority = { signal, assertCurrent, refs: 1, dispose: retained?.dispose };
    // The plugins the call that keeps it passes through (another plugin that called this command, and those it came through) stay with the
    // job: what it reaches later is asked of them too, as it would have been in that call (C-11, 统筹 12-05 security review).
    return { project: scope.caller.project_id, begun: scope.begun, called: true, enclosing: enclosingPluginsOf(scope.caller, gate.plugin_uuid), originAuth };
  };
  const keep = (job: string, work: (control: PluginJobControl) => Promise<void>): PluginKeptJob => {
    if (closed) throw new ActionError("actions.plugin_unavailable", "插件后台执行已关闭");
    gate.assertActive();
    const declaration = gate.declarations.find(item => item.job_id === job);
    if (!declaration) throw backgroundErrors.background_undeclared(`后台作业 ${job} 没有在 Manifest 的 background.jobs 里声明`);
    const { project, begun, called, enclosing, originAuth } = origin();
    const stop = project === null ? undefined : stoppedUpTo.get(project);
    if (stop && begun !== undefined && begun <= stop.begun) {
      releaseOrigin(originAuth);
      throw new ActionError("actions.cancelled", stop.reason);
    }
    const controller = new AbortController();
    const permission_checks = {};
    keptByCall.set(permission_checks, called);
    if (originAuth) originByChecks.set(permission_checks, originAuth);
    let running = true;
    const check = (): void => outsidePluginAction(() => runInPluginJob(scope, () => {
      if (!running || closed) throw new ActionError("actions.expired", "这个后台作业已经结束");
      controller.signal.throwIfAborted();
      gate.assertActive();
      if (gate.activation && !pluginActivationOpen(gate.activation)) throw new ActionError("actions.plugin_unavailable", "插件实例已停止");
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
        controller.abort(reason instanceof Error ? reason : new ActionError("actions.cancelled", "原调用已取消或撤权，后台作业已停止"));
      }
    };
    if (originAuth?.signal) {
      if (originAuth.signal.aborted) onOriginAbort();
      else originAuth.signal.addEventListener("abort", onOriginAbort, { once: true });
    }
    jobs.set(controller, { project, called, check });
    ensureSubscribed();
    const run = (locale?: ActionLocale) => outsidePluginAction(() => runInPluginJob({ ...scope, caller: { ...caller, locale } }, () => work(control)));
    const stopped = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
    const pending = Promise.resolve().then(() => outsidePluginAction(() => { check(); return gate.operation ? gate.operation(run) : run(); }));
    settling.set(pending, { project, called });
    void pending.finally(() => settling.delete(pending)).catch(() => undefined);
    const done = Promise.race([pending, stopped]).finally(() => {
      running = false;
      jobs.delete(controller);
      originAuth?.signal?.removeEventListener("abort", onOriginAbort);
      releaseOrigin(originAuth);
      if (!controller.signal.aborted) controller.abort(new ActionError("actions.expired", "这个后台作业已经结束"));
      dropSubscriptionIfIdle();
    });
    // The handle may be stored before its owner attaches a handler; a late refusal must still be observed.
    void done.catch(() => undefined);
    return Object.freeze({ done, cancel: () => controller.abort(new ActionError("actions.cancelled", "后台作业已取消")) });
  };
  return {
    keep,
    /** Runs the activation's `start()`: until it settles, a job may be kept outside every action. */
    starting<T>(run: () => T): T {
      const state = { open: true }, close = () => { state.open = false; };
      let result: T;
      try { result = window.run(state, run); } catch (error) { close(); throw error; }
      if (typeof (result as { then?: unknown } | null | undefined)?.then === "function") void (result as PromiseLike<unknown>).then(close, close);
      else close();
      return result;
    },
    stopProject(projectId: string, reason: string) {
      stoppedUpTo.set(projectId, { begun: lastBegunPluginInvocation(), reason });
      for (const [controller, job] of jobs) {
        if (job.project === projectId) controller.abort(new ActionError("actions.cancelled", reason));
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
      for (const controller of jobs.keys()) controller.abort(new ActionError("actions.plugin_unavailable", "插件实例已停止"));
      jobs.clear();
      dropSubscriptionIfIdle();
    },
  };
}
