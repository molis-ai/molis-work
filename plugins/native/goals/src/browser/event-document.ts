import type { UiPluginClientHost, UiProjectReviewPort } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbortError as defaultIsAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderGoalHistory } from "../event-history-body.js";
import { GOALS_PLUGIN_API } from "../plugin-api.js";
import type { GoalHistoryReadResult } from "../stage-action.js";
import { elementOf, type Route } from "./dom.js";
import { appendTimelineItems, applyLaneFilter, eventDeliverables, giveNewIds, mountConcernReferences, syncConcernForm, type TimelineItem, typeFieldRow } from "./event-forms.js";
import { createEventSubmission, type EventDocumentReading, type EventRestore, showStatusText } from "./event-submission.js";
import type { FormDrafts } from "./form-drafts.js";
import { proposalReader } from "./artifact-reads.js";
import { goalConversations } from "./goal-conversations.js";

export type { EventRestore };

export interface EventDocumentHost {
  readonly references?: Pick<UiPluginClientHost<HTMLElement>, "invokeAction" | "subjectKinds" | "surfaceFor" | "pluginTitle" | "view">;
  readonly documentPane: HTMLElement;
  readonly route: Route;
  readonly isAbortError?: (error: unknown) => boolean;
  readonly showError?: (fallback: string, error?: unknown) => void;
  readonly showStatus?: (message: string) => void;
  readonly surfaceFor?: (kind: string) => string | null;
  readonly pluginTitle?: (surface: string) => string | undefined;
  readonly projectReview?: UiProjectReviewPort;
  readonly drafts: Pick<FormDrafts, "save" | "clear" | "restore" | "restorePlans">;
  /** Reads the Goal's document again: `true` replaced it, `null` a newer read took over, `false` it could not be read. */
  readonly reloadDocument: (goalId: string, restore: EventRestore) => Promise<boolean | null>;
  /** The person's answer to an input or a deliverable changed the document where it stands, without it being read again. */
  readonly changedInPlace: () => void;
}

const READERS = new Set(["planning", "description", "requirements", "relations"]);
const OPPOSITE_EFFECT: Readonly<Record<string, string>> = { accept_concerns: "reject_concerns", reject_concerns: "accept_concerns", authorize_action: "deny_action", deny_action: "authorize_action" };
const narrow = () => matchMedia("(max-width: 760px)").matches;

/** The Goal's closed row says how many inputs it has and how many wait for the person: counted from the list, which accepting, adding and removing change in place. */
function countGoalInputs(article: HTMLElement | null, changedInPlace: () => void): void {
  const list = article?.querySelector("[data-goal-inputs]"), said = article?.querySelector("[data-goal-materials-entry] > span:nth-of-type(2)");
  if (!list || !said) return;
  const count = list.querySelectorAll("article").length, waiting = list.querySelectorAll("[data-placement-input-accept]").length;
  said.parentElement?.toggleAttribute("data-empty", !count);
  const words = waiting ? globalThis.t.text("goals.event-document-ui.count-inputs-waiting", { count, waiting })
    : count ? globalThis.t.text("goals.event-document-ui.count", { count }) : globalThis.t.text("goals.event-document-ui.create-link");
  if (said.textContent === words) return;
  said.textContent = words;
  changedInPlace();
}

/** The same for what the Goal hands in: a proposal the person answered is counted, or gone, at once, and the closure form follows. */
function countGoalDeliverables(article: HTMLElement | null, changedInPlace: () => void, proposalsAnswered: (form: HTMLElement, left: ReadonlySet<string>) => void): void {
  const section = article?.querySelector<HTMLElement>("[data-goal-deliverables]"), entry = article?.querySelector<HTMLElement>("[data-goal-deliverables-entry]");
  const said = entry?.querySelector("span:nth-of-type(2)"), list = section?.querySelector(".bound-list");
  if (!section || !entry || !said || !list) return;
  const rows = [...list.querySelectorAll<HTMLElement>("article")], waiting = list.querySelectorAll("[data-placement-input-accept]").length;
  const handedIn = Number(section.dataset.handedIn) + rows.length - waiting;
  const words = !waiting ? globalThis.t.text("goals.event-document-ui.count", { count: handedIn })
    : handedIn ? globalThis.t.text("goals.event-document-ui.count-deliverables-waiting", { count: handedIn, waiting }) : globalThis.t.text("goals.event-document-ui.deliverables-waiting", { waiting });
  // Nothing handed in and nothing waiting: the Goal shows neither, as when it is read again.
  entry.hidden = section.hidden = !handedIn && !waiting;
  if (said.textContent === words) return;
  said.textContent = words;
  changedInPlace();
  const form = article?.querySelector<HTMLElement>('[data-event-form="closure"]');
  if (form) proposalsAnswered(form, new Set(rows.map((row) => row.dataset.versionUuid!)));
}

function syncChoice(article: HTMLElement, form: HTMLFormElement) {
  const selected = form.querySelector<HTMLInputElement>("[name=selected_option_id]:checked");
  article.querySelectorAll<HTMLInputElement>("[data-goal-option]").forEach(option => { option.checked = selected?.value === option.value; });
}

/** Panel visibility, narrow-screen inertness, reader/form opening, and focus return. */
function createDocumentPanels(
  root: () => HTMLElement | null,
  reading: EventDocumentReading,
  drafts: Pick<FormDrafts, "restore">,
  references: ReturnType<typeof mountConcernReferences> | null,
  loadDeliverables: (form: HTMLElement, reconcile?: boolean) => Promise<void>,
  readProposals: ReturnType<typeof proposalReader>,
) {
  let returnFocusTarget: HTMLElement | null = null;
  const syncPanelPresence = () => {
    const article = root();
    if (!article) return;
    const editing = article.classList.contains("is-editing-goal");
    article.querySelector(".goal-workspace-hero")?.toggleAttribute("inert", editing && narrow());
    article.querySelector(".timeline-pane")?.toggleAttribute("inert", editing && narrow());
  };
  const hidePanels = (restoreFocus = false) => {
    const article = root();
    if (!article) return;
    article.querySelector("[data-event-reader-root]")?.setAttribute("hidden", "");
    article.querySelectorAll<HTMLElement>("[data-event-form]").forEach((form) => { form.hidden = true; });
    const sheet = article.querySelector<HTMLElement>("[data-event-sheet]");
    if (sheet) sheet.hidden = !reading.item;
    article.classList.remove("is-editing-goal", "is-editing-record");
    delete article.dataset.section;
    article.querySelectorAll<HTMLElement>("[data-goal-tab]").forEach(tab => tab.setAttribute("aria-pressed", String(tab.dataset.goalTab === "timeline")));
    syncPanelPresence();
    if (restoreFocus) requestAnimationFrame(() => requestAnimationFrame(() => {
      if (root() !== article || article.classList.contains("is-editing-goal")) return;
      const target = returnFocusTarget?.isConnected ? returnFocusTarget : article.querySelector<HTMLElement>("[data-record-menu] > summary, [data-goal-requirements-entry]");
      target?.focus({ preventScroll: true });
    }));
  };
  const showDetail = (showing: boolean) => {
    root()?.querySelector("[data-goal-layout]")?.classList.toggle("is-showing-detail", showing);
    root()?.classList.toggle("is-showing-detail", showing);
  };
  const renderEventHtml = (html: string) => {
    const sheet = root()?.querySelector<HTMLElement>("[data-event-sheet]");
    if (!sheet) return;
    sheet.hidden = false;
    sheet.innerHTML = html;
  };
  const showReader = (article: HTMLElement, name: string) => {
    void readProposals(article, name);
    article.querySelector("[data-event-reader-root]")?.removeAttribute("hidden");
    article.querySelectorAll<HTMLElement>("[data-event-panel]").forEach((panel) => { panel.hidden = panel.dataset.eventPanel !== name; });
    const title = article.querySelector<HTMLElement>("[data-reader-title]");
    if (article.dataset.section) {
      article.querySelectorAll<HTMLElement>("[data-goal-tab]").forEach(tab => tab.setAttribute("aria-pressed", String(tab.dataset.goalTab === name)));
    } else if (title) {
      title.textContent = name === "planning" ? globalThis.t.text("goals.event-document-client.record-templates") : name === "description" ? globalThis.t.text("goals.event-document-client.goal-requirements") : globalThis.t.text("goals.event-document-client.completion-requirement");
      title.tabIndex = -1;
      requestAnimationFrame(() => { if (title.isConnected && reading.reader === name) title.focus({ preventScroll: true }); });
    }
  };
  const showForm = (name: string, typeId?: string, trigger?: HTMLElement) => {
    const article = root();
    if (!article) return;
    const origin = trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const menu = origin?.closest<HTMLDetailsElement>("[data-record-menu], .goal-more");
    if (trigger || !article.classList.contains("is-editing-goal")) returnFocusTarget = menu?.querySelector<HTMLElement>("summary") || origin;
    if (menu) menu.open = false;
    const isReader = READERS.has(name);
    const inline = isReader && name !== "planning" && Boolean(trigger?.matches("[data-goal-tab], [data-goal-requirement-progress], [data-goal-actions] > button"));
    reading.reader = isReader ? name : "";
    reading.form = isReader ? "" : name;
    reading.typeId = isReader ? "" : typeId ?? "";
    hidePanels();
    if (inline) article.dataset.section = name;
    else article.classList.add("is-editing-goal", "is-editing-record");
    syncPanelPresence();
    const sheet = article.querySelector<HTMLElement>("[data-event-sheet]");
    if (sheet) sheet.hidden = true;
    if (isReader) {
      showReader(article, name);
      if (inline && !trigger?.hasAttribute("data-goal-tab")) {
        const tab = article.querySelector<HTMLElement>('[data-goal-tab][aria-pressed="true"]');
        tab?.focus({ preventScroll: true });
        tab?.scrollIntoView({ block: "nearest" });
      }
      showDetail(true);
      return;
    }
    const form = typeId && (name === "type-edit" || name === "report")
      ? article.querySelector<HTMLFormElement>('[data-event-form="' + name + '"][data-type-id="' + CSS.escape(typeId) + '"]')
      : article.querySelector<HTMLFormElement>('[data-event-form="' + CSS.escape(name) + '"]');
    if (form) {
      form.hidden = false;
      if (name === "closure" && reading.hold) {
        const note = form.querySelector<HTMLElement>("[data-form-status]");
        if (note) { note.hidden = false; note.innerHTML = reading.hold; }
      }
      const showSelection = () => {
        if (name === "closure" && form.isConnected && reading.form === name && !form.hidden) void loadDeliverables(form);
      };
      const choice = name === "decision" ? article.querySelector<HTMLInputElement>("[data-goal-option]:checked") : null;
      void drafts.restore(form, (to, cited) => references?.cite(to, cited), showSelection).then(() => {
        if (!form.isConnected || form.hidden || reading.form !== name) return;
        if (name === "decision") {
          const scope = form.querySelector<HTMLDetailsElement>(".goal-decision-scope");
          if (scope && (scope.querySelector("input:checked") || scope.querySelector<HTMLInputElement>("[name=action]")?.value)) scope.open = true;
          const options = [...form.querySelectorAll<HTMLInputElement>("[name=selected_option_id]")];
          const selected = options.find(field => field.value === choice?.value);
          if (selected && !form.hasAttribute("data-user-choice")) {
            selected.checked = true;
            selected.dispatchEvent(new Event("input", { bubbles: true }));
          }
          syncChoice(article, form);
        }
        showSelection();
        return new Promise(requestAnimationFrame);
      }).then(() => {
        if (!form.isConnected || form.hidden || reading.form !== name) return;
        [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input:not([type="hidden"]), textarea, select')]
          .find((field) => !field.disabled && field.getClientRects().length)?.focus({ preventScroll: true });
      });
    }
    showDetail(true);
  };
  const clearFocusTarget = () => { returnFocusTarget = null; };
  return [syncPanelPresence, hidePanels, showDetail, renderEventHtml, showForm, clearFocusTarget] as const;
}

/** Timeline history loading, pagination, stepping and toggle with C-09 stale-request guards. */
function createTimelineReader(
  root: () => HTMLElement | null,
  goalId: () => string,
  goalPath: (goal: string, path: string) => string,
  reading: EventDocumentReading,
  isAbortError: (error: unknown) => boolean,
  showError: ((fallback: string, error?: unknown) => void) | undefined,
  showDetail: (showing: boolean) => void,
  hidePanels: () => void,
  renderEventHtml: (html: string) => void,
) {
  let selectedRequest = 0, moreRequest = 0;
  const timelineItems = () => [...(root()?.querySelectorAll<HTMLElement>("[data-timeline-item]") || [])];

  const loadEventBody = async (item: HTMLElement | null, explicit = false) => {
    const requestId = ++selectedRequest, currentGoal = goalId();
    if (reading.goal && reading.goal !== currentGoal) return;
    if (!reading.goal) reading.goal = currentGoal;
    const itemId = item?.dataset.timelineItem;
    if (itemId) reading.item = itemId;
    if (explicit) { reading.reader = ""; reading.form = ""; }
    else if (reading.form || reading.reader) return;
    timelineItems().forEach((node) => {
      const on = String(node.dataset.timelineItem === itemId);
      node.setAttribute("aria-current", on);
      node.setAttribute("aria-expanded", on);
    });
    const sheet = root()?.querySelector("[data-event-sheet]");
    const anchor = root()?.querySelector('[data-timeline-item="' + CSS.escape(itemId || "") + '"]');
    if (sheet) {
      if (anchor) anchor.after(sheet);
      else root()?.querySelector("[data-event-timeline]")?.prepend(sheet);
    }
    showDetail(true);
    hidePanels();
    if (!itemId) return;
    renderEventHtml('<p class="no-results">' + escapeHtml(globalThis.t.text("goals.event-document-client.loading-original-text")) + "</p>");
    const stale = () => requestId !== selectedRequest || goalId() !== currentGoal || reading.goal !== currentGoal || (!explicit && Boolean(reading.form || reading.reader));
    try {
      const body = await molisWorkRequest<GoalHistoryReadResult>(goalPath(currentGoal, "/history/" + encodeURIComponent(itemId)), { fallback: globalThis.t.text("goals.event-document-client.could-not-read-event") });
      if (stale()) return;
      renderEventHtml(renderGoalHistory(body));
    } catch (error) {
      if (isAbortError(error) || stale()) return;
      renderEventHtml('<p class="no-results" role="alert"></p>');
      const problem = root()?.querySelector<HTMLElement>("[data-event-sheet] [role=alert]");
      if (problem) molisWorkRequest.show(problem, error, globalThis.t.text("goals.event-document-client.could-not-read-event"), {
        retry: () => { if (!stale()) void locateHistory(itemId); },
      });
    }
  };

  const locateHistory = async (itemId: string) => {
    if (!itemId || reading.form || reading.reader || (reading.goal && reading.goal !== goalId())) return;
    reading.item = itemId;
    const existing = root()?.querySelector<HTMLElement>('[data-timeline-item="' + CSS.escape(itemId) + '"]')
      || root()?.querySelector<HTMLElement>('[data-event-id="' + CSS.escape(itemId) + '"]');
    if (existing) { void loadEventBody(existing); return; }
    const fake = document.createElement("button");
    fake.dataset.timelineItem = itemId;
    fake.dataset.eventId = itemId;
    fake.dataset.source = "event_work";
    await loadEventBody(fake);
  };

  const loadMore = async (more: HTMLButtonElement) => {
    const requestId = ++moreRequest, currentGoal = goalId();
    more.disabled = true;
    try {
      const body = await molisWorkRequest<{ items?: TimelineItem[]; next_cursor?: unknown } | null>(goalPath(currentGoal, "/event-timeline?before_cursor=" + encodeURIComponent(more.dataset.nextCursor || "") + "&limit=40"), { fallback: globalThis.t.text("goals.event-document-client.could-not-load-earlier-records-please-retry") }) ?? {};
      if (requestId !== moreRequest || goalId() !== currentGoal || !root()?.contains(more)) return;
      const nav = root()?.querySelector<HTMLElement>("[data-event-timeline]");
      if (nav) {
        appendTimelineItems(nav, body.items || [], reading);
        const count = root()?.querySelector<HTMLElement>("[data-event-count]");
        if (count) count.textContent = String(timelineItems().length);
      }
      if (!body.next_cursor) { more.hidden = true; more.dataset.nextCursor = ""; }
      else more.dataset.nextCursor = String(body.next_cursor);
    } catch (error) {
      if (requestId === moreRequest && goalId() === currentGoal && root()?.contains(more)) showError?.(globalThis.t.text("goals.event-document-client.could-not-load-earlier-records-please-retry"), error);
    } finally { more.disabled = false; }
  };

  const toggleTimelineItem = (article: HTMLElement, item: HTMLElement) => {
    const sheet = article.querySelector<HTMLElement>("[data-event-sheet]");
    if (item.getAttribute("aria-expanded") === "true" && sheet && !sheet.hidden && !reading.form && !reading.reader) {
      selectedRequest += 1;
      item.setAttribute("aria-expanded", "false");
      item.setAttribute("aria-current", "false");
      reading.item = "";
      sheet.hidden = true;
    } else void loadEventBody(item, true);
  };

  const stepEvent = (direction: number) => {
    const items = timelineItems().filter((item) => !item.hidden);
    const current = items.findIndex((item) => item.getAttribute("aria-current") === "true");
    const next = items[Math.min(items.length - 1, Math.max(0, current + direction))];
    if (next) void loadEventBody(next, true);
  };

  const resetRequests = () => { selectedRequest += 1; moreRequest += 1; };
  return [timelineItems, loadEventBody, locateHistory, loadMore, toggleTimelineItem, stepEvent, resetRequests] as const;
}

/** DOM event delegation (clicks, submit, keyboard timeline navigation, form field change reactions). */
function createDocumentHandlers(
  root: () => HTMLElement | null,
  reading: EventDocumentReading,
  showDetail: (showing: boolean) => void,
  hidePanels: (restoreFocus?: boolean) => void,
  showForm: (name: string, typeId?: string, trigger?: HTMLElement) => void,
  timeline: ReturnType<typeof createTimelineReader>,
  submission: ReturnType<typeof createEventSubmission>,
  conversations: ReturnType<typeof goalConversations> | null,
  loadDeliverables: (form: HTMLElement, reconcile?: boolean) => Promise<void>,
) {
  const [timelineItems, loadEventBody, locateHistory, loadMore, toggleTimelineItem, stepEvent] = timeline;
  const [clearHold, submitForm, retryRead, retryAgainstCurrent, startOver] = submission;
  const removeTypeField = (button: HTMLElement) => {
    const form = button.closest("form");
    if ((form?.querySelectorAll(".type-field-row").length ?? 0) < 2) {
      showStatusText(form?.querySelector<HTMLElement>("[data-form-status]") ?? null, globalThis.t.text("goals.event-document-client.keep-least-one-field"));
      return;
    }
    button.closest(".type-field-row")?.remove();
  };

  /** The click handlers, first match wins: each names the element it acts on. */
  const clicks: ReadonlyArray<readonly [string, (target: HTMLElement, article: HTMLElement) => void]> = [
    ["[data-timeline-item]", (item, article) => toggleTimelineItem(article, item)],
    ["[data-goal-conversation]", (button) => conversations?.open(button)],
    ["[data-action=timeline]", () => showDetail(false)],
    ["[data-event-back]", () => { reading.reader = ""; reading.form = ""; hidePanels(true); }],
    ["[data-previous-event]", () => stepEvent(-1)],
    ["[data-next-event]", () => stepEvent(1)],
    ["[data-retry-read]", (button) => { void retryRead(button); }],
    ["[data-form-draft-clear]", (button) => { const form = button.closest<HTMLFormElement>("[data-event-form]"); if (form) void startOver(form); }],
    ["[data-conflict-retry]", (_button, article) => { void retryAgainstCurrent(article); }],
    ["[data-load-more-timeline]", (button) => { if (button instanceof HTMLButtonElement) void loadMore(button); }],
    // The requirements are the platform's: 「逐项审阅」 asks the page for its requirement column on this Goal.
    ["[data-acceptance-review]", (review) => {
      let subject: unknown = null;
      try { subject = JSON.parse(review.dataset.acceptanceReview || "null"); } catch { /* A subject the page did not write opens nothing. */ }
      if (subject) document.dispatchEvent(new CustomEvent("molis:acceptance-review-requested", { detail: { subject } }));
    }],
    ["[data-locate-event]", (locate) => {
      if (locate.dataset.locateEvent) void locateHistory(locate.dataset.locateEvent);
      else if (locate.dataset.boundType) showForm("report", locate.dataset.boundType);
    }],
    ["[data-reconcile-deliverables]", (reconcile) => {
      const form = reconcile.closest<HTMLElement>("[data-event-form]");
      if (!form || !(reconcile instanceof HTMLButtonElement)) return;
      reconcile.disabled = true;
      void loadDeliverables(form, true).finally(() => { reconcile.disabled = false; });
    }],
    ["[data-goal-tab]", (tab) => {
      const section = tab.dataset.goalTab!;
      if (section === "timeline") { reading.reader = ""; reading.form = ""; hidePanels(); }
      else showForm(section, undefined, tab);
    }],
    ["[data-event-reader]", (reader) => showForm(reader.dataset.eventReader || "", undefined, reader)],
    ["[data-event-form-open]", (open) => showForm(open.dataset.eventFormOpen || "", open.dataset.typeId, open)],
    ["[data-event-report]", (report) => showForm("report", report.dataset.eventReport, report)],
    ["[data-add-type-field]", (add) => { add.closest("form")?.querySelector("[data-type-fields]")?.append(typeFieldRow()); }],
    ["[data-remove-type-field]", (remove) => removeTypeField(remove)],
  ];

  const onClick = (event: MouseEvent) => {
    const target = elementOf(event);
    const article = target?.closest("[data-goal-actions]") ? root() : target?.closest<HTMLElement>("[data-goal-event-document]");
    if (!target || !article || article !== root()) return;
    if (article.querySelector('[data-event-form][aria-busy="true"]')) { event.preventDefault(); return; }
    for (const [selector, act] of clicks) {
      const hit = target.closest<HTMLElement>(selector);
      if (hit) { act(hit, article); return; }
    }
  };

  const onSubmit = (event: SubmitEvent) => {
    const form = elementOf(event)?.closest<HTMLFormElement>("[data-event-form]");
    if (!form || form.closest("[data-goal-event-document]") !== root()) return;
    event.preventDefault();
    void submitForm(form);
  };

  const onKeydown = (event: KeyboardEvent) => {
    const target = elementOf(event);
    if (!target) return;
    if (event.key === "Escape") {
      const menu = target.closest<HTMLDetailsElement>("[data-record-menu][open], .goal-more[open]");
      if (menu) { event.preventDefault(); menu.open = false; menu.querySelector<HTMLElement>("summary")?.focus(); return; }
    }
    if (!target.closest("[data-event-timeline]") || (event.key !== "ArrowDown" && event.key !== "ArrowUp") || target.matches("input, textarea, select")) return;
    const items = timelineItems().filter((item) => !item.hidden);
    const current = items.findIndex((item) => item.getAttribute("aria-current") === "true");
    const next = items[event.key === "ArrowDown" ? Math.min(items.length - 1, current + 1) : Math.max(0, current - 1)];
    if (next) { event.preventDefault(); void loadEventBody(next, true); next.focus(); }
  };

  const onChange = (event: Event) => {
    const input = elementOf(event), form = input?.closest<HTMLFormElement>("[data-event-form]");
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement) || !form || form.closest("[data-goal-event-document]") !== root()) return;
    clearHold(form);
    if (input.name === "selected_option_id") {
      form.setAttribute("data-user-choice", "");
      syncChoice(root()!, form);
    }
    if (input instanceof HTMLInputElement && input.name === "effect" && input.checked) {
      const opposite = Object.hasOwn(OPPOSITE_EFFECT, input.value) ? OPPOSITE_EFFECT[input.value] : undefined;
      const other = opposite ? form.querySelector<HTMLInputElement>('[name="effect"][value="' + opposite + '"]') : null;
      if (other) other.checked = false;
    }
    if (form.dataset.eventForm === "concern" && (input.name === "concern_id" || input.name === "action" || input.name === "cited_decision_id")) syncConcernForm(form, input.name);
  };

  return [onClick, onSubmit, onKeydown, onChange] as const;
}

/** The event document of a Goal: its readers, forms and decisions. */
export function eventDocumentClient(host: EventDocumentHost) {
  const { documentPane, route, isAbortError = defaultIsAbortError, showError, drafts } = host;
  const reading: EventDocumentReading = { goal: "", item: "", filter: "all", reader: "", form: "", typeId: "", infoOpen: null, hold: "" };
  // The open document's menu is moved out of the pane and into the workspace header.
  const workspace = documentPane.closest<HTMLElement>("[data-goal-node-workspace]") ?? documentPane;
  const root = () => documentPane.querySelector<HTMLElement>("[data-goal-event-document]");
  const goalId = () => root()?.dataset.goalView || "";
  const goalPath = (goal: string, path: string) => route(GOALS_PLUGIN_API + "/goals/" + encodeURIComponent(goal) + path);
  const { loadDeliverables, saveDeliverables, proposalsAnswered } = eventDeliverables({ route, goalId });

  // The objects a concern cites carry only kind and id: each is named by the surface that opens its kind (the plugins' own
  // declarations), and then opens through the workbench like any other item (an item side view first). A kind no surface opens stays text.
  const lifecycle = new AbortController();
  let wasConnected = documentPane.isConnected, observer: MutationObserver | null = null;
  const dispose = () => { lifecycle.abort(); references?.dispose(); observer?.disconnect(); observer = null; };
  const keepAlive = () => {
    if (documentPane.isConnected) { wasConnected = true; return true; }
    if (wasConnected) { dispose(); return false; }
    return true;
  };
  const references = host.references ? mountConcernReferences(documentPane, host.references, lifecycle.signal) : null;
  const conversations = host.references ? goalConversations(root, host.references, lifecycle.signal) : null;
  const [syncPanelPresence, hidePanels, showDetail, renderEventHtml, showForm, clearFocusTarget] = createDocumentPanels(root, reading, drafts, references, loadDeliverables, proposalReader(route, goalId));
  const captureRestore = (): EventRestore => ({
    goal: reading.goal || goalId(), item: reading.item, reader: reading.reader, inline: Boolean(root()?.dataset.section), filter: reading.filter || "all",
    form: reading.form, typeId: reading.typeId, infoOpen: root()?.querySelector<HTMLDetailsElement>("[data-goal-info]")?.open,
  });
  const submission = createEventSubmission(host, root, goalId, goalPath, reading, saveDeliverables, captureRestore, hidePanels);
  const timeline = createTimelineReader(root, goalId, goalPath, reading, isAbortError, showError, showDetail, hidePanels, renderEventHtml);
  const [onClick, onSubmit, onKeydown, onChange] = createDocumentHandlers(root, reading, showDetail, hidePanels, showForm, timeline, submission, conversations, loadDeliverables);
  const [timelineItems, , locateHistory, , , , resetRequests] = timeline;

  const workspace = documentPane.closest<HTMLElement>("[data-goal-node-workspace]") ?? documentPane;
  document.addEventListener("click", (event) => {
    if (!keepAlive()) return;
    const target = elementOf(event);
    workspace.querySelectorAll<HTMLDetailsElement>("[data-record-menu][open], .goal-more[open]").forEach((menu) => { if (!target || !menu.contains(target)) menu.open = false; });
  }, { signal: lifecycle.signal });
  workspace.addEventListener("click", onClick, { signal: lifecycle.signal });
  documentPane.addEventListener("change", event => {
    const target = elementOf(event);
    if (target?.matches("[data-goal-option]")) {
      root()?.querySelector("[data-event-form=decision]")?.removeAttribute("data-user-choice");
      return;
    }
    onChange(event);
  }, { signal: lifecycle.signal });
  documentPane.addEventListener("input", (event) => submission[0](elementOf(event)?.closest<HTMLElement>("[data-event-form]")), { signal: lifecycle.signal });
  documentPane.addEventListener("submit", onSubmit, { signal: lifecycle.signal });
  workspace.addEventListener("keydown", onKeydown, { signal: lifecycle.signal });
  documentPane.addEventListener("toggle", (event) => {
    const target = elementOf(event);
    if (target instanceof HTMLDetailsElement && target.matches("[data-goal-info]") && target.closest("[data-goal-event-document]") === root()) reading.infoOpen = target.open;
  }, { capture: true, signal: lifecycle.signal });
  window.addEventListener("resize", () => { if (keepAlive()) requestAnimationFrame(() => { if (keepAlive()) syncPanelPresence(); }); }, { signal: lifecycle.signal });
  observer = new MutationObserver(() => {
    if (!keepAlive()) return;
    references?.refresh();
    root()?.querySelectorAll("[data-version-uuid]:not(:has([data-placement-input-accept])) [data-goal-proposal]").forEach(note => note.remove());
    countGoalInputs(root(), host.changedInPlace);
    countGoalDeliverables(root(), host.changedInPlace, proposalsAnswered);
  });
  observer.observe(documentPane, { childList: true, subtree: true });

  return {
    dispose,
    isDisposed: () => lifecycle.signal.aborted,
    openEventReader(name: string) { showForm(name); },
    /** Which conversations worked on the Goal on show, and how they stand now. */
    readConversations() { void conversations?.load(); },
    bindGoalEventDocument(restore?: EventRestore | null) {
      const article = root(), current = goalId();
      if (article) { giveNewIds(article); void drafts.restorePlans(article); }
      // A closure form kept through the redraw reads its list again when it is next shown.
      delete article?.querySelector<HTMLElement>("[data-closure-deliverables]")?.dataset.loadedFor;
      void conversations?.load();
      const restoreForGoal = restore && (!restore.goal || restore.goal === current) ? restore : null;
      if (reading.goal !== current) {
        resetRequests();
        Object.assign(reading, { goal: current, item: "", filter: "all", reader: "", form: "", typeId: "", infoOpen: null, hold: "" });
        clearFocusTarget();
      }
      const info = article?.querySelector<HTMLDetailsElement>("[data-goal-info]");
      if (info && !info.dataset.initialized) { info.open = true; info.dataset.initialized = "true"; }
      if (restoreForGoal?.item) reading.item = restoreForGoal.item;
      if (restoreForGoal?.filter) reading.filter = restoreForGoal.filter;
      if (restoreForGoal?.reader) reading.reader = restoreForGoal.reader;
      if (restoreForGoal?.form !== undefined) { reading.form = restoreForGoal.form; reading.typeId = restoreForGoal.typeId ?? ""; }
      hidePanels();
      timelineItems().forEach((node) => applyLaneFilter(node, reading.filter || "all"));
      if (reading.item) timelineItems().forEach((node) => node.setAttribute("aria-current", String(node.dataset.timelineItem === reading.item)));
      if (reading.form) showForm(reading.form, reading.typeId);
      else if (reading.reader) {
        const tab = restoreForGoal?.inline ? article?.querySelector<HTMLElement>('[data-goal-tab="' + CSS.escape(reading.reader) + '"]') : null;
        showForm(reading.reader, undefined, tab ?? undefined);
      }
      else if (reading.item) void locateHistory(reading.item);
    },
  };
}
