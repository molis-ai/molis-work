import type { ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindDirectoryListHandler } from "@molis-ai/molis-work-plugin-sdk";
import { scheduleDirectoryAction } from "./action-schema.js";
import type { ScheduleRuntime } from "./runtime.js";
import { assertProject } from "./shared.js";
import { listTasks } from "./store.js";

/** The directory beside the page: what is still to come in this project, soonest first. */
export function scheduleDirectoryHandler(runtime: ScheduleRuntime): ActionHandlerBinding {
  return bindDirectoryListHandler(scheduleDirectoryAction, caller => {
    assertProject(caller, runtime.projectId);
    const next = runtime.coming();
    const coming = listTasks(runtime.db).map(task => ({ id: task.task_id, title: task.title, next: next(task) }))
      .filter((entry): entry is typeof entry & { next: string } => entry.next !== null).sort((a, b) => a.next.localeCompare(b.next));
    return [{ rows: coming.map(({ id, title }) => ({ id, title })) }];
  });
}
