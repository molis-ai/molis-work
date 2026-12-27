import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { blocksInstall, installDetails } from "../../../install-details.js";
import { HANDED_PACKAGE_KEY, installApi, turnOnDependency, type InstallSpace } from "../../install-target.js";
import { runBusy } from "../../browser-utils.js";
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
  origins?: { title: string; origins: string[]; added?: string[] }[];
  auth_pins?: { title: string; method: string; addresses: string[]; added?: string[] }[];
  local_access?: { files: boolean; network: boolean; reason: string };
  memory?: { brings: { name: string; cards: string[] }[]; reads: { from: string; category: string; reason: string }[] };
  turns_on?: readonly string[];
  turns_on_ids?: readonly string[];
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
  return (items: RestorablePlugin[] = []) => {
    section.hidden = !items.length;
    list.replaceChildren(...items.map(choice));
  };
}

/** Companions not already listed as `included` in `dependencies` (deduplicated by plugin_uuid). */
function extraTurnsOn(shown: Preview): readonly string[] {
  if (!shown.turns_on?.length) return [];
  const dependencies = shown.preview.dependencies;
  if (!dependencies?.length) return shown.turns_on;
  const includedIds = new Set(dependencies.filter((row) => row.status === "included" && row.plugin_id).map((row) => row.plugin_id!));
  if (!includedIds.size) return shown.turns_on;
  return shown.turns_on_ids?.length === shown.turns_on.length
    ? shown.turns_on.filter((_, index) => !includedIds.has(shown.turns_on_ids![index]!))
    : shown.turns_on.filter((name) => !dependencies.some((row) => row.status === "included" && row.name === name));
}

function buildInstallReview(page: PluginPage, shown: Preview, fromRelease: boolean) {
  const readText = globalThis.t.text;
  const { group, row, permissions, jobs, artifactReads } = page;
  const view = shown.preview;
  const extra = extraTurnsOn(shown);
  const panel = el("div", "plugin-trust-facts");
  const heading = el("div", "plugin-trust-source");
  heading.append(el("h3", "", shown.name),
    el("span", "settings-muted", readText(fromRelease ? "workbench.package-install-card.ships-with-molis-work" : "workbench.package-install-card.installed-from-package")));
  if (shown.publisher.publisher_id)
    heading.append(el("span", "settings-muted", readText("workbench.package-install-card.package-author", { author: shown.publisher.publisher_id })));
  panel.append(heading);
  if (!shown.already_installed_here) heading.insertAdjacentHTML("afterend", installDetails(readText, view, "settings"));
  if (shown.already_installed) {
    panel.append(el("p", "", readText(shown.already_installed_here ? "workbench.install-review.here" : "workbench.install-review.joined")));
    if (!shown.already_installed_here && extra.length) {
      panel.append(el("p", "", readText("workbench.package-install-card.turns-on", { list: globalThis.listArg([...extra]) })));
    }
    return { panel, inheritPredecessorCheckbox: null };
  }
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
      label.append(input, el("span", "", readText("workbench.settings-plugins.inherit-predecessor-permissions")));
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
  if (view.permissions.length) panel.append(permissions(view.permissions, closed, reopens));
  panel.append(artifactReads(view.artifact_reads));
  if (view.jobs.length) panel.append(jobs(view.jobs));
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
  if (view.permissions.length || shown.local_access || shown.memory?.reads.length) {
    panel.append(el("p", "settings-muted", readText("workbench.install-review.lasting")));
  }
  if (extra.length) panel.append(el("p", "", readText("workbench.package-install-card.turns-on", { list: globalThis.listArg([...extra]) })));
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
  return { panel, inheritPredecessorCheckbox };
}

export function bindInstall(page: PluginPage, load: (added?: Preview) => void) {
  const readText = globalThis.t.text;
  const { root, $, button, error, showFailure, fail, badPackage, toast, api } = page;
  const preview = $("preview"), origin = root.dataset.project!;
  let request = 0, writing = false;
  const lockPicker = (busy: boolean) => {
    writing = busy;
    $<HTMLButtonElement>("choose").disabled = busy;
    $("bundled").inert = busy;
  };
  const close = () => {
    request++;
    preview.replaceChildren();
    preview.hidden = true;
    $("choose").focus();
  };
  const finish = (shown: Preview, selected: InstallSpace) => {
    const here = shown.already_installed_here;
    const together = !here && shown.turns_on?.length
      ? " " + readText("workbench.package-install-card.turns-on", { list: globalThis.listArg([...shown.turns_on]) })
      : "";
    if (shown.already_installed && selected.project_id === origin) {
      close();
      load(here ? undefined : shown);
      toast(readText(here ? "workbench.settings-plugins.installed" : "workbench.settings-plugins.already-installed-join") + together);
      return;
    }
    load(selected.project_id === origin ? shown : undefined);
    toast(readText("workbench.install-review.complete", { plugin: shown.name, space: selected.display_name }) + together);
    if (!shown.skills?.length || shown.already_installed) close();
    else return enableSkills(preview, selected.project_id, shown.preview.plugin_id, close).catch(failure => { close(); fail(failure); });
  };
  const review = async (source: { bundle: unknown } | { bundled: { plugin_id: string; package_digest: string } }, space = origin, spaces?: InstallSpace[]) => {
    if (writing) return;
    const current = ++request;
    const live = () => current === request && root.isConnected;
    const sheet = el("div", "plugin-trust-review");
    const status = el("p", "settings-muted", readText("workbench.package-install-card.checking-the-package"));
    status.setAttribute("role", "status");
    const cancel = button(readText("common.control.cancel"), "secondary"), footer = el("div", "plugin-trust-actions");
    cancel.addEventListener("click", close);
    footer.append(cancel);
    sheet.append(status, footer);
    preview.replaceChildren(sheet);
    preview.hidden = false;
    error.hidden = true;
    const select = el("select", "mw-select");
    select.dataset.installSpace = "";
    const target = el("label", "plugin-trust-target");
    target.append(el("span", "", readText("workbench.install-review.target")), select);
    select.addEventListener("change", () => { if (live()) void review(source, select.value, spaces); });
    const showTargets = (choices: InstallSpace[]) => {
      select.replaceChildren(...choices.map(item => el("option", "", item.display_name, {
        value: item.project_id, disabled: !item.canManagePlugins, selected: item.project_id === space,
      })));
      sheet.prepend(target);
    };
    if (spaces) { showTargets(spaces); select.focus({ preventScroll: true }); }
    const retry = (failure: unknown) => {
      if (!live()) return;
      const again = button(readText("workbench.install-review.check"), "secondary");
      again.addEventListener("click", () => { if (live()) void review(source, space); });
      status.setAttribute("role", "alert");
      molisWorkRequest.show(status, failure, readText("common.request-client.can-t-do-that-right-now-try-again"));
      sheet.replaceChildren(...(target.isConnected ? [target] : []), status, footer);
      footer.replaceChildren(cancel, again);
      again.focus();
    };
    try {
      const targetApi = installApi(space);
      // A package can need a skill scene unavailable in this space. Keep the other targets usable even then.
      const choices = spaces ?? molisWorkRequest<{ projects: InstallSpace[] }>("/api/settings/project-plugins").then(({ projects }) => {
        if (live()) { spaces = projects; showTargets(projects); }
        return projects;
      });
      const check = targetApi<Preview>("/install/preview", source).then(shown => {
        if (live() && shown.already_installed_here && space === origin) load();
        return shown;
      });
      const [shown, available] = await Promise.all([check, choices]);
      if (!live()) return;
      if (shown.runtime_scope === "home" && space !== PERSONAL_SPACE_PROJECT_ID)
        return void review(source, PERSONAL_SPACE_PROJECT_ID, available);
      const selected = available.find(item => item.project_id === space);
      if (!selected?.canManagePlugins) {
        select.selectedIndex = selected ? select.selectedIndex : -1;
        throw new Error(readText("workbench.install-review.unavailable"));
      }
      if (shown.runtime_scope === "home") {
        target.replaceChildren(el("strong", "", readText("workbench.settings-plugins.install-personal-space")));
      }
      const { panel, inheritPredecessorCheckbox } = buildInstallReview(page, shown, "bundled" in source);
      status.replaceWith(panel);
      const act = async (control: HTMLButtonElement, action: () => Promise<void>) => {
        if (!live() || writing) return;
        lockPicker(true);
        cancel.disabled = select.disabled = true;
        sheet.setAttribute("aria-busy", "true");
        try { await runBusy(control, action); }
        catch (failure) { retry(failure); }
        finally {
          lockPicker(false);
          cancel.disabled = select.disabled = false;
          sheet.removeAttribute("aria-busy");
        }
      };
      for (const enable of panel.querySelectorAll<HTMLButtonElement>("[data-install-enable]")) {
        enable.addEventListener("click", async () => {
          let enabled = false;
          await act(enable, async () => {
            await turnOnDependency(space, enable.dataset.installEnable!);
            enabled = true;
          });
          if (live() && enabled) { load(); void review(source, space); }
        });
      }
      if (shown.already_installed_here) {
        cancel.textContent = readText("common.control.done");
        cancel.removeEventListener("click", close);
        cancel.addEventListener("click", () => { if (live()) void finish(shown, selected); });
      } else {
        const install = button(readText(shown.already_installed ? "workbench.install-review.join" : "workbench.settings-plugins.agree-install"), "primary");
        install.dataset.installConfirm = "";
        if (shown.preview.dependencies?.some(blocksInstall)) {
          install.disabled = true;
          footer.prepend(el("span", "settings-muted", readText("workbench.install-review.blocked")));
        }
        footer.append(install);
        install.addEventListener("click", () => void act(install, async () => {
          await targetApi("/install/confirm", {
            preview_id: shown.preview_id, consent: true,
            ...(inheritPredecessorCheckbox?.checked ? { inherit_predecessor_grants: true } : {}),
            ...(!shown.already_installed && shown.closed_permissions?.length ? { reopen_permissions: true } : {}),
          });
          if (!live()) return;
          await finish(shown, selected);
        }));
      }
      sheet.scrollIntoView?.({ block: "nearest" });
      if (!sheet.contains(document.activeElement)) (select.isConnected ? select : cancel).focus({ preventScroll: true });
    } catch (failure) { retry(failure); }
  };
  $("choose").addEventListener("click", () => $("pick").click());
  const picker = $<HTMLInputElement>("pick");
  picker.addEventListener("change", async () => {
    const file = picker.files && picker.files[0];
    picker.value = "";
    if (!file || writing) return;
    error.hidden = true;
    close();
    const reading = request;
    let bundle: unknown;
    try { bundle = JSON.parse(await file.text()); }
    catch {
      if (reading === request) showFailure(new Error(readText("workbench.settings-plugins.file-not-plugin-package")));
      return;
    }
    if (reading === request && root.isConnected) await review({ bundle });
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
            await review({ bundled: { plugin_id: item.plugin_id, package_digest: item.package_digest } });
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
    handed = sessionStorage.getItem(HANDED_PACKAGE_KEY);
    sessionStorage.removeItem(HANDED_PACKAGE_KEY);
  } catch {
    /* no storage here: nothing was handed */
  }
  if (handed)
    void (async () => {
      try {
        await review({ bundle: JSON.parse(handed) });
      } catch (failure) {
        fail(failure, badPackage(failure));
      }
    })();
}
