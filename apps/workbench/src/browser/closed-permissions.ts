import type { ClosedPluginPermission, PluginInstalledView, PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PERMISSION_WORDS, permissionWords } from "../permission-words.js";
import { actionButton, element as el } from "./settings/elements.js";

export type PluginWithClosed = Pick<PluginInstalledView, "plugin_id" | "name" | "uninstall_target" | "closed_permissions">;

interface ClosedPermissionsHost {
  /** The project the plugin is in, as its address: `/projects/<id>`. */
  route(path: string): string;
  /** Why this press does not count, already said to the person; a press in settings always counts. */
  refused?(): string | null;
  /** Something was turned on or taken back: what shows the plugin reads it again. */
  changed(): unknown;
}

const change = (host: ClosedPermissionsHost, plugin_id: string, target: PluginUninstallTarget, body: object) =>
  molisWorkRequest<{ permissions: ClosedPluginPermission[] }>(host.route("/api/plugin-trust/installed/permissions"), { body: { plugin_id, target, ...body } });

/**
 * What the person turned off for a plugin, named as the install sheet names it, each with the button that turns it on again: nothing else
 * does (C-09). One part for the plugin's row in settings and for the plugin's own place in the workbench, so the same words and the same
 * press are found in both. Null when nothing is off.
 */
export function closedPermissions(plugin: PluginWithClosed, host: ClosedPermissionsHost): HTMLElement | null {
  const closed = plugin.closed_permissions ?? [], target = plugin.uninstall_target;
  if (!closed.length || !target) return null;
  const read = globalThis.t.text;
  const box = el("div", "mw-alert mw-alert--warning closed-permissions"), list = el("ul", "closed-permissions__list"), problem = el("p", "settings-form-error");
  box.dataset.slot = "alert";
  box.dataset.closedPermissions = plugin.plugin_id;
  box.setAttribute("role", "group");
  problem.setAttribute("role", "alert");
  problem.hidden = true;
  const title = el("strong", "", read("workbench.closed-permissions.title", { count: closed.length }));
  box.setAttribute("aria-label", title.textContent!);
  const buttons: HTMLButtonElement[] = [];
  const press = (button: HTMLButtonElement, items: readonly ClosedPluginPermission[]) => button.addEventListener("click", async () => {
    const refusal = host.refused?.();
    problem.hidden = !refusal;
    if (refusal) { problem.textContent = refusal; return; }
    for (const one of buttons) one.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      const { permissions } = await change(host, plugin.plugin_id, target, { open: items.map(({ permission, expected }) => ({ permission, expected })) });
      if (permissions.length) window.molisToast?.(read("workbench.closed-permissions.opened", { plugin: plugin.name, count: permissions.length }), { undo: async () => {
        try {
          await change(host, plugin.plugin_id, target, { close: permissions.map(({ permission, scopes }) => ({ permission, scopes })) });
          window.molisToast?.(read("workbench.closed-permissions.closed-again"));
        } catch (failure) { window.molisToast?.(molisWorkRequest.text(failure), { tone: "error" }); }
        await host.changed();
      } });
      await host.changed();
    } catch (failure) {
      for (const one of buttons) one.disabled = false;
      button.removeAttribute("aria-busy");
      molisWorkRequest.show(problem, failure);
      problem.hidden = false;
    }
  });
  for (const item of closed) {
    const row = el("li"), words = permissionWords(PERMISSION_WORDS, item.permission), copy = el("span", "closed-permissions__copy"), name = words.label(read);
    const note = [words.describe(read, item.permission), item.scopes.includes("home") ? read("workbench.closed-permissions.every-project") : ""].filter(Boolean).join(" · ");
    copy.append(el("strong", "", name), ...(note ? [el("span", "settings-muted", note)] : []));
    const open = actionButton(read("workbench.closed-permissions.open"), "secondary", "sm");
    open.dataset.openPermission = item.permission;
    open.setAttribute("aria-label", read("workbench.closed-permissions.open-named", { permission: name }));
    buttons.push(open);
    press(open, [item]);
    row.append(copy, open);
    list.append(row);
  }
  box.append(title, el("p", "", read("workbench.closed-permissions.why", { plugin: plugin.name })), list);
  if (closed.length > 1) {
    const all = actionButton(read("workbench.closed-permissions.open-all"), "primary", "sm"), actions = el("div", "mw-alert__actions");
    all.dataset.openAllPermissions = "";
    buttons.push(all);
    press(all, closed);
    actions.append(all);
    box.append(actions);
  }
  box.append(problem);
  return box;
}
