import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";

/** Real ordinary-plugin contracts, shared by the page/MCP/typed and assistant legs. */
export const crossEntrySchedule = {
  create: scheduleActions.createTask,
  delete: scheduleActions.deleteTask,
  setEnabled: scheduleActions.setTaskEnabled,
  list: scheduleActions.list,
  missing: { code: "schedule.task_not_found", text_key: "schedule.error.task-missing" },
  path(projectId: string) { return `/projects/${encodeURIComponent(projectId)}/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/list`; },
  input(title: string, time: string) { return { title, instructions: "读当前项目的工作记录，给本人一条摘要。", time, notify_important: false }; },
};
export const crossEntryTodo = { create: todoActions.create, get: todoActions.get, status: todoActions.status, batch: todoActions.batch, conflict: "todo.conflict" };

export function isCrossEntryObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
