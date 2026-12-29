import type { AcceptanceSubject, AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { BoardSnapshot, GoalAcceptanceReading, GoalEventStateView, GoalEventTimelineItem, GoalEventTypeDefinition, GoalRecord, GoalRelationRecord } from "./contract/goals.js";
import { compareHistoryItems, indexItemFromTimeline, mapJournalHistoryItems, mergeGoalHistoryItems, mixedPageIsStable, relatedHistoryObjectIds, workEventHeading, type GoalDocumentHistoryQuery, type GoalHistoryIndexItem, type GoalHistoryTimelinePage } from "./event-history-map.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import { workStateLabel } from "./goal-state-copy.js";
import type { GoalCollectionStateRow } from "./module/presentation-read.js";
import type { GoalDisplayStatus, GoalPresentationState, GoalsDecisionEvent } from "./view-models.js";

const TIMELINE_PAGE = 40;

/** What the timeline needs besides the payload: who wrote the record (its meta line already shows it) and who wrote the record answered. */
export interface GoalEventDocumentView {
  state: GoalEventStateView;
  timeline: GoalHistoryTimelinePage;
  description: {
    title: string;
    outcome: string;
    why: string;
    business_logic: string;
    in_scope: string[];
    out_of_scope: string[];
    constraints: string[];
    required_inputs: string[];
    promised_outputs: string[];
  };
  relations: GoalRelationRecord[];
  transfer: {
    available: boolean;
    kind: "resume_cancelled" | "reopen_event_completed" | null;
  };
  types: GoalEventTypeDefinition[];
  /** The Goal's requirements as the platform has them; null when they could not be read for this page. */
  acceptance: GoalAcceptanceSummary | null;
}

export type GoalEventDocumentPorts = Pick<
  GoalEventApplication,
  "readState" | "listLatestTimeline" | "isEventStateOwner" | "readEvent"
>;

export function listGoalDocumentHistory(input: {
  projectId: string;
  goalId: string;
  ports: GoalEventDocumentPorts;
  snapshot: BoardSnapshot;
  events?: readonly GoalsDecisionEvent[];
  query?: GoalDocumentHistoryQuery;
}): GoalHistoryTimelinePage {
  const query = input.query ?? {};
  const limit = Number.isInteger(query.limit) && (query.limit ?? 0) > 0
    ? Math.min(query.limit!, 100)
    : TIMELINE_PAGE;
  const related = relatedHistoryObjectIds(input.snapshot, input.goalId);
  const journal = (input.events ?? []).filter((event) => related.has(event.object_id));
  let cursorItem: GoalHistoryIndexItem | null = null;
  if (query.before_cursor) {
    cursorItem = findHistoryIndexItem(input, query.before_cursor);
    if (!cursorItem) {
      return {
        items: [],
        next_cursor: null,
        observed_event_cursor: input.ports.listLatestTimeline(input.projectId, input.goalId, { limit: 1 }).observed_event_cursor,
      };
    }
  }
  let workBefore: number | undefined = cursorItem?.source === "event_work" ? cursorItem.journal_seq : undefined;
  const workItems: GoalEventTimelineItem[] = [];
  let observed = 0;
  for (;;) {
    const result = input.ports.listLatestTimeline(input.projectId, input.goalId, { before_cursor: workBefore, limit: 100 });
    observed = result.observed_event_cursor;
    workItems.push(...result.items);
    const workIds = new Set(workItems.map((item) => item.event_id));
    if (cursorItem?.event_id) workIds.add(cursorItem.event_id);
    let merged = mergeGoalHistoryItems({
      work: { items: workItems, observed_event_cursor: observed },
      journal: mapJournalHistoryItems(journal, workIds, input.snapshot),
    });
    if (cursorItem) merged = merged.filter((item) => compareHistoryItems(item, cursorItem) > 0);
    const pageItems = merged.slice(0, limit);
    const workExhausted = result.next_cursor == null;
    const oldestWork = workItems.length ? indexItemFromTimeline(workItems[workItems.length - 1]!) : undefined;
    const pageLast = pageItems[pageItems.length - 1];
    const stable = workExhausted || mixedPageIsStable(pageLast, oldestWork);
    if (!workExhausted && (pageItems.length < limit || !stable)) {
      workBefore = result.next_cursor ?? undefined;
      continue;
    }
    const hasMore = merged.length > pageItems.length || (!workExhausted && pageItems.length === limit);
    return {
      items: pageItems,
      next_cursor: hasMore && pageLast ? pageLast.item_id : null,
      observed_event_cursor: observed,
    };
  }
}

export function findHistoryIndexItem(
  input: Parameters<typeof listGoalDocumentHistory>[0],
  itemId: string,
): GoalHistoryIndexItem | null {
  const snapshot = input.snapshot;
  const goalId = input.goalId;
  const related = relatedHistoryObjectIds(snapshot, goalId);
  const journal = (input.events ?? []).filter((event) => related.has(event.object_id));
  const journalId = itemId.startsWith("journal:") ? itemId.slice("journal:".length) : null;
  if (!journalId) {
    try {
      const event = input.ports.readEvent(input.projectId, goalId, itemId);
      return indexItemFromTimeline({
        event_id: event.event_id,
        journal_seq: event.journal_seq,
        received_at: event.received_at,
        title: event.title,
        heading: workEventHeading(event),
        kind: event.kind,
        type_id: event.kind === "report" ? event.type?.type_id ?? null : null,
        type_name: event.kind === "report" ? event.type?.name ?? null : null,
        semantic_family: event.kind === "report" ? event.type?.semantic_family ?? null : null,
        system_operation: event.kind === "system" ? event.payload.operation : null,
        actor_id: event.actor_id,
        actor_kind: event.actor_kind,
      });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
      if (code !== "goals.event.not_found") throw error;
    }
  }
  const event = journal.find((row) => row.event_id === (journalId ?? itemId));
  return event ? mapJournalHistoryItems([event], new Set(), input.snapshot)[0] ?? null : null;
}

export function createGoalEventDocumentView(input: {
  projectId: string;
  goal: GoalRecord;
  ports: GoalEventDocumentPorts;
  snapshot: BoardSnapshot;
  relations: readonly GoalRelationRecord[];
  events?: readonly GoalsDecisionEvent[];
  /** What `acceptance.read@1` gave Goals for this Goal before the read window opened. */
  acceptance?: AcceptanceView | null;
}): GoalEventDocumentView {
  const state = input.ports.readState(input.projectId, input.goal.goal_id);
  const timeline = listGoalDocumentHistory({
    projectId: input.projectId,
    goalId: input.goal.goal_id,
    ports: input.ports,
    snapshot: input.snapshot,
    events: input.events,
  });
  const owned = state.owner != null;
  return {
    state,
    timeline,
    description: {
      title: input.goal.title,
      outcome: input.goal.outcome,
      why: input.goal.why,
      business_logic: input.goal.business_logic,
      in_scope: [...input.goal.in_scope],
      out_of_scope: [...input.goal.out_of_scope],
      constraints: [...input.goal.constraints],
      required_inputs: [...input.goal.required_inputs],
      promised_outputs: [...input.goal.promised_outputs],
    },
    relations: [...input.relations],
    transfer: transferFor(owned, state.work_status),
    types: state.config.types,
    acceptance: input.acceptance ? goalAcceptanceSummary(state, input.acceptance) : null,
  };
}

function transferFor(owned: boolean, workStatus: GoalEventStateView["work_status"]): GoalEventDocumentView["transfer"] {
  if (!owned) return { available: false, kind: null };
  if (workStatus === "cancelled") return { available: true, kind: "resume_cancelled" };
  if (workStatus === "completed") return { available: true, kind: "reopen_event_completed" };
  return { available: false, kind: null };
}

type EventDirectorySummary = {
  event_work: boolean;
  status: GoalPresentationState;
  display_status: GoalDisplayStatus;
  status_label: string;
  main_action_label: string;
  action_summary: string;
};

export const goalWithoutEvents = { status: "execution_pending", display_status: "continue" } as const;

function buildEventDirectoryPresentation(input: {
  hasOwner: boolean;
  workStatus: GoalEventStateView["work_status"];
  closureResult: string | null;
  agreementOutcome: string;
  pendingDecisionQuestion: string | null;
  blockingConcernTitle: string | null;
  nextStep: string | null;
  hasReportOrProgress: boolean;
  progressSummary: string | null;
}): EventDirectorySummary | null {
  if (!input.hasOwner) return null;
  if (input.workStatus === "completed") {
    return {
      event_work: true,
      status: "satisfied",
      display_status: "completed",
      status_label: workStateLabel("satisfied"),
      main_action_label: uiText.text("goals.event-document-model.continue-explicitly"),
      action_summary: input.closureResult || input.agreementOutcome || uiText.text("goals.event-document-model.a-completion-result-is-recorded-to-start"),
    };
  }
  if (input.workStatus === "cancelled") {
    return {
      event_work: true,
      status: "invalidated",
      display_status: "cancelled",
      status_label: workStateLabel("invalidated"),
      main_action_label: uiText.text("goals.event-document-model.continue-explicitly"),
      action_summary: uiText.text("goals.event-document-model.continue-a-cancelled-goal-explicitly-adding-a"),
    };
  }
  if (input.pendingDecisionQuestion !== null) {
    return {
      event_work: true,
      status: "waiting_for_human",
      display_status: "waiting_user",
      status_label: workStateLabel("waiting_for_human"),
      main_action_label: uiText.text("goals.event-document-model.make-a-decision"),
      action_summary: input.pendingDecisionQuestion,
    };
  }
  if (input.blockingConcernTitle !== null) {
    return {
      event_work: true,
      status: "execution_blocked",
      display_status: "blocked",
      status_label: workStateLabel("execution_blocked"),
      main_action_label: uiText.text("goals.event-document-model.handle-issue"),
      action_summary: input.blockingConcernTitle,
    };
  }
  const next = input.nextStep?.trim();
  if (next) {
    return {
      event_work: true,
      status: "executing",
      display_status: "in_progress",
      status_label: workStateLabel("executing"),
      main_action_label: uiText.text("goals.event-document-model.record-progress"),
      action_summary: next,
    };
  }
  return {
    event_work: true,
    status: "execution_pending",
    display_status: "continue",
    status_label: workStateLabel("execution_pending"),
    main_action_label: input.hasReportOrProgress ? uiText.text("goals.event-document-model.continue-work") : uiText.text("goals.event-document-model.start-work"),
    action_summary: input.progressSummary || uiText.text("goals.event-document-model.add-a-record-to-start-work"),
  };
}

export function eventDirectoryPresentation(state: GoalEventStateView, _goal?: Pick<GoalRecord, "fulfillment_state">): EventDirectorySummary | null {
  const blocking = state.concerns.find((item) => item.status === "open" && item.blocks_closure);
  return buildEventDirectoryPresentation({
    hasOwner: Boolean(state.owner),
    workStatus: state.work_status,
    closureResult: state.closure?.result ?? null,
    agreementOutcome: state.agreement.outcome,
    pendingDecisionQuestion: state.pending_decisions[0]?.question ?? null,
    blockingConcernTitle: blocking?.title ?? null,
    nextStep: state.progress_summary?.next_step ?? null,
    hasReportOrProgress: Boolean(state.latest_reports.length || state.progress_summary),
    progressSummary: state.progress_summary?.summary ?? null,
  });
}

export function eventDirectoryPresentationFromBatch(row: GoalCollectionStateRow, goal: Pick<GoalRecord, "outcome">): EventDirectorySummary | null {
  return buildEventDirectoryPresentation({
    hasOwner: row.has_owner,
    workStatus: row.work_status,
    closureResult: row.latest_closure_result,
    agreementOutcome: row.agreement_outcome?.trim() || goal.outcome.trim(),
    pendingDecisionQuestion: row.pending_decision_question,
    blockingConcernTitle: row.blocking_concern_title,
    nextStep: row.progress_next_step,
    hasReportOrProgress: row.has_report || row.has_progress,
    progressSummary: row.progress_summary,
  });
}

/** One requirement as the Goal page lists it: the platform's words and state, with the types Goals bound to it. */
export interface GoalRequirementRow {
  requirement_id: string;
  statement: string;
  human_decision_required: boolean;
  bound_type_ids: string[];
  /** Null when the platform's view could not be read for this page. */
  satisfied: boolean | null;
  person: GoalAcceptanceSummary["requirements"][number]["person"] | null;
}

/** The Goal's requirements in the platform's order; where its view could not be read, the ids Goals hung, without words. */
export function goalRequirementRows(doc: Pick<GoalEventDocumentView, "state" | "acceptance"> | null | undefined): GoalRequirementRow[] {
  if (!doc) return [];
  if (doc.acceptance) {
    // The configuration includes templates bound to requirements added directly on the platform too.
    const bindings = new Map<string, string[]>();
    for (const { requirement_id, type_id } of doc.state.config.requirement_bindings) {
      const types = bindings.get(requirement_id);
      if (types) types.push(type_id);
      else bindings.set(requirement_id, [type_id]);
    }
    return doc.acceptance.requirements.map(requirement => ({ requirement_id: requirement.id, statement: requirement.statement,
      human_decision_required: requirement.requires_person, bound_type_ids: bindings.get(requirement.id) ?? [],
      satisfied: requirement.satisfied, person: requirement.person }));
  }
  return doc.state.requirements.map(link => ({ requirement_id: link.requirement_id, statement: link.requirement_id, human_decision_required: false,
    bound_type_ids: link.bound_type_ids, satisfied: null, person: null }));
}

export interface GoalAcceptanceSummary extends GoalAcceptanceReading {
  subject: AcceptanceSubject;
  counts: AcceptanceView["counts"];
  /** Requirements Goals hung on this Goal that the platform does not list: hanging them failed or was cut short (「要求未挂上」). */
  unhung: string[];
  /** The outcome was replaced after the person last accepted a requirement; the requirements were left as they were (§10.9 question 3). */
  outcome_changed_after_acceptance: boolean;
  /** The Goal is completed, and not every requirement is met any more; it stays completed until the person reopens it (§10.9 question 6). */
  changed_after_completion: boolean;
}

/** What a Goals command stands on: the round, whether everything is met, and each requirement's words and state. */
export function goalAcceptanceSummary(state: GoalEventStateView, view: AcceptanceView): GoalAcceptanceSummary {
  const listed = new Set(view.requirements.map(requirement => requirement.id));
  const accepted = view.requirements.flatMap(requirement => requirement.decision?.decision === "accepted" ? [requirement.decision.decided_at] : [])
    .sort().at(-1);
  return {
    ...acceptanceReading(view),
    subject: view.subject,
    counts: view.counts,
    unhung: state.requirements.map(link => link.requirement_id).filter(id => !listed.has(id)),
    outcome_changed_after_acceptance: accepted !== undefined && state.agreement.version > 1 && state.agreement.updated_at !== null
      && state.agreement.updated_at > accepted,
    changed_after_completion: state.work_status === "completed" && view.requirements.length > 0 && !view.complete,
  };
}

export function acceptanceReading(view: AcceptanceView): GoalAcceptanceReading {
  return {
    round: view.round,
    complete: view.complete,
    requirements: view.requirements.map(({ id, statement, requires_person, person, satisfied }) => ({ id, statement, requires_person, person, satisfied })),
  };
}
