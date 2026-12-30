import { defineSearchEntriesAction, defineSubjectContextAction, type ActionDefinition, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type PartitionPluginDatabaseDeclaration, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { assistantScheduledActions, type AssistantScheduledTaker } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { automaticActions, type AutomaticReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { createActionDefinition, definePrimaryPageContribution, defineSelfRunningAction, localizeManifestActions, objectSchema as object, withResultItems, type ActionShape, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { scheduleTracking } from "./replication.js";
import { schedulePrompts, scheduleSentenceAction } from "./sentence.js";
import { SCHEDULE_PLUGIN_ID, SCHEDULE_RECONCILE_JOB, createTaskInput, handTo, id, listInput, scheduleDirectoryAction, text, timing, updateTaskInput, wakeInput, type ScheduleHand, type ScheduleTiming } from "./shared.js";
import type { ScheduleProblem } from "./store.js";

export { SCHEDULE_PLUGIN_ID } from "./shared.js";

/** One time of a task, as a page shows it. A missed one was never started. `reply`: the conversation's last answer, when asked for. */
export interface ScheduleRunView {
  due_at: string; state: "running" | "waiting" | "succeeded" | "failed" | "missed" | "gone";
  work_id: string | null; problem: ScheduleProblem | null; reply: string | null;
}
/** A row of the one table: what is to be done, when, and how the last time went. */
export interface ScheduleItem extends ScheduleTiming {
  id: string; title: string; next_at: string | null;
  /** `ended`: no time is left. */
  state: "on" | "paused" | "ended"; updated_at: string;
  instructions: string; subject: { kind: string; id: string } | null;
  /** The plugin that set the task for the person; null when the person or an AI did. */
  set_by: string | null;
  /** Whom the person chose to make the changes; null when its times only read. The Assistant keeps it. */
  hand_to: ScheduleHand | null;
  runs: ScheduleRunView[];
}
/** Who can make the changes of a task. `lets`: the person lets the Assistant's work go there for good; until then its times only read. `problem`: why it can take none now. */
export type ScheduleTaker = AssistantScheduledTaker;
/** A task that was written. `lets` comes with one that is handed on, where an Agent wrote it: false, and its times only read for now. */
export interface ScheduleWritten { item: ScheduleItem; lets?: boolean }

const nullable = <S extends ActionSchema>(schema: S) => ({ anyOf: [schema, { type: "null" }] }) as const;
const problem = nullable({ type: "object" });
const run = object({ due_at: text, state: { enum: ["running", "waiting", "succeeded", "failed", "missed", "gone"] }, work_id: nullable(text), problem, reply: nullable(text) });
const item = object({ id, title: text, run_at: nullable(text), repeat: nullable(timing.repeat), next_at: nullable(text), state: { enum: ["on", "paused", "ended"] }, updated_at: text,
  instructions: text, subject: nullable(object({ kind: id, id })), set_by: nullable(id), hand_to: nullable(handTo), runs: { type: "array", items: run } });

const READ = ["schedule:read"], WRITE = ["schedule:write"];
const upcoming = { invalidates: ["self", "search", "overview"], result_subject: { id: "item.id", revision: "item.updated_at" } } as const;
/** Its times ran, or one was decided about: the task is what it was, so its answer names it without a new version. */
const ran = { invalidates: upcoming.invalidates, result_subject: { id: "item.id" } } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  options: Pick<Partial<ActionDefinition["action"]>, "audiences" | "plugin" | "invalidates" | "result_subject" | "removes_subject" | "input_subject" | "scheduling" | "execution"> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`schedule.${name}`, operation, { title, description, audiences: ["user", "workflow", "agent", "mcp"],
    permissions: operation === "query" ? READ : WRITE, subject_kinds: ["schedule_task"], input_schema: input, output_schema: output, ...options });

/** What others run by themselves is theirs: an id here is of another owner's work, never of a task kept here. */
const OTHERS = { result_subject: false } as const;
const PAGE_ONLY = { audiences: ["user"], plugin: false, scheduling: "concurrent", execution: { cost: "none" } } as const satisfies Parameters<ReturnType<typeof define>>[6];

const written = object({ item, lets: { type: "boolean", description: "Only where the task has hand_to: false when the person does not let the Assistant's work go there, so its times only read for now." } }, ["item"]);
const subjectReader = defineSubjectContextAction("schedule.subject.read", "schedule_task", "scheduled task", READ);
export const scheduleActions = {
  list: withResultItems(define<{ items: readonly ScheduleItem[]; next_cursor: string | null; model_ready: boolean }>()("tasks.list", "定时列表",
    "List what is set to run in this project: the person's tasks for the Assistant, the soonest first, each with its last run. With subject, list only the tasks about that object, with their recent runs and the last reply.", "query",
    listInput, object({ items: { type: "array", items: item }, next_cursor: nullable(text), model_ready: { type: "boolean" } })), { list: "items", id: "id", title: "title" }),
  // The page's way to what the others run: the platform's one table, asked as the person (`actions:delegate`). Anyone but the page asks the platform.
  others: define<AutomaticReadResult>()("others.read", "别处会自己跑的事", "Read what everyone else in this project runs by itself, for the Schedule page.", "query", automaticActions.read.action.input_schema!, automaticActions.read.action.output_schema!, PAGE_ONLY),
  stopOther: define<{ stopped: true }>()("others.stop", "停下别处的一件", "Stop one of them from running by itself, for the Schedule page. Its owner turns it on again.", "local_write", automaticActions.stop.action.input_schema!, automaticActions.stop.action.output_schema!, { ...PAGE_ONLY, ...OTHERS }),
  hold: define<{ held_until: string | null }>()("others.hold", "一起停一阵", "Hold back all this project does by itself until a time, or let it go on, for the Schedule page.", "local_write", automaticActions.hold.action.input_schema!, automaticActions.hold.action.output_schema!, { ...PAGE_ONLY, ...OTHERS, invalidates: upcoming.invalidates }),
  running: defineSelfRunningAction("schedule.tasks.running", "会自己跑的定时", READ),
  get: define<{ item: ScheduleItem }>()("tasks.get", "查看一个定时", "Read one scheduled task by ID with its recent runs, missed ones included, and the last conversation's reply.", "query", object({ id }), object({ item })),
  takers: define<{ takers: readonly ScheduleTaker[] }>()("takers.list", "谁能动手改", "List the plugins that can make the changes a scheduled task needs in this project (hand_to), with their folders and whether the person already lets the Assistant's work go there.", "query", object({}, []),
    assistantScheduledActions.takers.action.output_schema!, { audiences: ["user", "agent"], result_subject: false }),
  create: define<ScheduleWritten>()("tasks.create", "新建定时",
    "Have the Assistant do something at a time. Each time opens a conversation of its own in this project, whose unattended round only reads: when the person wants something changed at that time, name in hand_to the plugin that makes the changes. Give at to run once or repeat to run by a rule. Missed times are not made up. To come back to the conversation you are in, use assistant.followups.add instead.", "local_write", createTaskInput, written, upcoming),
  update: define<ScheduleWritten>()("tasks.update", "修改定时", "Change only the given fields of a scheduled task. A new time or rule also turns a paused or ended one on.", "local_write", updateTaskInput, written, { ...upcoming, input_subject: { id: "task_id" } }),
  let: define<ScheduleWritten>()("tasks.let", "允许到点动手改", "Ask the person to let the Assistant's work go to the plugin chosen for this task, for the Schedule page. Waits for their answer.", "local_write", object({ id }), written, { ...PAGE_ONLY, ...ran }),
  setEnabled: define<{ item: ScheduleItem }>()("tasks.enabled", "停用或启用定时", "Turn a scheduled task off or on again. One whose single time has passed needs a new time first.", "local_write",
    object({ id, enabled: { type: "boolean" } }), object({ item }), upcoming),
  run: define<{ item: ScheduleItem }>()("tasks.run", "现在跑一次", "Carry out a scheduled task once now, in a conversation of its own. Its schedule stays as it is.", "local_write", object({ id }), object({ item }), { ...ran, scheduling: "concurrent", execution: { cost: "metered" } }),
  remove: define<{ deleted: true }>()("tasks.delete", "删除定时", "Permanently delete a scheduled task and the list of its runs. The conversations it opened stay. This cannot be undone.", "destructive",
    object({ id }), object({ deleted: { const: true } }), { invalidates: upcoming.invalidates, removes_subject: true }),
  entries: defineSearchEntriesAction("schedule.search.entries", [{ kind: "schedule_task", title: "Scheduled task", title_text: { key: "schedule.search.task-kind" }, surface: SCHEDULE_PLUGIN_ID, glyph: "workflow", watchable: true }], "scheduled tasks", READ),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

/** A time came: the platform wakes Schedule, and Schedule does what is due inside an action of its own, so that it is recorded and may call others. */
export const scheduleWakeAction = createActionDefinition<InferActionInput<typeof wakeInput>, { taken: true }>("schedule.times.wake", "local_write", { title: "到点办事", description: "The platform woke Schedule for one of its times: carry out what is due then.",
  audiences: ["plugin"], permissions: [...WRITE, "notifications:write"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, invalidates: ["self", "overview"], input_schema: wakeInput, output_schema: object({ taken: { const: true } }) });
export const SCHEDULE_ACTIONS: readonly ActionDefinition[] = [...Object.values(scheduleActions), scheduleWakeAction];

/**
 * Schedule's own library in each partition: what the person set to be done and when, and one row for each time that came. The times
 * themselves are the platform's (`services.due`): there is no clock and no next time stored here. A conversation a time opened is the
 * Assistant's; its row keeps only which one.
 */
const SCHEDULE_SCHEMA = `
  CREATE TABLE schedule_tasks (
    task_id TEXT PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL, run_at TEXT, repeat TEXT,
    subject_kind TEXT, subject_id TEXT, set_by TEXT, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    CHECK ((run_at IS NULL) <> (repeat IS NULL))
  );
  CREATE INDEX schedule_tasks_subject ON schedule_tasks (subject_kind, subject_id);
  CREATE TABLE schedule_runs (
    timer_id TEXT NOT NULL, due_at TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('starting', 'opened', 'failed')),
    work_id TEXT, problem TEXT, started_at TEXT NOT NULL, finished_at TEXT,
    PRIMARY KEY (timer_id, due_at)
  );
  CREATE TABLE schedule_pending_notifications (key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
`;

export const SCHEDULE_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1,
  schema: SCHEDULE_SCHEMA,
  read_permission: "storage:private",
  write_permission: "storage:private",
  deletion: { label: { key: "schedule.project-deletion.data" }, order: 65 },
};

export const SCHEDULE_UI_CONTRIBUTION_ID = "io.molis.work.native.schedule.ui.v1";

export const scheduleUiContribution: UiPageContribution = definePrimaryPageContribution(SCHEDULE_UI_CONTRIBUTION_ID, "Schedule");

const ACTION_TEXT = {
  "schedule.tasks.list": ["schedule.actions.tasks-list.title", "schedule.actions.tasks-list.description"],
  "schedule.tasks.get": ["schedule.actions.tasks-get.title", "schedule.actions.tasks-get.description"],
  "schedule.tasks.create": ["schedule.actions.tasks-create.title", "schedule.actions.tasks-create.description"],
  "schedule.tasks.update": ["schedule.actions.tasks-update.title", "schedule.actions.tasks-update.description"],
  "schedule.takers.list": ["schedule.actions.takers-list.title", "schedule.actions.takers-list.description"],
  "schedule.tasks.let": ["schedule.actions.tasks-let.title", "schedule.actions.tasks-let.description"],
  "schedule.tasks.enabled": ["schedule.actions.tasks-enabled.title", "schedule.actions.tasks-enabled.description"],
  "schedule.tasks.run": ["schedule.actions.tasks-run.title", "schedule.actions.tasks-run.description"],
  "schedule.tasks.delete": ["schedule.actions.tasks-delete.title", "schedule.actions.tasks-delete.description"],
  "schedule.others.read": ["schedule.actions.others-read.title", "schedule.actions.others-read.description"],
  "schedule.others.stop": ["schedule.actions.others-stop.title", "schedule.actions.others-stop.description"],
  "schedule.others.hold": ["schedule.actions.others-hold.title", "schedule.actions.others-hold.description"],
  "schedule.tasks.running": ["schedule.actions.tasks-running.title", "schedule.actions.tasks-running.description"],
  "schedule.sentence.read": ["schedule.actions.sentence-read.title", "schedule.actions.sentence-read.description"],
  "schedule.times.wake": ["schedule.actions.times-wake.title", "schedule.actions.times-wake.description"],
  "schedule.search.entries": ["schedule.actions.search-entries.title", "schedule.actions.search-entries.description"],
  "schedule.subject.read": ["schedule.actions.subject-read.title", "schedule.actions.subject-read.description"],
} as const;

/** The Schedule page: one table of what runs by itself, its owners' too, with the open row unfolded in it (`docs/design/redesign-1224`, 自动). */
export const SCHEDULE_STYLES = `
  .sch { --sch-when: 96px; container-type: inline-size; height: 100%; min-height: 0; background: var(--paper); color: var(--ink); }
  :root:not(:lang(zh)) .sch { --sch-when: 124px; }
  .sch-main { height: 100%; overflow: auto; padding-block: 32px 40px; padding-inline: var(--mw-page-insets, max(24px, 50% - 340px)); }
  /* Leave the heading and any pause notice in place. Auto margins become zero in a short pane so the whole invitation can scroll. */
  .sch-main:has([data-schedule-list] > .mw-empty) {
    display: flex; flex-direction: column;
    [data-schedule-list] { flex: 1 0 auto; display: flex; flex-direction: column; }
    .mw-empty {
      margin-block: auto; justify-items: center; text-align: center;
      > p { max-width: 34em; color: var(--muted); }
      > .mw-btn { margin-block-start: 16px; }
    }
  }
  :is(.sch-group, .sch-panel) > h2 { margin: 0 0 4px; color: var(--ink-soft); font-size: 12px; font-weight: 600; }
  .sch-group { margin-block-start: 24px; }
  .sch-rows { margin: 0 -10px; padding: 0; list-style: none; }
  .sch-row {
    display: grid; grid-template-columns: var(--sch-when) minmax(0, 1fr) auto 92px; align-items: center; gap: 4px; width: 100%; min-height: 42px; padding: 6px 10px; border: 0; border-radius: var(--r-row, 8px); background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: start; cursor: pointer;
    transition: background-color var(--dur-hover) var(--ease-quint);
    &:hover { background: var(--nav-hover); } &[aria-expanded="true"] { background: var(--nav-active); } &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
    > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  }
  .sch-when { color: var(--ink-soft); font-variant-numeric: tabular-nums; }
  .sch-title { font-size: 14px; font-weight: 500; }
  .sch-last { max-width: 200px; padding-inline: 12px; color: var(--muted); text-align: end; &[data-warn] { color: var(--amber); } }
  .sch-who { display: flex; align-items: center; justify-content: end; gap: 6px; color: var(--muted); svg { flex: none; width: 15px; height: 15px; } span { overflow: hidden; text-overflow: ellipsis; } }
  .sch-open { padding: 4px 10px 16px calc(var(--sch-when) + 14px); }
  .sch-more { margin-block: 16px; text-align: center; }

  .sch-panel {
    display: grid; gap: 10px; animation: sch-unfold var(--dur-move) var(--ease-quint); > * { min-width: 0; margin: 0; } p { font-size: 13px; line-height: 1.6; }
    &[inert] { opacity: .6; }
  }
  /* What is being written is one card, a new one above the list and a change in its row. */
  .sch-open:has(.sch-form) { padding-inline: 0; }
  .sch-new:not(:empty), .sch-open:has(.sch-form) { margin-block-start: 16px; }
  .sch-new:not(:empty), .sch-panel:has(.sch-form):not(.sch-new > *) { padding: 20px 24px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); }
  @keyframes sch-unfold { from { opacity: 0; transform: translateY(-4px); } }
  @media (prefers-reduced-motion: reduce) { .sch-panel { animation: none; } .sch-row { transition: none; } }
  .sch-sentence { display: flex; align-items: center; gap: 8px; .mw-input-group { flex: 1; min-width: 0; } }
  .sch-read { display: grid; gap: 4px; padding: 14px 16px; border-radius: var(--r-control); background: var(--surface-soft); p { margin: 0; overflow-wrap: anywhere; } b { font-size: 14px; font-weight: 600; } .sch-acts { margin-block-start: 8px; } }
  .sch-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; &[data-end] { justify-content: end; margin-block-start: 12px; > .mw-action-status { flex: 1 1 200px; margin: 0; } } }
  .sch-muted { color: var(--muted); font-size: 13px; }
  .sch-said { padding: 10px 14px; border-radius: var(--r-control); background: var(--surface-soft); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
  .sch-panel details { color: var(--ink-soft); font-size: 12px; summary { cursor: pointer; } pre { max-height: 220px; margin: 8px 0 0; padding: 12px; overflow: auto; border-radius: var(--r-control); background: var(--surface-soft); font: 12px/1.6 var(--font-mono, monospace); overflow-wrap: anywhere; white-space: pre-wrap; } }
  .sch-runs { display: grid; gap: 2px; padding: 0; list-style: none; li { display: flex; align-items: baseline; gap: 10px; min-height: 28px; font-size: 13px; > svg { flex: none; align-self: start; width: 14px; height: 14px; margin-block-start: 3px; color: var(--muted); } > span { flex: 1; min-width: 0; } } time { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; } small { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; color: var(--muted); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; } }
  .sch-form { display: grid; gap: 16px; }
  /* Two borderless lines, as a new Goal is written: a pen line under the one the caret is in. */
  .sch-write { display: grid; gap: 2px; }
  .sch-write > * {
    box-sizing: border-box; width: 100%; margin: 0; padding: 6px 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; color: var(--ink); font: inherit;
    transition: box-shadow var(--dur-move) var(--ease-quint);
    &::placeholder { color: var(--faint); opacity: 1; }
    &:is(:focus, :focus-visible) { background: transparent; box-shadow: inset 0 -1px 0 var(--control-ring); }
    &[aria-invalid] { box-shadow: inset 0 -1px 0 var(--red); }
  }
  /* The pen line is the focus mark here. Forced colors drop shadows, so the platform's own frame stays there. */
  @media not (forced-colors: active) { .sch-write > * { --focus-stroke: 0 none; } }
  .sch-write__name { font-size: 20px; font-weight: var(--weight-title, 600); line-height: 1.4; letter-spacing: -.01em; }
  .sch-write__words { min-height: calc(3lh + 12px); font-size: 14px; line-height: 1.7; }
  .sch-props { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 20px; }
  .sch-prop { display: contents; }
  .sch-prop__name { color: var(--muted); font-size: 13px; line-height: 32px; }
  .sch-prop__value {
    display: flex; flex-wrap: wrap; align-items: start; gap: 8px; min-width: 0; font-size: 13px;
    > .mw-toggle-group { margin-inline-start: auto; }
    > :is(.mw-select, .mw-select-picker) { width: auto; max-width: 100%; }
    > small { color: var(--muted); font-size: 12px; line-height: 32px; }
  }
  .sch-prop-note { grid-column: 1 / -1; margin: 0; }
  .sch-repeat { flex: 1 1 0; min-width: min(100%, 200px); }
  .sch-panel .sch-repeat { color: var(--ink); font-size: 13px; }
  .sch-repeat > summary { display: flex; align-items: center; gap: 8px; box-sizing: border-box; width: fit-content; max-width: 100%; min-height: 32px; padding: 4px 12px; border: 1px solid var(--control-border); border-radius: var(--r-control); background: var(--paper); cursor: pointer; }
  .sch-repeat > summary svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
  .sch-repeat[open] > summary { margin-block-end: 12px; svg { transform: rotate(180deg); } }
  /* The line that opens it says the rule already. */
  .sch-form .mw-rec-title { display: none; }
  .sch-form .mw-toggle-group { flex-wrap: wrap; max-width: 100%; height: auto; }
  .sch-form .mw-rec-week { flex-wrap: wrap; }
  @container plugin-stage (max-width: 760px) {
    .sch-form :is(.mw-toggle-group .mw-toggle, .mw-rec-day) { min-width: var(--compact-h); min-height: var(--compact-h); }
  }
  @media (pointer: coarse) {
    .sch-form :is(.mw-toggle-group .mw-toggle, .mw-rec-day) { min-width: 44px; min-height: 44px; }
  }
  .sch-once { display: flex; flex-wrap: wrap; gap: 8px; .mw-input { width: auto; } }

  .sch-hand { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; color: var(--ink-soft); &[data-warn] { color: var(--amber); } }
  .sch-notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-block-start: 16px; padding: 14px 18px; border-radius: var(--r-card); background: var(--surface-soft); > div { flex: 1 1 240px; min-width: 0; } b { font-size: 14px; font-weight: 600; } p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; } }
  .sch-unread { margin-block-start: 16px; }

  /* By the pane's width: beside another page it is as narrow as on a phone, and a row says its time and its last result under its name. */
  @container (max-width: 620px) {
    .sch-main { padding-block: 16px 32px; padding-inline: var(--mw-page-insets, 16px); }
    .sch-rows { margin-inline: 0; }
    .sch-row { padding-inline: 8px; grid-template: "title who" auto "when last" auto / minmax(0, 1fr) auto; gap: 2px 12px; min-height: 52px; }
    .sch-title { grid-area: title; } .sch-who { grid-area: who; } .sch-when { grid-area: when; color: var(--muted); } .sch-last { grid-area: last; padding: 0; }
    .sch-open { padding-inline: 8px; }
    .sch-new:not(:empty), .sch-panel:has(.sch-form):not(.sch-new > *) { padding: 16px; }
    /* Each name stands over its value, and the choice of once or again beside the name: what opens has the whole width. */
    .sch-props { grid-template-columns: minmax(0, 1fr); gap: 16px; }
    .sch-prop { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 6px 8px; }
    .sch-prop__name { line-height: 20px; }
    .sch-prop__value { display: contents; > * { grid-column: 1 / -1; justify-self: start; } > .sch-repeat { justify-self: stretch; } > .mw-toggle-group { grid-area: 1 / 2; } > small { line-height: 1.6; } }
  }
`;

export const scheduleManifest: PluginManifest = {
  plugin_uuid: SCHEDULE_PLUGIN_ID,
  prompts: schedulePrompts,
  name: "Schedule", name_text: { key: "schedule.directory.name" },
  summary: "Have the Assistant do something at a set time, once or repeating.", summary_text: { key: "schedule.directory.summary" },
  market: { category: "automate" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "storage:private", reason: "保存这个项目里定好要办的事和每次的结果", reason_text: { key: "schedule.permission.storage-private.reason" } },
    { permission: "schedule:read", reason: "读取这个项目的定时", reason_text: { key: "schedule.permission.schedule-read.reason" } },
    { permission: "schedule:write", reason: "新建、修改、停用和删除定时", reason_text: { key: "schedule.permission.schedule-write.reason" } },
    { permission: "agent:run", reason: "到点请助理新开一段对话，按你写的原话办一次；助理自己只看，要改动时交给你选的插件", reason_text: { key: "schedule.permission.agent-run.reason" } },
    { permission: "workspace:read", reason: "助理按时办事时，可读取这个项目文件夹里的文件", reason_text: { key: "schedule.permission.workspace-read.reason" } },
    { permission: "sessions:history", reason: "助理按时办事时，可参考归入这个项目的其他 AI 工具对话", reason_text: { key: "schedule.permission.sessions-history.reason" } },
    { permission: "connections:use", reason: "助理按时办事时，可读取你已连接账号中的内容，例如整理邮件", reason_text: { key: "schedule.permission.connections-use.reason" } },
    { permission: "feed:read", reason: "助理按时办事时，可读取你的订阅内容", reason_text: { key: "schedule.permission.feed-read.reason" } },
    { permission: "work-records:read", reason: "助理按时办事时，可参考这个项目的工作记录，例如总结你这周做了什么", reason_text: { key: "schedule.permission.work-records-read.reason" } },
    { permission: "model:read", reason: "检查有没有选好能用的模型", reason_text: { key: "schedule.permission.model-read.reason" } },
    { permission: "model:invoke", reason: "把你写的一句话读成时间和要做的事", reason_text: { key: "schedule.permission.model-invoke.reason" } },
    { permission: "actions:delegate", reason: "按你的权限列出并停下别处会自己跑的事", reason_text: { key: "schedule.permission.actions-delegate.reason" } },
    { permission: "actions:invoke", reason: "到点时请助理办这件事", reason_text: { key: "schedule.permission.actions-invoke.reason" } },
    { permission: "notifications:write", reason: "告诉你定时办完了、没办成或错过了", reason_text: { key: "schedule.permission.notifications-write.reason" } },
  ],
  capabilities: {
    provides: [],
  },
  actions: localizeManifestActions([...SCHEDULE_ACTIONS, scheduleSentenceAction, scheduleDirectoryAction], ACTION_TEXT),
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [
    { group_id: "tasks", title: "定时", title_text: { key: "schedule.read-group.tasks.title" },
      description: "本项目定好要办的事、写给助理的原话，以及每次办得怎样", description_text: { key: "schedule.read-group.tasks.description" },
      actions: [scheduleActions.list.capability_id, scheduleActions.get.capability_id, scheduleActions.entries.capability_id, scheduleActions.subject.capability_id] },
  ],
  background: { jobs: [{ job_id: SCHEDULE_RECONCILE_JOB, reason: "启动时核对上次中断的执行", permissions: ["storage:private", "schedule:read", "schedule:write", "notifications:write"] }] },
  artifacts: { produces: [], consumes: [] },
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  sync: { protocol_version: 1, collections: [{ id: "conversation_tasks",
      adapter: { projection: "owner", conflict: "keep-both", location: { surface: SCHEDULE_PLUGIN_ID, project: true, record: 2 } },
      tracking: scheduleTracking, title: "定时", schema_version: 1, requires: [] }] },
  databases: { partition: SCHEDULE_DATABASE },
  events: { publishes: [], subscribes: [{ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }] },
  notifications: { channels: [
    { channel_id: "done", name: "跑完了", name_text: { key: "schedule.notification.kind-done" }, description: "定时办的事办完了", description_text: { key: "schedule.notification.kind-done-about" }, recommended: "gentle" },
    { channel_id: "failed", name: "没跑成", name_text: { key: "schedule.notification.kind-failed" }, description: "到点没办成，或者错过了时间", description_text: { key: "schedule.notification.kind-failed-about" }, recommended: "gentle" },
  ] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "schedule" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "schedule.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "schedule.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "schedule.help.example-1" }, { key: "schedule.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "schedule.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "schedule.help.advanced-summary" }, body: { key: "schedule.help.advanced" } },
        ],
      }],
    },
    search_row: { selector: "[data-schedule-row]", id_dataset: "scheduleRow" },
    contributions: [SCHEDULE_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "directory", slot: "navigator", title: "Schedule", title_text: { key: "schedule.directory.name" }, contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, icon: "timer", order: 35, group: "advance", stage_data: { action: scheduleActions.list.capability_id, read_input: ["cursor"] }, refresh: { revalidate_on_visible: true, triggers: [HOST_ASSISTANT_WORK_CHANGED_EVENT] } },
    ],
  },
};
