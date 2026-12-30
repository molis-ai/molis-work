/** Only the open entry needs measuring. Move controls, including the workbench's to-do receipt, so there
 * is just one instance and both keyboard navigation and pointer actions follow the visible choices. */
export function fitInboxToolbar(bar: HTMLElement): () => void {
  const actions = bar.querySelector<HTMLElement>(".inbox-actions")!;
  const more = actions.querySelector<HTMLElement>("[data-inbox-more]")!;
  const overflow = actions.querySelector<HTMLElement>("[data-inbox-overflow]")!;
  const todo = actions.querySelector<HTMLElement>("[data-context-intake]")!;
  const reopen = actions.querySelector<HTMLElement>('[data-inbox-action="open"]');
  const receipt = reopen && todo.querySelector<HTMLElement>("[data-context-created]");
  const ai = actions.querySelector<HTMLElement>(".inbox-ai");
  const materials = actions.querySelector<HTMLElement>("[data-inbox-material-actions]");
  const choices = [...actions.querySelectorAll<HTMLElement>("[data-inbox-compose-mode]")];
  const fit = () => {
    const width = bar.clientWidth;
    if (!width) return;
    // Handled and ignored entries may open an existing to-do, never create one.
    // Keep the unavailable button out of the shared menu's keyboard order as well.
    if (receipt && todo.hidden !== receipt.hidden) todo.hidden = receipt.hidden;
    const foldAI = width < 630, foldTodo = width < 520 && !todo.hidden;
    if (ai && materials && ai.hidden !== foldAI) {
      if (materials.matches(":popover-open")) {
        materials.hidePopover();
        more.focus({ preventScroll: true });
      }
      (foldAI ? overflow : materials).prepend(...choices);
      ai.hidden = foldAI;
    }
    if (foldTodo !== overflow.contains(todo)) {
      todo.classList.toggle("mw-btn", !foldTodo);
      todo.classList.toggle("mw-btn--secondary", !foldTodo);
      todo.classList.toggle("mw-menu__item", foldTodo);
      if (foldTodo) todo.setAttribute("role", "menuitem");
      else todo.removeAttribute("role");
      (foldTodo ? overflow : actions).prepend(todo);
    }
    more.hidden = !overflow.childElementCount;
    if (more.hidden && overflow.matches(":popover-open")) {
      overflow.hidePopover();
      reopen?.focus({ preventScroll: true });
    }
  };
  fit();
  const observer = new ResizeObserver(fit);
  observer.observe(bar);
  if (!receipt) return () => observer.disconnect();
  // The host can deliver or revoke a receipt without changing the width of the bar.
  const updates = new MutationObserver(fit);
  updates.observe(receipt, { attributes: true, attributeFilter: ["hidden"] });
  return () => { observer.disconnect(); updates.disconnect(); };
}

export function focusedMenuChoice(active: Element | null): string | undefined {
  if (!active?.closest(".inbox-actions :popover-open") || !(active instanceof HTMLElement)) return;
  if (active.dataset.inboxComposeMode) return `[data-inbox-compose-mode="${CSS.escape(active.dataset.inboxComposeMode)}"]`;
  if (active.hasAttribute("data-context-intake")) return "[data-context-intake]";
  if (active.hasAttribute("data-inbox-original-choice")) return "[data-inbox-original-choice]";
  if (active.dataset.inboxAction === "dismissed") return "[data-inbox-action=dismissed]";
  return;
}
