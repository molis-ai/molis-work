import { GOALS_PLUGIN_ID } from "../identity.js";
import { FRAGMENT_OFFERS_INPUT_SCHEMA, type FragmentOffersInput, WORK_ITEM_PROMOTION_PROTOCOL, type ActionDefinition, type ActionIntake, type ActionResultView, type InferActionInput, type WorkItemPromotionRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { objectLinkTemplate } from "@molis-ai/molis-work-contracts/platform/object-link";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { BoardSnapshot, CreateGoalIntentInput, CreateGoalIntentResult, GoalEventDecisionResult, GoalEventDirectoryItem, GoalsCommandApi,
  RecordGoalUserDecisionInput } from "./goals.js";
import type { GoalTreeProposalCheckInput, GoalTreeProposalCheckResult, GoalTreeProposalDecideInput, GoalTreeProposalDecisionResult,
  GoalTreeProposalListQuery, GoalTreeProposalListResult, GoalTreeProposalRecord, GoalTreeProposalSubmitInput } from "./governance-collaboration.js";
import { goalIntentSourceKinds } from "./goal-events.js";
import { affectsGoalSlices, goalAction } from "./goal-action-definition.js";
import { arraySchema as array, nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { text, identifier, count, boolean, object, enumeration, scope, change, effect, decision, goalDirectoryItemSchema } from "./goal-event-action-schemas.js";
import { boardSnapshotSchema } from "./goal-snapshot-action-schemas.js";
import * as tree from "./goal-tree-action-schemas.js";

export type InitializeBoardOutput = { project_id: string; replayed: boolean; observed_event_cursor: number };
export type GoalCreateActionInput = Omit<CreateGoalIntentInput, "project_id" | "actor_id" | "actor_kind">;
export type GoalDecisionActionInput = Omit<RecordGoalUserDecisionInput, "project_id" | "authority" | "acceptance">;
type Business<Input> = Omit<Input, "project_id" | "actor_id" | "submitted_session_id" | "runtime_actor_id" | "authority">;

/** A source taken as an input of a Goal as it was then: the receipt holds the digest of what was confirmed, not a live link. Only the person's
 * call records it `confirmed`; every other caller (assistant, agent, workflow, MCP client) records it `proposed`, and it stays so until the person
 * accepts it (`goals.inputs.accept`) or removes it (`goals.inputs.release`). */
export interface GoalConfirmedInput {
  binding_id: string;
  goal_id: string;
  source: { kind: "feed_item"; id: string };
  name: string;
  snapshot_digest: string | null;
  state: "proposed" | "confirmed" | "inactive";
  created_at: string;
}
const confirmedSource = object({ kind: enumeration(["feed_item"]), id: { ...identifier, maxLength: 200 } });
/** What the owner of a source computes of it: `sha256:` and 64 lower-case hex digits; the reason is one bounded sentence like a deliverable's. */
const snapshotDigest = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" };
export const goalConfirmedInputSchema = object({ binding_id: text, goal_id: text, source: confirmedSource, name: text, snapshot_digest: { type: ["string", "null"] },
  state: enumeration(["proposed", "confirmed", "inactive"]), created_at: text });

/**
 * Where a plan in hand becomes proposed goal steps (context-program §21.10). `goals.tree.submit` only files a proposal that the person
 * approves in Goals, so the entry is `proposes`: the surface always shows a card first, there is nothing to undo (withdrawing a proposal is
 * the approval decision, `goals.tree.decide`, which an undo must not stand in for), and the rules alone never push it for a passage.
 * The prepare query keeps the selected passage. Only the person running the card asks the model for steps.
 */
export const GOALS_TREE_INTAKE: ActionIntake = {
  intake_id: "breakdown", item_kind: "goal_tree_proposal", title: "目标步骤", verb: "拆成步骤", effect: "proposes",
  describe: "一段计划或一串步骤：拆成可以跟踪、验收的目标步骤，只是提议，要在 Goals 里确认才生效；不是随手记一件事，也不是已经定下的目标",
  examples: ["把这周的发布计划拆成目标步骤", "把这几条拆成可以推进的目标", "这段方案变成可以验收的步骤"],
  prepare: { capability_id: "goals.fragment.offers" },
};

/**
 * Where a person starts a Goal from nothing (contract-design §2.4): the project home's starting point and the overview's 「从哪开始」 read
 * this one declaration. It takes no material, so no bar offers it; choosing it opens the create form on Goals' stage.
 */
const GOALS_START_INTAKE: ActionIntake = {
  intake_id: "goal", item_kind: "goal", title: "目标", verb: "新建目标", describe: "明确要做成什么的一件事，可以跟踪、验收", accepts: [], examples: [],
  start: { title: "推进一个目标", hint: "明确要做成什么，接着往下走。", title_text: { key: "goals.directory.start-title" }, hint_text: { key: "goals.directory.start-hint" },
    open: { view_id: "stage", panel: "create-dialog" } },
};

/** What the card says once the proposal is filed: it is not in force yet, and the way on is Goals. */
export const GOALS_TREE_SUBMIT_RESULT: ActionResultView = {
  summary: "已提交目标提案：要在 Goals 里确认才生效",
  link: { label: "去 Goals 确认", href_template: objectLinkTemplate({ surface: GOALS_PLUGIN_ID, fragment: "{/proposal/proposal_id}" }) },
};

/** An action only the person can call, through a protected entry: the other audiences never see it. */
function userOnly<Input, Output>(definition: ActionDefinition<Input, Output>, permissions?: string[]): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, audiences: ["user"], ...(permissions ? { permissions } : {}) } };
}

const initialize = goalAction<{ idempotency_key: string }, InitializeBoardOutput>("goals.board.initialize", "初始化目标资料库",
  "在当前可信管理上下文中为本项目初始化尚不存在的目标资料库；不创建项目目录绑定，不覆盖已有资料库，重试保留原请求键", "local_write",
  object({ idempotency_key: identifier }), object({ project_id: text, replayed: boolean, observed_event_cursor: count }));
const submit = goalAction<Business<GoalTreeProposalSubmitInput>, { proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number }>("goals.tree.submit", "提交结构提案",
  "提交新目标及父子或依赖关系的待确认提案；提交不会创建正式目标。五项及以上变化须提供整份 narrative 和逐项 explanation。用户通过 Web 或管理入口审批后落地", "local_write", tree.treeSubmitInputSchema, tree.treeSubmitResultSchema);
const treeSubmit: ActionDefinition<Business<GoalTreeProposalSubmitInput>, { proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number }> = {
  ...submit, action: { ...submit.action, result_view: GOALS_TREE_SUBMIT_RESULT } };
export interface GoalSplitInput {
  fragment: FragmentOffersInput["fragment"];
  summary: string;
  idempotency_key: string;
}
const split = goalAction<GoalSplitInput, { proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number }
  | { json_invalid: true; text: string }>("goals.fragment.split", GOALS_TREE_INTAKE.verb,
  "用模型将选中的内容拆为步骤，提交提案供本人确认", "local_write",
  object({ fragment: FRAGMENT_OFFERS_INPUT_SCHEMA.properties.fragment, summary: identifier, idempotency_key: identifier }),
  { oneOf: [tree.treeSubmitResultSchema, object({ json_invalid: { const: true }, text })] });
const goalTreeDecisionRef = { capability_id: "goals.tree.decide" } as const;
const goalEventDecisionRef = { capability_id: "goals.decisions.record" } as const;

const treeDecide = goalAction<Business<GoalTreeProposalDecideInput>, GoalTreeProposalDecisionResult<never>>(goalTreeDecisionRef.capability_id, "审批结构提案",
  "保存用户通过受保护入口作出的逐项或整组决定；整组确认全有或全无。实际用户和操作出处由 Host 提供", "local_write", tree.treeDecideInputSchema, tree.treeDecisionResultSchema);
const goalIdField = { ...identifier, title: "目标" };
const decide = goalAction<GoalDecisionActionInput, GoalEventDecisionResult>(goalEventDecisionRef.capability_id, "记录用户决定",
  "保存用户本人通过受保护入口作出的决定；模型只能请求或引用决定。作者及操作出处由 Host 注入，仍核对原请求和当前承诺", "local_write",
  object({ goal_id: goalIdField, idempotency_key: identifier, request_id: identifier, selected_option_id: identifier,
    conclusion: identifier, accepts_requirements: boolean, effects: array({ ...effect, properties: { ...effect.properties as Record<string, unknown>, action: identifier } }), authorized_change: change,
    scope: { ...scope, required: [] } }, ["goal_id", "idempotency_key", "conclusion"]),
  object({ event_id: identifier, observed_event_cursor: count, replayed: boolean, recorded: { const: true }, decision }));

/** Reader declarations carry text keys; the approval service binds their owners when it presents the request. */
export type GoalSourceReviewOffer = Omit<TrustedReviewOffer, "request"> & { request: Omit<TrustedReviewOffer["request"], "choices"> & {
  choices: readonly (Omit<TrustedReviewOffer["request"]["choices"][number], "label"> & { label: { key: string } })[];
} };
const inputSourceReview = reviewReader<GoalSourceReviewOffer>("goals.inputs.review_source", "goal", "查看待复核的来源版本");
const inputReviewFields = {
  goal_id: { ...identifier, type: "string", title: "目标" }, binding_id: { ...identifier, type: "string" },
  expected_old_digest: { ...snapshotDigest, type: "string" }, observed_new_digest: { ...snapshotDigest, type: "string" },
  note: { type: "string" },
} as const;
const inputReviewSchema = { oneOf: [
  { type: "object", properties: { ...inputReviewFields, decision: { const: "adopt_latest" } },
    required: ["goal_id", "binding_id", "decision", "expected_old_digest", "observed_new_digest"] },
  { type: "object", properties: { ...inputReviewFields, decision: { const: "remove" } },
    required: ["goal_id", "binding_id", "decision", "expected_old_digest"] },
] } as const;
const inputReviewChange = goalAction<InferActionInput<typeof inputReviewSchema>, { decision: "adopt_latest"; binding_id: string; snapshot_digest: string } | { decision: "remove"; binding_id: string }>(
  "goals.inputs.review_change", "复核来源变更",
  "本人核对原文后采纳当前版本或移除目标中的引用。提交时再次核对绑定与原文的版本", "local_write", inputReviewSchema,
  { oneOf: [object({ decision: { const: "adopt_latest" }, binding_id: identifier, snapshot_digest: snapshotDigest }),
    object({ decision: { const: "remove" }, binding_id: identifier })] });

const protectedInputReview = protectedDecision(inputReviewChange, inputSourceReview);
const eventReview = reviewReader("goals.decisions.review", "goal", "查看目标事件决定");
const treeReview = reviewReader("goals.tree.review", "goal-tree-proposal", "查看目标树决定");

function reviewReader<Output = TrustedReviewOffer>(id: string, subject: string, title: string) {
  const definition = goalAction<InferActionInput<typeof TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA>, Output>(id, title,
    "查看原对象和已选事项，供本人确认。", "query", TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, { type: "object" });
  return { ...definition, action: { ...definition.action, audiences: ["user"] as const, subject_kinds: [subject] } };
}

function protectedDecision<I, O>(definition: ActionDefinition<I, O>, reader: Pick<typeof eventReview, "capability_id" | "action">) {
  const action = userOnly(definition, ["goals:decide"]);
  return { ...action, action: { ...action.action, subject_kinds: reader.action.subject_kinds,
    requires_trusted_decision: true as const, trusted_decision_request: { capability_id: reader.capability_id } } };
}

/**
 * The Goals actions the platform's own entries call (command line, management MCP, onboarding, Feed promotion, project arrival); the plugin
 * declares and handles these same objects. Calls still go through the action gateway, which checks the caller and picks the provider.
 */
export const goalEntryActions = {
  /** The project's name is the directory's, not Goals', so the input no longer carries a title. */
  initialize: userOnly(initialize),
  treeSubmit,
  // R8 product preset (A4 #27): page cards run through the Assistant. Its gateway must ask the person even under automatic approval.
  fragmentSplit: { ...split, action: { ...split.action, audiences: ["user", "agent"] as const, scheduling: "concurrent" as const,
    plugin: false as const, delegation: "confirmation-only" as const,
    agent_scenario: { id: "goal-steps", title: "Propose goal steps", instructions: "Ask the person before using the model to split the selection.",
      review: { kind: "goal-steps", title: "拆成步骤", fields: [{ field: "summary", label: "提案" }] } },
    permissions: [...split.action.permissions, "model:invoke", "attention:write"], execution: { cost: "metered" as const },
    intake: GOALS_TREE_INTAKE, result_view: { summary: "拆分结果", text_pointer: "/text", title_pointer: "/proposal/summary", link: GOALS_TREE_SUBMIT_RESULT.link } } },
  treeRead: goalAction<Business<GoalTreeProposalListQuery>, GoalTreeProposalListResult>("goals.tree.read", "读取结构提案",
    "读取当前项目的结构提案；可按提案 ID 或根目标筛选", "query", tree.treeReadInputSchema, tree.treeReadResultSchema),
  treeCheck: goalAction<Business<GoalTreeProposalCheckInput>, GoalTreeProposalCheckResult>("goals.tree.check", "检查结构提案",
    "检查提案的事实基线及目标关系约束，保存检查结果；预检回滚正式目标和关系变更", "local_write", tree.treeCheckInputSchema, tree.treeCheckResultSchema),
  treeDecide: affectsGoalSlices(protectedDecision(treeDecide, treeReview), "home", "search", "mainline"),
  treeReview,
  active: goalAction<{ goal_id: string; reason?: string; idempotency_key: string }, ReturnType<GoalsCommandApi["setActiveGoal"]>>("goals.active.set", "设为当前目标",
    "选择当前未完成且不在归档/回收站的目标；不启动工作，不改变完成状态", "local_write",
    object({ goal_id: goalIdField, reason: text, idempotency_key: identifier }, ["goal_id", "idempotency_key"]), object({ active_goal_id: text, observed_event_cursor: count, replayed: boolean })),
  /** The board in the snapshot no longer carries a name. */
  snapshot: goalAction<Record<string, never>, BoardSnapshot>("goals.snapshot.read", "读取项目目标完整快照",
    "读取当前项目的目标资料：全部目标、关系和结构提案；不含事件正文，需要时用 goals.events.list 或 goals.history.list 读取", "query", object({}), boardSnapshotSchema),
  decide: affectsGoalSlices(protectedDecision(decide, eventReview), "home", "search", "mainline"),
  eventReview,
  create: affectsGoalSlices(withPromotionRole(goalAction<GoalCreateActionInput, CreateGoalIntentResult>("goals.create", "创建目标", "保存目标原始意图、要求及关系；创建本身不会完成目标。重试须保留相同 idempotency_key", "local_write",
    object({ title: identifier, outcome: text, why: text, business_logic: text, priority: { type: "number", minimum: 0, maximum: 100 },
      goal_id: { ...text, title: "目标" }, parent_goal_id: text, dependency_goal_ids: { type: "array", items: text },
      requirements: { type: "array", items: object({ requirement_id: text, statement: identifier, human_decision_required: boolean }, ["statement"]) },
      source_kind: { enum: [...goalIntentSourceKinds] }, idempotency_key: identifier }, ["title", "idempotency_key"]),
    object({ goal: object({ goal_id: text, project_id: text, title: text, outcome: text }), replayed: boolean, observed_event_cursor: count,
      recorded: { const: true }, completion_effect: { const: false } }), false, GOALS_START_INTAKE), "create"), "home", "search", "mainline"),
  directoryItem: withPromotionRole(goalAction<{ goal_id: string }, GoalEventDirectoryItem | null>("goals.directory.read", "读取目标目录项", "按目标 ID 读取目录摘要；不存在、已归档或已丢弃时返回 null", "query",
    object({ goal_id: goalIdField }), nullable(goalDirectoryItemSchema)), "directory.read"),
  inputsReviewSource: { ...inputSourceReview, action: { ...inputSourceReview.action, scheduling: "concurrent" as const,
    required_actions: [{ capability_id: materialsActions.read.capability_id, provider_id: MATERIALS_PROVIDER_ID }] } },
  inputsReviewChange: affectsGoalSlices({ ...protectedInputReview, action: { ...protectedInputReview.action, scheduling: "concurrent" } }, "search"),
  inputsConfirm: withPromotionRole(goalAction<{ goal_id: string; source: { kind: "feed_item"; id: string }; name: string; snapshot_digest: string; reason?: string }, { binding: GoalConfirmedInput; replayed: boolean }>("goals.inputs.confirm", "确认来源材料为目标的输入", "把一条来源材料（目前是 Feed 消息）按确认时内容的摘要记为目标的输入；用户调用记为已确认，助理、Agent、工作流和外部工具调用只记为待确认，等用户在目标的输入里认可或移除；不复制、不移动原材料，重复确认返回原记录，来源已被提议、还在等用户认可时用户的确认被拒绝（先认可）", "local_write",
    object({ goal_id: goalIdField, source: confirmedSource, name: identifier, snapshot_digest: snapshotDigest, reason: text }, ["goal_id", "source", "name", "snapshot_digest"]),
    object({ binding: goalConfirmedInputSchema, replayed: boolean })), "inputs.confirm"),
} as const;

function withPromotionRole<I, O>(definition: ActionDefinition<I, O>, role: WorkItemPromotionRole): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...WORK_ITEM_PROMOTION_PROTOCOL[role] } };
}
