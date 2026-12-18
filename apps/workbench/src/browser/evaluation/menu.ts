import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { esc } from "./common.js";

export interface MenuOption { readonly label: string; readonly note?: string; readonly chosen: boolean; readonly choose: () => void }

/**
 * A short list under the button that opened it; choosing closes it and redraws. Escape, a click elsewhere or leaving it closes it too.
 * `closed` runs however it closes, after any redraw.
 */
export function openMenu(anchor: HTMLElement, options: readonly MenuOption[], redraw: () => void, closed?: () => void): void {
  document.querySelector("[data-ev-menu]")?.remove();
  if (!options.length) return;
  const menu = document.createElement("div");
  menu.className = "ev-menu";
  menu.dataset.evMenu = "";
  menu.setAttribute("role", "menu");
  menu.innerHTML = options.map((option, at) => `<button type="button" role="menuitemradio" aria-checked="${option.chosen}" data-at="${at}"><span>${esc(option.label)}${option.note
    ? `<small>${esc(option.note)}</small>` : ""}</span>${option.chosen ? icon("check") : ""}</button>`).join("");
  const box = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - 320))}px`;
  menu.style.top = `${box.bottom + 6}px`;
  const close = (back = false) => {
    menu.remove(); document.removeEventListener("pointerdown", outside, true); anchor.setAttribute("aria-expanded", "false");
    if (back) anchor.focus();
    if (!chosen) closed?.();
  };
  let chosen = false;
  const outside = (event: Event) => { if (!menu.contains(event.target as Node) && event.target !== anchor) close(); };
  menu.addEventListener("click", event => {
    const item = (event.target as Element).closest<HTMLElement>("[data-at]");
    if (!item) return;
    options[Number(item.dataset.at)]!.choose();
    chosen = true;
    close();
    redraw();
    closed?.();
  });
  menu.addEventListener("keydown", event => {
    const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitemradio]")], at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") { event.preventDefault(); close(true); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); }
    else if (event.key === "Tab") close();
  });
  document.body.append(menu);
  anchor.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", outside, true);
  (menu.querySelector<HTMLElement>("[aria-checked=true]") ?? menu.querySelector<HTMLElement>("button"))?.focus();
}
