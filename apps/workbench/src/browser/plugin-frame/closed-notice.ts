import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { closedPermissions, type PluginWithClosed } from "../closed-permissions.js";
import { actionButton } from "../settings/elements.js";
import { COVER_WORDS, watchCover } from "./card-cover.js";

/** What draws the plugin's page again at a place, as the last mount there left it, and the notice shown there now. */
const places = new WeakMap<HTMLElement, { again: () => unknown; away?: () => void }>();

/** The platform's own refusals for a permission the plugin does not hold: a folder, a team rule or a record refused is something else. */
const MISSING_PERMISSION: ReadonlySet<unknown> = new Set(["plugin.grant_denied", "actions.plugin_permission"]);

/** What the person last left off here, by the refusals they were shown: the same ones are not brought up again. */
const leftOff = (route: (path: string) => string, pluginId: string) => `molis-work-closed-permissions:${route("")}:${pluginId}`;
const remembered = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };

/**
 * A plugin's page was refused for want of a permission: when the person has turned something off for this plugin, the shell says so over the
 * page and lets them turn it on right there. The page can neither ask for this nor press it: the shell reads what is off from the Host,
 * draws it outside the frame, and takes only a press on words that have stood uncovered (`watchCover`). Once the person leaves it, the same
 * refusals are not brought up again; the plugin's row in settings keeps them.
 */
export function closedPermissionNotice(root: HTMLElement, pluginId: string, route: (path: string) => string, again: () => unknown): (failure: unknown) => void {
  // A side view that cannot open hides its surface and stands its reason beside it.
  const place = root.closest<HTMLElement>("[data-side-view-root]") ?? root;
  places.get(place)?.away?.();
  places.set(place, { again });
  let asked = false;
  return failure => {
    if (asked || !MISSING_PERMISSION.has((failure as { code?: unknown } | null)?.code)) return;
    asked = true;
    void molisWorkRequest<{ plugins: PluginWithClosed[] }>(route("/api/plugin-trust/overview")).then(({ plugins }) => {
      const plugin = plugins.find(row => row.plugin_id === pluginId), key = leftOff(route, pluginId);
      const shown = plugin?.closed_permissions?.map(row => row.expected).sort().join(" ");
      if (!plugin || !shown || !place.isConnected || remembered(key) === shown) return;
      places.get(place)?.away?.();
      const holder = document.createElement("div"), lifetime = new AbortController();
      const away = () => { lifetime.abort(); holder.remove(); };
      // The tab was closed or the page redrawn: nothing is left to watch.
      const watched = watchCover(document, () => { if (!holder.isConnected) queueMicrotask(away); return [holder]; }, { fresh: true, signal: lifetime.signal });
      const box = closedPermissions(plugin, { route, refused: () => { const why = watched(); return why && uiText.text(COVER_WORDS[why]); }, changed: () => {
        away();
        // A page that could not be drawn at all waits behind the shell's own 「重新加载」, or a side view's 「重试」. One that is up keeps its words first.
        const retry = place.querySelector<HTMLButtonElement>(root.dataset.uiClientState === "failed" ? ":scope > div > [data-ui-client-retry], :scope > [data-side-view-failure] > button" : ":scope > [data-side-view-failure] > button");
        if (retry) retry.click(); else return places.get(place)?.again();
      } });
      if (!box) { away(); return; }
      holder.dataset.closedPermissionNotice = "";
      const later = actionButton(uiText.text("workbench.closed-permissions.not-now"), "ghost", "sm");
      later.addEventListener("click", () => { try { localStorage.setItem(key, shown); } catch { /* It comes up once more next time. */ } away(); });
      let actions = box.querySelector<HTMLElement>(".mw-alert__actions");
      if (!actions) { actions = document.createElement("div"); actions.className = "mw-alert__actions"; box.insertBefore(actions, box.lastElementChild); }
      actions.append(later);
      holder.append(box);
      place.prepend(holder);
      const here = places.get(place);
      if (here) here.away = away;
    }).catch(() => { /* The page has said its own refusal; this only adds a way out when the Host can name one. */ });
  };
}
