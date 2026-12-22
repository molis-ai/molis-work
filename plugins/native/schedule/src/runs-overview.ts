import { assertRunsWindow, bindActionHandler, withinRunsWindow, type ActionHandlerBinding, type ScheduledRun } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindDirectoryListHandler } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { scheduleRunsActions } from "./action-schema.js";
import type { ScheduleRuntime } from "./runtime.js";
import { assertProject, SCHEDULE_PLUGIN_ID } from "./shared.js";
import { listOperations, listTasks } from "./store.js";

/** What comes next in this project, for the platform's lists: the directory beside the page, and the runs of every owner. */
export function createScheduleRunsHandlers(runtime: ScheduleRuntime, actions: typeof scheduleRunsActions): ActionHandlerBinding[] {
  const { projectId } = runtime;
  const coming = () => {
    const unknown = runtime.unknownIds();
    return [...listTasks(runtime.db).map(task => ({ id: task.task_id, title: task.title, kind: "task", next: runtime.next(task.task_id, task, unknown) })),
      ...listOperations(runtime.db).map(operation => ({ id: operation.operation_id, title: operation.title, kind: "operation", next: runtime.next(operation.operation_id, operation, unknown) }))]
      .filter((entry): entry is typeof entry & { next: string } => entry.next !== null).sort((a, b) => a.next.localeCompare(b.next));
  };
  return [
    bindDirectoryListHandler(actions.directoryList, caller => { assertProject(caller, projectId); return [{ rows: coming().map(({ id, title }) => ({ id, title, ...(runtime.isRunning(id) ? { state: "running" as const } : {}) })) }]; }),
    bindActionHandler(actions.overview, (input, caller) => {
      assertProject(caller, projectId);
      assertRunsWindow(input);
      const upcoming: ScheduledRun[] = coming().filter(entry => withinRunsWindow(entry.next, input)).map(entry => ({ run_id: `${entry.kind}:${entry.id}:${entry.next}`, title: entry.title, due_at: entry.next,
        project_id: projectId, open: { surface: SCHEDULE_PLUGIN_ID, id: entry.id }, needs: entry.kind === "task" ? ["model"] : [] }));
      return { source: { surface: SCHEDULE_PLUGIN_ID, title: t.text("schedule.runs.source-title") }, upcoming, missed: [], expired: 0 };
    }),
    // Missed times are never made up (user decision 2026-12-06 §5.3), so there is nothing to decide about one.
    bindActionHandler(actions.decide, (_input, caller) => { assertProject(caller, projectId); return { state: "gone" as const }; }),
  ];
}
