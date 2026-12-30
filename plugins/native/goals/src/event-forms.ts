import type { GoalsDocumentUiPrimitives } from "./document-ui.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalEventStateView, GoalEventTypeDefinition, GoalEventFieldDefinition } from "./contract/goals.js";
import type { GoalRequirementRow, GoalEventDocumentView } from "./event-document-model.js";

/** 各文书表单共用的小助手：字段错误占位。 */
export function createEventFormShared(primitives: GoalsDocumentUiPrimitives) {
  const { escapeHtml } = primitives;
  function fieldError(id: string): string {
    return `<p class="event-field-error" data-field-error="${escapeHtml(id)}" hidden></p>`;
  }

  return { fieldError };
}

export type EventFormShared = ReturnType<typeof createEventFormShared>;

/** 约定相关的表单：关切、决定、收尾、约定与拟改变化；要求在平台的要求栏里加、改、认可。由 createEventDocumentForms 组合。 */
export function createAgreementForms(primitives: GoalsDocumentUiPrimitives, shared: EventFormShared) {
  const { escapeHtml } = primitives;
  void shared;
  const renderDecisionForm = createDecisionForm(primitives);
  function renderConcernForm(state: GoalEventStateView, rows: readonly GoalRequirementRow[]): string {
    const open = state.concerns.filter((item) => item.status === "open");
    const existing = open.length
      ? `<label><span>${uiText("goals.event-forms-agreement.existing-issues")}</span><select class="mw-select" name="concern_id"><option value="">${uiText("goals.event-forms-agreement.record-new-concern")}</option>${
        open.map((item) => `<option value="${escapeHtml(item.concern_id)}">${escapeHtml(item.title)}</option>`).join("")
      }</select></label>
        <label data-concern-existing hidden><span>${uiText("goals.event-forms-agreement.processed-result")}</span><select class="mw-select" name="action"><option value="open">${uiText("goals.event-forms-agreement.open-new")}</option><option value="resolve">${uiText("goals.event-forms-agreement.resolved")}</option><option value="accept">${uiText("goals.event-forms-agreement.accept-risk")}</option><option value="overturn">${uiText("goals.event-forms-agreement.overturned-counterevidence")}</option></select></label>`
      : `<input type="hidden" name="action" value="open">`;
    const requirements = rows.map((item) => `<label class="check-row"><input type="checkbox" name="requirement_ids" value="${escapeHtml(item.requirement_id)}"><span>${escapeHtml(item.statement)}</span></label>`).join("");
    const decisions = state.current_decisions.length
      ? `<label data-concern-decision hidden><span>${uiText("goals.event-forms-agreement.referenced-user-decision-required-when-accepting-risk")}</span><select class="mw-select" name="cited_decision_id"><option value="">${uiText("goals.event-forms-agreement.no-reference")}</option>${
        state.current_decisions.map((item) => `<option value="${escapeHtml(item.decision_id)}">${escapeHtml(item.conclusion)} · ${escapeHtml(item.actor_id)}</option>`).join("")
      }</select></label>`
      : `<p class="form-note" data-concern-accept hidden>${uiText("goals.event-forms-agreement.accepting-risk-requires-user-decision-covering-its-scope")}</p>`;
    return `<form class="event-form mw-form" data-event-form="concern" hidden>
      <header class="event-form-heading"><h2>${uiText("goals.event-forms-agreement.issues-risks")}</h2>
      <p class="form-lead">${uiText("goals.event-forms-agreement.log-issue-follow-up-update-how-existing-issue")}</p></header>
      <div class="event-form-body">${existing}
      <label data-concern-new><span>${uiText("goals.event-forms-agreement.concern-title")}</span><input name="title" required placeholder="${uiText("goals.event-forms-agreement.what-happened-what-needs-following-up")}"></label>
      <label data-concern-new><span>${uiText("goals.event-forms-agreement.description")}</span><textarea name="statement" rows="3" required></textarea></label>
      <label data-concern-existing hidden><span>${uiText("goals.event-forms-agreement.reason-handling")}</span><textarea name="reason" rows="2"></textarea></label>
      <label data-concern-evidence hidden><span>${uiText("goals.event-forms-agreement.supporting-evidence-later-event-ids")}</span><input name="supporting_event_ids" placeholder="gevt-…"><small>${uiText("goals.event-forms-agreement.reference-events-recorded-goal-after-concern-was-opened")}</small></label>
      <fieldset data-concern-new><legend>${uiText("goals.event-forms-agreement.clarify-impact-scope")}</legend>
        <p class="form-note">${uiText("goals.event-forms-agreement.specify-affected-requirement-event-action")}</p>
        ${requirements || `<p class="form-note">${uiText("goals.event-forms-agreement.there-no-completion-requirement-yet-can-still-specify")}</p>`}
        <details class="form-disclosure"><summary>${uiText("goals.event-forms-agreement.link-specific-event-action-optional")}</summary><label><span>${uiText("goals.event-forms-agreement.related-event-id")}</span><input name="event_ids" placeholder="gevt-…"></label>
        <label><span>${uiText("goals.event-forms-agreement.related-action-optional")}</span><input name="scope_action" placeholder="${uiText("goals.event-forms-agreement.example-complete-finish-goal-agreed-action-name")}"></label></details>
      </fieldset>
      <fieldset data-concern-new data-concern-references><legend>${uiText("goals.references.title")}</legend>
        <label><span>${uiText("goals.references.kind")}</span><select class="mw-select" data-reference-kind></select></label>
        <label><span>${uiText("goals.references.query")}</span><input type="search" data-reference-query></label>
        <button type="button" class="mw-btn mw-btn--secondary" data-reference-search>${uiText("goals.references.search")}</button>
        <p role="status" data-reference-status></p><div class="mw-items" data-reference-results></div><div class="mw-items" data-reference-selected></div>
      </fieldset>
      ${decisions}
      <label class="check-row" data-concern-new><input type="checkbox" name="blocks_closure" checked><span>${uiText("goals.event-forms-agreement.blocks-completion")}</span></label></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-agreement.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-agreement.save-issue")}</button></footer></div>
    </form>`;
  }

  function renderClosureForm(state: GoalEventStateView): string {
    return `<form class="event-form mw-form" data-event-form="closure" hidden>
      <header class="event-form-heading"><h2>${uiText("goals.event-forms-agreement.explicit-close-out")}</h2></header>
      <div class="event-form-body"><label><span>${uiText("goals.event-forms-agreement.conclusion")}</span><select class="mw-select" name="kind"><option value="complete">${uiText("goals.event-forms-agreement.done")}</option><option value="cancel">${uiText("goals.event-forms-agreement.cancel")}</option></select></label>
      <label><span>${uiText("goals.event-forms-agreement.result-notes")}</span><textarea name="result" rows="2"></textarea></label><fieldset class="closure-deliverables" data-closure-deliverables><legend>${uiText("goals.event-forms-agreement.deliverable")}</legend><p class="form-note">${uiText("goals.event-forms-agreement.choose-versions-results-library-pin-version-goal-s")}</p><div data-closure-deliverable-list></div><p class="form-note" data-deliverable-read-status role="status" hidden></p><button type="button" class="mw-btn mw-btn--secondary" data-reconcile-deliverables hidden>${uiText("goals.event-forms-agreement.check-deliverables")}</button></fieldset>
      <label><span>${uiText("goals.event-forms-agreement.reason")}</span><textarea name="reason" rows="3"></textarea></label>
      <input type="hidden" name="expected_config_version" value="${state.config.version}">
      <input type="hidden" name="expected_agreement_version" value="${state.agreement.version}">
      <p class="form-note">${uiText("goals.event-forms-agreement.if-agreement-has-changed-stops-so-can-compare")}</p></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-agreement.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-agreement.submit-close-out")}</button></footer></div>
    </form>`;
  }

  function renderAgreementForm(state: GoalEventStateView): string {
    return `<form class="event-form mw-form" data-event-form="agreement" hidden>
      <header class="event-form-heading"><h2>${uiText("goals.event-forms-agreement.change-current-agreement")}</h2></header>
      <div class="event-form-body"><label><span>${uiText("goals.event-forms-agreement.expected-result")}</span><textarea name="outcome" rows="3" required>${escapeHtml(state.agreement.outcome)}</textarea></label>
      <p class="form-note">${uiText("goals.event-forms-agreement.requirements-changed-in-requirement-column")}</p>
      <input type="hidden" name="expected_config_version" value="${state.config.version}">
      <input type="hidden" name="expected_agreement_version" value="${state.agreement.version}">
      <p class="form-note">${uiText("goals.event-forms-agreement.checks-both-agreement-version-configuration-version-changing-exi")}</p></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-agreement.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-agreement.save-agreement")}</button></footer></div>
    </form>`;
  }

  return {
    renderConcernForm,
    renderDecisionForm,
    renderClosureForm,
    renderAgreementForm,
  };
}

/** The user decision and its exact agreement-change comparison; the agreement form factory keeps the same public return. */
export function createDecisionForm(primitives: GoalsDocumentUiPrimitives) {
  const { escapeHtml } = primitives;
  function renderDecisionForm(state: GoalEventStateView, rows: readonly GoalRequirementRow[]): string {
    const pending = state.pending_decisions[0];
    const agreementChange = pending?.purpose === "agreement_change";
    const expired = Boolean(agreementChange && pending && agreementChangeRequestExpired(pending, state, rows));
    const requirements = rows.map((item) => `<label class="check-row"><input type="checkbox" name="requirement_ids" value="${escapeHtml(item.requirement_id)}"><span>${escapeHtml(item.statement)}</span></label>`).join("");
    const concerns = state.concerns.filter((item) => item.status === "open").map((item) => `<label class="check-row"><input type="checkbox" name="concern_ids" value="${escapeHtml(item.concern_id)}"><span>${escapeHtml(item.title)}</span></label>`).join("");
    const options = pending && !agreementChange
      ? `<fieldset><legend>${uiText("goals.event-forms-decision.option")}</legend>${pending.options.map((option) => `<label class="check-row"><input type="radio" name="selected_option_id" value="${escapeHtml(option.option_id)}"><span><strong>${escapeHtml(option.label)}</strong><small>${escapeHtml(option.impact)}</small></span></label>`).join("")}</fieldset>`
      : pending && agreementChange
        ? `<div class="form-note"><strong>${uiText("goals.event-forms-decision.business-options-request-context-not-approve-reject")}</strong><ul>${pending.options.map((option) => `<li><strong>${escapeHtml(option.label)}</strong> · ${escapeHtml(option.impact)}</li>`).join("")}</ul></div>`
        : "";
    const pendingAction = pending?.scope.action?.trim() || "";
    const effects = agreementChange
      ? `<fieldset><legend>${uiText("goals.event-forms-decision.agreement-change")}</legend>
        <p class="form-note">${uiText("goals.event-forms-decision.must-choose-approve-reject-business-options-above-not")}</p>
        <label class="check-row"><input type="radio" name="agreement_change_decision" value="authorize" required><span>${uiText("goals.event-forms-decision.approve-agreement-change")}</span></label>
        <label class="check-row"><input type="radio" name="agreement_change_decision" value="deny" required><span>${uiText("goals.event-forms-decision.reject-agreement-change")}</span></label>
      </fieldset>`
      : `<fieldset><legend>${uiText("goals.event-forms-decision.effect")}</legend>
        <label class="check-row"><input type="checkbox" name="effect" value="accept_concerns"><span>${uiText("goals.event-forms-decision.accept-these-risks")}</span></label>
        <label class="check-row"><input type="checkbox" name="effect" value="reject_concerns"><span>${uiText("goals.event-forms-decision.reject-these-issues")}</span></label>
        <label class="check-row"><input type="checkbox" name="effect" value="authorize_action"><span>${uiText("goals.event-forms-decision.authorize-action")}${pendingAction ? uiText.text("common.punctuation.in-parens", { value: escapeHtml(pendingAction) }) : ""}</span></label>
        <label class="check-row"><input type="checkbox" name="effect" value="deny_action"><span>${uiText("goals.event-forms-decision.reject-action")}</span></label>
      </fieldset>
      <fieldset><legend>${uiText("goals.event-forms-decision.requirement-scope")}</legend>${requirements || `<p class="form-note">${uiText("goals.event-forms-decision.there-no-requirements-yet")}</p>`}</fieldset>
      <fieldset><legend>${uiText("goals.event-forms-decision.issue-scope")}</legend>${concerns || `<p class="form-note">${uiText("goals.event-forms-decision.no-issues-currently-need-attention")}</p>`}</fieldset>
      ${pendingAction
        ? `<input type="hidden" name="action" value="${escapeHtml(pendingAction)}"><p class="form-note">${uiText("goals.event-forms-decision.pending-action", { action: pendingAction })}</p>`
        : `<label><span>${uiText("goals.event-forms-decision.related-action-fill-when-authorizing-rejecting-not-inferred")}</span><input name="action" placeholder="complete"></label>`}`;
    return `<form class="event-form mw-form" data-event-form="decision" data-review-version="${escapeHtml(primitives.eventReviewVersion(state.goal_id))}" data-pending-action="${escapeHtml(pendingAction)}" hidden>
      <header class="event-form-heading"><h2>${uiText("goals.event-forms-decision.user-decision")}</h2></header>
      <div class="event-form-body">${pending ? `<p class="reader-lead">${escapeHtml(pending.question)}</p><input type="hidden" name="request_id" value="${escapeHtml(pending.request_id)}">` : `<label><span>${uiText("goals.event-forms-decision.conclusion")}</span><textarea name="conclusion" rows="3" required></textarea></label>`}
      ${options}
      ${pending?.proposed_change ? renderProposedChange(pending, state) : ""}
      ${expired ? `<p class="form-note">${uiText("goals.event-forms-decision.result-requirement-request-was-based-has-changed-so")}</p>` : ""}
      ${pending && !agreementChange && !pendingAction
        ? `<details class="goal-decision-scope"><summary>${uiText("goals.reading.effects")}</summary>${effects}</details>` : effects}
      ${pending ? `<label><span>${uiText("goals.event-forms-decision.conclusion")}</span><textarea name="conclusion" rows="2" required></textarea></label>` : ""}
      <p class="form-note">${uiText("goals.event-forms-decision.effect-scope-come-choices-here-approval-not-inferred")}</p></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-decision.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-decision.record-decision")}</button></footer></div>
    </form>`;
  }

  function agreementChangeRequestExpired(
    pending: GoalEventStateView["pending_decisions"][number],
    state: GoalEventStateView,
    rows: readonly GoalRequirementRow[],
  ): boolean {
    if (!pending.commitment) return true;
    if (pending.commitment.outcome !== state.agreement.outcome) return true;
    const recordedIds = new Set(pending.commitment.requirements.map((item) => item.requirement_id));
    for (const item of pending.commitment.requirements) {
      const current = rows.find((row) => row.requirement_id === item.requirement_id);
      if (!current) return true;
      if (current.statement !== item.statement) return true;
      if (current.human_decision_required !== item.human_decision_required) return true;
      if ([...current.bound_type_ids].sort().join("\0") !== [...item.bound_type_ids].sort().join("\0")) return true;
    }
    if (pending.proposed_change?.outcome && rows.some((item) => !recordedIds.has(item.requirement_id))) {
      return true;
    }
    return false;
  }

  function renderProposedChange(
    pending: GoalEventStateView["pending_decisions"][number],
    state: GoalEventStateView,
  ): string {
    const change = pending.proposed_change;
    if (!change) return "";
    const parts: string[] = [];
    if (change.outcome) {
      const from = pending.commitment?.outcome || state.agreement.outcome;
      parts.push(uiText("goals.event-forms-decision.proposed-result-change", { from, to: change.outcome }));
    }
    return `<div class="reader-lead"><strong>${uiText("goals.event-forms-decision.agreement-change-2")}</strong><ul>${parts.map((part) => `<li>${part}</li>`).join("")}</ul></div>`;
  }

  return renderDecisionForm;
}

/** 时间线上一笔记录的表单：汇报、备注、进展、续接、采用、规划；由 createEventDocumentForms 组合。 */
export function createRecordForms(primitives: GoalsDocumentUiPrimitives, shared: EventFormShared) {
  const { escapeHtml } = primitives;
  const { fieldError } = shared;
  function renderReportForm(_doc: GoalEventDocumentView, type: GoalEventTypeDefinition): string {
    const fields = type.fields.map((field) => {
      const input = field.format === "longtext"
        ? `<textarea id="report-field-${escapeHtml(field.field_id)}" data-report-field name="${escapeHtml(field.field_id)}" rows="4"${field.required ? " required" : ""}></textarea>`
        : `<input id="report-field-${escapeHtml(field.field_id)}" data-report-field name="${escapeHtml(field.field_id)}" type="text"${field.required ? " required" : ""}>`;
      return `<label><span>${escapeHtml(field.name)}${field.required ? uiText("goals.event-forms-record.required") : uiText("goals.event-forms-record.optional")}</span><small>${escapeHtml(field.purpose)}</small>${input}${fieldError(field.field_id)}</label>`;
    }).join("");
    return `<form class="event-form mw-form" data-event-form="report" data-type-id="${escapeHtml(type.type_id)}" data-type-version="${type.version}" hidden>
      <header class="event-form-heading"><button type="button" class="mw-btn mw-btn--link" data-event-reader="planning">${uiText("goals.event-forms-record.back-record-templates")}</button><h2>${escapeHtml(type.name)}</h2>
      <p class="form-lead">${escapeHtml(type.purpose)}</p></header>
      <div class="event-form-body"><label><span>${uiText("goals.event-forms-record.one-line-title")}</span><input data-event-title name="event_title" required>${fieldError("event_title")}</label>
      ${fields}
      <p class="form-note">${uiText("goals.event-forms-record.report-checks-on-platform")}</p>

      <p class="event-form-help">${uiText("goals.event-forms-record.failure-what-just-entered-kept-so-can-retry")}</p></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-record.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-record.save-record")}</button></footer></div>
    </form>`;
  }

  function renderPlanning(doc: GoalEventDocumentView, owned = true): string {
    const types = doc.types.length
      ? `<ul class="planning-types">${doc.types.map((type) => `<li><div><strong>${escapeHtml(type.name)}</strong><small>${escapeHtml(type.purpose)} · v${type.version}</small></div>${owned ? `<span><button type="button" class="mw-btn mw-btn--secondary" data-event-report="${escapeHtml(type.type_id)}">${uiText("goals.event-forms-record.capture")}</button><button type="button" class="mw-btn mw-btn--link" data-event-form-open="type-edit" data-type-id="${escapeHtml(type.type_id)}">${uiText("goals.event-forms-record.change-version")}</button></span>` : ""}</li>`).join("")}</ul>`
      : `<p class="form-note">${owned ? uiText("goals.event-forms-record.there-no-event-type-record-yet") : uiText("goals.event-forms-record.no-event-types-available")}</p>`;
    return `<div class="event-reader-panel" data-event-panel="planning">
      <h3>${uiText("goals.event-forms-record.recordable-types")}</h3>
      ${types}
      ${owned ? `<div class="event-actions">
        <button type="button" class="mw-btn mw-btn--secondary" data-event-reader="type">${uiText("goals.event-forms-record.new-event-type")}</button>
        ${doc.transfer.kind === "resume_cancelled" || doc.transfer.kind === "reopen_event_completed"
          ? `<button type="button" class="mw-btn mw-btn--primary" data-event-form-open="resume">${doc.transfer.kind === "resume_cancelled" ? uiText("goals.event-forms-record.resume-explicitly") : uiText("goals.event-forms-record.continue-goal")}</button>` : ""}
      </div>` : ""}
    </div>`;
  }

  function renderProgressForm(state: GoalEventStateView): string {
    return `<form class="event-form mw-form" data-event-form="progress" hidden>
      <header class="event-form-heading"><h2>${uiText("goals.event-forms-record.progress-update")}</h2>
      <p class="form-lead">${uiText("goals.event-forms-record.update-progress-shown-goal-info-save-update-timeline")}</p></header>
      <div class="event-form-body"><label><span>${uiText("goals.event-forms-record.where-things-stand")}</span><textarea name="summary" rows="4" required></textarea></label>
      <label><span>${uiText("goals.event-forms-record.next-step-optional")}</span><input name="next_step"></label>
      <label><span>${uiText("goals.event-forms-record.who-will-do-optional")}</span><input name="next_actor"></label>
      <input type="hidden" name="based_on_cursor" value="${state.goal_event_cursor}"></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-record.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-record.save-progress")}</button></footer></div>
    </form>`;
  }

  function renderResumeForm(doc: GoalEventDocumentView): string {
    if (doc.transfer.kind !== "resume_cancelled" && doc.transfer.kind !== "reopen_event_completed") return "";
    const completed = doc.transfer.kind === "reopen_event_completed";
    return `<form class="event-form mw-form" data-event-form="resume" hidden>
      <header class="event-form-heading"><h2>${completed ? uiText("goals.event-forms-record.continue-goal") : uiText("goals.event-forms-record.continue-cancelled-goal")}</h2>
      <p class="form-lead">${completed ? uiText("goals.event-forms-record.original-completion-facts-sources-stay-after-explicit-continue") : uiText("goals.event-forms-record.ordinary-records-will-not-restore-automatically")}</p></header>
      <div class="event-form-body"><label><span>${uiText("goals.event-forms-record.reason")}</span><textarea name="reason" rows="3"></textarea></label></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-record.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-record.resume-explicitly")}</button></footer></div>
    </form>`;
  }

  function renderNoteForm(doc?: GoalEventDocumentView | null): string {
    return `<form class="event-form mw-form" data-event-form="note" hidden>
      <header class="event-form-heading"><h2>${uiText("goals.event-forms-record.note")}</h2>
      <p class="form-lead">${uiText("goals.event-forms-record.save-note-timeline-continue-work-ai-send-instructions")}</p></header>
      <div class="event-form-body">${doc?.types.length ? `<details class="record-templates mw-disclosure"><summary>${uiText("goals.event-forms-record.use-record-template")}</summary><div class="event-actions">${doc.types.map((type) => `<button type="button" class="mw-btn mw-btn--secondary" data-event-report="${escapeHtml(type.type_id)}">${escapeHtml(type.name)}</button>`).join("")}</div></details>` : ""}
      <label for="event-note">${uiText("goals.event-forms-record.note-2")}</label>
      <textarea id="event-note" name="note" rows="3" required placeholder="${uiText("goals.event-forms-record.add-fact-idea-what-want-change")}"></textarea>
      <p class="event-form-help">${uiText("goals.event-forms-record.saves-timeline-does-not-send-message-ai-change")}</p></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-record.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-record.save-record")}</button></footer></div>
    </form>`;
  }

  return {
    renderReportForm,
    renderPlanning,
    renderProgressForm,
    renderResumeForm,
    renderNoteForm,
  };
}

/** 字段、记录类型的新建与编辑表单；由 createEventDocumentForms 组合。 */
export function createTypeForms(primitives: GoalsDocumentUiPrimitives, shared: EventFormShared) {
  const { escapeHtml } = primitives;
  const { fieldError } = shared;
  function renderFieldRow(field?: Pick<GoalEventFieldDefinition, "field_id" | "name" | "purpose" | "format" | "required">): string {
    // A new one gets its id where the page shows the form (`giveNewIds`): a document of a Goal that did not change is the same each time it is read.
    const id = field ? `value="${escapeHtml(field.field_id)}"` : 'data-new-id="field"';
    return `<div class="type-field-row">
      <input type="hidden" name="field_id" ${id}>
      <label><span>${uiText("goals.event-forms-type.field-name")}</span><input name="field_name" required value="${escapeHtml(field?.name ?? uiText.text("goals.event-forms-type.content"))}"></label>
      <label><span>${uiText("goals.event-forms-type.description")}</span><input name="field_purpose" required value="${escapeHtml(field?.purpose ?? uiText.text("goals.event-forms-type.record-original-text"))}"></label>
      <div class="type-field-tools">
        <label><span>${uiText("goals.event-forms-type.content-form")}</span><select class="mw-select" name="field_format"><option value="text"${field?.format === "text" ? " selected" : ""}>${uiText("goals.event-forms-type.short-text")}</option><option value="longtext"${!field || field.format === "longtext" ? " selected" : ""}>${uiText("goals.event-forms-type.long-text")}</option></select></label>
        <label class="check-row"><input type="checkbox" name="field_required"${field?.required !== false ? " checked" : ""}><span>${uiText("goals.event-forms-type.required")}</span></label>
        <button type="button" class="mw-btn mw-btn--link" data-remove-type-field>${uiText("goals.event-forms-type.remove")}</button>
      </div>
    </div>`;
  }

  function renderTypeForm(): string {
    return `<form class="event-form mw-form" data-event-form="type" hidden>
      <header class="event-form-heading"><button type="button" class="mw-btn mw-btn--link" data-event-reader="planning">${uiText("goals.event-forms-type.back-record-templates")}</button><h2>${uiText("goals.event-forms-type.new-event-type")}</h2>
      <p class="form-lead">${uiText("goals.event-forms-type.applies-only-current-goal-registering-type-does-not")}</p></header>
      <div class="event-form-body"><input type="hidden" name="type_id" data-new-id="type">
      <label><span>${uiText("goals.event-forms-type.name")}</span><input name="name" required>${fieldError("name")}</label>
      <label><span>${uiText("goals.event-forms-type.purpose")}</span><textarea name="purpose" rows="2" required></textarea>${fieldError("purpose")}</label>
      <label><span>${uiText("goals.event-forms-type.general-category")}</span><select class="mw-select" name="semantic_family"><option value="">${uiText("goals.event-forms-type.no-category")}</option><option value="progress">${uiText("goals.event-forms-type.progress")}</option><option value="delivery">${uiText("goals.event-forms-type.delivery")}</option><option value="verification">${uiText("goals.event-forms-type.verify")}</option><option value="concern">${uiText("goals.event-forms-type.issues-risks")}</option><option value="observation">${uiText("goals.event-forms-type.observe")}</option><option value="custom">${uiText("goals.event-forms-type.custom")}</option></select></label>
      <div data-type-fields>${renderFieldRow()}</div>
      <button type="button" class="mw-btn mw-btn--secondary" data-add-type-field>${uiText("goals.event-forms-type.add-field")}</button>

      <p class="event-form-help">${uiText("goals.event-forms-type.keep-least-one-field")}</p></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-type.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-type.register-current-goal")}</button></footer></div>
    </form>`;
  }

  function renderTypeEditForms(doc: GoalEventDocumentView): string {
    return doc.types.map((type) => `<form class="event-form mw-form" data-event-form="type-edit" data-type-id="${escapeHtml(type.type_id)}" hidden>
      <header class="event-form-heading"><button type="button" class="mw-btn mw-btn--link" data-event-reader="planning">${uiText("goals.event-forms-type.back-record-templates")}</button><h2>${uiText("goals.event-forms-type.register-new-version")} · ${escapeHtml(type.name)}</h2>
      <p class="form-lead">${uiText("goals.event-forms-type.historical-events-stay-version-that-time-new-reports", { version: type.version + 1 })}</p></header>
      <div class="event-form-body"><input type="hidden" name="type_id" value="${escapeHtml(type.type_id)}">
      <input type="hidden" name="version" value="${type.version + 1}">
      <input type="hidden" name="semantic_family" value="${escapeHtml(type.semantic_family ?? "")}">
      <label><span>${uiText("goals.event-forms-type.name")}</span><input name="name" required value="${escapeHtml(type.name)}"></label>
      <label><span>${uiText("goals.event-forms-type.purpose")}</span><textarea name="purpose" rows="2" required>${escapeHtml(type.purpose)}</textarea></label>
      <div data-type-fields>${type.fields.map((field) => renderFieldRow(field)).join("")}</div>
      <button type="button" class="mw-btn mw-btn--secondary" data-add-type-field>${uiText("goals.event-forms-type.add-field")}</button></div>
      <div class="event-form-bottom"><p class="event-form-status" data-form-status role="status" hidden></p><footer class="event-form-actions mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-event-back>${uiText("goals.event-forms-type.cancel")}</button><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${uiText("goals.event-forms-type.save-new-revision")}</button></footer></div>
    </form>`).join("");
  }

  return {
    renderTypeForm,
    renderTypeEditForms,
  };
}

/** 事件文书的表单工厂：按文书种类分在 event-forms-*.ts，这里只组合，返回的方法与拆开前一致。 */
export function createEventDocumentForms(primitives: GoalsDocumentUiPrimitives) {
  const shared = createEventFormShared(primitives);
  const typeForms = createTypeForms(primitives, shared);
  const recordForms = createRecordForms(primitives, shared);
  const agreementForms = createAgreementForms(primitives, shared);
  return {
    ...recordForms,
    ...typeForms,
    ...agreementForms,
  };
}
