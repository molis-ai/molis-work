import { GOALS_PLUGIN_ID } from "../identity.js";
import type { UiPageFragmentResponse } from "@molis-ai/molis-work-contracts/platform/ui";
import { GOAL_NOT_FOUND } from "../document-routes.js";
import { failureOf } from "./dom.js";
import type { GoalCollection, Route } from "./types.js";

export interface DocumentHost {
  readonly documentPane: HTMLElement;
  readonly documentCollection: GoalCollection;
  readonly route: Route;
  readonly readPageFragment?: (path: string, options?: { readonly signal?: AbortSignal }) => Promise<UiPageFragmentResponse>;
  readonly recordGone?: (goalId: string) => void;
  readonly beforeReplace?: () => void;
  readonly afterReplace: () => void;
  readonly isAbortError: (error: unknown) => boolean;
  readonly showError: (message: string) => void;
}

/** Loads a Goal's document into the document pane. */
export function documentClient(host: DocumentHost) {
  const { documentPane, documentCollection, route, readPageFragment, recordGone, beforeReplace, afterReplace, isAbortError, showError } = host;
  let goalDocumentRequest: AbortController | null = null;

  const replaceGoalDocument = (html: unknown) => {
    beforeReplace?.();
    const template = document.createElement("template");
    template.innerHTML = String(html || "").trim();
    const nextView = template.content.querySelector("[data-goal-view]");
    if (!nextView) throw new Error(globalThis.t.text("goals.document-client.incomplete-response"));
    (documentPane.querySelector('[data-goal-surface]') || documentPane).replaceChildren(nextView);
    afterReplace();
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
      const path = route("/api/goals/" + encodeURIComponent(goalId) + "/document?view=" + documentCollection);
      let html: string;
      if (readPageFragment) {
        const res = await readPageFragment(path, { signal: controller.signal });
        if (goalDocumentRequest !== controller) return null;
        if (!res.ok) {
          const code = res.body && typeof res.body === "object" && "code" in res.body ? String((res.body as { code?: unknown }).code || "") : "";
          if (res.status === 404 && code === GOAL_NOT_FOUND) {
            if (recordGone) recordGone(goalId);
            else document.dispatchEvent(new CustomEvent("molis-work:record-gone", { detail: { plugin: GOALS_PLUGIN_ID, itemId: goalId } }));
          }
          showError(globalThis.t.text("goals.document-client.load-failed"));
          return false;
        }
        html = res.text;
      } else {
        html = await molisWorkRequest<string>(path, { signal: controller.signal, as: "text", fallback: globalThis.t.text("goals.document-client.load-failed") });
      }
      if (goalDocumentRequest !== controller) return null;
      replaceGoalDocument(html);
      return true;
    } catch (error) {
      if (isAbortError(error) || goalDocumentRequest !== controller) return null;
      const failure = failureOf(error);
      // A Goal this project no longer has (Goals' own not-found, not any 404): its tab stays, struck through, and its pane says why.
      if (failure.status === 404 && failure.code === GOAL_NOT_FOUND) {
        if (recordGone) recordGone(goalId);
        else document.dispatchEvent(new CustomEvent("molis-work:record-gone", { detail: { plugin: GOALS_PLUGIN_ID, itemId: goalId } }));
      }
      // A refusal, a missing Goal included, keeps the one copy this read has always shown; an unreachable Host says so.
      showError((failure.status ? "" : failure.message) || globalThis.t.text("goals.document-client.load-failed"));
      return false;
    } finally {
      if (goalDocumentRequest === controller) {
        goalDocumentRequest = null;
        setGoalDocumentBusy(false);
      }
    }
  };

  return { loadGoalDocument };
}
