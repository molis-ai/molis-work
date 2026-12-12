import { arraySchema as array, nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { affectsGoalSlices } from "./contract/goal-action-definition.js";
import { goalPluginActions } from "./contract/goal-actions.js";

export { goalProgressResultSchema } from "./contract/goal-actions.js";
import type { ActionHandlerBinding, ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalEventClosureKinds, goalEventConcernActions, goalEventDecisionPurposes, type GoalAcceptanceReading, type ConfigureGoalEventsApplicationInput, type ConfigureGoalEventsResult, type ReportGoalEventsInput, type ReportGoalEventsResult, type RecordGoalProgressSummaryInput, type ApplyGoalConcernInput, type GoalEventConcernResult, type RequestGoalDecisionInput, type GoalEventDecisionRequestResult, type CiteGoalDecisionInput, type GoalEventDecisionResult, type SetGoalEventAgreementInput, type GoalEventAgreementResult, type SubmitGoalEventClosureInput, type GoalEventClosureResult, type ResumeGoalEventWorkInput, type GoalEventResumeResult } from "./contract/goals.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import { goalAction as action, goalActor } from "./action-contract.js";
import { text, identifier, count, boolean, object, enumeration, goalConfigSchema, goalStateSchema, goalReportEventSchema, eventType, binding, scope, progress, concern, option, change, decisionRequest, decision, reason, closure, agreement, citedSubjects } from "./contract/goal-actions.js";

type BusinessInput<Input> = Omit<Input, "project_id" | "actor_id" | "actor_kind">;
const version = { type: "integer", minimum: 1 };
const base = { goal_id: identifier, idempotency_key: identifier };
const required = Object.keys(base);
const partialScope = { ...scope, required: [] };
const mutation = { event_id: text, observed_event_cursor: count, replayed: boolean, recorded: { const: true } };
const changeProperties = change.properties as Record<string, ActionSchema>;
const stateProperties = goalStateSchema.properties as Record<string, ActionSchema>;

/** Work operations retain the original domain's transaction and user-decision checks. */
export const goalsEventActions = {
  configure: affectsGoalSlices(action<BusinessInput<ConfigureGoalEventsApplicationInput>, ConfigureGoalEventsResult>("goals.events.configure", "配置目标记录", "登记当前目标的工作记录类型，并将记录类型与要求关联。", "local_write",
    object({ ...base,
      types: array({ ...eventType, properties: { ...eventType.properties as Record<string, ActionSchema>, version }, required: ["type_id", "version", "name", "purpose", "fields"] }),
      requirement_bindings: array(binding) }, required),
    object({ config: goalConfigSchema, event_id: text, observed_event_cursor: count, replayed: boolean })), "search"),
  report: affectsGoalSlices(action<BusinessInput<ReportGoalEventsInput>, ReportGoalEventsResult>("goals.events.report", "报告目标工作", "按已登记类型一次保存多条工作事实，可附进展；整批校验后保存，报告不代替用户决定或收尾。判断可附依据（核对的确切交付版本、方法、观察、证据引用），可信层级由 Goals 核对后给出", "local_write",
    object({ ...base, events: { type: "array", minItems: 1, items: object({ type_id: identifier, type_version: version, title: identifier,
      fields: { type: "object", additionalProperties: text } }, ["type_id", "type_version", "title", "fields"]) },
      progress: object({ summary: identifier, next_step: text, next_actor: text }, ["summary"]) }, [...required, "events"]),
    object({ events: array(goalReportEventSchema), observed_event_cursor: count, replayed: boolean, goal_event_cursor: count,
      work_status: stateProperties.work_status!, progress_summary: nullable(progress), completion_effect: boolean, can_record: boolean })), "home", "search", "mainline"),
  progress: goalPluginActions.progress,
  concern: affectsGoalSlices(action<BusinessInput<ApplyGoalConcernInput>, GoalEventConcernResult>("goals.concerns.apply", "处理目标问题", "提出问题须填标题、说明和影响范围，可引用它所关于的对象（如一条风险，只记种类与 id）；用户本人可直接解决/撤销，Runtime 解决/撤销须引用问题后的实际事件或用户决定，接受风险须引用适用的用户决定", "local_write",
    object({ ...base, action: enumeration(goalEventConcernActions), concern_id: text, title: text, statement: text, scope: partialScope,
      blocks_closure: boolean, reason: text, supporting_event_ids: array(text), cited_decision_id: text, cited_subjects: citedSubjects }, [...required, "action"]),
    object({ ...mutation, concern })), "search"),
  requestDecision: affectsGoalSlices(action<BusinessInput<RequestGoalDecisionInput>, GoalEventDecisionRequestResult>("goals.decisions.request", "请求目标决定", "提出问题、至少两个选项及各自影响，等待用户作出决定；请求本身不表示批准", "local_write",
    object({ ...base, question: identifier, options: { ...array(option), minItems: 2 }, purpose: enumeration(goalEventDecisionPurposes), proposed_change: change, scope: partialScope },
      [...required, "question", "options", "purpose"]), object({ ...mutation, decision_request: decisionRequest })), "home", "search", "mainline"),
  citeDecision: affectsGoalSlices(action<BusinessInput<CiteGoalDecisionInput>, GoalEventDecisionResult>("goals.decisions.cite", "引用已有决定", "引用当前目标中已保存的可信决定；业务层核对适用范围和当前有效性，不能借引用生成新批准", "local_write",
    object({ ...base, decision_id: identifier, scope: partialScope }, [...required, "decision_id"]), object({ ...mutation, decision })), "search"),
  agree: affectsGoalSlices(action<BusinessInput<SetGoalEventAgreementInput>, GoalEventAgreementResult>("goals.agreement.set", "修改目标约定", "修改结果与要求，配置与约定版本号仅作可选观测基线（本机保存按最后写入生效并返回 previous_agreement 供撤销）；Runtime 放宽或替换已有约定时仍须引用用户授权", "local_write",
    object({ ...base, expected_config_version: count, expected_agreement_version: count, ...changeProperties, cited_decision_id: text },
      required), object({ ...mutation, agreement, previous_agreement: agreement }, [...Object.keys(mutation), "agreement"])), "home", "search", "mainline"),
  close: affectsGoalSlices(action<BusinessInput<SubmitGoalEventClosureInput>, GoalEventClosureResult>("goals.closure.submit", "提交目标收尾", "显式请求完成或取消，理由与版本号均可选（版本号仅作观测基线，本机收尾按当前版本生效并返回 previous_work_status）；只有 completion_applied 为 true 才表示完成成立。用户本人完成时未满足项只作提示随回执返回，仅本人此前拒绝这次完成或项目规定须单独批准时不成立；其他调用方仍需全部满足", "local_write",
    object({ ...base, kind: enumeration(goalEventClosureKinds), result: text, reason: text, expected_config_version: count, expected_agreement_version: count },
      [...required, "kind"]),
    object({ ...mutation, completion_applied: boolean, work_status: stateProperties.work_status!, previous_work_status: stateProperties.work_status!, unmet_reasons: array(reason), closure },
      [...Object.keys(mutation), "completion_applied", "work_status", "unmet_reasons", "closure"])), "home", "search", "mainline"),
  resume: affectsGoalSlices(action<BusinessInput<ResumeGoalEventWorkInput>, GoalEventResumeResult>("goals.work.resume", "继续目标工作", "显式继续已经完成或取消的目标，可附原因；普通笔记不会自动重开", "local_write",
    object({ ...base, reason: text }, required), object({ ...mutation, work_status: { const: "open" } })), "home", "search", "mainline"),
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
    { ...goalsEventActions.configure, handle: (caller, input, acceptance?: GoalAcceptanceReading) => events.configure({ ...input as BusinessInput<ConfigureGoalEventsApplicationInput>, project_id: projectId, ...goalActor(caller), acceptance }) },
    { ...goalsEventActions.report, handle: (caller, input) => events.report({ ...input as BusinessInput<ReportGoalEventsInput>, project_id: projectId, ...goalActor(caller) }) },
    { ...goalsEventActions.progress, handle: (caller, input) => events.recordProgress({ ...input as BusinessInput<RecordGoalProgressSummaryInput>, project_id: projectId, ...goalActor(caller) }) },
    { ...goalsEventActions.concern, handle: (caller, input, acceptance?: GoalAcceptanceReading) => events.applyConcern({ ...input as BusinessInput<ApplyGoalConcernInput>, project_id: projectId, ...goalActor(caller), acceptance }) },
    { ...goalsEventActions.requestDecision, handle: (caller, input, acceptance?: GoalAcceptanceReading) => events.requestDecision({ ...input as BusinessInput<RequestGoalDecisionInput>, project_id: projectId, ...goalActor(caller), acceptance }) },
    { ...goalsEventActions.citeDecision, handle: (caller, input, acceptance?: GoalAcceptanceReading) => events.citeDecision({ ...input as BusinessInput<CiteGoalDecisionInput>, project_id: projectId, ...goalActor(caller), acceptance }) },
    { ...goalsEventActions.agree, handle: (caller, input, acceptance?: GoalAcceptanceReading) => events.setAgreement({ ...input as BusinessInput<SetGoalEventAgreementInput>, project_id: projectId, ...goalActor(caller), acceptance }) },
    // `person_entry` is never the caller's either: only the person's own call from a trusted entry is one.
    { ...goalsEventActions.close, handle: (caller, input, acceptance?: GoalAcceptanceReading) => {
      const actor = goalActor(caller);
      return events.submitClosure({ ...input as BusinessInput<SubmitGoalEventClosureInput>, project_id: projectId, ...actor, acceptance,
        person_entry: caller.audience === "user" && actor.actor_kind === "user" });
    } },
    { ...goalsEventActions.resume, handle: (caller, input) => events.resumeWork({ ...input as BusinessInput<ResumeGoalEventWorkInput>, project_id: projectId, ...goalActor(caller) }) },
  ];
}
