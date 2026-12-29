import type { ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindTitleDirectoryHandler } from "@molis-ai/molis-work-plugin-sdk";
import type { ScheduleRuntime } from "./runtime.js";
import { assertProject, scheduleDirectoryAction } from "./shared.js";
import { listTasks } from "./store.js";

/** The directory beside the page: what is still to come in this project, soonest first. */
export function scheduleDirectoryHandler(runtime: ScheduleRuntime): ActionHandlerBinding {
  return bindTitleDirectoryHandler(scheduleDirectoryAction, caller => {
    assertProject(caller, runtime.projectId);
    const next = runtime.coming();
    const coming = listTasks(runtime.db).map(task => ({ id: task.task_id, title: task.title, next: next(task) }))
      .filter((entry): entry is typeof entry & { next: string } => entry.next !== null).sort((a, b) => a.next.localeCompare(b.next));
    return [{ rows: coming.map(({ id, title }) => ({ id, title })) }];
  });
}
