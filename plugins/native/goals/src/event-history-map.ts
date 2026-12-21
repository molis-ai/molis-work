import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalEventAcknowledgementReference, GoalEventConfigurationPayload, GoalEventHeading, GoalEventSystemPayload, GoalEventUnmetReason, GoalWorkEventRecord, GoalEventTimelineItem, GoalEventTimelinePage, GoalHistoryLane, BoardSnapshot } from "./contract/goals.js";
import type { GoalDocumentHistoryQuery } from "./action-schema.js";
import type { GoalsDecisionEvent } from "./decision-ui.js";
import { goalRelationLabel } from "./relation-ui.js";
import { historyStatusLabel, historyTypeLabel, isHistoryType } from "./event-history-keys.js";

/**
 * What a Goal record is called (plugins-10). A record keeps as its `title` only its author's own heading (a report's title, a note, an
 * acknowledgement); a record Goals writes about an operation keeps none and is named by a heading code (and the one piece of its author's
 * words it quotes), read from its own fields here and put into words only when shown, in the reader's language.
 */
export function systemEventHeading(storedTitle: string, payload: GoalEventSystemPayload): GoalEventHeading | null {
  if (storedTitle) return null;
  switch (payload.operation) {
    case "progress_summary": return { code: "progress_summary" };
    case "decision_requested": return { code: "decision_requested", words: payload.question };
    case "decision_cited": return { code: "decision_cited" };
    case "user_decision": return { code: "user_decision" };
    case "closure_submitted":
      if (payload.kind === "cancel") return { code: "goal_cancelled" };
      return { code: payload.completion_applied ? "goal_completed" : "completion_not_applied" };
    case "completion_reopened": return { code: payload.cause === "decision_rejected" ? "completion_invalidated" : "completion_resumed" };
    case "work_resumed": return { code: "work_resumed" };
    case "intent_created": return { code: "intent_created" };
    case "agreement_set": return { code: "agreement_set" };
    case "concern_opened": return { code: "concern_opened", words: payload.title };
    case "concern_resolved": return { code: "concern_resolved" };
    case "concern_accepted": return { code: "concern_accepted" };
    case "concern_overturned": return { code: "concern_overturned" };
    case "event_owner_continued": return { code: "event_owner_continued" };
    case "observation_note":
    case "input_acknowledged": return null;
  }
}

/** A configuration record: the one type it added, by that type's name, or the configuration as a whole. */
export function configurationEventHeading(storedTitle: string, payload: Pick<GoalEventConfigurationPayload, "types">): GoalEventHeading | null {
  if (storedTitle) return null;
  const only = payload.types.length === 1 ? payload.types[0] : undefined;
  return only ? { code: "record_type_added", words: only.name } : { code: "config_updated" };
}

/** The heading a stored record has, read from its kind and fields; a report's is always its author's title. */
export function workEventHeading(event: GoalWorkEventRecord): GoalEventHeading | null {
  if (event.kind === "system") return systemEventHeading(event.title, event.payload);
  if (event.kind === "configuration") return configurationEventHeading(event.title, event.payload);
  return null;
}

/** A heading in the reader's language; each code's words are chosen here, never built from the code. */
export function headingText(heading: GoalEventHeading): string {
  const words = heading.words ?? "";
  switch (heading.code) {
    case "progress_summary": return uiText.text("goals.event-title.progress-summary");
    case "decision_requested": return uiText.text("goals.event-title.decision-requested", { question: words });
    case "decision_cited": return uiText.text("goals.event-title.decision-cited");
    case "user_decision": return uiText.text("goals.event-title.user-decision");
    case "goal_cancelled": return uiText.text("goals.event-title.goal-cancelled");
    case "goal_completed": return uiText.text("goals.event-title.goal-completed");
    case "completion_not_applied": return uiText.text("goals.event-title.completion-not-applied");
    case "completion_resumed": return uiText.text("goals.event-title.completion-resumed");
    case "completion_invalidated": return uiText.text("goals.event-title.completion-invalidated");
    case "work_resumed": return uiText.text("goals.event-title.work-resumed");
    case "intent_created": return uiText.text("goals.event-title.intent-created");
    case "agreement_set": return uiText.text("goals.event-title.agreement-set");
    case "concern_opened": return uiText.text("goals.event-title.concern-opened", { title: words });
    case "concern_resolved": return uiText.text("goals.event-title.concern-resolved");
    case "concern_accepted": return uiText.text("goals.event-title.concern-accepted");
    case "concern_overturned": return uiText.text("goals.event-title.concern-overturned");
    case "event_owner_continued": return uiText.text("goals.event-title.event-owner-continued");
    case "record_type_added": return uiText.text("goals.event-title.record-type-added", { name: words });
    case "config_updated": return uiText.text("goals.event-title.config-updated");
  }
}

/** What a record is called on the page: its author's heading, else its heading code in the reader's language. */
export function shownTitle(title: string, heading: GoalEventHeading | null | undefined): string {
  return title || (heading ? headingText(heading) : "");
}

/** Why a completed Goal was opened again: the person's own words when they gave some, else what the cause says. */
export function reopenReasonText(payload: Extract<GoalEventSystemPayload, { operation: "completion_reopened" }>): string {
  if (payload.reason) return payload.reason;
  return payload.cause === "decision_rejected" ? uiText.text("goals.event-reason.decision-rejected") : "";
}

/**
 * The record an acknowledgement answers. Its `title` was copied from that record when the acknowledgement was written: the author's own
 * heading, or for a configuration record the one type it added; a record Goals wrote about an operation is named from the operation.
 */
export function acknowledgementReferenceTitle(reference: GoalEventAcknowledgementReference): string {
  if (reference.operation === null) return headingText(reference.title ? { code: "record_type_added", words: reference.title } : { code: "config_updated" });
  if (reference.title) return reference.title;
  if (reference.operation === "user_decision") return headingText({ code: "user_decision" });
  if (reference.operation === "agreement_set") return headingText({ code: "agreement_set" });
  return "";
}

/** Why a completion did not take effect, in the reader's language: each code's sentence around the author words it quotes (plugins-10). */
export function unmetReasonText(reason: GoalEventUnmetReason): string {
  const words = reason.words ?? "";
  switch (reason.code) {
    case "goals.event_closure.missing_agreement":
      return uiText.text("goals.unmet.missing-agreement", { parts: listArg((reason.missing ?? []).map((part) => part === "outcome"
        ? uiText.text("goals.unmet.part.outcome") : uiText.text("goals.unmet.part.requirement"))) });
    case "goals.event_closure.missing_result": return uiText.text("goals.unmet.missing-result");
    case "goals.event_closure.requirement_rejected": return uiText.text("goals.unmet.requirement-rejected", { statement: words });
    case "goals.event_closure.human_decision_required": return uiText.text("goals.unmet.human-decision-required", { statement: words });
    case "goals.event_closure.requirement_unsupported": return uiText.text("goals.unmet.requirement-unsupported", { statement: words });
    case "goals.event_closure.blocking_concern": return uiText.text("goals.unmet.blocking-concern", { title: words });
    case "goals.event_closure.open_dependency": return uiText.text("goals.unmet.open-dependency", { title: words });
    case "goals.event_closure.human_approval_required": return uiText.text("goals.unmet.human-approval-required");
    case "goals.event_closure.pending_decision": return uiText.text("goals.unmet.pending-decision", { question: words });
    case "goals.event_closure.denied_action": return uiText.text("goals.unmet.denied-action");
    default: return uiText.text("goals.unmet.other");
  }
}

const NEW_WORK_JOURNAL_PREFIXES = ["goal.event_config.", "goal.work_event.", "goal.event_state."] as const;

/** Event work, or the Goals journal's own records (creation, relations). */
type GoalHistorySource = "event_work" | "journal";

export interface GoalHistoryIndexItem {
  item_id: string;
  source: GoalHistorySource;
  original_id: string;
  event_id: string | null;
  journal_seq: number;
  received_at: string;
  title: string;
  type_label: string;
  title_from_type?: boolean;
  type_key?: string;
  lane: GoalHistoryLane;
  actor_id: string;
  actor_kind: "user" | "runtime" | null;
  status_label: string | null;
  status_key?: string | null;
  relation?: { type: string; label: string; from_id: string; from_title: string; to_id: string; to_title: string; removed: boolean };
}

export interface GoalHistoryTimelinePage {
  items: GoalHistoryIndexItem[];
  next_cursor: string | null;
  observed_event_cursor: number;
}

export type { GoalDocumentHistoryQuery } from "./action-schema.js";

export function isNewWorkJournalType(type: string): boolean {
  return NEW_WORK_JOURNAL_PREFIXES.some((prefix) => type.startsWith(prefix));
}

function mapWorkTimelineItems(items: readonly GoalEventTimelineItem[]): GoalHistoryIndexItem[] {
  return items.map(indexItemFromTimeline);
}

export function indexItemFromTimeline(item: GoalEventTimelineItem): GoalHistoryIndexItem {
  const typeKey = workTypeKey(item);
  return {
    item_id: item.event_id,
    source: "event_work",
    original_id: item.event_id,
    event_id: item.event_id,
    journal_seq: item.journal_seq,
    received_at: item.received_at,
    // A record Goals wrote is named here, in the reader's language, from its heading code (plugins-10).
    title: shownTitle(item.title, item.heading),
    type_label: workTypeLabel(item),
    ...(typeKey ? { type_key: typeKey } : {}),
    lane: item.lane ?? workLane(item),
    actor_id: item.actor_id,
    actor_kind: item.actor_kind,
    status_label: null,
    status_key: null,
  };
}

function workTypeKey(item: GoalEventTimelineItem): string | undefined {
  if (item.kind === "report") return item.type_name ? undefined : "report";
  if (item.kind === "configuration") return "configuration";
  const op = item.system_operation ?? "";
  return op.includes(".") || !isHistoryType(op) ? "system" : op;
}

function workLane(item: Pick<GoalEventTimelineItem, "kind" | "semantic_family" | "system_operation">): GoalHistoryLane {
  if (item.kind === "report") {
    return item.semantic_family === "delivery" || item.semantic_family === "verification" ? "result" : "other";
  }
  const operation = item.system_operation ?? "";
  if (operation === "user_decision" || operation === "decision_requested" || operation === "decision_cited"
    || operation === "agreement_set" || operation === "closure_submitted") return "decision";
  if (operation.startsWith("concern_")) return "problem";
  return "other";
}

/** What sort of record it is, in the reader's language: a report by its type's own name, every other by Goals' words (plugins-10). */
function workTypeLabel(item: GoalEventTimelineItem): string {
  if (item.kind === "report") return item.type_name || historyTypeLabel("report", uiText.text);
  if (item.kind === "configuration") return historyTypeLabel("configuration", uiText.text);
  const operation = item.system_operation ?? "";
  return historyTypeLabel(isHistoryType(operation) ? operation : "system", uiText.text);
}

export function mapJournalHistoryItems(
  events: readonly GoalsDecisionEvent[],
  workEventIds: ReadonlySet<string>,
  snapshot?: Pick<BoardSnapshot, "goals" | "relations">,
): GoalHistoryIndexItem[] {
  return events.flatMap((event) => {
    if (isNewWorkJournalType(event.type) || workEventIds.has(event.event_id)) return [];
    const record = event.type.startsWith("relation.") ? snapshot?.relations.find(row => row.relation_id === event.object_id) : undefined;
    const payload = event.payload as Record<string, unknown> | null;
    const from = record?.from_goal_id ?? (typeof payload?.from_goal_id === "string" ? payload.from_goal_id : "");
    const to = record?.to_goal_id ?? (typeof payload?.to_goal_id === "string" ? payload.to_goal_id : "");
    const type = record?.type ?? (typeof payload?.type === "string" ? payload.type : "");
    const relation = event.type.startsWith("relation.") && from && to ? {
      type, label: goalRelationLabel(type, "out") ?? type,
      from_id: from, from_title: snapshot?.goals.find(goal => goal.goal_id === from)?.title ?? from,
      to_id: to, to_title: snapshot?.goals.find(goal => goal.goal_id === to)?.title ?? to,
      removed: event.type === "relation.deactivated",
    } : undefined;
    const typeKey = event.type.includes(".") && isHistoryType(event.type) ? event.type : "record";
    const typeLabel = historyTypeLabel(typeKey, uiText.text);
    const statusKey = relation ? (relation.removed ? "removed" : "created") : null;
    return [{
      item_id: `journal:${event.event_id}`,
      source: "journal" as const,
      original_id: event.event_id,
      event_id: null,
      journal_seq: event.seq,
      received_at: event.at,
      // A reason is someone's own words; a journal record Goals wrote has none and is named by its type (plugins-10).
      title: relation ? `${relation.from_title} → ${relation.label} → ${relation.to_title}` : event.reason?.trim() || typeLabel,
      title_from_type: !relation && !event.reason?.trim(),
      type_label: typeLabel,
      type_key: typeKey,
      lane: "other" as const,
      actor_id: event.actor_id,
      actor_kind: null,
      status_label: historyStatusLabel(statusKey, uiText.text) ?? null,
      status_key: statusKey,
      ...(relation ? { relation } : {}),
    }];
  });
}

export function relatedHistoryObjectIds(snapshot: BoardSnapshot, goalId: string): Set<string> {
  const ids = new Set<string>([goalId]);
  for (const relation of snapshot.relations) {
    if (relation.from_goal_id === goalId || relation.to_goal_id === goalId) ids.add(relation.relation_id);
  }
  return ids;
}

export function mergeGoalHistoryItems(input: {
  work: GoalEventTimelinePage | { items: readonly GoalEventTimelineItem[]; observed_event_cursor: number };
  journal: readonly GoalHistoryIndexItem[];
}): GoalHistoryIndexItem[] {
  const workItems = mapWorkTimelineItems(input.work.items);
  const workIds = new Set(workItems.map((item) => item.original_id));
  const seen = new Set(workItems.map((item) => item.item_id));
  const items = [...workItems];
  for (const item of input.journal) {
    if (workIds.has(item.original_id) || seen.has(item.item_id)) continue;
    seen.add(item.item_id);
    items.push(item);
  }
  return items.sort(compareHistoryItems);
}

export function pageHistoryItems(
  items: readonly GoalHistoryIndexItem[],
  query: GoalDocumentHistoryQuery,
  observedEventCursor: number,
  defaultLimit = 40,
): GoalHistoryTimelinePage {
  const limit = query.limit ?? defaultLimit;
  const bounded = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : defaultLimit;
  let start = 0;
  if (query.before_cursor) {
    const index = items.findIndex((item) => item.item_id === query.before_cursor);
    start = index >= 0 ? index + 1 : items.length;
  }
  const page = items.slice(start, start + bounded);
  return {
    items: page,
    next_cursor: start + page.length < items.length ? page[page.length - 1]?.item_id ?? null : null,
    observed_event_cursor: observedEventCursor,
  };
}

export function compareHistoryItems(left: GoalHistoryIndexItem, right: GoalHistoryIndexItem): number {
  const time = right.received_at.localeCompare(left.received_at);
  if (time) return time;
  if (right.journal_seq !== left.journal_seq) return right.journal_seq - left.journal_seq;
  return right.item_id.localeCompare(left.item_id);
}

export function mixedPageIsStable(
  pageLast: GoalHistoryIndexItem | undefined,
  oldestFetchedWork: GoalHistoryIndexItem | undefined,
): boolean {
  if (!pageLast || !oldestFetchedWork) return false;
  return compareHistoryItems(pageLast, oldestFetchedWork) <= 0;
}
