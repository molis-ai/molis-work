import { treeSubmitInputSchema, treeSubmitResultSchema, treeReadInputSchema, treeReadResultSchema, treeCheckInputSchema, treeCheckResultSchema, treeDecideInputSchema, treeDecisionResultSchema } from "./goal-action-schemas.js";
export * from "./goal-action-schemas.js";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createActionDefinition, type ActionShape, nullableSchema as nullable, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionAudience, type ActionDefinition, type ActionIntake, type ActionSchema, type InferActionInput, type ActionResultView, WORK_PROGRESS_CONTINUITY_PROTOCOL, type WorkProgressContinuityRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOAL_INPUT_REVIEW_CHANGE } from "./goal-action-schemas.js";
import { GOALS_PLUGIN_ID } from "../identity.js";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { objectLinkTemplate } from "@molis-ai/molis-work-contracts/platform/object-link";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { BoardSnapshot, CreateGoalIntentResult, GoalEventDecisionResult, GoalEventDirectoryItem, GoalsCommandApi, GoalEventDirectoryPage, GoalContractView, GoalEventStateView, GoalEventProgressResult } from "./goals.js";
import type { GoalTreeProposalCheckResult, GoalTreeProposalDecisionResult, GoalTreeProposalListResult, GoalTreeProposalRecord } from "./governance-collaboration.js";
import { activeInput, createInput, decideInput, goalIdField, initializeInput, splitInput, goalInput, listInput, progressInput, receiptInput } from "../action-schema.js";
import { text, identifier, count, boolean, object, decision, goalDirectoryItemSchema, goalRestoreSchema, goalStateSchema } from "./goal-action-schemas.js";
import { boardSnapshotSchema, goalContractSchema } from "./goal-action-schemas.js";
import { goalProgressResultSchema } from "./goal-action-schemas.js";

/** `plugins` opens one action to installed plugins too (still under the plugin's own granted permissions).
 * Every Goals write is authored by a Session when a Runtime makes it. */
export const goalAction = <O>() => <const S extends ActionSchema>(id: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, plugins = false, intake?: ActionIntake) => {
  const audiences: ActionAudience[] = ["user", "agent", "workflow", "mcp", ...(plugins ? ["plugin" as const] : [])];
  return createActionDefinition<InferActionInput<S>, O>(id, operation, { title, description,
    audiences, ...(operation !== "query" ? { authorship: "session" as const } : {}),
    permissions: [operation === "query" ? "goals:read" : "goals:write"], subject_kinds: ["goal"], input_schema: input, output_schema: output,
    // Which goal a call is about: the platform's records of it (what a conversation's round did, a workflow's step) name that goal, and one the
    // person keeps from AI is not read by it.
    ...([input, ...(input.oneOf as readonly ActionSchema[] | undefined) ?? []].some(one => (one.properties as Record<string, ActionSchema> | undefined)?.goal_id) ? { input_subject: { id: "goal_id" } } : {}), ...(intake ? { intake } : {}) });
};

/** All these commands also change the plugin's own views. The extra topics name the slices that read their facts. */
export function affectsGoalSlices<I, O>(definition: ActionDefinition<I, O>, ...topics: InvalidateTopic[]): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: ["self", ...topics] } };
}

/** Its answer names the goal it made; an id in its input is one to give the new goal, not a goal it acts on. No version: a goal goes on by its own events from then on. */
const creating = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => {
  const { input_subject: _given, ...action } = definition.action;
  return { ...definition, action: { ...action, result_subject: { id: "goal.goal_id" }, undo: { capability_id: "goals.discard", input: { goal_id: "goal.goal_id", relation_ids: "relation_ids" } } } };
};

/**
 * It is asked about a proposal, a link or the store and answers with that, not with a goal. A link that ends changes the goals at both its ends:
 * naming the one it went out from would refresh that goal's page alone and leave the other's as it was.
 */
export const answersNoGoal = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, result_subject: false } });

const nothingToUndo = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, nothing_to_undo: true } });

export type InitializeBoardOutput = { project_id: string; replayed: boolean; observed_event_cursor: number };
export type { GoalCreateActionInput, GoalDecisionActionInput, GoalSplitInput } from "../action-schema.js";

/** What the owner of a source computes of it: `sha256:` and 64 lower-case hex digits. */
const snapshotDigest = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;
/**
 * Where a plan in hand becomes proposed goal steps (context-program §21.10). `goals.submit` only files a proposal that the person
 * approves in Goals, so the entry is `proposes`: the surface always shows a card first, there is nothing to undo (withdrawing a proposal is
 * the approval decision, `goals.decide`, which an undo must not stand in for), and the rules alone never push it for a passage.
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
  summary: "Goal proposal submitted: confirm in Goals to take effect",
  summary_text: { owner: GOALS_PLUGIN_ID, key: "goals.action-result.proposal-submitted" },
  link: {
    label: "Confirm in Goals",
    label_text: { owner: GOALS_PLUGIN_ID, key: "goals.action-result.confirm-in-goals" },
    href_template: objectLinkTemplate({ surface: GOALS_PLUGIN_ID, fragment: "{/proposal/proposal_id}" }),
  },
};

/** Its answer says how the change is taken back (`restore`), whenever it changed anything. */
export const restorable = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> =>
  ({ ...definition, action: { ...definition.action, undo: { capability_id: "goals.restore", input: { restore: "restore" } } } });

/** An action only the person can call, through a protected entry: the other audiences never see it. */
function userOnly<Input, Output>(definition: ActionDefinition<Input, Output>, permissions?: string[]): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, audiences: ["user"], ...(permissions ? { permissions } : {}) } };
}

const initialize = answersNoGoal(goalAction<InitializeBoardOutput>()("goals.board.initialize", "初始化目标资料库",
  "Initialize a missing Goals library for the current project through trusted management. Do not bind a project directory or overwrite an existing library. Reuse the request key for retries.", "local_write",
  initializeInput, object({ project_id: text, replayed: boolean, observed_event_cursor: count })));
const submit = answersNoGoal(goalAction<{ proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number }>()("goals.tree.submit", "提交结构提案",
  "Propose new goals and directed parent or dependency links for human confirmation in the Molis Work workbench. No goals are created on submission. For five or more changes supply narrative and an explanation per item.", "local_write", treeSubmitInputSchema, treeSubmitResultSchema));
const treeSubmit: typeof submit = {
  // A proposal waits for the person, whose own approval or refusal is what settles it; no goal of theirs is touched. It can replace only its writer's own.
  ...submit, action: { ...submit.action, nothing_to_undo: true, result_view: GOALS_TREE_SUBMIT_RESULT } };
export type GoalSplitInvalidReply = { json_invalid: true; text: string; truncated?: true };
const split = answersNoGoal(goalAction<{ proposal: GoalTreeProposalRecord; replayed: boolean; observed_event_cursor: number }
  | GoalSplitInvalidReply>()("goals.fragment.split", GOALS_TREE_INTAKE.verb,
  "Ask the model to split the selected passage into proposed steps. Only the person’s confirmation in Goals creates the goals.", "local_write",
  splitInput,
  { oneOf: [treeSubmitResultSchema, object({ json_invalid: { const: true }, text, truncated: { const: true } }, ["json_invalid", "text"])] }));
const goalTreeDecisionRef = { capability_id: "goals.tree.decide" } as const;
const goalEventDecisionRef = { capability_id: "goals.decisions.record" } as const;

const treeDecide = goalAction<GoalTreeProposalDecisionResult<never>>()(goalTreeDecisionRef.capability_id, "确认或退回结构提案",
  "Record the person's per-item or all-or-nothing batch decision through protected review. The Host supplies identity and origin.", "local_write", treeDecideInputSchema, treeDecisionResultSchema);
const treeDecideProposal: typeof treeDecide = { ...treeDecide, action: { ...treeDecide.action, input_subject: { id: "proposal_id" } } };
const decide = goalAction<GoalEventDecisionResult>()(goalEventDecisionRef.capability_id, "记录用户决定",
  "Record a person's protected decision after checking the request and current agreement. The Host supplies identity and origin. Models may only request or cite decisions.", "local_write",
  decideInput,
  object({ event_id: identifier, observed_event_cursor: count, replayed: boolean, recorded: { const: true }, decision }));

/** Reader declarations carry text keys; the approval service binds their owners when it presents the request. */
export type GoalSourceReviewOffer = Omit<TrustedReviewOffer, "request"> & { request: Omit<TrustedReviewOffer["request"], "choices"> & {
  choices: readonly (Omit<TrustedReviewOffer["request"]["choices"][number], "label"> & { label: { key: string } })[];
} };
const inputSourceReview = reviewReader<GoalSourceReviewOffer>("goals.inputs.review_source", "goal", "查看待复核的来源版本");
const inputReviewSchema = object({
  goal_id: { ...identifier, title: "目标" }, binding_id: identifier, decision: { enum: ["adopt_latest", "remove"] },
  expected_old_digest: snapshotDigest, observed_new_digest: snapshotDigest,
  note: { type: "string" },
}, ["goal_id", "binding_id", "decision", "expected_old_digest", "observed_new_digest"]);
const inputReviewChange = goalAction<{ decision: "adopt_latest"; binding_id: string; snapshot_digest: string } | { decision: "remove"; binding_id: string }>()(
  GOAL_INPUT_REVIEW_CHANGE, "复核来源变更",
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
 * The Goals actions the platform's own entries call (onboarding, Feed promotion, project arrival); the plugin
 * declares and handles these same objects. Calls still go through the action gateway, which checks the caller and picks the provider.
 */
export const goalEntryActions = {
  /** The project's name is the directory's, not Goals', so the input no longer carries a title. */
  initialize: userOnly(initialize),
  treeSubmit,
  // R8 product preset (A4 #27): page cards run through the Assistant. Its gateway must ask the person even under automatic approval.
  fragmentSplit: { ...split, action: { ...split.action, audiences: ["user", "agent"] as const, scheduling: "concurrent" as const,
    plugin: false as const,
    agent_scenario: { id: "goal-steps", title: "Propose goal steps", instructions: "Submit the selection through the Host review flow before using the metered model. The proposal requires separate confirmation in Goals.",
      review: { kind: "goal-steps", title: "Propose steps with AI? Goals are created only after you confirm the proposal.",
        title_text: { key: "goals.split.review-title" }, fields: [{ field: "summary", label: "Request", label_text: { key: "goals.split.review-request" } }] } },
    permissions: [...split.action.permissions, "model:invoke", "attention:write"], execution: { cost: "metered" as const },
    intake: GOALS_TREE_INTAKE, result_view: { summary: "Goal step breakdown", summary_text: { owner: GOALS_PLUGIN_ID, key: "goals.action-result.step-breakdown" }, text_pointer: "/text", truncated_pointer: "/truncated", title_pointer: "/proposal/summary", link: GOALS_TREE_SUBMIT_RESULT.link } } },
  treeRead: goalAction<GoalTreeProposalListResult>()("goals.tree.read", "读取结构提案",
    "Reads goal structure proposals in this project, optionally filtered by proposal or root goal.", "query", treeReadInputSchema, treeReadResultSchema),
  treeCheck: nothingToUndo(answersNoGoal(goalAction<GoalTreeProposalCheckResult>()("goals.tree.check", "检查结构提案",
    "Validates a structure proposal’s baseline and relationship constraints and saves the check result without changing live goals.", "local_write", treeCheckInputSchema, treeCheckResultSchema))),
  treeDecide: affectsGoalSlices(protectedDecision(treeDecideProposal, treeReview), "home", "search", "mainline"),
  treeReview,
  active: restorable(goalAction<ReturnType<GoalsCommandApi["setActiveGoal"]>>()("goals.active.set", "设为当前目标",
    "Marks an open goal outside archive and trash as the active goal without starting work or changing completion status.", "local_write",
    activeInput, object({ active_goal_id: text, observed_event_cursor: count, replayed: boolean, restore: goalRestoreSchema }, ["active_goal_id", "observed_event_cursor", "replayed"]))),
  /** The board in the snapshot no longer carries a name. */
  snapshot: goalAction<BoardSnapshot>()("goals.snapshot.read", "读取项目目标完整快照",
    "Read all goals, relationships and structure proposals in this project. Use goals.events.list or goals.history.list for full records.", "query", object({}), boardSnapshotSchema),
  decide: affectsGoalSlices(protectedDecision(decide, eventReview), "home", "search", "mainline"),
  eventReview,
  create: creating(affectsGoalSlices(goalAction<CreateGoalIntentResult>()("goals.create", "创建目标", "Create a goal with its original intent, requirements and links. Creation does not complete the goal. Reuse idempotency_key on retry.", "local_write",
    createInput,
    object({ goal: object({ goal_id: text, project_id: text, title: text, outcome: text }), replayed: boolean, observed_event_cursor: count,
      recorded: { const: true }, completion_effect: { const: false }, relation_ids: { type: "array", items: text } }), false, GOALS_START_INTAKE), "home", "search", "mainline")),
  directoryItem: goalAction<GoalEventDirectoryItem | null>()("goals.directory.read", "读取目标目录项", "Read a goal directory summary by ID. Return null for missing, archived or trashed goals.", "query",
    object({ goal_id: goalIdField }), nullable(goalDirectoryItemSchema)),
  inputsReviewSource: { ...inputSourceReview, action: { ...inputSourceReview.action, scheduling: "concurrent" as const,
    required_actions: [{ capability_id: materialsActions.read.capability_id, provider_id: MATERIALS_PROVIDER_ID }] } },
  inputsReviewChange: affectsGoalSlices({ ...protectedInputReview, action: { ...protectedInputReview.action, scheduling: "concurrent" } }, "search"),
} as const;

export type { GoalReadActionInput } from "../action-schema.js";

/** Goals' complete shared contracts consumed by Coding and installed plugin clients. The action gateway checks who calls and what it holds; Goals keeps no list of plugins. */
export const goalPluginActions = {
  list: withResultItems(goalAction<GoalEventDirectoryPage>()("goals.list", "目标目录", "List goals outside archive and trash in this project. Continue with the cursor from the previous page.", "query",
    listInput,
    object({ goals: { type: "array", items: goalDirectoryItemSchema },
      // Installed plugins may read the directory and leave notes; nothing else in Goals is open to them.
      next_cursor: { type: ["string", "null"] }, observed_event_cursor: count }), true), { list: "goals", id: "goal_id", title: "title", next: "after_cursor" }),
  /** Version 2 (S8): the output no longer carries the board's name. */
  contract: goalAction<GoalContractView>()("goals.contract.read", "读取目标约定与历史资料",
    "Read the original agreement, parent coverage, links, effective policy, project guidance and related proposals, including archived and trashed goals. Use goals.state.read for current work status.", "query", goalInput, goalContractSchema, true),
  state: goalAction<GoalEventStateView>()("goals.state.read", "读取目标状态", "Reads a goal’s current agreement, requirements, latest progress summary, decisions, and closure status.", "query", goalInput, goalStateSchema, true),
  progress: affectsGoalSlices(withContinuityRole(goalAction<GoalEventProgressResult>()("goals.progress.record", "记录目标进展", "Record progress and next steps at the current event cursor. Goals checks the expected version when saving. Linking an artifact does not verify its contents.", "local_write",
    progressInput,
    goalProgressResultSchema, true), "progress.record"), "home", "search", "mainline"),
  receipt: withContinuityRole(goalAction<GoalEventProgressResult | null>()("goals.progress.receipt", "查看进展保存结果", "Look up this caller's saved progress result by original idempotency key. Return null if absent without writing anything.", "query",
    receiptInput, nullable(goalProgressResultSchema), true), "progress.receipt"),
} as const;

function withContinuityRole<I, O>(definition: ActionDefinition<I, O>, role: WorkProgressContinuityRole): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...WORK_PROGRESS_CONTINUITY_PROTOCOL[role] } };
}
