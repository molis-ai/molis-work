import { settingsPath } from "../settings/assets.js";
import { t } from "../mainline-ui.js";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { itemDisplayTitle } from "../mainline-names.js";
import type { Matters } from "./entry.js";
import type { MattersHost } from "./ports.js";
import { toastFailure } from "../browser-utils.js";

/** Whose tab the matters page is among the workbench's own views (shell/system-tabs.ts), and its one id there. */
export const MATTERS_OWNER = "matters", MATTERS_VIEW = "line";

/** Opens the page of all matters; `false` when this page has no tabs to put it in. */
export const openMatters = (): boolean => !document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { cancelable: true, detail: { owner: MATTERS_OWNER, id: MATTERS_VIEW, title: t.text("workbench.matters.title") } }));

/** What the rest of the workbench may ask about the person's matters: which one something is in, putting it in one, and going there. */
export interface MatterLinks {
  /** The one open matter something is in. */
  of(subject: ActionSubject): { readonly id: string; readonly name: string } | undefined;
  /** Reads them once for a window that has not yet. */
  ready(): void;
  changed(run: () => void): () => void;
  choose(subject: ActionSubject, from: HTMLElement): void;
  open(id: string, face?: "line" | "all"): void;
  /** How two of them bear on each other, for the places that draw it small (122-3 ⑥). Nothing is loaded for it before one of them asks. */
  readonly relations: {
    /** The one for the person to settle now, as last read. */
    next(): { readonly id: string; readonly title: string } | undefined;
    read(): void;
    changed(run: () => void): () => void;
    /** Draws one, with what the person can do about it. */
    mount(slot: HTMLElement, id: string, place: "circle" | "reply"): { update(): void; destroy(): void };
  };
}
declare global { var molisWorkMatters: MatterLinks | undefined; }

/** The menu, the page and the line beside it all open the same lazy program for this window. */
export function installMatters(host: MattersHost) {
  const marker = document.createElement("span");
  marker.hidden = true; marker.dataset.systemViewOwner = MATTERS_OWNER; marker.dataset.systemViewIcon = "flag"; document.body.append(marker);
  let loading: Promise<Matters> | undefined;
  let loaded: Matters | undefined;
  const program = () => loading ??= (import(settingsPath("matters")) as Promise<typeof import("./entry.js")>).then(entry => loaded = entry.createMatters(host), error => { loading = undefined; throw error; });
  let seen: HTMLElement | undefined;
  document.addEventListener("molis-work:system-view-changed", event => {
    const detail = (event as CustomEvent<{ active: { owner: string } | null; open: { owner: string; tab_id: string }[] }>).detail, tab = detail.open.find(one => one.owner === MATTERS_OWNER);
    seen = undefined;
    if (!tab) { void loading?.then(matters => matters.show(null)); return; }
    const root = document.querySelector<HTMLElement>(`[data-system-tab="${CSS.escape(tab.tab_id)}"]`);
    if (!root?.isConnected) return;
    seen = root;
    // A tab behind another in its pane is open and not in view.
    void program().then(matters => { matters.show(root, root.checkVisibility()); if (detail.active?.owner === MATTERS_OWNER) matters.front(); }).catch(error => toastFailure(error));
  });
  let opening = 0, ready: Matters | undefined;
  const relationListeners = new Set<() => void>(), told = () => { for (const run of relationListeners) run(); };
  const relating = () => program().then(matters => { if (ready !== matters) { ready = matters; matters.relations.changed(told); } return matters.relations; });
  /** One matter has nothing to do with another. */
  const several = () => { const { groups, orders } = host.view.read().mainline; return orders.length > 0 || groups.reduce((sum, group) => sum + group.items.length, 0) > 1; };
  globalThis.molisWorkMatters = {
    relations: {
      next: () => ready?.relations.next(),
      read() { void (host.view.state() === "ready" ? Promise.resolve() : host.view.refresh()).then(() => several() ? relating().then(relations => relations.read()) : undefined).catch(error => toastFailure(error)); },
      changed(run) { relationListeners.add(run); return () => { relationListeners.delete(run); }; },
      mount(slot, id, place) {
        let card: { update(): void; destroy(): void } | undefined, over = false;
        void relating().then(relations => { if (over) return; card = relations.mount(slot, id, place); void relations.read(); }).catch(error => toastFailure(error));
        return { update: () => card?.update(), destroy: () => { over = true; card?.destroy(); } };
      },
    },
    of(subject) { const { subject_items, mainline, resolved } = host.view.read(), id = subject_items[`${subject.kind}:${subject.id}`]; return id ? { id, name: itemDisplayTitle(resolved[id], mainline.items.find(item => item.item_id === id)?.name) } : undefined; },
    ready() { if (host.view.state() === "idle") void host.view.refresh(); },
    changed: host.view.changed,
    choose(subject, from) { void program().then(matters => matters.choose(subject, from)).catch(error => toastFailure(error)); },
    open(id, face = "all") {
      const request = ++opening;
      if (openMatters()) void program().then(matters => {
        if (request === opening && (face === "all" || host.view.read().mainline.current === id)) matters.openItem(id, face);
      }).catch(error => toastFailure(error));
    },
  };
  try { if (sessionStorage.getItem(`molis.matters.beside:${host.projectId}`)) void program().then(matters => matters.beside()).catch(error => toastFailure(error)); } catch { /* this window only */ }
  let menu: HTMLElement | null = null;
  return {
    menu(root: HTMLElement | null) {
      menu = root;
      if (loaded) { loaded.menu(root); return; }
      // The item can be restored while the menu's program is still loading. Keep the project read from the first press.
      host.line.whole(Boolean(root));
      if (root) void program().then(matters => { if (menu === root) matters.menu(root); }).catch(error => {
        if (menu === root) host.line.whole(false);
        toastFailure(error);
      });
    },
    /** The line of matters is before the person now, on its page or in the project's panel. */
    showing: () => menu !== null || Boolean(!document.hidden && seen?.isConnected && seen.checkVisibility()),
    expand(face: "line" | "all") { void program().then(matters => matters.wide(face)).catch(error => toastFailure(error)); },
  };
}
