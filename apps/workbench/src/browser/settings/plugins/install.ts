import { preview as previewSkills, enable as enableSkills } from "../skills/common.js";
import type { Preview, Bundled } from "./types.js";
import type { PluginPage } from "./page.js";
import { seesWorkKey } from "../../../permission-words.js";

export function bindInstall(page: PluginPage, load: (added?: Preview) => void) {
  const readText = globalThis.t.text;
  const {
    root,
    $,
    el,
    button,
    error,
    showFailure,
    fail,
    badPackage,
    toast,
    api,
    group,
    row,
    permissions,
    jobs,
    artifactReads,
  } = page;
  const preview = $("preview");
  const close = () => {
    preview.replaceChildren();
    preview.hidden = true;
    $("choose").focus();
  };
  // Where the package came from is the platform's word: one of this release's own (the list above), or a package the person chose. The author a package names is only what it says, a plain second line, whatever the name.
  const review = async (shown: Preview, { fromRelease = false, picked = true } = {}) => {
    // The same bytes again (decision 70): nothing is asked. Installed in another space, it joins this one, and the person is told so.
    if (shown.already_installed) {
      const here = shown.already_installed_here;
      if (picked || !here) await api("/install/confirm", { preview_id: shown.preview_id, consent: false });
      close();
      load(here ? undefined : shown);
      toast(
        readText(here ? "workbench.settings-plugins.installed" : "workbench.settings-plugins.already-installed-join"),
      );
      return;
    }
    const view = shown.preview,
      panel = el("div", "plugin-trust-review");
    panel.style.overflowWrap = "anywhere";
    const origin = readText(
      fromRelease
        ? "workbench.package-install-card.ships-with-molis-work"
        : "workbench.package-install-card.installed-from-package",
    );
    panel.append(el("h3", "", shown.name), el("span", "settings-muted", origin));
    if (!fromRelease && shown.publisher.publisher_id) {
      const author = el(
        "span",
        "settings-muted",
        readText("workbench.package-install-card.package-author", { author: shown.publisher.publisher_id }),
      );
      panel.append(author);
    }
    panel.append(
      el(
        "p",
        "settings-muted",
        readText(
          shown.runtime_scope === "home"
            ? "workbench.settings-plugins.install-personal-space"
            : "workbench.settings-plugins.install-project",
        ),
      ),
    );
    if (shown.runtime_scope === "home") {
      const warn = el(
        "p",
        "mw-alert mw-alert--warning",
        readText("workbench.plugins.install.personal-space-scope-warning"),
      );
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
        const label = el("label", "settings-checkbox"),
          input = el("input");
        input.type = "checkbox";
        input.dataset.inheritPredecessorGrants = "";
        label.append(input, el("span", "", readText("workbench.settings-plugins.takes-over-agreements")));
        inheritPredecessorCheckbox = input;
        panel.append(label);
      }
    }
    if (shown.replacing_author !== undefined)
      panel.append(
        el(
          "p",
          "",
          readText("workbench.settings-plugins.author-change", {
            previous: shown.replacing_author,
            current: shown.publisher.publisher_id,
          }),
        ),
      );
    if (shown.replacing)
      panel.append(
        el("p", "", readText("workbench.settings-plugins.replacement-access")),
        el("p", "settings-muted", readText("workbench.settings-plugins.uninstall-first")),
      );
    // Nothing of this UUID is installed, but an earlier uninstall left what this other content takes over.
    else if (shown.takes_over_uninstalled) {
      if (shown.takes_over_uninstalled.data_kept)
        panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-kept-data")));
      if (shown.takes_over_uninstalled.agreements_kept)
        panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-agreements")));
    }
    panel.append(el("p", "settings-muted", readText(seesWorkKey([...view.permissions.map(item => item.permission), ...(shown.local_access?.network ? ["local:network"] : [])]))));
    panel.append(permissions(view.permissions), artifactReads(view.artifact_reads), jobs(view.jobs));
    // The package's own code reads and writes this computer's files or goes online by itself (Manifest local_access, spec §3.4): agreed with the rest, each kept as lasting.
    if (shown.local_access) {
      const local = shown.local_access;
      panel.append(
        group(readText("workbench.settings-plugins.uses-this-computer"), "", [
          ...(local.files ? [row(readText("workbench.settings-plugins.local-files"), local.reason)] : []),
          ...(local.network ? [row(readText("workbench.settings-plugins.local-network"), local.reason)] : []),
        ]),
      );
    }
    previewSkills(panel, shown.skills, shown.skill_scenes);
    // The role instructions a code package brings (S-105, RAC-2640): each under the name 「Prompt 与 Character」 lists it by, with its opening and, in an upgrade, what changed.
    if (shown.agent_prompts?.length) {
      const CHANGE = {
        added: "workbench.settings-plugins.origin-new",
        body_changed: "workbench.settings-skills.body-changed",
        removed: "workbench.settings-skills.will-be-removed",
      };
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
    if (shown.requires?.length)
      panel.append(
        group(
          readText("workbench.settings-plugins.required-capabilities"),
          "",
          shown.requires.map((item) =>
            row(
              item.capability_id,
              item.reason,
              readText(
                item.satisfied
                  ? "workbench.settings-agent-diagnostics.present"
                  : "workbench.settings-plugins.not-available",
              ),
            ),
          ),
        ),
      );
    const accountAddresses = [
      ...(shown.origins || []),
      ...(shown.auth_pins || []).map((pin) => ({
        title: pin.title + " · " + pin.method,
        origins: pin.addresses,
        added: pin.added,
      })),
    ];
    if (accountAddresses.length) {
      const services = el("ul", "plugin-trust-services");
      for (const service of accountAddresses) {
        const item = el("li"),
          addresses = el("ul", "plugin-trust-origins");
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
      box.append(
        el("strong", "", readText("workbench.settings-plugins.addresses-reached-with-your-account")),
        services,
      );
      panel.append(box);
    }
    const footer = el("div", "plugin-trust-actions"),
      cancel = button(readText("common.control.cancel"), "mw-btn--secondary"),
      install = button(readText("workbench.settings-plugins.agree-install"), "mw-btn--primary");
    footer.style.flexWrap = "wrap";
    install.style.maxWidth = "100%";
    install.style.whiteSpace = "normal";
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
        });
        toast(readText("workbench.settings-plugins.installed"));
        load(shown);
        await enableSkills(preview, root.dataset.project!, view.plugin_id, close);
      } catch (failure) {
        close();
        fail(failure, badPackage(failure));
      }
    });
    footer.append(cancel, install);
    panel.append(footer);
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
        const pick = button(item.name, "mw-btn--secondary");
        pick.addEventListener("click", async () => {
          pick.disabled = true;
          try {
            await review(
              await api<Preview>("/install/preview", {
                bundled: { plugin_id: item.plugin_id, package_digest: item.package_digest },
              }),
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
  // A content package 「能力包」's import handed over (browser/kit/files.ts): it goes through this same install review, read once.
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
