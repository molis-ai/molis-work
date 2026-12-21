const TIMELINE_PAGE = 40;
import type { AcceptanceSubject } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { GoalAcceptanceReading } from "./contract/goals.js";
import { t as uiText, format, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalEventStateView, GoalEventTimelineItem, GoalEventTypeDefinition, GoalRecord, GoalRelationRecord, BoardSnapshot } from "./contract/goals.js";
import type { GoalsDocumentUiPrimitives, GoalsDocumentContext, GoalsDocumentItem } from "./document-ui.js";
import { workEventHeading, unmetReasonText } from "./event-history-map.js";
import { workStateLabel } from "./goal-state-copy.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import type { GoalsDecisionEvent } from "./decision-ui.js";
import { compareHistoryItems, indexItemFromTimeline, mapJournalHistoryItems, mergeGoalHistoryItems, mixedPageIsStable, relatedHistoryObjectIds, type GoalDocumentHistoryQuery, type GoalHistoryIndexItem, type GoalHistoryTimelinePage } from "./event-history-map.js";
import type { GoalDisplayStatus, GoalPresentationState } from "./tree-ui.js";
import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { GoalCollectionStateRow } from "./module/presentation-read.js";
import { renderProgressSource, formatEventTime } from "./event-history-body.js";
import { createEventDocumentForms } from "./event-forms.js";
import { historyStatusLabel, historyTypeLabel, isHistoryType } from "./event-history-keys.js";
import { goalRelationLabel } from "./relation-ui.js";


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
      if (code && code !== "goals.event.not_found") throw error;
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
  const links = new Map(doc.state.requirements.map(link => [link.requirement_id, link]));
  if (doc.acceptance) {
    return doc.acceptance.requirements.map(requirement => ({ requirement_id: requirement.id, statement: requirement.statement,
      human_decision_required: requirement.requires_person, bound_type_ids: links.get(requirement.id)?.bound_type_ids ?? [],
      satisfied: requirement.satisfied, person: requirement.person }));
  }
  return doc.state.requirements.map(link => ({ requirement_id: link.requirement_id, statement: link.requirement_id, human_decision_required: false,
    bound_type_ids: link.bound_type_ids, satisfied: null, person: null }));
}

export function renderGoalEventDocument(
  item: GoalsDocumentItem,
  context: GoalsDocumentContext,
  selected: boolean,
  primitives: GoalsDocumentUiPrimitives,
): string {
  const { translate: readText, escapeHtml, icon, formatDate, renderVisibleGoalStatus } = primitives;
  const forms = createEventDocumentForms(primitives);
  const doc = context.eventDocument;
  const goal = item.goal;
  const goalId = escapeHtml(goal.goal_id);
  const owned = isEventStateOwner(item, doc);
  const state = doc?.state;
  const rows = goalRequirementRows(doc);
  const judgment = currentJudgment(state, doc?.acceptance ?? null, rows, readText);
  const stale = state?.progress_summary?.stale
    ? `<span class="overview-timestamp">${uiText("goals.event-document-ui.summary-has-not-caught-up-latest-updates")}</span>`
    : state?.progress_summary
      ? `<span class="overview-timestamp">${formatDate(state.progress_summary.recorded_at)}</span>`
      : "";
  // The Goal's own actions, in the detail bar's 「···」 (the page moves this menu there): its record templates, its work frame, and archiving
  // or moving it to the trash.
  const moreActions = `<details class="goal-more" data-goal-more><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("goals.event-document-ui.more-goal-actions")}" title="${uiText("goals.event-document-ui.more-goal-actions")}">${icon("more")}</summary><div class="mw-menu goal-more-menu">
    <div class="mw-menu__group">
    <button class="mw-menu__item" type="button" data-event-reader="planning">${icon("tune")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.record-templates")}</span></button>
    ${goal.archived_at || goal.trashed_at ? "" : `<button class="mw-menu__item" type="button" data-goal-open-frame="${goalId}">${icon("target")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.open-work-frame")}</span></button>`}
    ${goal.archived_at
      ? `<button class="mw-menu__item" type="button" data-goal-archive="false" data-goal-id="${goalId}">${icon("refresh")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.restore")}</span></button>`
      : `<button class="mw-menu__item" type="button" data-goal-archive="true" data-goal-id="${goalId}">${icon("archive")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.archive-goal")}</span></button>`}
    </div>
    ${goal.archived_at ? "" : `<div class="mw-menu__group"><button class="mw-menu__item mw-menu__item--danger" type="button" data-open-goal-trash data-goal-id="${goalId}" data-goal-title="${escapeHtml(goal.title)}">${icon("trash")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.move-trash")}</span></button></div>`}
  </div></details>`;
  const recordMenu = owned ? `<details class="timeline-compose" data-record-menu><summary class="mw-btn mw-btn--secondary">${icon("plus")}<span>${uiText("goals.event-document-ui.add-entry")}</span></summary><div class="timeline-compose-options">
    <button type="button" data-event-form-open="note"><strong>${uiText("goals.event-document-ui.note")}</strong><small>${uiText("goals.event-document-ui.save-thoughts-facts-without-messaging-ai")}</small></button>
    <button type="button" data-event-form-open="progress"><strong>${uiText("goals.event-document-ui.progress-update")}</strong><small>${uiText("goals.event-document-ui.update-where-things-stand-what-comes-next")}</small></button>
    <button type="button" data-event-form-open="concern"><strong>${uiText("goals.event-document-ui.issues-risks")}</strong><small>${uiText("goals.event-document-ui.log-resolve-issues-affecting-completion")}</small></button>
  </div></details>` : "";
  const timeline = renderTimeline(doc?.timeline.items ?? [], readText, escapeHtml, state);
  const created = goal.created_at ? `<span class="goal-doc-created">${uiText("goals.event-document-ui.created-on", { date: format.date(goal.created_at, "month-day") })}</span>` : "";
  const parent = context.parent
    ? `<p class="goal-doc-crumb">${uiText("goals.event-document-ui.part-of")}<a href="#" data-goal-open="${escapeHtml(context.parent.goal_id)}">${escapeHtml(context.parent.title)}</a>${icon("chevron-right")}</p>`
    : "";
  const children = context.children ?? [];
  const childList = children.length
    ? `<section class="goal-doc-section goal-doc-children" aria-labelledby="goal-children-${goalId}"><header><h2 id="goal-children-${goalId}">${uiText("goals.event-document-ui.child-goals")}</h2><small>${children.some((child) => child.done)
      ? uiText("goals.event-document-ui.child-count-done", { count: children.length, done: children.filter((child) => child.done).length })
      : children.length}</small></header><ul>${children.map((child) => `<li><a href="#" class="goal-doc-child" data-goal-open="${escapeHtml(child.goal_id)}"${child.done ? " data-dimmed" : ""}><span>${escapeHtml(child.title)}</span>${child.status_html}</a></li>`).join("")}</ul></section>`
    : "";
  const materials = (item.input_bindings ?? []).filter((binding) => binding.state !== "inactive" && binding.source_type === "plugin_object").length + (item.artifact_inputs?.length ?? 0);
  const fact = (attrs: string, label: string, value: string) => `<button type="button" class="goal-info-requirements" ${attrs}><span>${label}</span><span>${value}</span>${icon("chevron-right")}</button>`;
  return `<article class="goal-event-document" data-goal-view="${goalId}" data-goal-event-document data-event-work="${doc?.state.owner ? "true" : "false"}" data-agreement-version="${state?.agreement.version ?? 0}" data-observed-cursor="${state?.observed_event_cursor ?? 0}" data-goal-event-cursor="${state?.goal_event_cursor ?? 0}"${selected ? "" : " hidden"}>
    <aside class="goal-workspace-hero" aria-label="${uiText("goals.event-document-ui.goal-info")}">
      <details class="goal-info-popover" data-goal-info open>
        <summary><span class="goal-info-label">${uiText("goals.event-document-ui.goal-info")}</span><span class="goal-info-collapsed-title">${escapeHtml(goal.title)}</span>${renderVisibleGoalStatus(item)}${icon("chevron-down")}</summary>
        <div class="goal-info-body">
          ${parent}
          <header class="goal-doc-head">
            <h1 id="goal-title-${goalId}">${escapeHtml(goal.title)}</h1>
            <p class="goal-doc-line">${renderVisibleGoalStatus(item)}${created}</p>
            ${recordMenu ? `<div class="goal-doc-acts">${recordMenu}</div>` : ""}
          </header>
          <p class="goal-info-outcome">${escapeHtml((state?.agreement.outcome || goal.outcome) || uiText.text("goals.event-document-ui.intended-result-has-not-been-explained-yet"))}</p>
          <div class="goal-info-status" data-current-summary><p class="goal-current-fact">${escapeHtml(judgment.lead)}</p>${judgment.action ? `<button type="button" class="mw-btn mw-btn--link" ${judgment.form && owned ? `data-event-form-open="${judgment.form}"` : `data-event-reader="${judgment.reader || "requirements"}"`}>${escapeHtml(judgment.action)}${icon("chevron-right")}</button>` : ""}${state?.progress_summary?.summary && state.progress_summary.summary !== judgment.lead ? `<p class="goal-progress-fact">${escapeHtml(state.progress_summary.summary)}</p>` : ""}${stale}${renderProgressSource(state?.progress_summary?.source, escapeHtml)}${state?.progress_summary?.next_step ? `<p>${uiText("goals.event-document-ui.next", { step: state.progress_summary.next_step })}</p>` : ""}</div>
          ${owned && (doc?.transfer.kind === "resume_cancelled" || doc?.transfer.kind === "reopen_event_completed") ? `<button type="button" class="mw-btn mw-btn--primary goal-doc-resume" data-event-form-open="resume">${uiText("goals.event-document-ui.continue-goal")}</button>` : ""}
          <div class="goal-doc-facts">
          ${fact("data-event-reader=\"requirements\" data-goal-requirement-progress", uiText("goals.event-document-ui.completion-requirement"), doc?.acceptance && rows.length ? uiText("goals.event-document-ui.done-total-satisfied", { done: rows.filter((requirement) => requirement.satisfied).length, total: rows.length }) : rows.length ? uiText("goals.event-document-ui.count", { count: rows.length }) : uiText("goals.event-document-ui.not-defined"))}
          ${fact("data-event-reader=\"description\" data-goal-materials-entry", uiText("goals.event-document-ui.inputs"), materials ? uiText("goals.event-document-ui.count", { count: materials }) : uiText("goals.event-document-ui.create-link"))}
          ${item.artifact_outputs ? fact("data-event-reader=\"requirements\" data-goal-deliverables-entry", uiText("goals.event-document-ui.deliverable"), uiText("goals.event-document-ui.count", { count: item.artifact_outputs })) : ""}
          ${state?.pending_decisions.length ? fact("data-event-form-open=\"decision\" data-goal-attention-entry", uiText("goals.event-document-ui.decisions"), uiText("goals.event-document-ui.count-awaiting-decision", { count: state.pending_decisions.length })) : ""}
          ${fact("data-event-reader=\"description\" data-goal-requirements-entry", uiText("goals.event-document-ui.goal-requirements"), "")}
          </div>
          <div class="goal-doc-more" hidden>${moreActions}</div>
        </div>
      </details>
    </aside>
    ${context.decisionHtml ? `<section class="goal-pending-proposals" data-goal-decision-panel aria-label="${uiText("goals.event-document-ui.proposals-waiting-decision")}">${context.decisionHtml}</section>` : ""}
    ${childList}
    <div class="goal-layout" data-goal-layout>
      <section class="timeline-pane" aria-labelledby="stream-title-${goalId}">
        <div class="stream-toolbar"><h2 id="stream-title-${goalId}">${uiText("goals.event-document-ui.timeline")} <span data-event-count>${doc?.timeline.items.length ?? 0}</span></h2></div>
        <nav data-event-timeline data-pending-decision-events="${escapeHtml(JSON.stringify(state?.pending_decisions.map((request) => request.event_id) ?? []))}" aria-label="${uiText("goals.event-document-ui.choose-events-time")}">${timeline}</nav>
        <div class="timeline-footer">${uiText("goals.event-document-ui.newest-first")} <button type="button" class="mw-btn mw-btn--link" data-load-more-timeline${doc?.timeline.next_cursor == null ? " hidden" : ""} data-next-cursor="${doc?.timeline.next_cursor ?? ""}">${uiText("goals.event-document-ui.view-earlier-records")}</button><span>${uiText("goals.event-document-ui.switch-events")}</span></div>
      </section>
      <section class="detail-pane" aria-label="${uiText("goals.event-document-ui.selected-event-content")}">
        <div class="detail-toolbar"><button type="button" class="mw-btn mw-btn--link" data-event-back>${uiText("goals.event-document-ui.back-workspace")}</button>
          <button type="button" class="mw-btn mw-btn--link mobile-back" data-action="timeline">${uiText("goals.event-document-ui.back-timeline")}</button>
          <span data-detail-location>${uiText("goals.event-document-ui.event-content")}</span>
          <div class="event-paging">
            <button type="button" class="mw-btn mw-btn--link" data-previous-event aria-label="${uiText("goals.event-document-ui.previous-event")}">${uiText("goals.event-document-ui.previous")}</button>
            <button type="button" class="mw-btn mw-btn--link" data-next-event aria-label="${uiText("goals.event-document-ui.next-event")}">${uiText("goals.event-document-ui.next-2")}</button>
          </div>
        </div>
        <div class="event-sheet" data-event-sheet tabindex="-1" hidden></div>
        <section class="reader" data-event-reader-root hidden>
          <header class="reader-header"><button type="button" class="mw-btn mw-btn--link" data-event-back>${icon("chevron-left")}${uiText("goals.event-document-ui.back-goal")}</button><h2 data-reader-title></h2></header>
          <div class="reader-content" data-reader-content>
            ${doc ? forms.renderPlanning(doc, owned) : ""}
            ${renderDescription(doc, item, context, escapeHtml)}
            ${renderRequirements(doc, item, context, readText, escapeHtml, owned)}
          </div>
        </section>
        ${owned && doc ? forms.renderTypeForm() : ""}
        ${owned && doc ? forms.renderTypeEditForms(doc) : ""}
        ${owned && doc ? doc.types.map((type) => forms.renderReportForm(doc, type)).join("") : ""}
        ${owned && state ? forms.renderAgreementForm(state) : ""}
        ${owned && state ? forms.renderProgressForm(state) : ""}
        ${owned && state ? forms.renderConcernForm(state, rows) : ""}
        ${owned && state ? forms.renderDecisionForm(state, rows) : ""}
        ${owned && state ? forms.renderClosureForm(state) : ""}
        ${owned && doc ? forms.renderResumeForm(doc) : ""}
        ${owned ? forms.renderNoteForm(doc) : ""}
        <p class="event-conflict" data-event-conflict hidden></p>
      </section>
    </div>
  </article>`;
}

function currentJudgment(state: GoalEventStateView | undefined, acceptance: GoalAcceptanceSummary | null, rows: readonly GoalRequirementRow[],
  _L: GoalsDocumentUiPrimitives["translate"]): { lead: string; action?: string; form?: string; reader?: string } {
  if (!state) return { lead: uiText.text("goals.event-document-ui.reading-current-facts") };
  if (!state.owner) return { lead: uiText.text("goals.event-document-ui.read-original-description-requirements-history-view-read-only") };
  const review = uiText.text("goals.event-document-ui.view-completion-requirements");
  // A completed Goal stays completed when its requirements later stop being met; the person decides whether to reopen it (§10.9 question 6).
  if (state.work_status === "completed" && acceptance?.changed_after_completion) {
    return { lead: uiText.text("goals.event-document-ui.requirements-changed-after-completion"), action: review, reader: "requirements" };
  }
  if (state.work_status === "completed") return { lead: state.closure?.result || state.agreement.outcome || uiText.text("goals.event-document-ui.completion-conclusion-already-exists") };
  if (state.work_status === "cancelled") return { lead: uiText.text("goals.event-document-ui.cancelled-ordinary-records-will-not-restore-automatically") };
  const pending = state.pending_decisions[0];
  if (pending) return { lead: pending.question, action: uiText.text("goals.event-document-ui.make-decision"), form: "decision" };
  const concern = state.concerns.find((item) => item.status === "open" && item.blocks_closure);
  if (concern) return { lead: uiText.text("goals.event-document-ui.resolve-text", { text: concern.title }), action: uiText.text("goals.event-document-ui.review-issues-risks"), form: "concern" };
  const unmet = state.closure && !state.closure.completion_applied ? state.closure.unmet_reasons[0] : null;
  if (unmet) return { lead: unmetReasonText(unmet), action: review, reader: "requirements" };
  // What stands for each requirement is the platform's; the person accepts or returns it on the platform's own card.
  const returned = rows.find((item) => item.person === "returned");
  if (returned) return { lead: uiText.text("goals.event-document-ui.did-not-accept-text", { text: returned.statement }), action: review, reader: "requirements" };
  const human = rows.find((item) => item.person === "pending" && item.satisfied === false);
  if (human) return { lead: uiText.text("goals.event-document-ui.awaiting-review-text", { text: human.statement }), action: review, reader: "requirements" };
  const requirement = rows.find((item) => item.satisfied === false);
  if (requirement) return { lead: uiText.text("goals.event-document-ui.still-complete-text", { text: requirement.statement }), action: review, reader: "requirements" };
  if (!rows.length) return { lead: uiText.text("goals.event-document-ui.completion-requirements-have-not-been-defined-yet"), action: uiText.text("goals.event-document-ui.add-completion-requirement"), reader: "requirements" };
  return { lead: state.progress_summary?.summary || uiText.text("goals.event-document-ui.requirements-satisfied-completion-still-needs-confirmation"), action: review, reader: "requirements" };
}

function renderTimeline(items: readonly GoalHistoryIndexItem[], _L: GoalsDocumentUiPrimitives["translate"], escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"], state?: GoalEventStateView): string {
  if (!items.length) return `<p class="no-results">${uiText("goals.event-document-ui.no-timeline-points-yet-they-appear-after-intent")}</p>`;
  const groups = new Map<string, GoalHistoryIndexItem[]>();
  for (const item of items) {
    const day = formatEventTime(item.received_at).slice(0, 10) || uiText.text("goals.event-document-ui.no-date");
    groups.set(day, [...(groups.get(day) ?? []), item]);
  }
  return [...groups.entries()].map(([day, rows]) => `<div class="day-label">${escapeHtml(day)}</div>${rows.map((item) => {
    const current = false;
    const kind = item.lane && item.lane !== "other" ? item.lane : "";
    const time = formatClock(item.received_at);
    const isDecisionRequest = item.type_key === "decision_requested";
    const pending = isDecisionRequest ? state?.pending_decisions.find((request) => request.event_id === item.event_id) : undefined;
    const typeKey = item.type_key;
    const hasTypeKey = isHistoryType(typeKey);
    const typeLabel = hasTypeKey ? historyTypeLabel(typeKey, uiText.text) : item.type_label;
    const title = item.relation
      ? `${item.relation.from_title} → ${goalRelationLabel(item.relation.type, "out") ?? item.relation.label} → ${item.relation.to_title}`
      : (item.title_from_type && hasTypeKey ? typeLabel : item.title);
    const statusLabel = isDecisionRequest && state
      ? pending ? uiText.text("goals.event-document-ui.needs-decision") : uiText.text("goals.event-document-ui.handled")
      : historyStatusLabel(item.status_key, uiText.text) ?? item.status_label;
    return `<button type="button" class="timeline-entry${kind ? ` is-${kind}` : ""}" data-timeline-item="${escapeHtml(item.item_id)}" data-event-id="${escapeHtml(item.event_id ?? "")}" data-source="${escapeHtml(item.source)}" data-original-id="${escapeHtml(item.original_id)}" data-lane="${escapeHtml(item.lane)}" aria-current="${current ? "true" : "false"}" aria-expanded="${current ? "true" : "false"}">
      <time datetime="${escapeHtml(item.received_at)}">${escapeHtml(time)}</time>
      <span class="timeline-dot" aria-hidden="true"><span class="timeline-mark">${item.relation ? "↗" : kind === "result" ? "✓" : kind === "decision" ? "◇" : kind === "problem" ? "!" : "·"}</span></span>
      <span class="timeline-copy"><strong>${escapeHtml(title)}</strong><small><b class="timeline-type">${escapeHtml(typeLabel)}</b> <span class="timeline-actor">${escapeHtml(item.actor_id)}</span></small>${statusLabel ? `<em class="history-state">${escapeHtml(statusLabel)}</em>` : ""}</span>
    </button>`;
  }).join("")}`).join("");
}

function isEventStateOwner(item: GoalsDocumentItem, doc: GoalEventDocumentView | null | undefined): boolean {
  return Boolean(doc?.state.owner) || item.event_work === true;
}

function originalDefinitionLine(
  label: string,
  values: readonly string[] | undefined,
): string {
  return `<p>${uiText(label)}${uiText.text("common.punctuation.label-separator")}${format.list(values ?? []) || uiText("goals.event-document-ui.not-filled")}</p>`;
}

function renderDescription(
  doc: GoalEventDocumentView | null | undefined,
  item: GoalsDocumentItem,
  context: GoalsDocumentContext,
  escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"],
): string {
  const d = doc?.description;
  return `<div class="event-reader-panel" id="goal-description-${escapeHtml(item.goal.goal_id)}" data-event-panel="description" hidden>
    <h3>${uiText("goals.event-document-ui.what-get")}</h3><p>${escapeHtml(d?.outcome || item.goal.outcome || uiText.text("goals.event-document-ui.not-filled"))}</p>
    <h3>${uiText("goals.event-document-ui.why")}</h3><p>${escapeHtml(d?.why || item.goal.why || uiText.text("goals.event-document-ui.not-filled"))}</p>
    <h3>${uiText("goals.event-document-ui.how-will-work")}</h3><p>${escapeHtml(d?.business_logic || item.goal.business_logic || uiText.text("goals.event-document-ui.not-filled"))}</p>
    <h3>${uiText("goals.event-document-ui.effective-decisions")}</h3>${doc?.state.current_decisions.length
      ? `<ul>${doc.state.current_decisions.map((decision) => `<li>${escapeHtml(decision.conclusion)} · ${escapeHtml(decision.actor_id)}</li>`).join("")}</ul>`
      : `<p>${uiText("goals.event-document-ui.there-no-currently-effective-user-decision")}</p>`}
    <h3>${uiText("goals.event-document-ui.scope")}</h3>
    ${originalDefinitionLine("goals.event-document-ui.scope-2", d?.in_scope ?? item.goal.in_scope)}
    ${originalDefinitionLine("goals.event-document-ui.out-scope", d?.out_of_scope ?? item.goal.out_of_scope)}
    ${originalDefinitionLine("goals.event-document-ui.constraints", d?.constraints ?? item.goal.constraints)}
    ${originalDefinitionLine("goals.event-document-ui.required-inputs", d?.required_inputs ?? item.goal.required_inputs)}
    ${originalDefinitionLine("goals.event-document-ui.promised-outputs", d?.promised_outputs ?? item.goal.promised_outputs)}
    ${context.coverageHtml}
    ${context.relatedWorkHtml}
  </div>`;
}

function formatOriginalCriterionTarget(
  target: Record<string, unknown> | null | undefined,
  _L: GoalsDocumentUiPrimitives["translate"],
): string {
  if (target == null) return uiText.text("goals.event-document-ui.no-target-value");
  const keys = Object.keys(target);
  if (keys.length === 1 && "value" in target) return String(target.value ?? "");
  if (keys.length === 2 && "value" in target && typeof target.unit === "string" && target.unit.trim()) {
    return `${String(target.value ?? "")} ${target.unit}`;
  }
  return JSON.stringify(target);
}

function renderOriginalCriteria(
  criteria: GoalsDocumentItem["goal"]["acceptance_criteria"],
  readText: GoalsDocumentUiPrimitives["translate"],
  escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"],
): string {
  if (!criteria.length) return "";
  return `<details class="original-goal-criteria"><summary>${uiText("goals.event-document-ui.original-goal-standard")}</summary>
    <p>${uiText("goals.event-document-ui.keeps-goals-saved-original-acceptance-criteria-current-results")}</p>
    <ul>${criteria.map((criterion) => `<li><strong>${escapeHtml(criterion.statement)}</strong><small>${uiText("goals.event-document-ui.pass-when", { condition: criterion.pass_condition || "" })}</small><p>${uiText("goals.event-document-ui.criterion-id", { id: criterion.criterion_id })}</p><p>${uiText("goals.event-document-ui.decision-method", { method: criterion.decision_method })}</p><p>${uiText("goals.event-document-ui.target", { target: formatOriginalCriterionTarget(criterion.target, readText) })}</p><p>${uiText("goals.event-document-ui.required-evidence", { evidence: criterion.required_evidence.length ? listArg(criterion.required_evidence) : uiText.text("goals.event-document-ui.not-specified") })}</p></li>`).join("")}</ul>
  </details>`;
}

function renderRequirements(
  doc: GoalEventDocumentView | null | undefined,
  item: GoalsDocumentItem,
  context: GoalsDocumentContext,
  readText: GoalsDocumentUiPrimitives["translate"],
  escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"],
  owned = false,
): string {
  const rows = goalRequirementRows(doc);
  const acceptance = doc?.acceptance ?? null;
  const original = item.goal.acceptance_criteria ?? [];
  // The page shows what stands and says what changed; accepting, returning and adding a requirement are the platform's column.
  const hints = [
    acceptance?.changed_after_completion ? uiText.text("goals.event-document-ui.requirements-changed-after-completion") : "",
    acceptance?.outcome_changed_after_acceptance ? uiText.text("goals.event-document-ui.outcome-changed-after-acceptance") : "",
    acceptance?.unhung.length ? uiText.text("goals.event-document-ui.requirements-not-hung", { count: acceptance.unhung.length }) : "",
    !acceptance && rows.length ? uiText.text("goals.event-document-ui.requirements-not-read") : "",
  ].filter(Boolean).map((hint) => `<p class="form-note" data-acceptance-hint>${escapeHtml(hint)}</p>`).join("");
  const standing = (row: GoalRequirementRow) => row.satisfied === null ? ""
    : row.satisfied ? uiText.text("goals.event-document-ui.currently-satisfied")
      : row.person === "returned" ? uiText.text("goals.event-document-ui.requirement-returned")
        : row.person === "pending" ? uiText.text("goals.event-document-ui.needs-user-acceptance")
          : uiText.text("goals.event-document-ui.not-yet-satisfied");
  const subject = doc ? escapeHtml(JSON.stringify(doc.state.acceptance_subject)) : "";
  return `<div class="event-reader-panel" id="goal-requirements-${escapeHtml(item.goal.goal_id)}" data-event-panel="requirements" hidden>
    <h3>${uiText("goals.event-document-ui.current-completion-requirements")}</h3>
    ${hints}
    ${rows.length ? `<ul>${rows.map((requirement) => {
      const boundType = owned ? escapeHtml(requirement.bound_type_ids[0] ?? "") : "";
      const words = standing(requirement);
      return `<li>${boundType ? `<button type="button" class="mw-btn mw-btn--link" data-locate-event="" data-bound-type="${boundType}">${escapeHtml(requirement.statement)}</button>` : `<span>${escapeHtml(requirement.statement)}</span>`}${words ? `<small>${escapeHtml(words)}</small>` : ""}</li>`;
    }).join("")}</ul>` : `<p>${uiText("goals.event-document-ui.there-no-completion-requirements-yet")}</p>`}
    <div class="event-actions">${doc ? `<button type="button" class="mw-btn mw-btn--secondary" data-acceptance-review="${subject}">${uiText("goals.event-document-ui.review-requirements")}</button>` : ""}${owned ? `<button type="button" class="mw-btn mw-btn--secondary" data-event-form-open="agreement">${uiText("goals.event-document-ui.change-current-agreement")}</button><button type="button" class="mw-btn mw-btn--secondary" data-event-form-open="decision">${uiText("goals.event-document-ui.record-decision")}</button><button type="button" class="mw-btn mw-btn--primary" data-event-form-open="closure">${uiText("goals.event-document-ui.check-close")}</button>` : ""}</div>
    ${renderOriginalCriteria(original, readText, escapeHtml)}
    ${context.artifactHtml}
  </div>`;
}

function formatClock(value: string): string {
  if (!value) return "--:--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(11, 16) || "--:--";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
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
