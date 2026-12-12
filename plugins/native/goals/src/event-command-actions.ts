import { arraySchema as array, nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { affectsGoalSlices } from "./contract/goal-action-definition.js";
import { goalPluginActions } from "./contract/goal-actions.js";

export { goalProgressResultSchema } from "./contract/goal-actions.js";
import { bindActionHandler, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GoalAcceptanceReading, ConfigureGoalEventsResult, ReportGoalEventsResult, GoalEventConcernResult, GoalEventDecisionRequestResult,
  GoalEventDecisionResult, GoalEventAgreementResult, GoalEventClosureResult, GoalEventResumeResult } from "./contract/goals.js";
import { configureInput, reportInput, concernInput, requestDecisionInput, citeDecisionInput, agreeInput, closeInput, resumeInput } from "./action-schema.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import { bindPreparedGoalAction, goalAction as action, goalActor } from "./action-contract.js";
import { text, count, boolean, object, goalConfigSchema, goalStateSchema, goalReportEventSchema, progress, concern, decisionRequest, decision,
  reason, closure, agreement } from "./contract/goal-actions.js";

const mutation = { event_id: text, observed_event_cursor: count, replayed: boolean, recorded: { const: true } };
const stateProperties = goalStateSchema.properties as Record<string, ActionSchema>;

/** Work operations retain the original domain's transaction and user-decision checks. */
export const goalsEventActions = {
  configure: affectsGoalSlices(action<ConfigureGoalEventsResult>()("goals.events.configure", "配置目标记录", "Registers event types for this goal and links them to its requirements.", "local_write",
    configureInput,
    object({ config: goalConfigSchema, event_id: text, observed_event_cursor: count, replayed: boolean })), "search"),
  report: affectsGoalSlices(action<ReportGoalEventsResult>()("goals.events.report", "报告目标工作", "Save a validated batch of registered work events and optional progress. Include the exact deliverable version, method, observations and evidence references for judgments when available. Goals checks trust. A report cannot approve or close a goal.", "local_write",
    reportInput,
    object({ events: array(goalReportEventSchema), observed_event_cursor: count, replayed: boolean, goal_event_cursor: count,
      work_status: stateProperties.work_status!, progress_summary: nullable(progress), completion_effect: boolean, can_record: boolean })), "home", "search", "mainline"),
  progress: goalPluginActions.progress,
  concern: affectsGoalSlices(action<GoalEventConcernResult>()("goals.concerns.apply", "处理目标问题", "Raise a concern with title, description, scope and optional related object. Only the person can resolve or withdraw it directly. Other callers must cite a later event or decision. Accepting a risk requires an applicable decision by the person.", "local_write",
    concernInput,
    object({ ...mutation, concern })), "search"),
  requestDecision: affectsGoalSlices(action<GoalEventDecisionRequestResult>()("goals.decisions.request", "请求目标决定", "Presents a question with at least two options and their trade-offs for your decision. Requesting doesn’t approve anything.", "local_write",
    requestDecisionInput, object({ ...mutation, decision_request: decisionRequest })), "home", "search", "mainline"),
  citeDecision: affectsGoalSlices(action<GoalEventDecisionResult>()("goals.decisions.cite", "引用已有决定", "Cites an active decision already recorded on this goal after verifying its scope, without creating new approval.", "local_write",
    citeDecisionInput, object({ ...mutation, decision })), "search"),
  agree: affectsGoalSlices(action<GoalEventAgreementResult>()("goals.agreement.set", "修改目标约定", "Update the expected outcome. Edit requirements separately in the requirements panel. Versions are optional observations. The latest local save wins and returns previous_agreement for undo. A runtime must cite the person's authorization to relax or replace an agreement.", "local_write",
    agreeInput, object({ ...mutation, agreement, previous_agreement: agreement }, [...Object.keys(mutation), "agreement"])), "home", "search", "mainline"),
  close: affectsGoalSlices(action<GoalEventClosureResult>()("goals.closure.submit", "提交目标收尾", "Request completion or cancellation with an optional reason and observed versions. Only completion_applied=true means completion. A person's own completion can proceed with unmet items unless previously refused or separate approval is required. Other callers must meet every condition. The result includes previous_work_status.", "local_write",
    closeInput,
    object({ ...mutation, completion_applied: boolean, work_status: stateProperties.work_status!, previous_work_status: stateProperties.work_status!, unmet_reasons: array(reason), closure },
      [...Object.keys(mutation), "completion_applied", "work_status", "unmet_reasons", "closure"])), "home", "search", "mainline"),
  resume: affectsGoalSlices(action<GoalEventResumeResult>()("goals.work.resume", "继续目标工作", "Explicitly reopens a completed or canceled goal; a reason is optional. Regular notes won’t reopen a goal automatically.", "local_write",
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
    // `person_entry` is never the caller's either: only the person's own call from a trusted entry is one.
    bindPreparedGoalAction(goalsEventActions.close, (input, caller, acceptance?: GoalAcceptanceReading) => {
      const actor = goalActor(caller);
      return events.submitClosure({ ...input, project_id: projectId, ...actor, acceptance,
        person_entry: caller.audience === "user" && actor.actor_kind === "user" });
    }),
    bindActionHandler(goalsEventActions.resume, (input, caller) => events.resumeWork({ ...input, project_id: projectId, ...goalActor(caller) })),
  ];
}
