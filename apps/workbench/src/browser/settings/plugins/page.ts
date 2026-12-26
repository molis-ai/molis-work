import type {
  ClosedPluginPermission,
  PluginInstalledView,
  PluginInstallPreview,
  ProjectPluginInstalledView,
  RestorablePlugin,
} from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { SkillInstallPreview, SkillSceneChoice } from "@molis-ai/molis-work-contracts/services/skills";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { PERMISSION_WORDS, permissionWords, seesWorkKey } from "../../../permission-words.js";
import { closedNote } from "../../closed-permissions.js";
import { actionButton, element as el } from "../elements.js";
import { enable as enableSkills, preview as previewSkills } from "../skills.js";

export type Plugin = PluginInstalledView &
  Partial<Pick<ProjectPluginInstalledView, "manifest_digest" | "installation_generation">>;
export interface PluginList {
  plugins: Plugin[];
  restorable?: RestorablePlugin[];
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
  requires?: { capability_id: string; reason: string; satisfied: boolean; provider?: string }[];
  origins?: { title: string; origins: string[]; added?: string[] }[];
  auth_pins?: { title: string; method: string; addresses: string[]; added?: string[] }[];
  local_access?: { files: boolean; network: boolean; reason: string };
  memory?: { brings: { name: string; cards: string[] }[]; reads: { from: string; category: string; reason: string }[] };
  turns_on?: readonly string[];
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
  closed_permissions?: readonly ClosedPluginPermission[];
}

/** What is said beside a permission the person has turned off; empty beside the others. */
const closedMark = (closed: readonly ClosedPluginPermission[], permission: string, key: string) => {
  const item = closed.find((one) => one.permission === permission);
  return item ? closedNote(key, item) : "";
};

export function pluginPage(root: HTMLElement) {
  const readText = globalThis.t.text;
  const projectApi = "/projects/" + encodeURIComponent(root.dataset.project || "") + "/api";
  const base = projectApi + "/plugin-trust";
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
  const { $, button, toast, api } = page;
  const read = globalThis.t.text;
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
    words.append(el("strong", "", name), el("span", "settings-muted", hint(item)), note);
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
      if (records?.some((plugin) => plugin.plugin_id === plugin_id && plugin.state !== "uninstalled"))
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

function buildInstallReview(page: PluginPage, shown: Preview, fromRelease: boolean) {
  const readText = globalThis.t.text;
  const { button, group, row, permissions, jobs, artifactReads } = page;
  const view = shown.preview;
  const panel = el("div", "plugin-trust-review");
  panel.style.overflowWrap = "anywhere";
  panel.append(
    el("h3", "", shown.name),
    el("span", "settings-muted", readText(fromRelease ? "workbench.package-install-card.ships-with-molis-work" : "workbench.package-install-card.installed-from-package")),
  );
  if (!fromRelease && shown.publisher.publisher_id)
    panel.append(el("span", "settings-muted", readText("workbench.package-install-card.package-author", { author: shown.publisher.publisher_id })));
  panel.append(el("p", "settings-muted", readText(shown.runtime_scope === "home" ? "workbench.settings-plugins.install-personal-space" : "workbench.settings-plugins.install-project")));
  if (shown.runtime_scope === "home") {
    const warn = el("p", "mw-alert mw-alert--warning", readText("workbench.plugins.install.personal-space-scope-warning"));
    warn.dataset.personalSpaceWarning = "";
    panel.append(warn);
  }
  let inheritPredecessorCheckbox: HTMLInputElement | null = null;
  if (shown.predecessor) {
    const predNotice = el(
      "p",
      "mw-alert mw-alert--info",
      shown.predecessor.name
        ? readText("workbench.plugins.install.predecessor-read-notice", { name: shown.predecessor.name })
        : readText("workbench.plugins.install.unnamed-predecessor"),
    );
    predNotice.dataset.predecessorNotice = shown.predecessor.plugin_id;
    panel.append(predNotice);
    if (shown.predecessor.can_inherit_grants) {
      const label = el("label", "settings-checkbox");
      const input = el("input", "", null, { type: "checkbox" });
      input.dataset.inheritPredecessorGrants = "";
      label.append(input, el("span", "", readText("workbench.settings-plugins.takes-over-agreements")));
      inheritPredecessorCheckbox = input;
      panel.append(label);
    }
  }
  if (shown.replacing_author !== undefined)
    panel.append(el("p", "", readText("workbench.settings-plugins.author-change", { previous: shown.replacing_author, current: shown.publisher.publisher_id })));
  if (shown.replacing)
    panel.append(el("p", "", readText("workbench.settings-plugins.replacement-access")), el("p", "settings-muted", readText("workbench.settings-plugins.uninstall-first")));
  else if (shown.takes_over_uninstalled) {
    if (shown.takes_over_uninstalled.data_kept) panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-kept-data")));
    if (shown.takes_over_uninstalled.agreements_kept) panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-agreements")));
  }
  panel.append(el("p", "settings-muted", readText(seesWorkKey([...view.permissions.map(item => item.permission), ...(shown.local_access?.network ? ["local:network"] : [])]))));
  const closed = shown.closed_permissions ?? [], reopens = "workbench.closed-permissions.agreeing-reopens";
  panel.append(permissions(view.permissions, closed, reopens), artifactReads(view.artifact_reads), jobs(view.jobs));
  if (shown.local_access) {
    const local = shown.local_access;
    panel.append(
      group(readText("workbench.settings-plugins.uses-this-computer"), "", [
        ...(local.files ? [row(readText("workbench.settings-plugins.local-files"), closedMark(closed, "local:files", reopens), local.reason)] : []),
        ...(local.network ? [row(readText("workbench.settings-plugins.local-network"), closedMark(closed, "local:network", reopens), local.reason)] : []),
      ]),
    );
  }
  if (shown.memory && (shown.memory.reads.length || shown.memory.brings.length)) {
    const { reads, brings } = shown.memory;
    panel.append(
      group(readText("workbench.settings-plugins.your-memories"), "", [
        ...reads.map((read) => row(readText("workbench.settings-plugins.memory-reads", { from: read.from, category: read.category }), read.reason)),
        ...brings.map((one) => row(readText("workbench.settings-plugins.memory-brings", { category: one.name }), one.cards.length ? readText("workbench.settings-plugins.memory-brings-cards", { cards: globalThis.listArg(one.cards) }) : "")),
      ]),
    );
  }
  previewSkills(panel, shown.skills, shown.skill_scenes);
  if (shown.agent_prompts?.length) {
    const CHANGE = { added: "workbench.settings-plugins.origin-new", body_changed: "workbench.settings-skills.body-changed", removed: "workbench.settings-skills.will-be-removed" };
    panel.append(
      group(
        readText("workbench.settings-plugins.role-instructions"),
        "",
        shown.agent_prompts.map((prompt) => {
          const item = row(prompt.title, prompt.excerpt, prompt.change ? readText(CHANGE[prompt.change]) : "");
          item.dataset.agentPrompt = prompt.prompt_id;
          if (prompt.change) item.dataset.agentPromptChange = prompt.change;
          return item;
        }),
      ),
    );
  }
  if (shown.requires?.length) {
    panel.append(
      group(
        readText("workbench.settings-plugins.required-capabilities"),
        "",
        shown.requires.map((item) =>
          row(item.capability_id, item.reason, item.satisfied ? readText("workbench.settings-agent-diagnostics.present")
            : item.provider ? readText("workbench.settings-plugins.turn-on-provider", { plugin: item.provider }) : readText("workbench.settings-plugins.not-available")),
        ),
      ),
    );
  }
  if (shown.turns_on?.length) panel.append(el("p", "", readText("workbench.package-install-card.turns-on", { list: globalThis.listArg([...shown.turns_on]) })));
  const accountAddresses = [
    ...(shown.origins || []),
    ...(shown.auth_pins || []).map((pin) => ({ title: pin.title + " · " + pin.method, origins: pin.addresses, added: pin.added })),
  ];
  if (accountAddresses.length) {
    const services = el("ul", "plugin-trust-services");
    for (const service of accountAddresses) {
      const item = el("li");
      const addresses = el("ul", "plugin-trust-origins");
      item.append(el("span", "plugin-trust-service-name", service.title), addresses);
      for (const origin of service.origins) {
        const line = el("li");
        line.append(el("code", "", origin));
        if (service.added?.includes(origin)) {
          const mark = el("span", "plugin-trust-origin-new", readText("workbench.settings-plugins.origin-new"));
          mark.dataset.originAdded = "";
          line.append(mark);
        }
        addresses.append(line);
      }
      services.append(item);
    }
    const box = el("div", "plugin-trust-group");
    box.append(el("strong", "", readText("workbench.settings-plugins.addresses-reached-with-your-account")), services);
    panel.append(box);
  }
  const footer = el("div", "plugin-trust-actions");
  footer.style.flexWrap = "wrap";
  const cancel = button(readText("common.control.cancel"), "secondary");
  const install = button(readText("workbench.settings-plugins.agree-install"), "primary");
  install.style.maxWidth = "100%";
  install.style.whiteSpace = "normal";
  footer.append(cancel, install);
  panel.append(footer);
  return { panel, cancel, install, inheritPredecessorCheckbox };
}

export function bindInstall(page: PluginPage, load: (added?: Preview) => void) {
  const readText = globalThis.t.text;
  const { root, $, button, error, showFailure, fail, badPackage, toast, api } = page;
  const preview = $("preview");
  const close = () => {
    preview.replaceChildren();
    preview.hidden = true;
    $("choose").focus();
  };
  const review = async (shown: Preview, { fromRelease = false, picked = true } = {}) => {
    if (shown.already_installed) {
      const here = shown.already_installed_here;
      if (picked || !here) await api("/install/confirm", { preview_id: shown.preview_id, consent: false });
      close();
      load(here ? undefined : shown);
      const together = !here && shown.turns_on?.length ? " " + readText("workbench.package-install-card.turns-on", { list: globalThis.listArg([...shown.turns_on]) }) : "";
      toast(readText(here ? "workbench.settings-plugins.installed" : "workbench.settings-plugins.already-installed-join") + together);
      return;
    }
    const { panel, cancel, install, inheritPredecessorCheckbox } = buildInstallReview(page, shown, fromRelease);
    cancel.addEventListener("click", close);
    install.addEventListener("click", async () => {
      install.disabled = true;
      error.hidden = true;
      const inheritPredecessor = Boolean(inheritPredecessorCheckbox?.checked);
      try {
        await api("/install/confirm", {
          preview_id: shown.preview_id,
          consent: true,
          ...(inheritPredecessor ? { inherit_predecessor_grants: true } : {}),
          // The sheet above marked each one the person had turned off.
          ...(shown.closed_permissions?.length ? { reopen_permissions: true } : {}),
        });
        toast(readText("workbench.settings-plugins.installed"));
        load(shown);
        await enableSkills(preview, root.dataset.project!, shown.preview.plugin_id, close);
      } catch (failure) {
        close();
        fail(failure, badPackage(failure));
      }
    });
    preview.replaceChildren(panel);
    preview.hidden = false;
    panel.scrollIntoView?.({ block: "nearest" });
  };
  $("choose").addEventListener("click", () => $("pick").click());
  const picker = $<HTMLInputElement>("pick");
  picker.addEventListener("change", async () => {
    const file = picker.files && picker.files[0];
    picker.value = "";
    if (!file) return;
    error.hidden = true;
    close();
    try {
      let bundle;
      try {
        bundle = JSON.parse(await file.text());
      } catch {
        throw new Error(readText("workbench.settings-plugins.file-not-plugin-package"));
      }
      await review(await api<Preview>("/install/preview", { bundle }));
    } catch (failure) {
      showFailure(failure, badPackage(failure));
    }
  });
  void api<Bundled>("/bundled/list", {})
    .then((data) => {
      const box = $("bundled");
      if (!data.plugins.length && !data.refused.length) return;
      box.hidden = false;
      box.append(el("h3", "", readText("workbench.settings-plugins.included-with-this-release")));
      for (const item of data.plugins) {
        const pick = button(item.name, "secondary");
        pick.addEventListener("click", async () => {
          pick.disabled = true;
          try {
            await review(
              await api<Preview>("/install/preview", { bundled: { plugin_id: item.plugin_id, package_digest: item.package_digest } }),
              { fromRelease: true },
            );
          } catch (cause) {
            fail(cause, badPackage(cause));
          } finally {
            pick.disabled = false;
          }
        });
        box.append(pick);
      }
      for (const item of data.refused) {
        const reason = el("p", "settings-form-error");
        molisWorkRequest.show(reason, item, readText("workbench.settings-plugins.nothing-was-installed-the-previous-installation-is-unchanged"));
        reason.prepend(item.file + " · ");
        box.append(reason);
      }
    })
    .catch(fail);
  load();
  let handed = null;
  try {
    handed = sessionStorage.getItem("molis-work:kit-package");
    sessionStorage.removeItem("molis-work:kit-package");
  } catch {
    /* no storage here: nothing was handed */
  }
  if (handed)
    void (async () => {
      try {
        await review(await api<Preview>("/install/preview", { bundle: JSON.parse(handed) }), { picked: false });
      } catch (failure) {
        fail(failure, badPackage(failure));
      }
    })();
}
