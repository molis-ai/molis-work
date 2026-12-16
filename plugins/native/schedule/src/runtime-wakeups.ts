import type { ScheduleRoundReport } from "./action-schema.js";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentClient, PluginHostServices } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ScheduleWakeupControl, ScheduleWakeupInput } from "@molis-ai/molis-work-contracts/services/scheduler";
import { scheduleInstallations } from "./runtime-installations.js";
import type { ScheduleRuntime } from "./runtime-actions.js";
import { SCHEDULE_OPERATION_WAKEUP, SCHEDULE_REMINDER_WAKEUP, SCHEDULE_TASK_WAKEUP_CAPABILITY, scheduleRoundReport } from "./background-actions.js";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { SCHEDULE_PLUGIN_ID } from "./manifest.js";
import { SCHEDULE_READER_ROLE } from "./roles.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { handleScheduleTaskWakeup, type ScheduledTaskRunner } from "./wakeup.js";
import { composeScheduledTaskPrompt } from "./reply.js";
import { deliverScheduleReminder } from "./reminders.js";
import { prepareScheduledOperation, runScheduledOperation } from "./operations.js";
import { noteMissedWakeup } from "./missed-runs.js";

/** The notification service takes a title of at most 200 UTF-16 units; a longer one is cut at a whole character and ends with 「…」. */
function notificationTitle(title: string): string {
  if (title.length <= 200) return title;
  let cut = "";
  for (const character of title) {
    if (cut.length + character.length > 199) break;
    cut += character;
  }
  return cut + "…";
}

/**
 * Tells Schedule's open pages, and the other surfaces in `target`, that a wakeup the Host will not report changed what they show (it
 * threw after writing why). A call cancelled or stripped of its authority meanwhile tells nothing (C-09).
 */
export function tellOpenPages(ui: Pick<PluginHostServices["ui"], "invalidate">, caller: Pick<ActionExecutionContext, "signal" | "assert_authority_current">, target: InvalidateTarget): void {
  if (caller.signal?.aborted) return;
  try { caller.assert_authority_current?.(); } catch { return; }
  // Telling pages is a courtesy after the work is done: a plugin being stopped cannot be told, and that never replaces the result.
  try { ui.invalidate(target); } catch { /* the wakeup's own failure stays its result */ }
}

/**
 * A due conversation task's round, always as the read-only `reader`: it reads the project's files and, by the space's default, the
 * project's read queries. There is no per-task grant (D-23: creating a scheduled task gives it the least read access by default).
 */
export function scheduledTaskRunner(agents: PluginAgentClient | undefined): ScheduledTaskRunner {
  return { run: async task => {
    if (!agents) throw new ActionError("actions.connection_required", "Background agent service is not connected", { text_key: "common.error.unavailable" });
    const result = await agents.run({ role_id: SCHEDULE_READER_ROLE, title: task.title, task: composeScheduledTaskPrompt(task),
      report_action: scheduleRoundReport.capability_id });
    if (result.phase !== "completed") return result;
    const report = result.report as ScheduleRoundReport | undefined;
    return { text: result.text, ...(report ?? { important: false }) };
  } };
}

export async function scheduleRuntimeWakeup(services: PluginHostServices, runtime: ScheduleRuntime, installId: string,
  caller: ActionExecutionContext, input: ScheduleWakeupInput, now = Date.now) {
  if (caller.audience !== "plugin" || caller.plugin_install_id !== installId || input.plugin_id !== SCHEDULE_PLUGIN_ID) {
    throw new ActionError("actions.forbidden", "Wakeup caller must be this Schedule installation", { text_key: "common.error.forbidden" });
  }
  const job = runtime.schedule.get(input.job_id);
  if (!job || job.capability_id !== input.capability_id || job.object_ref !== input.object_ref || !runtime.schedule.isExecuting(job.job_id)) {
    throw new ActionError("actions.forbidden", "Wakeup does not match a running job", { text_key: "common.error.forbidden" });
  }
  const signal = caller.execution_signal ?? caller.signal!;
  const control: ScheduleWakeupControl = { signal, beforeEffect: () => { signal.throwIfAborted(); caller.assert_authority_current?.(); } };
  const write = (operation: () => void) => runtime.write(caller.beforeEffect, operation);
  // Far past its time (Molis Work was not running, or the computer slept): written down for the person, not run now (§2.1).
  const missed = await noteMissedWakeup(runtime.db, input, now(), write);
  if (missed) return missed;
  if (input.capability_id === SCHEDULE_TASK_WAKEUP_CAPABILITY) {
    return handleScheduleTaskWakeup(runtime.db, input.object_ref, scheduledTaskRunner(services.agents), undefined, control, write, async turn => {
      if (turn.kind === "awaiting-input" || turn.kind === "awaiting-review") return;
      const delivered = turn.kind === "assistant";
      // The round's answer, or the sentence that it did not run and why, is written; the open pages are told once this wakeup
      // ends, after the round is reported (by the Host on success, createSchedulePlugin on failure, 96-2).
      await services.actions?.invoke(observationActions.report, { facts: [{
        fact: "4bf2ba62-9fbf-4992-afb8-a439d8224336.task_turn", stage: delivered ? "completed" : "executed", outcome: delivered ? "succeeded" : "failed",
        occurred_at: turn.created_at, work: { work_ref: turn.turn_id }, subjects: [{ kind: "schedule_task", id: turn.task_id }],
        conditions: { plugin: { id: SCHEDULE_PLUGIN_ID } },
      }] });
    });
  }
  const observed = services.installations!.list();
  const views = input.capability_id === SCHEDULE_OPERATION_WAKEUP ? await services.actions!.dependencies!.discover() : [];
  const owners = scheduleInstallations(services.installations!, observed, views);
  if (input.capability_id === SCHEDULE_REMINDER_WAKEUP) return runtime.write(caller.beforeEffect, () => deliverScheduleReminder(runtime.db, input, control, {
    currentInstallation: reminder => owners.matches(reminder.pluginId),
    deliver: (reminder, dueAt) => runtime.notify({ key: reminder.id + ":" + dueAt, title: notificationTitle(uiText.text("schedule.notification.reminder-title", { plugin: reminder.pluginTitle, text: reminder.text })),
      summary: reminder.text, body: reminder.text, open_plugin_id: reminder.pluginId }),
  }));
  if (input.capability_id !== SCHEDULE_OPERATION_WAKEUP) throw new ActionError("actions.forbidden", "Unknown Schedule wakeup", { text_key: "common.error.forbidden" });
  await write(() => prepareScheduledOperation(runtime.db, input));
  return runScheduledOperation(runtime.db, input, control, {
    write, currentInstallation: run => owners.matches(run.pluginId),
    executor: run => {
      const installation = owners.operation(run.pluginId), target = owners.operations(run.pluginId).get(run.operationId);
      if (!installation || !target) return null;
      const beforeEffect = () => {
        control.beforeEffect();
        const current = owners.current(run.pluginId);
        if (!current) {
          throw new ActionError("actions.plugin_unavailable", "Scheduled operation provider is not running", { text_key: "schedule.error.plugin-not-running" });
        }
      };
      return { signal: control.signal, beforeEffect, invoke: async execution => {
        try {
          beforeEffect();
          const value = await services.actions!.dependencies!.invoke({ capability_id: target.capability_id, provider_id: target.provider.provider_id }, run.input,
            { signal: execution.signal, beforeEffect: async () => execution.beforeEffect(), assert_authority_current: execution.beforeEffect });
          return { state: "succeeded", value };
        } catch (error) {
          execution.beforeEffect();
          return { state: error instanceof ActionError && error.code === "actions.outcome_unknown" ? "unknown" : "failed", value: error instanceof Error ? error.message : String(error) };
        }
      } };
    },
    deliver: (run, dueAt, outcome, text) => runtime.notify({ key: run.id + ":" + dueAt,
      title: notificationTitle(outcome.state === "succeeded"
        ? uiText.text("schedule.notification.operation-succeeded", { plugin: run.pluginTitle, title: [...text.replace(/\s+/g, " ").trim()].slice(0, 80).join("") || run.operationTitle })
        : uiText.text("schedule.notification.operation-failed", { plugin: run.pluginTitle, title: [...run.operationTitle].slice(0, 40).join("") })),
      summary: [...text].slice(0, 280).join(""), body: text || uiText.text("schedule.notification.operation-ended"), open_plugin_id: run.pluginId }),
  });
}
