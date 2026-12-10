import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  GoalEventAcknowledgementReference, GoalEventConfigurationPayload, GoalEventHeading, GoalEventSystemPayload, GoalEventUnmetReason, GoalWorkEventRecord,
} from "./contract/goals.js";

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
      return uiText.text("goals.unmet.missing-agreement", { parts: (reason.missing ?? []).map((part) => part === "outcome"
        ? uiText.text("goals.unmet.part.outcome") : uiText.text("goals.unmet.part.requirement")).join(uiText.text("common.list.separator")) });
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
