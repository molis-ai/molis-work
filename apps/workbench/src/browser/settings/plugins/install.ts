import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { blocksInstall, installDetails } from "../../../install-details.js";
import { HANDED_PACKAGE_KEY, installApi, turnOnDependency, type InstallSpace } from "../../install-target.js";
import type { PluginEarlierKept, PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { agreedEverywhere, inUseWords, replaceLines, replaceLinesHtml, replaceNote } from "../../../replace-details.js";
import { installOnceFree } from "../../install-once-free.js";
import { askGoBack } from "../../go-back.js";
import { runBusy } from "../../browser-utils.js";
import { seesWorkKey } from "../../../permission-words.js";
import { element as el } from "../elements.js";
import { enable as enableSkills, preview as previewSkills } from "../skills.js";
import { closedMark, type Bundled, type PluginList, type PluginPage, type Preview } from "./page.js";

type InstallSource = { bundle: unknown } | { bundled: { plugin_id: string; package_digest: string } };

interface ReviewController {
  readonly page: PluginPage;
  readonly preview: HTMLElement;
  readonly origin: string;
  readonly load: (added?: Preview) => void;
  readonly close: () => void;
  readonly live: (current: number) => boolean;
  readonly isWriting: () => boolean;
  readonly lockPicker: (busy: boolean) => void;
  readonly nextRequest: () => number;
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
  // The same sentence as the in-page sheet, for every package that did not ship with Molis Work and is not already here.
  if (!fromRelease && !shown.already_installed_here) {
    const trust = el("p", "mw-alert mw-alert--warning", readText("workbench.plugins.install.not-fully-separated"));
    trust.dataset.trustNote = "";
    panel.append(trust);
  }
  if (shown.already_installed) {
    const local = shown.local_access, asks = [...view.permissions, ...(["files", "network"] as const).flatMap(name => local?.[name] ? [{ permission: `local:${name}`, reason: local.reason }] : [])]
      .filter(({ permission }) => shown.asks_here?.includes(permission));
    panel.append(el("p", "", readText(shown.already_installed_here ? "workbench.install-review.here" : asks.length ? "workbench.install-review.joined-asks" : "workbench.install-review.joined")));
    if (asks.length) panel.append(permissions(asks));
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
  if (shown.replacing) {
    panel.insertAdjacentHTML("beforeend", replaceLinesHtml(replaceLines(shown)));
    for (const note of [agreedEverywhere(shown), replaceNote(shown)]) if (note) panel.append(el("p", "settings-muted", note));
  }
  if (shown.replacing)
    panel.append(el("p", "", readText("workbench.settings-plugins.replacement-access")), el("p", "settings-muted", readText("workbench.settings-plugins.uninstall-first")));
  else if (shown.takes_over_uninstalled) {
    if (shown.takes_over_uninstalled.data_kept) panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-kept-data")));
    if (shown.takes_over_uninstalled.agreements_kept) panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-agreements")));
  }
  panel.append(el("p", "settings-muted", readText(seesWorkKey([...view.permissions.map(item => item.permission), ...(shown.local_access?.network ? ["local:network"] : [])]))));
  const closed = shown.closed_permissions ?? [], reopens = shown.replacing ? "workbench.closed-permissions.stays-off" : "workbench.closed-permissions.agreeing-reopens";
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
  if (shown.memory && (shown.memory.reads.length || shown.memory.goes_by.length || shown.memory.brings.length)) {
    const { reads, goes_by, brings } = shown.memory;
    panel.append(
      group(readText("workbench.settings-plugins.your-memories"), "", [
        ...reads.map((read) => row(readText("workbench.settings-plugins.memory-reads", { from: read.from, category: read.category }), read.reason)),
        ...goes_by.map((one) => row(readText("workbench.settings-plugins.memory-goes-by", { card: one.card }), readText("workbench.settings-plugins.memory-goes-by-note", { reason: one.reason }))),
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
  if (view.permissions.length || shown.local_access || shown.memory?.reads.length || shown.memory?.goes_by.length) {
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

function finishInstall(ctrl: ReviewController, shown: Preview, selected: InstallSpace) {
  const readText = globalThis.t.text;
  const { fail, toast } = ctrl.page;
  const together = shown.turns_on?.length
    ? " " + readText("workbench.package-install-card.turns-on", { list: globalThis.listArg([...shown.turns_on]) })
    : "";
  if (shown.already_installed && selected.project_id === ctrl.origin) {
    ctrl.close();
    ctrl.load(shown);
    toast(readText("workbench.settings-plugins.already-installed-join") + together);
    return;
  }
  ctrl.load(selected.project_id === ctrl.origin ? shown : undefined);
  toast(readText("workbench.install-review.complete", { plugin: shown.name, space: selected.display_name }) + together);
  if (!shown.skills?.length || shown.already_installed) ctrl.close();
  else return enableSkills(ctrl.preview, selected.project_id, shown.preview.plugin_id, ctrl.close).catch(failure => { ctrl.close(); fail(failure); });
}

/** Who is waited for, and beside it the two ways out of the wait. */
function waitingBox({ button }: PluginPage, by: readonly PluginInUseBy[], press: { now(): void; leave(): void }): HTMLElement {
  const readText = globalThis.t.text, box = el("div", "plugin-trust-waits"), now = button(readText("workbench.plugin-update.switch-now"), "secondary"), leave = button(readText("workbench.plugin-update.not-now"), "ghost");
  box.setAttribute("role", "status");
  box.append(el("strong", "", readText("workbench.plugin-update.waiting-title")), el("p", "", inUseWords(by)), el("p", "settings-muted", readText("workbench.plugin-update.waiting-note")), now, leave);
  for (const [control, take] of [[now, press.now], [leave, press.leave]] as const) control.addEventListener("click", () => { now.disabled = leave.disabled = true; take(); });
  return box;
}

async function openInstallReview(
  ctrl: ReviewController,
  source: InstallSource,
  space = ctrl.origin,
  spaces?: InstallSpace[],
): Promise<void> {
  if (ctrl.isWriting()) return;
  const readText = globalThis.t.text;
  const { button, error } = ctrl.page;
  const current = ctrl.nextRequest();
  const live = () => ctrl.live(current);
  const sheet = el("div", "plugin-trust-review");
  const status = el("p", "settings-muted", readText("workbench.package-install-card.checking-the-package"));
  status.setAttribute("role", "status");
  const cancel = button(readText("common.control.cancel"), "secondary"), footer = el("div", "plugin-trust-actions");
  cancel.addEventListener("click", ctrl.close);
  footer.append(cancel);
  sheet.append(status, footer);
  ctrl.preview.replaceChildren(sheet);
  ctrl.preview.hidden = false;
  error.hidden = true;
  const select = el("select", "mw-select");
  select.dataset.installSpace = "";
  const target = el("label", "plugin-trust-target");
  target.append(el("span", "", readText("workbench.install-review.target")), select);
  select.addEventListener("change", () => { if (live()) void openInstallReview(ctrl, source, select.value, spaces); });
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
    again.addEventListener("click", () => { if (live()) void openInstallReview(ctrl, source, space); });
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
      if (live() && shown.already_installed_here && space === ctrl.origin) ctrl.load();
      return shown;
    });
    const [shown, available] = await Promise.all([check, choices]);
    if (!live()) return;
    if (shown.runtime_scope === "home" && space !== PERSONAL_SPACE_PROJECT_ID)
      return void openInstallReview(ctrl, source, PERSONAL_SPACE_PROJECT_ID, available);
    const selected = available.find(item => item.project_id === space);
    if (!selected?.canManagePlugins) {
      select.selectedIndex = selected ? select.selectedIndex : -1;
      throw new Error(readText("workbench.install-review.unavailable"));
    }
    if (shown.runtime_scope === "home") {
      target.replaceChildren(el("strong", "", readText("workbench.settings-plugins.install-personal-space")));
    }
    /** It is in place and does not start: nothing was refused, and the way back is right here. */
    const standsStill = async () => {
      const row = await targetApi<PluginList>("/overview").then(({ plugins }) => plugins.find(one => one.plugin_id === shown.preview.plugin_id), () => undefined);
      if (!live()) return;
      if (space === ctrl.origin) ctrl.load();
      const at = row?.uninstall_target, kept = at && row.previous ? await targetApi<PluginEarlierKept>("/installed/earlier", { plugin_id: row.plugin_id, target: at }).catch(() => undefined) : undefined;
      if (!live()) return;
      const back = kept?.previous && !kept.went_back ? button(readText("workbench.plugin-update.restore"), "primary") : undefined, said = el("p", "settings-form-error");
      said.setAttribute("role", "alert");
      said.append(el("strong", "", readText("workbench.plugin-update.stopped-title")), " ", readText(back ? "workbench.plugin-update.stopped-note" : "workbench.plugin-update.stopped-alone"));
      cancel.textContent = readText("common.control.done");
      footer.replaceChildren(cancel, ...(back ? [back] : []));
      sheet.replaceChildren(...(target.isConnected ? [target] : []), said, footer);
      back?.addEventListener("click", () => void act(back, async () => {
        const asks: HTMLElement = await askGoBack({ route: path => "/projects/" + encodeURIComponent(space) + path, plugin_id: shown.preview.plugin_id, target: at!,
          done: () => { ctrl.close(); ctrl.load(); }, leave: () => { asks.replaceWith(footer); back.focus(); } });
        footer.replaceWith(asks);
        asks.querySelector<HTMLElement>("strong")?.focus();
      }));
      (back ?? cancel).focus({ preventScroll: true });
    };
    const { panel, inheritPredecessorCheckbox } = buildInstallReview(ctrl.page, shown, "bundled" in source);
    status.replaceWith(panel);
    const act = async (control: HTMLButtonElement, action: () => Promise<void>) => {
      if (!live() || ctrl.isWriting()) return;
      ctrl.lockPicker(true);
      cancel.disabled = select.disabled = true;
      sheet.setAttribute("aria-busy", "true");
      try { await runBusy(control, action); }
      catch (failure) { retry(failure); }
      finally {
        ctrl.lockPicker(false);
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
        if (live() && enabled) { ctrl.load(); void openInstallReview(ctrl, source, space); }
      });
    }
    if (shown.already_installed_here) cancel.textContent = readText("common.control.done");
    else {
      const install = button(readText(shown.already_installed ? "workbench.install-review.join" : "workbench.settings-plugins.agree-install"), "primary");
      install.dataset.installConfirm = "";
      if (shown.preview.dependencies?.some(blocksInstall)) {
        install.disabled = true;
        footer.prepend(el("span", "settings-muted", readText("workbench.install-review.blocked")));
      }
      footer.append(install);
      install.addEventListener("click", () => void act(install, async () => {
        const { preview_id } = shown, body = {
          preview_id, consent: true,
          ...(inheritPredecessorCheckbox?.checked ? { inherit_predecessor_grants: true } : {}),
          ...(!shown.already_installed && !shown.replacing && shown.closed_permissions?.length ? { reopen_permissions: true } : {}),
        };
        // Who is in the middle of something with it is waited for, here where the press was.
        let waits: HTMLElement | undefined;
        const press = installOnceFree<object>({
          confirm: at_once => targetApi<{ in_use?: readonly PluginInUseBy[] }>("/install/confirm", { ...body, ...(at_once ? {} : { unless_in_use: true }) }),
          wait: signal => targetApi("/install/wait", { preview_id }, signal),
          stands: () => live() && sheet.isConnected,
          waiting: by => { if (waits) waits.querySelector("p")!.textContent = inUseWords(by); else { waits = waitingBox(ctrl.page, by, press); footer.before(waits); waits.querySelector("button")?.focus({ preventScroll: true }); } },
        });
        let done: object | null;
        try { done = await press.done; }
        catch (failure) {
          if (!shown.replacing || (failure as { body?: { details?: { install_phase?: unknown } } } | null)?.body?.details?.install_phase !== "start") throw failure;
          await standsStill();
          return;
        } finally { waits?.remove(); }
        if (!live()) return;
        if (!done) { ctrl.page.toast(readText("workbench.plugin-update.unchanged")); return; }
        await finishInstall(ctrl, shown, selected);
      }));
    }
    sheet.scrollIntoView?.({ block: "nearest" });
    if (shown.stopped) { await standsStill(); return; }
    if (!sheet.contains(document.activeElement)) (select.isConnected ? select : cancel).focus({ preventScroll: true });
  } catch (failure) { retry(failure); }
}

function loadBundledPlugins(page: PluginPage, review: (source: InstallSource) => Promise<void>): void {
  const readText = globalThis.t.text;
  const { $, button, fail, badPackage, api } = page;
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
}

export function bindInstall(page: PluginPage, load: (added?: Preview) => void) {
  const readText = globalThis.t.text;
  const { root, $, error, showFailure, fail, badPackage } = page;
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
  const ctrl: ReviewController = {
    page, preview, origin, load, close, lockPicker,
    live: (current) => current === request && root.isConnected,
    isWriting: () => writing,
    nextRequest: () => ++request,
  };
  const review = (source: InstallSource) => openInstallReview(ctrl, source);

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
  loadBundledPlugins(page, review);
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
