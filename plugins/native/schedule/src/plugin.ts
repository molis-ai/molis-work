import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SCHEDULE_RECONCILE_JOB } from "./action-schema.js";
import { createScheduleHandlers, scheduleWakeAction } from "./actions.js";
import { scheduleManifest } from "./manifest.js";
import { scheduleUiContribution } from "./manifest-metadata.js";
import { scheduleCollection } from "./replication.js";
import { scheduleDirectoryHandler } from "./directory.js";
import { ScheduleRuntime } from "./runtime.js";
import { promptBodies } from "./native-markdown.js";
import { scheduleSentenceHandler } from "./sentence.js";
import { modelAvailabilityOf } from "@molis-ai/molis-work-plugin-sdk";

/** One instance per partition keeps that partition's schedule. It runs no clock: the platform wakes it for each time (`services.due`). */
export function createSchedulePlugin(): PluginDefinition {
  return {
    manifest: scheduleManifest, prompt_bodies: promptBodies,
    syncProjection: (_id, scope) => ({ records: scheduleCollection(scope.projectId) }),
    async start(context) {
      const { project_id: projectId, services } = context;
      if (!projectId || !services?.actions || !services.database || !services.due || !services.notifications || !services.background) {
        throw new ActionError("actions.unredeemed", "Schedule requires a project, actions, a database, due entries, notifications and background services", { text_key: "common.error.unavailable" });
      }
      const runtime = new ScheduleRuntime(services, projectId);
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
          ...createScheduleHandlers(runtime, { due: services.due, ...(services.actions.directory ? { directory: services.actions.directory } : {}), modelReady: () => services.model?.availability().available === true }),
          scheduleDirectoryHandler(runtime),
          scheduleSentenceHandler({ now: () => runtime.clock(), availability: () => modelAvailabilityOf(services.model, "Schedule needs a configured text model"), ...(services.model ? { complete: (prompt, options) => services.model!.complete(prompt, options) } : {}) }),
        ],
      };
    },
  };
}
