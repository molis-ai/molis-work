import { goalsPrompts } from "./plugin-ports.js";
import { goalApprovalOutcomes, goalSectionsDeclaration, goalSectionsTracking } from "./plugin-ports.js";
import { ATTENTION_SYNC_COLLECTION, PLUGIN_ATTENTION_READ_PERMISSION, PLUGIN_ATTENTION_WRITE_PERMISSION, PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION, PROJECT_JOURNAL_PERMISSION, HOST_ASSISTANT_WORK_CHANGED_EVENT, type PluginManifest, type PluginRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalPublication } from "./plugin-ports.js";
import { GOALS_ACTIONS } from "./actions.js";
import { GOALS_DATABASE } from "./project-database.js";
import { goalsPresentation, goalsPresentationActions } from "./presentation.js";
import { GOALS_PAGE_ROUTES } from "./collection-model.js";
import { GOALS_STAGE_CONTRIBUTION_ID, GOALS_UI_HELP } from "./ui.js";
import { GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX } from "./identity.js";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION } from "@molis-ai/molis-work-contracts/modules/acceptance";

export const ACTION_TEXT = {
  "goals.goal.pin": ["goals.goal.artifact.pin.title", "goals.goal.artifact.pin.description"],
  "goals.goal.preview": ["goals.goal.artifact.preview.title", "goals.goal.artifact.preview.description"],
  "goals.goal.compare": ["goals.goal.artifact.compare.title", "goals.goal.artifact.compare.description"],
  "goals.goal.continue": ["goals.goal.artifact.continue.title", "goals.goal.artifact.continue.description"],
  "goals.subject.read": ["goals.actions.subject-read.title", "goals.actions.subject-read.description"],
  "goals.search.entries": ["goals.actions.search-entries.title", "goals.actions.search-entries.description"],
  "goals.fragment.split": ["goals.actions.fragment-split.title", "goals.actions.fragment-split.description"],
  "goals.fragment.offers": ["goals.actions.fragment-offers.title", "goals.actions.fragment-offers.description"],
  "goals.artifacts.link_subjects": ["goals.actions.artifacts-link-subjects.title", "goals.actions.artifacts-link-subjects.description"],
  "goals.resume.summary": ["goals.actions.resume-summary.title", "goals.actions.resume-summary.description"],
  "goals.board.initialize": ["goals.actions.board-initialize.title", "goals.actions.board-initialize.description"],
  "goals.events.configure": ["goals.actions.events-configure.title", "goals.actions.events-configure.description"],
  "goals.events.report": ["goals.actions.events-report.title", "goals.actions.events-report.description"],
  "goals.progress.record": ["goals.actions.progress-record.title", "goals.actions.progress-record.description"],
  "goals.concerns.apply": ["goals.actions.concerns-apply.title", "goals.actions.concerns-apply.description"],
  "goals.decisions.request": ["goals.actions.decisions-request.title", "goals.actions.decisions-request.description"],
  "goals.decisions.cite": ["goals.actions.decisions-cite.title", "goals.actions.decisions-cite.description"],
  "goals.agreement.set": ["goals.actions.agreement-set.title", "goals.actions.agreement-set.description"],
  "goals.closure.submit": ["goals.actions.closure-submit.title", "goals.actions.closure-submit.description"],
  "goals.work.resume": ["goals.actions.work-resume.title", "goals.actions.work-resume.description"],
  "goals.events.acknowledge": ["goals.actions.events-acknowledge.title", "goals.actions.events-acknowledge.description"],
  "goals.inputs.bind": ["goals.actions.inputs-bind.title", "goals.actions.inputs-bind.description"],
  "goals.inputs.accept": ["goals.actions.inputs-accept.title", "goals.actions.inputs-accept.description"],
  "goals.inputs.release": ["goals.actions.inputs-release.title", "goals.actions.inputs-release.description"],
  "goals.inputs.restore": ["goals.actions.inputs-restore.title", "goals.actions.inputs-restore.description"],
  "goals.inputs.review_source": ["goals.actions.inputs-review-source.title", "goals.actions.inputs-review-source.description"],
  "goals.inputs.review_change": ["goals.actions.inputs-review-change.title", "goals.actions.inputs-review-change.description"],
  "goals.inputs.list": ["goals.actions.inputs-list.title", "goals.actions.inputs-list.description"],
  "goals.attach.list": ["goals.actions.attach-list.title", "goals.actions.attach-list.description"],
  "goals.attach.bind": ["goals.actions.attach-bind.title", "goals.actions.attach-bind.description"],
  "goals.attach.release": ["goals.actions.attach-release.title", "goals.actions.attach-release.description"],
  "goals.attach.candidates": ["goals.actions.attach-candidates.title", "goals.actions.attach-candidates.description"],
  "goals.attach.create": ["goals.actions.attach-create.title", "goals.actions.attach-create.description"],
  "goals.deliverables.add": ["goals.actions.deliverables-add.title", "goals.actions.deliverables-add.description"],
  "goals.deliverables.remove": ["goals.actions.deliverables-remove.title", "goals.actions.deliverables-remove.description"],
  "goals.links.restore": ["goals.actions.links-restore.title", "goals.actions.links-restore.description"],
  "goals.deliverables.list": ["goals.actions.deliverables-list.title", "goals.actions.deliverables-list.description"],
  "goals.deliverables.pin": ["goals.actions.deliverables-pin.title", "goals.actions.deliverables-pin.description"],
  "goals.deliverables.candidates": ["goals.actions.deliverables-candidates.title", "goals.actions.deliverables-candidates.description"],
  "goals.artifact_inputs.add": ["goals.actions.artifact-inputs-add.title", "goals.actions.artifact-inputs-add.description"],
  "goals.artifact_inputs.remove": ["goals.actions.artifact-inputs-remove.title", "goals.actions.artifact-inputs-remove.description"],
  "goals.artifact_inputs.list": ["goals.actions.artifact-inputs-list.title", "goals.actions.artifact-inputs-list.description"],
  "goals.artifact_inputs.pin": ["goals.actions.artifact-inputs-pin.title", "goals.actions.artifact-inputs-pin.description"],
  "goals.planning.impact": ["goals.actions.planning-impact.title", "goals.actions.planning-impact.description"],
  "goals.planning.graph.check": ["goals.actions.planning-graph-check.title", "goals.actions.planning-graph-check.description"],
  "goals.active.set": ["goals.actions.active-set.title", "goals.actions.active-set.description"],
  "goals.archive.set": ["goals.actions.archive-set.title", "goals.actions.archive-set.description"],
  "goals.trash.set": ["goals.actions.trash-set.title", "goals.actions.trash-set.description"],
  "goals.restore": ["goals.actions.restore.title", "goals.actions.restore.description"],
  "goals.trash.list": ["goals.actions.trash-list.title", "goals.actions.trash-list.description"],
  "goals.tree.submit": ["goals.actions.tree-submit.title", "goals.actions.tree-submit.description"],
  "goals.tree.read": ["goals.actions.tree-read.title", "goals.actions.tree-read.description"],
  "goals.tree.check": ["goals.actions.tree-check.title", "goals.actions.tree-check.description"],
  "goals.tree.decide": ["goals.actions.tree-decide.title", "goals.actions.tree-decide.description"],
  "goals.tree.review": ["goals.actions.tree-review.title", "goals.actions.tree-review.description"],
  "goals.decisions.review": ["goals.actions.decisions-review.title", "goals.actions.decisions-review.description"],
  "goals.relations.list": ["goals.actions.relations-list.title", "goals.actions.relations-list.description"],
  "goals.relations.add": ["goals.actions.relations-add.title", "goals.actions.relations-add.description"],
  "goals.relations.deactivate": ["goals.actions.relations-deactivate.title", "goals.actions.relations-deactivate.description"],
  "goals.policy.resolve": ["goals.actions.policy-resolve.title", "goals.actions.policy-resolve.description"],
  "goals.decisions.record": ["goals.actions.decisions-record.title", "goals.actions.decisions-record.description"],
  "goals.document.read": ["goals.actions.document-read.title", "goals.actions.document-read.description"],
  "goals.collection.read": ["goals.actions.collection-read.title", "goals.actions.collection-read.description"],
  "goals.stage.read": ["goals.actions.stage-read.title", "goals.actions.stage-read.description"],
  "goals.snapshot.read": ["goals.actions.snapshot-read.title", "goals.actions.snapshot-read.description"],
  "goals.contract.read": ["goals.actions.contract-read.title", "goals.actions.contract-read.description"],
  "goals.progress.receipt": ["goals.actions.progress-receipt.title", "goals.actions.progress-receipt.description"],
  "goals.list": ["goals.actions.list.title", "goals.actions.list.description"],
  "goals.state.read": ["goals.actions.state-read.title", "goals.actions.state-read.description"],
  "goals.states.read": ["goals.actions.states-read.title", "goals.actions.states-read.description"],
  "goals.directory.read": ["goals.actions.directory-read.title", "goals.actions.directory-read.description"],
  "goals.events.list": ["goals.actions.events-list.title", "goals.actions.events-list.description"],
  "goals.events.latest": ["goals.actions.events-latest.title", "goals.actions.events-latest.description"],
  "goals.timeline.list": ["goals.actions.timeline-list.title", "goals.actions.timeline-list.description"],
  "goals.events.read": ["goals.actions.events-read.title", "goals.actions.events-read.description"],
  "goals.history.list": ["goals.actions.history-list.title", "goals.actions.history-list.description"],
  "goals.history.read": ["goals.actions.history-read.title", "goals.actions.history-read.description"],
  "goals.create": ["goals.actions.create.title", "goals.actions.create.description"],
  "goals.discard": ["goals.actions.discard.title", "goals.actions.discard.description"],
  "goals.note": ["goals.actions.note.title", "goals.actions.note.description"],
  "goals.presentation.values": ["goals.actions.presentation-values.title", "goals.actions.presentation-values.description"],
  "goals.presentation.overview": ["goals.actions.presentation-overview.title", "goals.actions.presentation-overview.description"],
  "goals.items.create": ["goals.actions.items-create.title", "goals.actions.items-create.description"],
  "goals.items.next": ["goals.actions.items-next.title", "goals.actions.items-next.description"],
} as const;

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
    { permission: "artifact:write", reason: "将所选目标保存为可发布的固定版本", reason_text: { key: "goals.permission.artifact-write.reason" } },
    { permission: "artifacts:read", reason: "读取与目标关联的成果版本", reason_text: { key: "goals.permission.artifacts-read.reason" } },
    { permission: "goals:decide", reason: "记录你对目标事项或结构提案的决定", reason_text: { key: "goals.permission.goals-decide.reason" } },
    { permission: "model:invoke", reason: "在你选择拆分时，从选中的内容拟定目标步骤", reason_text: { key: "goals.permission.model-invoke.reason" } },
    { permission: "search:read", reason: "查找可引用的对象", reason_text: { key: "goals.permission.search-read.reason" } },
    { permission: "workspace:read", reason: "整理和核对目标时，读取你引用的项目文件", reason_text: { key: "goals.permission.workspace-read.reason" } },
    { permission: "storage:private", reason: "在当前项目中保存目标、关系、进展与提案记录", reason_text: { key: "goals.permission.storage-private.reason" } },
    { permission: PROJECT_JOURNAL_PERMISSION, reason: "把目标的关键事件和操作记录写进项目历史", reason_text: { key: "goals.permission.journal-project.reason" } },
    { permission: PLUGIN_ATTENTION_READ_PERMISSION, reason: "读取等待你决定的目标提醒", reason_text: { key: "goals.permission.attention-read.reason" } },
    { permission: PLUGIN_ATTENTION_WRITE_PERMISSION, reason: "为等待决定的目标创建或完成提醒", reason_text: { key: "goals.permission.attention-write.reason" } },
    { permission: PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, reason: "读取目标的交付物和输入资料引用", reason_text: { key: "goals.permission.context-ledger-read.reason" } },
    { permission: PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION, reason: "记下目标的交付物和输入资料引用", reason_text: { key: "goals.permission.context-ledger-write.reason" } },
    { permission: "actions:delegate", reason: "按你的权限读取成果版本，并请原插件将资料保存为固定版本", reason_text: { key: "goals.permission.actions-delegate.reason" } },
    { permission: "actions:invoke", reason: "读写目标的要求与认可记录", reason_text: { key: "goals.permission.actions-invoke.reason" } },
    { permission: ACCEPTANCE_READ_PERMISSION, reason: "读取目标关联的要求与认可状态", reason_text: { key: "goals.permission.acceptance-read.reason" } },
    { permission: ACCEPTANCE_REPORT_PERMISSION, reason: "同步目标的要求与验证汇报", reason_text: { key: "goals.permission.acceptance-report.reason" } },
  ],
  // A Goal's requirements are the platform's (contract-design §10.3): Goals reads them, and hangs a new Goal's, as the subject's provider.
  capabilities: { provides: [] },
  // A conversation that worked on a goal moved on: its page says how that conversation stands (`browser/goal-conversations.ts`).
  events: { publishes: [], subscribes: [{ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }] },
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
      title: "Goals, relationships, and work records", schema_version: 1, requires: [], sections: goalSectionsDeclaration, tracking: goalSectionsTracking, approval_outcomes: goalApprovalOutcomes,
      // One record is the whole board.
      subjects: [{ kind: "goal", table: "goals", id: "goal_id", record: "all", state: { table: "goal_event_work_status", of: "goal_id", column: "work_status" }, gone: { column: "trashed_at" }, parts: [...["acceptance_criteria", "goal_work_events", "input_bindings"].map(table => ({ table, of: "goal_id" })), ...["from_goal_id", "to_goal_id"].map(of => ({ table: "goal_relations", of }))] }] }, ATTENTION_SYNC_COLLECTION] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: GOALS_TEXT_PREFIX },
    help: GOALS_UI_HELP,
    contributions: [GOALS_STAGE_CONTRIBUTION_ID],
    style_features: ["artifact-embed", "document-dialogs", "focus-sections", "tree-document"],
    record_row: { selector: "[data-tree-item][data-goal-id]", id_dataset: "goalId" },
    page_routes: GOALS_PAGE_ROUTES,
    views: [
      { view_id: "stage", refresh: { revalidate_on_visible: true, triggers: [HOST_ASSISTANT_WORK_CHANGED_EVENT] }, slot: "stage", title: "Goals", title_text: { key: "goals.directory.name" }, contribution_id: GOALS_STAGE_CONTRIBUTION_ID,
        record_kinds: ["goal"],
        stage_data: { action: "goals.stage.read", input: ["collection", "goal_id"],
          read_input: ["view", "projection", "route_kind"], context: ["creatable_kinds", "artifacts"] } },
      { view_id: "tree", refresh: { revalidate_on_visible: true }, slot: "navigator", title: "Goals", title_text: { key: "goals.directory.name" }, contribution_id: GOALS_STAGE_CONTRIBUTION_ID, icon: "target", order: 10, group: "advance", rail: "core", pinned_default: true, accepts_objects: true },
    ],
  },
};
