import { dataOut } from "../../data-out.js";
import { installApi } from "../../install-target.js";
import type {
  ClosedPluginPermission,
  KeptPlugin,
  PluginInstalledView,
  PluginInstallPreview,
  PluginReplaceEffects,
  ProjectPluginInstalledView,
  RestorablePlugin,
} from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { SkillInstallPreview, SkillSceneChoice } from "@molis-ai/molis-work-contracts/services/skills";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { PERMISSION_WORDS, permissionWords } from "../../../permission-words.js";
import { closedNote } from "../../closed-permissions.js";
import { actionButton, element as el } from "../elements.js";

export type Plugin = PluginInstalledView &
  Partial<Pick<ProjectPluginInstalledView, "manifest_digest" | "installation_generation">>;
export interface PluginList {
  plugins: Plugin[];
  restorable?: RestorablePlugin[];
  kept?: KeptPlugin[];
}
export interface Bundled {
  plugins: { name: string; plugin_id: string; package_digest: string }[];
  refused: { file: string; message: string }[];
}

// Projection of the install preview returned by the Host's /plugin-trust/install/preview.
export interface Preview {
  already_installed: boolean;
  already_installed_here: boolean;
  replacing: boolean;
  replacing_author?: string;
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  preview_id: string;
  name: string;
  runtime_scope: "home" | "project";
  preview: PluginInstallPreview;
  publisher: { publisher_id: string };
  skills?: SkillInstallPreview[];
  skill_scenes?: SkillSceneChoice[];
  agent_prompts?: {
    prompt_id: string;
    title: string;
    excerpt: string;
    change?: "added" | "body_changed" | "removed";
  }[];
  origins?: { title: string; origins: string[]; added?: string[] }[];
  auth_pins?: { title: string; method: string; addresses: string[]; added?: string[] }[];
  local_access?: { files: boolean; network: boolean; reason: string };
  memory?: { brings: { name: string; cards: string[] }[]; reads: { from: string; category: string; reason: string }[]; goes_by: { card: string; reason: string }[] };
  turns_on?: readonly string[];
  turns_on_ids?: readonly string[];
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
  closed_permissions?: readonly ClosedPluginPermission[];
  effects?: PluginReplaceEffects;
}

/** What is said beside a permission the person has turned off; empty beside the others. */
export const closedMark = (closed: readonly ClosedPluginPermission[], permission: string, key: string) => {
  const item = closed.find((one) => one.permission === permission);
  return item ? closedNote(key, item) : "";
};

export function pluginPage(root: HTMLElement) {
  const readText = globalThis.t.text;
  const projectApi = "/projects/" + encodeURIComponent(root.dataset.project || "") + "/api";
  const api = installApi(root.dataset.project!);
  const $ = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>("[data-plugin-trust-" + name + "]")!;
  const button = (text: string, variant: string) => actionButton(text, variant.replace(/^mw-btn--/, ""));
  const error = $("error");
  const board = () => document.querySelector<HTMLElement>("[data-settings-toast], [data-toast]");
  const showFailure = (failure: unknown, nothingInstalled = false) => {
    const fallback = readText("common.request-client.can-t-do-that-right-now-try-again");
    molisWorkRequest.show(error, failure, fallback);
    const notice = nothingInstalled ? readText("workbench.settings-plugins.nothing-was-installed-the-previous-installation-is-unchanged") : "";
    if (notice) error.prepend(notice + " ");
    error.hidden = false;
    return notice;
  };
  const fail = (failure: unknown, nothingInstalled?: boolean) => {
    const notice = showFailure(failure, nothingInstalled);
    const target = board();
    if (target) {
      molisWorkRequest.toast(target, failure, readText("common.request-client.can-t-do-that-right-now-try-again"), { ms: 5000 });
      if (notice) target.prepend(notice + " ");
    }
  };
  const badPackage = (cause: unknown) => {
    const failure = cause as UiRequestFailure;
    return Boolean(failure && (failure.code === "plugin.declaration_invalid" || failure.code === "plugin.package_invalid"));
  };
  const toast = (text: string, undo?: () => void) => window.molisToast?.(text, { undo });
  const homeApi = (name: string, payload = {}) =>
    molisWorkRequest<PluginList>("/api/settings/plugin-permissions/" + name, { body: payload });
  const ask = (title: string, body: string, confirmLabel: string) =>
    globalThis.molisWorkPageConfirm({ title, body, confirmLabel, tone: "danger" });
  const group = (title: string, empty: string, rows: HTMLElement[]) => {
    const box = el("div", "plugin-trust-group");
    box.append(el("strong", "", title));
    if (!rows.length) box.append(el("span", "settings-muted", empty));
    else {
      const list = el("ul", "plugin-trust-rows");
      list.append(...rows);
      box.append(list);
    }
    return box;
  };
  const row = (head: string, ...notes: string[]) => {
    const item = el("li");
    item.append(el("span", "", head));
    notes.filter(Boolean).forEach((note) => item.append(el("span", "settings-muted", note)));
    return item;
  };
  const permissionName = (permission: string) => permissionWords(PERMISSION_WORDS, permission).label(readText);
  const permissions = (items: PluginInstallPreview["permissions"], closed: readonly ClosedPluginPermission[] = [], mark = "") =>
    group(
      readText("workbench.settings-plugins.what-asks"),
      readText("workbench.settings-plugins.asks-no-permissions"),
      items.map((item) => {
        const words = permissionWords(PERMISSION_WORDS, item.permission);
        const said = words.own && item.reason ? readText("workbench.permission-words.it-says", { said: item.reason }) : item.reason;
        return row(words.label(readText), closedMark(closed, item.permission, mark), said, words.describe(readText, item.permission));
      }),
    );
  const jobs = (items: PluginInstallPreview["jobs"]) =>
    group(
      readText("workbench.settings-plugins.what-keeps-doing-background"),
      readText("workbench.settings-plugins.no-background-jobs"),
      items.map((item) =>
        row(
          item.job_id,
          item.reason,
          item.permissions.length
            ? globalThis.t.text("workbench.settings-plugins.uses-permissions", {
                permissions: globalThis.listArg([...new Set(item.permissions.map(permissionName))]),
              })
            : globalThis.t.text("workbench.settings-plugins.needs-no-extra-permission"),
        ),
      ),
    );
  const artifactReads = (types: PluginInstallPreview["artifact_reads"]) =>
    types?.length
      ? el(
          "p",
          "settings-muted",
          readText("workbench.package-install-card.artifact-reads", {
            types: globalThis.listArg(types.map((type) => type.artifact_type_id + " @" + type.schema_version)),
          }),
        )
      : document.createDocumentFragment();
  const notice = (tone: string, title: string, role: string) => {
    const box = el("div", "mw-alert mw-alert--" + tone + " mw-alert--rise");
    box.dataset.slot = "alert";
    box.setAttribute("role", role);
    box.append(el("strong", "", title));
    return box;
  };
  return { root, projectApi, $, el, button, error, showFailure, fail, badPackage, toast, api, homeApi, ask, group, row, permissions, jobs, artifactReads, notice };
}

export type PluginPage = ReturnType<typeof pluginPage>;

type Refresh = (list: "list" | "home", added?: string) => Promise<Plugin[] | null | undefined>;

/** The row names both the uninstall and the new package. A lost acknowledgement may only trigger a read. */
export function restoreChoices(page: PluginPage, refresh: Refresh) {
  const { $, button, toast, api, projectApi } = page;
  const read = globalThis.t.text;
  const takes = (plugin_id: string) => dataOut({ route: (path) => projectApi.replace(/\/api$/, "") + path, plugin_id });
  const pending = new Map<string, HTMLLIElement>();
  const unknown = new Set<string>();
  const list = $("choices");
  const section = $("restore");
  const hint = (item: RestorablePlugin) =>
    item.runtime_scope === "home"
      ? read(item.data_kept ? "workbench.settings-plugins.restore-home-kept" : "workbench.settings-plugins.restore-home-deleted")
      : read(item.data_kept ? "workbench.settings-plugins.restore-project-kept" : "workbench.settings-plugins.restore-project-deleted");

  const choice = (item: RestorablePlugin) => {
    const { plugin_id, package_digest, target, name } = item;
    const key = JSON.stringify([plugin_id, target.installation_generation, target.manifest_digest, package_digest]);
    const previous = pending.get(key);
    if (previous && !item.damaged) return previous;
    const row = el("li", "plugin-trust-choice");
    const words = el("div");
    const note = el("span", "settings-form-error");
    note.setAttribute("role", "alert");
    words.append(el("strong", "", name), el("span", "settings-muted", hint(item)), note, ...(item.data_kept ? [takes(plugin_id)] : []));
    row.append(words);
    if (item.damaged) {
      note.textContent = read("workbench.installed.error.reinstall-app");
      return row;
    }
    const action = button(read("workbench.settings-plugins.restore"), "secondary");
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
          if (failure?.recovery === "check_result") unknown.add(key);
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
      if (records?.some((plugin) => plugin.plugin_id === plugin_id && plugin.state !== "uninstalled"))
        toast(read("workbench.settings-plugins.restored", { plugin: name }));
      const next = list.querySelector<HTMLElement>("button:enabled") ?? $(personal ? "home" : "list").querySelector<HTMLElement>("summary, button:enabled");
      if (document.activeElement === document.body) next?.focus();
    });
    row.append(action);
    return row;
  };
  return (items: RestorablePlugin[] = [], kept: readonly KeptPlugin[] = []) => {
    section.hidden = !items.length;
    list.replaceChildren(...items.map(choice));
    $("kept").hidden = !kept.length;
    $("kept-list").replaceChildren(...kept.map(({ plugin_id, name }) => {
      const row = el("li", "plugin-trust-choice"), words = el("div");
      words.append(el("strong", "", name), takes(plugin_id));
      row.append(words);
      return row;
    }));
  };
}
