import type { PluginEarlierKept, PluginEarlierRows, PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { leftIn } from "../../replace-details.js";
import { unagreedPermissions } from "../closed-permissions.js";
import { askGoBack } from "../go-back.js";
import { readLocalItem } from "../local-storage.js";
import { actionButton, element as el } from "../settings/elements.js";
import { COVER_WORDS, watchCover } from "./card-cover.js";

interface VersionNotice {
  readonly root: HTMLElement;
  readonly plugin_id: string;
  /** The space the page is in. */
  readonly project_id: string;
  route(path: string): string;
  /** Draws the page again, its words kept first. */
  again(): unknown;
  readonly signal: AbortSignal;
}

/** What the person was told of and left at that: the same is not brought up again over this page; the plugin's row in the settings keeps it. */
const leftAt = (route: VersionNotice["route"], pluginId: string) => `molis-work-plugin-version:${route("")}:${pluginId}`;
const words = (value: string | number | null): HTMLElement => value === null || value === "" ? el("em", "settings-muted", uiText.text("workbench.plugin-update.short-blank")) : el("span", "", String(value));

/** The rows that did not come along, by what the old tables say: read only as the person asks for them, and never told to the page under it. */
function rowsTable({ tables }: PluginEarlierRows): HTMLElement {
  const box = el("div", "version-notice__rows");
  for (const { rows, left } of tables) {
    const columns = [...new Set(rows.flatMap(row => Object.keys(row)))], table = el("table"), head = el("tr"), body = el("tbody");
    head.append(...columns.map(name => el("th", "", name)));
    body.append(...rows.map(row => { const line = el("tr"); line.append(...columns.map(name => { const cell = el("td"); cell.append(words(row[name] ?? null)); return cell; })); return line; }));
    const top = el("thead");
    top.append(head);
    table.append(el("caption", "", uiText.text(left > rows.length ? "workbench.plugin-update.short-rows" : "workbench.plugin-update.short-rows-all", { count: rows.length })), top, body);
    box.append(table);
  }
  return box;
}

/**
 * A version took the installed one's place, and here something is still open about it: rows that did not come along, or permissions nobody in this space
 * agreed to. The Host says that there may be (`FramePack.authorization.version_notice`); the shell then reads which, and says it over the page from outside
 * the frame. Only a press on words that have stood uncovered counts (`watchCover`), and the page is told nothing of it.
 */
export async function versionNotice({ root, plugin_id, project_id, route, again, signal }: VersionNotice): Promise<void> {
  const place = root.closest<HTMLElement>("[data-side-view-root]") ?? root, api = <T>(path: string, body?: object) => molisWorkRequest<T>(route("/api/plugin-trust" + path), { ...(body ? { body } : {}), signal });
  const { plugins } = await api<{ plugins: PluginInstalledView[] }>("/overview"), plugin = plugins.find(row => row.plugin_id === plugin_id), target = plugin?.uninstall_target;
  if (!plugin || !target || signal.aborted) return;
  const kept = await api<PluginEarlierKept>("/installed/earlier", { plugin_id, target }), here = kept.spaces.find(one => one.project_id === project_id), count = here?.state === "left" ? leftIn(here) : 0;
  const key = leftAt(route, plugin_id), told = JSON.stringify([target.installation_generation, count, [...plugin.unagreed_permissions ?? []].sort()]);
  if (!count && !plugin.unagreed_permissions?.length || signal.aborted || !place.isConnected || readLocalItem(key) === told || place.querySelector(":scope > [data-closed-permission-notice]")) return;
  const holder = el("div"), lifetime = new AbortController(), away = () => { lifetime.abort(); holder.remove(); };
  signal.addEventListener("abort", away, { once: true });
  const watched = watchCover(document, () => { if (!holder.isConnected) queueMicrotask(away); return [holder]; }, { fresh: true, signal: lifetime.signal });
  const refused = () => { const why = watched(); return why && uiText.text(COVER_WORDS[why]); }, button = (text: string, variant: "secondary" | "ghost" = "secondary") => actionButton(uiText.text(text), variant, "sm");
  const later = button("workbench.plugin-update.later", "ghost");
  later.addEventListener("click", () => { try { localStorage.setItem(key, told); } catch { /* It comes up once more next time. */ } away(); });
  holder.dataset.closedPermissionNotice = "";
  holder.dataset.versionNotice = plugin_id;
  if (count) {
    const box = el("div", "mw-alert mw-alert--warning"), actions = el("div", "mw-alert__actions"), problem = el("p", "settings-form-error"), more = el("div");
    box.dataset.slot = "alert";
    box.setAttribute("role", "status");
    problem.setAttribute("role", "alert");
    problem.hidden = true;
    // Nothing of the page is under what opens here: it is the person's own press that reads it.
    const opens = (control: HTMLButtonElement, made: () => Promise<HTMLElement>) => control.addEventListener("click", async () => {
      const refusal = refused();
      problem.hidden = !refusal;
      if (refusal) { problem.textContent = refusal; return; }
      control.disabled = true;
      try { more.replaceChildren(await made()); } catch (failure) { molisWorkRequest.show(problem, failure); problem.hidden = false; }
      control.disabled = false;
    });
    const show = button("workbench.plugin-update.short-show"), back = button("workbench.plugin-update.restore");
    opens(show, async () => { const rows = rowsTable(await api<PluginEarlierRows>("/installed/earlier/rows", { plugin_id, target })); show.hidden = true; return rows; });
    // Another version in its place draws the page again by itself.
    opens(back, async () => { const asks = await askGoBack({ route, plugin_id, target, refused, done: away, leave: () => { more.replaceChildren(); show.hidden = actions.hidden = false; back.focus(); } }); actions.hidden = true; return asks; });
    actions.append(show);
    if (plugin.made_here) { const fix = el("a", "mw-btn mw-btn--sm mw-btn--secondary", uiText.text("workbench.plugin-update.short-fix")); fix.href = plugin.made_here.href; actions.append(fix); }
    actions.append(...(kept.previous && !kept.went_back ? [back] : []), later);
    box.append(el("strong", "", uiText.text("workbench.plugin-update.short-title", { count })), more, actions, problem);
    holder.append(box);
  }
  const waiting = unagreedPermissions(plugin, { route, refused, changed: () => { away(); return again(); } });
  if (waiting) {
    if (!count) { let actions = waiting.querySelector<HTMLElement>(".mw-alert__actions"); if (!actions) { actions = el("div", "mw-alert__actions"); waiting.insertBefore(actions, waiting.lastElementChild); } actions.append(later); }
    holder.append(waiting);
  }
  place.prepend(holder);
}
