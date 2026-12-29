/** Only the open entry needs measuring. Move controls, including the workbench's to-do receipt, so there
 * is just one instance and both keyboard navigation and pointer actions follow the visible choices. */
export function fitInboxToolbar(bar: HTMLElement): () => void {
  const actions = bar.querySelector<HTMLElement>(".inbox-actions")!;
  const more = actions.querySelector<HTMLElement>("[data-inbox-more]")!;
  const overflow = actions.querySelector<HTMLElement>("[data-inbox-overflow]")!;
  const todo = actions.querySelector<HTMLElement>("[data-context-intake]")!;
  const ai = actions.querySelector<HTMLElement>(".inbox-ai");
  const materials = actions.querySelector<HTMLElement>("[data-inbox-material-actions]");
  const choices = [...actions.querySelectorAll<HTMLElement>("[data-inbox-compose-mode]")];
  const fit = () => {
    const width = bar.clientWidth;
    if (!width) return;
    const foldAI = width < 630, foldTodo = width < 520;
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
  };
  fit();
  const observer = new ResizeObserver(fit);
  observer.observe(bar);
  return () => observer.disconnect();
}

export function focusedMenuChoice(active: Element | null): string | undefined {
  if (!active?.closest(".inbox-actions :popover-open") || !(active instanceof HTMLElement)) return;
  if (active.dataset.inboxComposeMode) return `[data-inbox-compose-mode="${CSS.escape(active.dataset.inboxComposeMode)}"]`;
  if (active.hasAttribute("data-context-intake")) return "[data-context-intake]";
  if (active.hasAttribute("data-inbox-original-choice")) return "[data-inbox-original-choice]";
  if (active.dataset.inboxAction === "dismissed") return "[data-inbox-action=dismissed]";
  return;
}
