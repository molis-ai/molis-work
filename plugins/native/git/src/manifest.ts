import { GIT_ACTIONS, gitActions } from "./action-definitions.js";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { CHUNKED_JSON_POST_BYTES } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { HOST_REVIEW_SETTLED_EVENT, HOST_WORKSPACE_CHANGED_EVENT, type PartitionPluginDatabaseDeclaration, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { CODING_CHANGESET_TYPE, DIFF_CHANGESET_SCHEMA_VERSION, DIFF_CHANGESET_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { GITHUB_SLOT } from "./changes.js";
import { GIT_FILE_CHANGED_EVENT, GIT_OPERATION_UPDATED_EVENT, GIT_RESULT_SCHEMA_VERSION, GIT_RESULT_TYPE } from "./events.js";

/**
 * What the person is sending to GitHub from here, one row for each place it goes (a thread, a line, a review, the merge). A row says what the
 * page asked for (`asked`), what goes out with the person's own changes to it (`input`), and what is known of it; GitHub's own record is read
 * from GitHub. The plain comments the person is done with. And what they had another plugin fix, one row for each check, thread or comment: the request it
 * was handed over by, and the files that held changes before it began (`before`); how it goes is read from the one who does it. Whether the person's own
 * notes on GitHub are gone by without a press here (`git_note_watch`), and each one that was, so that none is gone by twice.
 */
const GIT_DATABASE_SCHEMA = `
  CREATE TABLE git_pull_sends (
    send_id TEXT PRIMARY KEY, version INTEGER NOT NULL, repository TEXT NOT NULL, number INTEGER, kind TEXT NOT NULL, target TEXT NOT NULL,
    action TEXT NOT NULL, asked TEXT NOT NULL, input TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'unknown', 'sent')),
    problem TEXT, result TEXT, attempted_at TEXT, lost_at TEXT, moved_at TEXT NOT NULL
  );
  CREATE INDEX git_pull_sends_pull ON git_pull_sends (repository, number);
  CREATE TABLE git_pull_handled (comment_id TEXT PRIMARY KEY);
  CREATE TABLE git_pull_fixes (
    fix_id TEXT PRIMARY KEY, request_id TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('check', 'thread', 'comment', 'note')), target TEXT NOT NULL,
    head_sha TEXT NOT NULL, executor TEXT NOT NULL, began TEXT NOT NULL, earlier TEXT NOT NULL, started_at TEXT NOT NULL
  );
  CREATE INDEX git_pull_fixes_pull ON git_pull_fixes (repository, number);
  CREATE TABLE git_note_watch (one INTEGER PRIMARY KEY CHECK (one = 1), watch TEXT NOT NULL);
  CREATE TABLE git_pull_notes (comment_id TEXT PRIMARY KEY, repository TEXT NOT NULL, number INTEGER NOT NULL, refused TEXT, told INTEGER NOT NULL CHECK (told IN (0, 1)), taken_at TEXT NOT NULL);
`;

export const GIT_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1,
  schema: GIT_DATABASE_SCHEMA,
  read_permission: "storage:private",
  write_permission: "storage:private",
  deletion: { label: { key: "git.project-deletion.data" }, order: 66 },
};

export const GIT_PLUGIN_ID = "920e5488-c8d1-41dc-a336-5bcfd3581a69";
/** Named, not imported: subscribing to a Plugin is not depending on its code. */
const CODING_PLUGIN_ID = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const CODING_RUN_UPDATED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.run-updated";

/** The one thing Git tells the person by itself; what waits for their approval is told by the platform. */
export const PUSH_FAILED_CHANNEL = "push-failed";
/** Whether what was told still stands, looked at again as Git starts. */
export const GIT_PUSHES_JOB = "pushes";

export const GIT_WORKSPACE_INPUT_PORT = "workspace";
export const GIT_RUN_CHANGESET_INPUT_PORT = "run-changeset";
export const GIT_CHANGESET_OUTPUT_PORT = "changeset";
export const GIT_RESULT_OUTPUT_PORT = "result";

/** Looks once for the person's notes on GitHub when Git starts. */
export const GIT_NOTES_JOB = "git-notes";
export const GIT_UI_CONTRIBUTION_ID = "io.molis.work.native.git.ui.v1";

export const gitUiContribution: UiPageContribution = definePrimaryPageContribution(GIT_UI_CONTRIBUTION_ID, "Git");

export const gitUiDescriptor: UiContributionDeclaration = gitUiContribution.descriptor;

/** What the platform asks when the outcome of any operation but staging is not known. */
const RECONCILE = { capability_id: gitActions.reconcileOperation.capability_id };

/**
 * Git: what is in the working tree, and what a Run wants put there.
 *
 * The Run's change set is an **optional** input, not a requirement: Git is
 * perfectly useful with nothing but a workspace bound, and making the Coding
 * connection mandatory would stop it activating in a project that has no
 * Coding sessions at all.
 *
 * It publishes a single-file change set on `changeset` so the same comparison
 * surface renders a working-tree change and a prepared one, and a receipt on
 * `result` so whoever asked for an operation learns how it went.
 */
export const gitManifest: PluginManifest = {
  plugin_uuid: GIT_PLUGIN_ID,
  name: "Git", name_text: { key: "git.directory.name" },
  summary: "Inspect repository status, changes and operation results. Prepare staging, commit, branch, push and pull request operations for the person's approval.", summary_text: { key: "git.directory.summary" },
  market: { category: "develop" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "artifact:read", reason: "读取项目文件夹引用、已保存的 Git 差异与待确认的改动", reason_text: { key: "git.permission.artifact-read.reason" } },
    { permission: "artifact:write", reason: "保存工作区差异副本与已确定的 Git 操作固定版本", reason_text: { key: "git.permission.artifact-write.reason" } },
    { permission: "storage:private", reason: "在本地保存当前选中的差异、提交说明草稿和冲突解决草稿", reason_text: { key: "git.permission.storage-private.reason" } },
    { permission: "workspace:read", reason: "只读查看项目关联文件夹的 Git 状态、分支摘要、差异和冲突文件", reason_text: { key: "git.permission.workspace-read.reason" } },
    // Starting a review only: whether the stage or the Git operation happens is a person's to approve, every time (PG-009).
    { permission: "review:git-index", reason: "暂存或取消暂存：在 Git 页面点击时立即执行；由 AI 或其他插件发起时会先征求你的批准", reason_text: { key: "git.permission.review-git-index.reason" } },
    { permission: "review:git-operation", reason: "本地提交：在 Git 页面点击时立即执行且可撤回；分支、推送、合并、拉取、解决冲突，以及由 AI 发起的操作会先征求你的批准", reason_text: { key: "git.permission.review-git-operation.reason" } },
    // A writer's worktree and bringing a child's result back, for a plugin that runs rounds (Coding), moved here with the Host's service (109-2).
    { permission: "review:git-commit-push", reason: "逐一列出所选文件供你核对，经你批准后才提交并推送", reason_text: { key: "git.permission.review-git-commit-push.reason" } },
    { permission: "review:git-worktree-remove", reason: "发起移除独立工作树审批，经你批准后才删除文件夹", reason_text: { key: "git.permission.review-git-worktree-remove.reason" } },
    { permission: "review:git-worktree", reason: "发起创建独立工作树审批，经你批准后才创建文件夹", reason_text: { key: "git.permission.review-git-worktree.reason" } },
    { permission: "review:git-integration", reason: "发起将独立工作树对话的文件改动应用回主工作区的审批，经你批准后才写入", reason_text: { key: "git.permission.review-git-integration.reason" } },
    // The platform's restricted executor: Git runs git only through it, never a process of its own (S-git-plugin-command-scope).
    // Pull requests: Git asks the GitHub plugin, as itself, with the account the person chose below. The credential never reaches Git.
    { permission: "connections:use", reason: "使用你选择的 GitHub 账号读取此仓库的 PR", reason_text: { key: "git.permission.connections-use.reason" } },
    { permission: "sources:pull_connector", reason: "启用「自动执行我的 PR 评论」后，由平台用你选择的 GitHub 账号留意此仓库的 PR 有没有新动静", reason_text: { key: "git.permission.sources-pull-connector.reason" } },
    { permission: "actions:invoke", reason: "调用 GitHub 插件读取 PR、检查状态和评论", reason_text: { key: "git.permission.actions-invoke.reason" } },
    // What the person approved on the platform's card goes out as their own act, through the action directory (S-plugin-send-card).
    { permission: "actions:delegate", reason: "仅发送你在确认卡片上批准的内容，或将你点击「去修复」的事项委派给其他插件", reason_text: { key: "git.permission.actions-delegate.reason" } },
    { permission: "agent:run", reason: "当你点击「去修复」或启用「自动执行我的 PR 评论」时，委托可修改项目文件的插件在新对话中进行修复", reason_text: { key: "git.permission.agent-run.reason" } },
    { permission: "notifications:write", reason: "在已批准的推送失败或结果未确认，以及 PR 评论触发的任务完成或未完成时通知你", reason_text: { key: "git.permission.notifications-write.reason" } },
    { permission: "vcs:run", reason: "仅在关联的项目文件夹内按平台安全边界调用 git（Git 可能会执行仓库配置的 Git hooks）", reason_text: { key: "git.permission.vcs-run.reason" } },
  ],
  databases: { partition: GIT_DATABASE },
  notifications: { channels: [
    { channel_id: PUSH_FAILED_CHANNEL, name: "推送异常", name_text: { key: "git.notification.kind-push-failed" }, description: "你批准的推送失败或结果未确认时通知", description_text: { key: "git.notification.kind-push-failed-about" }, recommended: "gentle" },
    { channel_id: "note-done", name: "PR 评论任务已完成", name_text: { key: "git.notes.channel.done" }, description: "PR 评论触发的修改已完成，等待你核对后提交并推送", description_text: { key: "git.notes.channel.done-about" }, recommended: "gentle" },
    { channel_id: "note-stopped", name: "PR 评论任务未完成", name_text: { key: "git.notes.channel.stopped" }, description: "PR 评论任务未启动、未完成，或自动执行已停用", description_text: { key: "git.notes.channel.stopped-about" }, recommended: "gentle" },
  ] },
  background: { jobs: [
    { job_id: GIT_PUSHES_JOB, reason: "启动时核对此前推送失败或结果未确认的分支，若已推送或已删除则撤回通知", permissions: ["storage:private"] },
    // Kept at every start, where a job is refused while one of the permissions it names is not held, and Git with it. So it names only what it reads itself; Git's own action does the rest, and each use of a service there is checked as always.
    { job_id: GIT_NOTES_JOB, reason: "启动时检查是否有新的 /molis PR 评论", permissions: ["storage:private"] },
  ] },
  vcs: { programs: ["git"] },
  connections: { slots: [{ slot_id: GITHUB_SLOT, service_id: "github", reason: "Read this repository's pull requests, checks and comments", reason_text: { key: "git.permission.connections-use.reason" } }] },
  // The person-reviewed operations Git starts, each with its permission above; the platform draws the card by its shape (batch 109-2).
  reviews: { kinds: [
    { kind: "git-index", document: "file-changes", title_text: { key: "git.review.git-index.title" }, writes_workspace: true,
      reconcile_action: { capability_id: gitActions.reconcileIndex.capability_id } },
    { kind: "git-operation", document: "operation", title_text: { key: "git.review.git-operation.title" }, writes_workspace: true, reconcile_action: RECONCILE },
    { kind: "git-commit-push", document: "file-changes", title_text: { key: "git.review.git-commit-push.title" }, writes_workspace: true, reconcile_action: RECONCILE },
    // A worktree is made beside the output, never in it: other writers of the output are not told the folder is busy.
    { kind: "git-worktree-remove", document: "operation", title_text: { key: "git.review.git-worktree-remove.title" }, writes_workspace: true, reconcile_action: RECONCILE },
    { kind: "git-worktree", document: "operation", title_text: { key: "git.review.git-worktree.title" }, writes_workspace: false, reconcile_action: RECONCILE },
    { kind: "git-integration", document: "file-changes", title_text: { key: "git.review.git-integration.title" }, writes_workspace: true, reconcile_action: RECONCILE },
  ] },
  capabilities: {
    provides: [],
  },
  actions: GIT_ACTIONS,
  artifacts: { produces: [], consumes: [] },
  // Change sets and run receipts are exchange data for Diff and Coding; they are not 成果.
  process_items: {
    produces: [
      { artifact_type_id: DIFF_CHANGESET_TYPE, schema_version: DIFF_CHANGESET_SCHEMA_VERSION },
      { artifact_type_id: GIT_RESULT_TYPE, schema_version: GIT_RESULT_SCHEMA_VERSION },
    ],
    consumes: [
      { artifact_type_id: GIT_RESULT_TYPE, schema_version: GIT_RESULT_SCHEMA_VERSION },
      { artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1 },
    ],
  },
  ports: {
    inputs: [{ port: GIT_RUN_CHANGESET_INPUT_PORT, artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1, optional: true }],
    outputs: [
      {
        port: GIT_CHANGESET_OUTPUT_PORT,
        artifact_type_id: DIFF_CHANGESET_TYPE,
        schema_version: DIFF_CHANGESET_SCHEMA_VERSION,
      },
      {
        port: GIT_RESULT_OUTPUT_PORT,
        artifact_type_id: GIT_RESULT_TYPE,
        schema_version: GIT_RESULT_SCHEMA_VERSION,
      },
    ],
  },
  events: {
    publishes: [{ event_type_id: GIT_FILE_CHANGED_EVENT, type_version: 1 }, { event_type_id: GIT_OPERATION_UPDATED_EVENT, type_version: 1 }],
    subscribes: [
      { event_type_id: CODING_RUN_UPDATED_EVENT, type_version: 1, from_plugin_ids: [CODING_PLUGIN_ID] },
      // Operations Git asked for, once a person approved and the Host ran them. Only the Host sends it, so no source is named.
      { event_type_id: HOST_REVIEW_SETTLED_EVENT, type_version: 1 },
      // Every person-approved workspace operation of this project, whoever asked: a Coding worktree or integration too (BL-379).
      // The Host broadcasts it to each installation that subscribes and holds `workspace:read`.
      { event_type_id: HOST_WORKSPACE_CHANGED_EVENT, type_version: 1 },
    ],
  },
  routes: [
    { route_id: "git.results", method: "GET", path: "/results" },
    { route_id: "git.save-result", method: "POST", path: "/results" },
    { route_id: "git.state", method: "GET", path: "/state" },
    { route_id: "git.select-diff", method: "POST", path: "/diff" },
    { route_id: "git.prepare-index", method: "POST", path: "/prepare-index" },
    { route_id: "git.summary", method: "GET", path: "/summary" },
    { route_id: "git.commits.take", method: "POST", path: "/commits/taken" },
    { route_id: "git.signing.read", method: "GET", path: "/signing" },
    { route_id: "git.signing.set", method: "POST", path: "/signing" },
    { route_id: "git.signing.known", method: "GET", path: "/signing/known" },
    { route_id: "git.withdraw-operation", method: "POST", path: "/operations/withdraw" },
    { route_id: "git.pulls.list", method: "GET", path: "/pulls" },
    { route_id: "git.pulls.read", method: "GET", path: "/pulls/detail" },
    { route_id: "git.pulls.discussion", method: "GET", path: "/pulls/discussion" },
    { route_id: "git.pulls.handle", method: "POST", path: "/pulls/handled" },
    { route_id: "git.pulls.file", method: "GET", path: "/pulls/file" },
    { route_id: "git.pulls.check", method: "GET", path: "/pulls/check" },
    { route_id: "git.pulls.fix", method: "POST", path: "/pulls/fixes" },
    { route_id: "git.pulls.fixes", method: "GET", path: "/pulls/fixes" },
    { route_id: "git.pulls.fix-stop", method: "POST", path: "/pulls/fixes/stop" },
    { route_id: "git.pulls.ask", method: "POST", path: "/pulls/sends", max_body_bytes: CHUNKED_JSON_POST_BYTES },
    { route_id: "git.pulls.sends", method: "GET", path: "/pulls/sends" },
    { route_id: "git.pulls.check-send", method: "POST", path: "/pulls/sends/check" },
    { route_id: "git.notes.read", method: "GET", path: "/notes" },
    { route_id: "git.notes.close", method: "POST", path: "/notes/close" },
    { route_id: "git.conflict", method: "GET", path: "/conflict" },
    { route_id: "git.operations", method: "GET", path: "/operations" },
    { route_id: "git.prepare-operation", method: "POST", path: "/operations", max_body_bytes: CHUNKED_JSON_POST_BYTES },
  ],
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "git" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "git.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "git.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "git.help.example-1" }, { key: "git.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "git.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "git.help.advanced-summary" }, body: { key: "git.help.advanced" } },
        ],
      }],
    },
    contributions: [GIT_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-git-path]", id_dataset: "gitItem" },
    style_features: ["settings-document"],
    views: [
      {
        view_id: "changes",
        slot: "navigator",
        embeddable: true,
        title: "Git",
        title_text: { key: "git.directory.name" },
        contribution_id: GIT_UI_CONTRIBUTION_ID,
        icon: "git-branch",
        order: 29,
      },
    ],
  },
};
