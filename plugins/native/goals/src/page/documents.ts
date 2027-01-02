import type { GoalsInputBinding, GoalsDocumentView, GoalsDocumentView as WebGoalView } from "../document-model.js";
import type { GoalsDecisionEvent } from "../decision-ui.js";
import { type GoalPresentationState, sortGoalTreeItems } from "../tree-ui.js";
import type { BoardSnapshot } from "../contract/goals.js";
import { UI_ITEM_TITLE_LIMIT, type UiStageArtifactLink } from "@molis-ai/molis-work-contracts/platform/ui";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { GOALS_PLUGIN_ID } from "../identity.js";
import { GOAL_INPUT_REVIEW_CHANGE, GOAL_MATERIAL_SNAPSHOT_SOURCE } from "../contract/goal-event-state.js";
import { t as uiText, icon, type PluginIconName, escapeHtml, safeJsonScriptLiteral } from "@molis-ai/molis-work-plugin-sdk/ui";
import { findGoalsFragmentItem, goalsReadCollection, type GoalsFragmentItem, type GoalsPageCollections, type GoalDocumentCollection } from "../document-routes.js";
import { GOAL_DISPLAY_STATUSES } from "../goal-state-copy.js";
import { createGoalStateExplainer } from "../goal-state-copy.js";
import { createTreeRenderer } from "../tree-ui.js";
import { createPolicyRenderer } from "../panel-ui.js";
import { createProposalRenderer } from "../proposal-ui.js";
import { createRelationRenderer } from "../relation-ui.js";
import { createContextRenderer } from "../context-ui.js";
import { createMomentumRenderer } from "../momentum-ui.js";
import { createStatusRenderer } from "../panel-ui.js";
import { buildDecisionGroups, countGoalDecisions } from "../decision-ui.js";
import { buildGoalsNavigationItems } from "../collection-model.js";
import { goalRelationLabel } from "../view-models.js";
import { findGoalTreeItem, goalWorkSatisfied, partOfChildViews } from "../tree-ui.js";
import { createDocumentRenderer } from "../document-ui.js";
import { createDialogsRenderer } from "../panel-ui.js";
import { createFactorsRenderer } from "../panel-ui.js";

/** Goals view assembled from the authorized stage data and the frame’s project context. */
export interface GoalsPageView {
  snapshot: BoardSnapshot;
  project: { project_id: string; display_name: string } | null;
  /** Empty only for in-process test fixtures; normal Web URLs are project-scoped. */
  route_prefix: string;
  demo: boolean;
  active_goal_id: string | null;
  goals: GoalsDocumentView[];
  archived_goals: GoalsDocumentView[];
  trashed_goals: GoalsDocumentView[];
  counts: Record<GoalPresentationState, number>;
  input_bindings: GoalsInputBinding[];
  events: GoalsDecisionEvent[];
}

export type GoalsTranslate = (text: string, values?: Record<string, string | number>) => string;

/** Browser composition reads the active locale and structured page context from the public SDK. */
export interface GoalsPagePorts<TView> {
  proposalReviewVersion: (proposalId: string) => string;
  eventReviewVersion: (goalId: string) => string;
  readText: GoalsTranslate;
  currentLocale: () => string;
  formatDate: (value: string | null | undefined) => string;
  renderList: (values: string[], empty: string) => string;
  prefixLocalLinks: (html: string, routePrefix: string) => string;
  /** An Artifacts reference, as a chip. */
  renderReference: (value: string, label?: string) => string;
  /** The kinds a Goal's inputs offer to make new, from the plugins the page shows. */
  creatableKinds: (view: TView) => readonly GoalInputsCreatableKind[];
}

/**
 * A Goal's inputs in one place (specs/artifact-positioning 五.1, 「合成一种入口」): materials it follows as they change
 * (bound work objects) and versions it fixed (成果 taken as input), one list and one 「加输入」. New materials can still be
 * created straight into the project; plugin objects are filled in by the placement client from their owners. A source an assistant,
 * an Agent, a workflow or an MCP client only proposed reads 「待确认」 and carries 「认可」: the person decides it here.
 */
interface GoalInputsItem {
  readonly goal: { readonly goal_id: string };
  readonly input_bindings: ReadonlyArray<{ readonly binding_id: string; readonly source_type: string; readonly source_ref: string; readonly input_name: string;
    readonly state: string; readonly reason: string; readonly snapshot_digest?: string | null }>;
  /** Versions in the 成果库 this Goal takes as input (`goal.input`), and those only proposed as one. */
  readonly artifact_inputs?: readonly UiStageArtifactLink[];
}

interface GoalInputsPrimitives {
  readText: (text: string, values?: Record<string, string | number>) => string;
  escapeHtml: (value: unknown) => string;
}

/** A kind the project can make new for a Goal: a station of a plugin it shows, with the title that plugin's view declares (`creates`). */
export interface GoalInputsCreatableKind {
  readonly station: string;
  readonly title: string;
  readonly label?: string;
  /** The plugin that declared the create station. */
  readonly plugin_id: string;
}

/** The rows a Goal's inputs and the deliverables proposed for it share: what waits for the person says so and carries the answer. */
function goalLinkRows(goal_id: string, escapeHtml: GoalInputsPrimitives["escapeHtml"]) {
  const goalRoute = escapeHtml(`/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${encodeURIComponent(goal_id)}`);
  // The buttons carry what they ask of the Goal's own route and what to say when it fails; one client handler serves them (placement.ts).
  const button = (action: "accept" | "remove", post: string, body: unknown, label: string, fail: string, done = "") => `<button type="button" class="mw-btn mw-btn--${action === "accept" ? "secondary" : "ghost"} mw-btn--sm" data-placement-input-${action === "accept" ? "accept" : "release"} data-placement-input-post="${goalRoute}/${post}" data-placement-input-body="${escapeHtml(JSON.stringify(body))}" data-placement-input-fail="${escapeHtml(fail)}"${done ? ` data-placement-input-done="${escapeHtml(done)}"` : ""}>${escapeHtml(label)}</button>`;
  const remove = (post: string, body: unknown) => button("remove", post, body, uiText.text("goals.inputs.remove"), uiText.text("goals.inputs.couldn-t-remove"));
  const accept = (post: string, body: unknown, label = uiText.text("goals.inputs.accept-input")) => `<span class="goal-input-answer">${button("accept", post, body, label, uiText.text("goals.inputs.couldn-t-accept"), uiText.text("goals.inputs.confirmed"))}</span>`;
  const pending = `<span class="goal-input-mode" data-placement-input-state="proposed">${uiText("goals.inputs.pending-confirmation")}</span>`;
  /** One exact version in the 成果库. `answer` is drawn only while it waits. */
  const version = (input: UiStageArtifactLink, answer: string, actions: string) => {
    const path = `/artifacts/versions/${encodeURIComponent(input.version_uuid)}`, title = input.title ?? uiText.text("goals.inputs.fixed-this-version");
    const pinned = input.version == null ? uiText.text("goals.inputs.fixed-this-version") : uiText.text("goals.inputs.fixed-version-version", { version: input.version });
    // The reference stays when the version cannot be read; it is never swapped for a later one.
    const note = { available: "", unavailable: uiText.text("goals.inputs.version-unavailable"), archived: uiText.text("goals.inputs.version-archived"), missing: uiText.text("goals.inputs.version-can-t-be-found") }[input.state];
    return `<article class="placement-linked-material goal-input-fixed${input.proposed ? " goal-input-waiting" : ""}" data-version-uuid="${escapeHtml(input.version_uuid)}" data-placement-input-fixed><div><a href="#" data-workbench-item-plugin="artifacts" data-workbench-item-id="${escapeHtml(path)}" data-workbench-item-title="${escapeHtml(title.length <= UI_ITEM_TITLE_LIMIT ? title : pinned)}"><strong>${escapeHtml(title)}</strong></a><span class="goal-input-mode" data-placement-input-mode="fixed">${escapeHtml(pinned)}</span>${input.proposed ? pending : ""}${note ? `<small>${escapeHtml([note, input.reason].filter(Boolean).join(" · "))}</small>` : ""}${input.proposed ? "<small data-goal-proposal hidden></small>" : ""}</div>${input.proposed ? answer : ""}<span class="placement-linked-material-actions">${actions}</span></article>`;
  };
  return { accept, remove, pending, version };
}

export function renderGoalInputsHtml(item: GoalInputsItem, { escapeHtml }: GoalInputsPrimitives, creatable: readonly GoalInputsCreatableKind[]): string {
  const goalId = escapeHtml(item.goal.goal_id);
  const { accept, remove, pending, version } = goalLinkRows(item.goal.goal_id, escapeHtml);
  const follows = `<span class="goal-input-mode" data-placement-input-mode="live">${uiText("goals.inputs.follow-original")}</span>`;
  const live = item.input_bindings.filter((binding) => binding.state !== "inactive").map((binding) => {
    const answered = (action: "accept" | "remove") => ({ binding_id: binding.binding_id, action });
    // What only waits for the person says so in place of how it is followed; accepting it is Goals' own button, opening and removing it are the row's as ever.
    const waits = binding.state === "proposed";
    const mode = (settled: string) => waits ? pending : settled;
    const answer = waits ? accept("inputs", answered("accept")) : "";
    // A version of a project-folder file the platform's materials service fixed: the Goal keeps only its version; the placement client asks
    // whether the person can still read it, and nothing of its path is on the page.
    if (binding.source_type === GOAL_MATERIAL_SNAPSHOT_SOURCE) {
      return `<article class="placement-linked-material goal-input-fixed${waits ? " goal-input-waiting" : ""}" data-placement-snapshot="${escapeHtml(binding.source_ref)}"><div><strong>${escapeHtml(binding.input_name)}</strong>${mode(`<span class="goal-input-mode" data-placement-input-mode="fixed">${uiText("goals.inputs.fixed-this-version")}</span>`)}<small data-placement-snapshot-state></small></div>${answer}<span class="placement-linked-material-actions">${remove("inputs", answered("remove"))}</span></article>`;
    }
    if (binding.source_type === "plugin_object") {
      let subject: [string, string] | null = null;
      try { const value = JSON.parse(binding.source_ref); if (Array.isArray(value) && value.length === 2) subject = [String(value[0]), String(value[1])]; } catch { subject = null; }
      if (!subject) return "";
      const review = subject[0] === WORKSPACE_FILE_SUBJECT_KIND && binding.state === "confirmed" && binding.snapshot_digest
        ? ` data-placement-source-review-action="${escapeHtml(JSON.stringify({ capability_id: GOAL_INPUT_REVIEW_CHANGE, provider_id: GOALS_PLUGIN_ID }))}" data-placement-source-review-draft="${escapeHtml(JSON.stringify({ goal_id: item.goal.goal_id }))}"` : "";
      return `<article class="placement-linked-material${waits ? " goal-input-waiting" : ""}" data-placement-material data-placement-kind="${escapeHtml(subject[0])}" data-placement-id="${escapeHtml(subject[1])}" data-placement-target-kind="goal" data-placement-target-id="${goalId}" data-placement-input-binding="${escapeHtml(binding.binding_id)}" data-placement-input-digest="${escapeHtml(binding.snapshot_digest ?? "")}"${review} data-goal-id="${goalId}"><div><strong>${escapeHtml(binding.input_name)}</strong>${mode(follows)}<small data-placement-material-state>${escapeHtml(uiText.text("goals.inputs.loading"))}</small></div>${answer}<span class="placement-linked-material-actions"></span></article>`;
    }
    return "";
  });
  const fixed = (item.artifact_inputs ?? []).map((input) => {
    const reference = { version_uuid: input.version_uuid };
    return version(input, accept("artifact-inputs", { reference, used: true }), remove("artifact-inputs", { reference, used: false }));
  });
  const rows = [...live, ...fixed].join("");
  // The button carries the declared title; the placement client names a new object and its card from it, so no table by plugin lives there.
  const create = creatable.map(({ station, title, label }) => `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-placement-create="${escapeHtml(station)}" data-placement-create-title="${escapeHtml(title)}" data-placement-target-kind="goal" data-placement-target-id="${goalId}" data-goal-id="${goalId}">${escapeHtml(label ?? title)}</button>`).join("");
  return `<section class="placement-linked-materials" data-placement-linked-materials data-placement-goal-materials data-goal-inputs data-goal-id="${goalId}"><h3>${uiText("goals.inputs.inputs")}</h3>
    <div class="placement-linked-create"><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-placement-input-add data-placement-target-kind="goal" data-placement-target-id="${goalId}">${uiText("goals.inputs.add-input")}</button>${create ? `<span>${uiText("goals.inputs.create-goal")}</span>${create}` : ""}</div>
    ${rows ? `<div class="bound-list">${rows}</div>` : `<p class="empty-row">${uiText("goals.inputs.no-inputs-yet")}</p>`}
    <p class="placement-linked-hint">${uiText("goals.inputs.follow-original-goal-sees-now-fix-version-goal")}</p></section>`;
}

/**
 * What the Goal hands in: the versions still waiting for the person, answered like a waiting input, then the ones handed in. The page
 * counts from this section as the answers change it; `data-handed-in` is how many `handedInHtml` draws.
 */
function renderGoalDeliverablesHtml(item: { readonly goal: { readonly goal_id: string }; readonly artifact_embed_html?: string; readonly artifact_outputs?: number;
  readonly artifact_proposed_outputs?: readonly UiStageArtifactLink[] }, escapeHtml: GoalInputsPrimitives["escapeHtml"]): string {
  const proposed = item.artifact_proposed_outputs ?? [], handedInHtml = item.artifact_embed_html ?? "";
  if (!proposed.length && !handedInHtml) return "";
  const { accept, remove, version } = goalLinkRows(item.goal.goal_id, escapeHtml);
  const rows = proposed.map((output) => {
    const reference = { version_uuid: output.version_uuid };
    return version(output, accept("deliverables", { reference, delivered: true }, uiText.text("goals.documents.accept-deliverable")), remove("deliverables", { reference, delivered: false }));
  }).join("");
  return `<section data-goal-deliverables data-handed-in="${item.artifact_outputs ?? 0}"><h3>${uiText("goals.documents.deliverable")}</h3>${rows ? `<div class="bound-list">${rows}</div>` : ""}${handedInHtml}</section>`;
}

export interface FocusSectionCardOptions {
  key: string;
  iconName: PluginIconName;
  title: string;
  description: string;
  body: string;
  active?: boolean;
  count?: number | null;
  cardClass?: string;
  cardId?: string;
  cardAttributes?: string;
  bodyClass?: string;
  triggerAttributes?: string;
  bodyAttributes?: string;
}


export function createFocusSections(primitives: {
  readText: (text: string) => string;
  escapeHtml: (value: unknown) => string;
}) {
  const { escapeHtml } = primitives;
function subsectionHeading(iconName: PluginIconName, title: string, description = ""): string {
  return `<header class="subsection-heading"><span>${icon(iconName)}</span><div><h3>${escapeHtml(uiText.text(title))}</h3>${
    description ? `<p>${escapeHtml(uiText.text(description))}</p>` : ""
  }</div></header>`;
}

function renderFocusSectionCard(options: FocusSectionCardOptions): string {
  const active = options.active === true;
  const cardId = options.cardId ? ` id="${escapeHtml(options.cardId)}"` : "";
  const cardClass = options.cardClass ? ` ${options.cardClass}` : "";
  const count = options.count == null ? "" : `<small class="focus-section-card-count">${options.count}</small>`;
  return `<article${cardId} class="focus-section-card${cardClass}${active ? " is-active" : ""}" data-focus-section-card="${escapeHtml(options.key)}" ${options.cardAttributes ?? ""}>
    <button class="focus-section-card-trigger" type="button" aria-expanded="${active ? "true" : "false"}" data-focus-section-trigger="${escapeHtml(options.key)}" ${options.triggerAttributes ?? ""}>
      <span class="focus-section-card-icon">${icon(options.iconName)}</span>
      <span class="focus-section-card-copy"><strong>${escapeHtml(options.title)}</strong><small>${escapeHtml(options.description)}</small></span>
      ${count}<span class="focus-section-card-caret">${icon("chevron-right")}</span>
    </button>
  </article>`;
}

function renderFocusSectionBody(options: FocusSectionCardOptions): string {
  const active = options.active === true;
  const bodyClass = `${options.cardClass ? ` ${options.cardClass}` : ""}${options.bodyClass ? ` ${options.bodyClass}` : ""}`;
  return `<div class="focus-section-card-reveal${bodyClass}${active ? " is-active" : ""}" data-focus-section-body="${escapeHtml(options.key)}" aria-hidden="${active ? "false" : "true"}"${active ? "" : " inert"} ${options.bodyAttributes ?? ""}>
    <div class="focus-section-card-content">${options.body}</div>
  </div>`;
}

function renderFocusSectionDeck(cards: FocusSectionCardOptions[], label: string, className = "", attributes = ""): string {
  return `<section class="focus-section-deck${className ? ` ${className}` : ""}" aria-label="${escapeHtml(label)}" data-focus-section-deck>
    <div class="focus-section-card-row" data-focus-section-card-row ${attributes}>${cards.map(renderFocusSectionCard).join("")}</div>
    <div class="focus-section-stage" data-focus-section-stage>${cards.map(renderFocusSectionBody).join("")}</div>
  </section>`;
}


  return { subsectionHeading, renderFocusSectionDeck };
}

interface FragmentView<TItem extends GoalsFragmentItem> extends GoalsPageCollections<TItem> {
  route_prefix: string;
}
export interface GoalsFragmentRenderers<TItem extends GoalsFragmentItem, TView extends FragmentView<TItem>> {
  document: (item: TItem, view: TView) => string;
  trash: (item: TItem) => string;
  momentum: (view: TView, goalId: string, items: readonly TItem[]) => string;
  prefixLinks: (html: string, routePrefix: string) => string;
}

/** Compose owner output; no templates, event ledger algorithm, HTTP or permission decisions. */
export function createGoalsFragmentRenderer<TItem extends GoalsFragmentItem, TView extends FragmentView<TItem>>(
  owners: GoalsFragmentRenderers<TItem, TView>,
) {
  const prefix = (html: string, view: TView) => owners.prefixLinks(html, view.route_prefix);
  return {
    renderGoalDocumentFragment(view: TView, goalId: string, collection: GoalDocumentCollection = "current"): string | null {
      const item = findGoalsFragmentItem<TItem>(view, goalId, collection);
      if (!item) return null;
      return prefix(collection === "trash" ? owners.trash(item) : owners.document(item, view), view);
    },
    renderMolisWorkMomentumFragment(view: TView, goalId: string, collection: GoalDocumentCollection = "current"): string | null {
      if (collection === "trash") return null;
      return prefix(owners.momentum(view, goalId, goalsReadCollection<TItem>(view, collection)), view);
    },
  };
}

/** What the Goal chrome writes with: the page's words, its escaping and its icons. */
export interface GoalChromePrimitives {
  readText: (text: string, values?: Record<string, string | number>) => string;
  escapeHtml: (value: unknown) => string;
  icon: (name: PluginIconName) => string;
}

/**
 * The open Goal's bar: the way back, named for where the person came from (the page writes the name, 「‹ 列表」 by default), and the
 * Goal's 「···」, which the page moves here from the document it opens. The title is the document's own heading.
 */
export function renderImmersiveGoalHeader(primitives: GoalChromePrimitives): string {
  const { escapeHtml, icon } = primitives;
  const place = uiText.text("goals.workbench-stage.list");
  return `<header class="goal-node-toolbar"><button class="mw-btn mw-btn--ghost mw-btn--sm goal-node-back" type="button" data-goal-collapse aria-label="${uiText("goals.chrome.back-to", { place })}" title="${uiText("goals.chrome.back-to", { place })}">${icon("chevron-left")}<span data-goal-back-label>${escapeHtml(place)}</span></button>
    <div class="goal-pager" data-goal-pager hidden>
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only" data-goal-previous aria-label="${uiText("goals.reading.previous")}" title="${uiText("goals.reading.previous")}">${icon("chevron-up")}</button>
      <span class="mw-num" data-goal-position></span>
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only" data-goal-next aria-label="${uiText("goals.reading.next")}" title="${uiText("goals.reading.next")}">${icon("chevron-down")}</button>
    </div><div class="goal-node-end" data-goal-bar-end></div>
  </header>`;
}

export function renderGoalDetailsAside(documentHtml: string): string {
  return `<aside class="goal-details-aside" data-goal-details-aside>
      ${documentHtml}
    </aside>`;
}

/** Build the renderers for the current frame and its locale. */
export function createGoalsRenderers<TView extends GoalsPageView>(
  ports: Pick<GoalsPagePorts<TView>, "readText" | "currentLocale" | "renderList" | "renderReference" | "proposalReviewVersion">,
) {
  const { readText, currentLocale, renderList } = ports;
  const { subsectionHeading, renderFocusSectionDeck } = createFocusSections({ readText, escapeHtml });
  const { renderGoalTreeProposalDecision, renderGoalTreeProposalList } = createProposalRenderer({ proposalReviewVersion: ports.proposalReviewVersion, translate: readText, escapeHtml, icon, renderList });
  const { explainWorkState, explainParentCompletion } = createGoalStateExplainer(readText);
  function renderReference(value: string, label = value): string {
    return ports.renderReference(value, label);
  }

  const { renderStatus, renderActionStatus, renderVisibleGoalStatus, visibleGoalStatusIcon } = createStatusRenderer({ translate: readText, escapeHtml, icon });

  function sortGoals(items: WebGoalView[]): WebGoalView[] {
    return sortGoalTreeItems(items);
  }

  const goalsTreeRenderer = createTreeRenderer({
    translate: readText, escapeHtml, icon, presentationLocale: currentLocale,
    renderStatus, renderActionStatus, renderVisibleGoalStatus, displayStatuses: GOAL_DISPLAY_STATUSES,
  });
  const { renderGoalMomentum, renderMomentumPlaceholder, renderGoalKanban } = createMomentumRenderer({
    translate: readText, escapeHtml, currentLocale, icon, renderVisibleGoalStatus,
  });
  const goalsRelationRenderer = createRelationRenderer({ translate: readText, escapeHtml, icon });

  function renderRelations(item: WebGoalView, view: TView, editable = true): string {
    return goalsRelationRenderer.renderRelations(item, view, editable);
  }

  const { renderChildProgress, renderContractCoverage } = createContextRenderer({
    translate: readText, escapeHtml, icon, currentLocale,
    subsectionHeading, explainWorkState, explainParentCompletion,
  });
  const { renderPolicyEditor } = createPolicyRenderer({ escapeHtml, icon });

  return {
    renderFocusSectionDeck, renderGoalTreeProposalDecision, renderGoalTreeProposalList, explainWorkState, renderReference,
    renderStatus, renderVisibleGoalStatus, visibleGoalStatusIcon, sortGoals, goalsTreeRenderer,
    renderGoalMomentum, renderMomentumPlaceholder, renderGoalKanban, renderRelations, renderChildProgress, renderContractCoverage,
    renderPolicyEditor,
  };
}

/** A Goal's document, its fragments and dialogs, composed from the Goals owners' renderers. */
export function createGoalsDocuments<TView extends GoalsPageView>(
  ports: Pick<GoalsPagePorts<TView>, "readText" | "formatDate" | "prefixLocalLinks" | "creatableKinds" | "eventReviewVersion">
    & { goals: ReturnType<typeof createGoalsRenderers<TView>> },
) {
  const { readText, formatDate, prefixLocalLinks, goals, creatableKinds } = ports;
  const {
    renderFocusSectionDeck, renderGoalTreeProposalDecision,
    renderStatus, renderVisibleGoalStatus, visibleGoalStatusIcon,
    renderGoalMomentum, renderGoalKanban, renderRelations, renderChildProgress, renderContractCoverage, renderPolicyEditor,
  } = goals;

  function clientData(view: TView) {
    const summarize = (items: WebGoalView[]) => buildGoalsNavigationItems(
      items, goalId => partOfChildViews(goalId, view), visibleGoalStatusIcon,
    );
    return {
      snapshot: {
        board: { project_id: view.snapshot.board.project_id },
        cursor: view.snapshot.cursor,
      },
      project: view.project,
      active_goal_id: view.active_goal_id,
      goals: summarize(view.goals),
      archived_goals: summarize(view.archived_goals),
      trashed_goals: summarize(view.trashed_goals),
    };
  }
  const dataJson = (view: TView): string => safeJsonScriptLiteral(clientData(view));

  const goalsFactorsRenderer = createFactorsRenderer({ translate: readText, escapeHtml, icon, renderFocusSectionDeck });

  function renderGoalFactors(item: WebGoalView, view: TView): string {
    return goalsFactorsRenderer(item, {
      relationsHtml: renderRelations(item, view, Boolean(item.event_document?.state.owner)),
      policyHtml: renderPolicyEditor(item),
    });
  }

  const goalsDocumentRenderer = createDocumentRenderer({
    eventReviewVersion: ports.eventReviewVersion,
    translate: readText, escapeHtml, icon, formatDate, renderVisibleGoalStatus, renderStatus,
  });

  const { renderTrashGoalDocument } = goalsDocumentRenderer;

  /** The Goal's inputs, followed and fixed, in one list with one 「加输入」 (goal-inputs-html.ts). */
  function renderInputBindingsHtml(item: WebGoalView, view: TView): string {
    return renderGoalInputsHtml(item, { readText, escapeHtml }, creatableKinds(view));
  }

  function renderGoalDecisionHtml(item: WebGoalView, view: TView): string {
    const group = buildDecisionGroups(view).find((entry) => entry.item?.goal.goal_id === item.goal.goal_id);
    if (!group?.goalTreeProposals.length) return "";
    return group.goalTreeProposals.map((proposal) => renderGoalTreeProposalDecision(proposal, view)).join("");
  }

  /** Where the Goal sits: the Goal it is part of and the Goals part of it, so the document can go up and down the tree in place. */
  function goalPlace(item: WebGoalView, view: TView) {
    const up = item.relations.find((relation) => relation.type === "part_of" && relation.state === "active" && relation.from_goal_id === item.goal.goal_id);
    const parent = up ? findGoalTreeItem(view, up.to_goal_id) : null;
    const children = sortGoalTreeItems(partOfChildViews(item.goal.goal_id, view)).map((child) => {
      const done = goalWorkSatisfied(child);
      return {
        goal_id: child.goal.goal_id, title: child.goal.title, status_html: renderVisibleGoalStatus(child), done,
        dimmed: done || child.display_status === "cancelled" || Boolean(child.goal.archived_at),
      };
    });
    const linked = item.relations.flatMap(relation => {
      if (relation.state !== "active") return [];
      const out = relation.from_goal_id === item.goal.goal_id;
      const target = findGoalTreeItem(view, out ? relation.to_goal_id : relation.from_goal_id);
      return target ? [{ goal_id: target.goal.goal_id, title: target.goal.title, status_html: renderVisibleGoalStatus(target),
        relation: goalRelationLabel(relation.type, out ? "out" : "in") ?? relation.type }] : [];
    });
    return { linked, parent: parent ? { goal_id: parent.goal.goal_id, title: parent.goal.title } : null, children };
  }

  function renderGoalDocument(item: WebGoalView, view: TView, selected: boolean): string {
    return goalsDocumentRenderer.renderGoalDocument(item, {
      ...goalPlace(item, view),
      activeGoalId: view.snapshot.board.active_goal_id,
      decisionCount: countGoalDecisions(view, item.goal.goal_id),
      relatedWorkHtml: renderGoalFactors(item, view),
      artifactHtml: renderGoalDeliverablesHtml(item, escapeHtml),
      coverageHtml: `${renderInputBindingsHtml(item, view)}${renderContractCoverage(item, view)}${renderChildProgress(item, view)}`,
      decisionHtml: renderGoalDecisionHtml(item, view),
      eventDocument: item.event_document ?? null,
    }, selected);
  }

  /** Bind the public fragment composition to existing content owners. */
  const {
    renderGoalDocumentFragment, renderMolisWorkMomentumFragment,
  } = createGoalsFragmentRenderer<WebGoalView, TView>({
    document: (item, view) => renderGoalDocument(item, view, true),
    trash: (item) => renderTrashGoalDocument(item, true),
    momentum: (view, goalId, items) => renderGoalMomentum(view, goalId, [...items]) + renderGoalKanban(view, goalId, [...items]),
    prefixLinks: prefixLocalLinks,
  });

  /** Event history content remains with the execution/records owner, not the route adapter. */
  const goalsDialogsRenderer = createDialogsRenderer({ translate: readText, escapeHtml, icon });

  const { renderGoalTrashDialog } = goalsDialogsRenderer;

  function renderCreateDialog(view: TView): string {
    return goalsDialogsRenderer.renderCreateDialog(view.goals);
  }

  return {
    clientData, dataJson, goalsDocumentRenderer, renderGoalDocument, renderTrashGoalDocument,
    renderGoalDocumentFragment, renderMolisWorkMomentumFragment, renderGoalTrashDialog, renderCreateDialog,
  };
}
