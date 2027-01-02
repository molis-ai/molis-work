import type { PluginEarlierKept } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { askGoBack } from "../../go-back.js";
import { clearOf, earlierLines, heldBack, replaceLinesHtml, type ReplaceLine } from "../../../replace-details.js";
import type { Plugin, PluginPage } from "./page.js";

interface Uses { readonly usages: readonly { readonly title: string; readonly detail?: string; readonly enabled: boolean; readonly when_gone?: string }[]; readonly issues: readonly string[] }
/** `actions.usages.plugin` (`installed/usages`): what is used from every space, each open one the plugin is in, and those that are closed. */
interface UsedBy { readonly everywhere: Uses; readonly spaces: readonly (Uses & { readonly project_id: string; readonly title: string; readonly timed?: true })[]; readonly not_open: readonly { readonly project_id: string; readonly title: string }[] }

/** Once the row is opened, and not for a row nobody looks at. */
function whenOpened(body: HTMLElement, read: () => Promise<void>): void {
  requestAnimationFrame(() => {
    const row = body.closest("details");
    if (!row || row.open) void read();
    else row.addEventListener("toggle", () => void read(), { once: true });
  });
}

/** A plugin the person made themselves goes back to the work it came from; one that was made on another computer is changed there. */
export function changeIt(page: PluginPage, plugin: Plugin): HTMLElement | null {
  if (plugin.made_elsewhere) return page.el("p", "settings-muted", globalThis.t.text("workbench.plugin-update.made-elsewhere"));
  if (!plugin.made_here) return null;
  const link = page.el("a", "mw-btn mw-btn--sm mw-btn--secondary", globalThis.t.text("workbench.plugin-update.change-it"));
  link.href = plugin.made_here.href;
  link.dataset.changePlugin = plugin.plugin_id;
  return link;
}

/** Its package cannot be read, and the same one is at hand: one press, and nothing of the person's is touched. */
export function putBack(page: PluginPage, plugin: Plugin, changed: () => unknown): HTMLElement {
  const read = globalThis.t.text, { el, api, button, error, fail, toast } = page, box = el("div", "plugin-trust-actions");
  const press = button(read("workbench.unavailable-plugin-stage.restore-version"), "primary");
  press.dataset.putBack = plugin.plugin_id;
  press.addEventListener("click", async () => {
    error.hidden = true; press.disabled = true; press.setAttribute("aria-busy", "true");
    try {
      await api("/installed/repair", { plugin_id: plugin.plugin_id, target: plugin.uninstall_target });
      toast(read("workbench.unavailable-plugin-stage.put-back-done", { plugin: plugin.name }));
      await changed();
    } catch (failure) { press.disabled = false; press.removeAttribute("aria-busy"); fail(failure); }
  });
  box.append(press);
  return box;
}

/** Who uses it, right above the presses that turn it off here or take it off everywhere: what the first of them changes, and then what only the other does. `told`: in how many spaces it is. */
export function usedBy(page: PluginPage, plugin: Plugin, told: (places: number) => void): HTMLElement {
  const read = globalThis.t.text, { el, api } = page, box = el("div", "plugin-trust-group");
  box.dataset.pluginUses = "";
  box.hidden = true;
  const places = ({ usages }: Uses, space?: string) => usages.filter(one => one.enabled).map((one): ReplaceLine => { const detail = [one.when_gone, one.detail, space].filter(Boolean).join(" · "); return { part: "place", icon: "link", text: one.title, ...(detail ? { detail } : {}) }; });
  const unsure = ({ issues }: Uses, space?: string) => issues.map((text): ReplaceLine => ({ part: "unknown", icon: "question", text, ...(space ? { detail: space } : {}) }));
  whenOpened(box, async () => {
    let found: UsedBy;
    try { found = await api<UsedBy>("/installed/usages", { plugin_id: plugin.plugin_id }); }
    catch { box.append(el("p", "settings-muted", read("workbench.plugin-update.uses-unread"))); box.hidden = false; return; }
    const { everywhere, spaces, not_open } = found, ours = spaces.filter(one => one.project_id === page.root.dataset.project), others = spaces.filter(one => !ours.includes(one));
    told(spaces.length + not_open.length);
    const here = [...ours, everywhere].flatMap(one => places(one)), timed = others.filter(one => one.timed).map(one => one.title),
      elsewhere = [...others.flatMap(one => places(one, one.title)), ...(timed.length ? [{ part: "timed", icon: "clock", text: read("workbench.plugin-update.uses-elsewhere-timed", { places: globalThis.listArg(timed) }), warn: true as const }] : [])];
    const say = (lines: readonly ReplaceLine[]) => box.insertAdjacentHTML("beforeend", replaceLinesHtml(lines));
    box.append(el("strong", "", read(here.length ? "workbench.plugin-update.uses-here" : "workbench.plugin-update.uses-none")));
    say([...here, ...[...ours, everywhere].flatMap(one => unsure(one)), ...(plugin.state === "running" && ours.some(one => one.timed) ? [{ part: "timed", icon: "clock", text: read("workbench.plugin-update.uses-timed"), warn: true as const }] : [])]);
    if (plugin.state === "running" && here.length) box.append(el("p", "settings-muted", read("workbench.plugin-update.uses-off")));
    if (elsewhere.length) box.append(el("strong", "", read("workbench.plugin-update.uses-elsewhere")));
    say([...elsewhere, ...others.flatMap(one => unsure(one, one.title)), ...(not_open.length ? [{ part: "unknown", icon: "question", text: read("workbench.plugin-update.uses-other", { places: globalThis.listArg(not_open.map(one => one.title)), count: not_open.length }) }] : [])]);
    box.hidden = false;
  });
  return box;
}

/** The version before the installed one: what is kept of it, the way back, and the press that clears it for good. */
export function versionBefore(page: PluginPage, plugin: Plugin, { route, changed }: { route(path: string): string; changed(): unknown }): HTMLElement | null {
  const target = plugin.uninstall_target;
  if (!target) return null;
  const read = globalThis.t.text, { el, api, button, error, fail, toast } = page, { plugin_id } = plugin, box = el("div", "plugin-trust-group");
  box.dataset.pluginBefore = "";
  // Only what is read says whether anything of an earlier version is there.
  box.hidden = !plugin.previous;
  const title = el("strong", "", read("workbench.plugin-update.earlier-group"));
  box.append(title);
  const actions = el("div", "plugin-trust-actions");
  const back = button(read("workbench.plugin-update.restore"), "secondary");
  back.dataset.goBack = "";
  back.addEventListener("click", async () => {
    error.hidden = true; back.disabled = true;
    try {
      const asks: HTMLElement = await askGoBack({ route, plugin_id, target, done: changed, leave: () => { asks.replaceWith(actions); back.focus(); } });
      actions.replaceWith(asks);
      asks.querySelector<HTMLElement>("strong")?.focus();
    } catch (failure) { fail(failure); }
    back.disabled = false;
  });
  const draw = (kept: PluginEarlierKept, said?: HTMLElement) => {
    box.replaceChildren(title, ...(said ? [said] : []));
    box.insertAdjacentHTML("beforeend", replaceLinesHtml(earlierLines(kept)));
    actions.replaceChildren(...(kept.previous && !kept.went_back ? [back] : []));
    if (kept.clears) actions.append(clearing(kept));
    box.append(actions);
    said?.focus();
  };
  const clearing = (kept: PluginEarlierKept) => {
    const clear = button(read("workbench.plugin-update.clear-old"), "ghost");
    clear.addEventListener("click", () => {
      const before = [...actions.childNodes], question = el("p", "", read("workbench.plugin-update.clear-ask")), yes = button(read("workbench.plugin-update.clear-old"), "danger"), no = button(read("workbench.plugin-update.keep-old"), "secondary");
      question.tabIndex = -1;
      yes.dataset.clearBefore = "";
      no.addEventListener("click", () => { question.remove(); actions.replaceChildren(...before); clear.focus(); });
      yes.addEventListener("click", async () => {
        error.hidden = true; yes.disabled = no.disabled = true;
        try {
          const after = await api<PluginEarlierKept>("/installed/earlier/clear", clearOf(plugin_id, target, kept));
          if (!after.held.length) { toast(read("workbench.plugin-update.cleared")); await changed(); return; }
          // A space that did not let go of it keeps the rest: that is not done, and why is said right here.
          const said = el("p", "settings-form-error", read(heldBack(after)));
          said.tabIndex = -1; said.setAttribute("role", "alert");
          draw(after, said);
        } catch (failure) { yes.disabled = no.disabled = false; fail(failure); }
      });
      actions.replaceChildren(yes, no);
      actions.before(question);
      question.focus();
    });
    return clear;
  };
  whenOpened(box, async () => {
    let kept: PluginEarlierKept;
    try { kept = await api<PluginEarlierKept>("/installed/earlier", { plugin_id, target }); }
    catch (failure) { const said = el("p", "settings-form-error"); molisWorkRequest.show(said, failure); box.append(said); box.hidden = false; return; }
    if (!kept.previous && !kept.clears && !kept.spaces.length && !kept.unopened) return;
    box.hidden = false;
    draw(kept);
  });
  return box;
}
