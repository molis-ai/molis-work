import type { UiProjectReviewPort, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalHistoryReadResult } from "../stage-action.js";
import { renderGoalHistory } from "../event-history-body.js";
import { GOALS_PLUGIN_API } from "../plugin-api.js";
import { GOALS_DECISION_ACTIONS, type RetainedDecision } from "../page/decision-actions.js";
import { elementOf, responseFailure } from "./dom.js";
import { mountConcernReferences } from "./event-forms.js";
import { eventDeliverables } from "./event-forms.js";
import { buildPayload, fieldError, formPath, giveNewIds, syncConcernForm, typeFields } from "./event-forms.js";
import { appendTimelineItems, applyLaneFilter, conflictLines, type EventState, type TimelineItem, typeFieldRow } from "./event-forms.js";
import type { FormDrafts } from "./form-drafts.js";
import { goalConversations } from "./goal-conversations.js";
import type { Route } from "./dom.js";

/** Where a reader of the event document was, so a re-read of the document opens it in the same place. */
export interface EventRestore {
  readonly goal?: string;
  readonly item?: string;
  readonly reader?: string;
  readonly filter?: string;
  readonly form?: string;
  /** Which record template's form, where each template has its own. */
  readonly typeId?: string;
  readonly infoOpen?: boolean | null;
}

export interface EventDocumentHost {
  readonly references?: Pick<UiPluginClientHost<HTMLElement>, "invokeAction" | "subjectKinds" | "surfaceFor" | "pluginTitle" | "view">;
  readonly documentPane: HTMLElement;
  readonly route: Route;
  readonly isAbortError: (error: unknown) => boolean;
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

interface Reading { goal: string; item: string; filter: string; reader: string; form: string; typeId: string; infoOpen: boolean | null; hold: string }
interface FormReply {
  readonly code?: string;
  readonly error?: string;
  readonly call_id?: string;
  readonly recovery?: string;
  readonly event_id?: string;
  readonly details?: { readonly field_id?: string };
  readonly completion_applied?: boolean;
  readonly unmet_reasons?: readonly UnmetReason[];
  readonly result?: FormReply;
  readonly record?: { readonly decision_id?: string };
}

const READERS = new Set(["planning", "description", "requirements"]);
const OPPOSITE_EFFECT: Readonly<Record<string, string>> = { accept_concerns: "reject_concerns", reject_concerns: "accept_concerns", authorize_action: "deny_action", deny_action: "authorize_action" };
const narrow = () => matchMedia("(max-width: 760px)").matches;
const newKey = () => globalThis.crypto?.randomUUID?.() || (String(Date.now()) + Math.random());

interface DecisionResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

function createDecisionPoster(goalId: () => string, disconnected: () => Error, projectReview?: UiProjectReviewPort) {
  const decisions = new WeakMap<HTMLFormElement, RetainedDecision>();
  return {
    clearDecision(form: HTMLFormElement) { decisions.delete(form); },
    async postDecision(form: HTMLFormElement, goal: string, draft: Record<string, unknown>, key: string): Promise<DecisionResponseLike> {
      if (!form.dataset.reviewVersion || !projectReview) throw disconnected();
      const body = { ...draft, goal_id: goal, idempotency_key: key, observed_version: form.dataset.reviewVersion };
      const encoded = JSON.stringify(body);
      let retained = decisions.get(form);
      if (retained?.encoded !== encoded) {
        const res = await projectReview.request({
          action: GOALS_DECISION_ACTIONS.decide,
          request_id: (typeof draft.request_id === "string" && draft.request_id) || key,
          draft: body,
        });
        if (!res.ok) return { ok: false, status: res.status, json: async () => res.body ?? {} };
        const token = res.body && typeof res.body === "object" && "reference_token" in res.body
          ? (res.body as { reference_token: unknown }).reference_token
          : undefined;
        if (!form.isConnected || goalId() !== goal || typeof token !== "string") throw disconnected();
        retained = { encoded, reference: token };
        decisions.set(form, retained);
      }
      const decided = await projectReview.decide({
        reference_token: retained.reference,
        choice_id: "apply",
        request_key: key,
      });
      return { ok: decided.ok, status: decided.status, json: async () => decided.body ?? {} };
    },
  };
}

/** The event document of a Goal: its readers, forms and decisions. */
export function eventDocumentClient(host: EventDocumentHost) {
  const { documentPane, route, isAbortError, showError, showStatus, projectReview, drafts, reloadDocument } = host;
  let selectedRequest = 0;
  let moreRequest = 0;
  let returnFocusTarget: HTMLElement | null = null;
  const reading: Reading = { goal: "", item: "", filter: "all", reader: "", form: "", typeId: "", infoOpen: null, hold: "" };
  const root = () => documentPane.querySelector<HTMLElement>("[data-goal-event-document]");
  const goalId = () => root()?.dataset.goalView || "";
  const goalPath = (goal: string, path: string) => route(GOALS_PLUGIN_API + "/goals/" + encodeURIComponent(goal) + path);
  const { loadDeliverables, saveDeliverables, proposalsAnswered } = eventDeliverables({ route, goalId });
  const disconnected = () => new Error(globalThis.t.text("goals.event-document-client.read-disconnected"));

  // A form's own write; its 409 and field errors read the answer itself. One the Host never answered keeps the input, and says so.
  const postForm = (goal: string, path: string, body: Record<string, unknown>) => molisWorkRequest<Response>(goalPath(goal, path), {
    method: "POST", headers: { accept: "application/json" }, body, as: "response",
  });
  const { postDecision, clearDecision } = createDecisionPoster(goalId, disconnected, projectReview);
  const captureRestore = (): EventRestore => ({
    goal: reading.goal || goalId(),
    item: reading.item,
    reader: reading.reader,
    filter: reading.filter || "all",
    form: reading.form,
    typeId: reading.typeId,
    infoOpen: root()?.querySelector<HTMLDetailsElement>("[data-goal-info]")?.open,
  });
  const resetReading = (nextGoal: string) => {
    selectedRequest += 1;
    Object.assign(reading, { goal: nextGoal, item: "", filter: "all", reader: "", form: "", typeId: "", infoOpen: null, hold: "" });
    returnFocusTarget = null;
  };
  const clearHold = (form: HTMLElement | null | undefined) => {
    if (!form || form.dataset.eventForm !== "closure" || !reading.hold) return;
    reading.hold = "";
    const note = form.querySelector<HTMLElement>("[data-form-status]");
    if (note) {
      note.hidden = true;
      note.textContent = "";
    }
  };
  const readBreak = (status: HTMLElement | null, error: unknown, form: string | undefined) => {
    if (!status) return;
    status.hidden = false;
    molisWorkRequest.show(status, error, globalThis.t.text("goals.event-document-client.read-disconnected"));
    status.append(" · " + globalThis.t.text("goals.event-document-client.saved-retry-reading-will-not-write-another-record"));
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "mw-btn mw-btn--secondary";
    // A failed read must keep the intended destination, not reopen a form already saved.
    retry.dataset.retryRead = form || "";
    retry.textContent = globalThis.t.text("goals.event-document-client.retry-reading");
    status.append(retry);
  };
  /** Reads the document again; a read that could not happen is an error, one a newer read took over is not. */
  const reread = async (goal: string, restore: EventRestore) => {
    const replaced = await reloadDocument(goal, restore);
    if (replaced === false) throw disconnected();
    return replaced;
  };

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
  const timelineItems = () => [...(root()?.querySelectorAll<HTMLElement>("[data-timeline-item]") || [])];

  const loadEventBody = async (item: HTMLElement | null, explicit = false) => {
    const requestId = ++selectedRequest;
    const currentGoal = goalId();
    if (reading.goal && reading.goal !== currentGoal) return;
    if (!reading.goal) reading.goal = currentGoal;
    const itemId = item?.dataset.timelineItem;
    if (itemId) reading.item = itemId;
    if (explicit) {
      reading.reader = "";
      reading.form = "";
    } else if (reading.form || reading.reader) {
      return;
    }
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
    renderEventHtml("<p class=\"no-results\">" + escapeHtml(globalThis.t.text("goals.event-document-client.loading-original-text")) + "</p>");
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
    if (existing) {
      void loadEventBody(existing);
      return;
    }
    const fake = document.createElement("button");
    fake.dataset.timelineItem = itemId;
    fake.dataset.eventId = itemId;
    fake.dataset.source = "event_work";
    await loadEventBody(fake);
  };

  const showReader = (article: HTMLElement, name: string) => {
    article.querySelector("[data-event-reader-root]")?.removeAttribute("hidden");
    article.querySelectorAll<HTMLElement>("[data-event-panel]").forEach((panel) => { panel.hidden = panel.dataset.eventPanel !== name; });
    const title = article.querySelector<HTMLElement>("[data-reader-title]");
    if (title) {
      title.textContent = name === "planning" ? globalThis.t.text("goals.event-document-client.record-templates") : name === "description" ? globalThis.t.text("goals.event-document-client.goal-requirements") : globalThis.t.text("goals.event-document-client.completion-requirement");
      title.tabIndex = -1;
      requestAnimationFrame(() => { if (title.isConnected && reading.reader === name) title.focus({ preventScroll: true }); });
    }
  };
  /** Says when what is back in the form was written, and offers to do without it. */
  const sayRestored = (form: HTMLFormElement, at: string) => {
    const status = form.querySelector<HTMLElement>("[data-form-status]");
    if (!status?.hidden) return;
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "mw-btn mw-btn--link";
    clear.dataset.formDraftClear = "";
    clear.textContent = globalThis.t.text("common.control.clear");
    const said = document.createElement("span");
    // The line is otherwise where a refusal stands, in red.
    said.className = "form-note";
    said.textContent = globalThis.t.text("common.form-draft.restored", { time: { kind: "date", at, style: "relative" } });
    status.hidden = false;
    status.replaceChildren(said, " ", clear);
  };
  /** The form is drawn again as the Goal stands, without the draft; when it cannot be read, the draft stays. */
  const startOver = async (form: HTMLFormElement) => {
    form.inert = true;
    drafts.clear(form);
    form.removeAttribute("data-live-dirty");
    try { await reread(goalId(), captureRestore()); }
    catch { /* The page has said the Goal could not be read. */
      form.setAttribute("data-live-dirty", "true");
      drafts.save(form);
    } finally { form.inert = false; }
  };
  const showForm = (name: string, typeId?: string, trigger?: HTMLElement) => {
    const article = root();
    if (!article) return;
    const origin = trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const menu = origin?.closest<HTMLDetailsElement>("[data-record-menu], .goal-more");
    if (trigger || !article.classList.contains("is-editing-goal")) returnFocusTarget = menu?.querySelector<HTMLElement>("summary") || origin;
    if (menu) menu.open = false;
    const isReader = READERS.has(name);
    reading.reader = isReader ? name : "";
    reading.form = isReader ? "" : name;
    reading.typeId = isReader ? "" : typeId ?? "";
    hidePanels();
    article.classList.add("is-editing-goal", "is-editing-record");
    syncPanelPresence();
    const sheet = article.querySelector<HTMLElement>("[data-event-sheet]");
    if (sheet) sheet.hidden = true;
    if (isReader) {
      showReader(article, name);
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
        if (note) {
          note.hidden = false;
          note.innerHTML = reading.hold;
        }
      }
      void drafts.restore(form, (to, cited) => references?.cite(to, cited)).then((at) => {
        if (at) sayRestored(form, at);
        if (name === "closure") void loadDeliverables(form);
        return new Promise(requestAnimationFrame);
      }).then(() => {
        if (!form.isConnected || form.hidden || reading.form !== name) return;
        [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input:not([type="hidden"]), textarea, select')]
          .find((field) => !field.disabled && field.getClientRects().length)?.focus({ preventScroll: true });
      });
    }
    showDetail(true);
  };

  const readEventState = async (goal: string): Promise<EventState> => {
    try { return await molisWorkRequest<EventState | null>(goalPath(goal, "/event-state")) ?? {}; } catch { /* The conflict still shows; only its current values are left out. */ return {}; }
  };
  const showStatusText = (status: HTMLElement | null, text: string) => { if (status) {
    status.hidden = false;
    status.textContent = text;
  } };
  /** Whether a form may be sent as it stands; a refusal says why in the form's status line. */
  const readyToSend = (form: HTMLFormElement, kind: string, status: HTMLElement | null) => {
    if ((kind === "type" || kind === "type-edit") && !typeFields(form).length) {
      showStatusText(status, globalThis.t.text("goals.event-document-client.keep-least-one-field"));
      return false;
    }
    if (kind === "decision" && form.querySelector('[name="agreement_change_decision"]')) {
      const choice = form.querySelector<HTMLInputElement>('[name="agreement_change_decision"]:checked')?.value;
      if (choice !== "authorize" && choice !== "deny") {
        showStatusText(status, globalThis.t.text("goals.event-document-client.must-approve-reject-agreement-change"));
        return false;
      }
    }
    return true;
  };
  /** A 409: a protected decision version conflict keeps the input and shows the current versions; any other refusal reads the document back. */
  const answerConflict = async (form: HTMLFormElement, kind: string, body: FormReply, statusCode: number, currentGoal: string, restore: EventRestore, status: HTMLElement | null, conflict: HTMLElement | null) => {
    const versionConflict = kind === "decision" && body.code === "actions.conflict";
    if (!versionConflict) {
      // What this key recorded is an earlier sending: what the form says now is still to be sent, as a new one.
      delete form.dataset.idempotencyKey;
      drafts.save(form);
      if (status) {
        status.hidden = false;
        molisWorkRequest.show(status, responseFailure(body, statusCode, globalThis.t.text("goals.event-document-client.saved-reading-current-facts-back")));
      }
      try { await reread(currentGoal, restore); } catch (readError) { readBreak(status, readError, restore.form); }
      return;
    }
    const current = await readEventState(currentGoal);
    if (goalId() !== currentGoal || !form.isConnected) return;
    if (conflict) {
      conflict.hidden = false;
      conflict.innerHTML = "<p data-conflict-message></p>"
        + conflictLines(current)
        + '<button type="button" class="mw-btn mw-btn--secondary" data-conflict-retry>' + escapeHtml(globalThis.t.text("goals.event-document-client.review-against-current-version-then-submit")) + "</button>";
      const summary = conflict.querySelector<HTMLElement>("[data-conflict-message]");
      if (summary) {
        molisWorkRequest.show(summary, responseFailure(body, statusCode, globalThis.t.text("goals.event-document-client.current-agreement-has-changed-input-kept")));
      }
    }
    form.setAttribute("data-live-dirty", "true");
  };
  /** After a saved write: reads the document back, and closes the form unless the closure did not take effect. */
  const afterSaved = async (form: HTMLFormElement, kind: string, body: FormReply, currentGoal: string, restore: EventRestore, status: HTMLElement | null) => {
    form.dataset.writeReceipt = body.event_id || "recorded";
    drafts.clear(form);
    const refused = kind === "closure" && body.completion_applied === false && Boolean(body.unmet_reasons?.length);
    if (refused) {
      reading.hold = escapeHtml(globalThis.t.text("goals.event-document-client.close-out-did-not-take-effect")) + "<ul>" + (body.unmet_reasons || []).map((item) => "<li>" + escapeHtml(unmetReasonWords(item)) + "</li>").join("") + "</ul>";
      if (status) {
        status.hidden = false;
        status.innerHTML = reading.hold;
      }
    }
    const nextForm = body.completion_applied === false ? restore.form : "";
    try {
      const replaced = await reread(currentGoal, { ...restore, form: nextForm });
      if (!replaced) return;
      form.removeAttribute("data-live-dirty");
    } catch (readError) {
      if (status?.isConnected) reading.hold = "";
      readBreak(status, readError, nextForm);
      showError?.(globalThis.t.text("goals.event-document-client.saved-but-page-has-not-read-back-yet"));
      return;
    }
    delete form.dataset.idempotencyKey;
    if (goalId() !== currentGoal) return;
    if (refused) {
      showStatus?.(globalThis.t.text("goals.event-document-client.close-out-did-not-take-effect-top-now"));
      return;
    }
    // The person's completion took effect; what was still unmet goes with it as a hint, kept in the closure's history entry.
    const hints = kind === "closure" && body.completion_applied === true ? body.unmet_reasons?.length ?? 0 : 0;
    showStatus?.(hints
      ? globalThis.t.text("goals.event-document-client.completed-with-open-items", { count: hints })
      : globalThis.t.text("goals.event-document-client.saved-top-now-shows-current-authoritative-state"));
    reading.form = "";
    reading.reader = "";
    hidePanels(true);
  };

  const submitForm = async (form: HTMLFormElement) => {
    if (form.getAttribute("aria-busy") === "true") return;
    const article = root();
    const currentGoal = goalId();
    const kind = form.dataset.eventForm || "";
    if (kind === "closure") reading.hold = "";
    const status = form.querySelector<HTMLElement>("[data-form-status]");
    const conflict = article?.querySelector<HTMLElement>("[data-event-conflict]") ?? null;
    if (conflict) {
      conflict.hidden = true;
      conflict.textContent = "";
    }
    if (status) {
      status.hidden = true;
      status.textContent = "";
    }
    fieldError(form, "", "");
    if (!readyToSend(form, kind, status)) return;
    const key = form.dataset.idempotencyKey || newKey();
    form.dataset.idempotencyKey = key;
    form.setAttribute("data-live-dirty", "true");
    drafts.save(form);
    form.setAttribute("aria-busy", "true");
    const fields = form.querySelector<HTMLElement>(".event-form-body");
    if (fields) fields.inert = true;
    const buttons = [...form.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    buttons.forEach(button => { button.disabled = true; });
    const submit = form.querySelector<HTMLElement>("[type=submit]");
    const submitLabel = submit?.textContent ?? "";
    if (submit) submit.textContent = globalThis.t.text("goals.event-document-client.saving");
    const restore: EventRestore = { ...captureRestore(), form: kind };
    try {
      if (kind === "closure") await saveDeliverables(form, currentGoal);
      const payload = buildPayload(form, kind, article);
      const response = kind === "decision" ? await postDecision(form, currentGoal, payload, key)
        : await postForm(currentGoal, formPath(kind), { ...payload, idempotency_key: key });
      const reply = await response.json().catch(() => ({})) as FormReply;
      const body: FormReply = kind === "decision" && response.ok ? reply.result ?? { event_id: reply.record?.decision_id } : reply;
      if (goalId() !== currentGoal) return;
      if (response.status === 409) {
        await answerConflict(form, kind, body, response.status, currentGoal, restore, status, conflict);
        return;
      }
      if (!response.ok) {
        const fallback = globalThis.t.text("goals.event-document-client.could-not-save");
        const failure = responseFailure(body, response.status, fallback);
        fieldError(form, body.details?.field_id, failure.message);
        if (status) {
          status.hidden = false;
          molisWorkRequest.show(status, failure, fallback, {
            retry: () => { if (form.isConnected && goalId() === currentGoal) void submitForm(form); },
            check_result: () => { if (form.isConnected && goalId() === currentGoal) void reread(currentGoal, restore).catch((readError) => readBreak(status, readError, restore.form)); },
          });
        }
        return;
      }
      await afterSaved(form, kind, body, currentGoal, restore, status);
    } catch (error) {
      const message = error instanceof TypeError ? globalThis.t.text("goals.event-document-client.could-not-reach-local-service-input-kept-please") : globalThis.t.text("goals.event-document-client.could-not-save");
      if (status) { status.hidden = false; molisWorkRequest.show(status, error, message); }
      else showError?.(message, error);
    } finally {
      form.removeAttribute("aria-busy");
      if (fields) fields.inert = false;
      buttons.forEach(button => { button.disabled = false; });
      if (submit) submit.textContent = submitLabel;
      // A material whose pinning got no answer is no longer ticked: the draft follows.
      if (form.isConnected && !form.dataset.writeReceipt) drafts.save(form);
      if (form.isConnected && !form.hidden) (form.querySelector<HTMLElement>(":invalid") || submit)?.focus();
    }
  };

  const retryRead = async (button: HTMLElement) => {
    const status = button.closest("[data-event-form]")?.querySelector<HTMLElement>("[data-form-status]") ?? null;
    const form = button.dataset.retryRead;
    try {
      if (await reread(goalId(), { ...captureRestore(), form })) showStatus?.(globalThis.t.text("goals.event-document-client.saved-top-now-shows-current-authoritative-state"));
    } catch (error) {
      const message = globalThis.t.text("goals.event-document-client.read-disconnected");
      readBreak(status, error, form);
      showError?.(message, error);
    }
  };
  const retryAgainstCurrent = async (article: HTMLElement) => {
    const currentGoal = goalId();
    let state: EventState;
    try {
      state = await molisWorkRequest<EventState | null>(goalPath(currentGoal, "/event-state")) ?? {};
    } catch (error) {
      if (isAbortError(error) || goalId() !== currentGoal || !article.isConnected) return;
      const message = globalThis.t.text("goals.event-document-client.read-disconnected");
      const activeForm = article.querySelector<HTMLFormElement>("[data-event-form]:not([hidden])");
      const status = activeForm?.querySelector<HTMLElement>("[data-form-status]") ?? null;
      if (status) { status.hidden = false; molisWorkRequest.show(status, error, message); }
      else showError?.(message, error);
      return;
    }
    if (goalId() !== currentGoal || !article.isConnected) return;
    const form = article.querySelector<HTMLFormElement>("[data-event-form]:not([hidden])");
    if (!form || !form.isConnected) return;
    const config = form.querySelector<HTMLInputElement>('[name="expected_config_version"]');
    const agreement = form.querySelector<HTMLInputElement>('[name="expected_agreement_version"]');
    if (config) config.value = String(state.config?.version ?? 0);
    if (agreement) agreement.value = String(state.agreement?.version ?? 0);
    form.dataset.agreementVersion = String(state.agreement?.version ?? 0);
    if (typeof state.review_version === "string" && state.review_version) {
      form.dataset.reviewVersion = state.review_version;
    }
    clearDecision(form);
    delete form.dataset.idempotencyKey;
    drafts.save(form);
    const box = article.querySelector<HTMLElement>("[data-event-conflict]");
    if (box) {
      box.hidden = false;
      box.innerHTML = "<p>" + escapeHtml(globalThis.t.text("goals.event-document-client.switched-current-version-check-inputs-before-submitting")) + "</p>" + conflictLines(state);
    }
  };
  const loadMore = async (more: HTMLButtonElement) => {
    const requestId = ++moreRequest;
    const currentGoal = goalId();
    more.disabled = true;
    try {
      const body = await molisWorkRequest<{ items?: TimelineItem[]; next_cursor?: unknown } | null>(goalPath(currentGoal, "/event-timeline?before_cursor=" + encodeURIComponent(more.dataset.nextCursor || "") + "&limit=40"), { fallback: globalThis.t.text("goals.event-document-client.could-not-load-earlier-records-please-retry") }) ?? {};
      if (requestId !== moreRequest || goalId() !== currentGoal) return;
      const nav = root()?.querySelector<HTMLElement>("[data-event-timeline]");
      if (nav) appendTimelineItems(nav, body.items || [], reading);
      if (!body.next_cursor) {
        more.hidden = true;
        more.dataset.nextCursor = "";
      }
      else more.dataset.nextCursor = String(body.next_cursor);
    } catch (error) {
      if (requestId === moreRequest && goalId() === currentGoal) showError?.(globalThis.t.text("goals.event-document-client.could-not-load-earlier-records-please-retry"), error);
    } finally { more.disabled = false; }
  };
  const removeTypeField = (button: HTMLElement) => {
    const form = button.closest("form");
    if ((form?.querySelectorAll(".type-field-row").length ?? 0) < 2) {
      showStatusText(form?.querySelector<HTMLElement>("[data-form-status]") ?? null, globalThis.t.text("goals.event-document-client.keep-least-one-field"));
      return;
    }
    button.closest(".type-field-row")?.remove();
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

  /** The click handlers, first match wins: each names the element it acts on. */
  const clicks: ReadonlyArray<readonly [string, (target: HTMLElement, article: HTMLElement) => void]> = [
    ["[data-timeline-item]", (item, article) => toggleTimelineItem(article, item)],
    ["[data-goal-conversation]", (button) => conversations?.open(button)],
    ["[data-action=timeline]", () => showDetail(false)],
    ["[data-event-back]", () => {
      reading.reader = "";
      reading.form = "";
      hidePanels(true);
    }],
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
    ["[data-event-reader]", (reader) => showForm(reader.dataset.eventReader || "", undefined, reader)],
    ["[data-event-form-open]", (open) => showForm(open.dataset.eventFormOpen || "", open.dataset.typeId, open)],
    ["[data-event-report]", (report) => showForm("report", report.dataset.eventReport, report)],
    ["[data-add-type-field]", (add) => { add.closest("form")?.querySelector("[data-type-fields]")?.append(typeFieldRow()); }],
    ["[data-remove-type-field]", (remove) => removeTypeField(remove)],
  ];
  const onClick = (event: MouseEvent) => {
    const target = elementOf(event);
    const article = target?.closest<HTMLElement>("[data-goal-event-document]");
    if (!target || !article || article !== root()) return;
    if (article.querySelector('[data-event-form][aria-busy="true"]')) {
      event.preventDefault();
      return;
    }
    for (const [selector, act] of clicks) {
      const hit = target.closest<HTMLElement>(selector);
      if (hit) {
        act(hit, article);
        return;
      }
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
      if (menu) {
        event.preventDefault();
        menu.open = false;
        menu.querySelector<HTMLElement>("summary")?.focus();
        return;
      }
    }
    if (!target.closest("[data-event-timeline]")) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (target.matches("input, textarea, select")) return;
    const items = timelineItems().filter((item) => !item.hidden);
    const current = items.findIndex((item) => item.getAttribute("aria-current") === "true");
    const next = items[event.key === "ArrowDown" ? Math.min(items.length - 1, current + 1) : Math.max(0, current - 1)];
    if (next) {
      event.preventDefault();
      void loadEventBody(next, true);
      next.focus();
    }
  };
  const onChange = (event: Event) => {
    const input = elementOf(event);
    const form = input?.closest<HTMLFormElement>("[data-event-form]");
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement) || !form || form.closest("[data-goal-event-document]") !== root()) return;
    clearHold(form);
    if (input instanceof HTMLInputElement && input.name === "effect" && input.checked) {
      const opposite = Object.hasOwn(OPPOSITE_EFFECT, input.value) ? OPPOSITE_EFFECT[input.value] : undefined;
      const other = opposite ? form.querySelector<HTMLInputElement>('[name="effect"][value="' + opposite + '"]') : null;
      if (other) other.checked = false;
    }
    if (form.dataset.eventForm === "concern" && (input.name === "concern_id" || input.name === "action" || input.name === "cited_decision_id")) syncConcernForm(form, input.name);
  };

  // The objects a concern cites carry only kind and id: each is named by the surface that opens its kind (the plugins' own
  // declarations), and then opens through the workbench like any other item (an item side view first). A kind no surface opens stays text.
  const lifecycle = new AbortController();
  let wasConnected = documentPane.isConnected;
  let observer: MutationObserver | null = null;
  const dispose = () => {
    lifecycle.abort();
    references?.dispose();
    observer?.disconnect();
    observer = null;
  };
  const keepAlive = () => {
    if (documentPane.isConnected) {
      wasConnected = true;
      return true;
    }
    if (wasConnected) {
      dispose();
      return false;
    }
    return true;
  };

  const references = host.references ? mountConcernReferences(documentPane, host.references, lifecycle.signal) : null;
  const conversations = host.references ? goalConversations(root, host.references, lifecycle.signal) : null;
  /** The Goal's closed row says how many inputs it has and how many wait for the person: counted from the list, which accepting, adding and removing change in place. */
  const countInputs = () => {
    const article = root(), list = article?.querySelector("[data-goal-inputs]"), said = article?.querySelector("[data-goal-materials-entry] > span:nth-of-type(2)");
    if (!list || !said) return;
    const count = list.querySelectorAll("article").length, waiting = list.querySelectorAll("[data-placement-input-accept]").length;
    const words = waiting ? globalThis.t.text("goals.event-document-ui.count-inputs-waiting", { count, waiting })
      : count ? globalThis.t.text("goals.event-document-ui.count", { count }) : globalThis.t.text("goals.event-document-ui.create-link");
    if (said.textContent === words) return;
    said.textContent = words;
    host.changedInPlace();
  };
  /** The same for what the Goal hands in: a proposal the person answered is counted, or gone, at once, and the closure form follows. */
  const countDeliverables = () => {
    const article = root(), section = article?.querySelector<HTMLElement>("[data-goal-deliverables]"), entry = article?.querySelector<HTMLElement>("[data-goal-deliverables-entry]");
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
    host.changedInPlace();
    const form = article?.querySelector<HTMLElement>('[data-event-form="closure"]');
    if (form) proposalsAnswered(form, new Set(rows.map((row) => row.dataset.versionUuid!)));
  };

  document.addEventListener("click", (event) => {
    if (!keepAlive()) return;
    const target = elementOf(event);
    root()?.querySelectorAll<HTMLDetailsElement>("[data-record-menu][open], .goal-more[open]").forEach((menu) => {
      if (!target || !menu.contains(target)) menu.open = false;
    });
  }, { signal: lifecycle.signal });
  documentPane.addEventListener("click", onClick, { signal: lifecycle.signal });
  documentPane.addEventListener("change", onChange, { signal: lifecycle.signal });
  documentPane.addEventListener("input", (event) => clearHold(elementOf(event)?.closest<HTMLElement>("[data-event-form]")), { signal: lifecycle.signal });
  documentPane.addEventListener("submit", onSubmit, { signal: lifecycle.signal });
  documentPane.addEventListener("keydown", onKeydown, { signal: lifecycle.signal });
  documentPane.addEventListener("toggle", (event) => {
    const target = elementOf(event);
    if (target instanceof HTMLDetailsElement && target.matches("[data-goal-info]") && target.closest("[data-goal-event-document]") === root()) reading.infoOpen = target.open;
  }, { capture: true, signal: lifecycle.signal });
  window.addEventListener("resize", () => {
    if (!keepAlive()) return;
    requestAnimationFrame(() => {
      if (!keepAlive()) return;
      syncPanelPresence();
    });
  }, { signal: lifecycle.signal });
  observer = new MutationObserver(() => { if (keepAlive()) { references?.refresh(); countInputs(); countDeliverables(); } });
  observer.observe(documentPane, { childList: true, subtree: true });

  return {
    dispose,
    isDisposed: () => lifecycle.signal.aborted,
    openEventReader(name: string) { showForm(name); },
    /** Which conversations worked on the Goal on show, and how they stand now. */
    readConversations() { void conversations?.load(); },
    bindGoalEventDocument(restore?: EventRestore | null) {
      const article = root();
      const current = goalId();
      if (article) {
        giveNewIds(article);
        void drafts.restorePlans(article);
      }
      // A closure form kept through the redraw reads its list again when it is next shown.
      delete article?.querySelector<HTMLElement>("[data-closure-deliverables]")?.dataset.loadedFor;
      void conversations?.load();
      const restoreForGoal = restore && (!restore.goal || restore.goal === current) ? restore : null;
      if (reading.goal !== current) resetReading(current);
      const info = article?.querySelector<HTMLDetailsElement>("[data-goal-info]");
      if (info && !info.dataset.initialized) {
        info.open = restoreForGoal?.infoOpen ?? reading.infoOpen ?? !narrow();
        info.dataset.initialized = "true";
      }
      if (restoreForGoal?.item) reading.item = restoreForGoal.item;
      if (restoreForGoal?.filter) reading.filter = restoreForGoal.filter;
      if (restoreForGoal?.reader) reading.reader = restoreForGoal.reader;
      if (restoreForGoal?.form !== undefined) {
        reading.form = restoreForGoal.form;
        reading.typeId = restoreForGoal.typeId ?? "";
      }
      hidePanels();
      timelineItems().forEach((node) => applyLaneFilter(node, reading.filter || "all"));
      if (reading.item) timelineItems().forEach((node) => node.setAttribute("aria-current", String(node.dataset.timelineItem === reading.item)));
      if (reading.form) showForm(reading.form, reading.typeId);
      else if (reading.reader) showForm(reading.reader);
      else if (reading.item) void locateHistory(reading.item);
    },
  };
}

/** Why a completion did not take effect, as the closure answered it: a code and the author words it quotes (plugins-10). */
interface UnmetReason { readonly code: string; readonly words?: string; readonly missing?: readonly string[] }

/** The reason in the reader's language; each code's sentence is chosen here, as the Goal page's server words do (`event-title.ts`). */
function unmetReasonWords(reason: UnmetReason): string {
  const words = reason.words ?? "";
  switch (reason.code) {
    case "goals.event_closure.missing_agreement":
      return globalThis.t.text("goals.unmet.missing-agreement", { parts: listArg((reason.missing ?? []).map((part) => part === "outcome"
        ? globalThis.t.text("goals.unmet.part.outcome") : globalThis.t.text("goals.unmet.part.requirement"))) });
    case "goals.event_closure.missing_result": return globalThis.t.text("goals.unmet.missing-result");
    case "goals.event_closure.requirement_rejected": return globalThis.t.text("goals.unmet.requirement-rejected", { statement: words });
    case "goals.event_closure.human_decision_required": return globalThis.t.text("goals.unmet.human-decision-required", { statement: words });
    case "goals.event_closure.requirement_unsupported": return globalThis.t.text("goals.unmet.requirement-unsupported", { statement: words });
    case "goals.event_closure.blocking_concern": return globalThis.t.text("goals.unmet.blocking-concern", { title: words });
    case "goals.event_closure.open_dependency": return globalThis.t.text("goals.unmet.open-dependency", { title: words });
    case "goals.event_closure.human_approval_required": return globalThis.t.text("goals.unmet.human-approval-required");
    case "goals.event_closure.pending_decision": return globalThis.t.text("goals.unmet.pending-decision", { question: words });
    case "goals.event_closure.denied_action": return globalThis.t.text("goals.unmet.denied-action");
    default: return globalThis.t.text("goals.unmet.other");
  }
}
