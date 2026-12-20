import { goalsPrompts } from "./prompts.js";
import { goalApprovalOutcomes, goalSectionsDeclaration, goalSectionsTracking } from "./sync-sections.js";
import { ATTENTION_SYNC_COLLECTION, PLUGIN_ATTENTION_READ_PERMISSION, PLUGIN_ATTENTION_WRITE_PERMISSION, PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION, PROJECT_JOURNAL_PERMISSION, type PluginManifest, type PluginRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalPublication } from "./publication.js";
import { GOALS_ACTIONS } from "./actions.js";
import { GOALS_DATABASE } from "./project-database.js";
import { goalsPresentation, goalsPresentationActions } from "./presentation.js";
import { GOALS_PAGE_ROUTES } from "./page-routes.js";
import { GOALS_STAGE_CONTRIBUTION_ID, GOALS_UI_HELP } from "./ui.js";

import { GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX } from "./identity.js";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION } from "@molis-ai/molis-work-contracts/modules/acceptance";
export { GOALS_PLUGIN_ID };
/** The one job Goals keeps: the board and the decision reminders catch up once when a project opens (it writes Attention, which only an action or a job may). */
export const GOALS_CATCH_UP_JOB = "goals-catch-up";

/** The nine writes to a Goal's event document, each its own route (`goals.event-configure` …). */
const GOALS_EVENT_WRITES = ["event-configure", "event-report", "event-progress", "event-concern", "event-decision-request",
  "event-agree", "event-close", "event-resume", "event-note"] as const;

/**
 * The page's Goals operations, one handler each in `goalsRoutes` (PG094-09). The page calls them under Goals' plugin prefix,
 * `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891` and the path, and the Plugin Runtime dispatch checks their installation grants (S-15): Goals runs
 * on the Runtime supervisor, so a route here that declares a `permission` is judged by the installation's grants, not the address.
 */
const GOALS_ROUTES: PluginRouteDeclaration[] = [
  { route_id: "goals.create", method: "POST", path: "/goals" },
  { route_id: "goals.directory", method: "GET", path: "/goals/directory" },
  { route_id: "goals.relation-add", method: "POST", path: "/goals/:goalId/relations" },
  { route_id: "goals.relation-deactivate", method: "POST", path: "/relations/:relationId/deactivate" },
  { route_id: "goals.active", method: "POST", path: "/goals/:goalId/active" },
  { route_id: "goals.archive", method: "POST", path: "/goals/:goalId/archive" },
  { route_id: "goals.trash", method: "POST", path: "/goals/:goalId/trash" },
  { route_id: "goals.history-read", method: "GET", path: "/goals/:goalId/history/:itemId" },
  { route_id: "goals.event-read", method: "GET", path: "/goals/:goalId/events/:eventId" },
  { route_id: "goals.event-state", method: "GET", path: "/goals/:goalId/event-state" },
  { route_id: "goals.event-timeline", method: "GET", path: "/goals/:goalId/event-timeline" },
  ...GOALS_EVENT_WRITES.map((write): PluginRouteDeclaration => ({ route_id: `goals.${write}`, method: "POST", path: `/goals/:goalId/${write}` })),
  { route_id: "goals.deliverables-read", method: "GET", path: "/goals/:goalId/deliverables" },
  { route_id: "goals.deliverables-write", method: "POST", path: "/goals/:goalId/deliverables" },
  { route_id: "goals.artifact-inputs-read", method: "GET", path: "/goals/:goalId/artifact-inputs" },
  { route_id: "goals.artifact-inputs-write", method: "POST", path: "/goals/:goalId/artifact-inputs" },
  { route_id: "goals.inputs", method: "POST", path: "/goals/:goalId/inputs" },
];

/**
 * Declarative placement for the built-in Goals plugin (started by the Plugin Runtime from `registration` in src/registration.ts; its pages are the `workbench` export beside it).
 */
export const goalsManifest: PluginManifest = {
  prompts: goalsPrompts,
  plugin_uuid: GOALS_PLUGIN_ID,
  name: "Goals", name_text: { key: "goals.directory.name" },
  summary: "Set goals, propose steps, track progress and link source materials and deliverables. The person decides which proposals to accept.", summary_text: { key: "goals.directory.summary" },
  market: { category: "plan" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  // Every permission is required and written out here. The first four are what its actions ask of the caller
  // (`actionPermissionDeclarations` over `GOALS_ACTIONS`, which `tests/goals-project-database.test.ts` holds
  // this list to); the rest are what Goals asks of the platform's services: its own tables, the journal, Attention, the Context Ledger,
  // and other plugins' actions as the caller.
  permissions: [
    { permission: "goals:read", reason: "读取项目里的目标、进展、关系与历史记录", reason_text: { key: "goals.permission.goals-read.reason" } },
    { permission: "goals:write", reason: "新建、更新和推进项目里的目标", reason_text: { key: "goals.permission.goals-write.reason" } },
    { permission: "artifact:write", reason: "将所选目标固定为可发布的版本", reason_text: { key: "goals.permission.artifact-write.reason" } },
    { permission: "artifacts:read", reason: "读取与目标关联的成果版本", reason_text: { key: "goals.permission.artifacts-read.reason" } },
    { permission: "goals:decide", reason: "记录你对目标事项或结构提案的决定", reason_text: { key: "goals.permission.goals-decide.reason" } },
    { permission: "model:invoke", reason: "在你选择拆分时，从选中的内容拟定目标步骤", reason_text: { key: "goals.permission.model-invoke.reason" } },
    { permission: "search:read", reason: "查找可引用的对象", reason_text: { key: "goals.permission.search-read.reason" } },
    { permission: "storage:private", reason: "在项目库里保存目标、关系、进展与提案记录", reason_text: { key: "goals.permission.storage-private.reason" } },
    { permission: PROJECT_JOURNAL_PERMISSION, reason: "把目标的关键事件和操作记录写进项目历史", reason_text: { key: "goals.permission.journal-project.reason" } },
    { permission: PLUGIN_ATTENTION_READ_PERMISSION, reason: "读取等待你决定的目标提醒", reason_text: { key: "goals.permission.attention-read.reason" } },
    { permission: PLUGIN_ATTENTION_WRITE_PERMISSION, reason: "为等待决定的目标创建或完成提醒", reason_text: { key: "goals.permission.attention-write.reason" } },
    { permission: PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, reason: "读取目标的交付物和输入资料引用", reason_text: { key: "goals.permission.context-ledger-read.reason" } },
    { permission: PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION, reason: "记下目标的交付物和输入资料引用", reason_text: { key: "goals.permission.context-ledger-write.reason" } },
    { permission: "actions:delegate", reason: "按你的权限读取成果版本，并请原插件把资料固定为成果", reason_text: { key: "goals.permission.actions-delegate.reason" } },
    { permission: "actions:invoke", reason: "读写目标挂在系统里的要求与认可记录", reason_text: { key: "goals.permission.actions-invoke.reason" } },
    { permission: ACCEPTANCE_READ_PERMISSION, reason: "读取目标关联的要求与认可状态", reason_text: { key: "goals.permission.acceptance-read.reason" } },
    { permission: ACCEPTANCE_REPORT_PERMISSION, reason: "同步目标的要求与验证汇报", reason_text: { key: "goals.permission.acceptance-report.reason" } },
  ],
  // A Goal's requirements are the platform's (contract-design §10.3): Goals reads them, and hangs a new Goal's, as the subject's provider.
  capabilities: { provides: [] },
  actions: localizeManifestActions([...GOALS_ACTIONS, ...goalsPresentationActions, ...goalPublication.actions], ACTION_TEXT),
  presentation: goalsPresentation,
  home: { refresh: { revalidate_on_visible: true } },
  mainline: { refresh: { revalidate_on_visible: true } },
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [{ group_id: "goals", title: "目标", title_text: { key: "goals.read-group.goals.title" },
    description: "目标的状态、正文、进展记录、关系与资料", description_text: { key: "goals.read-group.goals.description" },
    actions: ["goals.list", "goals.state.read", "goals.directory.read", "goals.document.read", "goals.collection.read", "goals.snapshot.read", "goals.subject.read",
      "goals.search.entries", "goals.contract.read", "goals.events.list", "goals.events.latest", "goals.events.read", "goals.timeline.list", "goals.history.list",
      "goals.history.read", "goals.relations.list", "goals.inputs.list", "goals.deliverables.list", "goals.artifact_inputs.list"] }],
  // The four kinds of edge Goals writes from a Goal to an exact version in the 成果库 (its inputs and deliverables, and the proposals
  // of either that a person confirms). `deliverable-actions.ts` writes them; the 成果库 reads them from here, by kind.
  push: { kinds: [{ ...goalPublication.push, local_refs: [{ path: "/links", on_push: "remap" }] }] },
  artifacts: { produces: [goalPublication.produces], consumes: [], links: [
    { kind: "goal.input", role: "input" }, { kind: "goal.input.proposal", role: "input", proposal: true },
    { kind: "goal.output", role: "output" }, { kind: "goal.output.proposal", role: "output", proposal: true },
  ] },
  attention: { subjects: [{ type: "goal_decision", object_kind: "goal", reasons: [{ id: "goal_decision", attention: "needs_decision" }] }], waiting: ["goal_decision"] },
  databases: { partition: GOALS_DATABASE },
  background: { jobs: [{ job_id: GOALS_CATCH_UP_JOB, reason: "Open the goal board when the project opens and catch up pending decision reminders", permissions: ["storage:private", "attention:read", "attention:write", "journal:project"] }] },
  routes: GOALS_ROUTES,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  sync: { protocol_version: 1, collections: [{ id: 'project_goals',
      adapter: { projection: "owner", conflict: "keep-both" },
      title: "Goals, relationships, and work records", schema_version: 1, requires: [], sections: goalSectionsDeclaration, tracking: goalSectionsTracking, approval_outcomes: goalApprovalOutcomes }, ATTENTION_SYNC_COLLECTION] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: GOALS_TEXT_PREFIX },
    help: GOALS_UI_HELP,
    contributions: [GOALS_STAGE_CONTRIBUTION_ID],
    style_features: ["artifact-embed", "document-dialogs", "focus-sections", "tree-document"],
    record_row: { selector: "[data-tree-item][data-goal-id]", id_dataset: "goalId" },
    page_routes: GOALS_PAGE_ROUTES,
    views: [
      { view_id: "stage", refresh: { revalidate_on_visible: true }, slot: "stage", title: "Goals", contribution_id: GOALS_STAGE_CONTRIBUTION_ID,
        record_kinds: ["goal"],
        stage_data: { action: "goals.stage.read", input: ["collection", "goal_id"],
          read_input: ["view", "projection", "route_kind"], context: ["creatable_kinds", "artifacts"] } },
      { view_id: "tree", refresh: { revalidate_on_visible: true }, slot: "navigator", title: "Goals", contribution_id: GOALS_STAGE_CONTRIBUTION_ID, icon: "target", order: 10, group: "advance", rail: "core", pinned_default: true, accepts_objects: true },
    ],
  },
};
