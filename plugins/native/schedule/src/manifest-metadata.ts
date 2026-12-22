import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const SCHEDULE_UI_CONTRIBUTION_ID = "io.molis.work.native.schedule.ui.v1";

export const scheduleUiContribution: UiPageContribution = definePrimaryPageContribution(SCHEDULE_UI_CONTRIBUTION_ID, "Schedule");

const words = <const K extends string>(name: K) => [`schedule.actions.${name}.title`, `schedule.actions.${name}.description`] as const;
export const ACTION_TEXT = {
  "schedule.tasks.list": words("tasks-list"),
  "schedule.tasks.get": words("tasks-get"),
  "schedule.tasks.create": words("tasks-create"),
  "schedule.tasks.update": words("tasks-update"),
  "schedule.tasks.enabled": words("tasks-enabled"),
  "schedule.tasks.run": words("tasks-run"),
  "schedule.tasks.delete": words("tasks-delete"),
  "schedule.operations.recover": words("operations-recover"),
  "schedule.search.entries": words("search-entries"),
  "schedule.subject.read": words("subject-read"),
  "schedules.add": words("schedules-add"),
  "schedules.cancel": words("schedules-cancel"),
  "schedule.runs.overview": words("runs-overview"),
  "schedule.runs.decide": words("runs-decide"),
} as const;
