import { defineSearchEntriesAction, defineSubjectContextAction, type ActionDefinition, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type PartitionPluginDatabaseDeclaration, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { assistantScheduledActions, type AssistantScheduledTaker } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { automaticActions, type AutomaticReadResult, type AutomaticStopResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { createActionDefinition, definePrimaryPageContribution, defineSelfRunningAction, localizeManifestActions, objectSchema as object, withResultItems, type ActionShape, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { scheduleTracking } from "./replication.js";
import { schedulePrompts, scheduleSentenceAction } from "./sentence.js";
import { SCHEDULE_PLUGIN_ID, SCHEDULE_RECONCILE_JOB, createTaskInput, handTo, id, listInput, reviewedTask, scheduleDirectoryAction, text, timing, updateTaskInput, wakeInput, type ScheduleHand, type ScheduleTiming } from "./shared.js";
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
  /** Paused after a stop during setup. Only the person can turn it on after reviewing it. */
  needs_review: boolean;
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
export interface ScheduleWritten { item: ScheduleItem; lets?: boolean; change_id?: string }

const nullable = <S extends ActionSchema>(schema: S) => ({ anyOf: [schema, { type: "null" }] }) as const;
const problem = nullable({ type: "object" });
const run = object({ due_at: text, state: { enum: ["running", "waiting", "succeeded", "failed", "missed", "gone"] }, work_id: nullable(text), problem, reply: nullable(text) });
const item = object({ id, title: text, run_at: nullable(text), repeat: nullable(timing.repeat), next_at: nullable(text), state: { enum: ["on", "paused", "ended"] }, updated_at: text,
  needs_review: { type: "boolean", description: "Setup was interrupted. Leave it paused for the person to review and turn on." }, instructions: text, subject: nullable(object({ kind: id, id })), set_by: nullable(id), hand_to: nullable(handTo), runs: { type: "array", items: run } });

const READ = ["schedule:read"], WRITE = ["schedule:write"];
const upcoming = { invalidates: ["self", "search", "overview"], result_subject: { id: "item.id", revision: "item.updated_at", state: "item.state" } } as const;
/** Its times ran, or one was decided about: the task is what it was, so its answer names it without a new version. */
const ran = { invalidates: upcoming.invalidates, result_subject: { id: "item.id" } } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  options: Pick<Partial<ActionDefinition["action"]>, "audiences" | "plugin" | "invalidates" | "result_subject" | "removes_subject" | "deletes" | "input_subject" | "scheduling" | "execution" | "undo"> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`schedule.${name}`, operation, { title, description, audiences: ["user", "workflow", "agent", "mcp"],
    permissions: operation === "query" ? READ : WRITE, subject_kinds: ["schedule_task"], input_schema: input, output_schema: output, ...options });

/** What a change to a task was is kept, and taken back by its id. An answer without one changed nothing. */
const changeId = { change_id: { ...id, description: "Names this change for schedule.tasks.revert." } } as const;
const undo = { undo: { capability_id: "schedule.tasks.revert", input: { change_id: "change_id" } } } as const;
/** What others run by themselves is theirs: an id here is of another owner's work, never of a task kept here. */
const OTHERS = { result_subject: false } as const;
const PAGE_ONLY = { audiences: ["user"], plugin: false, scheduling: "concurrent", execution: { cost: "none" } } as const satisfies Parameters<ReturnType<typeof define>>[6];

const written = object({ item, lets: { type: "boolean", description: "Only where the task has hand_to: false when the person does not let the Assistant's work go there, so its times only read for now." }, ...changeId }, ["item"]);
const subjectReader = defineSubjectContextAction("schedule.subject.read", "schedule_task", "scheduled task", READ);
export const scheduleActions = {
  list: withResultItems(define<{ items: readonly ScheduleItem[]; next_cursor: string | null; model_ready: boolean }>()("tasks.list", "定时列表",
    "List what is set to run in this project: the person's tasks for the Assistant, the soonest first, each with its last run. With subject, list only the tasks about that object, with their recent runs and the last reply.", "query",
    listInput, object({ items: { type: "array", items: item }, next_cursor: nullable(text), model_ready: { type: "boolean" } })), { list: "items", id: "id", title: "title" }),
  // The page's way to what the others run: the platform's one table, asked as the person (`actions:delegate`). Anyone but the page asks the platform.
  others: define<AutomaticReadResult>()("others.read", "别处会自己跑的事", "Read what everyone else in this project runs by itself, for the Schedule page.", "query", automaticActions.read.action.input_schema!, automaticActions.read.action.output_schema!, PAGE_ONLY),
  stopOther: define<AutomaticStopResult>()("others.stop", "停下别处的一件", "Stop one of them from running by itself, for the Schedule page.", "local_write", automaticActions.stop.action.input_schema!, automaticActions.stop.action.output_schema!, { ...PAGE_ONLY, ...OTHERS }),
  resumeOther: define<{ resumed: true }>()("others.resume", "撤销停下", "Take back that one of them was stopped just now, for the Schedule page.", "local_write", automaticActions.resume.action.input_schema!, automaticActions.resume.action.output_schema!, { ...PAGE_ONLY, ...OTHERS }),
  hold: define<{ held_until: string | null }>()("others.hold", "一起停一阵", "Hold back all this project does by itself until a time, or let it go on, for the Schedule page.", "local_write", automaticActions.hold.action.input_schema!, automaticActions.hold.action.output_schema!, { ...PAGE_ONLY, ...OTHERS, invalidates: upcoming.invalidates }),
  running: defineSelfRunningAction("schedule.tasks.running", "会自己跑的定时", READ),
  get: define<{ item: ScheduleItem }>()("tasks.get", "查看一个定时", "Read one scheduled task by ID with its recent runs, missed ones included, and the last conversation's reply.", "query", object({ id }), object({ item })),
  created: define<{ item: ScheduleItem | null }>()("tasks.created", "核对已添加的任务", "Find the current task created by this page request. Return null only if there is no receipt.",
    "query", object({ request_id: id }), object({ item: nullable(item) }), PAGE_ONLY),
  takers: define<{ takers: readonly ScheduleTaker[] }>()("takers.list", "谁能动手改", "List the plugins that can make the changes a scheduled task needs in this project (hand_to), with their folders and whether the person already lets the Assistant's work go there.", "query", object({}, []),
    assistantScheduledActions.takers.action.output_schema!, { audiences: ["user", "agent"], result_subject: false }),
  create: define<ScheduleWritten & { replayed?: boolean }>()("tasks.create", "新建定时",
    "Have the Assistant do something at a time. Each time opens a conversation of its own in this project, whose unattended round only reads: when the person wants something changed at that time, name in hand_to the plugin that makes the changes. Give at to run once or repeat to run by a rule. Missed times are not made up. To come back to the conversation you are in, use assistant.followups.add instead.", "local_write", createTaskInput, object({ ...written.properties, replayed: { type: "boolean" } }, ["item"]), { ...upcoming, result_subject: { ...upcoming.result_subject, made: true }, ...undo }),
  update: define<ScheduleWritten>()("tasks.update", "修改定时", "Change only the given fields of a scheduled task. A new time or rule also turns a paused or ended one on, except when needs_review is true.", "local_write", updateTaskInput, written, { ...upcoming, ...undo, input_subject: { id: "task_id" } }),
  let: define<ScheduleWritten>()("tasks.let", "允许到点动手改", "Ask the person to let the Assistant's work go to the plugin chosen for this task, for the Schedule page. Waits for their answer.", "local_write", object({ id }), written, { ...PAGE_ONLY, ...ran }),
  setEnabled: define<{ item: ScheduleItem; reviewed?: true; change_id?: string }>()("tasks.enabled", "停用或启用定时", "Turn a scheduled task off or on again. One whose single time has passed needs a new time first. Only the person can enable a task with unfinished setup after reviewing it.", "local_write",
    object({ id, enabled: { type: "boolean" }, ...reviewedTask }, ["id", "enabled"]), object({ item, ...changeId, reviewed: { const: true, description: "This call completed the interrupted setup." } }, ["item"]), { ...upcoming, ...undo }),
  run: define<{ item: ScheduleItem }>()("tasks.run", "现在跑一次", "Carry out a scheduled task once now, in a conversation of its own. Its schedule stays as it is. A task with unfinished setup cannot run.", "local_write", object({ id }), object({ item }), { ...ran, scheduling: "concurrent", execution: { cost: "metered" } }),
  remove: define<{ deleted: true; change_id: string; title: string }>()("tasks.delete", "删除定时", "Delete a scheduled task and the list of its runs. The conversations it opened stay. schedule.tasks.revert puts it back within 30 days.", "local_write",
    object({ id }), object({ deleted: { const: true }, ...changeId, title: text }), { invalidates: upcoming.invalidates, removes_subject: true, deletes: true, ...undo }),
  revert: define<{ reverted: true }>()("tasks.revert", "撤销对定时的改动", "Take back one creation, edit, switch or deletion of a scheduled task by its change_id. Refused when the task changed or a new one ran since.", "local_write",
    object({ change_id: id }), object({ reverted: { const: true } }), { invalidates: upcoming.invalidates, result_subject: false }),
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
    needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review = 0 OR (needs_review = 1 AND enabled = 0)),
    CHECK ((run_at IS NULL) <> (repeat IS NULL))
  );
  CREATE INDEX schedule_tasks_subject ON schedule_tasks (subject_kind, subject_id);
  CREATE TABLE schedule_runs (
    timer_id TEXT NOT NULL, due_at TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('starting', 'opened', 'failed')),
    work_id TEXT, problem TEXT, started_at TEXT NOT NULL, finished_at TEXT,
    PRIMARY KEY (timer_id, due_at)
  );
  -- What a change to a task replaced, kept a while so the person can take it back (single use). No before: it made the task. No after: it deleted it.
  CREATE TABLE schedule_changes (
    change_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, before_json TEXT, after_json TEXT, hand_json TEXT, runs_json TEXT NOT NULL, created_at TEXT NOT NULL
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
  "schedule.tasks.created": ["schedule.actions.tasks-created.title", "schedule.actions.tasks-created.description"],
  "schedule.tasks.create": ["schedule.actions.tasks-create.title", "schedule.actions.tasks-create.description"],
  "schedule.tasks.update": ["schedule.actions.tasks-update.title", "schedule.actions.tasks-update.description"],
  "schedule.takers.list": ["schedule.actions.takers-list.title", "schedule.actions.takers-list.description"],
  "schedule.tasks.let": ["schedule.actions.tasks-let.title", "schedule.actions.tasks-let.description"],
  "schedule.tasks.enabled": ["schedule.actions.tasks-enabled.title", "schedule.actions.tasks-enabled.description"],
  "schedule.tasks.run": ["schedule.actions.tasks-run.title", "schedule.actions.tasks-run.description"],
  "schedule.tasks.delete": ["schedule.actions.tasks-delete.title", "schedule.actions.tasks-delete.description"],
  "schedule.tasks.revert": ["schedule.actions.tasks-revert.title", "schedule.actions.tasks-revert.description"],
  "schedule.others.read": ["schedule.actions.others-read.title", "schedule.actions.others-read.description"],
  "schedule.others.stop": ["schedule.actions.others-stop.title", "schedule.actions.others-stop.description"],
  "schedule.others.resume": ["schedule.actions.others-resume.title", "schedule.actions.others-resume.description"],
  "schedule.others.hold": ["schedule.actions.others-hold.title", "schedule.actions.others-hold.description"],
  "schedule.tasks.running": ["schedule.actions.tasks-running.title", "schedule.actions.tasks-running.description"],
  "schedule.sentence.read": ["schedule.actions.sentence-read.title", "schedule.actions.sentence-read.description"],
  "schedule.times.wake": ["schedule.actions.times-wake.title", "schedule.actions.times-wake.description"],
  "schedule.search.entries": ["schedule.actions.search-entries.title", "schedule.actions.search-entries.description"],
  "schedule.subject.read": ["schedule.actions.subject-read.title", "schedule.actions.subject-read.description"],
} as const;

/** The list and task share the workbench axis, even with the directory open. */
export const SCHEDULE_STYLES = `
  .sch { container: schedule / inline-size; height: 100%; min-height: 0; background: var(--paper); color: var(--ink); }
  .sch-main, .sch-open { height: 100%; min-width: 0; overflow: auto; padding-block: 0 40px; padding-inline: var(--mw-page-insets, max(24px, 50% - 340px)); overflow-wrap: anywhere; }
  .sch-main { padding-block-start: 16px; }
  .sch-main[hidden], .sch-open[hidden] { display: none; }
  .sch-main [data-schedule-act="search"] { display: none; }
  .sch-main .mw-page-head h1 { font-size: 20px; }
  .sch-main .mw-page-head__views { padding-block: 8px 12px; }
  /* Empty content takes the space below the heading, including after a cancelled draft. */
  .sch-main:not([hidden]) {
    display: flex; flex-direction: column;
    [data-schedule-list] { flex: 1 0 auto; display: flex; flex-direction: column; }
    .mw-empty {
      margin-block: auto; justify-items: center; text-align: center;
      > p { max-width: 34em; color: var(--muted); }
      > .mw-btn { margin-block-start: 16px; }
    }
  }
  .sch-rows, .sch-runs { list-style: none; margin: 0; padding: 0; }
  .sch-columns, .sch-row {
    display: grid; width: 100%; padding-inline: 0; grid-template-columns: minmax(0, 1fr) 24% 21%; align-items: center; gap: 14px;
    > :last-child { justify-self: end; text-align: end; }
  }
  .sch-columns { padding-block: 8px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--line); }
  .sch-row, .sch-run {
    cursor: pointer; font: inherit; font-size: 14px; line-height: 1.55; text-align: start; border: 0; background: transparent; color: var(--ink); padding-block: 14px; overflow-wrap: anywhere;
    &:hover { background: var(--nav-hover); }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
  }
  .sch-heading { margin: 32px 0 4px; font-size: 15px; font-weight: var(--weight-title, 600); }
  .sch-rows li + li, .sch-runs li + li { border-top: 1px solid var(--line); }
  .sch-name { display: grid; min-width: 0; gap: 4px; }
  .sch-title { font-size: 15px; font-weight: var(--weight-title, 600); }
  .sch-row[aria-current="true"] .sch-title { color: var(--accent-strong); }
  .sch-who, .sch-last, .sch-row[data-dimmed] { color: var(--muted); }
  .sch-who, .sch-last { font-size: 13px; }
  .sch-last, .sch-when, .sch-meta > span, .sch-status { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
  .sch-last[data-warn] { color: var(--amber); }
  .sch-when, .sch-stamp, .sch-run time, .sch-meta, #sch-picker-button { font-variant-numeric: tabular-nums; }
  .sch-when svg { display: none; }
  .sch-more { margin-block: 20px; text-align: center; }
  .sch-bar, .sch-bar nav, .sch-actions, .sch-tabs, .sch-meta, .sch-stamp { display: flex; align-items: center; }
  .sch-open .mw-btn--ghost:not(.mw-btn--icon, .mw-btn--icon-only) { border-color: transparent; box-shadow: none; }
  .sch-bar {
    --control-h: var(--compact-h); min-height: 58px; position: sticky; inset-block-start: 0; background: var(--paper); z-index: 3;
    justify-content: space-between; gap: 6px; margin-inline: -8px;
    .mw-btn:not(.mw-btn--link) { min-height: var(--compact-h); }
    nav { gap: 2px; }
    .sch-actions { gap: 7px; }
    .mw-btn--ghost { color: var(--muted); }
    [data-schedule-act="edit"].mw-btn { color: var(--ink); }
    .sch-sep { margin-inline: 5px; height: 14px; border-inline-start: 1px solid var(--line); }
  }
  #sch-picker-button { font-size: 12px; padding-inline: 4px; }
  #sch-options [data-schedule-act="edit"] { display: none; }
  .sch-open > h1 { font-size: 28px; letter-spacing: -.02em; line-height: 1.42; margin: 17px 0 12px; font-weight: var(--weight-title, 600); text-wrap: pretty; }
  .sch-meta, .sch-stamp { flex-wrap: wrap; color: var(--muted); gap: 8px 18px; font-size: 13px; line-height: 1.65; }
  .sch :is(.sch-meta, .sch-run, .sch-status, .sch-last, .sch-when) svg { width: 15px; height: 15px; flex: none; }
  .sch-said, .sch-result, .sch-problem { font-size: 16.5px; line-height: 1.82; color: var(--ink); overflow-wrap: anywhere; }
  .sch-said { white-space: pre-wrap; margin: 24px 0 0; }
  .sch-results, .sch-result-empty { margin-block-start: 30px; border-top: 1px solid var(--line); padding-block-start: 16px; }
  .sch-results > h2 { font-size: 14px; margin: 0; }
  .sch-tabs { justify-content: space-between; gap: 6px; margin-inline: -12px -8px; flex-wrap: wrap; }
  .sch-tabs .mw-toggle { font-size: 14px; }
  .sch-tabs [data-schedule-work] { color: var(--muted); flex-direction: row-reverse; }
  .sch-stamp { margin: 15px 0 11px; gap: 14px; }
  .sch-status[data-status="succeeded"] { color: var(--green); }
  .sch-status[data-status="failed"], .sch-problem { color: var(--red); }
  .sch-status[data-status="waiting"] { color: var(--amber); }
  .sch-runs { margin-top: 12px; }
  .sch-run { display: grid; align-items: center; gap: 12px; width: 100%; padding-inline: 0; grid-template-columns: minmax(0, 1fr) auto 16px; color: var(--muted); }
  .sch-answer { padding: 0 0 16px; .sch-result { font-size: 15px; } [data-schedule-work] { margin: 8px 0 0 -8px; } }
  .sch-result {
    > :first-child { margin-block-start: 0; } > :last-child { margin-block-end: 0; }
    p { white-space: pre-line; br { display: none; } }
    :is(h1,h2,h3,h4,h5,h6) { margin: 1.4em 0 .4em; font-size: 1.06em; line-height: 1.45; }
    pre { max-width: 100%; overflow: auto; padding: 12px; background: var(--surface-soft); border-radius: var(--r-control); }
    blockquote { margin-inline: 0; padding-inline-start: 12px; border-inline-start: 2px solid var(--line); }
    table { width: 100%; border-collapse: collapse; font-size: 15px; line-height: 1.55; }
    :is(td, th) { padding: 10px 10px 10px 0; text-align: start; }
    td { border-block-start: 1px solid var(--line); }
    th { font-size: 12px; font-weight: var(--weight-body, 400); color: var(--muted); padding-block: 4px 7px; }
    tr > :last-child:not(:first-child) { text-align: end; padding-right: 0; }
  }
  .sch dialog.sch-box { padding: 20px 24px; width: min(500px, 100% - 24px); overflow: auto; overflow-wrap: anywhere; }
  .sch-box > header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; h2 { font-size: 18px; margin: 0; } }
  .sch-panel { display: grid; gap: 12px; > * { min-width: 0; margin: 0; } p { font-size: 13px; line-height: 1.6; } &[inert] { opacity: .6; } }
  .sch-sentence { display: flex; align-items: center; gap: 8px; .mw-input-group { flex: 1; min-width: 0; } }
  .sch-read { display: grid; gap: 6px; p { margin: 0; white-space: pre-wrap; } b { font-size: 15px; } .sch-acts { margin-block-start: 12px; } }
  .sch-acts { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start; gap: 8px; flex-direction: row-reverse; }
  .sch-hand { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 12px 0 0; font-size: 13px; line-height: 1.65; color: var(--muted); &[data-warn] { color: var(--amber); } }
  .sch-field .mw-select { width: 100%; min-width: 0; }
  .sch-muted { color: var(--muted); font-size: 13px; }
  .sch-form [data-rec-title] { display: none; }
  .sch-form { display: grid; gap: 12px; }
  .sch-repeat > summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; min-height: var(--control-h); border: 1px solid var(--line); border-radius: var(--r-control); cursor: pointer; font-size: 14px; }
  .sch-repeat > summary svg { flex: none; width: 16px; height: 16px; }
  .sch-repeat[open] > summary svg { transform: rotate(180deg); }
  .sch-repeat[open] > summary { margin-bottom: 12px; }
  .sch-form .mw-toggle-group { flex-wrap: wrap; max-width: 100%; height: auto; }
  .sch-form .mw-rec-week { flex-wrap: wrap; }
  @container plugin-stage (max-width: 760px) {
    .sch-form :is(.mw-toggle-group .mw-toggle, .mw-rec-day) { min-width: var(--compact-h); min-height: var(--compact-h); }
  }
  @media (pointer: coarse) {
    .sch-form :is(.mw-toggle-group .mw-toggle, .mw-rec-day) { min-width: 44px; min-height: 44px; }
  }
  .sch-field { display: grid; gap: 6px; justify-items: start; color: var(--ink-soft); font-size: 12px; :is(textarea, .mw-input) { width: 100%; } textarea { height: auto; padding-block: 10px; font-size: 14px; line-height: 1.6; resize: vertical; } small { color: var(--muted); line-height: 1.6; } }
  .sch-once { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }

  .sch-notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-block: 10px 18px; > div { flex: 1 1 240px; min-width: 0; } b { font-size: 14px; font-weight: 600; } p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; } }
  .sch-unread { margin-block: 10px 18px; }

  @container schedule (max-width: 620px) {
    .sch-main, .sch-open { padding-inline: var(--mw-page-insets, 16px); }
    .sch-open > h1 { margin-top: 10px; font-size: 24px; }
    .sch-meta { gap: 8px 12px; }
    .sch-bar nav { gap: 0; }
    .sch-bar [data-schedule-act="close"] [data-slot="button-label"], .sch-sep { display: none; }
    .sch-bar [data-schedule-act="close"] { width: var(--compact-h); padding: 0; }
    .sch-bar [data-schedule-act="edit"].mw-btn { display: none; }
    #sch-options [data-schedule-act="edit"] { display: flex; }
    .sch-bar .sch-actions { gap: 4px; }
    .sch-results { margin-block-start: 24px; padding-block-start: 12px; }
    .sch-result table { font-size: 14px; :is(td, th) { padding-inline-end: 5px; } }
    .sch-said { margin-top: 19px; }
    .sch dialog.sch-box { padding: 16px; }
  }
  @container schedule (max-width: 520px) {
    .sch-main .mw-page-head .mw-page-head__actions { flex: none; }
    .sch-main [data-schedule-act="search"] { display: inline-flex; }
    .sch-main .mw-page-head__search { display: none; }
    .sch-main[data-search] .mw-page-head__actions { display: contents; }
    .sch-main[data-search] .mw-page-head__search { display: flex; flex-basis: 100%; order: 1; }
    .sch-main[data-search] .mw-page-head__views { order: 2; }
    .sch-columns { display: none; }
    .sch-rows { border-block-start: 1px solid var(--line); }
    .sch-row { grid-template-columns: minmax(0, 1fr) auto; row-gap: 6px; }
    .sch-name { grid-column: 1 / -1; }
    .sch-who { display: none; }
    .sch-when { font-size: 13px; color: var(--muted); svg { display: block; } }
    .sch-last { max-width: 46cqi; }
    .sch-run { font-size: 13px; gap: 8px; grid-template-columns: minmax(0, 1fr) minmax(0, auto) 16px; }
    .sch-tabs .mw-toggle { padding-inline: 8px; }
    .sch-tabs { margin-inline-start: -8px; }
  }
  @container schedule (max-width: 380px) {
    .sch-bar { gap: 2px; .sch-actions { gap: 0; } .mw-btn--primary svg { display: none; } }
    .sch-open > h1 { font-size: 22px; }
    .sch-meta { font-size: 12px; }
    .sch-result table { font-size: 13px; }
    .sch-once { grid-template-columns: 1fr; }
    /* The position menu still offers every task when 44px touch targets cannot fit side by side. */
    @media (pointer: coarse) { .sch-bar [data-schedule-step] { display: none; } }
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
    { permission: "storage:private", reason: "保存当前空间的定时任务和执行结果", reason_text: { key: "schedule.permission.storage-private.reason" } },
    { permission: "schedule:read", reason: "读取当前空间的定时任务", reason_text: { key: "schedule.permission.schedule-read.reason" } },
    { permission: "schedule:write", reason: "新建、修改、停用和删除定时任务", reason_text: { key: "schedule.permission.schedule-write.reason" } },
    { permission: "agent:run", reason: "在预定时间让助理新建对话，按你输入的原文执行一次。助理仅读取信息，需要修改时交由你为任务指定的插件执行", reason_text: { key: "schedule.permission.agent-run.reason" } },
    { permission: "workspace:read", reason: "执行定时任务时，允许助理读取本项目文件夹中的文件", reason_text: { key: "schedule.permission.workspace-read.reason" } },
    { permission: "sessions:history", reason: "执行定时任务时，允许助理参考归入本项目的其他 AI 工具对话", reason_text: { key: "schedule.permission.sessions-history.reason" } },
    { permission: "connections:use", reason: "执行定时任务时，允许助理读取已连接账号中的内容（例如整理邮件）", reason_text: { key: "schedule.permission.connections-use.reason" } },
    { permission: "feed:read", reason: "执行定时任务时，允许助理读取订阅内容", reason_text: { key: "schedule.permission.feed-read.reason" } },
    { permission: "work-records:read", reason: "执行定时任务时，允许助理参考本项目的工作记录（例如总结本周进展）", reason_text: { key: "schedule.permission.work-records-read.reason" } },
    { permission: "model:read", reason: "检查是否已选择可用模型", reason_text: { key: "schedule.permission.model-read.reason" } },
    { permission: "model:invoke", reason: "将你输入的一句话解析为执行时间和任务内容", reason_text: { key: "schedule.permission.model-invoke.reason" } },
    { permission: "actions:delegate", reason: "按你的权限列出并停止其他插件中的自动任务", reason_text: { key: "schedule.permission.actions-delegate.reason" } },
    { permission: "actions:invoke", reason: "到时间后通知助理执行定时任务", reason_text: { key: "schedule.permission.actions-invoke.reason" } },
    { permission: "notifications:write", reason: "在定时任务完成、失败、错过或结果未确认时通知你", reason_text: { key: "schedule.permission.notifications-write.reason" } },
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
      tracking: scheduleTracking, title: "定时", schema_version: 1, requires: [],
      subjects: [{ kind: "schedule_task", table: "schedule_tasks", id: "task_id", revision: "updated_at" }] }] },
  databases: { partition: SCHEDULE_DATABASE },
  events: { publishes: [], subscribes: [{ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }] },
  notifications: { channels: [
    { channel_id: "done", name: "任务完成", name_text: { key: "schedule.notification.kind-done" }, description: "定时任务执行完成时通知你", description_text: { key: "schedule.notification.kind-done-about" }, recommended: "gentle" },
    { channel_id: "failed", name: "任务异常", name_text: { key: "schedule.notification.kind-failed" }, description: "任务执行失败或错过执行时间时通知你", description_text: { key: "schedule.notification.kind-failed-about" }, recommended: "gentle" },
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
