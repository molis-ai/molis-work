import { platformRefusal } from "./plugin-refusal-door.js";
import { ActionError, requireSynchronous, type ActionExecutionContext, type ActionLocale, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginBackgroundClient, PluginExecutionControl, PluginJobControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { currentPluginAction, inPluginInstance, outsidePluginAction, pluginActionBeforeEffect, runInPluginAction, type PluginInstance } from "./action-scope.js";
import { backgroundErrors as errors, createActivationJobs, type ActivationJobGate } from "./activation-jobs.js";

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
  /** Present when the Manifest declares jobs (`background.jobs`). */
  jobs?: Omit<ActivationJobGate, keyof PluginInstance | "assertActive" | "requireGrant">;
}): { client: PluginBackgroundClient; starting<T>(run: () => T): T; stopProject(projectId: string): Promise<void> | undefined; stopProjectJobs(projectId: string): Promise<void> | undefined; hasProjectWork(projectId: string): boolean; activeWorkCount(): number; close(): void } {
  let closed = false;
  const active = new Map<AbortController, string | null>();
  const jobs = gate.jobs?.declarations.length
    ? createActivationJobs({ ...gate.jobs, install_id: gate.install_id, installation_generation: gate.installation_generation, assertActive: gate.assertActive, requireGrant: gate.requireGrant }) : undefined;
  const assertActive = () => {
    if (closed) throw platformRefusal(new ActionError("actions.plugin_unavailable", "Plugin background execution is closed", { text_key: "common.error.plugin-unavailable" }));
    gate.assertActive();
  };
  return { client: Object.freeze({
    async start<T>(work: (control: PluginExecutionControl) => Promise<T>, options: { signal?: AbortSignal } = {}) {
      assertActive();
      const scope = currentPluginAction();
      if (!scope || !inPluginInstance(scope, gate) || !scope.caller.retainBackgroundAuthority) {
        throw errors.background_action_required("Background execution requires an active action of this plugin", { key: "common.error.forbidden" });
      }
      // The work shares the call's `checked` record, and with it the model answers the call holds (PG-047); a call without one
      // passed its last check once its `beforeEffect` below returns.
      const { definition, caller } = scope, checked = scope.checked ?? { passed: true };
      if (definition.operation !== "command" || definition.action.scheduling !== "concurrent" || !definition.action.background_job) {
        throw errors.background_undeclared("Background execution requires a concurrent command and a background_job query", { key: "common.error.forbidden" });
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
        control = { ...caller, signal: lifetime.signal, on_progress: undefined, original_input: undefined,
          retainAuthority: undefined, retainBackgroundAuthority: undefined, retain_background_authority: undefined,
          assert_authority_current: () => { lifetime.assertActive(); check(); },
          beforeEffect: pluginActionBeforeEffect(async () => { lifetime.assertActive(); check(); await authority!(); lifetime.assertActive(); check(); }, checked, lifetime.signal) };
      } catch (error) { unsubscribeGrants?.(); authority?.dispose?.(); active.delete(controller); throw error; }
      const pending = Promise.resolve().then(() => {
        control.assert_authority_current!();
        const run = (locale?: ActionLocale) => runInPluginAction({ ...scope, source: undefined, caller: { ...control, locale }, signal: control.signal, checked }, () => work({ signal: control.signal, beforeEffect: control.beforeEffect,
          assert_authority_current: control.assert_authority_current, page_context: control.page_context, locale, ...(control.project_id ? { project_id: control.project_id } : {}) }));
        return gate.withLocale ? gate.withLocale(run) : run(control.locale);
      }).then(value => { control.assert_authority_current!(); return value; });
      const result = lifetime.wait(pending).finally(() => { running = false; unsubscribeGrants?.(); active.delete(controller); lifetime.dispose(); authority?.dispose?.(); });
      // The handle may be stored before its owner attaches a handler; a late refusal must still be observed.
      void result.catch(() => undefined);
      return Object.freeze({ result, cancel: () => controller.abort(new ActionError("actions.cancelled", "Background execution cancelled", { text_key: "common.error.cancelled" })) });
    },
    keep(job: string, work: (control: PluginJobControl) => Promise<void>) {
      if (!jobs) throw errors.background_undeclared("The plugin has no declared background jobs", { key: "common.error.forbidden" });
      return jobs.keep(job, work);
    },
  }), starting: run => jobs ? jobs.starting(run) : run(), stopProject(projectId) {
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
    for (const controller of active.keys()) controller.abort(platformRefusal(new ActionError("actions.plugin_unavailable", "The plugin instance stopped", { text_key: "common.error.plugin-unavailable" })));
    active.clear();
    jobs?.close();
  } };
}
