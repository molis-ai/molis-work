export interface WorkFrameHost {
  readonly documentPane: HTMLElement;
}

/**
 * The open Goal's frame (`[data-goal-node-workspace]`): a bar with the way back and the Goal's 「···」, over the Goal's document, always
 * open. The document draws its own menu; the bar shows the one of the document in view, whenever a document arrives or is redrawn.
 */
export function workFrameClient(host: WorkFrameHost) {
  const { documentPane } = host;
  const frame = document.querySelector<HTMLElement>("[data-goal-node-workspace]");
  const barEnd = frame?.querySelector<HTMLElement>("[data-goal-bar-end]");
  const syncBar = () => {
    if (!barEnd) return;
    const shown = documentPane.querySelector<HTMLElement>("[data-goal-view]:not([hidden])");
    const menu = shown?.querySelector<HTMLElement>(".goal-doc-more > [data-goal-more]");
    if (menu) barEnd.replaceChildren(menu);
    else if (!shown) barEnd.replaceChildren();
  };
  if (barEnd) new MutationObserver(syncBar).observe(documentPane, { subtree: true, childList: true });
  const syncGoalMode = () => {
    if (!frame) return;
    syncBar();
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
  syncBar();
  return { syncGoalMode };
}
