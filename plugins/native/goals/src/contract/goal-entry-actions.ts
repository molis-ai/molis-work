import { GOALS_PLUGIN_ID } from "../identity.js";
import { WORK_ITEM_PROMOTION_PROTOCOL, type ActionDefinition, type ActionIntake, type ActionResultView, type WorkItemPromotionRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { objectLinkTemplate } from "@molis-ai/molis-work-contracts/platform/object-link";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { BoardSnapshot, CreateGoalIntentResult, GoalEventDecisionResult, GoalEventDirectoryItem, GoalsCommandApi } from "./goals.js";
import type { GoalTreeProposalCheckResult, GoalTreeProposalDecisionResult,
  GoalTreeProposalListResult, GoalTreeProposalRecord } from "./governance-collaboration.js";
import { activeInput, createInput, decideInput, goalIdField, initializeInput, splitInput } from "../action-schema.js";
import { affectsGoalSlices, goalAction } from "./goal-action-definition.js";
import { nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { text, identifier, count, boolean, object, enumeration, decision, goalDirectoryItemSchema } from "./goal-event-action-schemas.js";
import { boardSnapshotSchema } from "./goal-snapshot-action-schemas.js";
import * as tree from "./goal-tree-action-schemas.js";

export type InitializeBoardOutput = { project_id: string; replayed: boolean; observed_event_cursor: number };
export type { GoalCreateActionInput, GoalDecisionActionInput, GoalSplitInput } from "../action-schema.js";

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
const snapshotDigest = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;
export const goalConfirmedInputSchema = object({ binding_id: text, goal_id: text, source: confirmedSource, name: text, snapshot_digest: { type: ["string", "null"] },
  state: enumeration(["proposed", "confirmed", "inactive"]), created_at: text });

/**
 * Where a plan in hand becomes proposed goal steps (context-program §21.10). `goals.tree.submit` only files a proposal that the person
 * approves in Goals, so the entry is `proposes`: the surface always shows a card first, there is nothing to undo (withdrawing a proposal is
 * the approval decision, `goals.tree.decide`, which an undo must not stand in for), and the rules alone never push it for a passage.
 * The prepare query keeps the selected passage. Only the person running the card asks the model for steps.
 */
export const GOALS_TREE_INTAKE: ActionIntake = {
  intake_id: "breakdown", item_kind: "goal_tree_proposal", title: "目标步骤", verb: "拆成步骤", verb_text: { key: "goals.intake.breakdown.verb" }, effect: "proposes",
  describe: "Split a plan or sequence into trackable steps with verifiable outcomes. These are proposals until the person confirms them in Goals. Exclude quick notes and goals already agreed on.",
  examples: ["Break this week's release plan into steps.", "Turn these points into actionable goals.", "Turn this proposal into steps I can verify."],
  prepare: { capability_id: "goals.fragment.offers" },
};

/**
 * Where a person starts a Goal from nothing (contract-design §2.4): the project home's starting point and the overview's 「从哪开始」 read
 * this one declaration. It takes no material, so no bar offers it; choosing it opens the create form on Goals' stage.
 */
const GOALS_START_INTAKE: ActionIntake = {
  intake_id: "goal", item_kind: "goal", title: "目标", verb: "新建目标", describe: "Start a goal with a clear outcome that can be tracked and verified.", accepts: [], examples: [],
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

const initialize = goalAction<InitializeBoardOutput>()("goals.board.initialize", "初始化目标资料库",
  "Initialize a missing goals store for the current project through trusted management. Do not bind a project directory or overwrite an existing store. Reuse the request key for retries.", "local_write",
  initializeInput, object({ project_id: text, replayed: boolean, observed_event_cursor: count }));
const submit = goalAction<{ proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number }>()("goals.tree.submit", "提交结构提案",
  "Propose new goals and directed parent or dependency links for human approval in the web or management review flow. No goals are created on submission. For five or more changes supply narrative and an explanation per item.", "local_write", tree.treeSubmitInputSchema, tree.treeSubmitResultSchema);
const treeSubmit: typeof submit = {
  ...submit, action: { ...submit.action, result_view: GOALS_TREE_SUBMIT_RESULT } };
const split = goalAction<{ proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number }
  | { json_invalid: true; text: string }>()("goals.fragment.split", GOALS_TREE_INTAKE.verb,
  "Ask the model to split the selected passage into proposed steps. Only the person's approval in Goals creates the goals.", "local_write",
  splitInput,
  { oneOf: [tree.treeSubmitResultSchema, object({ json_invalid: { const: true }, text })] });
const goalTreeDecisionRef = { capability_id: "goals.tree.decide" } as const;
const goalEventDecisionRef = { capability_id: "goals.decisions.record" } as const;

const treeDecide = goalAction<GoalTreeProposalDecisionResult<never>>()(goalTreeDecisionRef.capability_id, "审批结构提案",
  "Record the person's per-item or all-or-nothing batch decision through protected review. The Host supplies identity and origin.", "local_write", tree.treeDecideInputSchema, tree.treeDecisionResultSchema);
const decide = goalAction<GoalEventDecisionResult>()(goalEventDecisionRef.capability_id, "记录用户决定",
  "Record a person's protected decision after checking the request and current agreement. The Host supplies identity and origin. Models may only request or cite decisions.", "local_write",
  decideInput,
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
const inputReviewChange = goalAction<{ decision: "adopt_latest"; binding_id: string; snapshot_digest: string } | { decision: "remove"; binding_id: string }>()(
  "goals.inputs.review_change", "复核来源变更",
  "Adopts the latest version of a changed source or removes its link from the goal after re-checking versions.", "local_write", inputReviewSchema,
  { oneOf: [object({ decision: { const: "adopt_latest" }, binding_id: identifier, snapshot_digest: snapshotDigest }),
    object({ decision: { const: "remove" }, binding_id: identifier })] });

const protectedInputReview = protectedDecision(inputReviewChange, inputSourceReview);
const eventReview = reviewReader("goals.decisions.review", "goal", "查看目标事件决定");
const treeReview = reviewReader("goals.tree.review", "goal-tree-proposal", "查看目标树决定");

function reviewReader<Output = TrustedReviewOffer>(id: string, subject: string, title: string) {
  const definition = goalAction<Output>()(id, title,
    "Show the source and the requested change for the person's review.", "query", TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, { type: "object" });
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
  treeRead: goalAction<GoalTreeProposalListResult>()("goals.tree.read", "读取结构提案",
    "Reads goal structure proposals in this project, optionally filtered by proposal or root goal.", "query", tree.treeReadInputSchema, tree.treeReadResultSchema),
  treeCheck: goalAction<GoalTreeProposalCheckResult>()("goals.tree.check", "检查结构提案",
    "Validates a structure proposal’s baseline and relationship constraints and saves the check result without changing live goals.", "local_write", tree.treeCheckInputSchema, tree.treeCheckResultSchema),
  treeDecide: affectsGoalSlices(protectedDecision(treeDecide, treeReview), "home", "search", "mainline"),
  treeReview,
  active: goalAction<ReturnType<GoalsCommandApi["setActiveGoal"]>>()("goals.active.set", "设为当前目标",
    "Marks an open goal outside archive and trash as the active goal without starting work or changing completion status.", "local_write",
    activeInput, object({ active_goal_id: text, observed_event_cursor: count, replayed: boolean })),
  /** The board in the snapshot no longer carries a name. */
  snapshot: goalAction<BoardSnapshot>()("goals.snapshot.read", "读取项目目标完整快照",
    "Read all goals, relationships and structure proposals in this project. Use goals.events.list or goals.history.list for full records.", "query", object({}), boardSnapshotSchema),
  decide: affectsGoalSlices(protectedDecision(decide, eventReview), "home", "search", "mainline"),
  eventReview,
  create: affectsGoalSlices(withPromotionRole(goalAction<CreateGoalIntentResult>()("goals.create", "创建目标", "Create a goal with its original intent, requirements and links. Creation does not complete the goal. Reuse idempotency_key on retry.", "local_write",
    createInput,
    object({ goal: object({ goal_id: text, project_id: text, title: text, outcome: text }), replayed: boolean, observed_event_cursor: count,
      recorded: { const: true }, completion_effect: { const: false } }), false, GOALS_START_INTAKE), "create"), "home", "search", "mainline"),
  directoryItem: withPromotionRole(goalAction<GoalEventDirectoryItem | null>()("goals.directory.read", "读取目标目录项", "Read a goal directory summary by ID. Return null for missing, archived or trashed goals.", "query",
    object({ goal_id: goalIdField }), nullable(goalDirectoryItemSchema)), "directory.read"),
  inputsReviewSource: { ...inputSourceReview, action: { ...inputSourceReview.action, scheduling: "concurrent" as const,
    required_actions: [{ capability_id: materialsActions.read.capability_id, provider_id: MATERIALS_PROVIDER_ID }] } },
  inputsReviewChange: affectsGoalSlices({ ...protectedInputReview, action: { ...protectedInputReview.action, scheduling: "concurrent" } }, "search"),
  inputsConfirm: withPromotionRole(goalAction<{ binding: GoalConfirmedInput; replayed: boolean }>()("goals.inputs.confirm", "确认来源材料为目标的输入", "Record a Feed item and its snapshot digest as a goal input without modifying the source. Only a person can confirm directly. Other callers propose it for review. Repeats return the original record. A person must accept an existing pending proposal through goals.inputs.accept.", "local_write",
    object({ goal_id: goalIdField, source: confirmedSource, name: identifier, snapshot_digest: snapshotDigest, reason: text }, ["goal_id", "source", "name", "snapshot_digest"]),
    object({ binding: goalConfirmedInputSchema, replayed: boolean })), "inputs.confirm"),
} as const;

function withPromotionRole<I, O>(definition: ActionDefinition<I, O>, role: WorkItemPromotionRole): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...WORK_ITEM_PROMOTION_PROTOCOL[role] } };
}
