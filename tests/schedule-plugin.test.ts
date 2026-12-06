import { SchedulePluginRouteTable, SCHEDULE_NATIVE_PLUGIN_ROUTES } from "./schedule-direct-actions.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";

import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { ScheduleJobRecord } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { StagePageModel } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  SCHEDULE_CLIENT_FACTORY_SCRIPT,
  SCHEDULE_UI_CONTRIBUTION_ID,
  createScheduleActionHandlers,
  createScheduleRouteHandlers,
  createSchedulePlugin,
  scheduleUiContribution, scheduleManifest,
  type ScheduleConversationTaskView,
  type ScheduleStageData,
  type ScheduleUiModel,
} from "@molis-ai/molis-work-plugin-schedule";
import { railEntries } from "@molis-ai/molis-work-app-workbench";
import { renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";
import { directScheduleActions } from "./schedule-direct-actions.js";
import { zh } from "./fixtures/schedule-host.js";
import { pageText } from "./fixtures/page-text.js";
import { registeredBuiltinText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-app-local-host";

test("SYS-15-S1: the zero-port Schedule factory declares valid public services and background actions", () => {
  const plugin = createSchedulePlugin();
  assert.deepEqual(parsePluginManifest(plugin.manifest), plugin.manifest);
  assert.equal(plugin.manifest.background?.wakeups?.length, 3);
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
    shown_plugins: ["schedule"],
    data: { jobs: [], tasks: [], ...overrides },
    primitives,
  };
}

test("Workbench registers the Schedule UI Contribution through the generic UI Host", () => {
  const host = new UiHost();
  host.register(scheduleUiContribution);
  assert.deepEqual(host.list().map((item) => item.contribution_id), [SCHEDULE_UI_CONTRIBUTION_ID]);
  assert.throws(
    () => host.register(scheduleUiContribution),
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
  assert.doesNotMatch(directory, /data-directory-panel="schedule"/);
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
  assert.doesNotMatch(empty, /data-directory-panel="schedule"/);
  const populated = render({
    contribution_id: SCHEDULE_UI_CONTRIBUTION_ID,
    surface: "workbench",
    model: model({ jobs: [job()] }),
  });
  assert.match(populated, /data-schedule-row/);
  assert.match(populated, /叫醒成功/);
  assert.match(populated, /其他插件的提醒/);
  assert.match(populated, /data-work-surface="schedule"/);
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
  assert.doesNotMatch(conversation, /其他插件的提醒/);
  assert.doesNotMatch(conversation, /data-schedule-more/, "the last page offers no more");
  // A page with more after it ends with 显示更多 carrying the cursor; the fold counts every alarm, also those on later pages.
  const paged = render({ contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, surface: "workbench",
    model: model({ tasks: [task()], jobs: [job()], next_cursor: '["job","1","x","job-1"]', alarm_total: 7 }) });
  assert.match(paged, /<button[^>]*data-schedule-more="\[&quot;job&quot;,&quot;1&quot;,&quot;x&quot;,&quot;job-1&quot;\]"[^>]*>显示更多<\/button>/);
  assert.match(paged, /<details[^>]*data-schedule-alarms[^>]*>.*<small>7<\/small>/s);
  assert.doesNotMatch(paged, /data-schedule-empty/);
  assert.match(readFileSync("plugins/native/schedule/src/browser/client.ts", "utf8"), /queueMicrotask\(\(\) => select\(page, pending, "task"\)\)/);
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
      recoverReminder: unused,
      createTask: unused,
      updateTask: unused,
      archiveTask: unused,
      restoreTask: unused,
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
  assert.ok(SCHEDULE_NATIVE_PLUGIN_ROUTES.some((route) => route.route_id === "schedule.task.archive"));
});

test("读一条定时任务：先说每天几点跑、是否已停用，再是说明与每次回报", async () => {
  const unused = () => { throw new Error("unused"); };
  const task: ScheduleConversationTaskView = { task_id: "sct-1", title: "每天早上汇总 Inbox 未读", instructions: "把未读按来源归类", hour: 9, minute: 0,
    notify_important: true, enabled: false, archived: false, unread: false, job_id: null, last_run_at: null, last_error: null,
    created_at: "2026-09-29T00:00:00.000Z", updated_at: "2026-09-29T00:00:00.000Z", turns: [], clock_label: "09:00", next_due_at: null };
  const handlers = createScheduleActionHandlers("schedule-project", { listJobs: () => [], setEnabled: unused, listTasks: () => [task], pageTasks: unused, getTask: unused, recoverReminder: unused,
    createTask: unused, updateTask: unused, archiveTask: unused, restoreTask: unused, setTaskEnabled: unused, openTask: unused });
  const read = handlers.find(row => row.capability_id === "schedule.subject.read");
  assert.ok(read);
  const context = await read.handle({ actor_id: "test", project_id: "schedule-project", audience: "agent", principal: { kind: "assistant" }, permissions: [], beforeEffect: async () => {} },
    { subject_kind: "schedule_task", subject_id: "sct-1" }) as { content: string };
  assert.equal(context.content, "每天 09:00 运行（已停用）\n\n把未读按来源归类");
});

test("启用 Schedule 后导航出现且没有第二列目录", () => {
  const rail = railEntries(["goals", "inbox", "schedule", "feed"]).map((entry) => [entry.id, entry.label, entry.glyph]);
  assert.deepEqual(rail, [
    ["goals", "Goals", "target"],
    ["inbox", "Inbox", "inbox"],
    ["schedule", "Schedule", "timer"],
    ["feed", "Feed", "rss"],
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
    enabled_plugins: ["goals", "inbox", "schedule", "feed", "files"],
    stage_data: { schedule: { jobs: [job()], tasks: [] } },
  } as MolisWorkWebView;
  const html = renderMolisWorkWeb(view);
  assert.match(html, /data-plugin-id="schedule"[^>]*data-work-surface-open="schedule"/);
  assert.doesNotMatch(html, /data-directory-open="schedule"/);
  assert.match(html, /data-work-surface="schedule" data-work-surface-label="Schedule"/);
  const documents = [...html.matchAll(/<script type="application\/json" data-plugin-document>([^<]+)<\/script>/g)].map(match => JSON.parse(match[1]!));
  assert.ok(documents.some(document => /data-work-surface="schedule"/.test(document) && /data-schedule-job-id="job-1"/.test(document)), 'the actual Schedule projection is inert until mounted in its isolated frame');
});

test("N0705 rendered permission-read warning distinguishes retrying the read from the due task run in both languages", () => {
  const host = new UiHost(); host.register({ ...scheduleUiContribution, descriptor: { ...scheduleUiContribution.descriptor, plugin_id: scheduleManifest.plugin_uuid } });
  const words = registeredBuiltinText(scheduleManifest);
  assert.ok(words);
  for (const locale of ["zh", "en"] as const) {
    const text = pageText(locale, "schedule");
    const html = runWithLocale(locale, () => runWithRegisteredText(words, () => host.render({ contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, surface: "workbench", model: { ...model({ tasks: [task()] }), primitives: { ...primitives, text } } })));
    const warning = html.match(/<div[^>]*data-schedule-reads-failed[\s\S]*?<\/div>/u)?.[0] ?? "";
    assert.match(warning, locale === "zh" ? /可重试读取/u : /retry reading them/u);
    assert.match(warning, locale === "zh" ? /届时仍读不到则本轮失败/u : /that run fails/u);
    assert.doesNotMatch(warning, /last confirmed|上次确认/u);
  }
});

test("BL-schedule-one-off-detail a one-off task's rendered detail carries the day and time it runs for its edit; a daily task's does not, and the form has a place to say it", () => {
  const host = new UiHost();
  host.register(scheduleUiContribution);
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
