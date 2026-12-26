import {
  defineSearchEntriesAction, defineSubjectContextAction,
  type ActionDefinition, type ActionSchema,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  createActionDefinition, definePrimaryPageContribution, localizeManifestActions, objectSchema as object, withResultItems,
  type ActionShape, type InferActionInput,
} from "@molis-ai/molis-work-plugin-sdk";
import { scheduleTracking } from "./replication.js";
import {
  cancelOperationInput, createTaskInput, id, listInput, operationInput, recoverOperationInput, SCHEDULE_PLUGIN_ID, SCHEDULE_RECONCILE_JOB,
  scheduleRunsActions, text, timing, updateTaskInput, wakeInput, type ScheduleTiming,
} from "./shared.js";
import type { ScheduleProblem } from "./store.js";

export { SCHEDULE_PLUGIN_ID } from "./shared.js";

/** One time of a task or operation, as a page shows it. A missed one was never started. `reply`: the conversation's last answer, when asked for. */
export interface ScheduleRunView {
  due_at: string; state: "running" | "waiting" | "succeeded" | "failed" | "unknown" | "skipped" | "missed" | "gone";
  work_id: string | null; result: string | null; problem: ScheduleProblem | null; reply: string | null;
}
/** A row of the one table: what is to be done, when, and how the last time went. */
export interface ScheduleItem extends ScheduleTiming {
  kind: "task" | "operation"; id: string; title: string; next_at: string | null;
  /** `review`: an operation's last run may or may not have taken effect, and it waits for the person. `ended`: no time is left. */
  state: "on" | "paused" | "review" | "ended"; updated_at: string;
  instructions: string | null; subject: { kind: string; id: string } | null;
  operation: { plugin_id: string; plugin_title: string; input: unknown; notify_done: boolean } | null;
  runs: ScheduleRunView[];
}

const nullable = <S extends ActionSchema>(schema: S) => ({ anyOf: [schema, { type: "null" }] }) as const;
const problem = nullable({ type: "object" });
const run = object({ due_at: text, state: { enum: ["running", "waiting", "succeeded", "failed", "unknown", "skipped", "missed", "gone"] }, work_id: nullable(text), result: nullable(text), problem, reply: nullable(text) });
const item = object({ kind: { enum: ["task", "operation"] }, id, title: text, run_at: nullable(text), repeat: nullable(timing.repeat), next_at: nullable(text), state: { enum: ["on", "paused", "review", "ended"] }, updated_at: text,
  instructions: nullable(text), subject: nullable(object({ kind: id, id })), operation: nullable(object({ plugin_id: id, plugin_title: text, input: {}, notify_done: { type: "boolean" } })), runs: { type: "array", items: run } });

const READ = ["schedule:read"], WRITE = ["schedule:write"];
const upcoming = { invalidates: ["self", "search", "overview"], result_subject: { id: "item.id", revision: "item.updated_at" } } as const;
/** Its times ran, or one was decided about: the task is what it was, so its answer names it without a new version. */
const ran = { invalidates: upcoming.invalidates, result_subject: { id: "item.id" } } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  options: Pick<Partial<ActionDefinition["action"]>, "audiences" | "plugin" | "invalidates" | "result_subject" | "removes_subject" | "input_subject" | "scheduling" | "execution"> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`schedule.${name}`, operation, { title, description, audiences: ["user", "workflow", "agent", "mcp"],
    permissions: operation === "query" ? READ : WRITE, subject_kinds: ["schedule_task"], input_schema: input, output_schema: output, ...options });

const subjectReader = defineSubjectContextAction("schedule.subject.read", "schedule_task", "scheduled task", READ);
export const scheduleActions = {
  list: withResultItems(define<{ items: readonly ScheduleItem[]; next_cursor: string | null; model_ready: boolean }>()("tasks.list", "定时列表",
    "List what is set to run in this project: the person's tasks for the Assistant and other plugins' timed operations, the soonest first, each with its last run. With subject, list only the tasks about that object, with their recent runs and the last reply.", "query",
    listInput, object({ items: { type: "array", items: item }, next_cursor: nullable(text), model_ready: { type: "boolean" } })), { list: "items", id: "id", title: "title" }),
  get: define<{ item: ScheduleItem }>()("tasks.get", "查看一个定时", "Read one scheduled task or operation by ID with its recent runs, missed ones included, and the last conversation's reply.", "query", object({ id }), object({ item })),
  create: define<{ item: ScheduleItem }>()("tasks.create", "新建定时",
    "Have the Assistant do something at a time. Each time opens a conversation of its own in this project, whose unattended round only reads. Give at to run once or repeat to run by a rule. Missed times are not made up. To come back to the conversation you are in, use assistant.followups.add instead.", "local_write", createTaskInput, object({ item }), upcoming),
  update: define<{ item: ScheduleItem }>()("tasks.update", "修改定时", "Change only the given fields of a scheduled task. A new time or rule also turns a paused or ended one on.", "local_write", updateTaskInput, object({ item }), { ...upcoming, input_subject: { id: "task_id" } }),
  setEnabled: define<{ item: ScheduleItem }>()("tasks.enabled", "停用或启用定时", "Turn a scheduled task or a plugin's timed operation off or on again. One whose single time has passed needs a new time first.", "local_write",
    object({ id, enabled: { type: "boolean" } }), object({ item }), upcoming),
  run: define<{ item: ScheduleItem }>()("tasks.run", "现在跑一次", "Carry out a scheduled task once now, in a conversation of its own. Its schedule stays as it is.", "local_write", object({ id }), object({ item }), { ...ran, scheduling: "concurrent", execution: { cost: "metered" } }),
  remove: define<{ deleted: true }>()("tasks.delete", "删除定时", "Permanently delete a scheduled task or timed operation and the list of its runs. The conversations it opened stay. This cannot be undone.", "destructive",
    object({ id }), object({ deleted: { const: true } }), { invalidates: upcoming.invalidates, removes_subject: true }),
  // C-08 / C-11: only the person says what to do about a run whose outcome is unknown.
  recover: define<{ item: ScheduleItem }>()("operations.recover", "核对定时操作",
    "Record the person's choice about a timed operation's run whose outcome is unknown: retry runs that time again now and can repeat what it already did, skip leaves it. Pass the reviewed due_at so that a different run is left alone.", "local_write", recoverOperationInput, object({ item }), { ...ran, audiences: ["user"], plugin: false }),
  entries: defineSearchEntriesAction("schedule.search.entries", [{ kind: "schedule_task", title: "定时任务", surface: SCHEDULE_PLUGIN_ID, glyph: "workflow", watchable: true }], "scheduled tasks", READ),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

const pluginAction = <O>() => <const S extends ActionSchema>(capability: string, title: string, description: string, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(capability, "local_write", { title, description, audiences: ["plugin"], permissions: [], subject_kinds: [], execution: { cost: "none" }, invalidates: ["self", "overview"], input_schema: input, output_schema: output });
/** What another plugin calls to have one of its own actions run at a time, where the person sees it, can pause it and is told of a failure. */
export const scheduledOperationActions = {
  add: pluginAction<{ scheduleId: string }>()("schedules.add", "定时执行", "Run one of the calling plugin's own actions at a time, once or by a repeat rule. The person sees it in Schedule and can turn it off. A time its plugin was not running for is tried for ten minutes and then missed. A run with an unknown outcome is never repeated on its own.",
    operationInput, object({ scheduleId: { type: "string" } })),
  cancel: pluginAction<{ cancelled: boolean }>()("schedules.cancel", "取消定时", "Cancel an operation the calling plugin scheduled. False when there is none under that ID or it belongs to another plugin.", cancelOperationInput, object({ cancelled: { type: "boolean" } })),
};
/** A time came: the platform wakes Schedule, and Schedule does what is due inside an action of its own, so that it is recorded and may call others. */
export const scheduleWakeAction = createActionDefinition<InferActionInput<typeof wakeInput>, { taken: true }>("schedule.times.wake", "local_write", { title: "到点办事", description: "The platform woke Schedule for one of its times: carry out what is due then.",
  audiences: ["plugin"], permissions: [...WRITE, "notifications:write"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, invalidates: ["self", "overview"], input_schema: wakeInput, output_schema: object({ taken: { const: true } }) });
export const SCHEDULE_ACTIONS: readonly ActionDefinition[] = [...Object.values(scheduleActions), ...Object.values(scheduledOperationActions), scheduleWakeAction];

export const SCHEDULE_UI_CONTRIBUTION_ID = "io.molis.work.native.schedule.ui.v1";

export const scheduleUiContribution: UiPageContribution = definePrimaryPageContribution(SCHEDULE_UI_CONTRIBUTION_ID, "Schedule");

const ACTION_TEXT = {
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

/**
 * Schedule's own library in each partition: what the person set to be done and when, what other plugins set of their own, and one row for
 * each time that came. The times themselves are the platform's (`services.due`): there is no clock and no next time stored here. A
 * conversation a time opened is the Assistant's; its row keeps only which one.
 */
const SCHEDULE_SCHEMA = `
  CREATE TABLE schedule_tasks (
    task_id TEXT PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL, run_at TEXT, repeat TEXT,
    subject_kind TEXT, subject_id TEXT, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    CHECK ((run_at IS NULL) <> (repeat IS NULL))
  );
  CREATE INDEX schedule_tasks_subject ON schedule_tasks (subject_kind, subject_id);
  CREATE TABLE schedule_operations (
    operation_id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, installation_id TEXT NOT NULL, plugin_title TEXT NOT NULL, action TEXT NOT NULL, title TEXT NOT NULL,
    input TEXT NOT NULL, notify_done INTEGER NOT NULL CHECK (notify_done IN (0, 1)), run_at TEXT, repeat TEXT, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    CHECK ((run_at IS NULL) <> (repeat IS NULL))
  );
  CREATE TABLE schedule_runs (
    timer_id TEXT NOT NULL, due_at TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('starting', 'retry', 'opened', 'succeeded', 'failed', 'unknown', 'skipped')),
    work_id TEXT, result TEXT, problem TEXT, started_at TEXT NOT NULL, finished_at TEXT,
    PRIMARY KEY (timer_id, due_at)
  );
  CREATE TABLE schedule_pending_notifications (key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
`;

export const SCHEDULE_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1,
  schema: SCHEDULE_SCHEMA + OVERVIEW_TABLE_SQL,
  read_permission: "storage:private",
  write_permission: "storage:private",
  deletion: { label: { key: "schedule.project-deletion.data" }, order: 65 },
};

/** The Schedule page: one table of what is set to run, and beside it the row that is open or the form (`docs/design/whole-product`, 125-1). */
export const SCHEDULE_STYLES = `
  .sch { container-type: inline-size; display: flex; height: 100%; min-height: 0; background: var(--paper); color: var(--ink); }
  .sch-main { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 24px; }
  .sch-main > * { max-width: var(--measure-form, 874px); margin-inline: auto; }
  .sch-head { display: flex; align-items: center; gap: 8px; min-height: 40px; }
  .sch-title { display: flex; flex: 1; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; h1 { display: flex; align-items: baseline; gap: 10px; margin: 0; font-size: 24px; font-weight: var(--weight-title, 600); line-height: 1.3; span { color: var(--muted); font-size: 14px; font-weight: 400; font-variant-numeric: tabular-nums; } } }
  .sch-lede { margin-block: 4px 0; color: var(--muted); font-size: 13px; line-height: 1.6; text-wrap: pretty; }
  .sch-nomodel { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-block: 16px 0; padding: 14px 18px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); > div { flex: 1 1 240px; min-width: 0; } b { font-size: 14px; font-weight: 600; } p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; } }
  .sch-rows { display: grid; margin-block: 16px 0; padding: 0; list-style: none; li + li { border-top: 1px solid var(--line); } }
  .sch-row {
    display: flex; align-items: center; gap: 12px; width: 100%; min-height: 52px; padding: 8px 12px; border: 0; border-radius: var(--r-row, 8px); background: transparent; color: var(--ink); font: inherit; text-align: start; cursor: pointer;
    &:hover { background: var(--nav-hover); } &[aria-pressed="true"] { background: var(--nav-active); } &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset, -2px); }
    &[data-dimmed] :is(b, .sch-lead) { color: var(--ink-soft); }
  }
  .sch-lead { display: grid; flex: none; place-items: center; width: 20px; color: var(--muted); svg { width: 16px; height: 16px; } }
  .sch-name { display: flex; flex: 1; align-items: baseline; gap: 2px 12px; min-width: 0; b { flex: none; max-width: 60%; overflow: hidden; font-size: 14px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; } small { min-width: 0; overflow: hidden; color: var(--muted); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; } }
  .sch-last { display: flex; flex: none; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; white-space: nowrap; > svg { width: 14px; height: 14px; } [data-warn] { color: var(--amber); } }
  .sch-next { flex: none; width: 116px; color: var(--ink-soft); font-size: 13px; font-variant-numeric: tabular-nums; text-align: end; white-space: nowrap; }
  .sch-more { margin-block: 12px; text-align: center; }

  .sch-side { display: none; flex: none; flex-direction: column; width: min(400px, 44cqi); min-height: 0; margin: 12px 12px 12px 0; border: 1px solid var(--line); border-radius: var(--r-card); background: var(--paper); [data-open] > & { display: flex; } }
  .sch-side-head { display: flex; flex: none; align-items: center; gap: 8px; padding: 14px 12px 6px 20px; h2 { flex: 1; min-width: 0; margin: 0; overflow-wrap: anywhere; font-size: 17px; font-weight: var(--weight-title, 600); line-height: 1.4; } }
  .sch-side-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 20px; padding: 8px 20px 20px; > * { flex: none; } p { margin: 0; font-size: 13px; line-height: 1.7; } }
  .sch-part h3 { margin: 0 0 6px; color: var(--muted); font-size: 12px; font-weight: 500; }
  .sch-line { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; min-height: 32px; font-size: 14px; b { display: block; font-weight: 600; } small { color: var(--muted); font-size: 12px; } }
  .sch-said { margin: 0; padding: 12px 14px; border-radius: var(--r-control); background: var(--surface-soft); font-size: 14px; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
  .sch-part details { margin-top: 8px; color: var(--ink-soft); font-size: 12px; summary { cursor: pointer; } pre { max-height: 220px; margin: 8px 0 0; padding: 12px; overflow: auto; border-radius: var(--r-control); background: var(--surface-soft); font: 12px/1.6 var(--font-mono, monospace); overflow-wrap: anywhere; white-space: pre-wrap; } }
  .sch-muted { color: var(--muted); }
  .sch-runs { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; li { display: flex; align-items: center; gap: 10px; min-height: 36px; font-size: 13px; > svg { flex: none; width: 14px; height: 14px; color: var(--muted); } > span:not([data-slot]) { flex: 1; min-width: 0; color: var(--ink-soft); } } time { flex: none; font-variant-numeric: tabular-nums; } small { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; color: var(--muted); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; } }
  .sch-side-foot { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 20px 16px; .mw-action-status { flex: 1 0 100%; margin: 0; } }
  .sch-grow { flex: 1; }
  .sch-field { display: grid; gap: 6px; justify-items: start; color: var(--ink-soft); font-size: 12px; :is(textarea, .mw-input) { width: 100%; } textarea { height: auto; padding-block: 10px; font-size: 14px; line-height: 1.6; resize: vertical; } small { color: var(--muted); line-height: 1.6; } }
  .sch-once { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }

  /* By the pane's width: beside another page it is as narrow as on a phone, and one thing is shown at a time. */
  @container (max-width: 860px) {
    .sch-last { display: none; }
    .sch-name { flex-direction: column; gap: 2px; b, small { max-width: 100%; } }
  }
  @container (max-width: 680px) {
    .sch-main { padding: 16px; }
    [data-open] > .sch-main { display: none; }
    .sch-side { flex: 1; width: auto; margin: 0; border: 0; border-radius: 0; }
  }
`;

export const scheduleManifest: PluginManifest = {
  plugin_uuid: SCHEDULE_PLUGIN_ID,
  name: "Schedule", name_text: { key: "schedule.directory.name" },
  summary: "Have the Assistant or a plugin do something at a set time, once or repeating.", summary_text: { key: "schedule.directory.summary" },
  market: { category: "automate" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "storage:private", reason: "保存这个项目里定好要办的事和每次的结果", reason_text: { key: "schedule.permission.storage-private.reason" } },
    { permission: "schedule:read", reason: "读取这个项目的定时", reason_text: { key: "schedule.permission.schedule-read.reason" } },
    { permission: "schedule:write", reason: "新建、修改、停用和删除定时", reason_text: { key: "schedule.permission.schedule-write.reason" } },
    { permission: "agent:run", reason: "到点请助理新开一段对话，按你写的原话办一次（只读）", reason_text: { key: "schedule.permission.agent-run.reason" } },
    { permission: "model:read", reason: "检查有没有选好能用的模型", reason_text: { key: "schedule.permission.model-read.reason" } },
    { permission: "plugins:read", reason: "核对定时操作所属的插件还在不在", reason_text: { key: "schedule.permission.plugins-read.reason" } },
    { permission: "actions:invoke", reason: "在当前项目里运行插件登记好的定时操作", reason_text: { key: "schedule.permission.actions-invoke.reason" } },
    { permission: "notifications:write", reason: "告诉你定时办完了、没办成或错过了", reason_text: { key: "schedule.permission.notifications-write.reason" } },
  ],
  capabilities: {
    provides: [],
  },
  actions: localizeManifestActions([...SCHEDULE_ACTIONS, ...Object.values(scheduleRunsActions)], ACTION_TEXT),
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [
    { group_id: "tasks", title: "定时", title_text: { key: "schedule.read-group.tasks.title" },
      description: "本项目定好要办的事、写给助理的原话，以及其他插件登记的定时操作和它们的输入", description_text: { key: "schedule.read-group.tasks.description" },
      actions: [scheduleActions.list.capability_id, scheduleActions.get.capability_id, scheduleActions.entries.capability_id, scheduleActions.subject.capability_id] },
  ],
  background: { jobs: [{ job_id: SCHEDULE_RECONCILE_JOB, reason: "启动时核对上次中断的执行", permissions: ["storage:private", "schedule:read", "schedule:write", "plugins:read", "notifications:write"] }] },
  artifacts: { produces: [], consumes: [] },
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  sync: { protocol_version: 1, collections: [{ id: "conversation_tasks",
      adapter: { projection: "owner", conflict: "keep-both", location: { surface: SCHEDULE_PLUGIN_ID, project: true, record: 2 } },
      tracking: scheduleTracking, title: "定时", schema_version: 1, requires: [] }] },
  databases: { partition: SCHEDULE_DATABASE },
  // Its upcoming runs, written to `molis_overview_rows` inside Schedule's own WAL partition DB.
  overview_projection: { kinds: ["scheduled_run"] },
  notifications: { channels: [
    { channel_id: "done", name: "跑完了", name_text: { key: "schedule.notification.kind-done" }, description: "定时办的事办完了", description_text: { key: "schedule.notification.kind-done-about" }, recommended: "gentle" },
    { channel_id: "failed", name: "没跑成", name_text: { key: "schedule.notification.kind-failed" }, description: "到点没办成、不知道办成没有，或者错过了时间", description_text: { key: "schedule.notification.kind-failed-about" }, recommended: "gentle" },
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
      { view_id: "directory", slot: "navigator", title: "Schedule", contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, icon: "timer", order: 35, group: "advance", stage_data: { action: scheduleActions.list.capability_id, read_input: ["cursor"] }, refresh: { revalidate_on_visible: true } },
    ],
  },
};
