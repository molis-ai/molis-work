import type { PluginEarlierKept } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { askGoBack } from "../../go-back.js";
import { clearOf, earlierLines, replaceLinesHtml, type ReplaceLine } from "../../../replace-details.js";
import type { Plugin, PluginPage } from "./page.js";

/** `actions.usages.plugin`, as one list (`installed/usages`). */
interface UsedBy { readonly places: readonly { readonly title: string; readonly detail?: string; readonly href?: string; readonly space?: string; readonly enabled: boolean }[]; readonly not_open: readonly string[]; readonly unknown: readonly string[] }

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

/** Who uses it, right above the presses that turn it off or take it off: neither asks first, so this is where it is said. */
export function usedBy(page: PluginPage, plugin: Plugin): HTMLElement {
  const read = globalThis.t.text, { el, api } = page, box = el("div", "plugin-trust-group");
  box.dataset.pluginUses = "";
  box.hidden = true;
  const at = (count: number) => read("workbench.plugin-update.uses-other", { places: globalThis.listArg([...new Set(shown!.not_open)]), count });
  let shown: UsedBy | undefined;
  whenOpened(box, async () => {
    try { shown = await api<UsedBy>("/installed/usages", { plugin_id: plugin.plugin_id }); }
    catch { box.append(el("p", "settings-muted", read("workbench.plugin-update.uses-unread"))); box.hidden = false; return; }
    const places = shown.places.filter(one => one.enabled), lines: ReplaceLine[] = [
      ...places.map(one => ({ part: "place", icon: "link", text: one.title, ...(one.detail || one.space ? { detail: [one.detail, one.space].filter(Boolean).join(" · ") } : {}) })),
      ...(shown.not_open.length ? [{ part: "unknown", icon: "question", text: at(shown.not_open.length) }] : []),
      ...shown.unknown.map(text => ({ part: "unknown", icon: "question", text })),
    ];
    box.append(el("strong", "", read(places.length ? "workbench.plugin-update.uses-here" : "workbench.plugin-update.uses-none")));
    box.insertAdjacentHTML("beforeend", replaceLinesHtml(lines));
    if (places.length) box.append(el("p", "settings-muted", read("workbench.plugin-update.uses-off")));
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
          const said = el("p", "settings-form-error", read("workbench.plugin-update.clear-held"));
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
