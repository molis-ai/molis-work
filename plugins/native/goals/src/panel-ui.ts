import { renderRequirementCount } from "./tree-ui.js";
import type { GoalPolicy } from "./contract/goals.js";
import { t as uiText, type StateRingState, renderStateRing, renderCollapsible } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type GoalDisplayStatus, type GoalPresentationState, sortGoalTreeItems } from "./tree-ui.js";
import type { GoalsTreeItem } from "./tree-ui.js";
import { visibleGoalStatus } from "./tree-ui.js";
import { createGoalStateExplainer, type GoalStatusTranslate } from "./goal-state-copy.js";
import { createGoalActionPresenter, GOAL_DISPLAY_STATUSES } from "./goal-state-copy.js";
import type { GoalsMomentumBoardView, GoalsMomentumItem, GoalsMomentumUiPrimitives } from "./momentum-ui.js";

export interface GoalsPolicyItem {
  goal: { goal_id: string };
  resolved_policy: GoalPolicy;
  event_document?: Pick<import("./event-document-ui.js").GoalEventDocumentView, "state" | "acceptance"> | null;
}

export interface GoalsPolicyUiPrimitives {
  escapeHtml(value: unknown): string;
  icon(name: "shield" | "folder"): string;
}

export function createPolicyRenderer(primitives: GoalsPolicyUiPrimitives) {
  const { escapeHtml, icon } = primitives;

function renderPolicyEditor(
  item: GoalsPolicyItem,
  options: { editGoal?: boolean } = { editGoal: true },
): string {
  const policy = item.resolved_policy;
  const requirements = item.event_document?.acceptance?.requirements;
  const summary = item.event_document && !requirements ? `<p>${uiText("goals.event-document-ui.requirements-not-read")}</p>`
    : requirements?.length ? `<ul>${requirements.map(requirement => `<li>${escapeHtml(requirement.statement)}</li>`).join("")}</ul>`
      : `<p>${uiText("goals.policy-ui.completion-requirements-have-not-been-defined-yet")}</p>`;
  return `<div class="policy-workbench">
    <section class="policy-effective"><header><span class="policy-effective-icon">${icon("shield")}</span><div><h3>${uiText("goals.policy-ui.effective-rules-now")}</h3><p>${uiText("goals.policy-ui.project-rules-checked-closure-goal-s-completion-requirements")}</p></div></header><dl><div><dt>${uiText("goals.policy-ui.confirmation")}</dt><dd><strong>${policy.human_approval ? uiText("goals.policy-ui.required") : uiText("goals.policy-ui.not-required")}</strong><small>${policy.human_approval ? uiText("goals.policy-ui.have-final-confirmation") : uiText("goals.policy-ui.no-final-user-approval-required")}</small></dd></div></dl></section>
    <section class="rule-summary" data-goal-policy-requirements><h3>${uiText("goals.policy-ui.goal-s-completion-requirements")}</h3>${summary}${options.editGoal ? `<button type="button" class="mw-btn mw-btn--link" data-event-reader="requirements">${uiText("goals.policy-ui.view-completion-requirements")}</button>` : ""}</section>
    <p class="policy-scope-note">${icon("folder")}<a href="__PROJECT_RULES_SETTINGS__">${uiText("goals.policy-ui.open-project-settings")}</a></p>
  </div>`;
}

  function renderProgressCheckSummary(policy: GoalsPolicyItem["resolved_policy"]): string {
    return `<div class="rule-summary"><h3>${uiText("goals.policy-ui.checks-still-required-before-completion")}</h3><ul><li>${policy.human_approval ? uiText("goals.policy-ui.need-approve-final-result") : uiText("goals.policy-ui.final-approval-not-required")}</li></ul></div>`;
  }
  return { renderPolicyEditor, renderProgressCheckSummary };
}

export const STATUS_MARKS: Record<GoalPresentationState, StateRingState> = {
    waiting_for_human: "answer", executing: "running", execution_blocked: "blocked", execution_pending: "idle",
    satisfied: "done", invalidated: "cancelled", trashed: "trashed", archived: "archived",
};
export const DISPLAY_STATUS_MARKS: Record<GoalDisplayStatus, StateRingState> = {
    continue: "ready", in_progress: "running", waiting_user: "answer", waiting: "waiting", blocked: "blocked", completed: "done", cancelled: "cancelled",
};

export type GoalStatusIcon = "status-todo" | "status-progress" | "status-waiting" | "status-needs-you" | "status-blocked" | "status-done" | "status-cancelled" | "waiting" | "user" | "tree" | "play" | "blocked" | "ready" | "completed" | "review" | "refresh" | "alert" | "archive" | "trash";
export interface GoalsStatusPrimitives {
    translate: GoalStatusTranslate;
    escapeHtml(value: string): string;
    icon(name: GoalStatusIcon): string;
}
export function createStatusRenderer(primitives: GoalsStatusPrimitives) {
    const { translate, escapeHtml } = primitives;
    const { explainWorkState } = createGoalStateExplainer(translate);
    const { goalDisplayStatusLabel } = createGoalActionPresenter(translate);
    function renderStatus(status: GoalPresentationState, attributes = "", labelAttributes = ""): string {
        const explanation = explainWorkState(status);
        return `<span class="mw-object-status mw-object-status--${status} goal-status goal-status--${status}"${attributes ? ` ${attributes}` : ""} title="${escapeHtml(explanation.meaning)}">${renderStateRing({ state: STATUS_MARKS[status] })}<span${labelAttributes ? ` ${labelAttributes}` : ""}>${escapeHtml(explanation.label)}</span></span>`;
    }
    function renderActionStatus(status: GoalDisplayStatus, attributes = "", labelAttributes = ""): string {
        const label = goalDisplayStatusLabel(status);
        return `<span class="mw-object-status mw-object-status--${status} goal-status goal-status--${status}"${attributes ? ` ${attributes}` : ""} title="${escapeHtml(label)}">${renderStateRing({ state: DISPLAY_STATUS_MARKS[status] })}<span${labelAttributes ? ` ${labelAttributes}` : ""}>${escapeHtml(label)}</span></span>`;
    }
    function renderVisibleGoalStatus(item: Pick<GoalsTreeItem, "status" | "display_status" | "presentation_status"> & { status_label?: string }, attributes = "", labelAttributes = ""): string {
        const status = visibleGoalStatus(item);
        if (status === "archived" || status === "trashed") {
            return renderStatus(status, attributes, labelAttributes);
        }
        const label = item.presentation_status === "pending_acceptance"
            ? uiText.text("goals.event-document-ui.needs-user-acceptance") : item.status_label ?? goalDisplayStatusLabel(status as GoalDisplayStatus);
        const state = DISPLAY_STATUS_MARKS[status as GoalDisplayStatus];
        return `<span class="mw-object-status mw-object-status--${status} goal-status goal-status--${status}"${attributes ? ` ${attributes}` : ""} title="${escapeHtml(label)}">${renderStateRing({ state })}<span${labelAttributes ? ` ${labelAttributes}` : ""}>${escapeHtml(label)}</span></span>`;
    }
    function visibleGoalStatusIcon(item: Pick<GoalsTreeItem, "status" | "display_status">): string {
        const status = visibleGoalStatus(item);
        return renderStateRing({ state: status === "archived" || status === "trashed"
            ? STATUS_MARKS[status]
            : DISPLAY_STATUS_MARKS[status] });
    }
    return { renderStatus, renderActionStatus, renderVisibleGoalStatus, visibleGoalStatusIcon };
}

export interface GoalsFactorsItem {
    goal: {
        goal_id: string;
    };
    relations: readonly {
        state: string;
    }[];
}
export interface GoalsFactorsContent {
    /** Trusted output from the existing owner contributions, never user HTML. */
    relationsHtml: string;
    policyHtml: string;
}
type FactorIcon = "link" | "shield";
export interface GoalsFactorsPrimitives {
    translate: GoalStatusTranslate;
    escapeHtml(value: string): string;
    icon(name: FactorIcon): string;
    renderFocusSectionDeck(cards: Array<{
        key: string;
        iconName: FactorIcon;
        title: string;
        description: string;
        body: string;
        count?: number;
        active?: boolean;
        triggerAttributes?: string;
        bodyClass?: string;
        bodyAttributes?: string;
    }>, label: string, className?: string, attributes?: string): string;
}
export function createFactorsRenderer(primitives: GoalsFactorsPrimitives) {
    const { escapeHtml, icon, renderFocusSectionDeck } = primitives;
    function renderGoalFactors(item: GoalsFactorsItem, content: GoalsFactorsContent): string {
        const goalId = escapeHtml(item.goal.goal_id);
        return `<section class="goal-factors" data-goal-section="factors">
    <header class="goal-factors-heading"><span>${icon("link")}</span><div><h2>${uiText("goals.factors-ui.relationships-constraints")}</h2><p>${uiText("goals.factors-ui.review-relationships-completion-rules-that-affect-goal-edit")}</p></div></header>
    ${renderFocusSectionDeck([
            {
                key: "relations", iconName: "link", title: uiText.text("goals.factors-ui.goal-relationships"), description: uiText.text("goals.factors-ui.hierarchy-dependencies-effects-other-goals"), count: item.relations.filter((relation) => relation.state !== "inactive").length, active: true,
                triggerAttributes: `id="goal-factor-tab-relations-${goalId}" role="tab" aria-selected="true" aria-controls="goal-factor-panel-relations-${goalId}" tabindex="0" data-goal-factor-tab="relations"`,
                bodyClass: "goal-factor-panel", bodyAttributes: `id="goal-factor-panel-relations-${goalId}" role="tabpanel" aria-labelledby="goal-factor-tab-relations-${goalId}" data-goal-factor-panel="relations"`,
                body: `<header><h3>${uiText("goals.factors-ui.goal-relationships")}</h3><p>${uiText("goals.factors-ui.see-what-goal-belongs-depends-which-other-goals")}</p></header>${content.relationsHtml}`,
            },
            {
                key: "rules", iconName: "shield", title: uiText.text("goals.factors-ui.work-rules"), description: uiText.text("goals.factors-ui.rules-execution-review-completion"),
                triggerAttributes: `id="goal-factor-tab-rules-${goalId}" role="tab" aria-selected="false" aria-controls="goal-factor-panel-rules-${goalId}" tabindex="-1" data-goal-factor-tab="rules"`,
                bodyClass: "goal-factor-panel", bodyAttributes: `id="goal-factor-panel-rules-${goalId}" role="tabpanel" aria-labelledby="goal-factor-tab-rules-${goalId}" data-goal-factor-panel="rules"`,
                body: `<header><h3>${uiText("goals.factors-ui.work-rules")}</h3><p>${uiText("goals.factors-ui.project-rules-checked-closure-goal-s-completion-requirements")}</p></header>${content.policyHtml}`,
            },
        ], uiText.text("goals.factors-ui.relationships-constraints"), "goal-factor-nav", `role="tablist"`)}
  </section>`;
    }
    return renderGoalFactors;
}

export interface GoalsDialogItem {
    status: GoalPresentationState;
    display_status?: GoalDisplayStatus;
    goal: {
        goal_id: string;
        title: string;
        priority: number;
        created_at: string;
    };
}
export interface GoalsDialogPrimitives {
    translate(text: string, values?: Record<string, string | number>): string;
    escapeHtml(value: string): string;
    icon(name: "trash" | "x" | "plus" | "info"): string;
}
export function createDialogsRenderer(primitives: GoalsDialogPrimitives) {
    const { escapeHtml, icon } = primitives;
    function renderGoalTrashDialog(): string {
        return `<dialog class="create-dialog goal-trash-dialog mw-dialog mw-dialog--alert" data-goal-trash-dialog aria-labelledby="goal-trash-dialog-title">
    <form method="dialog" class="dialog-shell mw-form mw-dialog__shell" data-goal-trash-form data-live-form="goal-trash">
      <header class="mw-form__header"><div><span class="dialog-icon dialog-icon--danger" data-goal-trash-icon>${icon("trash")}</span><div><h2 id="goal-trash-dialog-title" data-goal-trash-title>${uiText("goals.dialogs-ui.move-trash")}</h2><p data-goal-trash-description>${uiText("goals.dialogs-ui.confirm-goal-action")}</p></div></div><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-close-goal-trash aria-label="${uiText("goals.dialogs-ui.close")}">${icon("x")}</button></header>
      <div class="dialog-body mw-form__body">
        <p class="goal-trash-target"><strong data-goal-trash-target-title>${uiText("goals.dialogs-ui.no-goal-selected")}</strong><small data-goal-trash-target-id></small></p>
        <p class="goal-trash-note" data-goal-trash-note>${uiText("goals.dialogs-ui.can-be-undone-goal-history-kept-currently-active")}</p>
        <label class="mw-field"><span class="mw-field__label" data-goal-trash-reason-label>${uiText("goals.dialogs-ui.why-move")}</span><textarea class="mw-textarea" name="reason" rows="3" placeholder="${uiText("goals.dialogs-ui.say-why-goal-should-leave-everyday-list-now")}"></textarea></label>
        <p data-form-status role="status" hidden></p>
        <p class="form-error mw-alert mw-alert--danger" data-goal-trash-error role="alert" hidden></p>
      </div>
      <footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-close-goal-trash>${uiText("goals.dialogs-ui.cancel")}</button><button class="mw-btn mw-btn--danger" type="submit" data-goal-trash-submit>${uiText("goals.dialogs-ui.move-trash")}</button></footer>
    </form>
  </dialog>`;
    }
    function renderCreateDialog(goals: GoalsDialogItem[]): string {
        const options = sortGoalTreeItems(goals)
            .map((item) => `<option value="${escapeHtml(item.goal.goal_id)}" data-goal-name="${escapeHtml(item.goal.title)}">${escapeHtml(item.goal.title)} · ${escapeHtml(item.goal.goal_id)}</option>`)
            .join("");
        const dependencyOptions = sortGoalTreeItems(goals)
            .map((item) => `<label class="goal-choice"><input type="checkbox" name="dependency_goal_ids" value="${escapeHtml(item.goal.goal_id)}" data-goal-name="${escapeHtml(item.goal.title)}"><span><strong>${escapeHtml(item.goal.title)}</strong><small>${escapeHtml(item.goal.goal_id)}</small></span></label>`)
            .join("");
        return `<dialog class="create-dialog mw-dialog mw-dialog--form" data-create-dialog aria-labelledby="create-dialog-title">
    <form method="dialog" class="dialog-shell mw-form mw-dialog__shell" data-create-form>
      <header class="mw-form__header"><h2 id="create-dialog-title">${uiText("goals.dialogs-ui.new-goal")}</h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-close-create aria-label="${uiText("goals.dialogs-ui.close")}">${icon("x")}</button></header>
      <div class="dialog-body mw-form__body">
        <div class="create-compose">
          <input class="create-compose-title" data-plain-field name="title" required autocomplete="off" placeholder="${uiText("goals.dialogs-ui.what-do-want-make-real")}" aria-label="${uiText("goals.dialogs-ui.goal-title")}">
          <p class="create-compose-example" data-create-example>${uiText("goals.dialogs-ui.example-new-user-knows-what-do-next-right")}</p>
          <textarea class="create-compose-outcome" data-plain-field data-fit name="outcome" rows="2" placeholder="${uiText("goals.dialogs-ui.what-will-be-different-once-done-can-leave")}" aria-label="${uiText("goals.dialogs-ui.result-want")}"></textarea>
        </div>
        <p data-form-status role="status" hidden></p>
        ${renderCollapsible({ summary: uiText.text("goals.dialogs-ui.notes-placement-priority"), className: "form-disclosure create-more", body: `
        <section class="create-more-group">
          <label class="mw-field"><span class="mw-field__label">${uiText("goals.dialogs-ui.why-do")}</span><textarea class="mw-textarea" name="why" rows="2" placeholder="${uiText("goals.dialogs-ui.why-problem-worth-solving-now")}"></textarea></label>
          <label class="mw-field"><span class="mw-field__label">${uiText("goals.dialogs-ui.how-works")}</span><textarea class="mw-textarea" name="business_logic" rows="3" placeholder="${uiText("goals.dialogs-ui.explain-practical-flow-boundaries-plain-language")}"></textarea></label>
          <label class="mw-field"><span class="mw-field__label">${uiText("goals.dialogs-ui.acceptance-criteria")} <small>${uiText("goals.dialogs-ui.one-per-line-can-be-filled-later")}</small></span><textarea class="mw-textarea" name="acceptance_criteria" rows="3" placeholder="${uiText("goals.dialogs-ui.example-goal-can-be-created-appears-left-tree")}"></textarea></label>
        </section>
        <section class="create-more-group" aria-labelledby="parent-relation-title">
          <h3 id="parent-relation-title">${uiText("goals.dialogs-ui.which-larger-goal-does-belong")} <small>${uiText("goals.dialogs-ui.optional")}</small></h3>
          <p id="parent-relation-hint">${uiText("goals.dialogs-ui.means-part-that-goal-only-decides-tree-placement")}</p>
          <label class="mw-field"><select class="mw-select" name="parent_goal_id" aria-label="${uiText("goals.dialogs-ui.parent-goal")}" aria-describedby="parent-relation-hint parent-relation-preview"><option value="">${uiText("goals.dialogs-ui.stand-alone-goal-no-parent")}</option>${options}</select></label>
          <p class="relation-preview" id="parent-relation-preview" data-parent-preview>${uiText("goals.dialogs-ui.preview-new-goal-will-appear-tree-its-own")}</p>
        </section>
        <fieldset class="create-more-group relation-field mw-fieldset" aria-describedby="dependency-relation-hint dependency-relation-preview">
          <legend>${uiText("goals.dialogs-ui.which-goals-must-finish-before-one-can-close")} <small>${uiText("goals.dialogs-ui.optional")}</small></legend>
          <p id="dependency-relation-hint">${uiText("goals.dialogs-ui.choose-only-when-other-result-actually-required-before")}</p>
          <div class="goal-choice-list">${dependencyOptions}</div>
          <p class="relation-preview" id="dependency-relation-preview" data-dependency-preview>${uiText("goals.dialogs-ui.preview-there-no-execution-prerequisite-goal-can-move")}</p>
        </fieldset>
        <section class="create-more-group">
          <div class="field-row field-row--split"><label class="mw-field"><span class="mw-field__label">${uiText("goals.dialogs-ui.goal-id")} <small>${uiText("goals.dialogs-ui.optional")}</small></span><input class="mw-input" name="goal_id" autocomplete="off" placeholder="${uiText("goals.dialogs-ui.generated-if-empty")}"></label><label class="mw-field"><span class="mw-field__label">${uiText("goals.dialogs-ui.priority")}</span><input class="mw-input" name="priority" type="number" min="0" max="100" value="50"></label></div>
        </section>
        ` })}
        <p class="form-error mw-alert mw-alert--danger" data-create-error role="alert" hidden></p>
      </div>
      <footer class="mw-form__footer"><kbd class="dialog-submit-hint" aria-hidden="true">⌘<span>↵</span></kbd><button class="mw-btn mw-btn--secondary" type="button" data-close-create>${uiText("goals.dialogs-ui.cancel")}</button><button class="mw-btn mw-btn--primary" type="submit" data-create-submit>${uiText("goals.dialogs-ui.create-goal")}</button></footer>
    </form>
  </dialog>`;
    }
    return { renderGoalTrashDialog, renderCreateDialog };
}

const KANBAN_CARET = `<svg class="goal-kanban-caret" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M6.8 4.9 10.6 8 6.8 11.1z"/></svg>`;
export function createKanbanRenderer(primitives: GoalsMomentumUiPrimitives) {
  const { translate: readText, escapeHtml, renderVisibleGoalStatus } = primitives;
  const { goalDisplayStatusLabel } = createGoalActionPresenter(readText);

  function renderGoalKanban(view: GoalsMomentumBoardView, selectedGoalId: string, items: readonly GoalsMomentumItem[]): string {
    const byId = new Map(items.map((item) => [item.goal.goal_id, item]));
    const hasReview = items.some(item => item.presentation_status === "pending_acceptance");
    const columns = GOAL_DISPLAY_STATUSES.map((status) => {
      const name = hasReview && status === "waiting_user" ? uiText.text("goals.reading.handling") : goalDisplayStatusLabel(status);
      const columnItems = sortGoalTreeItems(items.filter((item) => visibleGoalStatus(item) === status));
      const mark = renderStateRing({ state: DISPLAY_STATUS_MARKS[status] });
      const cards = columnItems.map((entry) => {
        const parent = view.snapshot.relations.find((relation) => relation.state === "active" && relation.type === "part_of" && relation.from_goal_id === entry.goal.goal_id);
        const parentTitle = parent ? byId.get(parent.to_goal_id)?.goal.title : "";
        const selected = entry.goal.goal_id === selectedGoalId;
        const complete = entry.display_status === "completed";
        // A Goal that is done or called off steps back (decision 63), its card still opens.
        const dimmed = complete || entry.display_status === "cancelled";
        return `<article tabindex="0" role="button" data-kanban-card data-goal-id="${escapeHtml(entry.goal.goal_id)}" data-craft-land="goal:${escapeHtml(entry.goal.goal_id)}" class="goal-kanban-card${complete ? " is-complete" : ""}${selected ? " is-selected" : ""}"${dimmed ? " data-dimmed" : ""} draggable="false" aria-label="${escapeHtml(uiText.text("goals.kanban-ui.open-goal-title", { title: entry.goal.title }))}">
        <span class="goal-kanban-status" aria-hidden="true">${mark}</span>
        <strong>${escapeHtml(entry.goal.title)}</strong>
        <span class="goal-kanban-card-outcome">${escapeHtml(entry.action_summary || entry.goal.outcome || uiText.text("goals.kanban-ui.expected-result-has-not-been-defined"))}</span>
        <div class="goal-kanban-card-meta">${renderVisibleGoalStatus(entry)}${renderRequirementCount(entry)}${parentTitle ? `<small>${escapeHtml(uiText.text("goals.kanban-ui.part-title", { title: parentTitle }))}</small>` : ""}</div>
      </article>`;
      }).join("");
      return `<section class="goal-kanban-column" data-kanban-column="${status}" aria-label="${escapeHtml(name)}">
      <details${columnItems.length ? " open" : ""} data-kanban-group>
        <summary><span class="goal-kanban-chevron" aria-hidden="true">${KANBAN_CARET}</span><span class="goal-kanban-status" aria-hidden="true">${mark}</span><span class="goal-kanban-group-name">${escapeHtml(name)}</span><span class="goal-kanban-count">${columnItems.length}</span></summary>
        <div data-kanban-cards>${cards || `<p class="goal-kanban-empty">${escapeHtml(uiText.text("goals.kanban-ui.no-goals"))}</p>`}</div>
      </details>
    </section>`;
    }).join("");
    return `<section class="goal-kanban" data-goal-kanban aria-label="${uiText("goals.kanban-ui.board")}">
      <div class="goal-kanban-board">${columns}</div>
    </section>`;
  }

  return { renderGoalKanban };
}
