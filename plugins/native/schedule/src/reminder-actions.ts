import { reminderInput, cancelReminderInput, type ReminderInput, type CancelReminderInput } from "./action-schema.js";
import { objectSchema as object, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, type ActionSchema, type InferActionInput, type ActionHandlerBinding, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { scheduleFailure } from "./error.js";
import type { ReminderIdentity } from "./reminders.js";
import type { ScheduleActionWrite } from "./actions.js";

/** Schedule owns the declared reminder action provider. */
export const SCHEDULE_REMINDER_PROVIDER_ID = "schedule.reminders";

const define = <O>() => <const S extends ActionSchema>(capability_id: string, title: string, description: string, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(capability_id, "local_write", { title, description, audiences: ["plugin"],
    permissions: [], subject_kinds: [], execution: { timeout_ms: 10_000, cost: "none" },
    // Another plugin's alarm shows on Schedule's page and in the partition's upcoming runs.
    invalidates: ["self", "overview"], input_schema: input, output_schema: output });
/** Stable ids preserve already-published contracts; Schedule now owns their implementation and declaration. */
export const reminderActions = {
  add: define<{ reminderId: string }>()("reminders.add", "到点提醒", "Schedule an Inbox reminder without running plugin code. Run once or at a fixed daily or weekly interval. Limit 200 reminders per plugin in this project.",
    reminderInput,
    object({ reminderId: { type: "string" } })),
  cancel: define<{ cancelled: boolean }>()("reminders.cancel", "取消提醒", "Cancel a reminder owned by the calling plugin in this project. Return false for another plugin’s reminder or an already delivered one-time reminder.",
    cancelReminderInput, object({ cancelled: { type: "boolean" } })),
};
export const REMINDER_ACTIONS = Object.values(reminderActions);
export interface ReminderActionPorts {
  pluginId(installationId: string): string | null;
  add(identity: ReminderIdentity, input: ReminderInput): { reminderId: string };
  cancel(identity: ReminderIdentity, input: CancelReminderInput): { cancelled: boolean };
}
export function createReminderActionHandlers(projectId: string, ports: ReminderActionPorts,
  write: ScheduleActionWrite = async (caller, operation) => { await caller.beforeEffect(); return operation(); }): ActionHandlerBinding[] {
  const identity = (context: ActionExecutionContext): ReminderIdentity => {
    if (context.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Reminder belongs to a different project", { text_key: "common.error.forbidden" });
    if (context.audience !== "plugin" || !context.plugin_install_id) throw new ActionError("actions.forbidden", "Reminder requires a plugin caller with an installation", { text_key: "common.error.forbidden" });
    const pluginId = ports.pluginId(context.plugin_install_id);
    if (!pluginId) throw new ActionError("actions.forbidden", "Calling plugin installation not found", { text_key: "common.error.forbidden" });
    return { projectId, pluginId, installationId: context.plugin_install_id };
  };
  return [
    bindActionHandler(reminderActions.add, async (input, context) => {
      try { return await write(context, () => ports.add(identity(context), input)); } catch (error) { throw scheduleFailure(error); }
    }),
    bindActionHandler(reminderActions.cancel, async (input, context) => {
      try { return await write(context, () => ports.cancel(identity(context), input)); } catch (error) { throw scheduleFailure(error); }
    }),
  ];
}
