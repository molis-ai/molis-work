import { scheduleCollection } from "./replication.js";
import { ActionError, bindActionHandler } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createScheduleRouteHandlers } from "./route-handlers.js";
import { scheduleManifest } from "./manifest.js";
import { scheduleUiContribution } from "./ui.js";
import { promptBodies } from "./native-markdown.js";
import { SCHEDULE_RECONCILE_JOB, SCHEDULE_TASK_WAKEUP_CAPABILITY, scheduleRoundReport, scheduleWakeupActions } from "./background-actions.js";
import { scheduleRuntimeDatabase } from "./runtime-database.js";
import { scheduleRuntimeActions, type ScheduleRuntime } from "./runtime-actions.js";
import { scheduleRuntimeWakeup, tellOpenPages } from "./runtime-wakeups.js";
import { reconcileSchedule } from "./runtime-reconcile.js";
import { reconcileScheduledOperations } from "./operations.js";
import { rescheduleEnabledConversationTasks } from "./wakeup.js";
import type { ScheduleWakeupReply } from "@molis-ai/molis-work-contracts/services/scheduler";

export function createSchedulePlugin(): PluginDefinition {
  let problem: string | null = null;
  let activeRuntime: ScheduleRuntime | undefined;
  return {
    manifest: scheduleManifest,
    syncProjection: (_id, scope) => ({ records: scheduleCollection(scope.projectId) }),
    prompt_bodies: promptBodies,
    async start(context) {
      // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
      const projectId = context.project_id, services = context.services, actions = services?.actions;
      if (!projectId || !actions?.dependencies || !services?.database || !services.installations || !services.notifications || !services.background) {
        throw new ActionError("actions.unredeemed", "Schedule requires a project, action dependencies, database, installations, notifications and background services", { text_key: "common.error.unavailable" });
      }
      const runtime = scheduleRuntimeDatabase(services.database, services.notifications, { due: services.due });
      activeRuntime = runtime;
      runtime.syncDue();
      services.background.keep(SCHEDULE_RECONCILE_JOB, control => reconcileSchedule(runtime, services.installations!, control, value => { problem = value; },
        () => services.ui.invalidate({ topics: ["self", "search", "overview"] })));
      const wakeups = new Map(Object.values(scheduleWakeupActions).map(item => [item.capability_id, item]));
      return {

        views: [scheduleUiContribution],
        onDue: async (entry, delivery) => {
          if (entry.source !== "plugin") return {};
          const job = runtime.schedule.get(entry.entry_key);
          if (!job || !job.enabled) {
            services.due?.cancel(entry.entry_key);
            return {};
          }
          const action = Object.values(scheduleWakeupActions).find(item => item.capability_id === job.capability_id);
          if (!action) {
            services.due?.cancel(entry.entry_key);
            return {};
          }
          const exec = runtime.schedule.beginExecution(job.job_id, delivery.signal);
          if (!exec) return {};
          const assertCurrent = async () => {
            exec.signal.throwIfAborted();
            delivery.beforeEffect();
          };
          const wakeNow = () => {
            const current = Date.now(), dueMs = Date.parse(entry.due_at);
            return new Date(Number.isFinite(dueMs) && dueMs > current ? dueMs : current);
          };
          try {
            const started_at = wakeNow().toISOString();
            let reply: ScheduleWakeupReply | undefined;
            try {
              reply = await actions.invoke(action, {
                job_id: job.job_id,
                plugin_id: job.plugin_id,
                capability_id: job.capability_id,
                object_ref: job.object_ref,
                due_at: entry.due_at,
              }, {
                signal: exec.signal,
                beforeEffect: assertCurrent,
                assert_authority_current: () => { exec.signal.throwIfAborted(); delivery.beforeEffect(); },
              }) as ScheduleWakeupReply | undefined;
            } catch (error) {
              if (delivery.signal.aborted) throw error;
              try { delivery.beforeEffect(); } catch { throw error; }
              // Job paused/deleted/replaced while running: leave new state intact and settle the stale entry.
              if (exec.signal.aborted) return {};
              reply = { status: "failed" };
            }
            if (exec.signal.aborted) return {};
            if (reply?.status === "plugin_unavailable") {
              // Keep the job enabled and let DueTimer retry once the target plugin is running again (C-09).
              throw new ActionError("actions.plugin_unavailable", "Scheduled job provider is unavailable", { text_key: "schedule.error.plugin-not-running" });
            }
            await runtime.write(assertCurrent, () => {
              const at = wakeNow();
              runtime.schedule.advanceAfterWake(job.job_id, entry.due_at, at, { ...reply, started_at });
              reconcileScheduledOperations(runtime.db, runtime.schedule);
              rescheduleEnabledConversationTasks(runtime.db, runtime.schedule, () => at);
            });
          } finally {
            exec.finish();
          }
          return {};
        },
        actions: scheduleManifest.actions!.map(definition => {
          if (definition.capability_id === scheduleRoundReport.capability_id) {
            return bindActionHandler(scheduleRoundReport, async (input, caller) => {
              // The Host returns this receipt to the waiting wakeup, which saves it atomically with this round's reply.
              if (caller.audience !== "agent" || !caller.runtime_session_id || caller.principal.kind !== "plugin" || caller.principal.plugin_uuid !== context.plugin_id) {
                throw new ActionError("actions.forbidden", "Round report requires a Schedule agent session", { text_key: "common.error.forbidden" });
              }
              await caller.beforeEffect();
              return input;
            });
          }
          // The Host tells a command's `invalidates` only after it succeeds. A round that failed
          // still wrote why, so a wakeup that throws tells the same topics itself, naming its task when it ran one.
          const wake = wakeups.get(definition.capability_id);
          if (wake) {
            return bindActionHandler(wake, async (wakeup, caller) => {
              try {
                return await scheduleRuntimeWakeup(services, runtime, context.install_id, caller, wakeup);
              } catch (error) {
                tellOpenPages(services.ui, caller, { topics: definition.action.invalidates,
                  ...definition.capability_id === SCHEDULE_TASK_WAKEUP_CAPABILITY ? { subjects: [{ kind: "schedule_task", id: wakeup.object_ref }] } : {} });
                throw error;
              }
            });
          }
          return bindActionHandler(definition, async (input, caller) => {
            const bindings = await scheduleRuntimeActions(projectId, services, runtime, caller, definition.capability_id);
            return bindings.find(binding => binding.capability_id === definition.capability_id)!.handle(caller, input);
          });
        }),
        routes: scheduleManifest.routes!.map(({ route_id }) => ({
          route_id,
          async handle(request: PluginRouteRequest) {
            // The page's changes go through Schedule's own actions; the Host tells the open pages after each one that succeeds.
            const handlers = createScheduleRouteHandlers({ actions: {
              discover: async () => [], discoverOne: async () => undefined, invoke: (definition, input) => actions.invoke(definition, input, request.execution),
            } });
            return handlers[route_id]!({ params: request.params, request: { method: request.method as "GET" | "POST", pathname: request.pathname,
              query: new URLSearchParams(request.query), body: request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {} } });
          },
        })),
      };
    },
    async stop() {
      activeRuntime?.schedule.abortAll(new DOMException("Schedule stopped", "AbortError"));
      activeRuntime = undefined;
    },
    async health() { return problem ? { ok: false, message: problem } : { ok: true, message: "定时任务已接通" }; },
  };
}
