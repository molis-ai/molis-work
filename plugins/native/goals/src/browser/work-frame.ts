import type { GoalsPageData } from "./types.js";

export interface WorkFrameHost {
  readonly documentPane: HTMLElement;
  readonly getSelected: () => string;
  readonly getState: () => GoalsPageData;
}

/**
 * The open Goal's frame (`[data-goal-node-workspace]`): its heading names the open Goal and shows its status, and its
 * document is the Goal's details, always open.
 */
export function workFrameClient(host: WorkFrameHost) {
  const { documentPane, getSelected, getState } = host;
  const frame = document.querySelector<HTMLElement>("[data-goal-node-workspace]");
  const syncGoalMode = () => {
    if (!frame) return;
    const goalId = getSelected();
    const item = getState().goals.find(entry => entry.goal.goal_id === goalId);
    const title = frame.querySelector("[data-workspace-goal-title]");
    if (title) title.textContent = item?.goal.title || "";
    const status = frame.querySelector<HTMLElement>("[data-workspace-goal-status]");
    const source = documentPane.querySelector(".goal-info-popover > summary .goal-status");
    if (status) {
      status.className = source?.className || "mw-object-status goal-status";
      status.setAttribute("data-workspace-goal-status", "");
      status.dataset.craftFocal = goalId ? "goal:" + goalId : "";
      status.innerHTML = source?.innerHTML || "";
    }
    frame.dataset.viewMode = "document";
    frame.dataset.detailsOpen = "true";
    documentPane.hidden = false;
    const info = documentPane.querySelector<HTMLDetailsElement>("[data-goal-info]");
    if (info) info.open = true;
  };
  // Opening a form or reader starts it at the top of the Goal.
  const aside = frame?.querySelector("[data-goal-details-aside]");
  if (aside) new MutationObserver(() => {
    const editing = aside.querySelector(".goal-event-document.is-editing-goal");
    if (!editing) return;
    aside.scrollTop = 0;
    editing.scrollTop = 0;
  }).observe(aside, { subtree: true, attributes: true, attributeFilter: ["class"] });
  return { syncGoalMode };
}
