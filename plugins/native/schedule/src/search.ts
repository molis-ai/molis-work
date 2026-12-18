import { SCHEDULE_PLUGIN_ID } from "./plugin-id.js";
import { bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, searchRevisionOf, searchText, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { scheduleErrors } from "./error.js";
import type { ScheduleConversationTaskView } from "./tasks.js";

const subjectReader = defineSubjectContextAction("schedule.subject.read", "schedule_task", "scheduled task", ["schedule:read"]);

/** Schedule's part in the system search: the person's conversation tasks, their instructions and what each run reported. */
export const scheduleSearchActions = {
  entries: defineSearchEntriesAction("schedule.search.entries", [{ kind: "schedule_task", title: "定时任务", surface: SCHEDULE_PLUGIN_ID, glyph: "workflow" }], "scheduled tasks", ["schedule:read"]),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};
const revisionOf = (task: ScheduleConversationTaskView) => searchRevisionOf([task.updated_at, String(task.turns.length), task.turns.at(-1)?.turn_id ?? ""]);
// A reader asked "when does it run" answers from the task itself: its clock and whether it is on come first.
const whenOf = (task: ScheduleConversationTaskView) => {
  const timing = task.repeat === "none" ? "单次 " + task.run_at : "每天 " + task.clock_label;
  return timing + " 运行" + (task.enabled ? "" : "（已停用）");
};
const contentOf = (task: ScheduleConversationTaskView) => [whenOf(task), task.instructions, ...task.turns.map(turn => turn.text)].filter(Boolean).join("\n\n");

/** `task` reads one task by id: the search index reads every task's content in turn, and must not read the whole list for each. */
export function createScheduleSearchHandlers(projectId: string, { tasks, task: taskOf }: {
  tasks(): readonly ScheduleConversationTaskView[];
  task(taskId: string): ScheduleConversationTaskView | null;
}): ActionHandlerBinding[] {
  const scoped = (caller: ActionCallContext) => { if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Schedule request targets a different project", { text_key: "common.error.forbidden" }); };
  return [
    bindSearchEntriesHandler(scheduleSearchActions.entries, caller => { scoped(caller); return tasks().map(task => ({
      subject: { kind: "schedule_task", id: task.task_id }, revision: revisionOf(task), title: task.title, summary: searchText(`${whenOf(task)} ${task.instructions}`, 600),
      updated_at: task.updated_at, content: "context" as const, open: { surface: SCHEDULE_PLUGIN_ID, id: task.task_id } })); }),
    bindActionHandler(scheduleSearchActions.subject, (input, caller) => {
      scoped(caller);
      const task = taskOf(input.subject_id);
      if (!task) throw scheduleErrors.task_not_found("Scheduled task not found", { key: "schedule.error.task-missing" });
      return subjectContextPage({ subject: { kind: "schedule_task", id: task.task_id }, revision: revisionOf(task), title: task.title, content: contentOf(task),
        open: { surface: SCHEDULE_PLUGIN_ID, id: task.task_id } }, input, caller);
    }),
  ];
}
