/**
 * The bar specimen's program (board/primitive-catalog.ts): the circles open their panels by the product's own code. The board holds no
 * project, so a press in a panel goes nowhere, the 加入 button only shows what it would become, and the input only wakes its send key.
 */
import { createBarMenus } from "../../browser/shell/bar-menus.js";

const stage = document.querySelector<HTMLElement>("[data-catalog-bar]");
const bar = stage?.querySelector<HTMLElement>("[data-work-bar]");
if (stage && bar) {
  createBarMenus(bar);
  const input = stage.querySelector<HTMLTextAreaElement>("[data-assistant-composer] .mw-composer__input");
  const send = stage.querySelector<HTMLButtonElement>("[data-assistant-composer] [data-composer-send]");
  input?.addEventListener("input", () => {
    if (send) send.disabled = !input.value.trim();
  });
  stage.addEventListener("click", (event) => {
    const toggle = (event.target as Element).closest<HTMLButtonElement>("[data-plugin-toggle]");
    if (!toggle || toggle.disabled) return;
    const adding = toggle.dataset.state === "available";
    toggle.closest(".plugin-rail-tile")!.classList.toggle("is-available", !adding);
    toggle.dataset.state = adding ? "added" : "available";
    toggle.classList.toggle("mw-btn--primary", !adding);
    toggle.classList.toggle("mw-btn--secondary", adding);
  });
}
