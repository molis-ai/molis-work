import { isAbortError as defaultIsAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { GOALS_PLUGIN_ID } from "../identity.js";
import type { ReadGoalView } from "./dom.js";
import { GOAL_NOT_FOUND } from "../document-routes.js";
import { failureOf, keepUnsent } from "./dom.js";
import type { GoalCollection } from "./dom.js";

export interface DocumentHost {
  readonly documentPane: HTMLElement;
  readonly documentCollection: GoalCollection;
  readonly readGoalView: ReadGoalView;
  readonly recordGone?: (goalId: string) => void;
  readonly beforeReplace?: () => void;
  readonly afterReplace: (goalId: string, html: string) => void;
  readonly isAbortError?: (error: unknown) => boolean;
  readonly showError: (fallback: string, error?: unknown) => void;
}

/** Loads a Goal's document into the document pane. */
export function documentClient(host: DocumentHost) {
  const { documentPane, documentCollection, readGoalView, recordGone, beforeReplace, afterReplace, isAbortError = defaultIsAbortError, showError } = host;
  let goalDocumentRequest: AbortController | null = null;

  const replaceGoalDocument = (goalId: string, html: unknown) => {
    beforeReplace?.();
    const template = document.createElement("template");
    template.innerHTML = String(html || "").trim();
    const nextView = template.content.querySelector("[data-goal-view]");
    if (!nextView) throw new Error(globalThis.t.text("goals.document-client.incomplete-response"));
    const drawnFrom = nextView.outerHTML;
    const putBack = keepUnsent(documentPane);
    (documentPane.querySelector('[data-goal-surface]') || documentPane).replaceChildren(nextView);
    putBack();
    afterReplace(goalId, drawnFrom);
  };

  const setGoalDocumentBusy = (busy: boolean) => {
    if (busy) documentPane.setAttribute("aria-busy", "true");
    else documentPane.removeAttribute("aria-busy");
    documentPane.querySelector("[data-goal-document-loading]")?.remove();
    if (!busy) return;
    const indicator = document.createElement("div");
    indicator.className = "goal-document-loading";
    indicator.dataset.mwState = "running";
    indicator.dataset.goalDocumentLoading = "true";
    indicator.setAttribute("role", "status");
    indicator.textContent = globalThis.t.text("goals.document-client.loading-goal");
    (documentPane.querySelector('[data-goal-surface]') || documentPane).prepend(indicator);
  };

  const loadGoalDocument = async (goalId: string): Promise<boolean | null> => {
    goalDocumentRequest?.abort();
    const controller = new AbortController();
    goalDocumentRequest = controller;
    setGoalDocumentBusy(true);
    try {
      const html = await readGoalView({ route_kind: "document", view: documentCollection, goal_id: goalId }, controller.signal);
      if (goalDocumentRequest !== controller) return null;
      replaceGoalDocument(goalId, html);
      return true;
    } catch (error) {
      if (isAbortError(error) || goalDocumentRequest !== controller) return null;
      const failure = failureOf(error);
      // A Goal this project no longer has (Goals' own not-found, not any 404): its tab stays, struck through, and its pane says why.
      if (failure.status === 404 && failure.code === GOAL_NOT_FOUND) {
        if (recordGone) recordGone(goalId);
        else document.dispatchEvent(new CustomEvent("molis-work:record-gone", { detail: { plugin: GOALS_PLUGIN_ID, itemId: goalId } }));
      }
      showError(globalThis.t.text("goals.document-client.load-failed"), error);
      return false;
    } finally {
      if (goalDocumentRequest === controller) {
        goalDocumentRequest = null;
        setGoalDocumentBusy(false);
      }
    }
  };

  const cancelGoalDocument = () => {
    if (!goalDocumentRequest) return;
    goalDocumentRequest.abort();
    goalDocumentRequest = null;
    setGoalDocumentBusy(false);
  };

  return { loadGoalDocument, cancelGoalDocument };
}
