import { defineSearchEntriesAction, defineSubjectContextAction, type ActionDefinition, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionPluginDatabaseDeclaration, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { automaticActions, type AutomaticReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { createActionDefinition, definePrimaryPageContribution, defineSelfRunningAction, localizeManifestActions, objectSchema as object, withResultItems, type ActionShape, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { scheduleTracking } from "./replication.js";
import { schedulePrompts, scheduleSentenceAction } from "./sentence.js";
import { SCHEDULE_PLUGIN_ID, SCHEDULE_RECONCILE_JOB, createTaskInput, id, listInput, scheduleDirectoryAction, taskFields, text, timing, updateTaskInput, wakeInput, type ScheduleTiming } from "./shared.js";
import type { ScheduleProblem } from "./store.js";

export { SCHEDULE_PLUGIN_ID } from "./shared.js";

/** One time of a task, as a page shows it. A missed one was never started. `reply`: the conversation's last answer, when asked for. */
export interface ScheduleRunView {
  due_at: string; state: "running" | "waiting" | "succeeded" | "failed" | "missed" | "gone";
  work_id: string | null; problem: ScheduleProblem | null; reply: string | null;
}
/** A row of the one table: what is to be done, when, and how the last time went. */
export interface ScheduleItem extends ScheduleTiming {
  id: string; revision: string; title: string; next_at: string | null;
  /** `ended`: no time is left. */
  state: "on" | "paused" | "ended"; updated_at: string;
  instructions: string; subject: { kind: string; id: string } | null;
  /** The plugin that set the task for the person; null when the person or an AI did. */
  set_by: string | null;
  runs: ScheduleRunView[];
}

const nullable = <S extends ActionSchema>(schema: S) => ({ anyOf: [schema, { type: "null" }] }) as const;
const problem = nullable({ type: "object" });
const run = object({ due_at: text, state: { enum: ["running", "waiting", "succeeded", "failed", "missed", "gone"] }, work_id: nullable(text), problem, reply: nullable(text) });
const item = object({ id, revision: id, title: text, run_at: nullable(text), repeat: nullable(timing.repeat), next_at: nullable(text), state: { enum: ["on", "paused", "ended"] }, updated_at: text,
  instructions: text, subject: nullable(object({ kind: id, id })), set_by: nullable(id), runs: { type: "array", items: run } });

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

const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } as const;
export interface CreatedOnPage { item: ScheduleItem; creation_token?: string }

const subjectReader = defineSubjectContextAction("schedule.subject.read", "schedule_task", "scheduled task", READ);
export const scheduleActions = {
  list: withResultItems(define<{ items: readonly ScheduleItem[]; next_cursor: string | null; model_ready: boolean }>()("tasks.list", "查看定时任务列表",
    "List scheduled tasks in this project by next run time, with the most recent run for each task. Pass a subject to limit results to related tasks and include recent runs and the last reply when permitted.", "query",
    listInput, object({ items: { type: "array", items: item }, next_cursor: nullable(text), model_ready: { type: "boolean" } })), { list: "items", id: "id", title: "title" }),
  // The page's way to what the others run: the platform's one table, asked as the person (`actions:delegate`). Anyone but the page asks the platform.
  others: define<AutomaticReadResult>()("others.read", "其他插件的自动任务", "List automatic tasks from other plugins in this project.", "query", automaticActions.read.action.input_schema!, automaticActions.read.action.output_schema!, PAGE_ONLY),
  stopOther: define<{ stopped: true }>()("others.stop", "停用其他插件的自动任务", "Turn off an automatic task. Re-enable it in its own plugin.", "local_write", automaticActions.stop.action.input_schema!, automaticActions.stop.action.output_schema!, { ...PAGE_ONLY, ...OTHERS }),
  hold: define<{ held_until: string | null }>()("others.hold", "暂停所有自动任务", "Pause this project’s automatic tasks until the specified time, or resume them early.", "local_write", automaticActions.hold.action.input_schema!, automaticActions.hold.action.output_schema!, { ...PAGE_ONLY, ...OTHERS, invalidates: upcoming.invalidates }),
  running: defineSelfRunningAction("schedule.tasks.running", "已启用的定时任务", READ),
  get: define<{ item: ScheduleItem }>()("tasks.get", "查看定时任务", "Read a scheduled task by ID and its recent runs, including missed runs. Include the last conversation’s reply when permitted.", "query", object({ id }), object({ item })),
  create: define<{ item: ScheduleItem }>()("tasks.create", "新建定时任务",
    "Use at for one scheduled run or repeat for a recurring task. Each run opens a new conversation in this project. The Assistant has read-only access during the run. Missed runs are skipped. Use assistant.followups.add to continue the current conversation.", "local_write", createTaskInput, object({ item }), upcoming),
  createOnPage: define<CreatedOnPage>()("tasks.create_on_page", "在自动页新建定时任务", "Schedule a task from the workbench. Only the original creation returns a one-use token. Repeating the request reads back the task.", "local_write",
    object({ ...taskFields, request_id: { ...id, maxLength: 160, pattern: "\\S" } }, ["title", "instructions", "request_id"]), object({ item, creation_token: creationToken }, ["item"]), { ...PAGE_ONLY, ...upcoming }),
  discard: define<{ discarded: true }>()("tasks.discard", "撤销新建定时任务", "Undo this workbench creation with its one-use token only while the task is unchanged and has no run history.", "local_write",
    object({ id, creation_token: creationToken }), object({ discarded: { const: true } }), { ...PAGE_ONLY, invalidates: upcoming.invalidates, removes_subject: true }),
  update: define<{ item: ScheduleItem }>()("tasks.update", "修改定时任务", "Change only the given fields of a scheduled task. A new time or rule also turns a paused or ended one on.", "local_write", updateTaskInput, object({ item }), { ...upcoming, input_subject: { id: "task_id" } }),
  setEnabled: define<{ item: ScheduleItem }>()("tasks.enabled", "停用或启用定时任务", "Turn a scheduled task off or on again. One whose single time has passed needs a new time first.", "local_write",
    object({ id, enabled: { type: "boolean" } }), object({ item }), upcoming),
  run: define<{ item: ScheduleItem }>()("tasks.run", "立即运行一次", "Carry out a scheduled task once now, in a conversation of its own. Its schedule stays as it is.", "local_write", object({ id }), object({ item }), { ...ran, scheduling: "concurrent", execution: { cost: "metered" } }),
  remove: define<{ deleted: true }>()("tasks.delete", "删除定时任务", "Permanently delete a scheduled task and the list of its runs. The conversations it opened stay. This cannot be undone.", "destructive",
    object({ id, expected_revision: id }, ["id"]), object({ deleted: { const: true } }), { invalidates: upcoming.invalidates, removes_subject: true }),
  entries: defineSearchEntriesAction("schedule.search.entries", [{ kind: "schedule_task", title: "Scheduled task", title_text: { key: "schedule.search.task-kind" }, surface: SCHEDULE_PLUGIN_ID, glyph: "workflow", watchable: true }], "scheduled tasks", READ),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

/** A time came: the platform wakes Schedule, and Schedule does what is due inside an action of its own, so that it is recorded and may call others. */
export const scheduleWakeAction = createActionDefinition<InferActionInput<typeof wakeInput>, { taken: true }>("schedule.times.wake", "local_write", { title: "执行到期任务", description: "Run the scheduled task when the platform signals that it is due.",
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
    local_revision INTEGER NOT NULL DEFAULT 1,
    CHECK ((run_at IS NULL) <> (repeat IS NULL))
  );
  CREATE INDEX schedule_tasks_subject ON schedule_tasks (subject_kind, subject_id);
  -- Local only: neither the receipt nor its comparison revision travels to another device.
  CREATE TABLE schedule_creations (token TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE, actor_id TEXT NOT NULL, created_revision INTEGER NOT NULL, created_at TEXT NOT NULL);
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
  "schedule.tasks.create_on_page": ["schedule.actions.tasks-create.title", "schedule.actions.tasks-create.description"],
  "schedule.tasks.discard": ["schedule.actions.tasks-discard.title", "schedule.actions.tasks-discard.description"],
  "schedule.tasks.update": ["schedule.actions.tasks-update.title", "schedule.actions.tasks-update.description"],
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
  .sch-row .sch-when { white-space: normal; overflow-wrap: anywhere; color: var(--ink-soft); font-variant-numeric: tabular-nums; }
  .sch-title { font-size: 14px; font-weight: 500; }
  .sch-last { max-width: 200px; padding-inline: 12px; color: var(--muted); text-align: end; &[data-warn] { color: var(--amber); } }
  .sch-who { display: flex; align-items: center; justify-content: end; gap: 6px; color: var(--muted); svg { flex: none; width: 15px; height: 15px; } span { overflow: hidden; text-overflow: ellipsis; } }
  .sch-open { padding: 4px 10px 16px calc(var(--sch-when) + 14px); }
  .sch-more { margin-block: 16px; text-align: center; }

  .sch-panel {
    display: grid; gap: 10px; animation: sch-unfold var(--dur-move) var(--ease-quint); > * { min-width: 0; margin: 0; } p { font-size: 13px; line-height: 1.6; }
    &[inert] { opacity: .6; }
  }
  .sch-new:not(:empty) { margin-block-start: 16px; padding: 16px 18px; border-radius: var(--r-card); background: var(--paper); box-shadow: var(--lift-2); }
  @keyframes sch-unfold { from { opacity: 0; transform: translateY(-4px); } }
  @media (prefers-reduced-motion: reduce) { .sch-panel { animation: none; } .sch-row { transition: none; } }
  .sch-panel .sch-new-title { color: var(--ink); font-size: 15px; }
  .sch-sentence { display: flex; align-items: center; gap: 8px; .mw-input-group { flex: 1; min-width: 0; } }
  .sch-read { display: grid; gap: 4px; padding: 14px 16px; border-radius: var(--r-control); background: var(--surface-soft); p { margin: 0; overflow-wrap: anywhere; } b { font-size: 14px; font-weight: 600; } .sch-acts { margin-block-start: 8px; } }
  .sch-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .sch-muted { color: var(--muted); font-size: 13px; }
  .sch-said { padding: 10px 14px; border-radius: var(--r-control); background: var(--surface-soft); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
  .sch-panel details { color: var(--ink-soft); font-size: 12px; summary { cursor: pointer; } pre { max-height: 220px; margin: 8px 0 0; padding: 12px; overflow: auto; border-radius: var(--r-control); background: var(--surface-soft); font: 12px/1.6 var(--font-mono, monospace); overflow-wrap: anywhere; white-space: pre-wrap; } }
  .sch-runs { display: grid; gap: 2px; padding: 0; list-style: none; li { display: flex; align-items: baseline; gap: 10px; min-height: 28px; font-size: 13px; > svg { flex: none; align-self: start; width: 14px; height: 14px; margin-block-start: 3px; color: var(--muted); } > span { flex: 1; min-width: 0; } } time { flex: none; max-width: 40%; overflow-wrap: anywhere; color: var(--muted); font-variant-numeric: tabular-nums; } small { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; color: var(--muted); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; } }
  .sch-form { display: grid; gap: 12px; }
  .sch-repeat > summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; min-height: 44px; border: 1px solid var(--line); border-radius: var(--r-control); cursor: pointer; font-size: 14px; }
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

  .sch-notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-block-start: 16px; padding: 14px 18px; border-radius: var(--r-card); background: var(--surface-soft); > div { flex: 1 1 240px; min-width: 0; } b { font-size: 14px; font-weight: 600; } p { margin: 2px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; } }
  .sch-unread { margin-block-start: 16px; }

  /* By the pane's width: beside another page it is as narrow as on a phone, and a row says its time and its last result under its name. */
  @container (max-width: 620px) {
    .sch-main { padding-block: 16px 32px; padding-inline: var(--mw-page-insets, 16px); }
    .sch-rows { margin-inline: 0; }
    .sch-row { padding-inline: 8px; grid-template: "title who" auto "when last" auto / minmax(0, 1fr) auto; gap: 2px 12px; min-height: 52px; }
    .sch-title { grid-area: title; } .sch-who { grid-area: who; } .sch-when { grid-area: when; color: var(--muted); } .sch-last { grid-area: last; padding: 0; }
    .sch-open { padding-inline: 8px; }
  }
`;

export const scheduleManifest: PluginManifest = {
  plugin_uuid: SCHEDULE_PLUGIN_ID,
  prompts: schedulePrompts,
  name: "Schedule", name_text: { key: "schedule.directory.name" },
  summary: "Schedule one-time or recurring Assistant tasks and manage automatic tasks from other plugins.", summary_text: { key: "schedule.directory.summary" },
  market: { category: "automate" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "storage:private", reason: "保存当前空间的定时任务和执行结果", reason_text: { key: "schedule.permission.storage-private.reason" } },
    { permission: "schedule:read", reason: "读取当前空间的定时任务", reason_text: { key: "schedule.permission.schedule-read.reason" } },
    { permission: "schedule:write", reason: "新建、修改、停用和删除定时任务", reason_text: { key: "schedule.permission.schedule-write.reason" } },
    { permission: "agent:run", reason: "允许助理在指定时间新建对话，按指令原文执行任务，期间仅读取信息。", reason_text: { key: "schedule.permission.agent-run.reason" } },
    { permission: "workspace:read", reason: "允许助理在执行定时任务时读取当前项目文件夹中的文件。", reason_text: { key: "schedule.permission.workspace-read.reason" } },
    { permission: "sessions:history", reason: "允许助理在执行定时任务时查阅来自其他 AI 工具、已归入当前项目的对话原文。", reason_text: { key: "schedule.permission.sessions-history.reason" } },
    { permission: "connections:use", reason: "助理按时办事时，可读取你已连接账号中的内容，例如整理邮件", reason_text: { key: "schedule.permission.connections-use.reason" } },
    { permission: "feed:read", reason: "助理按时办事时，可读取你的订阅内容", reason_text: { key: "schedule.permission.feed-read.reason" } },
    { permission: "work-records:read", reason: "允许助理在执行定时任务时读取当前项目的工作记录，例如汇总一周进展。", reason_text: { key: "schedule.permission.work-records-read.reason" } },
    { permission: "model:read", reason: "检查是否已选择可用模型", reason_text: { key: "schedule.permission.model-read.reason" } },
    { permission: "model:invoke", reason: "使用模型从输入中提取任务内容和执行时间", reason_text: { key: "schedule.permission.model-invoke.reason" } },
    { permission: "actions:delegate", reason: "按你的权限查看、停用或暂停其他插件的自动任务", reason_text: { key: "schedule.permission.actions-delegate.reason" } },
    { permission: "actions:invoke", reason: "到时间后通知助理执行定时任务", reason_text: { key: "schedule.permission.actions-invoke.reason" } },
    { permission: "notifications:write", reason: "在定时任务完成、失败、错过执行时间或结果未确认时通知你", reason_text: { key: "schedule.permission.notifications-write.reason" } },
  ],
  capabilities: {
    provides: [],
  },
  actions: localizeManifestActions([...SCHEDULE_ACTIONS, scheduleSentenceAction, scheduleDirectoryAction], ACTION_TEXT),
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [
    { group_id: "tasks", title: "定时", title_text: { key: "schedule.read-group.tasks.title" },
      description: "当前空间的定时任务、给助理的指令原文，以及最近的执行结果", description_text: { key: "schedule.read-group.tasks.description" },
      actions: [scheduleActions.list.capability_id, scheduleActions.get.capability_id, scheduleActions.entries.capability_id, scheduleActions.subject.capability_id] },
  ],
  background: { jobs: [{ job_id: SCHEDULE_RECONCILE_JOB, reason: "启动时核对上次中断的执行", permissions: ["storage:private", "schedule:read", "schedule:write", "notifications:write"] }] },
  artifacts: { produces: [], consumes: [] },
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  sync: { protocol_version: 1, collections: [{ id: "conversation_tasks",
      adapter: { projection: "owner", conflict: "keep-both", location: { surface: SCHEDULE_PLUGIN_ID, project: true, record: 2 } },
      tracking: scheduleTracking, title: "定时任务", schema_version: 1, requires: [] }] },
  databases: { partition: SCHEDULE_DATABASE },
  notifications: { channels: [
    { channel_id: "done", name: "任务完成", name_text: { key: "schedule.notification.kind-done" }, description: "定时任务执行完成时通知你", description_text: { key: "schedule.notification.kind-done-about" }, recommended: "gentle" },
    { channel_id: "failed", name: "任务失败或错过执行时间", name_text: { key: "schedule.notification.kind-failed" }, description: "任务执行失败或错过执行时间时通知你", description_text: { key: "schedule.notification.kind-failed-about" }, recommended: "gentle" },
  ] },
  ui: { style_features: ["recurrence-editor"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "schedule" },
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
      { view_id: "directory", slot: "navigator", title: "Schedule", title_text: { key: "schedule.directory.name" }, contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, icon: "timer", order: 35, group: "advance", stage_data: { action: scheduleActions.list.capability_id, read_input: ["cursor"] }, refresh: { revalidate_on_visible: true } },
    ],
  },
};
