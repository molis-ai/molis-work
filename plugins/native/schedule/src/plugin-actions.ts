import {
  cancelOperationInput,
  cancelReminderInput,
  operationInput,
  reminderInput,
  type CancelOperationInput,
  type CancelReminderInput,
  type ReminderInput,
  type ScheduledOperationInput,
} from "./action-schema.js";
import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import {
  ActionError,
  bindActionHandler,
  type ActionDefinition,
  type ActionExecutionContext,
  type ActionHandlerBinding,
  type ActionSchema,
  type InferActionInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { assertProjectScope, scheduleFailure } from "./shared.js";
import type { ReminderIdentity } from "./reminders.js";
import type { ScheduledOperationIdentity } from "./operations.js";
import type { ScheduleActionWrite } from "./actions.js";

/** Schedule owns the declared reminder and scheduled-operation action providers. */
export const SCHEDULE_REMINDER_PROVIDER_ID = "schedule.reminders";
export const SCHEDULE_OPERATION_PROVIDER_ID = "schedule.operations";

const definePluginAction = <O>() => <const S extends ActionSchema>(capability_id: string, title: string, description: string, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(capability_id, "local_write", { title, description, audiences: ["plugin"],
    permissions: [], subject_kinds: [], execution: { timeout_ms: 10_000, cost: "none" },
    // Another plugin's alarm shows on Schedule's page and in the partition's upcoming runs.
    invalidates: ["self", "overview"], input_schema: input, output_schema: output });

/** Stable ids preserve already-published contracts; Schedule now owns their implementation and declaration. */
export const reminderActions = {
  add: definePluginAction<{ reminderId: string }>()("reminders.add", "到点提醒", "Schedule an Inbox reminder without running plugin code. Run once or at a fixed daily or weekly interval. Limit 200 reminders per plugin in this project.",
    reminderInput, object({ reminderId: { type: "string" } })),
  cancel: definePluginAction<{ cancelled: boolean }>()("reminders.cancel", "取消提醒", "Cancel a reminder owned by the calling plugin in this project. Return false for another plugin’s reminder or an already delivered one-time reminder.",
    cancelReminderInput, object({ cancelled: { type: "boolean" } })),
};
export const REMINDER_ACTIONS = Object.values(reminderActions);

/** Stable capability ids and schemas preserve published plugin contracts. */
export const scheduledOperationActions = {
  add: definePluginAction<{ scheduleId: string }>()("schedules.add", "定时执行", "Schedule the calling plugin’s own operation once or at a fixed daily or weekly interval. Optionally deliver results to Inbox. Limit 20 unfinished operations per plugin in this project. Pending runs wait for the operation to become available. Runs with unknown outcomes never retry automatically.",
    operationInput, object({ scheduleId: { type: "string" } })),
  cancel: definePluginAction<{ cancelled: boolean }>()("schedules.cancel", "取消定时", "Cancel an operation scheduled by the calling plugin. Return false for a missing operation, one owned by another plugin or a completed one-time operation.",
    cancelOperationInput, object({ cancelled: { type: "boolean" } })),
};
export const SCHEDULE_OPERATION_ACTIONS = Object.values(scheduledOperationActions);

interface PluginCallerIdentity { projectId: string; pluginId: string; installationId: string }
interface ScopedPluginActionPorts<AddIn, AddOut, CancelIn> {
  pluginId(installationId: string): string | null;
  add(identity: PluginCallerIdentity, input: AddIn): AddOut;
  cancel(identity: PluginCallerIdentity, input: CancelIn): { cancelled: boolean };
}

function createScopedPluginActionHandlers<AddIn, AddOut, CancelIn>(
  label: string,
  projectId: string,
  addDef: ActionDefinition<AddIn, AddOut>,
  cancelDef: ActionDefinition<CancelIn, { cancelled: boolean }>,
  ports: ScopedPluginActionPorts<AddIn, AddOut, CancelIn>,
  write: ScheduleActionWrite = async (caller, operation) => { await caller.beforeEffect(); return operation(); },
): ActionHandlerBinding[] {
  const identity = (context: ActionExecutionContext): PluginCallerIdentity => {
    assertProjectScope(context, projectId, `${label} belongs to a different project`);
    if (context.audience !== "plugin" || !context.plugin_install_id) {
      throw new ActionError("actions.forbidden", `${label} requires a plugin caller with an installation`, { text_key: "common.error.forbidden" });
    }
    const pluginId = ports.pluginId(context.plugin_install_id);
    if (!pluginId) throw new ActionError("actions.forbidden", "Calling plugin installation not found", { text_key: "common.error.forbidden" });
    return { projectId, pluginId, installationId: context.plugin_install_id };
  };
  return [
    bindActionHandler(addDef, async (input, context) => {
      try { return await write(context, () => ports.add(identity(context), input)); } catch (error) { throw scheduleFailure(error); }
    }),
    bindActionHandler(cancelDef, async (input, context) => {
      try { return await write(context, () => ports.cancel(identity(context), input)); } catch (error) { throw scheduleFailure(error); }
    }),
  ];
}

export interface ReminderActionPorts {
  pluginId(installationId: string): string | null;
  add(identity: ReminderIdentity, input: ReminderInput): { reminderId: string };
  cancel(identity: ReminderIdentity, input: CancelReminderInput): { cancelled: boolean };
}

export function createReminderActionHandlers(projectId: string, ports: ReminderActionPorts,
  write?: ScheduleActionWrite): ActionHandlerBinding[] {
  return createScopedPluginActionHandlers("Reminder", projectId, reminderActions.add, reminderActions.cancel, ports, write);
}

export interface ScheduledOperationActionPorts {
  pluginId(installationId: string): string | null;
  add(identity: ScheduledOperationIdentity, input: ScheduledOperationInput): { scheduleId: string };
  cancel(identity: ScheduledOperationIdentity, input: CancelOperationInput): { cancelled: boolean };
}

export function createScheduledOperationActionHandlers(projectId: string, ports: ScheduledOperationActionPorts,
  write?: ScheduleActionWrite): ActionHandlerBinding[] {
  return createScopedPluginActionHandlers("Scheduled operation", projectId, scheduledOperationActions.add, scheduledOperationActions.cancel, ports, write);
}
