import type { GoalEventAcknowledgementBy, GoalEventAcknowledgementCategory, GoalEventAcknowledgementTreatment } from "./contract/goals.js";
import { acknowledgementReferenceTitle } from "./event-history-map.js";
type Acknowledgement = Extract<GoalEventSystemPayload, { operation: "input_acknowledged" }>;
type Translate = GoalsDocumentUiPrimitives["translate"];
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { format, listArg, escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalProgressArtifactSource, GoalEventScope, GoalEventSystemPayload, GoalWorkEventRecord } from "./contract/goals.js";
import type { GoalHistoryReadResult } from "./stage-action.js";
import type { GoalsDecisionEvent } from "./decision-ui.js";
import type { GoalsDocumentUiPrimitives } from "./document-ui.js";
import { reopenReasonText, shownTitle, unmetReasonText, workEventHeading } from "./event-history-map.js";
import type { GoalHistoryIndexItem } from "./event-history-map.js";
import { goalRelationLabel } from "./relation-ui.js";
import { historyTypeLabel, isHistoryType } from "./event-history-keys.js";

export function renderProgressSource(source: GoalProgressArtifactSource | undefined, escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"]): string {
  if (!source) return "";
  const tabTitle = source.title.length <= UI_ITEM_TITLE_LIMIT ? source.title : uiText.text("common.artifact.deliverable");
  return `<p>${escapeHtml(source.title)}</p><p><button type="button" class="mw-btn mw-btn--secondary" aria-label="${uiText("common.punctuation.label-value", { label: uiText.text("goals.event-history-body.open-fixed-artifact"), value: source.title })}" data-workbench-item-plugin="${escapeHtml(source.origin.plugin_id)}" data-workbench-item-id="${escapeHtml(source.origin.item_id)}" data-workbench-item-title="${escapeHtml(tabTitle)}">${uiText("goals.event-history-body.open-fixed-artifact")}</button></p>`;
}

type JournalDetail = Pick<GoalsDecisionEvent, "actor_id" | "at" | "object_id" | "reason" | "type" | "payload">;
interface GoalHistoryBodyLookups {
  workEvent?: GoalWorkEventRecord | null;
  journal?: JournalDetail | null;
  requirementNames?: Readonly<Record<string, string>>;
  /** Who wrote the record an acknowledgement answers, so the card can say 「你的」 only for the person's own. */
  acknowledgement?: Omit<AcknowledgementContext, "actorId">;
}

export function renderGoalHistory(detail: GoalHistoryReadResult): string {
  return renderHistoryItemBody(detail.item, {
    workEvent: detail.work_event, journal: detail.journal, requirementNames: detail.requirement_names,
    acknowledgement: { acknowledgedActorKind: detail.acknowledged_actor_kind, runtimeName: detail.acknowledgement_runtime_name },
  }, { translate: uiText.text, escapeHtml });
}

export function renderHistoryItemBody(
  item: GoalHistoryIndexItem,
  lookups: GoalHistoryBodyLookups,
  primitives: Pick<GoalsDocumentUiPrimitives, "translate" | "escapeHtml">,
): string {
  const { translate: readText, escapeHtml } = primitives;
  if (item.source === "event_work" && lookups.workEvent) return renderWorkEventBody(lookups.workEvent, readText, escapeHtml, lookups.requirementNames, lookups.acknowledgement);
  if (item.source === "journal" && lookups.journal) return renderJournal(lookups.journal, readText, escapeHtml, item.relation);
  const fallbackType = isHistoryType(item.type_key) ? historyTypeLabel(item.type_key, uiText.text) : item.type_label;
  return `<article class="event"><h2>${escapeHtml(item.title)}</h2><p class="event-meta">${escapeHtml(fallbackType)} · ${escapeHtml(item.actor_id)}</p><p>${uiText("goals.event-history-body.original-text-currently-unreadable-record-still-keeps-original")}</p></article>`;
}

export function renderWorkEventBody(
  event: GoalWorkEventRecord,
  readText: GoalsDocumentUiPrimitives["translate"],
  escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"],
  requirementNames: Readonly<Record<string, string>> = {},
  acknowledgement: Omit<AcknowledgementContext, "actorId"> = { acknowledgedActorKind: null, runtimeName: null },
): string {
  const typeName = event.kind === "report"
    ? (event.type?.name || uiText.text("goals.event-history-body.work-record"))
    : event.kind === "configuration"
      ? uiText.text("goals.event-history-body.config")
      : (isHistoryType(event.payload.operation) ? historyTypeLabel(event.payload.operation, uiText.text) : uiText.text("goals.event-history-body.system-record"));
  const meta = `${typeName} · ${event.actor_id} · ${formatEventTime(event.received_at)}`;
  if (event.kind === "report") {
    const fields = (event.type?.fields ?? []).map((field) => {
      const value = event.payload[field.field_id];
      const text = value == null || String(value).trim() === "" ? uiText.text("goals.event-history-body.not-filled") : String(value);
      return `<p><strong>${escapeHtml(field.name)}</strong><br>${escapeHtml(text)}</p>`;
    }).join("");
    return `<article class="event"><h2>${escapeHtml(event.title)}</h2><p class="event-meta">${escapeHtml(meta)}</p>${fields}</article>`;
  }
  if (event.kind === "configuration") {
    const types = event.payload.types.map((type) => `<li>${escapeHtml(type.name)} v${type.version}<small> · ${escapeHtml(type.type_id)}</small></li>`).join("");
    return `<article class="event"><h2>${escapeHtml(shownTitle(event.title, workEventHeading(event)))}</h2><p class="event-meta">${escapeHtml(meta)}</p>
      <p>${uiText("goals.event-history-body.configuration-version")} ${event.payload.config_version}</p>
      ${types ? `<h3>${uiText("goals.event-history-body.register-type")}</h3><ul>${types}</ul>` : ""}
    </article>`;
  }
  return renderSystemPayload(shownTitle(event.title, workEventHeading(event)), meta, event.payload, readText, escapeHtml, requirementNames, { actorId: event.actor_id, ...acknowledgement });
}

function renderSystemPayload(
  title: string,
  meta: string,
  payload: GoalEventSystemPayload,
  readText: GoalsDocumentUiPrimitives["translate"],
  escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"],
  requirementNames: Readonly<Record<string, string>>,
  acknowledgement: AcknowledgementContext,
): string {
  const heading = `<article class="event"><h2>${escapeHtml(title)}</h2><p class="event-meta">${escapeHtml(meta)}</p>`;
  switch (payload.operation) {
    case "progress_summary":
      return `${heading}${renderProgressSource(payload.source, escapeHtml)}<p>${escapeHtml(payload.summary)}</p>${payload.next_step ? `<p>${uiText("goals.event-history-body.next", { step: payload.next_step })}</p>` : ""}${payload.next_actor ? `<p>${uiText("goals.event-history-body.who-will-do", { actor: payload.next_actor })}</p>` : ""}</article>`;
    case "concern_opened":
      return `${heading}<p>${escapeHtml(payload.statement)}</p>${renderScope(payload.scope, readText, escapeHtml, requirementNames)}${renderCited(payload.cited_subjects ?? [], escapeHtml)}${payload.blocks_closure ? `<p>${uiText("goals.event-history-body.blocks-completion")}</p>` : ""}</article>`;
    case "concern_resolved":
    case "concern_accepted":
    case "concern_overturned":
      return `${heading}${payload.reason ? `<p>${escapeHtml(payload.reason)}</p>` : ""}${payload.cited_decision_id ? `<p>${uiText("goals.event-history-body.referenced-decision", { id: payload.cited_decision_id })}</p>` : ""}${payload.supporting_event_ids.length ? `<p>${uiText("goals.event-history-body.based-event", { events: listArg(payload.supporting_event_ids) })}</p>` : ""}</article>`;
    case "decision_requested":
      return `${heading}<p>${escapeHtml(payload.question)}</p><ul>${payload.options.map((option) => `<li><strong>${escapeHtml(option.label)}</strong> · ${escapeHtml(option.impact)}</li>`).join("")}</ul>${renderScope(payload.scope, readText, escapeHtml, requirementNames)}</article>`;
    case "user_decision": {
      const effects = payload.effects.map((item) => effectLabel(item.kind, readText) + (item.action ? uiText.text("common.punctuation.in-parens", { value: item.action }) : ""));
      const option = payload.selected_option_id ? `<p>${uiText("goals.event-history-body.selected-option")} ${escapeHtml(payload.selected_option_id)}</p>` : "";
      return `${heading}<p>${escapeHtml(payload.conclusion)}</p>${option}<p>${uiText("goals.event-history-body.effect", { effects: listArg(effects) })}</p>${renderScope(payload.scope, readText, escapeHtml, requirementNames)}</article>`;
    }
    case "decision_cited":
      return `${heading}<p>${uiText("goals.event-history-body.referenced-decision", { id: payload.decision_id })}</p>${renderScope(payload.scope, readText, escapeHtml, requirementNames)}</article>`;
    case "agreement_set":
      return `${heading}<p>${escapeHtml(payload.outcome)}</p><p>${uiText("goals.event-history-body.agreement-version")} ${payload.version} · ${uiText("goals.event-history-body.configuration-version")} ${payload.config_version}</p></article>`;
    case "closure_submitted": {
      const unmet = payload.unmet_reasons.map((item) => `<li>${escapeHtml(unmetReasonText(item))}</li>`).join("");
      return `${heading}<p>${escapeHtml(payload.kind === "cancel" ? uiText.text("goals.event-history-body.cancel") : uiText.text("goals.event-history-body.done"))}${payload.result ? ` · ${escapeHtml(payload.result)}` : ""}</p>${payload.reason ? `<p>${escapeHtml(payload.reason)}</p>` : ""}${payload.completion_applied ? `<p>${uiText("goals.event-history-body.completion-effect")}</p>${unmet ? `<p>${uiText("goals.event-history-body.completed-with-open-items")}</p><ul>${unmet}</ul>` : ""}` : unmet ? `<p>${uiText("goals.event-history-body.close-out-did-not-take-effect")}</p><ul>${unmet}</ul>` : ""}</article>`;
    }
    case "completion_reopened": {
      const reason = reopenReasonText(payload);
      return `${heading}${reason ? `<p>${escapeHtml(reason)}</p>` : ""}</article>`;
    }
    case "work_resumed":
      return `${heading}${payload.reason ? `<p>${escapeHtml(payload.reason)}</p>` : ""}</article>`;
    case "event_owner_continued":
      return `${heading}<p>${payload.reopened ? uiText("goals.event-history-body.original-completion-facts-stay-new-round-work-starts") : uiText("goals.event-history-body.ordinary-new-writes-enter-event-service")}</p></article>`;
    case "observation_note":
      return `${heading}<p>${escapeHtml(payload.body)}</p></article>`;
    case "input_acknowledged":
      return renderAcknowledgementBody(heading, payload, acknowledgement, readText, escapeHtml);
    default:
      return `${heading}<p>${uiText("goals.event-history-body.system-record")}</p></article>`;
  }
}

function effectLabel(kind: string, _L: GoalsDocumentUiPrimitives["translate"]): string {
  if (kind === "accept_concerns") return uiText.text("goals.event-history-body.accept-concern");
  if (kind === "reject_concerns") return uiText.text("goals.event-history-body.reject-concern");
  if (kind === "authorize_action") return uiText.text("goals.event-history-body.authorize-action");
  if (kind === "deny_action") return uiText.text("goals.event-history-body.reject-action");
  if (kind === "authorize_agreement_change") return uiText.text("goals.event-history-body.authorize-agreement-change");
  return kind;
}

function renderScope(
  scope: GoalEventScope,
  _readText: GoalsDocumentUiPrimitives["translate"],
  escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"],
  requirementNames: Readonly<Record<string, string>> = {},
): string {
  const requirements = format.list(scope.requirement_ids.map((id) => requirementNames[id] || id));
  const events = scope.event_ids.map((id) => `<button type="button" class="mw-btn mw-btn--link" data-locate-event="${escapeHtml(id)}">${uiText("goals.event-history-body.related-event")}</button>`).join(" ");
  const parts = [
    requirements ? `${uiText.text("goals.event-history-body.requirement")} ${requirements}` : "",
    events ? `${uiText.text("goals.event-history-body.event")} ${events}` : "",
    scope.concern_ids.length ? `${uiText.text("goals.event-history-body.concern")} ${format.list(scope.concern_ids)}` : "",
    scope.action ? `${uiText.text("goals.event-history-body.action")} ${escapeHtml(scope.action)}` : "",
  ].filter(Boolean);
  return parts.length ? `<p>${uiText("goals.event-history-body.scope")}${uiText.text("common.punctuation.label-separator")}${parts.join(" · ")}</p>` : "";
}

function renderJournal(event: JournalDetail, _readText: GoalsDocumentUiPrimitives["translate"], escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"], relationInfo?: GoalHistoryIndexItem["relation"]): string {
  if (relationInfo) {
    const relation = relationInfo;
    const status = relation.removed ? uiText.text("goals.event-history-body.removed") : uiText.text("goals.event-history-body.established");
    const relationLabel = goalRelationLabel(relation.type, "out") ?? relation.label;
    return `<article class="event event-relation"><header><span class="history-state" data-tone="${relation.removed ? "muted" : "positive"}">${relation.removed ? "−" : "+"} ${status}</span><h2>${uiText("goals.event-history-body.goal-relationship-change")}</h2></header>
      <p class="event-meta">${escapeHtml(event.actor_id)} · ${escapeHtml(formatEventTime(event.at))}</p>
      <div class="history-relation-flow"><button type="button" data-select-goal="${escapeHtml(relation.from_id)}">${escapeHtml(relation.from_title)}</button><span class="history-relation-link">${escapeHtml(relationLabel)}<span aria-hidden="true">↓</span></span><button type="button" data-select-goal="${escapeHtml(relation.to_id)}">${escapeHtml(relation.to_title)}</button></div>
      ${relation.type === "depends_on" ? `<p class="form-note">${uiText("goals.event-history-body.goal-above-needs-goal-below-finish-before-can")}</p>` : ""}
      <h3>${uiText("goals.event-history-body.change-reason")}</h3><p>${escapeHtml(event.reason || uiText.text("goals.event-history-body.no-reason-given"))}</p>
      <details class="form-disclosure"><summary>${uiText("goals.event-history-body.show-original-record-identifier")}</summary><code>${escapeHtml(event.object_id)}</code></details></article>`;
  }
  const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};
  const relation = typeof payload.type === "string" && payload.from_goal_id && payload.to_goal_id
    ? uiText.text("goals.event-history-body.relation-between-type", { from: String(payload.from_goal_id), to: String(payload.to_goal_id), type: goalRelationLabel(payload.type, "out") ?? String(payload.type) })
    : "";
  const sentence = event.reason?.trim() || relation || uiText.text("goals.event-history-body.record-keeps-what-happened-time");
  const typeName = isHistoryType(event.type) ? historyTypeLabel(event.type, uiText.text) : uiText.text("goals.event-history-body.capture");
  return `<article class="event"><h2>${escapeHtml(sentence)}</h2><p class="event-meta">${escapeHtml(typeName)} · ${escapeHtml(event.actor_id)} · ${escapeHtml(formatEventTime(event.at))}</p>
    <details class="form-disclosure"><summary>${uiText("goals.event-history-body.show-original-record-identifier")}</summary><code>${escapeHtml(event.object_id)}</code></details>
  </article>`;
}

export function formatEventTime(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The owner presents each cited object's name and availability through the generic object-row slot. */
function renderCited(subjects: readonly { kind: string; id: string }[], escapeHtml: (value: string) => string): string {
  if (!subjects.length) return "";
  return `<div class="goal-cited">${uiText("goals.event-history-body.cited")}${subjects.map((subject) =>
    `<div data-goal-cited data-kind="${escapeHtml(subject.kind)}" data-id="${escapeHtml(subject.id)}">${uiText("goals.event-history-body.cited-object")}</div>`).join("")}</div>`;
}

export interface AcknowledgementContext { actorId: string; acknowledgedActorKind: "user" | "runtime" | null; runtimeName: string | null }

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
    who: whoRead(payload.by, context),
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

function whoRead(by: GoalEventAcknowledgementBy, { actorId, runtimeName }: AcknowledgementContext): string {
  const session = by.session_id ? by.session_id.slice(0, SESSION_ID_SHOWN) : "";
  if (by.channel === "assistant") return session ? uiText.text("goals.event-acknowledgement-body.assistant-session-session", { session }) : uiText.text("goals.event-acknowledgement-body.assistant");
  if (by.channel === "agent") return uiText.text("goals.event-acknowledgement-body.agent-actor", { actor: actorId });
  const runtime = runtimeName ?? uiText.text("goals.event-acknowledgement-body.external-ai");
  return session ? uiText.text("goals.event-acknowledgement-body.runtime-session-session", { runtime, session }) : uiText.text("goals.event-acknowledgement-body.runtime-session", { runtime });
}

