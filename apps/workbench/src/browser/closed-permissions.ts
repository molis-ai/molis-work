import type { ClosedPluginPermission, PluginInstalledView, PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PERMISSION_WORDS, permissionWords } from "../permission-words.js";
import { actionButton, element as el } from "./settings/elements.js";
import { toastFailure } from "./browser-utils.js";

export type PluginWithClosed = Pick<PluginInstalledView, "plugin_id" | "name" | "uninstall_target" | "permissions" | "local_reason" | "closed_permissions" | "unagreed_permissions">;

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
  molisWorkRequest<{ permissions: ClosedPluginPermission[]; agreed?: string[] }>(host.route("/api/plugin-trust/installed/permissions"), { body: { plugin_id, target, ...body } });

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

type Listed = Pick<ClosedPluginPermission, "permission"> & Partial<Pick<ClosedPluginPermission, "scopes">>;
interface PermissionBox<Item extends Listed> {
  readonly items: readonly Item[];
  readonly target: PluginUninstallTarget;
  /** `data-` name of the box, and of each button. */
  readonly mark: "closedPermissions" | "unagreedPermissions";
  readonly title: string;
  readonly why: string;
  /** The words on a button, what it is called with the permission it is for, and the one for all of them. */
  readonly one: string;
  named(permission: string): string;
  readonly all: string;
  /** Makes the change for just these, and says so; what is drawn next is how it stands then. */
  press(items: readonly Item[], target: PluginUninstallTarget): Promise<void>;
}

/** Permissions named as the install sheet names them, each with its own press, and one for all where there are several. */
function permissionBox<Item extends Listed>(plugin: PluginWithClosed, host: ClosedPermissionsHost, { items, target, mark, title: heading, why, one: label, named, all: allLabel, press: make }: PermissionBox<Item>): HTMLElement {
  const read = globalThis.t.text;
  const box = el("div", "mw-alert mw-alert--warning closed-permissions"), list = el("ul", "closed-permissions__list"), problem = el("p", "settings-form-error");
  box.dataset.slot = "alert";
  box.dataset[mark] = plugin.plugin_id;
  box.setAttribute("role", "group");
  problem.setAttribute("role", "alert");
  problem.hidden = true;
  const title = el("strong", "", heading);
  box.setAttribute("aria-label", title.textContent!);
  const buttons: HTMLButtonElement[] = [];
  const press = (button: HTMLButtonElement, of: readonly Item[]) => button.addEventListener("click", async () => {
    const refusal = host.refused?.();
    problem.hidden = !refusal;
    if (refusal) { problem.textContent = refusal; return; }
    for (const one of buttons) one.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      await make(of, target);
      await host.changed();
    } catch (failure) {
      for (const one of buttons) one.disabled = false;
      button.removeAttribute("aria-busy");
      molisWorkRequest.show(problem, failure);
      problem.hidden = false;
    }
  });
  for (const item of items) {
    const row = el("li"), words = permissionWords(PERMISSION_WORDS, item.permission), copy = el("span", "closed-permissions__copy"), name = words.label(read);
    // Several can share one plain name (Feed's sources): what the plugin says it is for tells them apart, as on the install sheet.
    const said = plugin.permissions.find((one) => one.permission === item.permission)?.reason ?? (item.permission.startsWith("local:") ? plugin.local_reason : undefined);
    const note = [said ? (words.own ? read("workbench.permission-words.it-says", { said }) : said) : words.describe(read, item.permission), item.scopes?.includes("home") ? read("workbench.closed-permissions.every-project") : ""].filter(Boolean).join(" · ");
    copy.append(el("strong", "", name), ...(note ? [el("span", "settings-muted", note)] : []));
    const open = actionButton(label, "secondary", "sm");
    open.dataset.openPermission = item.permission;
    open.setAttribute("aria-label", named(name));
    buttons.push(open);
    press(open, [item]);
    row.append(copy, open);
    list.append(row);
  }
  box.append(title, el("p", "", why), list);
  if (items.length > 1) {
    const all = actionButton(allLabel, "primary", "sm"), actions = el("div", "mw-alert__actions");
    all.dataset.openAllPermissions = "";
    buttons.push(all);
    press(all, items);
    actions.append(all);
    box.append(actions);
  }
  box.append(problem);
  return box;
}

/**
 * What the person turned off for a plugin, each with the button that turns it on again: nothing else does (C-09). One part for the plugin's row in
 * settings and for the plugin's own place in the workbench, so the same words and the same press are found in both. Null when nothing is off.
 */
export function closedPermissions(plugin: PluginWithClosed, host: ClosedPermissionsHost): HTMLElement | null {
  const closed = plugin.closed_permissions ?? [], target = plugin.uninstall_target, read = globalThis.t.text;
  if (!closed.length || !target) return null;
  return permissionBox(plugin, host, {
    items: closed, target, mark: "closedPermissions", title: read("workbench.closed-permissions.title", { count: closed.length }), why: read("workbench.closed-permissions.why", { plugin: plugin.name }),
    one: read("workbench.closed-permissions.open"), named: permission => read("workbench.closed-permissions.open-named", { permission }), all: read("workbench.closed-permissions.open-all"),
    async press(items) {
      const { permissions } = await change(host, plugin.plugin_id, target, { open: items.map(({ permission, expected }) => ({ permission, expected })) });
      // Turned on elsewhere, or taken back once more, since this was drawn: what is drawn next is how it stands now.
      if (!permissions.length) { window.molisToast?.(read("workbench.authorization.error.changed")); return; }
      window.molisToast?.(read("workbench.closed-permissions.opened", { plugin: plugin.name, count: permissions.length }), { undo: async () => {
        try {
          await change(host, plugin.plugin_id, target, { close: permissions.map(({ permission, scopes }) => ({ permission, scopes })) });
          window.molisToast?.(read("workbench.closed-permissions.closed-again"));
        } catch (failure) { toastFailure(failure); }
        await host.changed();
      } });
    },
  });
}

/** What the installed version asks for and nobody has decided about in this space yet, each with the press that agrees to it here and nowhere else. */
export function unagreedPermissions(plugin: PluginWithClosed, host: ClosedPermissionsHost): HTMLElement | null {
  const waiting = plugin.unagreed_permissions ?? [], target = plugin.uninstall_target, read = globalThis.t.text;
  if (!waiting.length || !target) return null;
  return permissionBox(plugin, host, {
    items: waiting.map(permission => ({ permission })), target, mark: "unagreedPermissions", title: read("workbench.plugin-update.unagreed-title", { count: waiting.length }), why: read("workbench.plugin-update.unagreed-why", { plugin: plugin.name }),
    one: read("workbench.plugin-update.agree"), named: permission => read("workbench.plugin-update.agree-named", { permission }), all: read("workbench.plugin-update.agree-all"),
    async press(items) {
      const { agreed } = await change(host, plugin.plugin_id, target, { agree: items.map(({ permission }) => permission) });
      window.molisToast?.(read(agreed?.length ? "workbench.plugin-update.agreed" : "workbench.authorization.error.changed"));
    },
  });
}
