import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHash } from "node:crypto";
import {
  goalEventWorkStatuses,
  type ApplyGoalConcernInput,
  type CiteGoalDecisionInput,
  type ConfigureGoalEventsApplicationInput,
  type ConfigureGoalEventsResult,
  type CreateGoalIntentInput,
  type CreateGoalIntentResult,
  type GoalEventAgreementResult,
  type GoalEventClosureResult,
  type GoalEventConcernResult,
  type GoalEventDecisionRequestResult,
  type GoalEventDecisionResult,
  type GoalEventDirectoryItem,
  type GoalEventDirectoryPage,
  type GoalEventDirectoryQuery,
  type GoalEventFactsApi,
  type GoalEventStateApi,
  type GoalEventHistoryPage,
  type GoalEventHistoryQuery,
  type GoalEventListPage,
  type GoalEventListQuery,
  type GoalEventProgressResult,
  type GoalEventReportSummary,
  type GoalEventResumeResult,
  type GoalEventStateView,
  type GoalEventTimelinePage,
  type GoalEventTrustedAuthority,
  type GoalEventTrustedDecisionRecord,
  type GoalHungRequirement,
  type GoalRecord,
  type GoalsCommandApi,
  type GoalsQueryApi,
  type GoalWorkEventRecord,
  type RecordGoalProgressSummaryInput,
  type RecordGoalUserDecisionInput,
  type ReportGoalEventsInput,
  type ReportGoalEventsResult,
  type RequestGoalDecisionInput,
  type RecordGoalNoteInput,
  type ResumeGoalEventWorkInput,
  type SetGoalEventAgreementInput,
  type SubmitGoalEventClosureInput,
} from "./contract/goals.js";
import { GOALS_PLUGIN_ID } from "./identity.js";
import { goalIntentRequirements } from "./intent-requirements.js";


const STATE_REPORT_LIMIT = 5;

export interface GoalEventApplicationPorts {
  query: Pick<GoalsQueryApi, "getGoal" | "listGoals">;
  commands: Pick<GoalsCommandApi, "createGoal" | "addRelation">;
  events: GoalEventFactsApi;
  recordTrustedDecision?: (input: RecordGoalUserDecisionInput) => GoalEventTrustedDecisionRecord;
  /**
   * Where the requirements a new Goal hung go: the plugin hangs them on the platform's acceptance once the write that recorded them has
   * committed (contract-design §10.3). Called again on a replay of the same request, which sets the same list again.
   */
  requirementsHung?: (goal: { project_id: string; goal_id: string }, requirements: GoalHungRequirement[]) => void;
}

/** Compose intent, event facts and typed state effects without a second state machine. */
export class GoalEventApplication {
  constructor(private readonly ports: GoalEventApplicationPorts) {}

  createIntent(input: CreateGoalIntentInput, options?: { hangRequirements?: boolean }): CreateGoalIntentResult {
    assertCreateIntentKeys(input);
    const title = input.title?.trim();
    if (!title) throw new ActionError("goals.goal.title_required", "意图创建只需要能辨认的标题");
    const outcome = input.outcome?.trim() ?? "";
    const why = input.why?.trim() ?? "";
    const businessLogic = input.business_logic?.trim() ?? "";
    const priority = input.priority;
    if (priority != null && (!Number.isFinite(priority) || priority < 0 || priority > 100)) {
      throw new ActionError("goals.goal.priority_invalid", "priority 必须是 0 到 100 的数字");
    }
    const hangRequirements = options?.hangRequirements !== false;
    const hash = intentHash(input);
    return this.ports.events.runImmediate(() => {
      const replay = this.ports.events.intent.replay(input.project_id, input.actor_id, input.idempotency_key, hash);
      if (replay) {
        // The ids are worked out from the request again, so a replay hangs exactly what the first call hung.
        if (hangRequirements) this.hung(replay.goal.project_id, replay.goal.goal_id, goalIntentRequirements(replay.goal.goal_id, input.requirements));
        return { ...replay, replayed: true };
      }
      const result = this.ports.commands.createGoal(input.project_id, {
        goal_id: input.goal_id?.trim() || undefined,
        title,
        outcome,
        why,
        business_logic: businessLogic,
        ...(priority != null ? { priority } : {}),
        definition_state: "draft",
        decomposition_state: "abstract",
        acceptance_criteria: [],
      }, {
        actor_id: input.actor_id,
        actor_kind: input.actor_kind,
        idempotency_key: `${input.idempotency_key}::identity`,
        reason: "保存原始意图",
      });
      const hung = this.ports.events.intent.recordArtifacts({
        project_id: result.goal.project_id,
        goal_id: result.goal.goal_id,
        actor_id: input.actor_id,
        actor_kind: input.actor_kind,
        source_kind: input.source_kind,
        outcome,
        requirements: input.requirements,
      });
      if (hangRequirements) this.hung(result.goal.project_id, result.goal.goal_id, hung);
      const parentGoalId = input.parent_goal_id?.trim();
      if (parentGoalId) {
        this.ports.commands.addRelation(input.project_id, {
          from_goal_id: result.goal.goal_id,
          to_goal_id: parentGoalId,
          type: "part_of",
          state: "active",
          reason: "创建 Goal 时指定上级 Goal",
        }, {
          actor_id: input.actor_id,
          idempotency_key: `${input.idempotency_key}::parent`,
        });
      }
      for (const dependencyGoalId of uniqueIds(input.dependency_goal_ids)) {
        this.ports.commands.addRelation(input.project_id, {
          from_goal_id: result.goal.goal_id,
          to_goal_id: dependencyGoalId,
          type: "depends_on",
          state: "active",
          reason: "创建 Goal 时指定上游依赖",
        }, {
          actor_id: input.actor_id,
          idempotency_key: `${input.idempotency_key}::dep::${dependencyGoalId}`,
        });
      }
      const created: CreateGoalIntentResult = {
        goal: {
          goal_id: result.goal.goal_id,
          project_id: result.goal.project_id,
          title: result.goal.title,
          outcome: result.goal.outcome,
        },
        replayed: false,
        observed_event_cursor: this.ports.events.readObservedEventCursor(result.goal.project_id),
        recorded: true,
        completion_effect: false,
      };
      this.ports.events.intent.remember(
        input.project_id, input.actor_id, input.idempotency_key, hash, created, new Date().toISOString(),
      );
      return created;
    });
  }

  adoptOwner(input: Parameters<GoalEventStateApi["adoptOwner"]>[0]): void {
    this.ports.events.state.adoptOwner(input);
  }

  /** Open, completed or cancelled, and nothing else of the Goal's state: what a list of many Goals asks for each. */
  readWorkStatus(projectId: string, goalId: string): GoalEventStateView["work_status"] {
    return this.ports.events.state.readWorkStatus(projectId, goalId);
  }

  readState(projectId: string, goalId: string): GoalEventStateView {
    const goal = this.requireGoal(projectId, goalId);
    const config = this.ports.events.readConfig(projectId, goalId);
    const requirements = this.ports.events.readRequirementLinks(projectId, goalId);
    const work = this.ports.events.state.readWorkState(projectId, goalId);
    const latest = this.ports.events.listLatestReports(projectId, goalId, { limit: STATE_REPORT_LIMIT });
    const latestReports = latest.reports.map(reportSummary);
    return {
      project_id: projectId,
      goal_id: goal.goal_id,
      intent: {
        title: goal.title,
        why: goal.why,
        business_logic: goal.business_logic,
        source_kind: this.ports.events.readIntentSourceKind(projectId, goalId),
      },
      config,
      requirements,
      acceptance_subject: goalAcceptanceSubject(goal.goal_id),
      latest_reports: latestReports,
      observed_event_cursor: latest.observed_event_cursor,
      goal_event_cursor: this.ports.events.listLatestTimeline(projectId, goalId, { limit: 1 }).items[0]?.journal_seq ?? 0,
      event_list_next_cursor: null,
      owner: work.owner,
      work_status: work.work_status,
      agreement: work.agreement,
      progress_summary: work.progress_summary,
      concerns: work.concerns,
      pending_decisions: work.pending_decisions,
      applied_decisions: work.applied_decisions,
      current_decisions: work.current_decisions,
      closure: work.closure,
      can_record: canRecord(goal, work.owner != null),
      recorded_not_completed: work.work_status !== "completed",
      completion_effect: work.work_status === "completed" && goal.fulfillment_state === "satisfied",
    };
  }

  listGoals(query: GoalEventDirectoryQuery): GoalEventDirectoryPage {
    const limit = query.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ActionError("goals.goal_list.invalid_limit", "列表数量必须是 1 到 100");
    }
    const workStatus = query.work_status as string | undefined;
    if (workStatus != null && !(goalEventWorkStatuses as readonly string[]).includes(workStatus)) {
      throw new ActionError("goals.goal_list.invalid_status", "不支持的工作状态");
    }
    const cursor = query.after_cursor === undefined ? null : parseDirectoryCursor(query.after_cursor);
    const summaries = this.directoryItems(query.project_id, query.work_status).filter(item => !cursor || isAfterDirectoryCursor(item, cursor));
    const overflow = summaries.length > limit;
    const items = summaries.slice(0, limit);
    const last = items.at(-1);
    return {
      goals: items,
      next_cursor: overflow && last ? `${last.updated_at}|${last.goal_id}` : null,
      observed_event_cursor: items[0] ? this.readState(query.project_id, items[0].goal_id).observed_event_cursor : 0,
    };
  }

  directoryItems(projectId: string, workStatus?: GoalEventDirectoryQuery["work_status"]): GoalEventDirectoryItem[] {
    const goals = this.ports.query.listGoals(projectId)
      .filter((goal) => !goal.trashed_at && !goal.archived_at)
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at) || left.goal_id.localeCompare(right.goal_id));
    const summaries = [];
    for (const goal of goals) {
      const state = this.readState(projectId, goal.goal_id);
      if (workStatus && state.work_status !== workStatus) continue;
      const item = directoryItem(goal, state);
      summaries.push(item);
    }
    return summaries;
  }

  readDirectoryItem(projectId: string, goalId: string): GoalEventDirectoryItem | null {
    const id = goalId.trim();
    if (!id) return null;
    const goal = this.ports.query.getGoal(projectId, id);
    if (!goal || goal.trashed_at || goal.archived_at) return null;
    return directoryItem(goal, this.readState(projectId, goal.goal_id));
  }

  configure(input: ConfigureGoalEventsApplicationInput): ConfigureGoalEventsResult {
    return this.ports.events.configure(input);
  }

  report(input: ReportGoalEventsInput): ReportGoalEventsResult {
    const result = this.ports.events.report(input);
    const state = this.readState(input.project_id, input.goal_id);
    return {
      events: result.events,
      replayed: result.replayed,
      observed_event_cursor: state.observed_event_cursor,
      goal_event_cursor: state.goal_event_cursor,
      work_status: state.work_status,
      progress_summary: state.progress_summary,
      completion_effect: state.completion_effect,
      can_record: state.can_record,
    };
  }

  listEvents(projectId: string, goalId: string, query?: GoalEventListQuery): GoalEventListPage {
    return this.ports.events.listEvents(projectId, goalId, query);
  }

  listLatestEvents(projectId: string, goalId: string, query?: GoalEventHistoryQuery): GoalEventHistoryPage {
    return this.ports.events.listLatestEvents(projectId, goalId, query);
  }

  listLatestTimeline(projectId: string, goalId: string, query?: GoalEventHistoryQuery): GoalEventTimelinePage {
    return this.ports.events.listLatestTimeline(projectId, goalId, query);
  }

  readEvent(projectId: string, goalId: string, eventId: string): GoalWorkEventRecord {
    return this.ports.events.readEvent(projectId, goalId, eventId);
  }

  isEventStateOwner(projectId: string, goalId: string): boolean {
    return this.ports.events.isEventStateOwner(projectId, goalId);
  }

  readProgressReceipt(projectId: string, goalId: string, actorId: string, key: string): GoalEventProgressResult | null {
    return this.ports.events.state.readProgressReceipt(projectId, goalId, actorId, key);
  }

  recordProgress(input: RecordGoalProgressSummaryInput): GoalEventProgressResult {
    return this.ports.events.state.recordProgress(input);
  }

  applyConcern(input: ApplyGoalConcernInput): GoalEventConcernResult {
    return this.ports.events.state.applyConcern(input);
  }

  requestDecision(input: RequestGoalDecisionInput): GoalEventDecisionRequestResult {
    return this.ports.events.state.requestDecision(input);
  }

  citeDecision(input: CiteGoalDecisionInput): GoalEventDecisionResult {
    return this.ports.events.state.citeDecision(input);
  }

  recordTrustedDecision(input: RecordGoalUserDecisionInput): GoalEventDecisionResult {
    const persist = this.ports.recordTrustedDecision;
    if (!persist) {
      throw new ActionError(
        "goals.event_decision.untrusted_actor",
        "用户决定必须经 Host 受保护入口与 Governance 来源校验，不能由 Runtime 自填",
      );
    }
    return this.ports.events.state.recordTrustedDecision(input, (normalized) => persist(normalized));
  }

  setAgreement(input: SetGoalEventAgreementInput): GoalEventAgreementResult {
    return this.ports.events.state.setAgreement(input);
  }

  submitClosure(input: SubmitGoalEventClosureInput): GoalEventClosureResult {
    return this.ports.events.state.submitClosure(input);
  }

  resumeWork(input: ResumeGoalEventWorkInput): GoalEventResumeResult {
    return this.ports.events.state.resumeWork(input);
  }

  recordNote(input: RecordGoalNoteInput) {
    return this.ports.events.state.recordNote(input);
  }

  private hung(projectId: string, goalId: string, requirements: GoalHungRequirement[]): void {
    if (requirements.length) this.ports.requirementsHung?.({ project_id: projectId, goal_id: goalId }, requirements);
  }

  private requireGoal(projectId: string, goalId: string): GoalRecord {
    const goal = this.ports.query.getGoal(projectId, goalId);
    if (!goal) throw new ActionError("goals.not_found", `找不到这个 Goal: ${goalId}`, { kind: "not_found" });
    return goal;
  }
}

export function hostEventDecisionAuthority(
  source: GoalEventTrustedAuthority["authority_source"],
  projectId: string,
  actorId: string,
  idempotencyKey: string,
): GoalEventTrustedAuthority {
  return {
    actor_id: actorId,
    actor_kind: "user",
    authority_source: source,
    conversation_ref: `${source}:${projectId}`,
    message_ref: `${source}:${idempotencyKey}`,
  };
}

function reportSummary(event: Extract<GoalWorkEventRecord, { kind: "report" }>): GoalEventReportSummary {
  return {
    event_id: event.event_id,
    title: event.title,
    type_id: event.type?.type_id ?? null,
    type_version: event.type?.version ?? null,
    received_at: event.received_at,
    journal_seq: event.journal_seq,
  };
}

const CREATE_INTENT_KEYS = new Set([
  "project_id", "title", "outcome", "why", "business_logic", "priority", "goal_id",
  "actor_id", "actor_kind", "idempotency_key", "parent_goal_id", "dependency_goal_ids",
  "requirements", "source_kind",
]);

const intentErrors = defineErrorCodes("goals.intent", { unexpected_field: "invalid" });

function assertCreateIntentKeys(input: CreateGoalIntentInput): void {
  const unexpected = Object.keys(input).filter((key) => !CREATE_INTENT_KEYS.has(key));
  if (unexpected.length) {
    throw intentErrors.unexpected_field(`不能使用未许可字段：${unexpected.join("、")}`, { fields: unexpected });
  }
}

function uniqueIds(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

function intentHash(input: CreateGoalIntentInput): string {
  return createHash("sha256").update(JSON.stringify({
    project_id: input.project_id,
    title: input.title,
    outcome: input.outcome ?? "",
    why: input.why ?? "",
    business_logic: input.business_logic ?? "",
    priority: input.priority ?? null,
    goal_id: input.goal_id ?? "",
    parent_goal_id: input.parent_goal_id ?? "",
    dependency_goal_ids: uniqueIds(input.dependency_goal_ids),
    requirements: input.requirements ?? [],
    source_kind: input.source_kind ?? "web",
  })).digest("hex");
}

function canRecord(goal: GoalRecord, owned: boolean): boolean {
  return owned && !goal.trashed_at && !goal.archived_at;
}


function nextHint(state: GoalEventStateView): string {
  if (state.work_status === "completed") return "已完成，明确继续后开启新一轮";
  if (state.work_status === "cancelled") return "已取消，普通记录不会重开";
  if (state.pending_decisions.length) return "可记录，待用户决定";
  if (state.concerns.some((item) => item.status === "open" && item.blocks_closure)) {
    return "可记录，尚不可完成";
  }
  return "可记录";
}

function directoryItem(goal: GoalRecord, state: GoalEventStateView): GoalEventDirectoryItem {
  return {
    goal_id: goal.goal_id,
    title: goal.title,
    work_status: state.work_status,
    completion_effect: state.completion_effect,
    can_record: state.can_record,
    next_hint: nextHint(state),
    pending_decision_count: state.pending_decisions.length,
    blocking_concern_count: state.concerns.filter((item) => item.status === "open" && item.blocks_closure).length,
    updated_at: goal.updated_at,
  };
}

const DIRECTORY_CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function parseDirectoryCursor(cursor: string): { updated_at: string; goal_id: string } {
  const separator = cursor.indexOf("|");
  const updated_at = separator >= 0 ? cursor.slice(0, separator) : "";
  const goal_id = separator >= 0 ? cursor.slice(separator + 1) : "";
  if (!DIRECTORY_CURSOR_TIME.test(updated_at) || !goal_id || !Number.isFinite(Date.parse(updated_at))) {
    throw new ActionError("goals.goal_list.invalid_cursor", "列表游标无效");
  }
  return { updated_at, goal_id };
}

function isAfterDirectoryCursor(
  item: { updated_at: string; goal_id: string },
  cursor: { updated_at: string; goal_id: string },
): boolean {
  const time = item.updated_at.localeCompare(cursor.updated_at);
  if (time !== 0) return time < 0;
  return item.goal_id.localeCompare(cursor.goal_id) > 0;
}

/** A Goal's requirements and acceptance on the platform: one subject per Goal, provided by Goals (contract-design §10.3). */
export function goalAcceptanceSubject(goalId: string): GoalEventStateView["acceptance_subject"] {
  return { provider_id: GOALS_PLUGIN_ID, subject: { kind: "goal", id: goalId } };
}
