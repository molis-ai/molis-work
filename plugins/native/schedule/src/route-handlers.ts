import { type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SchedulePluginRouteHandler, SchedulePluginRouteResponse } from "./routes.js";
import { scheduleActions, type ScheduleTaskInput } from "./actions.js";
import { scheduleErrors } from "./error.js";
import { agentTaskGrantActions } from "@molis-ai/molis-work-contracts/services/agent-task-grants";
import { scheduleTaskReads } from "./task-grants.js";

export interface ScheduleRouteHandlerPorts {
  readonly actions: BoundActionClient;
  changed(): void;
}

/** HTTP adapts presentation and form parameters; validation and business work belong to actions. */
export function createScheduleRouteHandlers(options: ScheduleRouteHandlerPorts): Record<string, SchedulePluginRouteHandler> {
  const run = async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, status = 200): Promise<SchedulePluginRouteResponse> => {
    const body = await options.actions.invoke(definition, input);
    if (definition.operation === "command") options.changed();
    return { status, body };
  };
  const task = (body: Readonly<Record<string, unknown>>): ScheduleTaskInput => ({
    title: typeof body.title === "string" ? body.title : "",
    instructions: typeof body.instructions === "string" ? body.instructions : "",
    time: typeof body.time === "string" ? body.time : "",
    notify_important: body.notify_important !== false,
  });
  const enabled = (body: Readonly<Record<string, unknown>>) => typeof body.enabled === "boolean" ? body.enabled : null;
  return {
    "schedule.list": () => run(scheduleActions.list, {}),
    "schedule.readiness": () => run(scheduleActions.readiness, {}),
    // One read of the platform's grants for the whole list; the page shows each task's kind and what needs the person again.
    "schedule.grants": async () => ({ status: 200, body: { tasks: scheduleTaskReads(await options.actions.invoke(agentTaskGrantActions.list, {})) } }),
    "schedule.job.enabled": ({ params, request }) => {
      const value = enabled(request.body);
      if (value === null) throw scheduleErrors.job_invalid("请指定是否启用", undefined, { key: "schedule.error.enabled-missing" });
      if (!params.job_id) throw scheduleErrors.job_not_found("定时任务不存在", undefined, { key: "schedule.error.task-missing" });
      return run(scheduleActions.setJobEnabled, { job_id: params.job_id, enabled: value });
    },
    "schedule.reminder.recover": ({ params, request }) => run(scheduleActions.recoverReminder, {
      job_id: params.job_id ?? "",
      expected_installation_id: typeof request.body.expected_installation_id === "string" ? request.body.expected_installation_id : "",
      expected_generation: typeof request.body.expected_generation === "string" ? request.body.expected_generation : "",
    }),
    "schedule.reminder.reschedule": ({ params, request }) => run(scheduleActions.rescheduleReminder, {
      job_id: params.job_id ?? "", at: typeof request.body.at === "string" ? request.body.at : "",
    }),
    "schedule.reminder.delete": ({ params }) => run(scheduleActions.deleteReminder, { job_id: params.job_id ?? "" }),
    "schedule.operation.recover": ({ params, request }) => run(scheduleActions.recoverOperation, {
      operation_id: params.operation_id ?? "", decision: request.body.decision as "resume" | "retry" | "skip",
      expected_installation_id: request.body.expected_installation_id as string, expected_generation: request.body.expected_generation as string,
      ...typeof request.body.occurrence_due_at === "string" ? { occurrence_due_at: request.body.occurrence_due_at } : {},
    }),
    "schedule.task.create": ({ request }) => run(scheduleActions.createTask, task(request.body), 201),
    "schedule.task.update": ({ params, request }) => run(scheduleActions.updateTask, { ...task(request.body), task_id: params.task_id ?? "" }),
    "schedule.task.archive": ({ params }) => run(scheduleActions.archiveTask, { task_id: params.task_id ?? "" }),
    "schedule.task.enabled": ({ params, request }) => {
      const value = enabled(request.body);
      if (value === null) throw scheduleErrors.task_invalid("请指定是否启用", undefined, { key: "schedule.error.enabled-missing" });
      if (!params.task_id) throw scheduleErrors.task_not_found("定时任务不存在", undefined, { key: "schedule.error.task-missing" });
      return run(scheduleActions.setTaskEnabled, { task_id: params.task_id, enabled: value });
    },
    "schedule.task.open": ({ params }) => {
      if (!params.task_id) throw scheduleErrors.task_not_found("定时任务不存在", undefined, { key: "schedule.error.task-missing" });
      return run(scheduleActions.openTask, { task_id: params.task_id });
    },
  };
}
