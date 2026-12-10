import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalEventAcknowledgementBy, GoalEventAcknowledgementCategory, GoalEventAcknowledgementTreatment, GoalEventSystemPayload } from "./contract/goals.js";
import { RUNTIME_DISPLAY_NAMES } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { GoalsDocumentUiPrimitives } from "./document-ui-model.js";
import { acknowledgementReferenceTitle } from "./event-title.js";

type Acknowledgement = Extract<GoalEventSystemPayload, { operation: "input_acknowledged" }>;
type Translate = GoalsDocumentUiPrimitives["translate"];

/** What the timeline needs besides the payload: who wrote the record (its meta line already shows it) and who wrote the record answered. */
export interface AcknowledgementContext { actorId: string; acknowledgedActorKind: "user" | "runtime" | null }

const SESSION_ID_SHOWN = 8;

/** Goals' own words for how a session says it will handle a record: the vocabulary is Goals' (`goalEventAcknowledgementTreatments`). */
const TREATMENT_WORDS: Record<GoalEventAcknowledgementTreatment, string> = {
  "apply-now": "goals.event-acknowledgement-body.treatment.apply-now",
  "later-step": "goals.event-acknowledgement-body.treatment.later-step",
  "new-task": "goals.event-acknowledgement-body.treatment.new-task",
  "needs-clarification": "goals.event-acknowledgement-body.treatment.needs-clarification",
  "not-adopted": "goals.event-acknowledgement-body.treatment.not-adopted",
  answered: "goals.event-acknowledgement-body.treatment.answered",
  noted: "goals.event-acknowledgement-body.treatment.noted",
  merged: "goals.event-acknowledgement-body.treatment.merged",
};

/**
 * One acknowledgement record on the Goal timeline: who read what, at which cursor, how it says it will be handled, and what it wrote.
 * It is the session's own word, so the card says so; 「你的」 appears only when the person wrote the record answered.
 */
export function renderAcknowledgementBody(
  heading: string,
  payload: Acknowledgement,
  context: AcknowledgementContext,
  readText: Translate,
  escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"],
): string {
  const sentence = uiText.text("goals.event-acknowledgement-body.who-read-what-title-cursor-cursor", {
    who: whoRead(payload.by, context.actorId, readText),
    cursor: String(payload.read_cursor),
    what: whatRead(payload.reference.category, context.acknowledgedActorKind === "user", readText),
    title: acknowledgementReferenceTitle(payload.reference),
  });
  const treatment = uiText.text("goals.event-acknowledgement-body.how-will-be-handled-treatment", {
    treatment: uiText.text(TREATMENT_WORDS[payload.treatment]),
  });
  return `${heading}<p>${escapeHtml(sentence)}</p><p>${escapeHtml(treatment)}</p><p>${escapeHtml(payload.note)}</p>`
    + `<p class="form-note">${uiText("goals.event-acknowledgement-body.what-ai-says-itself-molis-has-not-checked")}</p>`
    + `<p><button type="button" class="mw-btn mw-btn--link" data-locate-event="${escapeHtml(payload.reference.event_id)}">${uiText("goals.event-acknowledgement-body.locate-record-answers")}</button></p></article>`;
}

function whatRead(category: GoalEventAcknowledgementCategory, mine: boolean, _L: Translate): string {
  if (category === "note") return mine ? uiText.text("goals.event-acknowledgement-body.note") : uiText.text("goals.event-acknowledgement-body.note-2");
  if (category === "requirement") return mine ? uiText.text("goals.event-acknowledgement-body.requirement") : uiText.text("goals.event-acknowledgement-body.requirement-2");
  return mine ? uiText.text("goals.event-acknowledgement-body.decision") : uiText.text("goals.event-acknowledgement-body.decision-2");
}

function whoRead(by: GoalEventAcknowledgementBy, actorId: string, _readText: Translate): string {
  const session = by.session_id ? by.session_id.slice(0, SESSION_ID_SHOWN) : "";
  if (by.channel === "assistant") return session ? uiText.text("goals.event-acknowledgement-body.assistant-session-session", { session }) : uiText.text("goals.event-acknowledgement-body.assistant");
  if (by.channel === "agent") return uiText.text("goals.event-acknowledgement-body.agent-actor", { actor: actorId });
  const runtime = by.runtime_id === null ? uiText.text("goals.event-acknowledgement-body.external-ai") : runtimeName(by.runtime_id);
  return session ? uiText.text("goals.event-acknowledgement-body.runtime-session-session", { runtime, session }) : uiText.text("goals.event-acknowledgement-body.runtime-session", { runtime });
}

function runtimeName(runtimeId: string): string {
  return Object.hasOwn(RUNTIME_DISPLAY_NAMES, runtimeId) ? RUNTIME_DISPLAY_NAMES[runtimeId as keyof typeof RUNTIME_DISPLAY_NAMES] : runtimeId;
}
