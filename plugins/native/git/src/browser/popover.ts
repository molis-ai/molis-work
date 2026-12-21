import type { GitPage } from "./page.js";

export interface Popover { toggle(open: boolean, focus?: boolean): void }

/** A box of choices under the button it belongs to. Escape, a press elsewhere or a choice closes it; the arrows go through `choices`. */
export function bindPopover(page: GitPage, box: HTMLElement, button: HTMLElement, choices: string, opened: () => void): Popover {
  const { lifetime, host } = page;
  const toggle = (open: boolean, focus = true): void => {
    if (box.hidden === !open) return;
    box.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (!open) { if (focus) button.focus({ preventScroll: true }); return; }
    const frame = host.root.getBoundingClientRect(), at = button.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(at.left - frame.left, frame.width - 368)) + "px";
    box.style.top = at.bottom - frame.top + 4 + "px";
    opened();
  };
  lifetime.listen(button, "click", () => toggle(box.hidden));
  lifetime.listen(box, "keydown", event => {
    const key = event as KeyboardEvent, rows = [...box.querySelectorAll<HTMLButtonElement>(choices)], field = box.querySelector<HTMLElement>("input");
    if (key.isComposing) return;
    if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); toggle(false); }
    else if (key.key === "Enter" && key.target === field) { key.preventDefault(); rows[0]?.click(); }
    else if (key.key === "ArrowDown" || key.key === "ArrowUp") {
      key.preventDefault();
      const to = rows.indexOf(document.activeElement as HTMLButtonElement) + (key.key === "ArrowDown" ? 1 : -1);
      (to < 0 ? field ?? rows[0] : rows[Math.min(to, rows.length - 1)])?.focus();
    }
  });
  lifetime.listen(host.root, "pointerdown", event => { const target = event.target as Element; if (!box.hidden && !box.contains(target) && !button.contains(target)) toggle(false, false); });
  return { toggle };
}
