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
  let mounted: { view: HTMLElement; slot: HTMLElement; menu: HTMLElement } | null = null;
  const restoreMounted = () => {
    if (!mounted) return;
    const { slot, menu } = mounted;
    mounted = null;
    if (menu.parentElement === barEnd && slot.isConnected) {
      menu.removeAttribute("open");
      slot.append(menu);
    }
  };
  const syncBar = () => {
    if (!barEnd) return;
    const shown = documentPane.querySelector<HTMLElement>("[data-goal-view]:not([hidden])");
    const menu = shown?.querySelector<HTMLElement>(".goal-doc-more > [data-goal-more]");
    if (shown && menu) {
      const slot = menu.parentElement;
      if (mounted && mounted.view !== shown) restoreMounted();
      barEnd.replaceChildren(menu);
      mounted = slot ? { view: shown, slot, menu } : null;
      return;
    }
    if (shown && mounted && mounted.view === shown && mounted.menu.parentElement === barEnd) return;
    restoreMounted();
    if (barEnd.hasChildNodes()) barEnd.replaceChildren();
  };
  if (barEnd) new MutationObserver(syncBar).observe(documentPane, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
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
