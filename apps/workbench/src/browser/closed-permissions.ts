import type { ClosedPluginPermission, PluginInstalledView, PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PERMISSION_WORDS, permissionWords } from "../permission-words.js";
import { actionButton, element as el } from "./settings/elements.js";
import { toastFailure } from "./browser-utils.js";

export type PluginWithClosed = Pick<PluginInstalledView, "plugin_id" | "name" | "uninstall_target" | "permissions" | "closed_permissions">;

/** `key`'s sentence about a permission that is off, and that it is off (or comes on) in every project when that is so. */
export function closedNote(key: string, item: ClosedPluginPermission): string {
  const read = globalThis.t.text;
  return [read(key), item.scopes.includes("home") ? read("workbench.closed-permissions.every-project") : ""].filter(Boolean).join(" · ");
}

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

/** One of these where it is missed: whose it is, whether it is off in every project, and the press that turns on just what was read here. */
export interface ClosedPermissionHere { readonly plugin: string; readonly everywhere: boolean; open(): Promise<void> }

/** Read when its place is drawn, so that the press speaks for what the person was shown: a refusal made since stays, and says that it changed. */
export async function closedPermissionHere(route: (path: string) => string, plugin_id: string, permission: string): Promise<ClosedPermissionHere> {
  const changed = () => new Error(globalThis.t.text("workbench.authorization.error.changed"));
  const { plugins } = await molisWorkRequest<{ plugins: PluginWithClosed[] }>(route("/api/plugin-trust/overview"));
  const off = (row: PluginWithClosed) => row.closed_permissions?.find(one => one.permission === permission);
  const plugin = plugins.find(row => row.plugin_id === plugin_id && row.uninstall_target && off(row)), target = plugin?.uninstall_target, item = plugin && off(plugin);
  if (!target || !item) throw changed();
  return { plugin: plugin.name, everywhere: item.scopes.includes("home"), async open() {
    const { permissions } = await change({ route, changed() {} }, plugin_id, target, { open: [{ permission, expected: item.expected }] });
    if (!permissions.length) throw changed();
  } };
}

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
        } catch (failure) { toastFailure(failure); }
        await host.changed();
      } });
      // Turned on elsewhere, or taken back once more, since this was drawn: what is drawn next is how it stands now.
      else window.molisToast?.(read("workbench.authorization.error.changed"));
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
    // Several can share one plain name (Feed's sources): what the plugin says it is for tells them apart, as on the install sheet.
    const said = plugin.permissions.find((one) => one.permission === item.permission)?.reason;
    const note = [said ? (words.own ? read("workbench.permission-words.it-says", { said }) : said) : words.describe(read, item.permission), item.scopes.includes("home") ? read("workbench.closed-permissions.every-project") : ""].filter(Boolean).join(" · ");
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
