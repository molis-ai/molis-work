import { ActionError, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import {
  goalEventWorkStatuses,
  type ApplyGoalConcernInput,
  type CiteGoalDecisionInput,
  type ConfigureGoalEventsApplicationInput,
  type ConfigureGoalEventsResult,
  type CreateGoalInput,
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
  query: Pick<GoalsQueryApi, "getGoal" | "directoryWindow">;
  commands: Pick<GoalsCommandApi, "createGoal" | "addRelation">;
  events: GoalEventFactsApi;
  recordTrustedDecision?: (input: RecordGoalUserDecisionInput) => GoalEventTrustedDecisionRecord;
  /**
   * Where the requirements a new Goal hung go: the plugin hangs them on the platform's acceptance once the write that recorded them has
   * committed (contract-design §10.3). Called again on a replay of the same request, which sets the same list again.
   */
  requirementsHung?: (goal: { project_id: string; goal_id: string }, requirements: GoalHungRequirement[]) => void;
}

type IntentDefinition = Pick<CreateGoalInput, "in_scope" | "out_of_scope" | "constraints" | "required_inputs" | "promised_outputs" | "acceptance_criteria">;

/** Compose intent, event facts and typed state effects without a second state machine. */
export function createGoalEventApplication(ports: GoalEventApplicationPorts) {
  function notifyHung(projectId: string, goalId: string, requirements: GoalHungRequirement[]): void {
    if (requirements.length) ports.requirementsHung?.({ project_id: projectId, goal_id: goalId }, requirements);
  }
  function requireGoal(projectId: string, goalId: string): GoalRecord {
    const goal = ports.query.getGoal(projectId, goalId);
    if (!goal) throw new ActionError("goals.not_found", "Goal not found", { kind: "not_found", text_key: "goals.error.not-found" });
    return goal;
  }
  const self = {
    createIntent(input: CreateGoalIntentInput, options?: { hangRequirements?: boolean; definition?: IntentDefinition }): CreateGoalIntentResult {
    const title = input.title?.trim();
    if (!title) throw new ActionError("goals.goal.title_required", "A goal needs a title", { text_key: "goals.error.goal.title-required" });
    const outcome = input.outcome?.trim() ?? "";
    const why = input.why?.trim() ?? "";
    const businessLogic = input.business_logic?.trim() ?? "";
    const priority = input.priority;
    if (priority != null && (!Number.isFinite(priority) || priority < 0 || priority > 100)) {
      throw new ActionError("goals.goal.priority_invalid", "Goal priority must be a number from 0 to 100", { text_key: "goals.error.priority-invalid" });
    }
    const hangRequirements = options?.hangRequirements !== false;
    const hash = intentHash(input, options?.definition);
    return ports.events.runImmediate(() => {
      const replay = ports.events.intent.replay(input.project_id, input.actor_id, input.idempotency_key, hash);
      if (replay) {
        // The ids are worked out from the request again, so a replay hangs exactly what the first call hung.
        if (hangRequirements) notifyHung(replay.goal.project_id, replay.goal.goal_id, goalIntentRequirements(replay.goal.goal_id, input.requirements));
        return { ...replay, replayed: true };
      }
      const result = ports.commands.createGoal(input.project_id, {
        goal_id: input.goal_id?.trim() || undefined,
        title,
        outcome,
        why,
        business_logic: businessLogic,
        ...(priority != null ? { priority } : {}),
        definition_state: "draft",
        decomposition_state: "abstract",
        ...(options?.definition ?? { acceptance_criteria: [] }),
      }, {
        actor_id: input.actor_id,
        actor_kind: input.actor_kind,
        idempotency_key: `${input.idempotency_key}::identity`,
      });
      const hung = ports.events.intent.recordArtifacts({
        project_id: result.goal.project_id,
        goal_id: result.goal.goal_id,
        actor_id: input.actor_id,
        actor_kind: input.actor_kind,
        source_kind: input.source_kind,
        outcome,
        requirements: input.requirements,
      });
      if (hangRequirements) notifyHung(result.goal.project_id, result.goal.goal_id, hung);
      const relation_ids: string[] = [];
      const parentGoalId = input.parent_goal_id?.trim();
      if (parentGoalId) {
        relation_ids.push(ports.commands.addRelation(input.project_id, {
          from_goal_id: result.goal.goal_id,
          to_goal_id: parentGoalId,
          type: "part_of",
          state: "active",
        }, {
          actor_id: input.actor_id,
          idempotency_key: `${input.idempotency_key}::parent`,
        }).relation_id);
      }
      for (const dependencyGoalId of uniqueIds(input.dependency_goal_ids)) {
        relation_ids.push(ports.commands.addRelation(input.project_id, {
          from_goal_id: result.goal.goal_id,
          to_goal_id: dependencyGoalId,
          type: "depends_on",
          state: "active",
        }, {
          actor_id: input.actor_id,
          idempotency_key: `${input.idempotency_key}::dep::${dependencyGoalId}`,
        }).relation_id);
      }
      const created: CreateGoalIntentResult = {
        goal: {
          goal_id: result.goal.goal_id,
          project_id: result.goal.project_id,
          title: result.goal.title,
          outcome: result.goal.outcome,
        },
        replayed: false,
        observed_event_cursor: ports.events.readObservedEventCursor(result.goal.project_id),
        recorded: true,
        completion_effect: false,
        relation_ids,
      };
      ports.events.intent.remember(
        input.project_id, input.actor_id, input.idempotency_key, hash, created, new Date().toISOString(),
      );
      return created;
    });
  },
    adoptOwner(input: Parameters<GoalEventStateApi["adoptOwner"]>[0]): void {
    ports.events.state.adoptOwner(input);
  },
    readWorkStatus(projectId: string, goalId: string): GoalEventStateView["work_status"] {
    return ports.events.state.readWorkStatus(projectId, goalId);
  },
    readState(projectId: string, goalId: string): GoalEventStateView {
    const goal = requireGoal(projectId, goalId);
    const config = ports.events.readConfig(projectId, goalId);
    const requirements = ports.events.readRequirementLinks(projectId, goalId);
    const work = ports.events.state.readWorkState(projectId, goalId);
    const latest = ports.events.listLatestReports(projectId, goalId, { limit: STATE_REPORT_LIMIT });
    const latestReports = latest.reports.map(reportSummary);
    return {
      project_id: projectId,
      goal_id: goal.goal_id,
      intent: {
        title: goal.title,
        why: goal.why,
        business_logic: goal.business_logic,
        source_kind: ports.events.readIntentSourceKind(projectId, goalId),
      },
      config,
      requirements,
      acceptance_subject: goalAcceptanceSubject(goal.goal_id),
      latest_reports: latestReports,
      observed_event_cursor: latest.observed_event_cursor,
      goal_event_cursor: ports.events.listLatestTimeline(projectId, goalId, { limit: 1 }).items[0]?.journal_seq ?? 0,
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
  },
    listGoals(query: GoalEventDirectoryQuery): GoalEventDirectoryPage {
    const limit = query.limit ?? 20;
    const workStatus = query.work_status;
    if (workStatus != null && !goalEventWorkStatuses.includes(workStatus)) {
      throw new ActionError("goals.goal_list.invalid_status", "Unsupported goal work status", { text_key: "goals.error.status-invalid" });
    }
    let cursor = query.after_cursor === undefined ? null : parseDirectoryCursor(query.after_cursor);
    const items: GoalEventDirectoryItem[] = [];
    let observed = 0;
    for (;;) {
      const rows = ports.query.directoryWindow(query.project_id, cursor, limit + 1);
      for (const row of rows) {
        if (workStatus && self.readWorkStatus(query.project_id, row.goal_id) !== workStatus) continue;
        if (items.length === limit) {
          const last = items[items.length - 1]!;
          return { goals: items, next_cursor: last.updated_at + "|" + last.goal_id, observed_event_cursor: observed };
        }
        const state = self.readState(query.project_id, row.goal_id);
        if (!items.length) observed = state.observed_event_cursor;
        items.push(directoryItem(row, state));
      }
      if (rows.length <= limit) return { goals: items, next_cursor: null,
        observed_event_cursor: items.length ? observed : ports.events.readObservedEventCursor(query.project_id) };
      cursor = rows[rows.length - 1]!;
    }
  },
    directoryItems(projectId: string): GoalEventDirectoryItem[] {
    const items: GoalEventDirectoryItem[] = [];
    let cursor: string | undefined;
    do {
      const page = self.listGoals({ project_id: projectId, limit: 100, ...(cursor ? { after_cursor: cursor } : {}) });
      items.push(...page.goals);
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    return items;
  },
    readDirectoryItem(projectId: string, goalId: string): GoalEventDirectoryItem | null {
    const id = goalId.trim();
    if (!id) return null;
    const goal = ports.query.getGoal(projectId, id);
    if (!goal || goal.trashed_at || goal.archived_at) return null;
    return directoryItem(goal, self.readState(projectId, goal.goal_id));
  },
    configure(input: ConfigureGoalEventsApplicationInput): ConfigureGoalEventsResult {
    return ports.events.configure(input);
  },
    report(input: ReportGoalEventsInput): ReportGoalEventsResult {
    const result = ports.events.report(input);
    const state = self.readState(input.project_id, input.goal_id);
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
  },
    listEvents(projectId: string, goalId: string, query?: GoalEventListQuery): GoalEventListPage {
    return ports.events.listEvents(projectId, goalId, query);
  },
    listLatestEvents(projectId: string, goalId: string, query?: GoalEventHistoryQuery): GoalEventHistoryPage {
    return ports.events.listLatestEvents(projectId, goalId, query);
  },
    listLatestTimeline(projectId: string, goalId: string, query?: GoalEventHistoryQuery): GoalEventTimelinePage {
    return ports.events.listLatestTimeline(projectId, goalId, query);
  },
    readEvent(projectId: string, goalId: string, eventId: string): GoalWorkEventRecord {
    return ports.events.readEvent(projectId, goalId, eventId);
  },
    isEventStateOwner(projectId: string, goalId: string): boolean {
    return ports.events.isEventStateOwner(projectId, goalId);
  },
    readProgressReceipt(projectId: string, goalId: string, actorId: string, key: string): GoalEventProgressResult | null {
    return ports.events.state.readProgressReceipt(projectId, goalId, actorId, key);
  },
    recordProgress(input: RecordGoalProgressSummaryInput): GoalEventProgressResult {
    return ports.events.state.recordProgress(input);
  },
    applyConcern(input: ApplyGoalConcernInput): GoalEventConcernResult {
    return ports.events.state.applyConcern(input);
  },
    requestDecision(input: RequestGoalDecisionInput): GoalEventDecisionRequestResult {
    return ports.events.state.requestDecision(input);
  },
    citeDecision(input: CiteGoalDecisionInput): GoalEventDecisionResult {
    return ports.events.state.citeDecision(input);
  },
    recordTrustedDecision(input: RecordGoalUserDecisionInput): GoalEventDecisionResult {
    const persist = ports.recordTrustedDecision;
    if (!persist) {
      throw new ActionError(
        "goals.event_decision.untrusted_actor",
        "Missing trusted decision recorder", { text_key: "common.error.invalid" },
      );
    }
    return ports.events.state.recordTrustedDecision(input, (normalized) => persist(normalized));
  },
    setAgreement(input: SetGoalEventAgreementInput): GoalEventAgreementResult {
    return ports.events.state.setAgreement(input);
  },
    submitClosure(input: SubmitGoalEventClosureInput): GoalEventClosureResult {
    return ports.events.state.submitClosure(input);
  },
    resumeWork(input: ResumeGoalEventWorkInput): GoalEventResumeResult {
    return ports.events.state.resumeWork(input);
  },
    recordNote(input: RecordGoalNoteInput) {
    return ports.events.state.recordNote(input);
  },
  };
  return self;
}
export type GoalEventApplication = ReturnType<typeof createGoalEventApplication>;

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

function uniqueIds(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

// Only the internal handoff from attach.create can carry this. A public goals.create request is always checked against its own words.
export const OBJECT_INTENT = Symbol("goal made from an object");
export type GoalObjectIntent = { subject: ActionSubject; name: string | null; title: string; excerpt: string };

function intentHash(input: CreateGoalIntentInput & { [OBJECT_INTENT]?: GoalObjectIntent }, definition?: IntentDefinition): string {
  const source = input[OBJECT_INTENT];
  return sha256Json({
    project_id: input.project_id,
    ...(source ? { source } : { title: input.title, outcome: input.outcome ?? "", why: input.why ?? "" }),
    business_logic: input.business_logic ?? "",
    priority: input.priority ?? null,
    goal_id: input.goal_id ?? "",
    parent_goal_id: input.parent_goal_id ?? "",
    dependency_goal_ids: uniqueIds(input.dependency_goal_ids),
    definition,
    requirements: input.requirements ?? [],
    source_kind: input.source_kind ?? "web",
  });
}

function canRecord(goal: GoalRecord, owned: boolean): boolean {
  return owned && !goal.trashed_at && !goal.archived_at;
}


export function nextHint(state: GoalEventStateView): string {
  return goalRecordHint({ work_status: state.work_status, can_record: state.can_record,
    has_pending_decision: state.pending_decisions.length > 0,
    has_blocking_concern: state.concerns.some((item) => item.status === "open" && item.blocks_closure) });
}

export function goalRecordHint(state: Pick<GoalEventStateView, "work_status" | "can_record"> & {
  has_pending_decision: boolean; has_blocking_concern: boolean;
}): string {
  if (state.work_status === "completed") return tryUiText("goals.hint.completed-reopen") ?? "Completed. Choose “Continue this goal” to resume.";
  if (state.work_status === "cancelled") return tryUiText("goals.hint.cancelled-no-reopen") ?? "Canceled. Regular records won’t reopen it.";
  if (!state.can_record) return tryUiText("goals.hint.cannot-record") ?? "You can’t add records to this goal.";
  if (state.has_pending_decision) return tryUiText("goals.hint.pending-decision") ?? "Awaiting your decision. You can still add records.";
  if (state.has_blocking_concern) {
    return tryUiText("goals.hint.blocked-closure") ?? "Open issues remain. You can still add records.";
  }
  return tryUiText("goals.hint.recordable") ?? "Ready to record";
}

function directoryItem(goal: Pick<GoalRecord, "goal_id" | "title" | "updated_at">, state: GoalEventStateView): GoalEventDirectoryItem {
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
    throw new ActionError("goals.goal_list.invalid_cursor", "Invalid goal list cursor", { text_key: "common.error.invalid" });
  }
  return { updated_at, goal_id };
}

/** A Goal's requirements and acceptance on the platform: one subject per Goal, provided by Goals (contract-design §10.3). */
export function goalAcceptanceSubject(goalId: string): GoalEventStateView["acceptance_subject"] {
  return { provider_id: GOALS_PLUGIN_ID, subject: { kind: "goal", id: goalId } };
}
