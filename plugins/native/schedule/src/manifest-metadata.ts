import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

/** Everything Schedule tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const schedulePrompts: readonly PromptDeclaration[] = [
  { prompt_id: "schedule-base", kind: "agent", class: "editable", reply_language: "follow", layer: "base",
    title: { key: "schedule.agent-prompt.schedule-base.title" } },
  { prompt_id: "schedule-reader", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "schedule.agent-prompt.schedule-reader.title" } },
];

/**
 * Every round runs this read-only role: project files through its host tools and, by the space's default, the project's read
 * queries through the available read actions. There is no per-task grant (D-23).
 */
export const SCHEDULE_READER_ROLE = "reader";

export const scheduleAgentManifest: AgentManifest = {
  roles: [
    {
      role_id: SCHEDULE_READER_ROLE,
      name: "只读执行",
      execution: "read-only",
      prompts: ["schedule-base", "schedule-reader"],
      host_tools: ["read-file", "search"],
    },
  ],
};

export const SCHEDULE_UI_CONTRIBUTION_ID = "io.molis.work.native.schedule.ui.v1";

export const scheduleUiDescriptor: UiContributionDeclaration = {
  contribution_id: SCHEDULE_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Schedule",
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [],
};

export const scheduleUiContribution: UiPageContribution = { descriptor: scheduleUiDescriptor };

export const ACTION_TEXT = {
  "schedule.round.report": ["schedule.actions.round-report.title", "schedule.actions.round-report.description"],
  "schedule.tasks.list": ["schedule.actions.tasks-list.title", "schedule.actions.tasks-list.description"],
  "schedule.reminders.list": ["schedule.actions.reminders-list.title", "schedule.actions.reminders-list.description"],
  "schedule.tasks.readiness": ["schedule.actions.tasks-readiness.title", "schedule.actions.tasks-readiness.description"],
  "schedule.tasks.create": ["schedule.actions.tasks-create.title", "schedule.actions.tasks-create.description"],
  "schedule.tasks.update": ["schedule.actions.tasks-update.title", "schedule.actions.tasks-update.description"],
  "schedule.tasks.delete": ["schedule.actions.tasks-delete.title", "schedule.actions.tasks-delete.description"],
  "schedule.tasks.enabled": ["schedule.actions.tasks-enabled.title", "schedule.actions.tasks-enabled.description"],
  "schedule.tasks.open": ["schedule.actions.tasks-open.title", "schedule.actions.tasks-open.description"],
  "schedule.jobs.enabled": ["schedule.actions.jobs-enabled.title", "schedule.actions.jobs-enabled.description"],
  "schedule.reminders.reschedule": ["schedule.actions.reminders-reschedule.title", "schedule.actions.reminders-reschedule.description"],
  "schedule.reminders.delete": ["schedule.actions.reminders-delete.title", "schedule.actions.reminders-delete.description"],
  "schedule.operations.recover": ["schedule.actions.operations-recover.title", "schedule.actions.operations-recover.description"],
  "schedule.search.entries": ["schedule.actions.search-entries.title", "schedule.actions.search-entries.description"],
  "schedule.subject.read": ["schedule.actions.subject-read.title", "schedule.actions.subject-read.description"],
  "reminders.add": ["schedule.actions.reminders-add.title", "schedule.actions.reminders-add.description"],
  "reminders.cancel": ["schedule.actions.reminders-cancel.title", "schedule.actions.reminders-cancel.description"],
  "schedules.add": ["schedule.actions.schedules-add.title", "schedule.actions.schedules-add.description"],
  "schedules.cancel": ["schedule.actions.schedules-cancel.title", "schedule.actions.schedules-cancel.description"],
  "schedule.task.wakeup": ["schedule.actions.task-wakeup.title", "schedule.actions.task-wakeup.description"],
  "schedule.reminder.wakeup": ["schedule.actions.reminder-wakeup.title", "schedule.actions.reminder-wakeup.description"],
  "schedule.operation.wakeup": ["schedule.actions.operation-wakeup.title", "schedule.actions.operation-wakeup.description"],
  "schedule.runs.overview": ["schedule.actions.runs-overview.title", "schedule.actions.runs-overview.description"],
  "schedule.runs.decide": ["schedule.actions.runs-decide.title", "schedule.actions.runs-decide.description"],
} as const;

export const SCHEDULE_STYLES = `
  .schedule-stage-chrome { pointer-events: auto; }
  /* 「显示更多」 ends the list, under the last page it read. */
  .schedule-more { align-self: center; margin: 8px auto 16px; display: flex; }
  [data-schedule-operation-input], [data-operation-review-input] {
    white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto;
    font: 12px/1.6 var(--font-mono, monospace); color: var(--muted);
  }
  .schedule-task-detail {
    display: flex; flex-direction: column; min-height: 0; overflow: hidden;
  }
  .schedule-task-detail > .mw-detail-header { flex: none; padding: 0 24px 12px; }
  .schedule-task-detail > .mw-detail-header h1 { margin: 0; font-size: 15px; font-weight: var(--weight-title, 600); }
  .schedule-task-detail > .mw-detail-header p { margin: 8px 0 0; color: var(--muted); font-size: 12px; }
  .schedule-thread {
    flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;
    display: flex; flex-direction: column; gap: 16px;
    padding: 4px 24px 32px; max-width: 720px;
  }
  .schedule-turn { display: flex; flex-direction: column; gap: 8px; }
  .schedule-turn header {
    display: flex; align-items: baseline; gap: 8px; color: var(--muted); font-size: 11px;
  }
  .schedule-turn header time { margin-left: auto; font-variant-numeric: tabular-nums; color: var(--faint); }
  .schedule-turn p {
    margin: 0; color: var(--ink); font-size: 13px; line-height: 1.6; white-space: pre-wrap;
  }
  .schedule-turn--system p { color: var(--muted); }
  .schedule-task-detail > .mw-action-status { margin: 0 24px 16px; }
  /* A skipped reminder's new time: the note that explains it, then the page's calendar and a time box, then its 重新定时 button. */
  .schedule-reschedule-note { margin: 0 0 8px; }
  .schedule-reschedule { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px 24px; margin: 0 0 12px; }
  .schedule-reschedule__time { display: flex; flex-direction: column; gap: 6px; }
  /* A day out of bounds (gone by, or more than a year away) is shown but cannot be picked. */
  .schedule-calendar .mw-calendar__day:disabled { color: var(--faint); background: transparent; cursor: default; }
  /* A time of day the page asks for itself (not the system's field): the box, then three times a press away. */
  .schedule-clock { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .schedule-clock__box { flex: none; width: 88px; font-variant-numeric: tabular-nums; }
  /* A one-off task's day and time, said in the form where the daily time would be. */
  .schedule-once-at { margin: 0; font-size: 13px; line-height: 1.55; color: var(--ink); }
  /* New and edit, in the detail pane where the task will be (no dialog). */
  .schedule-task-form { display: flex; flex-direction: column; min-height: 0; overflow: auto; }
  .schedule-task-form .mw-form { height: auto; max-width: 640px; }
  .schedule-task-form .mw-form__header, .schedule-task-form .mw-form__body { padding-top: 8px; }
  body.immersive-workbench .plugin-stage-workspace > .schedule-task-form { flex: 1; min-height: 0; }
  body.immersive-workbench .plugin-stage-workspace > .schedule-task-detail {
    flex: 1; min-height: 0; overflow: hidden;
  }
`;
