import { ActionError, bindActionHandler, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginHostServices } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { createScheduleActionHandlers, scheduleActions } from "./actions.js";
import { createScheduleActionPorts } from "./service.js";
import { createReminderActionHandlers } from "./reminder-actions.js";
import { createScheduleReminders } from "./reminders.js";
import { createScheduleReminderManagement } from "./reminder-management.js";
import { createScheduledOperationActionHandlers, scheduledOperationActions } from "./operation-actions.js";
import { createScheduledOperations, listScheduledOperations } from "./operations.js";
import { createScheduledOperationManagement } from "./operation-management.js";
import { scheduleErrors } from "./error.js";
import type { scheduleRuntimeDatabase } from "./runtime-database.js";
import { scheduleInstallations } from "./runtime-installations.js";
import { createScheduleRunsHandlers } from "./missed-runs.js";

export type ScheduleRuntime = ReturnType<typeof scheduleRuntimeDatabase>;

export async function scheduleRuntimeActions(projectId: string, services: PluginHostServices, runtime: ScheduleRuntime,
  caller: ActionExecutionContext, capabilityId: string): Promise<ActionHandlerBinding[]> {
  const { db, schedule } = runtime, installations = services.installations!;
  const listedOperations = capabilityId === scheduleActions.list.capability_id ? listScheduledOperations(db) : undefined;
  // Only saved plans need the installation's list of operations for their recovery view.
  const needOperations = Boolean(listedOperations?.length) || capabilityId.startsWith("schedule.operations.") || capabilityId.startsWith("schedules.");
  const readOwners = async () => {
    const observed = installations.list();
    return scheduleInstallations(installations, observed, needOperations ? await services.actions!.dependencies!.discover() : []);
  };
  let owners = await readOwners();
  // Discovery can yield before the transaction. If it described a previous install, roll back and read the new one's own actions.
  // The transaction returns the plugin's original error on rollback. Only this request's own refusal calls for rediscovery.
  const rediscover = capabilityId === scheduleActions.recoverOperation.capability_id
    ? new ActionError("actions.provider_changed", "Scheduled operation provider changed after discovery", { text_key: "common.error.conflict" }) : undefined;
  const refresh = rediscover ? () => { throw rediscover; } : undefined;
  const write = async <T>(context: ActionExecutionContext, operation: () => T) => {
    for (;;) {
      try { return await runtime.write(context.beforeEffect, operation); }
      catch (error) {
        if (!rediscover || error !== rediscover) throw error;
        owners = await readOwners();
      }
    }
  };
  const link = (pluginId: string) => `/projects/${encodeURIComponent(projectId)}/plugins/${encodeURIComponent(pluginId)}`;
  const reminders = createScheduleReminders({ db, projectId, schedule, describe: identity => {
    const current = owners.reminder(identity.pluginId);
    if (!current || current.installation_id !== identity.installationId) throw scheduleErrors.job_invalid("Reminder provider installation is not running", { key: "schedule.error.reminder-plugin-not-running" });
    return { title: current.title, link: link(identity.pluginId) };
  } });
  const operations = createScheduledOperations({ db, projectId, schedule, describe: identity => {
    const current = owners.operation(identity.pluginId); return current?.installationId === identity.installationId ? current : null;
  }, link });
  const ports = createScheduleActionPorts({ db, schedule,
    reminders: createScheduleReminderManagement({ db, projectId, schedule, currentInstallation: owners.reminder }),
    operations: createScheduledOperationManagement({ db, schedule, listedOperations,
      currentInstallation: id => owners.operation(id, refresh) }),
    readiness: async () => {
      // A round runs in the project's default directory (SSC-17). A project without directory services is not ready; refused or failed reads remain errors.
      const directories = await services.actions!.invoke(projectDirectoryActions.get, {}).catch(error => {
        if (error instanceof ActionError && error.code === "actions.dependency_missing") return null;
        throw error;
      });
      const workspace = directories?.directories.find(item => item.default) ?? null;
      return { model: services.model?.availability().available === true, workspace: workspace?.realpath_verified === true };
    },
  });
  const pluginId = (installId: string) => services.installations!.get(installId)?.plugin_id ?? null;
  const operationHandlers = createScheduledOperationActionHandlers(projectId, { ...operations, pluginId }, write);
  // Validate the exact public input before persisting a scheduled call; creation itself never invokes it.
  const add = operationHandlers.find(item => item.capability_id === scheduledOperationActions.add.capability_id)!;
  const original = add.handle;
  add.handle = bindActionHandler(scheduledOperationActions.add, async (input, context) => {
    const pluginId = context.plugin_install_id ? services.installations!.get(context.plugin_install_id)?.plugin_id ?? "" : "";
    const target = owners.operations(pluginId).get(input.operation);
    if (!target || owners.current(pluginId)?.install_id !== context.plugin_install_id) throw new ActionError("actions.forbidden", "Scheduled operation must belong to the calling installation", { text_key: "common.error.forbidden" });
    await services.actions!.dependencies!.check({ capability_id: target.capability_id, provider_id: target.provider.provider_id }, input.input ?? {});
    await caller.beforeEffect();
    return original(context, input);
  }).handle;
  return [...createScheduleActionHandlers(projectId, ports, write), ...createReminderActionHandlers(projectId, { ...reminders, pluginId }, write), ...operationHandlers,
    ...createScheduleRunsHandlers(projectId, { db, schedule, write })];
}
