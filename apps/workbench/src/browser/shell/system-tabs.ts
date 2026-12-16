import type { Tab, TabOps, WorkspaceState } from "./tabs.js";

/** System-owned views share the tab layout without pretending to be installed plugins: the owner named by a
 * `[data-system-view-owner]` element draws into the root when `molis-work:system-view-changed` says it is open. */
export const createSystemTabs = ({
  getState,
  ops,
  apply,
  persist,
  close,
}: {
  getState(): WorkspaceState;
  ops: TabOps;
  apply(): void;
  persist(): void;
  close(pane: string, id: string): void;
}) => {
  const roots = new Map<string, HTMLElement>();
  const registered = (owner: string) =>
    typeof owner === "string" && document.querySelector<HTMLElement>('[data-system-view-owner="' + CSS.escape(owner) + '"]');
  const root = (tab: Tab) => {
    if (!registered(tab.owner!)) return null;
    let node = roots.get(tab.id);
    if (!node) {
      node = document.createElement("section");
      node.className = "system-work-surface";
      node.dataset.systemTab = tab.id;
      node.dataset.systemOwner = tab.owner;
      node.dataset.systemItem = tab.itemId;
      roots.set(tab.id, node);
    }
    return node;
  };
  const sync = () => {
    const state = getState(),
      active = state.exclusive ? null : ops.activeTab(state);
    if (active?.kind === "system") document.title = active.title + " · Molis Work";
    const tabs = state.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === "system");
    document.dispatchEvent(
      new CustomEvent("molis-work:system-view-changed", {
        detail: {
          active: active?.kind === "system" ? { owner: active.owner, id: active.itemId, tab_id: active.id } : null,
          open: tabs.map((tab) => ({ owner: tab.owner, id: tab.itemId, tab_id: tab.id })),
        },
      }),
    );
    for (const [id, node] of roots)
      if (!tabs.some((tab) => tab.id === id)) {
        node.remove();
        roots.delete(id);
      }
  };
  document.addEventListener("molis-work:system-view-open", (event) => {
    const { owner, id, title } = (event as CustomEvent).detail || {};
    if (!registered(owner) || typeof id !== "string" || !id) return;
    const state = getState();
    state.exclusive = null;
    let pane = state.panes.find((pane) => pane.tabs.some((tab) => tab.kind === "system" && tab.owner === owner && tab.itemId === id));
    if (pane) {
      const tab = pane.tabs.find((tab) => tab.owner === owner && tab.itemId === id)!;
      if (title) tab.title = title;
      ops.activate(state, pane.id, tab.id);
    } else {
      pane = ops.focused(state);
      const tab = { id: "system:" + crypto.randomUUID(), kind: "system" as const, owner, plugin: "", itemId: id, title: title || id };
      pane.tabs.push(tab);
      pane.activeTabId = tab.id;
    }
    apply();
    persist();
    event.preventDefault();
  });
  document.addEventListener("molis-work:system-view-close", (event) => {
    const { owner, id } = (event as CustomEvent).detail || {},
      state = getState();
    if (!registered(owner)) return;
    const pane = state.panes.find((pane) => pane.tabs.some((tab) => tab.kind === "system" && tab.owner === owner && tab.itemId === id))!;
    const tab = pane?.tabs.find((tab) => tab.owner === owner && tab.itemId === id);
    if (tab) close(pane.id, tab.id);
  });
  return { root, sync };
};
export const createScrollMemory = () => {
  const scrollMemory = new WeakMap<HTMLElement, [Element, number, number][]>();
  const scrolled = new Set<Element>();
  document.addEventListener(
    "scroll",
    (event) => {
      if ((event.target as HTMLElement)?.nodeType === 1) scrolled.add(event.target as Element);
    },
    { capture: true, passive: true },
  );
  const rememberScroll = (node: HTMLElement) => {
    const offsets: [Element, number, number][] = [];
    for (const element of scrolled) {
      if (!element.isConnected) scrolled.delete(element);
      else if (node.contains(element) && (element.scrollTop > 0 || element.scrollLeft > 0))
        offsets.push([element, element.scrollTop, element.scrollLeft]);
    }
    if (offsets.length) scrollMemory.set(node, offsets);
    else scrollMemory.delete(node);
  };
  const restoreScroll = (node: HTMLElement) => {
    const offsets = scrollMemory.get(node);
    if (!offsets) return;
    scrollMemory.delete(node);
    requestAnimationFrame(() =>
      offsets.forEach(([element, top, left]) => {
        if (!node.contains(element)) return;
        element.scrollTop = top;
        element.scrollLeft = left;
      }),
    );
  };
  return { rememberScroll, restoreScroll };
};
