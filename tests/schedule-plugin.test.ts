import { schedulePrompts } from "./fixtures/shipped-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { SchedulePluginRouteTable, SCHEDULE_NATIVE_PLUGIN_ROUTES } from "./schedule-direct-actions.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import type { PluginJobControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";

import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { ScheduleJobRecord } from "@molis-ai/molis-work-contracts/services/scheduler";
import { ownedContribution, type StagePageModel } from "@molis-ai/molis-work-contracts/platform/ui";
import { SCHEDULE_UI_CONTRIBUTION_ID, createScheduleActionHandlers, createScheduleRouteHandlers, createSchedulePlugin, createScheduleConversationTask, getScheduleConversationTask, handleScheduleTaskWakeup, scheduleActions, scheduleAgentManifest, scheduledTaskRunner, SCHEDULE_DATABASE, SCHEDULE_READER_ROLE, type ScheduleActionPorts, scheduleUiContribution, scheduleManifest, type ScheduleConversationTaskView, type ScheduleStageData, type ScheduleUiModel } from "@molis-ai/molis-work-plugin-schedule";
import { railEntries } from "@molis-ai/molis-work-app-workbench";
import { renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";
import { directScheduleActions } from "./schedule-direct-actions.js";
import { zh } from "./fixtures/schedule-host.js";
import { registeredBuiltinText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-app-local-host";

test("SYS-15-S1: the zero-port Schedule factory declares valid public services and background actions", () => {
  const plugin = createSchedulePlugin();
  assert.deepEqual(parsePluginManifest(plugin.manifest), plugin.manifest);
  assert.equal(plugin.manifest.actions?.filter(item => item.capability_id.endsWith(".wakeup")).length, 3);
  assert.ok(plugin.manifest.databases?.partition);
});

const primitives: ScheduleUiModel["primitives"] = {
  escape: (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
  text: zh,
  formatDate: (value) => value,
};

function job(overrides: Partial<ScheduleJobRecord> = {}): ScheduleJobRecord {
  return {
    job_id: "job-1",
    plugin_id: "0b4c2a17-dfa5-41b2-931c-80029130d658",
    capability_id: "test.wakeup",
    object_ref: "source:alpha",
    title: "拉一次",
    recurrence: { kind: "once" },
    next_due_at: "2026-09-20T03:00:05.000Z",
    enabled: true,
    last_wakeup: {
      wakeup_id: "wakeup-1",
      job_id: "job-1",
      due_at: "2026-09-20T03:00:00.000Z",
      started_at: "2026-09-20T03:00:00.000Z",
      finished_at: "2026-09-20T03:00:00.100Z",
      status: "ok",
      detail: null,
    },
    created_at: "2026-09-20T02:00:00.000Z",
    updated_at: "2026-09-20T03:00:00.100Z",
    ...overrides,
  };
}

function task(overrides: Partial<ScheduleConversationTaskView> = {}): ScheduleConversationTaskView {
  return {
    task_id: "sct_test",
    title: "每天汇总",
    instructions: "把未读收成三条",
    hour: 9,
    minute: 0,
    repeat: "daily",
    run_at: null,
    subject: null,
    notify_important: true,
    enabled: true,
    unread: false,
    job_id: "job-task",
    last_run_at: null,
    last_error: null,
    created_at: "2026-09-20T02:00:00.000Z",
    updated_at: "2026-09-20T02:00:00.000Z",
    clock_label: "09:00",
    next_due_at: "2026-09-20T01:00:00.000Z",
    turns: [{
      turn_id: "scturn_1",
      task_id: "sct_test",
      kind: "user",
      text: "把未读收成三条",
      important: false,
      created_at: "2026-09-20T02:00:00.000Z",
    }],
    ...overrides,
  };
}

/** The stage model the Host gives Schedule: its own `schedule.tasks.list` answer as `data` (`stage_data`, T-133). */
function model(overrides: Partial<ScheduleStageData> = {}): StagePageModel<ScheduleStageData> {
  return {
    route_prefix: "/projects/project-test",
    shown_plugins: [builtinPluginUuid("schedule")],
    data: { jobs: [], tasks: [], ...overrides },
    primitives,
  };
}

test("Workbench registers the Schedule UI Contribution through the generic UI Host", () => {
  const host = new UiHost();
  host.register(ownedContribution(scheduleUiContribution, scheduleManifest.plugin_uuid));
  assert.deepEqual(host.list().map((item) => item.contribution_id), [SCHEDULE_UI_CONTRIBUTION_ID]);
  assert.throws(
    () => host.register(ownedContribution(scheduleUiContribution, scheduleManifest.plugin_uuid)),
    (error) => error instanceof ActionError && error.code === "ui_host.contribution_conflict",
  );
  const words = registeredBuiltinText(scheduleManifest);
  assert.ok(words);
  const render: typeof host.render = request => runWithLocale("zh", () => runWithRegisteredText(words, () => host.render(request)));
  const directory = render({
    contribution_id: SCHEDULE_UI_CONTRIBUTION_ID,
    surface: "directory",
    model: model(),
  });
  assert.equal(directory, "");
  assert.doesNotMatch(directory, new RegExp(String.raw`data-directory-panel="${builtinPluginUuid("schedule")}"`));
  const empty = render({
    contribution_id: SCHEDULE_UI_CONTRIBUTION_ID,
    surface: "workbench",
    model: model(),
  });
  assert.match(empty, /还没有定时任务/);
  assert.match(empty, /新建定时任务/);
  assert.match(empty, /设定时间后，AI 到点会自动帮你查看并在这里汇报/);
  // New tasks are written in the detail pane, not a dialog (batch 18 P2, decided 2026-11-04).
  assert.match(empty, /<section[^>]*data-schedule-create-pane[^>]*hidden>/);
  assert.doesNotMatch(empty, /data-schedule-create-dialog/);
  assert.doesNotMatch(empty, /这里只负责闹钟/);
  assert.doesNotMatch(empty, new RegExp(String.raw`data-directory-panel="${builtinPluginUuid("schedule")}"`));
  const populated = render({
    contribution_id: SCHEDULE_UI_CONTRIBUTION_ID,
    surface: "workbench",
    model: model({ jobs: [job()] }),
  });
  assert.match(populated, /data-schedule-row/);
  assert.match(populated, /叫醒成功/);
  assert.match(populated, /其他插件的提醒/);
  assert.match(populated, new RegExp(String.raw`data-work-surface="${builtinPluginUuid("schedule")}"`));
  const failed = render({ contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, surface: 'workbench',
    model: model({ jobs: [job({ last_wakeup: { ...job().last_wakeup!, status: 'failed', detail: '原安装身份需要确认 <legacy>' } })] }) });
  assert.match(failed, /叫醒失败/);
  assert.match(failed, /原安装身份需要确认 &lt;legacy&gt;/, 'the person sees the actual failure reason as escaped text');
  const conversation = render({
    contribution_id: SCHEDULE_UI_CONTRIBUTION_ID,
    surface: "workbench",
    model: model({ tasks: [task()] }),
  });
  assert.match(conversation, /每天汇总/);
  assert.match(conversation, /data-schedule-kind="task"/);
  assert.match(conversation, /把未读收成三条/);
  assert.match(conversation, /data-schedule-task-delete="sct_test"[^>]*data-stage-danger/);
  assert.doesNotMatch(conversation, /data-schedule-task-archive/);
  assert.doesNotMatch(conversation, /其他插件的提醒/);
  assert.doesNotMatch(conversation, /data-schedule-more/, "the last page offers no more");
  // A page with more after it ends with 显示更多 carrying the cursor; the fold counts every alarm, also those on later pages.
  const paged = render({ contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, surface: "workbench",
    model: model({ tasks: [task()], jobs: [job()], next_cursor: '["job","1","x","job-1"]', alarm_total: 7 }) });
  assert.match(paged, /<button[^>]*data-schedule-more="\[&quot;job&quot;,&quot;1&quot;,&quot;x&quot;,&quot;job-1&quot;\]"[^>]*>显示更多<\/button>/);
  assert.match(paged, /<details[^>]*data-schedule-alarms[^>]*>.*<small>7<\/small>/s);
  assert.doesNotMatch(paged, /data-schedule-empty/);
});

test("Schedule HTTP 能列出任务并暂停", async () => {
  const jobs = [job()];
  const unused = () => { throw new Error("unused"); };
  const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({
    actions: directScheduleActions({
      listJobs: () => jobs,
      setEnabled: (jobId, enabled) => {
        const current = jobs.find((item) => item.job_id === jobId);
        if (!current) throw new Error("missing");
        const next = { ...current, enabled };
        jobs[0] = next;
        return next;
      },
      listTasks: () => [],
      pageTasks: () => [],
      getTask: () => null,
      createTask: unused,
      updateTask: unused,
      deleteTask: unused,
      setTaskEnabled: unused,
      openTask: unused,
    }),
  }));
  const listed = await routes.handle({
    method: "GET",
    pathname: "/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/list",
    query: new URLSearchParams(),
    body: {},
  });
  assert.equal(listed?.status, 200);
  assert.deepEqual((listed?.body as { jobs: ScheduleJobRecord[] }).jobs[0]?.job_id, "job-1");
  const paused = await routes.handle({
    method: "POST",
    pathname: "/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/jobs/job-1/enabled",
    query: new URLSearchParams(),
    body: { enabled: false },
  });
  assert.equal(paused?.status, 200);
  assert.equal((paused?.body as { job: ScheduleJobRecord }).job.enabled, false);
  assert.ok(SCHEDULE_NATIVE_PLUGIN_ROUTES.some((route) => route.route_id === "schedule.task.update"));
  assert.ok(SCHEDULE_NATIVE_PLUGIN_ROUTES.some((route) => route.route_id === "schedule.task.delete"));
  assert.ok(!SCHEDULE_NATIVE_PLUGIN_ROUTES.some((route) => route.route_id === "schedule.task.archive" || route.route_id === "schedule.task.restore"));
});

test("plugins-10 a round that did not run and a run's note are stored as their reason and code, and read in the reader's language", () => {
  const host = new UiHost();
  host.register(ownedContribution(scheduleUiContribution, scheduleManifest.plugin_uuid));
  const words = registeredBuiltinText(scheduleManifest);
  assert.ok(words);
  const turn = (kind: "assistant" | "system", text: string, id: string) => ({ turn_id: id, task_id: "sct_test", kind, text, important: false, created_at: "2026-09-20T03:00:00.000Z" });
  const operation = { id: "op-1", projectId: "project-test", pluginId: "0b4c2a17-dfa5-41b2-931c-80029130d658", installationId: null, pluginTitle: "Feed", operationId: "pull",
    operationTitle: "Pull", input: {}, inbox: false, link: "", jobId: "job-op", jobOwner: "schedule", repeat: "none" as const, at: "2026-09-20T03:00:00.000Z",
    state: "needs_review" as const, detail: { code: "result_unknown" as const, result: "response lost" }, job: null, installation: null,
    occurrences: [{ projectId: "project-test", operationId: "op-1", dueAt: "2026-09-20T03:00:00.000Z", state: "skipped" as const, detail: { code: "skip_chosen" as const },
      startedAt: null, finishedAt: null, decisions: [{ decision: "skip" as const, at: "2026-09-20T04:00:00.000Z", previousDetail: { code: "interrupted" as const } }] }] };
  const page = (locale: string) => runWithLocale(locale, () => runWithRegisteredText(words, () => host.render({ contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, surface: "workbench",
    model: model({ tasks: [task({ turns: [turn("system", "model unreachable", "t1"), turn("system", "", "t2"), turn("assistant", "", "t3")] })], operations: [operation] }) })));
  const zhPage = page("zh"), enPage = page("en");
  assert.match(zhPage, /到点了，但这一轮没跑成：model unreachable/);
  assert.match(zhPage, /这一轮没有写出正文。/);
  assert.match(zhPage, /本次调用的结果未知，请先检查结果再决定是否重试：response lost/);
  assert.match(enPage, /It was time, but this turn did not run: model unreachable/);
  assert.match(enPage, /It was time, but this turn did not run\./);
  assert.match(enPage, /This turn wrote no reply\./);
  assert.match(enPage, /Check the result before deciding whether to retry: response lost/);
  assert.match(enPage, /Chose to skip this run/);
  assert.match(enPage, /The last call was sent but its result is unknown/);
  assert.doesNotMatch(enPage, /没跑成|结果未知|跳过本次/u);
});

test("读一条定时任务：先说每天几点跑、是否已停用，再是说明与每次回报", async () => {
  const unused = () => { throw new Error("unused"); };
  const task: ScheduleConversationTaskView = { task_id: "sct-1", title: "每天早上汇总 Inbox 未读", instructions: "把未读按来源归类", hour: 9, minute: 0,
    repeat: "daily", run_at: null, subject: null,
    notify_important: true, enabled: false, unread: false, job_id: null, last_run_at: null, last_error: null,
    created_at: "2026-09-29T00:00:00.000Z", updated_at: "2026-09-29T00:00:00.000Z", turns: [], clock_label: "09:00", next_due_at: null };
  const handlers = createScheduleActionHandlers("schedule-project", { listJobs: () => [], setEnabled: unused, listTasks: () => [task], pageTasks: unused, getTask: unused,
    createTask: unused, updateTask: unused, deleteTask: unused, setTaskEnabled: unused, openTask: unused });
  const read = handlers.find(row => row.capability_id === "schedule.subject.read");
  assert.ok(read);
  const context = await read.handle({ actor_id: "test", project_id: "schedule-project", audience: "agent", principal: { kind: "assistant" }, permissions: [], beforeEffect: async () => {} },
    { subject_kind: "schedule_task", subject_id: "sct-1" }) as { content: string };
  assert.equal(context.content, "每天 09:00 运行（已停用）\n\n把未读按来源归类");
  task.repeat = "none";
  task.run_at = "2026-12-14T09:00:00.000Z";
  const once = await read.handle({ actor_id: "test", project_id: "schedule-project", audience: "agent", principal: { kind: "assistant" }, permissions: [], beforeEffect: async () => {} },
    { subject_kind: "schedule_task", subject_id: "sct-1" }) as { content: string };
  assert.equal(once.content, "单次 2026-12-14T09:00:00.000Z 运行（已停用）\n\n把未读按来源归类");
});

test("启用 Schedule 后导航出现且没有第二列目录", () => {
  const rail = railEntries(["goals", "inbox", "schedule", "feed"].map(builtinPluginUuid)).map((entry) => [entry.surface, entry.label, entry.glyph]);
  assert.deepEqual(rail, [
    [builtinPluginUuid("goals"), "Goals", "target"],
    [builtinPluginUuid("inbox"), "Inbox", "inbox"],
    [builtinPluginUuid("schedule"), "Schedule", "timer"],
    [builtinPluginUuid("feed"), "Feed", "rss"],
    ["artifacts", "成果", "package"],
    ["sessions", "外部会话", "history"],
  ]);
  const view = {
    snapshot: {
      board: {
        project_id: "board-schedule",
        title: "闹钟",
        active_goal_id: null,
        created_at: "2026-09-20T00:00:00.000Z",
        updated_at: "2026-09-20T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
    },
    project: { project_id: "project-schedule", display_name: "闹钟" },
    projects: [{ project_id: "project-schedule", display_name: "闹钟" }],
    route_prefix: "/projects/project-schedule",
    demo: false,
    active_goal_id: null,
    goals: [],
    archived_goals: [],
    trashed_goals: [],
    counts: {},
    input_bindings: [],
    policy_bindings: [],
    events: [],
    feed: {
      sources: [],
      feed_items: [],
      attention_entries: [],
      runs: [],
      out_rules: [],
    },
    enabled_plugins: [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("schedule"), builtinPluginUuid("feed"), "files"],
    stage_data: { [builtinPluginUuid("schedule")]: { jobs: [job()], tasks: [] } },
  } as MolisWorkWebView;
  const html = renderMolisWorkWeb(view);
  assert.match(html, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("schedule")}"`));
  assert.doesNotMatch(html, new RegExp(`data-directory-open="${builtinPluginUuid("schedule")}"`));
  assert.match(html, new RegExp(String.raw`data-work-surface="${builtinPluginUuid("schedule")}" data-work-surface-label="Schedule"`));
  const documents = [...html.matchAll(/<script type="application\/json" data-plugin-document>([^<]+)<\/script>/g)].map(match => JSON.parse(match[1]!));
  assert.ok(documents.some(document => new RegExp(String.raw`data-work-surface="${builtinPluginUuid("schedule")}"`).test(document) && /data-schedule-job-id="job-1"/.test(document)), 'the actual Schedule projection is inert until mounted in its isolated frame');
});

// Moved here from the Schedule task grant tests, whose grants are gone (batch 113 P3a, D-23): what of them is still Schedule's own.

test("PWA-148 the reminders query returns this project's reminders only, never another plugin's scheduled operation or its input", async () => {
  const job = (job_id: string, extra: Record<string, unknown> = {}) => ({ job_id, plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", capability_id: "todo.reminders.wake",
    object_ref: `secret-ref-${job_id}`, title: `title-${job_id}`, next_due_at: "2026-11-06T09:00:00.000Z", enabled: true, created_at: "c", updated_at: "u", ...extra });
  const reminder = { text: "交周报", plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", plugin_title: "待办", skipped: false,
    installation: { installation_id: "inst-secret", title: "待办", publisher: "p" } };
  const unused = () => { throw new Error("unused"); };
  const ports: ScheduleActionPorts = { listJobs: () => [job("j-reminder", { reminder }), job("j-wakeup")] as never, listTasks: () => [], pageTasks: () => [],
    listOperations: () => [{ id: "op1", input: { token: "operation-input-secret" } }] as never, setEnabled: unused,
    getTask: unused, createTask: unused, updateTask: unused, deleteTask: unused, setTaskEnabled: unused, openTask: unused };
  const handler = createScheduleActionHandlers("p1", ports).find(item => item.capability_id === scheduleActions.reminders.capability_id)!;
  const call = (project_id: string) => handler.handle({ actor_id: "agent", project_id, audience: "agent", principal: { kind: "assistant" }, permissions: ["schedule:read"] } as never, {});
  const output = await call("p1");
  assert.deepEqual(output, { reminders: [{ job_id: "j-reminder", text: "交周报", plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8", plugin_title: "待办",
    next_due_at: "2026-11-06T09:00:00.000Z", enabled: true, skipped: false }], next_cursor: null });
  for (const leak of ["operation-input-secret", "secret-ref", "inst-secret", "j-wakeup", "todo.reminders.wake"]) assert.ok(!JSON.stringify(output).includes(leak), `${leak} stays out`);
  await assert.rejects(Promise.resolve().then(() => call("p2")), { code: "actions.scope_mismatch", text_key: "common.error.forbidden" }, "another project's reminders are not read");
});

test("PWA-149 every round runs the one read-only reader role: project files and the project's reads; its prompts name no action id or version", () => {
  assert.deepEqual(scheduleAgentManifest.roles, [{ role_id: SCHEDULE_READER_ROLE, name: "只读执行", execution: "read-only", prompts: ["schedule-base", "schedule-reader"], host_tools: ["read-file", "search"] }]);
  assert.deepEqual(schedulePrompts.map(prompt => prompt.prompt_id), ["schedule-base", "schedule-reader"]);
  const reader = schedulePrompts.find(prompt => prompt.prompt_id === "schedule-reader")!.body;
  assert.match(reader.split("\n")[0]!, /read-only round/u, "the round is told it only reads");
  // Batch 02 (N27, N29): a prompt names no action id and no version; the Agent finds what it may read in the catalog.
  for (const prompt of schedulePrompts) {
    assert.doesNotMatch(prompt.body, /\b[a-z][a-z_-]*(?:\.[a-z][a-z_-]*)+\b/u, `${prompt.prompt_id} names no action id`);
    assert.doesNotMatch(prompt.body, /@\d|\.v\d/u, `${prompt.prompt_id} names no version`);
  }
});

test("PWA-149 a due round starts the reader role with the task's title, and a failed round is written on the task and does not use up the next one", async () => {
  const db = openTestSqlite(":memory:");
  db.exec(SCHEDULE_DATABASE.schema);
  try {
    const runs: Array<Record<string, unknown>> = [];
    let fails = false;
    const agents = { run: async (input: unknown) => {
      if (fails) throw new Error("后台 Agent 暂时不可用");
      runs.push(input as Record<string, unknown>);
      return { phase: "completed", report: { important: true }, text: "IMPORTANT: no\n今天没有到期的待办。", session: { session_id: "s", runtime_id: "r" }, run: { run_id: "r1", session_id: "s" } } as const;
    } };
    const fields = { title: "晨报", instructions: "列出到期待办", hour: 8, minute: 0, notify_important: true };
    assert.throws(() => createScheduleConversationTask(db, { ...fields, title: " " }), { code: "schedule.task_invalid", text_key: "schedule.error.title-missing" });
    assert.throws(() => createScheduleConversationTask(db, { ...fields, instructions: " " }), { code: "schedule.task_invalid", text_key: "schedule.error.instructions-missing" });
    const brief = createScheduleConversationTask(db, fields);
    await handleScheduleTaskWakeup(db, brief.task_id, scheduledTaskRunner(agents));
    assert.deepEqual(runs.map(({ role_id, title, report_action }) => ({ role_id, title, report_action })), [{ role_id: "reader", title: "晨报", report_action: "schedule.round.report" }]);
    const turnsOf = (kind: string) => getScheduleConversationTask(db, brief.task_id)!.turns.filter(turn => turn.kind === kind).map(turn => turn.text);
    assert.deepEqual(turnsOf("assistant"), ["IMPORTANT: no\n今天没有到期的待办。"]);
    assert.equal(getScheduleConversationTask(db, brief.task_id)!.unread, true);
    fails = true;
    await assert.rejects(handleScheduleTaskWakeup(db, brief.task_id, scheduledTaskRunner(agents)), /后台 Agent 暂时不可用/u);
    assert.ok(turnsOf("system").some(text => /后台 Agent 暂时不可用/u.test(text)), turnsOf("system").join(" / "));
    // N0705: the failed round consumed nothing, so the next due round runs.
    fails = false;
    await handleScheduleTaskWakeup(db, brief.task_id, scheduledTaskRunner(agents));
    assert.equal(runs.length, 2, "the next due round runs");
  } finally { db.close(); }
});

/** Schedule started as the Runtime starts it, with the Host's kept job and database contracts; `live()` adds an enabled task without a job. */
async function startedSchedule() {
  const db = memoryPluginDatabase(SCHEDULE_DATABASE.schema, ["p1"]);
  const controller = new AbortController();
  let authority = true, closed = false, revokeOnRegister = false, told = 0, stopping = false;
  let work: ((control: PluginJobControl) => Promise<void>) | undefined, running: Promise<unknown> | undefined;
  const check = () => { controller.signal.throwIfAborted(); if (!authority) throw new Error("authority withdrawn"); };
  const unused = () => { throw new Error("unexpected service call"); };
  const plugin = createSchedulePlugin();
  const started = await plugin.start({ project_id: "p1", install_id: "install-schedule", requireGrant() {}, services: {
    actions: { dependencies: {}, invoke: unused }, database: db,
    due: {
      register: () => { if (revokeOnRegister) authority = false; return { entry_key: "k", due_at: new Date().toISOString() }; },
      cancel: () => false,
    },
    installations: { list: () => [], get: () => undefined }, notifications: { deliver: unused, send: unused },
    ui: { invalidate: () => { told++; if (stopping) throw new Error("the plugin is being stopped"); } },
    background: { keep: (job: string, callback: (control: PluginJobControl) => Promise<void>) => {
      assert.equal(job, "schedule-reconcile"); work = callback; return { done: Promise.resolve(), cancel: unused };
    } },
  } } as never);
  assert.ok(work);
  return {
    told: () => told, stopping: () => { stopping = true; }, revokeOnRegister: () => { revokeOnRegister = true; },
    action: (capability: string) => started.actions!.find(item => item.capability_id === capability)!,
    live() {
      db.raw.prepare("INSERT INTO schedule_conversation_tasks (task_id,title,instructions,hour,minute,notify_important,enabled,unread,job_id,last_run_at,last_error,created_at,updated_at) VALUES ('sct_live','live','read',9,0,1,1,0,NULL,NULL,NULL,'2026-11-01','2026-11-01')").run();
    },
    start() {
      running = work!({ job: "schedule-reconcile", signal: controller.signal, beforeEffect: async () => check(), assert_authority_current: check }).then(() => null, error => error);
    },
    async waitFor(predicate: () => boolean) {
      const deadline = Date.now() + 8_000;
      while (!predicate()) { assert.ok(Date.now() < deadline, "expected observed job state before deadline"); await setTimeout(5); }
    },
    settled: () => running,
    async close() { if (closed) return; closed = true; controller.abort(); await running; db.close(); },
  };
}

test("BL-schedule-view-refresh-followups a pass that set a task for its next time tells the open page; a pass that lost its authority meanwhile tells nothing", async () => {
  const told = await startedSchedule();
  try {
    told.live(); told.start();
    await told.waitFor(() => told.told() >= 1);
  } finally { await told.close(); }
  const revoked = await startedSchedule();
  try {
    revoked.live(); revoked.revokeOnRegister(); revoked.start();
    // The pass's write set the task for its next time, and its authority went in that write: the job ends without telling the page.
    assert.ok(await revoked.settled() instanceof Error, "the pass stopped on its lost authority");
    assert.equal(revoked.told(), 0, "a pass that lost its authority does not tell the page");
  } finally { await revoked.close(); }
});

test("MR21-10 BL-schedule-view-refresh-followups Schedule's commands keep their results and leave telling the open pages to the Host (tests/plugin-ui-invalidate.test.ts)", async () => {
  const f = await startedSchedule();
  try {
    f.live(); f.stopping();
    const person = { actor_id: "person", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} } as never;
    await f.action(scheduleActions.openTask.capability_id).handle(person, { task_id: "sct_live" });
    let revoked = false;
    const remove = () => f.action(scheduleActions.deleteTask.capability_id).handle({ actor_id: "person", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {},
      assert_authority_current: () => { if (revoked) throw new Error("authority withdrawn"); } } as never, { task_id: "sct_live" });
    assert.deepEqual(await remove(), { deleted: true }, "a plugin being stopped does not turn a command that succeeded into a failure");
    revoked = true;
    await (remove() as Promise<unknown>).catch(() => undefined);
    assert.equal(f.told(), 0, "no command of Schedule's tells a page itself, whatever its caller holds");
  } finally { await f.close(); }
});

test("BL-schedule-one-off-detail a one-off task's rendered detail carries the day and time it runs for its edit; a daily task's does not, and the form has a place to say it", () => {
  const host = new UiHost();
  host.register(ownedContribution(scheduleUiContribution, scheduleManifest.plugin_uuid));
  const words = registeredBuiltinText(scheduleManifest);
  assert.ok(words);
  const render = (tasks: ScheduleConversationTaskView[]) => runWithLocale("zh", () => runWithRegisteredText(words, () => host.render({
    contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, surface: "workbench", model: { ...model({ tasks }), primitives: { ...primitives, formatDate: (value: string) => `«${value}»` } } })));
  const once = render([task({ task_id: "sct_once", repeat: "none", run_at: "2026-12-01T06:35:00.000Z" })]);
  const timeInput = (html: string) => html.match(/<input data-schedule-task-time[^>]*>/u)?.[0] ?? "";
  assert.match(timeInput(once), /data-schedule-task-once="«2026-12-01T06:35:00\.000Z»"/u, "the edit reads the time it runs, as the page writes dates");
  const daily = render([task({ repeat: "daily", run_at: null })]);
  assert.doesNotMatch(timeInput(daily), /data-schedule-task-once/u, "a daily task is edited by its daily time");
  const field = daily.match(/<div class="mw-field schedule-once-field"[^>]*>[\s\S]*?<\/div>/u)?.[0] ?? "";
  assert.match(field, /data-schedule-form-once hidden/u, "the form's line for a one-off time is put away until a one-off task is edited");
  assert.match(field, /只跑一次/u);
  assert.match(field, /data-schedule-form-once-at/u);
});
