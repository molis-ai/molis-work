import { GOALS_PLUGIN_API } from "../plugin-api.js";
import { savedReadFailed, type Route } from "./dom.js";

export interface LifecycleHost {
  readonly route: Route;
  readonly showError: (fallback: string, error: unknown) => void;
  readonly navigate: (url: string) => void;
  readonly refreshBoard?: (force?: boolean) => Promise<unknown> | unknown;
  readonly restored?: (goalId: string) => void;
}

/** Archiving and restoring a Goal from its page. */
export function lifecycleClient(host: LifecycleHost) {
  const { route, showError, navigate, refreshBoard, restored } = host;
  const handleMatchedLifecycleClick = async (target: Element) => {
    const archiveAction = target.closest<HTMLButtonElement>("[data-goal-archive]");
    if (!archiveAction || archiveAction.disabled) return;
    archiveAction.disabled = true;
    const archived = archiveAction.dataset.goalArchive === "true";
    const goalId = archiveAction.dataset.goalId || "";
    const actionFailed = () => globalThis.t.text("goals.lifecycle-client.action-failed");
    try {
      await molisWorkRequest(route(GOALS_PLUGIN_API + "/goals/" + encodeURIComponent(goalId) + "/archive"), {
        method: "POST",
        body: { archived },
        fallback: actionFailed(),
      });
      if (refreshBoard) {
        restored?.(goalId);
        try { await refreshBoard(true); }
        catch (error) { savedReadFailed(showError, error); }
      } else {
        navigate(route((archived ? "/archive/goals/" : "/goals/") + encodeURIComponent(goalId)));
      }
    } catch (error) {
      showError(actionFailed(), error);
    } finally {
      archiveAction.disabled = false;
    }
  };
  const handleGoalLifecycleClick = (target: Element) => target.closest("[data-goal-archive]")
    ? handleMatchedLifecycleClick(target) : null;
  return { handleGoalLifecycleClick };
}
