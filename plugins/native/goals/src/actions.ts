import { bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type ActionUserAction, ActionError, WORK_PROGRESS_CONTINUITY_PROTOCOL, defineArtifactLinkSubjectsAction, defineSearchEntriesAction, defineSubjectContextAction, searchText, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { object, count, boolean, text, enumeration, goalRecordSchema, goalAction, affectsGoalSlices, answersNoGoal, restorable, goalPolicySchema, goalRelationSchema, identifier, goalPluginActions, goalConfigSchema, goalStateSchema, goalReportEventSchema, progress, concern, decisionRequest, decision, reason, closure, agreement, goalEntryActions, goalArchiveResultSchema, goalTrashResultSchema, planningImpactSchema, planningGraphIssueSchema, goalEventSchema, goalEventPageSchema, goalTimelineSchema, goalHistoryItemSchema, goalHistoryPageSchema } from "./contract/goal-actions.js";
import { acknowledgeInput, addRelationInput, deactivateRelationInput, configureInput, reportInput, concernInput, requestDecisionInput, citeDecisionInput, agreeInput, closeInput, resumeInput, archiveInput, trashInput, restoreInput, discardInput, eventsInput, historyInput, latestEventsInput, noteInput } from "./action-schema.js";
import type { GoalEventAcknowledgementsApi, GoalEventAcknowledgementBy, GoalEventMutationResult, GoalPolicy, GoalRelationRecord, GoalsCommandApi, GoalsQueryApi, GoalAcceptanceReading, ConfigureGoalEventsResult, ReportGoalEventsResult, GoalEventConcernResult, GoalEventDecisionRequestResult, GoalEventDecisionResult, GoalEventAgreementResult, GoalEventClosureResult, GoalEventResumeResult, GoalsLifecycleApi, GoalRecord, GoalsPlanningApi, GoalEventHistoryPage, GoalEventListPage, GoalEventTimelinePage, GoalWorkEventRecord, GoalContractView } from "./contract/goals.js";
import { arraySchema as array, nullableSchema as nullable, objectSchema, searchEntriesPage, pageCaller, subjectContextPage, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { buildGoalsDocumentCollection, readGoalsMembership } from "./document-model.js";
import type { GoalsDocumentReadPorts } from "./document-model.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageSchema } from "./pagination.js";
import { type GoalEventApplication, nextHint } from "./goal-event-application.js";
import type { GoalTreeProposalDecisionAuthority } from "./contract/governance-collaboration.js";
import type { GoalTreeApplicationApi } from "./goal-tree-submission.js";
import { GOALS_PLUGIN_ID } from "./identity.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalsFragmentOffersAction, prepareGoalsFragmentOffers } from "./stage-action.js";
import { goalDecisionAction, createGoalDecisionActionHandler } from "./decision-offers.js";
import { listGoalDocumentHistory } from "./event-document-model.js";
import { readGoalHistory, type GoalHistoryQueryPorts, type GoalHistoryReadResult } from "./stage-action.js";
import type { GoalHistoryTimelinePage } from "./event-history-map.js";
import { goalDocumentAction, createGoalDocumentActionHandler, readGoalDocument, type GoalAcceptanceViews } from "./document-model.js";
import { goalsStageAction, createGoalsStageActionHandler } from "./stage-action.js";
import { goalsInputActions, createGoalsInputActionHandlers, type GoalsInputPorts, boundGoalObjects } from "./input-actions.js";
import { goalsAttachActions } from "./deliverable-actions.js";
import { goalsResumeSummary, goalsResumeSummaryAction } from "./stage-action.js";
import { goalSubjectText } from "./goal-state-copy.js";
import { goalsDeliverableActions, goalsArtifactInputActions, createGoalsDeliverableActionHandlers, type GoalDeliverablePorts } from "./deliverable-actions.js";
import type { GoalsPresentationBatchReader } from "./module/presentation-read.js";

export { goalAction } from "./contract/goal-actions.js";

import { isDirectGoalHuman, goalActor, personAsked, ATTENTION_WRITE_PERMISSION, CONTEXT_LEDGER_WRITE_PERMISSION, ARTIFACTS_READ_PERMISSION, usingServices, bindPreparedGoalAction } from "./action-schema.js";
export { isDirectGoalHuman, goalActor, personAsked, ATTENTION_WRITE_PERMISSION, CONTEXT_LEDGER_WRITE_PERMISSION, ARTIFACTS_READ_PERMISSION, usingServices, bindPreparedGoalAction };

const acknowledge = goalAction<GoalEventMutationResult>()("goals.events.acknowledge", "说明如何处理目标上的笔记、要求或决定",
  "Record what an external AI session read from the person's notes, requirements or decisions and its planned response on the timeline. This neither proves execution nor changes status, requirements or decisions. Reuse idempotency_key on retry.", "local_write",
  acknowledgeInput,
  object({ event_id: text, observed_event_cursor: count, replayed: boolean, recorded: { const: true } }));

/** Only the AI sessions that read the Goal may say how they treat it: not a page, a workflow, or an installed plugin (nothing in Goals confirms a plugin's identity). */
export const goalsAcknowledgeActions = {
  acknowledge: { ...acknowledge, action: { ...acknowledge.action, nothing_to_undo: true, invalidates: ["self", "search"], audiences: ["agent", "mcp"], plugin: false } },
} as const;

const RUNTIME_PREFIX = "runtime:";

/** Who said it, from the call alone: the transport, the Runtime that owns the session and the session itself. Nothing here is read from the input. */
function acknowledgementOrigin(caller: ActionCallContext): GoalEventAcknowledgementBy {
  if (caller.audience === "mcp") {
    return { channel: "mcp", runtime_id: caller.actor_id.startsWith(RUNTIME_PREFIX) ? caller.actor_id.slice(RUNTIME_PREFIX.length) : null, session_id: caller.runtime_session_id ?? null };
  }
  if (caller.audit_actor_id?.startsWith("assistant:")) return { channel: "assistant", runtime_id: null, session_id: caller.runtime_session_id ?? null };
  return { channel: "agent", runtime_id: null, session_id: null };
}

export function createGoalsAcknowledgeActionHandlers(acknowledgements: GoalEventAcknowledgementsApi, projectId: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsAcknowledgeActions.acknowledge, (input, caller) => acknowledgements.acknowledge({
      ...input, project_id: projectId, ...goalActor(caller), by: acknowledgementOrigin(caller) })),
  ];
}

import { goalsCollectionAction } from "./stage-action.js";
export { goalsCollectionAction };
export function createGoalsCollectionActionHandler(projectId: string, ports: GoalsDocumentReadPorts): ActionHandlerBinding {
  return bindActionHandler(goalsCollectionAction, () => buildGoalsDocumentCollection(ports, projectId));
}

export { goalPolicySchema, goalPolicyBindingSchema, goalRelationSchema } from "./contract/goal-actions.js";

function userOperation<I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, audiences: ["user"], permissions: ["goals:decide"] } };
}
function requireUser(caller: ActionCallContext): void {
  const p = caller.user_action;
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || !p?.conversation_ref.trim() || !p.message_ref.trim() || !["web", "management"].includes(p.source)) {
    throw new ActionError("goals.configuration_user_required", "Direct relation edits require a verified user action", { text_key: "goals.error.edit-relations-person-only" });
  }
}
function protectedHandler<I, O>(definition: ActionDefinition<I, O>, run: (input: I, caller: ActionCallContext) => O): ActionHandlerBinding {
  return bindActionHandler(definition, (input, caller) => {
    requireUser(caller);
    return run(input, caller);
  }, { availability(caller) {
    try { requireUser(caller); return { available: true }; }
    catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
  } });
}
/** A Goal's rule is the user's acceptance at closure; quality checks belong to Coding (specs/coding-quality-assurance). */
const policy = goalPolicySchema;
const relation = goalRelationSchema;
/** A link changes the goal it goes out from: that one now has a parent, or waits. */
const linksFrom = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, input_subject: { id: "from_goal_id" } } });
export const goalsConfigurationActions = {
  relations: withResultItems(goalAction<Page<GoalRelationRecord> & { observed_event_cursor: number }>()("goals.relations.list", "读取目标关系",
    "Lists incoming and outgoing relationships for the project or a goal, keeping proposed, active, and inactive states.", "query",
    object({ goal_id: identifier, ...pageFields }, []), object({ ...pageSchema(relation).properties, observed_event_cursor: count })), { list: "items", id: "relation_id" }),
  relationAdd: affectsGoalSlices(linksFrom(userOperation(goalAction<ReturnType<GoalsCommandApi["addRelation"]>>()("goals.relations.add", "建立目标关系",
    "Create a directed relationship with explicit endpoints and type. The default state is active. Use proposed for a suggestion. Duplicates, self-links, trashed goals and cycles are rejected. Retry with the same key.", "local_write",
    addRelationInput, object({ relation_id: identifier, replayed: boolean, observed_event_cursor: count })))), "home"),
  relationDeactivate: affectsGoalSlices(answersNoGoal(userOperation(goalAction<ReturnType<GoalsCommandApi["deactivateRelation"]>>()("goals.relations.deactivate", "解除目标关系",
    "Deactivates an active goal relationship, with an optional reason, while preserving the record in history.", "local_write",
    deactivateRelationInput, object({ relation, replayed: boolean, observed_event_cursor: count })))), "home"),
  policyResolve: goalAction<{ policy: GoalPolicy; observed_event_cursor: number }>()("goals.policy.resolve", "读取目标生效规则",
    "Combines project defaults, parent minimums, and goal settings to show the effective review policy. Read-only.", "query",
    object({ goal_id: identifier }), object({ policy, observed_event_cursor: count })),
} as const;
export interface GoalsConfigurationActionPorts {
  commands: Pick<GoalsCommandApi, "addRelation" | "deactivateRelation">;
  query: Pick<GoalsQueryApi, "relationPage" | "resolvePolicy">;
  eventCursor(): number;
}
export function createGoalsConfigurationActionHandlers(ports: GoalsConfigurationActionPorts, projectId: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsConfigurationActions.relations, input => ({
      ...ports.query.relationPage(projectId, input.goal_id, input), observed_event_cursor: ports.eventCursor() })),
    protectedHandler(goalsConfigurationActions.relationAdd, ({ idempotency_key, ...relation }, caller) =>
      ports.commands.addRelation(projectId, relation, { actor_id: caller.actor_id, idempotency_key })),
    protectedHandler(goalsConfigurationActions.relationDeactivate, ({ idempotency_key, ...relation }, caller) =>
      ports.commands.deactivateRelation(projectId, relation, { actor_id: caller.actor_id, idempotency_key })),
    bindActionHandler(goalsConfigurationActions.policyResolve, input => ({
      policy: ports.query.resolvePolicy(projectId, input.goal_id), observed_event_cursor: ports.eventCursor() })),
  ];
}

export { goalProgressResultSchema } from "./contract/goal-actions.js";

const mutation = { event_id: text, observed_event_cursor: count, replayed: boolean, recorded: { const: true } };
const stateProperties = goalStateSchema.properties as Record<string, ActionSchema>;

/** Work operations retain the original domain's transaction and user-decision checks. */
export const goalsEventActions = {
  configure: affectsGoalSlices(goalAction<ConfigureGoalEventsResult>()("goals.events.configure", "配置目标记录", "Registers event types for this goal and links them to its requirements.", "local_write",
    configureInput,
    object({ config: goalConfigSchema, event_id: text, observed_event_cursor: count, replayed: boolean })), "search"),
  report: affectsGoalSlices(goalAction<ReportGoalEventsResult>()("goals.events.report", "报告目标工作", "Save a validated batch of registered work events and optional progress. Include the exact deliverable version, method, observations and evidence references for judgments when available. Goals checks trust. A report cannot approve or close a goal.", "local_write",
    reportInput,
    object({ events: array(goalReportEventSchema), observed_event_cursor: count, replayed: boolean, goal_event_cursor: count,
      work_status: stateProperties.work_status!, progress_summary: nullable(progress), completion_effect: boolean, can_record: boolean })), "home", "search", "mainline"),
  progress: goalPluginActions.progress,
  concern: affectsGoalSlices(goalAction<GoalEventConcernResult>()("goals.concerns.apply", "处理目标问题", "Raise a concern with title, description, scope and optional related object. Only the person can resolve or withdraw it directly. Other callers must cite a later event or decision. Accepting a risk requires an applicable decision by the person.", "local_write",
    concernInput,
    object({ ...mutation, concern })), "search"),
  requestDecision: affectsGoalSlices(goalAction<GoalEventDecisionRequestResult>()("goals.decisions.request", "请求目标决定", "Presents a question with at least two options and their trade-offs for your decision. Requesting doesn’t approve anything.", "local_write",
    requestDecisionInput, object({ ...mutation, decision_request: decisionRequest })), "home", "search", "mainline"),
  citeDecision: affectsGoalSlices(goalAction<GoalEventDecisionResult>()("goals.decisions.cite", "引用已有决定", "Cites an active decision already recorded on this goal after verifying its scope, without creating new approval.", "local_write",
    citeDecisionInput, object({ ...mutation, decision })), "search"),
  agree: affectsGoalSlices(goalAction<GoalEventAgreementResult>()("goals.agreement.set", "修改目标约定", "Update the expected outcome. Edit requirements separately in the requirements panel. Versions are optional observations. The latest local save wins and returns previous_agreement for undo. A runtime must cite the person's authorization to relax or replace an agreement.", "local_write",
    agreeInput, object({ ...mutation, agreement, previous_agreement: agreement }, [...Object.keys(mutation), "agreement"])), "home", "search", "mainline"),
  close: affectsGoalSlices(goalAction<GoalEventClosureResult>()("goals.closure.submit", "提交目标收尾", "Request completion or cancellation with an optional reason and observed versions. Only completion_applied=true means completion. A person's own completion can proceed with unmet items unless previously refused or separate approval is required. Other callers must meet every condition. The result includes previous_work_status.", "local_write",
    closeInput,
    object({ ...mutation, completion_applied: boolean, work_status: stateProperties.work_status!, previous_work_status: stateProperties.work_status!, unmet_reasons: array(reason), closure },
      [...Object.keys(mutation), "completion_applied", "work_status", "unmet_reasons", "closure"])), "home", "search", "mainline"),
  resume: affectsGoalSlices(goalAction<GoalEventResumeResult>()("goals.work.resume", "继续目标工作", "Explicitly reopens a completed or canceled goal; a reason is optional. Regular notes won’t reopen a goal automatically.", "local_write",
    resumeInput, object({ ...mutation, work_status: { const: "open" } })), "home", "search", "mainline"),
} as const;

/**
 * The commands that stand on the Goal's requirements as the platform has them: Goals reads them (`acceptance.read@1`, as itself) before
 * the call's window opens and hands the reading to the handler as its third argument, beside the call's input and never inside it.
 */
export const GOALS_ACCEPTANCE_READERS = ["goals.events.configure", "goals.concerns.apply", "goals.decisions.request", "goals.decisions.cite", "goals.agreement.set",
  "goals.closure.submit", "goals.decisions.record"] as const;

// `acceptance` is never the caller's: whatever the input held under that name is replaced by what Goals itself read for this very call
// (the third argument, which only the plugin's own wrapper supplies; the platform calls a handler with two).
export function createGoalsEventActionHandlers(events: GoalEventApplication, projectId: string): ActionHandlerBinding[] {
  return [
    bindPreparedGoalAction(goalsEventActions.configure, (input, caller, acceptance?: GoalAcceptanceReading) =>
      events.configure({ ...input, project_id: projectId, ...goalActor(caller), acceptance })),
    bindActionHandler(goalsEventActions.report, (input, caller) => events.report({ ...input, project_id: projectId, ...goalActor(caller) })),
    bindActionHandler(goalsEventActions.progress, (input, caller) => events.recordProgress({ ...input, project_id: projectId, ...goalActor(caller) })),
    bindPreparedGoalAction(goalsEventActions.concern, (input, caller, acceptance?: GoalAcceptanceReading) =>
      events.applyConcern({ ...input, project_id: projectId, ...goalActor(caller), acceptance })),
    bindPreparedGoalAction(goalsEventActions.requestDecision, (input, caller, acceptance?: GoalAcceptanceReading) =>
      events.requestDecision({ ...input, project_id: projectId, ...goalActor(caller), acceptance })),
    bindPreparedGoalAction(goalsEventActions.citeDecision, (input, caller, acceptance?: GoalAcceptanceReading) =>
      events.citeDecision({ ...input, project_id: projectId, ...goalActor(caller), acceptance })),
    bindPreparedGoalAction(goalsEventActions.agree, (input, caller, acceptance?: GoalAcceptanceReading) =>
      events.setAgreement({ ...input, project_id: projectId, ...goalActor(caller), acceptance })),
    // `person_entry` is never the caller's either: only the person's own direct call from a trusted entry is one.
    bindPreparedGoalAction(goalsEventActions.close, (input, caller, acceptance?: GoalAcceptanceReading) => {
      const actor = goalActor(caller);
      return events.submitClosure({ ...input, project_id: projectId, ...actor, acceptance,
        person_entry: isDirectGoalHuman(caller) });
    }),
    bindActionHandler(goalsEventActions.resume, (input, caller) => events.resumeWork({ ...input, project_id: projectId, ...goalActor(caller) })),
  ];
}

export type { InitializeBoardOutput } from "./contract/goal-actions.js";

/** What board initialization needs from the Goals owner. */
export interface GoalsBoardPorts {
  initializeBoard: GoalsCommandApi["initializeBoard"];
}
function requireManagement(caller: ActionCallContext): void {
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || caller.user_action?.source !== "management" || !caller.user_action.conversation_ref.trim() || !caller.user_action.message_ref.trim()) {
    throw new ActionError("goals.management_required", "Board initialization requires a local management action", { text_key: "goals.error.management-required" });
  }
}
export const goalsBoardActions = {
  initialize: goalEntryActions.initialize,
} as const;
export function createGoalsBoardActionHandlers(projectId: string, ports: GoalsBoardPorts): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsBoardActions.initialize, (input, caller) => {
      requireManagement(caller);
      return ports.initializeBoard({ ...input, project_id: projectId, actor_id: goalActor(caller).actor_id });
    }, { availability(caller) {
      try { requireManagement(caller); return { available: true }; }
      catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
    } }),
  ];
}

export interface GoalsLifecycleActionPorts {
  lifecycle: GoalsLifecycleApi;
  setActiveGoal: GoalsCommandApi["setActiveGoal"];
  trashedPage: GoalsQueryApi["trashedPage"];
  eventCursor(): number;
}
/** Keeps an action the person confirms out of generated plugins, even through an agent audience. */
const notForPlugins = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, plugin: false } });
/** What takes a change back is for whoever made it here: the person, and their AI. */
const takingBack = <I, O>(definition: ActionDefinition<I, O>, subjects: Pick<ActionDefinition["action"], "input_subject" | "result_subject">): ActionDefinition<I, O> =>
  notForPlugins({ ...definition, action: { ...definition.action, ...subjects, audiences: ["user", "agent"] } });
export const goalsLifecycleActions = {
  active: goalEntryActions.active,
  archive: restorable(affectsGoalSlices(goalAction<ReturnType<GoalsLifecycleApi["setArchived"]>>()("goals.archive.set", "设置目标归档状态", "Archive or restore a goal in any state. Archiving clears its active selection and preserves all facts and history.", "local_write",
    archiveInput, goalArchiveResultSchema), "home", "search", "mainline")),
  // Trashed Goals can be restored; putting one away still stays out of generated plugins.
  trash: restorable(affectsGoalSlices(notForPlugins(goalAction<ReturnType<GoalsLifecycleApi["setTrashed"]>>()("goals.trash.set", "移入或恢复回收站", "Move a goal to trash or restore it. Trashing deactivates links and clears active selection. Restore only links with both endpoints available and preserve the others in history.", "local_write",
    trashInput, goalTrashResultSchema)), "home", "search", "mainline")),
  restore: affectsGoalSlices(takingBack(goalAction<{ goal_id: string }>()("goals.restore", "撤销对目标位置的改动", "Undo one archiving, trashing, restoring or choice of the active goal, using the restore value it returned unchanged. Refused when that has changed again since.", "local_write",
    restoreInput, object({ goal_id: identifier })), { input_subject: { id: "restore.goal_id" }, result_subject: { id: "goal_id" } }), "home", "search", "mainline"),
  discard: affectsGoalSlices(takingBack(goalAction<{ goal_id: string; discarded: true }>()("goals.discard", "撤销新建目标", "Undo a goal that was just created by moving it to trash. relation_ids and binding_ids are the links it was made with. Refused once anything was recorded on or linked to the goal.", "local_write",
    discardInput, object({ goal_id: identifier, discarded: { const: true } })), { result_subject: false }), "home", "search", "mainline"),
  trashed: withResultItems(goalAction<Page<GoalRecord> & { observed_event_cursor: number }>()("goals.trash.list", "读取回收站", "Lists goals in this project’s trash along with their latest record position. Read-only.", "query",
    object(pageFields, []), object({ ...pageSchema(goalRecordSchema).properties, observed_event_cursor: count })), { list: "items", id: "goal_id", title: "title" }),
} as const;

export function createGoalsLifecycleActionHandlers(ports: GoalsLifecycleActionPorts, projectId: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsLifecycleActions.active, ({ idempotency_key, ...goal }, caller) =>
      ports.setActiveGoal(projectId, goal, { ...goalActor(caller), idempotency_key })),
    bindActionHandler(goalsLifecycleActions.archive, ({ idempotency_key, ...goal }, caller) =>
      ports.lifecycle.setArchived(projectId, goal, { ...goalActor(caller), idempotency_key })),
    bindActionHandler(goalsLifecycleActions.trash, ({ idempotency_key, ...goal }, caller) =>
      ports.lifecycle.setTrashed(projectId, goal, { ...goalActor(caller), idempotency_key })),
    bindActionHandler(goalsLifecycleActions.restore, ({ restore }, caller) => ports.lifecycle.restore(projectId, restore, goalActor(caller))),
    bindActionHandler(goalsLifecycleActions.discard, (goal, caller) => ports.lifecycle.discard(projectId, goal, goalActor(caller))),
    bindActionHandler(goalsLifecycleActions.trashed, input => ({ ...ports.trashedPage(projectId, input), observed_event_cursor: ports.eventCursor() })),
  ];
}

export interface GoalsPlanningActionPorts {
  planning: Pick<GoalsPlanningApi, "analyzeChange" | "validateBoardGraph">;
}
/** What Goals works out over its own Goals and relations: the reach of a change, and whether the relation graph holds. */
export const goalsPlanningActions = {
  planningImpact: goalAction<ReturnType<GoalsPlanningApi["analyzeChange"]>>()("goals.planning.impact", "分析目标变更影响", "Analyzes affected parent goals, downstream dependencies, reusable work, and review order without modifying the goal tree.", "query",
    object({ changed_goal_ids: array(identifier) }), planningImpactSchema),
  planningGraph: goalAction<ReturnType<GoalsPlanningApi["validateBoardGraph"]>>()("goals.planning.graph.check", "检查目标关系图", "Checks the goal graph for missing references, duplicate links, or dependency cycles without changing anything.", "query",
    object({}), object({ issues: array(planningGraphIssueSchema), observed_event_cursor: count })),
} as const;

export function createGoalsPlanningActionHandlers(ports: GoalsPlanningActionPorts, projectId: string): ActionHandlerBinding[] {
  const { planning } = ports;
  return [
    bindActionHandler(goalsPlanningActions.planningImpact, input => planning.analyzeChange(projectId, input.changed_goal_ids)),
    bindActionHandler(goalsPlanningActions.planningGraph, () => planning.validateBoardGraph(projectId)),
  ];
}

const input = objectSchema({ goal_ids: { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: { type: "string", minLength: 1 } } } as const);
const statesAction = goalAction<Array<{ goal_id: string; state: ReturnType<GoalEventApplication["readState"]> }>>()(
  "goals.states.read", "批量读取目标状态", "Reads current status for a selected batch of goals in this project, rejecting the batch if any goal isn’t found.", "query", input,
  { type: "array", maxItems: 100, items: object({ goal_id: identifier, state: goalStateSchema }) });
/** D0027: one provider invocation for the explicitly selected project goals, with no partial result. */
export const goalsStatesAction = { ...statesAction, action: { ...statesAction.action, ...WORK_PROGRESS_CONTINUITY_PROTOCOL["states.read"] } };
export const createGoalsStatesHandler = (events: GoalEventApplication, projectId: string) =>
  bindActionHandler(goalsStatesAction, input => input.goal_ids.map(goal_id => ({ goal_id, state: events.readState(projectId, goal_id) })));

export const goalsTreeActions = {
  treeSubmit: usingServices(goalEntryActions.treeSubmit, [ATTENTION_WRITE_PERMISSION]),
  treeRead: goalEntryActions.treeRead,
  treeCheck: goalEntryActions.treeCheck,
  treeDecide: usingServices(goalEntryActions.treeDecide, [ATTENTION_WRITE_PERMISSION]),
} as const;

const untrustedDecision = () => new ActionError("goals.goal_tree_proposal.untrusted_actor", "Proposal approval lacks a verified user action", { text_key: "goals.error.decision-person-only" });
/** Whether the decision is open to this caller. A management entry reads the request, which asks this as well, and decides nothing (`authority`). */
function requirePersonAct(caller: ActionCallContext): ActionUserAction {
  const p = caller.user_action;
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || !p?.conversation_ref.trim() || !p.message_ref.trim() || !["web", "management"].includes(p.source)) throw untrustedDecision();
  return p;
}
function authority(caller: ActionCallContext): GoalTreeProposalDecisionAuthority {
  const p = requirePersonAct(caller);
  if (p.source !== "web") throw untrustedDecision();
  return { actor_id: caller.actor_id, actor_kind: "user", authority_source: p.source,
    conversation_ref: p.conversation_ref, message_ref: p.message_ref,
    whole_confirmation_prompted: p.whole_confirmation_prompted,
    prompted_proposal_id: p.prompted_subject_id };
}
export function createGoalsTreeActionHandlers(tree: GoalTreeApplicationApi, projectId: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalsTreeActions.treeSubmit, (input, caller) => tree.submitGoalTreeProposal({
      ...input, project_id: projectId, actor_id: goalActor(caller).actor_id, submitted_session_id: caller.runtime_session_id })),
    bindActionHandler(goalsTreeActions.treeRead, input => tree.listGoalTreeProposals({ ...input, project_id: projectId })),
    bindActionHandler(goalsTreeActions.treeCheck, (input, caller) => tree.checkGoalTreeProposal({
      ...input, project_id: projectId, actor_id: goalActor(caller).actor_id })),
    bindActionHandler(goalsTreeActions.treeDecide, (input, caller) => tree.decideGoalTreeProposal({
      ...input, project_id: projectId, authority: authority(caller), runtime_actor_id: caller.audit_actor_id }), {
      availability(caller) {
        try { requirePersonAct(caller); return { available: true }; }
        catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
      },
    }),
  ];
}

export type { GoalCreateActionInput } from "./contract/goal-actions.js";
export type { GoalReadActionInput } from "./contract/goal-actions.js";
export { goalsDeliverableActions, goalsArtifactInputActions, createGoalsDeliverableActionHandlers, type GoalDeliverable, type GoalDeliverablePorts } from "./deliverable-actions.js";
export type { GoalListActionInput, GoalNoteActionInput } from "./action-schema.js";

export const goalSearchKinds = [{ kind: "goal", title: "Goal", title_text: { key: "goals.goal.artifact" }, surface: GOALS_PLUGIN_ID, glyph: "target", watchable: true as const }];
/** Goals' search source rereads when the page becomes visible again; the policy is declared on the listing action (`search_source`). */
const withSearchRefresh = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> =>
  ({ ...definition, action: { ...definition.action, search_source: { kinds: goalSearchKinds, refresh: { revalidate_on_visible: true } } } });

const goalSubjectReader = defineSubjectContextAction("goals.subject.read", "goal", "goal", ["goals:read"]);

const goalHistoryDetailSchema = object({
  item: goalHistoryItemSchema, work_event: nullable(goalEventSchema), acknowledged_actor_kind: enumeration(["user", "runtime", null]),
  acknowledgement_runtime_name: nullable(text),
  requirement_names: { type: "object", additionalProperties: text },
  journal: nullable(object({ actor_id: text, at: text, object_id: text, reason: text, type: text,
    payload: nullable(object({ type: text, from_goal_id: text, to_goal_id: text })) })),
});

export const goalsActions = {
  subject: { ...goalSubjectReader, action: { ...goalSubjectReader.action, execution: { cost: "none" as const } } },
  /** System search: every current Goal with the same revision its context reader reports. */
  searchEntries: withSearchRefresh(defineSearchEntriesAction("goals.search.entries", goalSearchKinds, "goals", ["goals:read"])),
  /** What part of anything the person has in hand can do for Goals (specs/archive/contextual-interaction). */
  fragmentOffers: goalsFragmentOffersAction,
  fragmentSplit: goalEntryActions.fragmentSplit,
  /** 「被谁引用」 in the 成果库 (BL-646): the current Goals behind the link kinds Goals declares, by title; others are left out. */
  linkSubjects: defineArtifactLinkSubjectsAction("goals.artifacts.link_subjects", "目标", ["goals:read"]),
  /** Where Goals' work stands, for an outside Agent picking a session back up (batch 44 C7). */
  resumeSummary: goalsResumeSummaryAction,
  ...goalsBoardActions,
  ...goalsEventActions,
  ...goalsAcknowledgeActions,
  inputsBind: goalsInputActions.bind,
  inputsAccept: goalsInputActions.accept,
  inputsRelease: goalsInputActions.release,
  inputsRestore: goalsInputActions.restore,
  inputsReviewSource: goalEntryActions.inputsReviewSource,
  inputsReviewChange: goalEntryActions.inputsReviewChange,
  inputsList: goalsInputActions.list,
  attachList: goalsAttachActions.list,
  attachBind: goalsAttachActions.bind,
  attachRelease: goalsAttachActions.release,
  attachCandidates: goalsAttachActions.candidates,
  attachCreate: goalsAttachActions.create,
  deliverablesAdd: goalsDeliverableActions.add,
  deliverablesRemove: goalsDeliverableActions.remove,
  linksRestore: goalsDeliverableActions.restore,
  deliverablesList: goalsDeliverableActions.list,
  deliverablesPin: goalsDeliverableActions.pin,
  deliverablesCandidates: goalsDeliverableActions.candidates,
  artifactInputsAdd: goalsArtifactInputActions.add,
  artifactInputsRemove: goalsArtifactInputActions.remove,
  artifactInputsList: goalsArtifactInputActions.list,
  artifactInputsPin: goalsArtifactInputActions.pin,
  ...goalsPlanningActions,
  ...goalsLifecycleActions,
  ...goalsTreeActions,
  treeReview: goalEntryActions.treeReview,
  eventReview: goalEntryActions.eventReview,
  ...goalsConfigurationActions,
  decide: goalDecisionAction,
  document: goalDocumentAction,
  collection: goalsCollectionAction,
  stage: goalsStageAction,
  snapshot: goalEntryActions.snapshot,
  contract: goalPluginActions.contract,
  progressReceipt: goalPluginActions.receipt,
  list: goalPluginActions.list,
  state: goalPluginActions.state,
  states: goalsStatesAction,
  directoryItem: goalEntryActions.directoryItem,
  events: withResultItems(goalAction<GoalEventListPage>()("goals.events.list", "读取目标事件", "Read original events in recorded order. Continue with the previous page's after_cursor.", "query",
    eventsInput, goalEventPageSchema), { list: "events", id: "event_id", title: "title", next: "after_cursor" }),
  latestEvents: withResultItems(goalAction<GoalEventHistoryPage>()("goals.events.latest", "读取最近目标事件", "Read original events newest first. Continue with the previous page's before_cursor.", "query",
    latestEventsInput, goalEventPageSchema), { list: "events", id: "event_id", title: "title", next: "before_cursor" }),
  timeline: withResultItems(goalAction<GoalEventTimelinePage>()("goals.timeline.list", "读取目标事件时间线", "Read a compact newest-first event index using numeric cursors. For the full journal including creation, updates, decisions and relationships, use goals.history.list.", "query",
    latestEventsInput, goalTimelineSchema), { list: "items", id: "event_id", title: "title", next: "before_cursor" }),
  event: goalAction<GoalWorkEventRecord>()("goals.events.read", "读取目标事件正文", "Reads the full content, type version, and author of a specific goal event.", "query",
    object({ goal_id: identifier, event_id: identifier }), goalEventSchema),
  history: withResultItems(goalAction<GoalHistoryTimelinePage>()("goals.history.list", "读取完整目标历史", "Read events plus creation, updates, decisions and relationships from the goal journal. Continue with the returned string cursor.", "query",
    historyInput, goalHistoryPageSchema), { list: "items", id: "item_id", title: "title", next: "before_cursor" }),
  historyItem: goalAction<GoalHistoryReadResult | null>()("goals.history.read", "读取目标历史正文", "Reads one entry from a goal’s full history along with its source, returning empty if not found.", "query",
    object({ goal_id: identifier, item_id: identifier }), nullable(goalHistoryDetailSchema)),
  create: goalEntryActions.create,
  note: affectsGoalSlices(goalAction<GoalEventMutationResult>()("goals.note", "记录目标便笺", "Add a note to goal history without changing status or making a decision. Reuse idempotency_key on retry.", "local_write",
    noteInput,
    object({ event_id: text, observed_event_cursor: count, replayed: boolean, recorded: { const: true } })), "search"),
} as const;

export const GOALS_ACTIONS: readonly ActionDefinition[] = Object.values(goalsActions);
/** What the person on this machine holds for Goals: the Goal permissions, and the service permissions its tree, link and deliverable actions declare (`usingServices`). */
export const GOALS_ACTION_PERMISSIONS = ["goals:read", "goals:write", "goals:decide", "attention:write", "context-ledger:write", "artifacts:read", "model:invoke"] as const;

/** The plugin keeps its original transaction, event history and idempotency owner. */
export function createGoalsActionHandlers({ events, acknowledgements, projectId, history, planning, lifecycle, tree, configuration, readGoal, readSearchHeaders, readContract, collection, board, deliverables, materials, batchReader }: {
  events: GoalEventApplication; acknowledgements: GoalEventAcknowledgementsApi; projectId: string; history: GoalHistoryQueryPorts; planning: GoalsPlanningActionPorts;
  lifecycle: GoalsLifecycleActionPorts; tree: GoalTreeApplicationApi; configuration: GoalsConfigurationActionPorts;
  readGoal: Parameters<typeof createGoalDocumentActionHandler>[1]["goal"];
  readSearchHeaders: GoalsQueryApi["searchHeaders"];
  readContract(goalId: string): GoalContractView;
  collection: GoalsDocumentReadPorts;
  board: GoalsBoardPorts;
  /** The 成果库 and context ledger for a Goal's deliverables (artifact-positioning A5), and the owners that pin work objects. */
  deliverables: Omit<GoalDeliverablePorts, "projectId" | "goalExists" | "boundObjects">;
  /** The platform's materials service, as the caller, for inputs bound by an exact fixed version. */
  materials: Pick<GoalsInputPorts, "readMaterial" | "pinned">;
  batchReader?: GoalsPresentationBatchReader;
}): ActionHandlerBinding[] {
  // One read of the Goal per question: the same record answers "is it current" and, for a name, what it is called (BL-986).
  const currentGoal = (goalId: string) => { const goal = readGoal(goalId); return goal && events.readDirectoryItem(projectId, goalId) ? goal : null; };
  const goalExists = (goalId: string) => currentGoal(goalId) !== null;
  const namedGoal = (goalId: string) => {
    try { return currentGoal(goalId); } catch (error) {
      if (error instanceof ActionError && error.code === "goals.not_found") return null;
      throw error;
    }
  };
  const handlers: ActionHandlerBinding[] = [
    ...createGoalsDeliverableActionHandlers({ ...deliverables, projectId, goalExists, boundObjects: (request, kinds, signal) =>
      boundGoalObjects(request, kinds, (after, limit) => deliverables.read(() => collection.inputs.list({ goal_id: request.goal_id, after, limit })), signal) }),
    ...createGoalsInputActionHandlers(projectId, collection.inputs, goalExists,
      { read: deliverables.read, write: deliverables.write, ...materials }),
    bindActionHandler(goalsActions.subject, (input, caller) => {
      const id = input.subject_id;
      const goal = readGoal(id);
      if (!goal || !events.readDirectoryItem(projectId, id)) throw new ActionError("actions.subject_unavailable", "Goal is missing or archived", { ...(goal ? { kind: "conflict" as const } : {}), text_key: "goals.error.goal-unavailable" });
      const state = events.readState(projectId, id);
      return subjectContextPage({ subject: { kind: "goal", id }, revision: `${goal.updated_at}:${state.goal_event_cursor}`, title: goal.title,
        content: goalSubjectText(goal, state), open: { surface: GOALS_PLUGIN_ID, id } }, input, caller);
    }),
    // An id that is no current Goal (gone, archived, never one) is left out; the 成果库 shows it by id. One such id never fails the rest.
    bindActionHandler(goalsActions.linkSubjects, input => ({ objects: input.ids.flatMap(id => {
      const goal = namedGoal(id);
      return goal ? [{ id, title: goal.title, open: { surface: GOALS_PLUGIN_ID, id } }] : [];
    }) })),
    bindActionHandler(goalsActions.fragmentOffers, input => ({ offers: prepareGoalsFragmentOffers(input, { cursor: goalId => {
      try { return goalExists(goalId) ? events.readState(projectId, goalId).goal_event_cursor : null; } catch { return null; }
    } }) })),
    bindActionHandler(goalsActions.resumeSummary, (input, caller) => goalsResumeSummary(
      events.directoryItems(projectId),
      goalId => {
        try {
          const state = events.readState(projectId, goalId);
          return state.progress_summary && !state.progress_summary.stale ? state.progress_summary.summary : state.intent.why;
        } catch { return null; }
      }, input, pageCaller(caller),
    )),
    // Synchronous on purpose: the handler runs inside the plugin's database window, which refuses a body that returns a promise.
    bindActionHandler(goalsActions.searchEntries, (input, caller) => {
      // The collection revision covers every identity and revision. Only the requested page needs its work summaries.
      const headers = readSearchHeaders(projectId).map((goal): SearchEntry => ({
        subject: { kind: "goal", id: goal.goal_id }, revision: goal.updated_at + ":" + goal.goal_event_cursor, title: goal.title,
        updated_at: goal.updated_at, summary: "", content: "context", open: { surface: GOALS_PLUGIN_ID, id: goal.goal_id },
      }));
      const page = searchEntriesPage(headers, input, pageCaller(caller));
      const summaries = batchReader?.readSearchSummaries(projectId, page.entries.map(entry => entry.subject.id));
      return { ...page, entries: page.entries.map(entry => {
        const row = summaries?.get(entry.subject.id);
        if (row) {
          const hint = row.work_status === "completed" ? (tryUiText("goals.hint.completed-reopen") ?? "Completed. Choose “Continue this goal” to resume.")
            : row.work_status === "cancelled" ? (tryUiText("goals.hint.cancelled-no-reopen") ?? "Canceled. Regular records won’t reopen it.")
            : row.has_pending_decision ? (tryUiText("goals.hint.pending-decision") ?? "Ready to record; awaiting your decision")
            : row.has_blocking_concern ? (tryUiText("goals.hint.blocked-closure") ?? "Ready to record; open issues remain")
            : (tryUiText("goals.hint.recordable") ?? "Ready to record");
          return { ...entry, summary: searchText(row.progress_summary ?? hint, 400) };
        }
        const state = events.readState(projectId, entry.subject.id);
        return { ...entry, summary: searchText(state.progress_summary?.summary ?? nextHint(state), 400) };
      }) };
    }),
    ...createGoalsBoardActionHandlers(projectId, board),
    createGoalsCollectionActionHandler(projectId, collection),
    createGoalsStageActionHandler({ membership: () => readGoalsMembership(collection, projectId),
      collection: (membership, capturePresentation) => buildGoalsDocumentCollection(collection, projectId, membership, capturePresentation),
      document: (goalId, acceptance) => readGoalDocument(projectId, { goal: readGoal, events, history }, goalId, acceptance) }),
    bindActionHandler(goalsActions.snapshot, () => history.snapshot()),
    bindActionHandler(goalsActions.contract, input => readContract(input.goal_id)),
    createGoalDocumentActionHandler(projectId, { goal: readGoal, events, history }),
    ...createGoalsEventActionHandlers(events, projectId),
    ...createGoalsAcknowledgeActionHandlers(acknowledgements, projectId),
    ...createGoalsPlanningActionHandlers(planning, projectId),
    ...createGoalsLifecycleActionHandlers(lifecycle, projectId),
    ...createGoalsTreeActionHandlers(tree, projectId),
    ...createGoalsConfigurationActionHandlers(configuration, projectId),
    createGoalDecisionActionHandler(events, projectId),
    bindActionHandler(goalsActions.progressReceipt, (query, caller) =>
      events.readProgressReceipt(projectId, query.goal_id, goalActor(caller).actor_id, query.idempotency_key)),
    bindActionHandler(goalsActions.list, input => events.listGoals({ ...input, project_id: projectId })),
    bindActionHandler(goalsActions.state, input => events.readState(projectId, input.goal_id)),
    createGoalsStatesHandler(events, projectId),
    bindActionHandler(goalsActions.directoryItem, input => events.readDirectoryItem(projectId, input.goal_id)),
    bindActionHandler(goalsActions.events, ({ goal_id, ...query }) => events.listEvents(projectId, goal_id, query)),
    bindActionHandler(goalsActions.latestEvents, ({ goal_id, ...query }) => events.listLatestEvents(projectId, goal_id, query)),
    bindActionHandler(goalsActions.timeline, ({ goal_id, ...query }) => events.listLatestTimeline(projectId, goal_id, query)),
    bindActionHandler(goalsActions.event, input => events.readEvent(projectId, input.goal_id, input.event_id)),
    bindActionHandler(goalsActions.history, ({ goal_id, ...query }) =>
      listGoalDocumentHistory({ projectId, goalId: goal_id, ports: events, snapshot: history.snapshot(), events: history.journalEvents(), query })),
    bindPreparedGoalAction(goalsActions.historyItem, (query, _caller, acceptance?: GoalAcceptanceViews) =>
      readGoalHistory({ projectId, goalId: query.goal_id, itemId: query.item_id, ports: events, snapshot: history.snapshot(), events: history.journalEvents(),
        acceptance: acceptance?.get(query.goal_id) ?? null })),
    bindActionHandler(goalsActions.create, (payload, caller) => {
      // The creation channel is a fact about who asked: only the person may name one, and what they handed in from another page is `web`; any other caller is a Runtime.
      const person = isDirectGoalHuman(caller) || (payload.source_kind === "web" && personAsked(caller));
      if (!person && payload.source_kind !== undefined && payload.source_kind !== "runtime") {
        throw new ActionError("actions.input_invalid", "Only a direct user action may set the goal creation channel", { text_key: "goals.error.creation-channel-person-only" });
      }
      return events.createIntent({ ...payload, project_id: projectId,
        source_kind: person ? payload.source_kind ?? "web" : "runtime",
        ...goalActor(caller) });
    }),
    bindActionHandler(goalsActions.note, (input, caller) => events.recordNote({ ...input, project_id: projectId, ...goalActor(caller) })),
  ];
  return handlers;
}
