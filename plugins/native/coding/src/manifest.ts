import { skillBodyPath, bindTitleDirectoryHandler, bindPresentationOverviewHandler, createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { codingPrompts, codingMethods, CODING_SETTINGS_UI_CONTRIBUTION_ID, CODING_UI_CONTRIBUTION_ID } from "./skills.js";
import { memoryLearningActions } from "@molis-ai/molis-work-contracts/services/memory";
import { CHUNKED_JSON_POST_BYTES } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { ACCEPTANCE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { SEARCH_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/search";
import { AGENT_SIDE_PANEL_PERMISSION, CONTINUE_JOB, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { GIT_PLUGIN_ID } from "./git-actions.js";
import { KNOWLEDGE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/knowledge";
import { SKILLS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/skills";
import { PROMPT_COMMANDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { PLUGIN_VCS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { CODING_GOAL_CONTEXT_TYPE, CODING_PLAN_TYPE, CODING_CHANGESET_TYPE, CODING_DIAGRAM_TYPE, CODING_REPORT_TYPE, CODING_TEXT_EXCERPT_TYPE, CODING_ARTIFACT_SCHEMA_VERSIONS } from "./artifacts.js";
import { CODING_RUN_UPDATED_EVENT, codingSync } from "./events.js";
import { CODING_REVIEWER_ROLE, codingAgentManifest, type CodingRoleId } from "./roles.js";
import { CODING_ACTIONS, codingOnboardingTake, codingCreateSessionAction, codingWriteDraft } from "./route-actions.js";
import { codingExecutorActions } from "./executor-actions.js";
import { codingArtifactPreview } from "./report.js";
import { codingBackgroundTasks, CODING_DATABASE, toDirectoryEntries, type CodingSessionStore } from "./store.js";
import { codingWorkEventsAction } from "./work-events.js";
import { CODING_PLUGIN_ID, SECOND_LOOK_SETTING, codingResultDocument, codingRoundMaterials } from "./contract.js";
import { ActionError, bindActionHandler, tellsOf, type ActionCallContext, type ActionDefinition, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineDirectoryListAction, type DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction, type PresentationDeclaration, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { sessionTitleFor, CODING_SESSION_MARKS } from "./words.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { waitsOnPerson, type CodingSessionEntry } from "./projection.js";

export { CODING_PLUGIN_ID };

/**
 * Coding's declarations.
 *
 * `app`, and that is true: the Host starts this Plugin through Plugin
 * Runtime and draws its stage from the view it returns (`project-plugin-stages.ts`),
 * with the companions it embeds filling the slots that view opens. It was
 * `native` until that path existed, because a Manifest claiming `app` while
 * the shell drew the Plugin itself would have been a lie.
 *
 * The other six built-ins stay `native`: they are still composed at build time.
 *
 * Files, Git, Shelf and Goal supply optional fixed source material.
 * Their absence never blocks an ordinary task.
 */
const ROLE_WORD = {
  reader: "coding.role.reader",
  planner: "coding.role.planner",
  reviewer: "coding.role.reviewer",
  builder: "coding.role.builder",
} as const;

const settingsRoles = codingAgentManifest.roles.map(role => {
  const name = ROLE_WORD[role.role_id as CodingRoleId];
  const hint = role.role_id === CODING_REVIEWER_ROLE ? "coding.settings.role.reviewer"
    : role.execution === "operate" ? "coding.settings.execution.command" : "coding.settings.execution.read-only";
  return { name: { key: name }, hint: { key: hint } };
});

// Merged from presentation.ts
const rawValues = definePresentationValuesAction("coding.presentation.values", ["coding_session"], "Coding 对话显示字段", ["artifact:read"]);
const values = { ...rawValues, action: { ...rawValues.action, owner_only: true as const, title_text: { key: "coding.action.presentation-values.title" }, description: "Read coding session titles, statuses, and timestamps for cards and lists.", description_text: { key: "coding.action.presentation-values.description" } } };
const rawOverview = definePresentationOverviewAction("coding.presentation.overview", "Coding 对话首页概况", ["artifact:read"]);
const overview = { ...rawOverview, action: { ...rawOverview.action, owner_only: true as const, title_text: { key: "coding.action.presentation-overview.title" }, description: "Read recent coding sessions and quick-start entry for the project overview.", description_text: { key: "coding.action.presentation-overview.description" } } };
const rawDirectory = defineDirectoryListAction("coding.directory.list", ["artifact:read"]);
const directoryList = { ...rawDirectory, action: { ...rawDirectory.action, owner_only: true as const } };
const { capability_id } = codingCreateSessionAction;
const start = { capability_id };
const text = { type: "string" } as const;
const entry = objectSchema({
  session_id: text, title: text, updated_at: text, state: { enum: Object.keys(CODING_SESSION_MARKS) },
  untitled: { type: "boolean" }, goal_id: text, goal_title: text,
}, ["session_id", "title", "updated_at", "state"]);

const stageInput = { ...objectSchema({}), additionalProperties: false } as const;

/** The first paint needs the session directory without runtime, folder, model or draft data. */
export const codingStage = createActionDefinition<InferActionInput<typeof stageInput>, { sessions: CodingSessionEntry[] }>("coding.stage.read", "query", {
  title: "读取 Coding 对话目录", title_text: { key: "coding.action.stage.title" },
  description: "Read this project's active Coding session directory and known goal titles for the current owner.",
  description_text: { key: "coding.action.stage.description" },
  owner_only: true, audiences: ["user"], permissions: ["artifact:read"], subject_kinds: ["coding_session"],
  input_schema: stageInput,
  output_schema: objectSchema({ sessions: { type: "array", items: entry } }),
});
export const codingPresentationActions = [values, overview, directoryList, codingStage];

export const codingPresentation = {
  objects: [{
    kind: "coding_session",
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" }, { key: "created_at", role: "happened_at" }],
    status: { field: "status", map: { idle: { ring: "idle" }, running: { ring: "running" }, paused: { ring: "paused" },
      "waiting-answer": { ring: "answer", attention: "needs_decision" }, "waiting-approval": { ring: "approval", attention: "needs_decision" },
      failed: { ring: "failed", attention: "failed" }, stopped: { ring: "stopped" }, cancelled: { ring: "cancelled" },
      "reconcile-required": { ring: "verify" }, queued: { ring: "queued" }, done: { ring: "done" } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "updated_at"] },
      card: { fields: ["title", "status", "created_at", "updated_at"] }, peek: { fields: ["title", "status", "created_at", "updated_at"] } },
    text: { lines: ["title", "status", "updated_at"] },
    // A session can be made into a work item on the mainline; Coding offers no 「建成」 or next step of its own.
    item: {},
  }],
  overview: { capability_id: overview.capability_id, start: [start] },
} as const satisfies PresentationDeclaration;

/** What gives files as a round left them, or as a passage was taken from one. */
const TELLS_OF_FILES: ReadonlySet<string> = new Set(["coding.changesets.read", "coding.excerpts.read", "coding.artifacts.preview"]);
/** All that is read here is of the person's conversations with an AI, down to a title: whoever goes without those is given none of it. */
const tellsOfWork = (definition: ActionDefinition): ActionDefinition => definition.operation !== "query" ? definition
  : tellsOf(definition, "sessions:history", ...(TELLS_OF_FILES.has(definition.capability_id) ? ["workspace:read"] : []));

/** The session list, stage and presentation reads all belong to the local owner. */
export function createCodingPresentationHandlers(projectId: string, sessions: Pick<CodingSessionStore, "get" | "begun">, ownerActorId: string | undefined, knownTitle: (goalId: string) => string | undefined) {
  const assertOwner = (caller: ActionCallContext) => {
    if (!ownerActorId || caller.actor_id !== ownerActorId) {
      throw new ActionError("actions.owner_mismatch", "Presentation requires the local owner", { text_key: "common.error.forbidden" });
    }
  };
  return [
    bindTitleDirectoryHandler(directoryList, caller => {
      assertOwner(caller);
      return [{ rows: sessions.begun(projectId).map((session): DirectoryListRow => {
        const row: DirectoryListRow = { id: session.session_id, title: sessionTitleFor(session) };
        if (waitsOnPerson(session.state)) row.state = "waiting";
        if (session.state === "running") row.state = "running";
        return row;
      }) }];
    }, { add: { label: { key: "coding.session.new-title" }, target: "intake", id: "session" } }),
    bindActionHandler(codingStage, (_input, caller) => {
      assertOwner(caller);
      if (caller.project_id !== projectId) throw new ActionError("actions.forbidden", "The requested project does not own this directory.", { text_key: "common.error.forbidden" });
      return { sessions: toDirectoryEntries(sessions.begun(projectId), knownTitle) };
    }),
    bindPresentationValuesHandler(values, (input, caller) => {
      assertOwner(caller);
      return { items: input.subjects.filter(subject => subject.kind === "coding_session").map((subject): PresentationValueItem => {
        try {
          const session = sessions.get(projectId, subject.id);
          const title = session.untitled ? tryUiText("coding.session.new-title") ?? session.title : session.title;
          if (!session.archived) return { subject, revision: session.updated_at, state: "ok",
            values: { title, status: session.state, updated_at: session.updated_at, created_at: session.created_at } };
        } catch (error) {
          if (!(error instanceof ActionError && error.code === "coding.session_unknown")) throw error;
        }
        return { subject, revision: "0", state: "deleted" };
      }) };
    }),
    bindPresentationOverviewHandler(overview, 50, (_input, caller) => {
      assertOwner(caller);
      const recent = sessions.begun(projectId);
      return { summary: { key: recent.length ? "coding.presentation.summary" : "coding.presentation.empty" },
        subjects: recent.map(session => ({ kind: "coding_session", id: session.session_id })), start: [start] };
    }),
  ];
}

export const codingManifest: PluginManifest = {
  prompts: codingPrompts,
  plugin_uuid: CODING_PLUGIN_ID,
  name: "Coding", name_text: { key: "coding.directory.name" },
  sync: codingSync,
  summary: "Plan, implement, and review code changes in an authorized workspace. Keep a record of each turn.", summary_text: { key: "coding.directory.summary" },
  market: { category: "develop" },
  memory_scene: "coding",
  memory: {
    categories: [{ category_id: "coding", name: "Coding", name_text: { key: "coding.memory.coding.name" },
      keeps: "Coding conventions, reply tone, how problems get traced.", keeps_text: { key: "coding.memory.coding.keeps" },
      open_when: "When writing or reading code in Coding.", open_when_text: { key: "coding.memory.coding.open-when" },
      cards: [
        { card_id: "conventions", name: "Project conventions", name_text: { key: "coding.memory.conventions.name" }, keeps: "Coding conventions for this project.", keeps_text: { key: "coding.memory.conventions.keeps" },
          open_when: "Before changing code.", open_when_text: { key: "coding.memory.conventions.open-when" } },
        { card_id: "replies", name: "Reply style", name_text: { key: "coding.memory.replies.name" }, keeps: "Tone and length of replies to the person.", keeps_text: { key: "coding.memory.replies.keeps" },
          open_when: "Whenever you reply to the person.", open_when_text: { key: "coding.memory.replies.open-when" }, suggested_scope: "everywhere" },
      ] }],
    reads: [{ provider_id: "system.assistant", category_id: "conversation", reason: "To write and work the way the person already told the Assistant.", reason_text: { key: "coding.memory.reads-conversation" } }],
  },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  // The separate worktrees a session may work in and their integration are Git's (batch 109-2): enabling Coding enables Git with it, and
  // without Git its rounds work in the project's folders.
  dependencies: [{ plugin_uuid: GIT_PLUGIN_ID, enable_with: true, optional: true, reason: "对话用的独立工作树，以及把其中的改动带回，由 Git 提供；没有 Git 时各轮直接在项目的文件夹里改",
    reason_text: { key: "coding.dependency.git.reason" } }],
  permissions: [
    { permission: SEARCH_READ_PERMISSION, reason: "在引用面板中查找你当前有权查看的引用对象", reason_text: { key: "coding.permission.search-read.reason" } },
    { permission: "goals:read", reason: "可选：读取已关联目标的当前约定、状态和固定版本来源", reason_text: { key: "coding.permission.goals-read.reason" } },
    { permission: ACCEPTANCE_READ_PERMISSION, reason: "读取已关联目标的需求原文", reason_text: { key: "coding.permission.acceptance-read.reason" } },
    { permission: "goals:write", reason: "可选：经你确认，将已保存的执行报告记为原目标的进展。", reason_text: { key: "coding.permission.goals-write.reason" } },
    { permission: "artifact:read", reason: "读取本项目已保存的执行报告、计划与变更集", reason_text: { key: "coding.permission.artifact-read.reason" } },
    { permission: KNOWLEDGE_READ_PERMISSION, reason: "读取你为下一轮选择的项目资料", reason_text: { key: "coding.permission.knowledge-read.reason" } },
    { permission: PROMPT_COMMANDS_READ_PERMISSION, reason: "可选：读取主目录下 .molis/commands 和 .claude/commands 中的自定义命令；命令仅为提示词文本，不附带任何权限", reason_text: { key: "coding.permission.prompt-commands-read.reason" } },
    { permission: SKILLS_READ_PERMISSION, reason: "列出能力库里供 Coding 使用的技能，并按本轮选择读取正文", reason_text: { key: "coding.permission.skills-read.reason" } },
    { permission: "agent:run", reason: "让 AI 在项目里读写代码、运行任务，用你设置的模型", reason_text: { key: "coding.permission.agent-run.reason" } },
    // Web search and connected MCP servers name this service; a round reaches them through the platform, and what sends out asks first.
    { permission: "connections:use", reason: "通过你连接的账号和 MCP 服务发起请求，例如网页搜索。已授权的请求可能自动发出，需要你批准时会先询问。", reason_text: { key: "coding.permission.connections-use.reason" } },
    { permission: "storage:private", reason: "保存 Coding 草稿、对话设置与文件验收记录", reason_text: { key: "coding.permission.storage-private.reason" } },
    // Coding drives Git's actions that run git or gh, so it holds vcs:run itself; with no `vcs` it has no git service of its own (batch 113
    // #2627, coordinator ruling 12-05, not the user's words).
    { permission: PLUGIN_VCS_PERMISSION, reason: "通过 Git 查看项目仓库、创建独立工作树并整合改动；git 命令由 Git 插件在本机执行", reason_text: { key: "coding.permission.vcs-run.reason" } },
    { permission: AGENT_SIDE_PANEL_PERMISSION, reason: "执行任务时查看侧栏浏览器中的网页；操作前会先征求你的同意（已长期允许的网站和应用，以及项目未设为「谨慎」时的本机网页除外）。开启「允许 AI 使用电脑」后，也可查看和操作本机应用", reason_text: { key: "coding.permission.side-panel.reason" } },
    {
      permission: "artifact:write",
      reason: "将变更快照、执行报告与图表保存为带来源和版本的项目成果",
      reason_text: { key: "coding.permission.artifact-write.reason" },
    },
    { permission: "workspace:read", reason: "读取已关联项目目录里的目录与文本，用于任务中 @ 提到的文件与目录", reason_text: { key: "coding.permission.workspace-read.reason" } },
    { permission: "sessions:history", reason: "执行任务时，参考归入这个项目的其他 AI 工具对话", reason_text: { key: "coding.permission.sessions-history.reason" } },
    { permission: "materials:read", reason: "将添加或粘贴的图片保存为会话附件。带图发送时，图片会交给模型。", reason_text: { key: "coding.permission.materials-read.reason" } },
    { permission: "model:read", reason: "读取全局模型设置里可用的模型，供每一轮选用；不发起模型请求", reason_text: { key: "coding.permission.model-read.reason" } },
    // The round's model call is the Agent runtime's; `model:invoke` covers only Coding's two drafts (`coding.drafts.write`): the
    // commit message and the title of an untitled session. Turned off, only those two stop (PG-035).
    { permission: "model:invoke", reason: "可选：起草提交说明，并给未命名的对话起标题", reason_text: { key: "coding.permission.model-invoke.reason" } },
  ],
  capabilities: {
    provides: [],
  },
  // The run report is the version people keep; plans, goal context, change sets and diagrams are exchange data.
  artifacts: {
    produces: [{ artifact_type_id: CODING_REPORT_TYPE, schema_version: 1, title: "Coding 执行报告", title_text: { key: "coding.artifacts.type-title" }, searchable_fields: ["task", "model_answer", "body_markdown"], preview: { capability_id: "coding.artifacts.preview" }, copy_out: true }],
    consumes: [CODING_REPORT_TYPE].map(artifact_type_id => ({ artifact_type_id, schema_version: CODING_ARTIFACT_SCHEMA_VERSIONS[artifact_type_id]! })),
  },
  // A change set is text a person may copy out of the project (Shelf takes it); the rest stays exchange data.
  process_items: {
    produces: [CODING_PLAN_TYPE, CODING_GOAL_CONTEXT_TYPE, CODING_CHANGESET_TYPE, CODING_DIAGRAM_TYPE, CODING_TEXT_EXCERPT_TYPE].map(artifact_type_id => ({ artifact_type_id, schema_version: CODING_ARTIFACT_SCHEMA_VERSIONS[artifact_type_id]!,
      ...(artifact_type_id === CODING_CHANGESET_TYPE ? { copy_out: true as const } : {}) })),
    consumes: [CODING_PLAN_TYPE, CODING_GOAL_CONTEXT_TYPE, CODING_CHANGESET_TYPE].map(artifact_type_id => ({ artifact_type_id, schema_version: CODING_ARTIFACT_SCHEMA_VERSIONS[artifact_type_id]! })),
  },
  ports: {
    // What a round takes from elsewhere is picked from project knowledge (specs/project-knowledge §9), not wired in by port.
    inputs: [],
    outputs: [
      { port: "changeset", artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1 },
      { port: "report", artifact_type_id: CODING_REPORT_TYPE, schema_version: 1 },
      { port: "diagram", artifact_type_id: CODING_DIAGRAM_TYPE, schema_version: 1 },
    ],
  },
  events: {
    // What Coding tells the project: a round stopped or waits to be checked, so what it changed on disk should be read again.
    publishes: [{ event_type_id: CODING_RUN_UPDATED_EVENT, type_version: 1 }],
    subscribes: [],
  },
  agent: codingAgentManifest,
  // Whether the person has each piece of work looked over, wherever they use Coding.
  person_settings: { keys: [{ key: SECOND_LOOK_SETTING, kind: "preference", portable: true }] },
  methods: codingMethods.map(({ body: _body, ...declared }) => ({ ...declared, tools: [...declared.tools], body: skillBodyPath(declared.skill_id) })),
  databases: { partition: CODING_DATABASE },
  // Its sessions in the list of background work, as rows of the overview table in its own library (`overviewRows`, store.ts).
  overview_projection: { kinds: ["background_task"] },
  // What waits for an approval needs no kind here: the platform tells that for every plugin.
  // What runs on after the call that set it off, each stopping with the activation. PG-038: an accepted round is followed until it
  // settles (start-round.ts). `continue` is the platform's to run: a round the person queued begins (waits.ts). The session state and goal
  // titles are read and saved apart from the page's read-only queries (observation-job.ts).
  background: { jobs: [
    { job_id: "follow", reason: "持续跟踪已开始的执行轮次直至结束，并同步更新对话状态", permissions: [] },
    { job_id: CONTINUE_JOB, reason: "在排队的等待条件满足时，自动启动下一轮执行", permissions: ["artifact:read", "storage:private"] },
    { job_id: "observe", reason: "独立读取并保存对话状态，页面查询保持只读", permissions: ["artifact:read", "storage:private"] },
    { job_id: "observe-goals", reason: "可选：在已授予 goals:read 时同步保存关联目标标题，供目录立即可读", permissions: ["storage:private", "goals:read"] },
  ] },
  // Redeemed by this Runtime instance and bound to the person who owns the sessions; their routes forward to them.
  presentation: codingPresentation,
  // 可承接上手材料 (batch12-design §7): onboarding hands Coding the person's code folder through this action, never by name.
  actions: ([{ ...memoryLearningActions.run, action: { ...memoryLearningActions.run.action, owner_only: true } }, ...CODING_ACTIONS, ...codingPresentationActions, ...Object.values(codingExecutorActions), codingOnboardingTake, codingRoundMaterials, codingWriteDraft, codingArtifactPreview, codingResultDocument, codingBackgroundTasks, codingWorkEventsAction] as readonly ActionDefinition[]).map(tellsOfWork),
  routes: [
    { route_id: "coding.read-subtask-conversation", method: "GET", path: "/sessions/:sessionId/runs/:runId/subagents/:childId/conversation" },
    { route_id: "coding.wait-subtask-conversation", method: "GET", path: "/sessions/:sessionId/runs/:runId/subagents/:childId/conversation/live" },
    { route_id: "coding.check-subtask-request", method: "GET", path: "/sessions/:sessionId/runs/:runId/subagents/:childId/conversation/request" },
    { route_id: "coding.command-subtask", method: "POST", path: "/sessions/:sessionId/runs/:runId/subagents/:childId/conversation" },
    { route_id: "coding.evaluate-step", method: "POST", path: "/sessions/:sessionId/steps/:stepId/verdict" },
    { route_id: "coding.worktrees", method: "GET", path: "/workspaces/:workspaceId/worktrees" },
    { route_id: "coding.remove-worktree", method: "POST", path: "/workspaces/:workspaceId/worktrees/:worktreeId/remove" },
    { route_id: "coding.prepare-worktree", method: "POST", path: "/workspaces/:workspaceId/worktrees" },
    { route_id: "coding.read-worktree-integration", method: "GET", path: "/sessions/:sessionId/worktrees/:worktreeId/integration" },
    { route_id: "coding.prepare-worktree-integration", method: "POST", path: "/sessions/:sessionId/worktrees/:worktreeId/integration", max_body_bytes: CHUNKED_JSON_POST_BYTES },
    { route_id: "coding.control-subagent", method: "POST", path: "/sessions/:sessionId/runs/:runId/subagents/:childId" },
    { route_id: "coding.read-plan", method: "GET", path: "/sessions/:sessionId/plan" },
    { route_id: "coding.plan-code", method: "GET", path: "/sessions/:sessionId/plan/code" },
    { route_id: "coding.change-plan", method: "POST", path: "/sessions/:sessionId/plan" },
    { route_id: "coding.plan-document", method: "POST", path: "/sessions/:sessionId/plan/document" },
    { route_id: "coding.characters", method: "GET", path: "/sessions/:sessionId/characters" },
    { route_id: "coding.read-changeset", method: "GET", path: "/sessions/:sessionId/runs/:runId/changeset" },
    { route_id: "coding.review-files", method: "POST", path: "/sessions/:sessionId/runs/:runId/file-review" },
    { route_id: "coding.save-changeset", method: "POST", path: "/sessions/:sessionId/runs/:runId/changeset" },
    { route_id: "coding.changeset-output", method: "POST", path: "/sessions/:sessionId/runs/:runId/changeset/output" },
    { route_id: "coding.reports", method: "GET", path: "/reports" },
    { route_id: "coding.artifacts", method: "GET", path: "/artifacts" },
    { route_id: "coding.goals", method: "GET", path: "/goals" },
    { route_id: "coding.goal-context", method: "GET", path: "/goals/:goalId" },
    { route_id: "coding.read-goal", method: "GET", path: "/sessions/:sessionId/goal" },
    { route_id: "coding.select-goal", method: "PUT", path: "/sessions/:sessionId/goal" },
    { route_id: "coding.read-report", method: "GET", path: "/sessions/:sessionId/runs/:runId/report" },
    { route_id: "coding.save-report", method: "POST", path: "/sessions/:sessionId/runs/:runId/report" },
    { route_id: "coding.report-output", method: "GET", path: "/sessions/:sessionId/runs/:runId/report/output" },
    { route_id: "coding.select-report-output", method: "POST", path: "/sessions/:sessionId/runs/:runId/report/output" },
    { route_id: "coding.report-progress", method: "GET", path: "/sessions/:sessionId/runs/:runId/report/progress" },
    { route_id: "coding.record-report-progress", method: "POST", path: "/sessions/:sessionId/runs/:runId/report/progress" },
    { route_id: "coding.recovery", method: "GET", path: "/sessions/:sessionId/recovery" },
    { route_id: "coding.step-outcomes", method: "GET", path: "/sessions/:sessionId/runs/:runId/outcomes" },
    { route_id: "coding.recover-run", method: "POST", path: "/sessions/:sessionId/runs/:runId/recover" },
    { route_id: "coding.continuation", method: "GET", path: "/sessions/:sessionId/runs/:runId/continuation" },
    { route_id: "coding.change-step", method: "POST", path: "/sessions/:sessionId/steps" },
    { route_id: "coding.step-work", method: "GET", path: "/sessions/:sessionId/steps" },
    { route_id: "coding.checkpoints", method: "GET", path: "/sessions/:sessionId/checkpoints" },
    { route_id: "coding.prepare-rewind", method: "POST", path: "/sessions/:sessionId/checkpoints/:checkpointId/rewind" },
    { route_id: "coding.read-look-setting", method: "GET", path: "/look-setting" },
    { route_id: "coding.save-look-setting", method: "POST", path: "/look-setting" },
    { route_id: "coding.save-mcp", method: "POST", path: "/mcp" },
    { route_id: "coding.control-mcp", method: "POST", path: "/mcp/:serverId/control" },
    { route_id: "coding.state", method: "GET", path: "/state" },
    { route_id: "coding.list-sessions", method: "GET", path: "/sessions" },
    { route_id: "coding.create-session", method: "POST", path: "/sessions" },
    { route_id: "coding.discard-session", method: "POST", path: "/sessions/:sessionId/discard" },
    { route_id: "coding.read-session", method: "GET", path: "/sessions/:sessionId" },
    { route_id: "coding.session-binding", method: "GET", path: "/sessions/:sessionId/binding" },
    { route_id: "coding.subject-state", method: "GET", path: "/sessions/:sessionId/subject-state" },
    { route_id: "coding.subject", method: "GET", path: "/sessions/:sessionId/subject" },
    { route_id: "coding.search-entries", method: "GET", path: "/search/entries" },
    { route_id: "coding.read-runs", method: "GET", path: "/sessions/:sessionId/runs" },
    { route_id: "coding.commit-draft", method: "POST", path: "/sessions/:sessionId/runs/:runId/commit-draft" },
    { route_id: "coding.files", method: "GET", path: "/sessions/:sessionId/files" },
    { route_id: "coding.symbols", method: "GET", path: "/sessions/:sessionId/symbols" },
    { route_id: "coding.pick", method: "GET", path: "/sessions/:sessionId/pick" },
    { route_id: "coding.compact", method: "POST", path: "/sessions/:sessionId/compact" },
    { route_id: "coding.fork-session", method: "POST", path: "/sessions/:sessionId/fork" },
    { route_id: "coding.ask-beside", method: "POST", path: "/sessions/:sessionId/ask" },
    { route_id: "coding.export-session", method: "GET", path: "/sessions/:sessionId/export" },
    { route_id: "coding.command-output", method: "GET", path: "/sessions/:sessionId/runs/:runId/commands/:callId" },
    { route_id: "coding.update-session", method: "PATCH", path: "/sessions/:sessionId" },
    { route_id: "coding.start-run", method: "POST", path: "/sessions/:sessionId/runs" },
    // One picture of at most 5 MB, as base64 in JSON (routes-images.ts).
    { route_id: "coding.attachments", method: "POST", path: "/sessions/:sessionId/attachments", max_body_bytes: 7_100_000 },
    // A passage let go over the session's box, kept for its next send (excerpts.ts).
    { route_id: "coding.excerpts", method: "POST", path: "/sessions/:sessionId/excerpts", max_body_bytes: 2_000_000 },
    { route_id: "coding.excerpt", method: "GET", path: "/excerpts/:excerptId" },
    { route_id: "coding.commands", method: "GET", path: "/commands" },
    { route_id: "coding.round-images", method: "GET", path: "/sessions/:sessionId/runs/:runId/images" },
    // A source a reply cites, by its material id (routes-sources.ts).
    { route_id: "coding.cited-source", method: "GET", path: "/sessions/:sessionId/runs/:runId/sources" },
    { route_id: "coding.scope-check", method: "POST", path: "/sessions/:sessionId/scope-check" },
    { route_id: "coding.queued-round", method: "POST", path: "/sessions/:sessionId/queued" },
    { route_id: "coding.messages", method: "GET", path: "/sessions/:sessionId/messages" },
    { route_id: "coding.message-cancel", method: "POST", path: "/sessions/:sessionId/messages/:messageId/cancel" },
    { route_id: "coding.background", method: "GET", path: "/sessions/:sessionId/background" },
    { route_id: "coding.priority", method: "POST", path: "/sessions/:sessionId/priority" },
    { route_id: "coding.background-stop", method: "POST", path: "/sessions/:sessionId/background/:taskId/stop" },
    { route_id: "coding.end-session", method: "POST", path: "/sessions/:sessionId/end" },
    { route_id: "coding.control-run", method: "POST", path: "/sessions/:sessionId/control" },
    { route_id: "coding.card-run", method: "POST", path: "/sessions/:sessionId/cards/:cardId/run" },
    { route_id: "coding.card-dismiss", method: "POST", path: "/sessions/:sessionId/cards/:cardId/dismiss" },
  ],
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "coding" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "coding.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "coding.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "coding.help.example-1" }, { key: "coding.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "coding.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "coding.help.advanced-summary" }, body: { key: "coding.help.advanced" } },
        ],
      }],
    },
    record_row: { selector: "[data-coding-session]", id_dataset: "codingSession" },
    style_features: ["composition", "composer", "subtask-conversation", "command-and-review", "settings-document", "input-receipts", "interaction", "task-board", "conversation-reading"],
    contributions: [CODING_UI_CONTRIBUTION_ID, CODING_SETTINGS_UI_CONTRIBUTION_ID],
    views: [
      // Session changes arrive as notices (the store tells them, plugin.ts). The page reads again itself each time it is shown; on focus
      // it also takes models, directories and tools changed elsewhere, which send Coding no notice.
      { view_id: "conversation", slot: "stage", title: "Coding", title_text: { key: "coding.directory.name" }, contribution_id: CODING_UI_CONTRIBUTION_ID, accepts_objects: true,
        stage_data: { action: codingStage.capability_id }, refresh: { revalidate_on_focus: true } },
      // The task board of the conversation in front, in the workbench's right column; the page opens it when work begins (browser/side-board.ts).
      { view_id: "tasks", slot: "side", context_binding: "focused-object", title: "任务", title_text: { key: "coding.tasks.label" }, contribution_id: CODING_UI_CONTRIBUTION_ID, icon: "list", order: 53 },
      // The plan of that conversation, read and changed beside it; the page opens it from its own 「查看计划」.
      { view_id: "plan", slot: "side", context_binding: "focused-object", side_width: "half", title: "计划", title_text: { key: "coding.board.plan" }, contribution_id: CODING_UI_CONTRIBUTION_ID, icon: "flag", order: 52 },
      {
        view_id: "directory",
        slot: "navigator",
        refresh: { revalidate_on_visible: true },
        title: "Coding",
        title_text: { key: "coding.directory.name" },
        contribution_id: CODING_UI_CONTRIBUTION_ID,
        icon: "code",
        order: 53,
        group: "code",
      },
      {
        view_id: "settings",
        slot: "settings",
        title: "Coding",
        title_text: { key: "coding.directory.name" },
        contribution_id: CODING_SETTINGS_UI_CONTRIBUTION_ID,
        settings_overview: {
          description: { key: "coding.settings.lede" },
          sections: [{ title: { key: "coding.settings.roles" }, label: { key: "coding.attach.character" }, rows: settingsRoles }],
          projects: { title: { key: "coding.settings.mcp.title" }, hint: { key: "coding.settings.choose-project" } },
        },
        settings_runtimes: true,
        settings_mcp_connections: true,
        settings_checks: true,
        icon: "code",
      },
    ],
  },
};
