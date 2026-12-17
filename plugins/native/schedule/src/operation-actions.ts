import { operationInput, cancelOperationInput, type ScheduledOperationInput, type CancelOperationInput } from "./action-schema.js";
import { objectSchema as object, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, type ActionSchema, type InferActionInput, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { scheduleFailure } from "./error.js";
import type { ScheduledOperationIdentity } from "./operations.js";
import type { ScheduleActionWrite } from "./actions.js";

export const SCHEDULE_OPERATION_PROVIDER_ID = "schedule.operations";
const define = <O>() => <const S extends ActionSchema>(capability_id: string, title: string, description: string, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(capability_id, "local_write", { title, description, audiences: ["plugin"],
    permissions: [], subject_kinds: [], execution: { timeout_ms: 10_000, cost: "none" },
    // Another plugin's alarm shows on Schedule's page and in the partition's upcoming runs.
    invalidates: ["self", "overview"], input_schema: input, output_schema: output });
/** Stable capability ids and schemas preserve published plugin contracts. */
export const scheduledOperationActions = {
  add: define<{ scheduleId: string }>()("schedules.add", "定时执行", "Schedule the calling plugin’s own operation once or at a fixed daily or weekly interval. Optionally deliver results to Inbox. Limit 20 unfinished operations per plugin in this project. Pending runs wait for the operation to become available. Runs with unknown outcomes never retry automatically.",
    operationInput,
    object({ scheduleId: { type: "string" } })),
  cancel: define<{ cancelled: boolean }>()("schedules.cancel", "取消定时", "Cancel an operation scheduled by the calling plugin. Return false for a missing operation, one owned by another plugin or a completed one-time operation.",
    cancelOperationInput, object({ cancelled: { type: "boolean" } })),
};
export const SCHEDULE_OPERATION_ACTIONS = Object.values(scheduledOperationActions);
export interface ScheduledOperationActionPorts {
  pluginId(installationId: string): string | null;
  add(identity: ScheduledOperationIdentity, input: ScheduledOperationInput): { scheduleId: string };
  cancel(identity: ScheduledOperationIdentity, input: CancelOperationInput): { cancelled: boolean };
}
export function createScheduledOperationActionHandlers(projectId: string, ports: ScheduledOperationActionPorts,
  write: ScheduleActionWrite = async (caller, operation) => { await caller.beforeEffect(); return operation(); }): ActionHandlerBinding[] {
  const identity = (context: ActionExecutionContext): ScheduledOperationIdentity => {
    if (context.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Scheduled operation belongs to a different project", { text_key: "common.error.forbidden" });
    if (context.audience !== "plugin" || !context.plugin_install_id) throw new ActionError("actions.forbidden", "Scheduled operation requires a plugin caller with an installation", { text_key: "common.error.forbidden" });
    const pluginId = ports.pluginId(context.plugin_install_id);
    if (!pluginId) throw new ActionError("actions.forbidden", "Calling plugin installation not found", { text_key: "common.error.forbidden" });
    return { projectId, pluginId, installationId: context.plugin_install_id };
  };
  return [
    bindActionHandler(scheduledOperationActions.add, async (input, context) => {
      try { return await write(context, () => ports.add(identity(context), input)); } catch (error) { throw scheduleFailure(error); }
    }),
    bindActionHandler(scheduledOperationActions.cancel, async (input, context) => {
      try { return await write(context, () => ports.cancel(identity(context), input)); } catch (error) { throw scheduleFailure(error); }
    }),
  ];
}
