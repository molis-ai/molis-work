import type { UiProjectReviewPort } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbortError as defaultIsAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { GOALS_DECISION_ACTIONS, type RetainedDecision } from "../page/decision-actions.js";
import { responseFailure } from "./dom.js";
import { buildPayload, conflictLines, type EventState, fieldError, formPath, typeFields } from "./event-forms.js";
import type { FormDrafts } from "./form-drafts.js";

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

export interface EventDocumentReading {
  goal: string;
  item: string;
  filter: string;
  reader: string;
  form: string;
  typeId: string;
  infoOpen: boolean | null;
  hold: string;
}

export interface EventSubmissionHost {
  readonly isAbortError?: (error: unknown) => boolean;
  readonly showError?: (fallback: string, error?: unknown) => void;
  readonly showStatus?: (message: string) => void;
  readonly projectReview?: UiProjectReviewPort;
  readonly drafts: Pick<FormDrafts, "save" | "clear"> & Partial<Pick<FormDrafts, "discard">>;
  readonly reloadDocument: (goalId: string, restore: EventRestore) => Promise<boolean | null>;
}

/** Why a completion did not take effect, as the closure answered it: a code and the author words it quotes (plugins-10). */
interface UnmetReason {
  readonly code: string;
  readonly words?: string;
  readonly missing?: readonly string[];
}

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

interface DecisionResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

const newKey = () => globalThis.crypto?.randomUUID?.() || (String(Date.now()) + Math.random());

export const showStatusText = (status: HTMLElement | null, text: string) => {
  if (!status) return;
  status.hidden = false;
  status.textContent = text;
};

/** The reason in the reader's language; each code's sentence is chosen here, as the Goal page's server words do (`event-title.ts`). */
function unmetReasonWords(reason: UnmetReason): string {
  const words = reason.words ?? "";
  switch (reason.code) {
    case "goals.event_closure.missing_agreement":
      return globalThis.t.text("goals.unmet.missing-agreement", {
        parts: listArg((reason.missing ?? []).map((part) => (part === "outcome"
          ? globalThis.t.text("goals.unmet.part.outcome")
          : globalThis.t.text("goals.unmet.part.requirement")))),
      });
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

function readBreak(status: HTMLElement | null, error: unknown, form: string | undefined): void {
  if (!status) return;
  status.hidden = false;
  // A conflict or an unconfirmed write and its call ID remain visible alongside a failed read.
  status.querySelector("[data-failed-read]")?.remove();
  const issue = document.createElement("span");
  issue.dataset.failedRead = "";
  status.append(issue);
  molisWorkRequest.show(issue, error, globalThis.t.text("goals.event-document-client.read-disconnected"));
  const saved = status.closest<HTMLFormElement>("[data-event-form]")?.dataset.writeReceipt;
  issue.append(" · " + (saved
    ? globalThis.t.text("goals.event-document-client.saved-retry-reading-will-not-write-another-record")
    : globalThis.t.text("goals.event-document-client.check-before-resubmit")));
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "mw-btn mw-btn--secondary";
  // A failed read must keep the intended destination, not reopen a form already saved.
  retry.dataset.retryRead = form || "";
  retry.textContent = globalThis.t.text("goals.event-document-client.retry-reading");
  issue.append(retry);
}

/** Whether a form may be sent as it stands; a refusal says why in the form's status line. */
function readyToSend(form: HTMLFormElement, kind: string, status: HTMLElement | null): boolean {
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
}

/** Conflict handling, read-back recovery, and draft reset for event forms. */
function createRecoveryFlow(
  host: EventSubmissionHost,
  goalId: () => string,
  goalPath: (goal: string, path: string) => string,
  reading: EventDocumentReading,
  captureRestore: () => EventRestore,
  hidePanels: (restoreFocus?: boolean) => void,
  clearDecision: (form: HTMLFormElement) => void,
  reread: (goal: string, restore: EventRestore) => Promise<boolean | null>,
) {
  const { isAbortError = defaultIsAbortError, showError, showStatus, drafts } = host;
  const readEventState = async (goal: string): Promise<EventState> => {
    try { return await molisWorkRequest<EventState | null>(goalPath(goal, "/event-state")) ?? {}; }
    catch { /* The conflict still shows; only its current values are left out. */ return {}; }
  };

  /** A 409: a protected decision version conflict keeps the input and shows the current versions; any other refusal reads the document back. */
  const answerConflict = async (form: HTMLFormElement, kind: string, body: FormReply, statusCode: number, currentGoal: string, restore: EventRestore, status: HTMLElement | null, conflict: HTMLElement | null) => {
    const versionConflict = kind === "decision" && body.code === "actions.conflict";
    if (!versionConflict) {
      // What this key recorded is an earlier sending: what the form says now is still to be sent, as a new one.
      delete form.dataset.idempotencyKey;
      drafts.save(form);
      const message = globalThis.t.text("goals.event-document-client.conflict-not-saved");
      const failure = responseFailure(body, statusCode, message);
      if (status) {
        status.hidden = false;
        molisWorkRequest.show(status, failure);
      }
      try {
        if (await reread(currentGoal, restore)) showError?.(message, failure);
      } catch (readError) { readBreak(status, readError, restore.form); }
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
      if (summary) molisWorkRequest.show(summary, responseFailure(body, statusCode, globalThis.t.text("goals.event-document-client.current-agreement-has-changed-input-kept")));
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
      if (status) { status.hidden = false; status.innerHTML = reading.hold; }
    }
    const nextForm = refused ? restore.form : "";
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
    if (refused) { showStatus?.(globalThis.t.text("goals.event-document-client.close-out-did-not-take-effect-top-now")); return; }
    // The person's completion took effect; what was still unmet goes with it as a hint, kept in the closure's history entry.
    const hints = kind === "closure" && body.completion_applied === true ? body.unmet_reasons?.length ?? 0 : 0;
    showStatus?.(hints
      ? globalThis.t.text("goals.event-document-client.completed-with-open-items", { count: hints })
      : globalThis.t.text("goals.event-document-client.saved-top-now-shows-current-authoritative-state"));
    reading.form = "";
    reading.reader = "";
    hidePanels(true);
  };

  const retryRead = async (button: HTMLElement) => {
    const owner = button.closest<HTMLFormElement>("[data-event-form]");
    if (!owner?.isConnected || button.getAttribute("aria-busy") === "true") return;
    const status = owner.querySelector<HTMLElement>("[data-form-status]");
    button.setAttribute("aria-busy", "true");
    const form = button.dataset.retryRead;
    try {
      if (await reread(goalId(), { ...captureRestore(), form })) showStatus?.(owner.dataset.writeReceipt
        ? globalThis.t.text("goals.event-document-client.saved-top-now-shows-current-authoritative-state")
        : globalThis.t.text("goals.event-document-client.check-after-reload"));
    } catch (error) {
      readBreak(status, error, form);
      showError?.(globalThis.t.text("goals.event-document-client.read-disconnected"), error);
    } finally { button.removeAttribute("aria-busy"); }
  };

  const retryAgainstCurrent = async (article: HTMLElement) => {
    const currentGoal = goalId();
    let state: EventState;
    try {
      state = await molisWorkRequest<EventState | null>(goalPath(currentGoal, "/event-state")) ?? {};
    } catch (error) {
      if (isAbortError(error) || goalId() !== currentGoal || !article.isConnected) return;
      const message = globalThis.t.text("goals.event-document-client.read-disconnected");
      const status = article.querySelector<HTMLFormElement>("[data-event-form]:not([hidden])")?.querySelector<HTMLElement>("[data-form-status]") ?? null;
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
    if (typeof state.review_version === "string" && state.review_version) form.dataset.reviewVersion = state.review_version;
    clearDecision(form);
    delete form.dataset.idempotencyKey;
    drafts.save(form);
    const box = article.querySelector<HTMLElement>("[data-event-conflict]");
    if (box) {
      box.hidden = false;
      box.innerHTML = "<p>" + escapeHtml(globalThis.t.text("goals.event-document-client.switched-current-version-check-inputs-before-submitting")) + "</p>" + conflictLines(state);
    }
  };

  /** The form is drawn again as the Goal stands, without the draft; when it cannot be read, the draft stays. */
  const startOver = async (form: HTMLFormElement) => {
    form.inert = true;
    (drafts.discard ?? drafts.clear)(form);
    form.removeAttribute("data-live-dirty");
    try { await reread(goalId(), captureRestore()); }
    catch { /* The page has said the Goal could not be read. */
      form.setAttribute("data-live-dirty", "true");
      drafts.save(form);
    } finally { form.inert = false; }
  };

  return [answerConflict, afterSaved, retryRead, retryAgainstCurrent, startOver] as const;
}

/** Authoritative event-form submission, two-phase decision approval, 409 conflict recovery and read-back retry. */
export function createEventSubmission(
  host: EventSubmissionHost,
  root: () => HTMLElement | null,
  goalId: () => string,
  goalPath: (goal: string, path: string) => string,
  reading: EventDocumentReading,
  saveDeliverables: (form: HTMLElement, currentGoal: string) => Promise<void>,
  captureRestore: () => EventRestore,
  hidePanels: (restoreFocus?: boolean) => void,
) {
  const { showError, projectReview, drafts, reloadDocument } = host;
  const disconnected = () => new Error(globalThis.t.text("goals.event-document-client.read-disconnected"));
  // A form's own write; its 409 and field errors read the answer itself. One the Host never answered keeps the input, and says so.
  const postForm = (goal: string, path: string, body: Record<string, unknown>) => molisWorkRequest<Response>(goalPath(goal, path), {
    method: "POST", headers: { accept: "application/json" }, body, as: "response",
  });
  const { postDecision, clearDecision } = createDecisionPoster(goalId, disconnected, projectReview);
  /** Reads the document again; a read that could not happen is an error, one a newer read took over is not. */
  const reread = async (goal: string, restore: EventRestore) => {
    const replaced = await reloadDocument(goal, restore);
    if (replaced === false) throw disconnected();
    return replaced;
  };
  const [answerConflict, afterSaved, retryRead, retryAgainstCurrent, startOver] = createRecoveryFlow(
    host, goalId, goalPath, reading, captureRestore, hidePanels, clearDecision, reread,
  );

  const clearHold = (form: HTMLElement | null | undefined) => {
    if (!form || form.dataset.eventForm !== "closure" || !reading.hold) return;
    reading.hold = "";
    const note = form.querySelector<HTMLElement>("[data-form-status]");
    if (note) { note.hidden = true; note.textContent = ""; }
  };

  const submitForm = async (form: HTMLFormElement) => {
    if (form.getAttribute("aria-busy") === "true" || form.dataset.writeReceipt) return;
    const article = root(), currentGoal = goalId(), kind = form.dataset.eventForm || "";
    // A restored selection has no checkbox yet. Keep both the draft and its clear button until the list is ready.
    if (kind === "closure" && form.querySelector("[data-closure-deliverables][data-ticks]")) return;
    if (kind === "closure") reading.hold = "";
    const status = form.querySelector<HTMLElement>("[data-form-status]");
    const conflict = article?.querySelector<HTMLElement>("[data-event-conflict]") ?? null;
    if (conflict) { conflict.hidden = true; conflict.textContent = ""; }
    if (status) { status.hidden = true; status.textContent = ""; }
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
    const submit = form.querySelector<HTMLButtonElement>("[type=submit]");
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
      if (response.status === 409) { await answerConflict(form, kind, body, response.status, currentGoal, restore, status, conflict); return; }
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
      const awaitingRead = Boolean(form.dataset.writeReceipt && status?.querySelector("[data-retry-read]"));
      if (fields) fields.inert = awaitingRead;
      buttons.forEach(button => { button.disabled = awaitingRead && button === submit; });
      if (submit) submit.textContent = submitLabel;
      // A material whose pinning got no answer is no longer ticked: the draft follows.
      if (form.isConnected && !form.dataset.writeReceipt) drafts.save(form);
      if (form.isConnected && !form.hidden) (status?.querySelector<HTMLElement>("[data-retry-read]") || form.querySelector<HTMLElement>(":invalid") || submit)?.focus();
    }
  };

  return [clearHold, submitForm, retryRead, retryAgainstCurrent, startOver] as const;
}
