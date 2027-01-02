import { t as uiText, format, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalEventStateView } from "./contract/goals.js";
import { GOAL_MATERIAL_SNAPSHOT_SOURCE, GOAL_PLUGIN_OBJECT_SOURCE } from "./contract/goal-event-state.js";
import type { GoalsDocumentUiPrimitives, GoalsDocumentContext, GoalsDocumentItem } from "./document-ui.js";
import { unmetReasonText, type GoalHistoryIndexItem } from "./event-history-map.js";
import { renderProgressSource } from "./event-history-body.js";
import { createEventDocumentForms } from "./event-forms.js";
import { historyStatusLabel, historyTypeLabel, isHistoryType } from "./event-history-keys.js";
import { goalRelationLabel } from "./view-models.js";
import {
  acceptanceReading, createGoalEventDocumentView, eventDirectoryPresentation, eventDirectoryPresentationFromBatch,
  findHistoryIndexItem, goalAcceptanceSummary, goalRequirementRows, goalWithoutEvents, listGoalDocumentHistory,
  type GoalAcceptanceSummary, type GoalEventDocumentPorts, type GoalEventDocumentView, type GoalRequirementRow,
} from "./event-document-model.js";

export {
  acceptanceReading, createGoalEventDocumentView, eventDirectoryPresentation, eventDirectoryPresentationFromBatch,
  findHistoryIndexItem, goalAcceptanceSummary, goalRequirementRows, goalWithoutEvents, listGoalDocumentHistory,
  type GoalAcceptanceSummary, type GoalEventDocumentPorts, type GoalEventDocumentView, type GoalRequirementRow,
};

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
  const unreadable = Boolean(doc && !doc.acceptance);
  const judgment = currentJudgment(state, doc?.acceptance ?? null, rows, readText);
  const stale = state?.progress_summary?.stale
    ? `<span class="overview-timestamp">${uiText("goals.event-document-ui.summary-has-not-caught-up-latest-updates")}</span>`
    : state?.progress_summary
      ? `<span class="overview-timestamp">${formatDate(state.progress_summary.recorded_at)}</span>`
      : "";
  // The Goal's own actions, in the detail bar's 「···」 (the page moves this menu there): its record templates, its work frame, and archiving
  // or moving it to the trash.
  const moreActions = `<details class="goal-more" data-goal-more><summary class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" aria-label="${uiText("goals.event-document-ui.more-goal-actions")}" title="${uiText("goals.event-document-ui.more-goal-actions")}">${icon("more")}</summary><div class="mw-menu goal-more-menu">
    <div class="mw-menu__group">
    <button class="mw-menu__item" type="button" data-event-reader="planning">${icon("tune")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.record-templates")}</span></button>
    ${goal.archived_at || goal.trashed_at ? "" : `<button class="mw-menu__item" type="button" data-goal-open-frame="${goalId}">${icon("target")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.open-work-frame")}</span></button>`}
    ${goal.archived_at
      ? `<button class="mw-menu__item" type="button" data-goal-archive="false" data-goal-id="${goalId}">${icon("refresh")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.restore")}</span></button>`
      : `<button class="mw-menu__item" type="button" data-goal-archive="true" data-goal-id="${goalId}">${icon("archive")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.archive-goal")}</span></button>`}
    </div>
    ${goal.archived_at ? "" : `<div class="mw-menu__group"><button class="mw-menu__item mw-menu__item--danger" type="button" data-open-goal-trash data-goal-id="${goalId}" data-goal-title="${escapeHtml(goal.title)}">${icon("trash")}<span data-slot="menu-item-label">${uiText("goals.event-document-ui.move-trash")}</span></button></div>`}
  </div></details>`;
  const recordMenu = owned ? `<details class="timeline-compose" data-record-menu><summary class="mw-btn mw-btn--ghost mw-btn--sm" title="${uiText("goals.event-document-ui.add-entry")}" aria-label="${uiText("goals.event-document-ui.add-entry")}">${icon("plus")}<span>${uiText("goals.event-document-ui.add-entry")}</span></summary><div class="timeline-compose-options">
    <button type="button" data-event-form-open="note"><strong>${uiText("goals.event-document-ui.note")}</strong><small>${uiText("goals.event-document-ui.save-thoughts-facts-without-messaging-ai")}</small></button>
    <button type="button" data-event-form-open="progress"><strong>${uiText("goals.event-document-ui.progress-update")}</strong><small>${uiText("goals.event-document-ui.update-where-things-stand-what-comes-next")}</small></button>
    <button type="button" data-event-form-open="concern"><strong>${uiText("goals.event-document-ui.issues-risks")}</strong><small>${uiText("goals.event-document-ui.log-resolve-issues-affecting-completion")}</small></button>
  </div></details>` : "";
  const timeline = renderTimeline(doc?.timeline.items ?? [], readText, escapeHtml, state);
  const updated = doc?.timeline.items[0]?.received_at || goal.updated_at;
  const date = updated ? uiText("goals.reading.updated", { date: format.date(updated, "datetime-numeric") })
    : goal.created_at ? uiText("goals.event-document-ui.created-on", { date: format.date(goal.created_at, "month-day") }) : "";
  const done = rows.filter(row => row.satisfied).length;
  const progress = unreadable ? uiText("goals.event-document-ui.requirements-unavailable")
    : doc?.acceptance && rows.length ? uiText("goals.reading.met", { done, total: rows.length })
    : rows.length ? uiText("goals.event-document-ui.count", { count: rows.length }) : uiText("goals.event-document-ui.not-defined");
  const request = judgment.form === "decision" ? state?.pending_decisions[0] : undefined;
  const compare = request && request.purpose !== "agreement_change" && request.options.length
    ? `<fieldset class="goal-options"><legend class="mw-sr-only">${escapeHtml(request.question)}</legend>
        <div aria-hidden="true"><span>${uiText("goals.reading.option")}</span><span>${uiText("goals.reading.impact")}</span></div>
        ${request.options.map(option => `<label><span><input data-goal-option type="radio" name="goal-option-${goalId}" value="${escapeHtml(option.option_id)}"><strong>${escapeHtml(option.label)}</strong></span><span>${escapeHtml(option.impact)}</span></label>`).join("")}
      </fieldset>` : "";
  const resume = owned && doc?.transfer.available && !judgment.action;
  const action = resume ? { form: "resume", action: uiText.text("goals.event-document-ui.continue-goal") } : judgment;
  const primary = action.action && owned ? `<button type="button" class="mw-btn mw-btn--primary mw-btn--sm" ${action.form ? `data-event-form-open="${action.form}"` : 'data-event-reader="requirements"'}>${icon(action.form === "decision" ? "target" : action.form === "progress" ? "plus" : "clipboard")}<span>${escapeHtml(action.action)}</span></button>` : "";
  const linked = context.linked ?? [];
  const sections = `<nav class="mw-toggle-group goal-sections" data-view-switch data-slot="toggle-group" aria-label="${uiText("goals.reading.sections")}">
    <button type="button" class="mw-toggle" data-goal-tab="timeline" aria-pressed="true">${uiText("goals.event-document-ui.timeline")} <span data-event-count>${doc?.timeline.items.length ?? 0}</span></button>
    <button type="button" class="mw-toggle" data-goal-tab="requirements" aria-pressed="false">${uiText("goals.event-document-ui.completion-requirement")}</button>
    <button type="button" class="mw-toggle" data-goal-tab="relations" aria-pressed="false">${uiText("goals.reading.links")} <span>${linked.length}</span></button>
    <button type="button" class="mw-toggle" data-goal-tab="description" data-goal-requirements-entry aria-pressed="false">${uiText("goals.proposal-ui.goal-summary")}</button>
  </nav>`;
  const parent = context.parent
    ? `<p class="goal-doc-crumb">${uiText("goals.event-document-ui.part-of")}<a href="#" data-goal-open="${escapeHtml(context.parent.goal_id)}">${escapeHtml(context.parent.title)}</a>${icon("chevron-right")}</p>`
    : "";
  const children = context.children ?? [];
  const childList = children.length
    ? `<section class="goal-doc-section goal-doc-children" aria-labelledby="goal-children-${goalId}"><header><h2 id="goal-children-${goalId}">${uiText("goals.event-document-ui.child-goals")}</h2><small>${children.some((child) => child.done)
      ? uiText("goals.event-document-ui.child-count-done", { count: children.length, done: children.filter((child) => child.done).length })
      : children.length}</small></header><ul>${children.map((child) => `<li><a href="#" class="goal-doc-child" data-goal-open="${escapeHtml(child.goal_id)}"${child.dimmed ? " data-dimmed" : ""}><span>${escapeHtml(child.title)}</span>${child.status_html}</a></li>`).join("")}</ul></section>`
    : "";
  const bound = (item.input_bindings ?? []).filter((binding) => binding.state !== "inactive" && [GOAL_PLUGIN_OBJECT_SOURCE, GOAL_MATERIAL_SNAPSHOT_SOURCE].includes(binding.source_type));
  // What the assistant or a workflow linked waits for the person, so the closed row says how many do.
  const versions = item.artifact_inputs ?? [], materials = bound.length + versions.length;
  const waiting = bound.filter((binding) => binding.state === "proposed").length + versions.filter((version) => version.proposed).length;
  const handedIn = item.artifact_outputs ?? 0, proposed = item.artifact_proposed_outputs?.length ?? 0;
  const fact = (attrs: string, label: string, value: string) => `<button type="button" class="goal-info-requirements" ${attrs}><span>${label}</span><span>${value}</span>${icon("chevron-right")}</button>`;
  return `<article class="goal-event-document" data-goal-view="${goalId}" data-goal-event-document data-event-work="${doc?.state.owner ? "true" : "false"}" data-agreement-version="${state?.agreement.version ?? 0}" data-observed-cursor="${state?.observed_event_cursor ?? 0}" data-goal-event-cursor="${state?.goal_event_cursor ?? 0}"${selected ? "" : " hidden"}>
    <aside class="goal-workspace-hero" aria-label="${uiText("goals.event-document-ui.goal-info")}">
      <details class="goal-info-popover" data-goal-info open>
        <summary><span class="goal-info-label">${uiText("goals.event-document-ui.goal-info")}</span><span class="goal-info-collapsed-title">${escapeHtml(goal.title)}</span>${renderVisibleGoalStatus(item)}${icon("chevron-down")}</summary>
        <div class="goal-info-body">
          ${parent}
          <header class="goal-doc-head">
            <h1 id="goal-title-${goalId}">${escapeHtml(goal.title)}</h1>
            <div class="goal-doc-line">${renderVisibleGoalStatus(item)}
              <button type="button" data-goal-requirement-progress data-event-reader="requirements" title="${uiText("goals.event-document-ui.completion-requirement")}">${icon("clipboard")}${progress}</button>
              ${date ? `<span class="goal-doc-created" title="${uiText("goals.event-document-ui.created-on", { date: format.date(goal.created_at, "month-day") })}">${icon("history")}${date}</span>` : ""}
            </div>
          </header>
          <p class="goal-info-outcome">${escapeHtml((state?.agreement.outcome || goal.outcome) || uiText.text("goals.event-document-ui.intended-result-has-not-been-explained-yet"))}</p>
          <div class="goal-info-status" data-current-summary>
            ${judgment.lead && judgment.lead !== (state?.agreement.outcome || goal.outcome) ? `<p class="goal-current-fact">${escapeHtml(judgment.lead)}</p>` : ""}
            ${compare}
            ${state?.progress_summary?.summary && state.progress_summary.summary !== judgment.lead ? `<p class="goal-progress-fact">${escapeHtml(state.progress_summary.summary)}</p>` : ""}${stale}${renderProgressSource(state?.progress_summary?.source, escapeHtml)}${state?.progress_summary?.next_step ? `<p>${uiText("goals.event-document-ui.next", { step: state.progress_summary.next_step })}</p>` : ""}
          </div>
          ${owned && doc?.transfer.kind && !resume ? `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm goal-doc-resume" data-event-form-open="resume">${uiText("goals.event-document-ui.continue-goal")}</button>` : ""}
          <div class="goal-doc-facts">
          ${fact("data-event-reader=\"description\" data-goal-materials-entry" + (materials ? "" : " data-empty"), uiText("goals.event-document-ui.inputs"), waiting ? uiText("goals.event-document-ui.count-inputs-waiting", { count: materials, waiting }) : materials ? uiText("goals.event-document-ui.count", { count: materials }) : uiText("goals.event-document-ui.create-link"))}
          ${handedIn || proposed ? fact("data-event-reader=\"requirements\" data-goal-deliverables-entry", uiText("goals.event-document-ui.deliverable"), !proposed ? uiText("goals.event-document-ui.count", { count: handedIn })
            : handedIn ? uiText("goals.event-document-ui.count-deliverables-waiting", { count: handedIn, waiting: proposed }) : uiText("goals.event-document-ui.deliverables-waiting", { waiting: proposed })) : ""}
          ${state && state.pending_decisions.length > 1 ? fact("data-event-form-open=\"decision\" data-goal-attention-entry", uiText("goals.event-document-ui.decisions"), uiText("goals.event-document-ui.count-awaiting-decision", { count: state.pending_decisions.length })) : ""}
          </div>
          <div class="goal-doc-more" hidden><div class="goal-doc-acts goal-doc-more" data-goal-actions>${recordMenu}${primary}${moreActions}</div></div>
        </div>
      </details>
    </aside>
    ${context.decisionHtml ? `<section class="goal-pending-proposals" data-goal-decision-panel aria-label="${uiText("goals.event-document-ui.proposals-waiting-decision")}">${context.decisionHtml}</section>` : ""}
    ${sections}
    <div class="goal-layout" data-goal-layout>
      <section class="timeline-pane" aria-label="${uiText("goals.event-document-ui.timeline")}">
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
            <div class="event-reader-panel" data-event-panel="relations" hidden>
              ${linked.map(row => `<a href="#" class="goal-doc-child goal-link" data-goal-open="${escapeHtml(row.goal_id)}">${icon("link")}<strong>${escapeHtml(row.title)}</strong><small>${escapeHtml(row.relation)}</small>${row.status_html}</a>`).join("") || `<p>${uiText("goals.reading.empty-links")}</p>`}
              <a href="#goal-factor-tab-relations-${goalId}" class="mw-btn mw-btn--link">${uiText("goals.reading.edit-links")}</a>
            </div>
            ${renderDescription(doc, item, context, escapeHtml)}
            ${renderRequirements(doc, item, context, readText, escapeHtml, owned, rows)}
          </div>
        </section>
        ${owned && doc ? forms.renderTypeForm() : ""}
        ${owned && doc ? forms.renderTypeEditForms(doc) : ""}
        ${owned && doc ? doc.types.map((type) => forms.renderReportForm(doc, type)).join("") : ""}
        ${owned && state ? forms.renderAgreementForm(state) : ""}
        ${owned && state ? forms.renderProgressForm(state) : ""}
        ${owned && state ? forms.renderConcernForm(state, rows, unreadable) : ""}
        ${owned && state ? forms.renderDecisionForm(state, rows, unreadable) : ""}
        ${owned && state ? forms.renderClosureForm(state) : ""}
        ${owned && doc ? forms.renderResumeForm(doc) : ""}
        ${owned ? forms.renderNoteForm(doc) : ""}
        <p class="event-conflict" data-event-conflict hidden></p>
      </section>
    </div>
    ${childList}
    <section class="goal-doc-section goal-doc-children" aria-labelledby="goal-conversations-${goalId}" data-goal-conversations hidden><header><h2 id="goal-conversations-${goalId}">${uiText("goals.conversations.title")}</h2><small data-goal-conversation-count></small></header><ul data-goal-conversation-list></ul></section>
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
  if (!acceptance) return { lead: uiText.text("goals.event-document-ui.requirements-not-read"), action: review, reader: "requirements" };
  const returned = rows.find((item) => item.person === "returned");
  if (returned) return { lead: uiText.text("goals.event-document-ui.did-not-accept-text", { text: returned.statement }), action: review, reader: "requirements" };
  const human = rows.find((item) => item.person === "pending" && item.satisfied === false);
  if (human) return { lead: uiText.text("goals.event-document-ui.awaiting-review-text", { text: human.statement }), action: review, reader: "requirements" };
  const requirement = rows.find((item) => item.satisfied === false);
  if (requirement) return { lead: uiText.text("goals.event-document-ui.still-complete-text", { text: requirement.statement }), action: uiText.text("goals.event-document-model.record-progress"), form: "progress" };
  if (!rows.length) return { lead: uiText.text("goals.event-document-ui.completion-requirements-have-not-been-defined-yet"), action: uiText.text("goals.event-document-ui.add-completion-requirement"), reader: "requirements" };
  if (!acceptance?.complete) return { lead: state.progress_summary?.summary || uiText.text("goals.event-document-ui.requirements-not-read"), action: review, reader: "requirements" };
  return { lead: state.progress_summary?.summary || uiText.text("goals.event-document-ui.requirements-satisfied-completion-still-needs-confirmation"), action: uiText.text("goals.event-document-ui.check-close"), form: "closure" };
}

function renderTimeline(items: readonly GoalHistoryIndexItem[], _L: GoalsDocumentUiPrimitives["translate"], escapeHtml: GoalsDocumentUiPrimitives["escapeHtml"], state?: GoalEventStateView): string {
  if (!items.length) return `<p class="no-results">${uiText("goals.event-document-ui.no-timeline-points-yet-they-appear-after-intent")}</p>`;
  const groups = new Map<string, GoalHistoryIndexItem[]>();
  for (const item of items) {
    const day = item.received_at && Number.isFinite(Date.parse(item.received_at)) ? format.date(item.received_at, "date") : uiText("goals.event-document-ui.no-date");
    groups.set(day, [...(groups.get(day) ?? []), item]);
  }
  return [...groups.entries()].map(([day, rows]) => `<div class="day-label">${day}</div>${rows.map((item) => {
    const current = false;
    const kind = item.lane && item.lane !== "other" ? item.lane : "";
    const time = item.received_at && Number.isFinite(Date.parse(item.received_at)) ? format.date(item.received_at, "time") : "--:--";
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
      <time datetime="${escapeHtml(item.received_at)}">${time}</time>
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
  owned: boolean,
  rows: readonly GoalRequirementRow[],
): string {
  const acceptance = doc?.acceptance ?? null;
  const original = item.goal.acceptance_criteria ?? [];
  // The page shows what stands and says what changed; accepting, returning and adding a requirement are the platform's column.
  const hints = [
    acceptance?.changed_after_completion ? uiText.text("goals.event-document-ui.requirements-changed-after-completion") : "",
    acceptance?.outcome_changed_after_acceptance ? uiText.text("goals.event-document-ui.outcome-changed-after-acceptance") : "",
    acceptance?.unhung.length ? uiText.text("goals.event-document-ui.requirements-not-hung", { count: acceptance.unhung.length }) : "",
    doc && !acceptance ? uiText.text("goals.event-document-ui.requirements-not-read") : "",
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
    ${doc && !acceptance ? "" : rows.length ? `<ul class="goal-requirements-list">${rows.map((requirement) => {
      const boundType = owned ? escapeHtml(requirement.bound_type_ids[0] ?? "") : "";
      const words = standing(requirement);
      return `<li${requirement.satisfied ? " data-satisfied" : ""}>${boundType ? `<button type="button" class="mw-btn mw-btn--link" data-locate-event="" data-bound-type="${boundType}">${escapeHtml(requirement.statement)}</button>` : `<span>${escapeHtml(requirement.statement)}</span>`}${words ? `<small>${escapeHtml(words)}</small>` : ""}</li>`;
    }).join("")}</ul>` : `<p>${uiText("goals.event-document-ui.there-no-completion-requirements-yet")}</p>`}
    <div class="event-actions">${doc ? `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-acceptance-review="${subject}">${uiText("goals.event-document-ui.review-requirements")}</button>` : ""}${owned ? `<button type="button" class="mw-btn mw-btn--link mw-btn--sm" data-event-form-open="agreement">${uiText("goals.event-document-ui.change-current-agreement")}</button><button type="button" class="mw-btn mw-btn--link mw-btn--sm" data-event-form-open="decision">${uiText("goals.event-document-ui.record-decision")}</button><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-event-form-open="closure">${uiText("goals.event-document-ui.check-close")}</button>` : ""}</div>
    ${renderOriginalCriteria(original, readText, escapeHtml)}
    ${context.artifactHtml}
  </div>`;
}
