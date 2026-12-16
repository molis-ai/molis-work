import type { PluginInstallPreview } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { PluginList } from "./types.js";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { PERMISSION_WORDS, permissionWords } from "../../../permission-words.js";

export function pluginPage(root: HTMLElement) {
  const readText = globalThis.t.text;
  const projectApi = "/projects/" + encodeURIComponent(root.dataset.project || "") + "/api";
  const base = projectApi + "/plugin-trust";
  const $ = <T extends HTMLElement = HTMLElement>(name: string) =>
    root.querySelector<T>("[data-plugin-trust-" + name + "]")!;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string | number | null) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  const button = (text: string, variant: string) => {
    const node = el("button", "mw-btn " + variant + " mw-btn--sm", text);
    node.type = "button";
    return node;
  };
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
    const notice = showFailure(failure, nothingInstalled), target = board();
    if (target) {
      molisWorkRequest.toast(target, failure, readText("common.request-client.can-t-do-that-right-now-try-again"), { ms: 5000 });
      if (notice) target.prepend(notice + " ");
    }
  };
  // A package the Host read and refused: nothing was kept or installed (SKP-08). Say so next to its problems.
  const badPackage = (cause: unknown) => {
    const failure = cause as UiRequestFailure;
    return Boolean(
      failure && (failure.code === "plugin.declaration_invalid" || failure.code === "plugin.package_invalid"),
    );
  };
  let toastTimer = 0;
  const toast = (text: string, onUndo?: () => void) => {
    const box = board();
    if (!box) return;
    clearTimeout(toastTimer);
    box.replaceChildren(document.createTextNode(text));
    if (onUndo) {
      const undo = button(readText("common.control.undo"), "mw-btn--ghost");
      undo.dataset.pluginTrustUndo = "";
      undo.addEventListener("click", () => {
        clearTimeout(toastTimer);
        box.classList.remove("is-visible");
        void onUndo();
      });
      box.append(document.createTextNode(" "), undo);
    }
    box.classList.remove("is-error");
    box.classList.add("is-visible");
    toastTimer = window.setTimeout(() => box.classList.remove("is-visible"), onUndo ? 6000 : 2600);
  };
  const api = <T = unknown>(path: string, payload?: object) => molisWorkRequest<T>(base + path, { body: payload });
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
  // What a plugin asked for, by the platform's name for it: the plugin's own reason, and what the platform itself says the permission is. A
  // permission the platform does not name is the plugin's own, and its reason is shown as the plugin's words. Installing granted every one of them.
  const permissionName = (permission: string) => permissionWords(PERMISSION_WORDS, permission).label(readText);
  const permissions = (items: PluginInstallPreview["permissions"]) =>
    group(
      readText("workbench.settings-plugins.what-asks"),
      readText("workbench.settings-plugins.asks-no-permissions"),
      items.map((item) => {
        const words = permissionWords(PERMISSION_WORDS, item.permission),
          said =
            words.own && item.reason
              ? readText("workbench.permission-words.it-says", { said: item.reason })
              : item.reason;
        return row(words.label(readText), said, words.describe(readText, item.permission));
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

  return {
    root,
    projectApi,
    $,
    el,
    button,
    error,
    showFailure,
    fail,
    badPackage,
    toast,
    api,
    homeApi,
    ask,
    group,
    row,
    permissions,
    jobs,
    artifactReads,
    notice,
  };
}

export type PluginPage = ReturnType<typeof pluginPage>;
