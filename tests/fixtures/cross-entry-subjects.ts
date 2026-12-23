import { SCHEDULE_PLUGIN_ID, scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import type { TestHome, TestProject } from "./test-home.js";
import { openActionPage } from "./page-actions.js";

/** Real ordinary-plugin contracts, shared by the page/MCP/typed and assistant legs. */
export const crossEntrySchedule = {
  create: scheduleActions.create,
  delete: scheduleActions.remove,
  setEnabled: scheduleActions.setEnabled,
  list: scheduleActions.list,
  missing: { code: "schedule.not_found", kind: "not_found", text_key: "schedule.error.task-missing" },
  page: (home: TestHome, project: TestProject) => openActionPage(home, project, SCHEDULE_PLUGIN_ID),
  /** Every scheduled item as the person has it. */
  async facts(home: TestHome, project: TestProject): Promise<ScheduleItem[]> {
    const answer = await home.host.actionClient(project.reference).invoke(await home.host.localPersonContext(project.reference), scheduleActions.list, {}) as { items: ScheduleItem[] };
    return answer.items;
  },
  input(title: string, at: Date) { return { title, instructions: "读当前项目的工作记录，给本人一条摘要。", at: at.toISOString() }; },
};
export const crossEntryTodo = { create: todoActions.create, get: todoActions.get, status: todoActions.status, batch: todoActions.batch, conflict: "todo.conflict" };

export function isCrossEntryObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
