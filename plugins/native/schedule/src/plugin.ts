import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SCHEDULE_RECONCILE_JOB, scheduleRunsActions } from "./action-schema.js";
import { createScheduleHandlers, scheduleWakeAction } from "./actions.js";
import { scheduleManifest } from "./manifest.js";
import { scheduleUiContribution } from "./manifest-metadata.js";
import { scheduleCollection } from "./replication.js";
import { createScheduleRunsHandlers } from "./runs-overview.js";
import { ScheduleRuntime } from "./runtime.js";

/** One instance per partition keeps that partition's schedule. It runs no clock: the platform wakes it for each time (`services.due`). */
export function createSchedulePlugin(): PluginDefinition {
  let active: ScheduleRuntime | undefined;
  return {
    manifest: scheduleManifest,
    syncProjection: (_id, scope) => ({ records: scheduleCollection(scope.projectId) }),
    async start(context) {
      const { project_id: projectId, services } = context;
      if (!projectId || !services?.actions?.dependencies || !services.database || !services.due || !services.installations || !services.notifications || !services.background) {
        throw new ActionError("actions.unredeemed", "Schedule requires a project, action dependencies, a database, due entries, installations, notifications and background services", { text_key: "common.error.unavailable" });
      }
      const runtime = active = new ScheduleRuntime(services, projectId);
      services.background.keep(SCHEDULE_RECONCILE_JOB, async control => {
        const changed = await runtime.reconcile({ signal: control.signal, beforeEffect: control.beforeEffect, assertCurrent: control.assert_authority_current });
        if (changed) services.ui.invalidate({ topics: ["self", "overview"] });
      });
      return {
        views: [scheduleUiContribution],
        onDue: async (entry, delivery) => {
          if (entry.source === "plugin") {
            await services.actions!.invoke(scheduleWakeAction, { entry_key: entry.entry_key, due_at: entry.due_at },
              { signal: delivery.signal, beforeEffect: async () => { delivery.beforeEffect(); }, assert_authority_current: delivery.beforeEffect });
          }
          return {};
        },
        actions: [
          ...createScheduleHandlers(runtime, { due: services.due, modelReady: () => services.model?.availability().available === true }),
          ...createScheduleRunsHandlers(runtime, scheduleRunsActions),
        ],
      };
    },
    async stop() {
      active?.stopAll();
      active = undefined;
    },
  };
}
