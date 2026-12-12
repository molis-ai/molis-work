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
  add: define<{ scheduleId: string }>()("schedules.add", "定时执行", "按时间运行当前安装自己的一项功能，可将结果放入收件箱；每天/每周为固定间隔，每个安装最多 20 条。尚未派出的工作会等待执行入口，结果未知的工作不会自动重跑",
    operationInput,
    object({ scheduleId: { type: "string" } })),
  cancel: define<{ cancelled: boolean }>()("schedules.cancel", "取消定时", "取消当前安装创建的定时操作；其他安装或已完成的一次性操作返回 false",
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
    if (context.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "定时操作不属于这个项目");
    if (context.audience !== "plugin" || !context.plugin_install_id) throw new ActionError("actions.forbidden", "定时操作需要真实的插件安装身份");
    const pluginId = ports.pluginId(context.plugin_install_id);
    if (!pluginId) throw new ActionError("actions.forbidden", "调用的插件安装不存在");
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
