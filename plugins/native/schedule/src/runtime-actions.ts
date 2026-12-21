import { ActionError, bindActionHandler, type ActionExecutionContext, type ActionHandlerBinding, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginHostServices, PluginInstallationClient, PluginInstallationView } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { createScheduleActionHandlers, createScheduleActionPorts, scheduleActions } from "./actions.js";
import { createReminderActionHandlers, createScheduledOperationActionHandlers, scheduledOperationActions } from "./plugin-actions.js";
import { createScheduleReminderManagement, createScheduleReminders, type ReminderRecoveryInstallation } from "./reminders.js";
import { createScheduledOperationManagement, createScheduledOperations, listScheduledOperations, type OperationRecoveryInstallation } from "./operations.js";
import { scheduleErrors } from "./shared.js";
import type { ScheduleRuntime } from "./runtime-database.js";
import { createScheduleRunsHandlers } from "./missed-runs.js";

export type { ScheduleRuntime };

/** The public Runtime directory owns plugin UUID identity; the public action directory owns callable functions. */
export function scheduleInstallations(installations: PluginInstallationClient, observed: readonly PluginInstallationView[], views: readonly ActionView[]) {
  const current = (pluginId: string) => {
    const matches = installations.list().filter(item => item.plugin_id === pluginId && item.state === "running");
    return matches.length === 1 ? matches[0]! : null;
  };
  const reminder = (pluginId: string): ReminderRecoveryInstallation | null => {
    const record = current(pluginId);
    return record ? { installation_id: record.install_id, title: record.name, publisher: record.publisher_id } : null;
  };
  const operationsFor = (record: PluginInstallationView, refresh?: () => never): Map<string, ActionView> => {
    const before = observed.find(item => item.install_id === record.install_id && item.plugin_id === record.plugin_id);
    if (!before) return refresh ? refresh() : new Map();
    const groups = new Map<string, ActionView[]>();
    for (const view of views) {
      if (view.provider.plugin_id !== record.plugin_id || view.provider.plugin_install_id !== record.install_id || !view.availability.available) continue;
      const name = view.action.local_id ?? view.capability_id;
      const versions = groups.get(name) ?? []; versions.push(view); groups.set(name, versions);
    }
    const selected = new Map<string, ActionView>();
    for (const [name, matches] of groups) {
      // A name cannot silently choose between separate public functions/providers.
      if (new Set(matches.map(item => JSON.stringify([item.capability_id, item.provider.provider_id]))).size !== 1) continue;
      selected.set(name, matches[0]!);
    }
    return selected;
  };
  const operations = (pluginId: string) => {
    const record = current(pluginId);
    return record ? operationsFor(record) : new Map<string, ActionView>();
  };
  const operation = (pluginId: string, refresh?: () => never): OperationRecoveryInstallation | null => {
    const record = current(pluginId);
    if (!record) return null;
    const available = operationsFor(record, refresh);
    return available.size ? { installationId: record.install_id,
      title: record.name, publisher: record.publisher_id,
      operations: [...available].map(([id, view]) => ({ id, description: view.action.title })) } : null;
  };
  /**
   * Decision 70: plugin ownership follows its unique UUID (`plugin_id`). Dormant (`installed`) owners still deliver
   * scheduled reminders on cold due wake (`S-partition-wake-scope`), while disabled/uninstalled/failed owners stay blocked (`C-09`).
   */
  const matches = (pluginId: string) =>
    installations.list().filter(item => item.plugin_id === pluginId && (item.state === "running" || item.state === "installed")).length === 1;
  return { current, reminder, operation, operations, matches };
}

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
