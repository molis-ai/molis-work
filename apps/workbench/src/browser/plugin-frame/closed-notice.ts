import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { closedPermissions, type PluginWithClosed } from "../closed-permissions.js";
import { actionButton } from "../settings/elements.js";
import { COVER_WORDS, watchCover } from "./card-cover.js";

/** What draws the plugin's page again at a place, as the last mount there left it. */
const redraw = new WeakMap<HTMLElement, () => unknown>();

/** Whether a page's read or call was refused, told by its status alone: the words are the plugin's or the Host's, and are never read here. */
const refused = (failure: unknown) => (failure as { status?: unknown } | null)?.status === 403;

/**
 * A plugin's page met a refusal: when the person has turned off something this plugin needs, the shell says so over the page and lets them
 * turn it on right there. The page can neither ask for this nor press it: the shell reads what is off from the Host, draws it outside the
 * frame, and takes only a press on words that have stood uncovered (`watchCover`). Asked once for each mount, so a page that works
 * without what is off is left alone once the person closed it.
 */
export function closedPermissionNotice(root: HTMLElement, pluginId: string, route: (path: string) => string, again: () => unknown): (failure: unknown) => void {
  let asked = false;
  redraw.set(root, again);
  return failure => {
    if (asked || !refused(failure)) return;
    asked = true;
    void molisWorkRequest<{ plugins: PluginWithClosed[] }>(route("/api/plugin-trust/overview")).then(({ plugins }) => {
      const plugin = plugins.find(row => row.plugin_id === pluginId);
      if (!plugin?.closed_permissions?.length || !root.isConnected) return;
      root.querySelector(":scope > [data-closed-permission-notice]")?.remove();
      const holder = document.createElement("div"), lifetime = new AbortController();
      const away = () => { lifetime.abort(); holder.remove(); };
      const watched = watchCover(document, () => [holder], { fresh: true, signal: lifetime.signal });
      const box = closedPermissions(plugin, { route, refused: () => { const why = watched(); return why && uiText.text(COVER_WORDS[why]); }, changed: () => {
        away();
        // A page that could not be drawn at all waits behind the shell's own 「重新加载」.
        const retry = root.querySelector<HTMLButtonElement>(":scope > div > [data-ui-client-retry]");
        if (retry) retry.click(); else return redraw.get(root)?.();
      } });
      if (!box) { away(); return; }
      holder.dataset.closedPermissionNotice = "";
      const close = actionButton(uiText.text("common.control.close"), "ghost", "sm");
      close.addEventListener("click", away);
      const actions = box.querySelector<HTMLElement>(".mw-alert__actions") ?? document.createElement("div");
      if (!actions.isConnected && !actions.parentElement) { actions.className = "mw-alert__actions"; box.insertBefore(actions, box.lastElementChild); }
      actions.append(close);
      holder.append(box);
      root.prepend(holder);
    }).catch(() => { /* The page has said its own refusal; this only adds a way out when the Host can name one. */ });
  };
}
