import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import { renderMenuItem } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface MenuOption { readonly label: string; readonly note?: string; readonly chosen: boolean; readonly choose: () => void }

let activeAnchor: HTMLElement | null = null;
let closeActive: (() => void) | null = null;

/**
 * A short list anchored under the button that opened it, managed by the design system's anchored menu (top layer, placement,
 * scroll/resize tracking, Escape, outside press, arrow keys and focus return). Choosing closes it and redraws; `closed` runs
 * however it closes, after any redraw.
 */
export function openMenu(anchor: HTMLElement, options: readonly MenuOption[], redraw: () => void, closed?: () => void, event?: Event): void {
  event?.preventDefault();
  if (activeAnchor === anchor && closeActive) {
    closeActive();
    return;
  }
  closeActive?.();
  document.querySelectorAll("[data-ev-menu]").forEach((node) => node.remove());
  if (!options.length) return;
  installAnchoredMenu();
  const menu = document.createElement("div");
  menu.className = "mw-menu mw-anchored-menu";
  menu.id = "ev-menu-" + crypto.randomUUID();
  menu.dataset.evMenu = "";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  menu.innerHTML = options.map((option, at) => renderMenuItem({
    label: option.label,
    ...(option.note ? { description: option.note } : {}),
    id: `${menu.id}-${at}`,
    checked: option.chosen,
    attrs: { "data-at": String(at) },
  })).join("");
  anchor.dataset.anchoredMenu = "";
  anchor.setAttribute("popovertarget", menu.id);
  anchor.setAttribute("aria-expanded", "false");

  let done = false;
  const finish = (chosen: boolean) => {
    if (done) return;
    done = true;
    if (closeActive === dismiss) { closeActive = null; activeAnchor = null; }
    if (menu.isConnected && typeof menu.hidePopover === "function" && menu.matches?.(":popover-open")) menu.hidePopover();
    menu.remove();
    anchor.setAttribute("aria-expanded", "false");
    anchor.removeAttribute("popovertarget");
    delete anchor.dataset.anchoredMenu;
    if (chosen) redraw();
    closed?.();
  };
  const dismiss = () => finish(false);
  activeAnchor = anchor;
  closeActive = dismiss;

  menu.addEventListener("click", (clickEvent) => {
    const item = (clickEvent.target as Element).closest<HTMLElement>("[data-at]");
    if (!item) return;
    const option = options[Number(item.dataset.at)];
    if (!option) return;
    option.choose();
    finish(true);
  });
  menu.addEventListener("toggle", (toggleEvent) => {
    if ((toggleEvent as ToggleEvent).newState === "closed") finish(false);
  });
  document.body.append(menu);
  if (typeof menu.showPopover === "function") menu.showPopover();
  else anchor.setAttribute("aria-expanded", "true");
}
