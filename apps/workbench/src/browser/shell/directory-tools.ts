import { renderDirectoryChoices, type TextDirectoryControls } from "@molis-ai/molis-work-design-system/workspace-frame";
import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import type { DirectoryListRow, DirectoryTools } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DirectoryListHost } from "./ports.js";

/** One plugin's answer as the Host hands it on (`/api/directory/list`): its words resolved, or that it could not be read just now. */
export type DirectoryGroup = {
  plugin: string;
  unreadable?: boolean;
  partial?: boolean;
  sections?: { title?: string; rows: DirectoryListRow[] }[];
  more?: number;
  tools?: DirectoryTools<string>;
  requestKey?: string;
};

type State = { query?: string; opened?: string; selected: Map<string, string>; timer?: ReturnType<typeof setTimeout> };
const SEARCH_PAUSE_MS = 250;
export const ownerOf = (node: Element | null) => node?.closest<HTMLElement>("[data-dir-owner]")?.dataset.dirOwner;

/** The group owns the input, independently of which object is currently being read. */
export function directoryTools(list: HTMLElement, host: DirectoryListHost,
  result: (plugin: string) => DirectoryGroup | undefined, draw: () => void,
  read: (plugin: string) => Promise<boolean>) {
  const states = new Map<string, State>();
  const stateOf = (plugin: string) => {
    let state = states.get(plugin);
    if (!state) states.set(plugin, state = { selected: new Map() });
    return state;
  };
  const ime = createImeGuard();
  let composing: string | undefined;
  const controls = (owner: string, total?: number): TextDirectoryControls | undefined => {
    const tools = result(owner)?.tools;
    if (!tools) return;
    const { selected, query } = stateOf(owner);
    const t = globalThis.t;
    return { owner, tools, selected, query, filterLabel: t.text("workbench.directory.filter"),
      clearLabel: t.text("workbench.directory.clear"), closeLabel: t.text("workbench.directory.close-search"),
      count: total === undefined ? undefined : t.text("workbench.directory.count", { n: total }) };
  };
  const queryFor = (plugin: string) => {
    const state = states.get(plugin);
    const search = state?.query?.trim();
    const filters = Array.from(state?.selected ?? [], ([id, value]) => ({ id, value }));
    const front = host.front();
    const opened = front.plugin === plugin && front.item === state?.opened ? state.opened : undefined;
    const terms = { plugin, ...(search && { search }), ...(filters.length && { filters }) };
    return { key: JSON.stringify(terms), input: { ...terms, ...(opened && { opened }) } };
  };
  const find = (plugin: string | undefined, selector: string) =>
    list.querySelector<HTMLElement>(plugin ? `[data-dir-owner="${CSS.escape(plugin)}"] ${selector}` : selector);
  const run = (plugin: string) => {
    clearTimeout(stateOf(plugin).timer);
    return read(plugin);
  };
  const setQuery = (state: State, query?: string) => {
    if ((state.query ?? "").trim() !== (query ?? "").trim()) state.opened = undefined;
    state.query = query;
  };
  const search = (plugin: string, open: boolean) => {
    const state = stateOf(plugin);
    const was = state.query;
    setQuery(state, open ? was ?? "" : undefined);
    draw();
    find(plugin, open ? "[data-dir-query]" : "[data-dir-search]")?.focus();
    if (!open && was) void run(plugin);
  };
  const typed = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const plugin = ownerOf(input);
    if (!plugin || !input.hasAttribute("data-dir-query") || ime.active() || (event as InputEvent).isComposing) return;
    const state = stateOf(plugin);
    setQuery(state, input.value);
    clearTimeout(state.timer);
    state.timer = setTimeout(() => void run(plugin), SEARCH_PAUSE_MS);
  };
  list.addEventListener("compositionstart", event => {
    const plugin = ownerOf(event.target as Element);
    if (!plugin) return;
    composing = plugin;
    ime.start();
    clearTimeout(stateOf(plugin).timer);
  });
  list.addEventListener("compositionend", event => {
    composing = undefined;
    ime.ended(event.timeStamp);
    typed(event);
  });
  list.addEventListener("input", typed);
  // A list refresh must not remove the menu under the pointer. Show deferred changes when it closes.
  list.addEventListener("toggle", event => {
    if ((event.target as Element).matches(".mw-anchored-menu") && (event as ToggleEvent).newState === "closed") draw();
  }, true);
  list.addEventListener("click", event => {
    const button = (event.target as Element).closest("button");
    const owner = ownerOf(button);
    if (!button) return;
    if (!owner) {
      const { directoryPlugin, directoryRow } = button.dataset;
      if (!directoryPlugin || !directoryRow || event.metaKey || event.ctrlKey || event.altKey) return;
      const state = states.get(directoryPlugin);
      // The previous filter's rows can remain under the pointer even after the new results arrive.
      const group = result(directoryPlugin);
      if (state?.selected.size && group?.requestKey === queryFor(directoryPlugin).key &&
        group.sections?.some(section => section.rows.some(row => row.id === directoryRow && !row.retained)))
        state.opened = directoryRow;
      return;
    }
    const view = controls(owner);
    if (!view) return;
    const state = stateOf(owner), d = button.dataset;
    if ("dirSearch" in d || "dirClose" in d) return search(owner, state.query === undefined);
    if ("dirAdd" in d && view.tools.add) {
      const add = view.tools.add;
      if (add.target === "view") host.openGroupView(owner, add.id, add.panel);
      else button.dispatchEvent(new CustomEvent("molis:context-new", { bubbles: true,
        detail: { plugin_id: owner, intake_id: add.id, rect: button.getBoundingClientRect() } }));
      host.chosen();
      return;
    }
    if ("dirEdit" in d) return find(owner, "[data-dir-menu]")?.click();
    if ("dirMenu" in d) {
      installAnchoredMenu();
      const menu = find(owner, ".mw-anchored-menu");
      if (menu) menu.innerHTML = renderDirectoryChoices(view);
      return;
    }
    if (d.dirField !== undefined) {
      // A drill-down replaces the choices without closing the shared anchored menu.
      event.stopPropagation();
      const menu = button.closest<HTMLElement>(".mw-anchored-menu")!;
      menu.innerHTML = renderDirectoryChoices(view, d.dirField);
      menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
      return;
    }
    const before = queryFor(owner).key;
    if ("dirClear" in d) state.selected.clear();
    else if (d.dirFilter && d.dirValue) {
      const field = view.tools.filters?.find(filter => filter.id === d.dirFilter);
      if (field?.choices[0]?.value === d.dirValue) state.selected.delete(d.dirFilter);
      else state.selected.set(d.dirFilter, d.dirValue);
    } else return;
    if (before !== queryFor(owner).key) state.opened = undefined;
    button.closest<HTMLElement>(".mw-anchored-menu")?.hidePopover();
    draw();
    find(owner, "[data-dir-menu]")?.focus({ preventScroll: true });
    void run(owner);
  });
  list.addEventListener("keydown", event => {
    if (ime.isActive(event) || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const plugin = ownerOf(target) ?? target.closest("section")?.querySelector<HTMLElement>("[data-dir-owner]")?.dataset.dirOwner;
    if (!plugin || !result(plugin)?.tools?.search || target.closest(".mw-menu")) return;
    if (!target.hasAttribute("data-dir-query")) {
      if (event.key === "/") { event.preventDefault(); search(plugin, true); }
      return;
    }
    if (!["Enter", "Escape", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return search(plugin, false);
    const value = stateOf(plugin).query;
    void run(plugin).then(applied => {
      if (!applied || value !== stateOf(plugin).query || ownerOf(document.activeElement) !== plugin) return;
      const row = list.querySelector<HTMLElement>(`[data-directory-plugin="${CSS.escape(plugin)}"][data-directory-row]`);
      if (event.key === "Enter") row?.click();
      else row?.focus();
    });
  });
  return {
    controls, queryFor, find,
    busy: () => ime.active() || Boolean(list.querySelector(".mw-anchored-menu:popover-open")),
    canRead: (plugin: string) => plugin !== composing,
    releaseDeparted() {
      const front = host.front();
      for (const [plugin, state] of states) {
        if (state.opened && (front.plugin !== plugin || front.item !== state.opened)) {
          state.opened = undefined;
          return plugin;
        }
      }
    },
    // A dynamic choice (for example, a deleted folder) must not become an invisible, permanent filter.
    reconcile(plugin: string, tools?: DirectoryTools<string>) {
      const state = states.get(plugin);
      if (!state) return false;
      let changed = false;
      for (const [id, value] of state.selected) {
        const field = tools?.filters?.find(filter => filter.id === id);
        if (field?.choices.some(choice => choice.value === value)) continue;
        state.selected.delete(id);
        changed = true;
      }
      if (state.query !== undefined && !tools?.search) {
        changed ||= Boolean(state.query);
        state.query = undefined;
      }
      if (changed) state.opened = undefined;
      return changed;
    },
    forget(plugin: string) {
      if (plugin === composing) { composing = undefined; ime.reset(); }
      clearTimeout(states.get(plugin)?.timer);
      states.delete(plugin);
    },
  };
}
