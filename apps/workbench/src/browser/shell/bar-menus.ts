/**
 * The panels the bottom bar's circles open (decision 101), drawn closed by the server (immersive-shell.ts `renderWorkbenchBar`): one
 * at a time, each rising from its own circle, or the one it names (`data-bar-from`: 「记一句」 is opened from inside the 项目 panel).
 * Opening one selects and starts nothing. It closes on a choice that goes somewhere, a press outside, Escape (the focus goes back
 * to its circle), the page moving on and the window losing the focus.
 */
export interface BarMenus {
  on(id: string, hooks: { opened?(): void; closed?(): void }): void;
  open(id: string): void;
  close(focus?: boolean): void;
  isOpen(id: string): boolean;
}

export function createBarMenus(bar: HTMLElement): BarMenus {
  const hooks = new Map<string, { opened?(): void; closed?(): void }>();
  const panel = (id: string) => bar.querySelector<HTMLElement>(`[data-bar-panel="${id}"]`);
  const circle = (id: string) => bar.querySelector<HTMLElement>(`[data-bar-menu="${panel(id)?.dataset.barFrom ?? id}"]`);
  let shown = "";
  const place = () => {
    const node = panel(shown),
      from = circle(shown)?.getBoundingClientRect();
    if (!node || !from) return;
    const frame = bar.getBoundingClientRect();
    node.style.left = Math.round(Math.max(10, Math.min(from.left, innerWidth - node.offsetWidth - 10)) - frame.left) + "px";
    node.style.bottom = Math.round(frame.bottom - from.top + 9) + "px";
    node.style.maxHeight = Math.round(from.top - 9 - 12) + "px";
  };
  const close = (focus?: boolean) => {
    if (!shown) return;
    const was = shown, menu = panel(was)!;
    // Navigation may close us before the click reaches this listener. Leave a new destination's focus alone.
    const giveBack = focus ?? menu.contains(document.activeElement);
    shown = "";
    menu.hidden = true;
    circle(was)?.setAttribute("aria-expanded", "false");
    hooks.get(was)?.closed?.();
    const from = giveBack ? circle(was) : null;
    from?.focus({ preventScroll: true });
    // Closed by a choice that goes somewhere, the circle only holds the focus for the place chosen: a plugin frame opened by that
    // choice still takes it when it is ready (plugin-frame/parent.ts). Escape and other explicit returns keep it on the circle.
    if (focus === undefined && from && document.activeElement === from && !from.hasAttribute("data-focus-holding")) {
      from.setAttribute("data-focus-holding", "");
      from.addEventListener("blur", () => from.removeAttribute("data-focus-holding"), { once: true });
    }
  };
  const open = (id: string) => {
    const node = panel(id);
    if (!node || shown === id) return;
    close(false);
    shown = id;
    node.hidden = false;
    circle(id)?.setAttribute("aria-expanded", "true");
    hooks.get(id)?.opened?.();
    place();
    const first = node.querySelector<HTMLElement>("textarea") ?? node.querySelector<HTMLElement>("input, [aria-current], a[href], button");
    first?.focus({ preventScroll: true });
  };
  bar.addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-bar-menu]")?.dataset.barMenu;
    if (!id) return;
    if (shown === id) close();
    else open(id);
  });
  document.addEventListener("click", (event) => {
    if (!shown) return;
    const path = event.composedPath();
    // A circle sees to its own panel; something elsewhere that adds to what this one shows (`data-bar-keeps`) leaves it open.
    if (path.some((node) => node instanceof Element && (node.matches("[data-bar-menu]") || node.getAttribute("data-bar-keeps") === shown))) return;
    const goes = path.some((node) => node instanceof Element && node.matches("a[href], [data-work-surface-open], [data-directory-open], [data-global-search-open]"));
    if (goes) close();
    else if (!path.includes(panel(shown)!)) close(false);
  });
  document.addEventListener("keydown", (event) => {
    if (!shown || event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const node = panel(shown)!;
    if (document.activeElement instanceof HTMLTextAreaElement) return;
    if (!node.contains(document.activeElement) || node.querySelector("[data-plugin-strip]")?.contains(document.activeElement)) return;
    const rows = [...node.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input")].filter((row) => row.checkVisibility());
    const next = rows[rows.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
    event.preventDefault();
    next?.focus();
  });
  document.addEventListener("molis-work:place-changed", () => close());
  addEventListener("molis:surface-interaction", () => close(false));
  addEventListener("blur", () => close(false));
  addEventListener("resize", place);
  return { on: (id, hook) => void hooks.set(id, { ...hooks.get(id), ...hook }), open, close, isOpen: (id) => shown === id };
}
