import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { UiShowToastOptions } from "@molis-ai/molis-work-contracts/platform/ui";
import { GOALS_PLUGIN_API } from "../plugin-api.js";
import { savedReadFailed, type Route } from "./dom.js";
import type { FormDrafts } from "./form-drafts.js";

export interface DialogsHost {
  readonly dialog: HTMLDialogElement | null;
  readonly form: HTMLFormElement | null;
  readonly route: Route;
  readonly drafts: Pick<FormDrafts, "save" | "clear" | "restore"> & Partial<Pick<FormDrafts, "discard">>;
  readonly refreshBoard: (force?: boolean) => Promise<unknown> | unknown;
  readonly updateRelationPreviews: () => void;
  readonly clearCollectionUiState: () => void;
  readonly clearCurrentGoalUiState: () => void;
  readonly navigate: (url: string) => void;
  readonly selectGoal: (goalId: string) => Promise<unknown> | unknown;
  readonly showToast: (message: string, options?: boolean | UiShowToastOptions) => void;
  readonly showError: (fallback: string, error: unknown) => void;
  /** A Goal left the trash: the page goes back to the list it was opened from. */
  readonly restored: (goalId: string) => void;
}

export const textField = (form: HTMLFormElement | null, name: string) => {
  const item = form?.elements.namedItem(name);
  return item instanceof HTMLInputElement || item instanceof HTMLTextAreaElement ? item : null;
};

export const drawnAnew = (form: HTMLFormElement) => {
  delete form.dataset.liveDirty;
  const status = form.querySelector<HTMLElement>("[data-form-status]");
  if (status) status.hidden = true;
};

/** The form was sent, or is started over: its draft goes, and with it the line that says what came back. */
export const forgetWritten = (form: HTMLFormElement, drafts: DialogsHost["drafts"], discard = false) => {
  (discard ? (drafts.discard ?? drafts.clear) : drafts.clear)(form);
  drawnAnew(form);
};

// Whichever way the dialog closes short of a confirmed trash or restore, the close binds its own return point, and
// focus goes back to it once the board's refresh has settled: to it while it is still shown, else to the page's
// visible create entry — and only while the person has not already settled focus somewhere visible of their own and
// no dialog (a reopened trash dialog, the create dialog) holds focus. A stale hidden remnant (the folded-away entry
// the menu hides, the old dialog's own focus) does not block the way back. A confirmed trash or restore navigates.
// Shown is more than a box: the focus a closing dialog hands back can still carry geometry from menu content its
// fold has already closed, so every closed details ancestor decides — only a detail's own first summary line shows.
// An inert subtree or a disabled control is not a way back either, and none of this opens a hidden page.
function isShownElement(element: Element | null | undefined): HTMLElement | null {
  if (!(element instanceof HTMLElement) || !element.isConnected || (element as Partial<HTMLButtonElement>).disabled
    || element.getAttribute?.("aria-disabled") === "true"
    || !element.getClientRects().length || element.closest("[hidden],[inert]")) return null;
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (!(ancestor instanceof HTMLDetailsElement) || ancestor.open) continue;
    const summary = [...ancestor.children].find((child) => child.tagName === "SUMMARY");
    if (!summary || !summary.contains(element)) return null;
  }
  return element;
}

function settleTrashFocus(trashDialog: HTMLDialogElement | null, back: HTMLElement | null, goalId: string): void {
  if (!back || trashDialog?.open || document.querySelector("dialog[open]")) return;
  const current = document.activeElement;
  // Unset focus — none, the body, the root — is not a choice the person made: the way back stays open.
  const chosen = current instanceof Element && current !== document.body && current !== document.documentElement
    && current !== back && isShownElement(current);
  if (chosen) return;
  // A redrawn board may have taken the saved return point: the same Goal's own 目标要求 entry, beside the menu the
  // dialog was opened from, is the way back on a Goal's page (the package's own convention when an original entry is
  // lost; the work view shows the Goal's info open, without its summary), and a list page without one falls to a
  // genuinely usable create entry.
  const info = goalId ? document.querySelector('[data-goal-view="' + CSS.escape(goalId) + '"] [data-goal-requirements-entry]') : null;
  (isShownElement(back) || isShownElement(info) || isShownElement(document.querySelector("[data-open-create]")))?.focus({ preventScroll: true });
}

function populateTrashDialog(
  trashDialog: HTMLDialogElement,
  trashForm: HTMLFormElement,
  trashError: HTMLElement | null,
  trashSubmit: HTMLButtonElement | null,
  reason: HTMLInputElement | HTMLTextAreaElement | null,
  goalId: string,
  goalTitle: string,
): void {
  const setText = (selector: string, text: string) => {
    const node = trashDialog.querySelector(selector);
    if (node) node.textContent = text;
  };
  if (trashError) {
    trashError.hidden = true;
    trashError.textContent = "";
  }
  trashForm.dataset.trashGoal = goalId;
  drawnAnew(trashForm);
  if (reason) reason.value = "";
  setText("[data-goal-trash-title]", globalThis.t.text("goals.dialogs-client.move-trash"));
  setText("[data-goal-trash-description]", globalThis.t.text("goals.dialogs-client.confirm-goal-action"));
  setText("[data-goal-trash-target-title]", goalTitle);
  setText("[data-goal-trash-target-id]", goalId);
  setText("[data-goal-trash-note]", globalThis.t.text("goals.dialogs-client.can-be-undone-goal-history-kept-currently-active"));
  setText("[data-goal-trash-reason-label]", globalThis.t.text("goals.dialogs-client.why-move"));
  if (reason) reason.placeholder = globalThis.t.text("goals.dialogs-client.say-why-goal-should-leave-everyday-list-now");
  if (trashSubmit) trashSubmit.textContent = globalThis.t.text("goals.dialogs-client.move-trash");
}

function postTrashRequest(route: Route, goalId: string, trashed: boolean, reason = "") {
  return molisWorkRequest<{ status?: string; pending_relation_ids?: string[] }>(route(GOALS_PLUGIN_API + "/goals/" + encodeURIComponent(goalId) + "/trash"), {
    method: "POST",
    body: { trashed, reason },
    fallback: globalThis.t.text("goals.dialogs-client.action-failed"),
  });
}

/** Trash confirmation dialog, focus return, and one-click restore with undo for Goals. */
export function createTrashDialogController(host: DialogsHost) {
  const { route, drafts, refreshBoard, clearCollectionUiState, showToast } = host;
  const trashDialog = document.querySelector<HTMLDialogElement>("[data-goal-trash-dialog]");
  const trashForm = document.querySelector<HTMLFormElement>("[data-goal-trash-form]");
  const trashError = document.querySelector<HTMLElement>("[data-goal-trash-error]");
  const trashSubmit = document.querySelector<HTMLButtonElement>("[data-goal-trash-submit]");
  const trashReason = () => textField(trashForm, "reason");
  let trashIntent: { goalId: string; goalTitle: string } | null = null;
  let trashTrigger: HTMLElement | null = null;
  let trashPending = false;
  let restoring = false;

  const setTrashPending = (pending: boolean) => {
    trashPending = pending;
    trashForm?.setAttribute("aria-busy", String(pending));
    if (trashSubmit) {
      trashSubmit.disabled = pending;
      trashSubmit.textContent = globalThis.t.text(pending ? "goals.dialogs-client.saving" : "goals.dialogs-client.move-trash");
    }
    const reason = trashReason();
    if (reason) reason.readOnly = pending;
    trashDialog?.querySelectorAll<HTMLButtonElement>("[data-close-goal-trash]").forEach((button) => { button.disabled = pending; });
  };

  const closeGoalTrashDialog = () => {
    if (!trashDialog?.open || trashPending) return;
    // This close binds its own return point and Goal: a dialog opened before its refresh settles neither inherits
    // nor clears them.
    const back = trashTrigger;
    const goalId = String(trashIntent?.goalId || "");
    trashTrigger = null;
    trashDialog.close();
    trashIntent = null;
    void Promise.resolve(refreshBoard()).finally(() => settleTrashFocus(trashDialog, back, goalId));
  };

  trashDialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeGoalTrashDialog();
  });
  // A close that did not go through closeGoalTrashDialog leaves no stale trigger behind; the event may land after a
  // reopen, so a dialog that is open again keeps the trigger its own open just set.
  trashDialog?.addEventListener("close", () => {
    if (!trashDialog.open) trashTrigger = null;
  });

  /** Moving a Goal to the trash says what it pauses and takes an optional reason; restoring needs no dialog (`restoreGoal`). */
  const openGoalTrashDialog = (trigger: HTMLElement) => {
    if (!trashDialog || !trashForm || trashPending) return;
    const goalId = String(trigger.dataset.goalId || "").trim();
    const goalTitle = String(trigger.dataset.goalTitle || goalId).trim();
    if (!goalId) return;
    // The way back is a point that is shown: the menu summary the entry folded out of, else the entry itself —
    // never a button that closing the menu hides. Only the originating goal menu is the menu; a direct restore
    // entry outside one never closes an outer fold such as the Goal information disclosure.
    const menu = trigger.closest<HTMLDetailsElement>("details.goal-more");
    trashTrigger = isShownElement(menu && menu.querySelector(":scope > summary")) || isShownElement(trigger);
    trashIntent = { goalId, goalTitle };
    populateTrashDialog(trashDialog, trashForm, trashError, trashSubmit, trashReason(), goalId, goalTitle);
    // The menu that offered this action must not stay open: the host rightly reads an open menu as an active
    // interaction and skips the board refresh a close settles on. Only the nearest menu fold closes — the Goal
    // information fold above it stays as it is — and its summary, the visible way back, takes the focus so the
    // dialog's native return lands there too.
    if (menu && menu.open) {
      menu.open = false;
      isShownElement(menu.querySelector(":scope > summary"))?.focus({ preventScroll: true });
    }
    trashDialog.showModal();
    void drafts.restore(trashForm).then(() => {
      if (!matchMedia("(max-width: 760px)").matches) requestAnimationFrame(() => trashReason()?.focus());
    });
  };

  const submitGoalTrashForm = async () => {
    if (!trashIntent || !trashForm || !trashError || !trashSubmit || trashPending) return;
    // The reason is optional (BP goals trash reason optional).
    const reason = String(new FormData(trashForm).get("reason") || "").trim();
    trashError.hidden = true;
    const intent = { ...trashIntent };
    setTrashPending(true);
    try {
      const result = await postTrashRequest(route, intent.goalId, true, reason);
      if (!["trashed", "already_trashed"].includes(String(result?.status))) throw new Error(globalThis.t.text("goals.dialogs-client.molis-work-returned-unrecognized-trash-state"));
      // Close and refresh in place so side-panel / [data-surface-host] views never lock on dropped navigate-own messages (129-2).
      forgetWritten(trashForm, drafts);
      trashTrigger = null;
      trashDialog?.close();
      trashIntent = null;
      clearCollectionUiState();
      host.restored(intent.goalId);
      void Promise.resolve(refreshBoard(true)).catch(error => savedReadFailed(host.showError, error));
    } catch (error) {
      molisWorkRequest.show(trashError, error, globalThis.t.text("goals.dialogs-client.action-failed-check-try-again"));
      trashError.hidden = false;
    } finally {
      setTrashPending(false);
    }
  };

  // Restoring from the trash takes effect at once and offers its undo (UXP-09): it loses nothing, so it asks for nothing.
  const restoreGoal = async (trigger: HTMLElement) => {
    const goalId = String(trigger.dataset.goalId || "").trim();
    const goalTitle = String(trigger.dataset.goalTitle || goalId).trim();
    if (!goalId || restoring) return;
    restoring = true;
    const work = async () => {
      const result = await postTrashRequest(route, goalId, false);
      if (!["restored", "already_active"].includes(String(result?.status))) throw new Error(globalThis.t.text("goals.dialogs-client.molis-work-returned-unrecognized-trash-state"));
      return result;
    };
    let outcome;
    try {
      outcome = await (window.molisBusy ? window.molisBusy(trigger, work) : work());
    } catch (error) {
      restoring = false;
      host.showError(globalThis.t.text("goals.dialogs-client.restore-failed"), error);
      return;
    }
    restoring = false;
    clearCollectionUiState();
    host.restored(goalId);
    const refresh = () => Promise.resolve(refreshBoard(true)).catch(error => savedReadFailed(host.showError, error));
    void refresh();
    if (outcome?.status !== "restored") {
      showToast(globalThis.t.text("goals.dialogs-client.already-restored", { title: goalTitle }));
      return;
    }
    const message = outcome.pending_relation_ids?.length
      ? globalThis.t.text("goals.dialogs-client.restored-with-paused-links", { title: goalTitle })
      : globalThis.t.text("goals.dialogs-client.restored-title", { title: goalTitle });
    showToast(message, {
      tone: "success",
      undo: () => {
        void postTrashRequest(route, goalId, true).then(refresh, (error: unknown) => {
          host.showError(globalThis.t.text("goals.dialogs-client.undo-restore-failed"), error);
        });
      },
    });
  };

  const clearTrashDraft = () => {
    if (!trashForm || trashPending) return false;
    forgetWritten(trashForm, drafts, true);
    const reason = trashReason();
    if (reason) reason.value = "";
    reason?.focus();
    return true;
  };

  return [openGoalTrashDialog, closeGoalTrashDialog, submitGoalTrashForm, restoreGoal, clearTrashDraft, () => Boolean(trashDialog?.open)] as const;
}
