import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon, renderMenuItem, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UNAVAILABLE_STAGE } from "../../unavailable-plugin-stage.js";
import type { PluginPanelHost } from "./ports.js";
export { createImmersiveNavigation } from "./immersive-navigation.js";
export { trackWindowActive } from "./window-focus.js";

interface MenuHooks {
  opened?(): void;
  closed?(): void;
  keepOpenOnItemRestore?: boolean;
}

/**
 * The panels the bottom bar's circles open (decision 101), drawn closed by the server (immersive-shell.ts `renderWorkbenchBar`): one
 * at a time, each rising from its own circle, or the one it names (`data-bar-from`: 「记一句」 is opened from inside the 项目 panel).
 */
export interface BarMenus {
  on(id: string, hooks: MenuHooks): void;
  open(id: string): void;
  close(focus?: boolean): void;
  isOpen(id: string): boolean;
}

export function createBarMenus(bar: HTMLElement): BarMenus {
  const hooks = new Map<string, MenuHooks>();
  const panel = (id: string) => bar.querySelector<HTMLElement>(`[data-bar-panel="${id}"]`);
  const circle = (id: string) =>
    bar.querySelector<HTMLElement>(`[data-bar-menu="${panel(id)?.dataset.barFrom ?? id}"]`);
  let shown = "";
  const place = () => {
    const node = panel(shown),
      from = circle(shown)?.getBoundingClientRect();
    if (!node || !from) return;
    const frame = bar.getBoundingClientRect();
    node.style.left =
      Math.round(Math.max(10, Math.min(from.left, innerWidth - node.offsetWidth - 10)) - frame.left) + "px";
    node.style.bottom = Math.round(frame.bottom - from.top + 9) + "px";
    node.style.maxHeight = Math.round(from.top - 9 - 12) + "px";
  };
  const close = (focus?: boolean) => {
    if (!shown) return;
    const was = shown,
      menu = panel(was)!;
    const giveBack = focus ?? menu.contains(document.activeElement);
    shown = "";
    menu.hidden = true;
    circle(was)?.setAttribute("aria-expanded", "false");
    hooks.get(was)?.closed?.();
    const from = giveBack ? circle(was) : null;
    from?.focus({ preventScroll: true });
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
    const first =
      node.querySelector<HTMLElement>("[data-project-choose]") ??
      node.querySelector<HTMLElement>("textarea") ??
      node.querySelector<HTMLElement>("input, [aria-current], a[href], button");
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
    if (
      path.some(
        (node) =>
          node instanceof Element && (node.matches("[data-bar-menu]") || node.getAttribute("data-bar-keeps") === shown),
      )
    )
      return;
    const goes = path.some(
      (node) =>
        node instanceof Element &&
        node.matches("a[href], [data-work-surface-open], [data-directory-open], [data-global-search-open]"),
    );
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
    if (
      !node.contains(document.activeElement) ||
      node.querySelector("[data-plugin-strip]")?.contains(document.activeElement)
    )
      return;
    // A heading focused after expanding a row is a starting point, not another stop on the way through.
    const rows = [...node.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, :focus")].filter((row) =>
      row.checkVisibility(),
    );
    const next = rows[rows.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
    event.preventDefault();
    next?.focus();
  });
  document.addEventListener("molis-work:place-changed", (event) => {
    if ((event as CustomEvent).detail?.restoringItem && hooks.get(shown)?.keepOpenOnItemRestore) return;
    close();
  });
  addEventListener("molis:surface-interaction", () => close(false));
  addEventListener("blur", () => close(false));
  addEventListener("resize", place);
  return {
    on: (id, hook) => void hooks.set(id, { ...hooks.get(id), ...hook }),
    open,
    close,
    isOpen: (id) => shown === id,
  };
}

/** Six stand in the bar, as drawn; what plugins add after them is in the menu beside them, with its name. */
const SHOWN = 6;
/** The tools at the right end of the bar, as many as there is room for (docs/design/whole-product). */
export function createBarTools(tools: HTMLElement, onFit: (width: number) => void) {
  const more = tools.querySelector<HTMLElement>("[data-side-more]");
  if (!more) return;
  const phone = matchMedia("(max-width: 760px)");
  const menu = document.createElement("div");
  menu.className = "mw-menu side-tools-menu";
  menu.setAttribute("popover", "manual");
  menu.setAttribute("role", "menu");
  menu.ariaLabel = more.ariaLabel;
  document.body.append(menu);
  const closeMenu = (refocus?: boolean) => {
    if (!menu.matches(":popover-open")) return;
    menu.hidePopover();
    more.setAttribute("aria-expanded", "false");
    if (refocus) more.focus({ preventScroll: true });
  };
  ["pointerdown", "focusin"].forEach((type) =>
    document.addEventListener(type, (event) => {
      if (menu.matches(":popover-open") && !menu.contains(event.target as Node) && !more.contains(event.target as Node))
        closeMenu(false);
    }),
  );
  const offered = () => [...tools.querySelectorAll<HTMLElement>("[data-side-tool]:not([hidden])")];
  const fit = () => {
    const all = offered();
    for (const tool of all) tool.removeAttribute("data-tucked");
    const { paddingLeft, paddingRight, columnGap } = getComputedStyle(tools),
      gap = parseFloat(columnGap),
      room = tools.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) + gap,
      each = (all[0]?.offsetWidth ?? 34) + gap;
    const n = phone.matches ? 0 : all.length <= SHOWN && all.length * each <= room ? all.length : Math.min(SHOWN, Math.max(0, Math.floor(room / each) - 1));
    all.forEach((tool, index) => tool.toggleAttribute("data-tucked", index >= n));
    const tucked = all.slice(n);
    more.toggleAttribute("hidden", !tucked.length);
    more.setAttribute("aria-pressed", String(tucked.some((tool) => tool.getAttribute("aria-pressed") === "true")));
    more.innerHTML = icon(phone.matches ? "panel" : "more");
    // The grid cell includes spare room. Only the buttons left in it, including More, set the column's width.
    const visible = n + Number(tucked.length > 0);
    if (!phone.matches && visible && each > gap) onFit(visible * each - gap);
  };
  more.addEventListener("click", () => {
    if (menu.matches(":popover-open")) {
      closeMenu(true);
      return;
    }
    menu.replaceChildren();
    for (const tool of offered().filter((one) => one.hasAttribute("data-tucked"))) {
      const glyph = tool.querySelector("use")?.getAttribute("href")?.replace("#icon-", "") as
        | PluginIconName
        | undefined;
      const open = tool.getAttribute("aria-pressed") === "true";
      menu.insertAdjacentHTML("beforeend", renderMenuItem({ label: tool.ariaLabel || "", iconName: glyph }));
      const item = menu.lastElementChild!;
      item.role = "menuitemcheckbox";
      item.ariaChecked = String(open);
      // The dot on the key that opened this menu is about one of these.
      if (tool.dataset.dot) (item as HTMLElement).dataset.dot = tool.dataset.dot;
      item.ariaDescription = tool.ariaDescription;
      item.addEventListener("click", () => {
        closeMenu(false);
        tool.click();
      });
    }
    menu.showPopover();
    more.setAttribute("aria-expanded", "true");
    const at = more.getBoundingClientRect();
    menu.style.left = Math.max(10, Math.min(at.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 10)) + "px";
    menu.style.top = Math.max(10, at.top - menu.offsetHeight - 9) + "px";
    menu.querySelector<HTMLElement>("button")?.focus();
  });
  menu.addEventListener("toggle", (event) => more.setAttribute("aria-expanded", String(event.newState === "open")));
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
  });
  fit();
  matchMedia("(pointer: coarse)").addEventListener("change", fit);
  let fitting = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(fitting);
    fitting = requestAnimationFrame(fit);
  }).observe(tools);
  new MutationObserver((records) => {
    if (records.some(({ target }) => target === tools || (target as HTMLElement).dataset.sideTool)) fit();
  }).observe(tools, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "aria-pressed"] });
}

function markUnavailableTiles(tiles: HTMLElement[]) {
  const t = globalThis.t;
  for (const tile of tiles) {
    const item = tile.querySelector<HTMLElement>("[data-work-surface-open]");
    const stage = item && `[data-work-surface="${CSS.escape(item.dataset.workSurfaceOpen!)}"]`;
    if (!stage || item.querySelector(".nav-warn-dot") || !document.querySelector(stage + UNAVAILABLE_STAGE)) continue;
    const held = document.querySelector(stage + " [data-owner-unavailable]");
    const dot = document.createElement("span");
    dot.className = "nav-warn-dot";
    dot.setAttribute("role", "img");
    dot.ariaLabel = t.text(
      held ? "workbench.navigation-presentation.unavailable-for-now" : "workbench.navigation-presentation.didn-t-start",
    );
    item.append(dot);
  }
}

function pluginRemovalMessage(tile: HTMLElement) {
  const t = globalThis.t;
  const listed = (value?: string) => (value ? globalThis.listArg(value.split("|").filter(Boolean)) : null);
  const list = listed(tile.dataset.dependents),
    affected = listed(tile.dataset.affected);
  if (list && affected)
    return t.text("workbench.navigation-presentation.press-again-remove-also-removes-affects", { list, affected });
  if (list) return t.text("workbench.navigation-presentation.press-again-remove-also-removes-list", { list });
  if (affected) return t.text("workbench.navigation-presentation.press-again-remove-affects-list", { affected });
  return t.text("workbench.navigation-presentation.press-again-remove");
}

/** The 插件 circle's panel (decision 101; docs/design/whole-product `plug`). */
export const mountPluginPanel = (menus: BarMenus, host: PluginPanelHost) => {
  const panel = document.querySelector<HTMLElement>("[data-plugin-panel]"),
    find = panel?.querySelector<HTMLInputElement>("[data-plugin-find]");
  if (!panel || !find) return;
  const t = globalThis.t;
  const tiles = () => [...panel.querySelectorAll<HTMLElement>("[data-plugin-tile]")];
  const entry = (tile: HTMLElement) => tile.querySelector<HTMLElement>(".plugin-rail-item")!;
  // An unadded plugin has a disabled title. Navigate to its Add button without changing membership.
  const targetOf = (tile: HTMLElement) => tile.querySelector<HTMLElement>("[data-plugin-toggle][data-state=available]:enabled") ?? entry(tile);
  const shown = () => tiles().filter((tile) => !tile.hidden);
  // Keep Tab, arrows and Enter in the same order. The rail may be replaced while the menu is open.
  let promoted: { tile: HTMLElement; next: Element | null } | undefined;
  const filter = () => {
    const needle = find.value.trim().toLocaleLowerCase();
    panel.toggleAttribute("data-finding", Boolean(needle));
    if (promoted) {
      const { tile, next } = promoted;
      if (panel.contains(tile) && (!next || next.parentElement === tile.parentElement))
        tile.parentElement!.insertBefore(tile, next);
      promoted = undefined;
    }
    const all = tiles();
    const named = needle ? all.filter((tile) =>
      tile.querySelector(".plugin-rail-ops")?.getAttribute("aria-label")?.trim().toLocaleLowerCase() === needle,
    ) : [];
    const exact = named.find((tile) => !tile.classList.contains("is-available")) ?? named[0];
    if (exact && exact !== all[0]) {
      promoted = { tile: exact, next: exact.nextElementSibling };
      exact.parentElement!.prepend(exact);
    }
    for (const tile of all) {
      tile.hidden = needle
        ? !(entry(tile).textContent || "").toLocaleLowerCase().includes(needle)
        : tile.classList.contains("is-available");
    }
    const hasResults = all.some((tile) => !tile.hidden);
    panel.querySelector<HTMLElement>("[data-plugin-panel-head]")!.hidden = Boolean(needle) || !hasResults;
    panel.querySelector<HTMLElement>("[data-plugin-panel-none]")!.hidden = !needle || hasResults;
    const left = all.filter((tile) => tile.classList.contains("is-available")).length;
    panel.querySelector<HTMLElement>("[data-plugin-panel-left]")!.textContent = left
      ? t.text("workbench.plugin-panel.left-n", { n: left })
      : "";
  };
  const take = (tile: HTMLElement | undefined, beside = false) => {
    if (!tile) return;
    const open = tile.querySelector<HTMLElement>("[data-work-surface-open]");
    if (!open) return targetOf(tile).focus();
    if (!beside) return open.click();
    menus.close();
    host.openBeside(open.dataset.workSurfaceOpen!);
  };
  let asking: {
    tile: HTMLElement;
    button: HTMLElement;
    label: string;
    title: string | null;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  const stopAsking = () => {
    if (!asking) return;
    const { tile, button, label, title } = asking;
    clearTimeout(asking.timer);
    tile.classList.remove("is-confirming");
    button.setAttribute("aria-label", label);
    if (title == null) button.removeAttribute("title");
    else button.setAttribute("title", title);
    asking = null;
  };
  const toggle = (button: HTMLButtonElement) => {
    const tile = button.closest<HTMLElement>("[data-plugin-tile]")!,
      id = button.dataset.pluginToggle!,
      sure = asking?.tile === tile;
    stopAsking();
    if (button.disabled) return;
    if (button.dataset.state === "available" || sure) return void host.membership?.change(id, sure ? "remove" : "add");
    const message = pluginRemovalMessage(tile);
    tile.querySelector<HTMLElement>(".plugin-rail-confirm")!.textContent = message;
    const title = button.getAttribute("title"),
      label = button.getAttribute("aria-label") || "";
    button.title = message;
    button.ariaLabel = t.text("workbench.navigation-presentation.confirm-removal-named", {
      name: tile.querySelector<HTMLElement>(".plugin-rail-ops")?.getAttribute("aria-label") || id,
    });
    tile.classList.add("is-confirming");
    asking = { tile, button, label, title, timer: setTimeout(stopAsking, 3200) };
  };
  panel.addEventListener("click", (event) => {
    const target = event.target as Element,
      toggled = target.closest<HTMLButtonElement>("[data-plugin-toggle]"),
      beside = target.closest<HTMLElement>("[data-rail-beside]");
    if (toggled) return toggle(toggled);
    stopAsking();
    if (beside) {
      menus.close();
      host.openBeside(beside.dataset.railBeside!);
    }
  });
  panel.addEventListener(
    "click",
    (event) => {
      const open = event.altKey
        ? (event.target as Element).closest<HTMLElement>("[data-plugin-tile] [data-work-surface-open]")
        : null;
      if (!open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      take(open.closest<HTMLElement>("[data-plugin-tile]")!, true);
    },
    true,
  );
  find.addEventListener("input", filter);
  panel.addEventListener("keydown", (event) => {
    if (composing(event)) return;
    if (event.key === "Escape" && asking) {
      event.preventDefault();
      stopAsking();
      return;
    }
    const tile = (event.target as Element).closest<HTMLElement>("[data-plugin-tile]");
    if (event.key === "Enter" && (event.target === find || (tile && event.altKey))) {
      event.preventDefault();
      take(tile ?? shown()[0], event.altKey);
      return;
    }
    const step = (
      { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 0, ArrowUp: 0, Home: 0, End: 0 } as Record<string, number>
    )[event.key];
    if (step === undefined || (event.target === find && event.key !== "ArrowDown") || (!tile && event.target !== find))
      return;
    const row = shown(),
      at = tile ? row.indexOf(tile) : -1;
    const across = panel.hasAttribute("data-finding")
      ? 1
      : row.filter((node) => node.offsetTop === row[0]?.offsetTop).length;
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? row.length - 1
          : at < 0
            ? 0
            : at + (step || (event.key === "ArrowDown" ? across : -across));
    if (!row.length) return;
    event.preventDefault();
    if (to < 0) find.focus();
    else if (row[to]) targetOf(row[to]).focus();
    else if (event.key === "ArrowDown") panel.querySelector<HTMLElement>("[data-global-menu] button")?.focus();
  });
  menus.on("plugins", {
    opened: () => {
      find.value = "";
      filter();
      markUnavailableTiles(tiles());
      host.startEntries()?.open();
    },
    closed: () => {
      stopAsking();
      if (find.value) { find.value = ""; filter(); }
      host.startEntries()?.close();
    },
  });
  document.addEventListener("molis-work:plugins-changed", filter);
};
