import { settingsPath } from "../settings/assets.js";
import { t } from "../mainline-ui.js";
import type { Matters } from "./entry.js";
import type { MattersHost } from "./ports.js";

/** Whose tab the matters page is among the workbench's own views (shell/system-tabs.ts), and its one id there. */
export const MATTERS_OWNER = "matters", MATTERS_VIEW = "line";

/** Opens the page of all matters; `false` when this page has no tabs to put it in. */
export const openMatters = (): boolean => !document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { cancelable: true, detail: { owner: MATTERS_OWNER, id: MATTERS_VIEW, title: t.text("workbench.matters.title") } }));

/** Nothing of the matters page is on a window until it is opened there, or the line stood beside a page when the window was loaded. */
export function installMatters(host: MattersHost): void {
  const marker = document.createElement("span");
  marker.hidden = true; marker.dataset.systemViewOwner = MATTERS_OWNER; marker.dataset.systemViewIcon = "flag"; document.body.append(marker);
  let loading: Promise<Matters> | undefined;
  const program = () => loading ??= (import(settingsPath("matters")) as Promise<typeof import("./entry.js")>).then(entry => entry.createMatters(host), error => { loading = undefined; throw error; });
  const failed = (error: unknown) => host.toast(error, true);
  document.addEventListener("molis-work:system-view-changed", event => {
    const detail = (event as CustomEvent<{ active: { owner: string } | null; open: { owner: string; tab_id: string }[] }>).detail, tab = detail.open.find(one => one.owner === MATTERS_OWNER);
    if (!tab) { void loading?.then(matters => matters.show(null)); return; }
    const root = document.querySelector<HTMLElement>(`[data-system-tab="${CSS.escape(tab.tab_id)}"]`);
    if (!root?.isConnected) return;
    void program().then(matters => { matters.show(root); if (detail.active?.owner === MATTERS_OWNER) matters.front(); }).catch(failed);
  });
  try { if (sessionStorage.getItem(`molis.matters.beside:${host.projectId}`)) void program().then(matters => matters.beside()).catch(failed); } catch { /* this window only */ }
}
