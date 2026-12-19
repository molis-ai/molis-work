import type { RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { pluginPage } from "./page.js";
import type { Plugin } from "./types.js";

type Refresh = (list: "list" | "home", added?: string) => Promise<Plugin[] | null | undefined>;

/** The row names both the uninstall and the new package. A lost acknowledgement may only trigger a read. */
export function restoreChoices(page: ReturnType<typeof pluginPage>, refresh: Refresh) {
  const { $, el, api, button, toast } = page;
  const read = globalThis.t.text;
  const pending = new Map<string, HTMLLIElement>();
  const unknown = new Set<string>();
  const list = $("choices");
  const section = $("restore");
  const hint = (item: RestorablePlugin) => item.runtime_scope === "home"
    ? read(item.data_kept ? "workbench.settings-plugins.restore-home-kept" : "workbench.settings-plugins.restore-home-deleted")
    : read(item.data_kept ? "workbench.settings-plugins.restore-project-kept" : "workbench.settings-plugins.restore-project-deleted");

  const choice = (item: RestorablePlugin) => {
    const { plugin_id, package_digest, target, name } = item;
    const key = JSON.stringify([plugin_id, target.installation_generation, target.manifest_digest, package_digest]);
    // A different row can complete and redraw the list while this one is waiting. Keep the live button and its error slot.
    const previous = pending.get(key);
    if (previous && !item.damaged) return previous;
    const row = el("li", "plugin-trust-choice");
    const words = el("div");
    const note = el("span", "settings-form-error");
    note.setAttribute("role", "alert");
    words.append(el("strong", "", name), el("span", "settings-muted", hint(item)), note);
    row.append(words);
    if (item.damaged) {
      note.textContent = read("workbench.installed.error.reinstall-app");
      return row;
    }
    const action = button(read("workbench.settings-plugins.restore"), "mw-btn--secondary");
    action.dataset.restorePlugin = plugin_id;
    const update = (retry = false) => {
      const checking = unknown.has(key);
      action.disabled = pending.has(key);
      action.setAttribute("aria-busy", String(action.disabled));
      action.textContent = checking
        ? read(action.disabled ? "workbench.settings-plugins.restore-checking" : "workbench.settings-plugins.restore-check")
        : read(action.disabled ? "workbench.settings-plugins.restoring" : retry ? "common.control.retry" : "workbench.settings-plugins.restore");
      if (checking || retry) action.removeAttribute("aria-label");
      else action.setAttribute("aria-label", read("workbench.settings-plugins.restore-named", { plugin: name }));
      if (checking) note.textContent = read("workbench.settings-plugins.restore-unknown");
    };
    update();
    action.addEventListener("click", async () => {
      if (pending.has(key)) return;
      pending.set(key, row);
      note.textContent = "";
      update();
      if (!unknown.has(key)) {
        try {
          await api("/installed/restore", { plugin_id, package_digest, target });
        } catch (error) {
          pending.delete(key);
          const failure = error as UiRequestFailure;
          if (failure?.recovery === "check_result" || failure?.status === 0) unknown.add(key);
          else molisWorkRequest.show(note, failure);
          if (failure?.code === "plugin.package_invalid") {
            action.remove();
            return;
          }
          update(true);
          return;
        }
      }
      pending.delete(key);
      unknown.delete(key);
      const personal = item.runtime_scope === "home";
      const [current, home] = await Promise.all([refresh("list", personal ? undefined : plugin_id), refresh("home", personal ? plugin_id : undefined)]);
      const records = personal ? home : current;
      if (records?.some(plugin => plugin.plugin_id === plugin_id && plugin.state !== "uninstalled"))
        toast(read("workbench.settings-plugins.restored", { plugin: name }));
      const next = list.querySelector<HTMLElement>("button:enabled") ?? $(personal ? "home" : "list").querySelector<HTMLElement>("summary, button:enabled");
      if (document.activeElement === document.body) next?.focus();
    });
    row.append(action);
    return row;
  };

  return (items: RestorablePlugin[] = []) => {
    section.hidden = !items.length;
    list.replaceChildren(...items.map(choice));
  };
}
