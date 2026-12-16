import type { ClosedTab, MenuEntry } from "./tabs.js";
import { withSidePane } from "../../tab-workspace-ops.js";
import { createSidePane } from "./side-panel.js";

(() => {
  if (document.querySelector<HTMLElement>("[data-tab-workspace]")) return;
  const ops = withSidePane({ create: () => ({}) }),
    state = ops.create();
  // No tab workspace here to lend the side its tab menu and its way back (the workbench's are tab-workspace-menus.ts and
  // plugin-tab-groups.ts), so the side has small ones of its own: one closed tab to bring back, by its chip or ⌘⇧T.
  let last: { record: ClosedTab; reopen: () => boolean; until: number } | null = null;
  let anchor: HTMLElement | undefined;
  const menu = document.createElement("div");
  menu.className = "mw-menu mw-menu--context side-tab-menu";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  document.body.append(menu);
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      menu.hidePopover();
      anchor?.focus({ preventScroll: true });
    }
  });
  const openMenu = (button: HTMLElement, entries: MenuEntry[]) => {
    anchor = button;
    menu.replaceChildren(
      ...entries.map(({ key, icon, label, run }) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "mw-menu__item";
        item.setAttribute("role", "menuitem");
        item.dataset.sideMenu = key;
        item.innerHTML = '<svg aria-hidden="true"><use href="#icon-' + icon + '"></use></svg><span></span>';
        item.lastChild!.textContent = label;
        item.addEventListener("click", () => {
          menu.hidePopover();
          run();
        });
        return item;
      }),
    );
    menu.showPopover();
    const box = button.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(box.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.round(box.bottom + 6) + "px";
    menu.querySelector("button")?.focus();
  };
  const back = () => {
    const entry = last;
    last = null;
    return entry?.reopen();
  };
  const undoChip = () => {
    if (!last || last.until < Date.now()) return null;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "mw-btn mw-btn--ghost mw-btn--sm";
    chip.innerHTML = '<svg aria-hidden="true"><use href="#icon-undo"></use></svg><span></span>';
    chip.lastChild!.textContent = chip.title = globalThis.t.text("workbench.side-panel.reopen-plugin", { plugin: last.record.title! });
    chip.addEventListener("click", back);
    return chip;
  };
  addEventListener(
    "keydown",
    (e) => {
      if (last && !e.repeat && e.key?.toLowerCase() === "t" && e.shiftKey && !e.altKey && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        back();
      }
    },
    true,
  );
  createSidePane({
    ops,
    getState: () => state,
    remember: (record, reopen) => {
      last = { record, reopen, until: Date.now() + 6000 };
    },
    undoChip,
    menu: openMenu,
  });
})();
