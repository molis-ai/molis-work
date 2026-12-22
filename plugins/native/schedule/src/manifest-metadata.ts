import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const SCHEDULE_UI_CONTRIBUTION_ID = "io.molis.work.native.schedule.ui.v1";

export const scheduleUiContribution: UiPageContribution = definePrimaryPageContribution(SCHEDULE_UI_CONTRIBUTION_ID, "Schedule");

export const ACTION_TEXT = {
  "schedule.tasks.list": ["schedule.actions.tasks-list.title", "schedule.actions.tasks-list.description"],
  "schedule.tasks.get": ["schedule.actions.tasks-get.title", "schedule.actions.tasks-get.description"],
  "schedule.tasks.create": ["schedule.actions.tasks-create.title", "schedule.actions.tasks-create.description"],
  "schedule.tasks.update": ["schedule.actions.tasks-update.title", "schedule.actions.tasks-update.description"],
  "schedule.tasks.enabled": ["schedule.actions.tasks-enabled.title", "schedule.actions.tasks-enabled.description"],
  "schedule.tasks.run": ["schedule.actions.tasks-run.title", "schedule.actions.tasks-run.description"],
  "schedule.tasks.delete": ["schedule.actions.tasks-delete.title", "schedule.actions.tasks-delete.description"],
  "schedule.operations.recover": ["schedule.actions.operations-recover.title", "schedule.actions.operations-recover.description"],
  "schedule.times.wake": ["schedule.actions.times-wake.title", "schedule.actions.times-wake.description"],
  "schedule.search.entries": ["schedule.actions.search-entries.title", "schedule.actions.search-entries.description"],
  "schedule.subject.read": ["schedule.actions.subject-read.title", "schedule.actions.subject-read.description"],
  "schedules.add": ["schedule.actions.schedules-add.title", "schedule.actions.schedules-add.description"],
  "schedules.cancel": ["schedule.actions.schedules-cancel.title", "schedule.actions.schedules-cancel.description"],
  "schedule.runs.overview": ["schedule.actions.runs-overview.title", "schedule.actions.runs-overview.description"],
  "schedule.runs.decide": ["schedule.actions.runs-decide.title", "schedule.actions.runs-decide.description"],
} as const;
