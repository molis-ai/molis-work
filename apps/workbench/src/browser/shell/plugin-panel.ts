import { UNAVAILABLE_STAGE } from "../../unavailable-plugin-stage.js";
import type { BarMenus } from "./bar-menus.js";
import type { PluginPanelHost } from "./ports.js";

/**
 * The 插件 circle's panel (decision 101; docs/design/whole-product `plug`): the plugins in use as tiles, and by a word the ones that
 * match, in use or not, as rows with what can be done to each. A tile lands on its plugin's page; ⌥ opens it beside what shows.
 * Which plugins there are is the server's (immersive-shell.ts `renderPluginRail`); adding and taking out is the membership's.
 */
export const mountPluginPanel = (menus: BarMenus, host: PluginPanelHost) => {
  const panel = document.querySelector<HTMLElement>("[data-plugin-panel]"),
    find = panel?.querySelector<HTMLInputElement>("[data-plugin-find]");
  if (!panel || !find) return;
  const t = globalThis.t;
  const tiles = () => [...panel.querySelectorAll<HTMLElement>("[data-plugin-tile]")];
  const entry = (tile: HTMLElement) => tile.querySelector<HTMLElement>(".plugin-rail-item")!;
  const words = (tile: HTMLElement) => (entry(tile).textContent || "").toLocaleLowerCase();
  const shown = () => tiles().filter((tile) => !tile.hidden);

  const filter = () => {
    const needle = find.value.trim().toLocaleLowerCase();
    panel.toggleAttribute("data-finding", Boolean(needle));
    for (const tile of tiles()) tile.hidden = needle ? !words(tile).includes(needle) : tile.classList.contains("is-available");
    panel.querySelector<HTMLElement>("[data-plugin-panel-head]")!.hidden = Boolean(needle);
    panel.querySelector<HTMLElement>("[data-plugin-panel-none]")!.hidden = !needle || shown().length > 0;
    const left = tiles().filter((tile) => tile.classList.contains("is-available")).length;
    panel.querySelector<HTMLElement>("[data-plugin-panel-left]")!.textContent = left ? t.text("workbench.plugin-panel.left-n", { n: left }) : "";
  };
  // The row a search leaves at the top is what ↵ takes: a plugin in use opens, one that is not is added.
  const take = (tile: HTMLElement | undefined, beside = false) => {
    if (!tile) return;
    const open = tile.querySelector<HTMLElement>("[data-work-surface-open]");
    if (!open) return tile.querySelector<HTMLButtonElement>("[data-plugin-toggle]")?.click();
    if (!beside) return open.click();
    menus.close();
    host.openBeside(open.dataset.workSurfaceOpen!);
  };

  /* Removing asks once, in the tile's own second line, and gives up by itself. */
  let asking: { tile: HTMLElement; button: HTMLElement; label: string; title: string | null; timer: ReturnType<typeof setTimeout> } | null =
    null;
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
    const listed = (value?: string) => (value ? globalThis.listArg(value.split("|").filter(Boolean)) : null);
    const list = listed(tile.dataset.dependents),
      affected = listed(tile.dataset.affected);
    const message =
      list && affected
        ? t.text("workbench.navigation-presentation.press-again-remove-also-removes-affects", { list, affected })
        : list
          ? t.text("workbench.navigation-presentation.press-again-remove-also-removes-list", { list })
          : affected
            ? t.text("workbench.navigation-presentation.press-again-remove-affects-list", { affected })
            : t.text("workbench.navigation-presentation.press-again-remove");
    tile.querySelector<HTMLElement>(".plugin-rail-confirm")!.textContent = message;
    const title = button.getAttribute("title"),
      label = button.getAttribute("aria-label") || "";
    button.title = message;
    // The tile's operations group carries the Plugin's own name; nothing is sliced out of a label.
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
  // ⌥ on a tile opens its plugin beside what is showing (PFG-23), before the press that opens it here is heard.
  panel.addEventListener(
    "click",
    (event) => {
      const open = event.altKey ? (event.target as Element).closest<HTMLElement>("[data-plugin-tile] [data-work-surface-open]") : null;
      if (!open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      take(open.closest<HTMLElement>("[data-plugin-tile]")!, true);
    },
    true,
  );
  find.addEventListener("input", filter);
  panel.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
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
    // In the grid the arrows go by place, four across (one, as rows); ↑ from the first line is the word again.
    const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: 0, ArrowUp: 0, Home: 0, End: 0 } as Record<string, number>)[event.key];
    if (step === undefined || (event.target === find && event.key !== "ArrowDown") || (!tile && event.target !== find)) return;
    const row = shown(),
      at = tile ? row.indexOf(tile) : -1,
      across = panel.hasAttribute("data-finding") ? 1 : row.filter((node) => node.offsetTop === row[0]?.offsetTop).length;
    const to = event.key === "Home" ? 0 : event.key === "End" ? row.length - 1 : at < 0 ? 0 : at + (step || (event.key === "ArrowDown" ? across : -across));
    if (!row.length) return;
    event.preventDefault();
    if (to < 0) find.focus();
    else if (row[to]) entry(row[to]).focus();
    else if (event.key === "ArrowDown") panel.querySelector<HTMLElement>("[data-global-menu] button")?.focus();
  });

  // A plugin that did not start keeps its place and its stage says why; its tile carries the amber point (and its tab does).
  const mark = () => {
    for (const tile of tiles()) {
      const item = tile.querySelector<HTMLElement>("[data-work-surface-open]");
      const stage = item && `[data-work-surface="${CSS.escape(item.dataset.workSurfaceOpen!)}"]`;
      if (!stage || item.querySelector(".nav-warn-dot") || !document.querySelector(stage + UNAVAILABLE_STAGE)) continue;
      // A plugin stopped because its data was not upgraded did start; it is only unavailable for now (U3 §2.4).
      const held = document.querySelector(stage + " [data-owner-unavailable]");
      const dot = document.createElement("span");
      dot.className = "nav-warn-dot";
      dot.setAttribute("role", "img");
      dot.ariaLabel = t.text(held ? "workbench.navigation-presentation.unavailable-for-now" : "workbench.navigation-presentation.didn-t-start");
      item.append(dot);
    }
  };
  menus.on("plugins", {
    opened: () => {
      find.value = "";
      filter();
      mark();
      // Each plugin's own "start" joins its row once the project's first page has been read for it; closing takes them off.
      host.startEntries()?.open();
    },
    closed: () => {
      stopAsking();
      host.startEntries()?.close();
    },
  });
  document.addEventListener("molis-work:plugins-changed", filter);
};
