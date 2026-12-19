import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginPendingDefaultSource,
  PluginUninstallResult,
  PluginRetainedItem,
} from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { connectorMarkFallback as connectorMark } from "./connector-mark.js";
import { retainedWords } from "./retained.js";
import { pluginPage } from "./page.js";
import { restoreChoices } from "./restore.js";
import { bindInstall } from "./install.js";
import type { Plugin, PluginList, Preview } from "./types.js";
interface Outcome {
  name: string;
  index: number;
  retained: readonly PluginRetainedItem[];
  kept: boolean;
  fresh: boolean;
}
const pluginWord = (node: HTMLElement, key: string) => {
  node.dataset.pluginWord = key;
  node.textContent = globalThis.t.text(key);
  return node;
};
export function mount(root: HTMLElement) {
  if (!root || root.dataset.pluginTrustBound === "1") return;
  root.dataset.pluginTrustBound = "1";
  const readText = globalThis.t.text;
  const focusedInstall = new URLSearchParams(location.search).get("installation");
  const page = pluginPage(root);
  const {
    projectApi,
    $,
    el,
    button,
    error,
    fail,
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
  } = page;
  const STATE: Record<string, string> = {
    installed: "workbench.settings-plugins.installed",
    running: "workbench.settings-plugins.running",
    disabled: "workbench.settings-plugins.switched-off",
    uninstalled: "workbench.settings-plugins.uninstalled",
  };
  const KIND = {
    default_wiring: "workbench.settings-plugins.default-wiring",
    default_group: "workbench.settings-plugins.default-input-group",
    local_directory: "workbench.settings-plugins.local-folders",
  };
  const SYSTEM_SOURCES: Record<string, string> = { "system.materials": "workbench.settings-plugins.sys-materials" };
  // What an uninstall that deleted data left in place, and why (BL-915): each owner's own kind and reason, never a path, an id or a credential.
  const { kinds: KEPT, reasons: WHY } = retainedWords(readText);

  const day = (iso: string) => (iso ? globalThis.format.date(String(iso), "date") : "");
  const serviceOnly = (plugin: Plugin) => plugin.manifest_available && plugin.has_views === false;
  const SERVICE_STATE = {
    failed: "workbench.unavailable-plugin-stage.failed-start",
    disabled: "workbench.settings-plugins.switched-off",
  };
  const serviceStatus = (plugin: Plugin) =>
    plugin.recovery_error || plugin.state === "crashed" || plugin.state === "quarantined"
      ? "failed"
      : plugin.state === "disabled"
        ? "disabled"
        : null;
  const draw = (target: HTMLElement, empty: string, plugins: Plugin[], render: (item: Plugin) => HTMLElement) => {
    const rows = [],
      services = [];
    for (const plugin of plugins) {
      if (serviceOnly(plugin)) services.push(plugin);
      else rows.push(render(plugin));
    }
    if (services.length) {
      const item = el("li"),
        group = el("details", "settings-advanced"),
        summary = el("summary");
      item.dataset.serviceGroup = "";
      services.sort(
        (a, b) =>
          Number(!!serviceStatus(b)) - Number(!!serviceStatus(a)) ||
          a.name.localeCompare(b.name, document.documentElement.lang),
      );
      const label = el("span");
      label.append(
        el("strong", "", readText("workbench.settings-plugins.services-and-actions")),
        " ",
        el("span", "plugin-trust-count", services.length),
      );
      summary.append(label);
      const mark = $<HTMLTemplateElement>("chevron");
      if (mark) summary.append(mark.content.cloneNode(true));
      const list = el("ul", "plugin-trust-list");
      list.append(...services.map(render));
      group.open = Boolean(
        target.querySelector("details[open] > .plugin-trust-list") || list.querySelector("details[open]"),
      );
      group.append(summary, list);
      item.append(group);
      rows.push(item);
    }
    target.replaceChildren(...(rows.length ? rows : [el("li", "settings-muted", empty)]));
  };
  // An installed plugin's default that now reads the platform's materials is the person's to agree to; the Host never does it on an upgrade (BSH-06).
  const pending = (plugin: Plugin, wait: PluginPendingDefaultSource) => {
    const what = {
      plugin: plugin.name,
      port: wait.port,
      source: SYSTEM_SOURCES[wait.source_plugin_id]
        ? readText(SYSTEM_SOURCES[wait.source_plugin_id])
        : wait.source_name,
      source_port: wait.source_port,
    };
    const item = row(
      readText("workbench.settings-plugins.pending-wiring", what),
      readText("workbench.settings-plugins.not-agreed"),
    );
    const agree = button(readText("workbench.settings-plugins.agree-source"), "mw-btn--secondary");
    agree.dataset.pendingDefault = wait.port;
    agree.addEventListener("click", async () => {
      error.hidden = true;
      agree.disabled = true;
      try {
        await molisWorkRequest("/api/settings/plugin-consents/grant-default-source", {
          body: { plugin_id: plugin.plugin_id, port: wait.port, target: plugin.uninstall_target },
        });
        toast(readText("workbench.settings-plugins.source-agreed"));
        load();
      } catch (failure) {
        agree.disabled = false;
        fail(failure);
      }
    });
    item.append(agree);
    return item;
  };
  const consents = (plugin: Plugin, agreements: Plugin["consents"]) =>
    group(
      readText("workbench.settings-plugins.agreements-gave"),
      readText("workbench.settings-plugins.no-agreements"),
      (plugin.pending_defaults || [])
        .map((wait) => pending(plugin, wait))
        .concat(
          agreements.map((consent) => {
            const item = row(
              readText(KIND[consent.kind] ? KIND[consent.kind] : "common.text.unavailable") + " · " + consent.subject,
              consent.revoked_at
                ? readText("workbench.settings-plugins.revoked-date", { date: day(consent.revoked_at) })
                : readText(
                    consent.granted_by === "user"
                      ? "workbench.settings-plugins.agreed"
                      : "workbench.settings-plugins.agreed-molis-work-plugin-ships",
                  ) +
                    " · " +
                    day(consent.granted_at),
            );
            if (!consent.revoked_at) {
              const revoke = button(readText("workbench.settings-plugins.revoke-agreement"), "mw-btn--ghost");
              revoke.addEventListener("click", async () => {
                error.hidden = true;
                revoke.disabled = true;
                try {
                  await molisWorkRequest("/api/settings/plugin-consents/revoke", {
                    body: { consent_id: consent.consent_id },
                  });
                  toast(readText("workbench.settings-plugins.agreement-revoked"));
                  load();
                } catch (failure) {
                  revoke.disabled = false;
                  fail(failure);
                }
              });
              item.append(revoke);
            }
            return item;
          }),
        ),
    );
  // An installed package is switched off and on and taken off here (BL-623), in the partition it is installed in.
  const START_REFUSAL: Record<string, string> = {
    "plugin.integration_declaration_conflict": "workbench.settings-plugins.integration-id-taken",
    "plugin.declaration_invalid": "workbench.settings-plugins.invalid-declaration",
  };
  const controls = (plugin: Plugin) => {
    const act = (name: string, payload: object) => api<PluginUninstallResult>("/installed/" + name, payload);
    // The personal partition's installations also appear in the Home list. Invalidate both reads without waiting on Home.
    const refresh = () => {
      if (root.dataset.project === PERSONAL_SPACE_PROJECT_ID) void readList("home");
      return readList("list");
    };
    const box = el("div", "plugin-trust-actions");
    const step = (
      text: string,
      variant: string,
      name: string,
      payload: { keep_data?: boolean; target?: Plugin["uninstall_target"]; expected_installation?: object },
      done: string,
      title?: string,
      detail?: string,
      into = box,
      undo?: () => Promise<void>,
    ) => {
      const node = button(text, variant);
      node.addEventListener("click", async () => {
        if (title && !(await ask(title, detail!, text))) return;
        error.hidden = true;
        node.disabled = true;
        node.setAttribute("aria-busy", "true");
        const row = node.closest("[data-plugin-trust-list] > li");
        try {
          const answer = await act(name, { plugin_id: plugin.plugin_id, ...payload });
          broken = null;
          // What an uninstall left stays where its row was until 「知道了」 (BL-915, option A); nothing left is the usual toast.
          if (answer && answer.retained && answer.retained.length)
            outcome = {
              index: row ? [...row.parentNode!.children].indexOf(row) : 0,
              name: plugin.name,
              retained: answer.retained,
              kept: payload.keep_data === true,
              fresh: true,
            };
          else toast(done, undo);
          await refresh();
        } catch (failure) {
          if (name !== "uninstall") {
            node.disabled = false;
            node.removeAttribute("aria-busy");
            fail(
              name === "enable" && Object.hasOwn(START_REFUSAL, (failure as UiRequestFailure)?.code)
                ? new Error(readText(START_REFUSAL[(failure as UiRequestFailure).code]))
                : failure,
            );
            return;
          }
          // An uninstall that stopped part way is said and retried in its own row; anything else is the page's error.
          broken = { install_id: plugin.install_id, failure, fresh: true };
          const refreshed = await refresh();
          if (refreshed === undefined) return;
          if (
            broken?.install_id === plugin.install_id &&
            !refreshed?.some((item) => item.install_id === plugin.install_id && item.pending_keep_data !== undefined)
          ) {
            broken = null;
            fail(failure);
          }
        }
      });
      into.append(node);
    };
    const name = plugin.name,
      target = plugin.uninstall_target;
    // An uninstall whose clean-up did not finish (BL-915) is said in place and only retried, with the choice it was made with.
    if (plugin.pending_keep_data !== undefined) {
      const said = broken && broken.install_id === plugin.install_id ? broken : null,
        alert = notice("danger", readText("workbench.settings-plugins.uninstall-didn-t-finish"), "alert"),
        actions = el("div", "mw-alert__actions");
      const reason = el("p");
      const fallback = readText(plugin.pending_keep_data
        ? "workbench.settings-plugins.last-uninstall-keeping-data-did-not-finish"
        : "workbench.settings-plugins.last-uninstall-deleting-data-did-not-finish");
      if (said) molisWorkRequest.show(reason, said.failure, fallback);
      else reason.textContent = fallback;
      alert.append(reason, actions);
      step(
        readText("workbench.settings-plugins.retry-uninstall"),
        plugin.pending_keep_data ? "mw-btn--primary" : "mw-btn--danger",
        "uninstall",
        { keep_data: plugin.pending_keep_data, target },
        readText("workbench.settings-plugins.uninstalled"),
        undefined,
        undefined,
        actions,
      );
      // Just failed here: bring it into view and put the retry under the person's hand, once.
      if (said && broken?.fresh) {
        broken.fresh = false;
        requestAnimationFrame(() => {
          alert.scrollIntoView({ block: "nearest" });
          (actions.firstChild as HTMLElement | null)?.focus({ preventScroll: true });
        });
      }
      return alert;
    }
    const { install_id, installation_generation, manifest_digest } = plugin;
    const enablePayload = {
      expected_installation: { scope: "project", install_id, installation_generation, manifest_digest },
    };
    if (plugin.state === "running")
      step(
        readText("workbench.settings-plugins.deactivate"),
        "mw-btn--secondary",
        "disable",
        {},
        readText("workbench.settings-plugins.switched-off"),
        undefined,
        undefined,
        box,
        async () => {
          try {
            await act("enable", { plugin_id: plugin.plugin_id, ...enablePayload });
            toast(readText("workbench.settings-plugins.enabled"));
            await refresh();
          } catch (failure) {
            fail(failure);
          }
        },
      );
    else if (plugin.state === "disabled") {
      step(
        readText("workbench.settings-plugins.enable"),
        "mw-btn--secondary",
        "enable",
        enablePayload,
        readText("workbench.settings-plugins.enabled"),
        undefined,
        undefined,
        box,
        async () => {
          try {
            await act("disable", { plugin_id: plugin.plugin_id });
            toast(readText("workbench.settings-plugins.switched-off"));
            await refresh();
          } catch (failure) {
            fail(failure);
          }
        },
      );
    }
    step(
      readText("workbench.settings-plugins.uninstall-keep-data"),
      "mw-btn--ghost",
      "uninstall",
      { keep_data: true, target },
      readText("workbench.settings-plugins.uninstalled"),
    );
    step(
      readText("workbench.settings-plugins.uninstall-delete-data"),
      "mw-btn--danger",
      "uninstall",
      { keep_data: false, target },
      readText("workbench.settings-plugins.uninstalled"),
      readText("workbench.settings-plugins.uninstall-plugin"),
      readText("workbench.settings-plugins.plugin-uninstalled-its-data-deleted-cannot-be-undone", { plugin: name }),
    );
    return box;
  };
  const installed = (plugin: Plugin, act?: typeof homeApi) => {
    const box = el("details", "settings-advanced plugin-trust-item"),
      summary = el("summary"),
      copy = el("span", "setting-copy");
    const compact = serviceOnly(plugin),
      status = el("span", compact ? "settings-muted" : "");
    const state = serviceStatus(plugin);
    // An installed row says only its state: where it came from makes no difference once it is installed (129-6 ⑤a, user 2026-12-18).
    status.append(
      pluginWord(
        el("span"),
        STATE[plugin.state] ? STATE[plugin.state] : state ? SERVICE_STATE[state] : "common.text.unavailable",
      ),
    );
    if (compact) {
      copy.classList.add("plugin-trust-service");
      const mark = el("span", "settings-connector-mark");
      mark.setAttribute("aria-hidden", "true");
      if (plugin.mark_uri) {
        const image = el("img");
        image.alt = "";
        image.src = plugin.mark_uri;
        mark.append(image);
      } else {
        const { symbol, letters } = connectorMark(plugin.service_id || plugin.name, plugin.ui_kind);
        if (symbol) {
          mark.dataset.on = "light";
          mark.append($<HTMLTemplateElement>(symbol).content.cloneNode(true));
        } else {
          mark.classList.add("settings-connector-mark--fallback");
          mark.textContent = letters;
        }
      }
      copy.append(mark);
    }
    copy.append(el("strong", "", plugin.name));
    if (!compact) copy.append(status);
    else if (state) copy.append(pluginWord(el("span"), SERVICE_STATE[state]));
    if (!act) copy.dataset.projectPlugin = plugin.plugin_id;
    copy.id = "plugin-trust-description-" + (act === homeApi ? "home-" : "project-") + plugin.install_id;
    summary.setAttribute("aria-label", readText("workbench.settings-plugins.plugin-details", { plugin: plugin.name }));
    summary.setAttribute("aria-describedby", copy.id);
    summary.append(copy);
    const mark = $<HTMLTemplateElement>("chevron");
    if (mark) summary.append(mark.content.cloneNode(true));
    if (plugin.install_id === focusedInstall) {
      box.open = true;
      requestAnimationFrame(() => box.scrollIntoView({ block: "nearest" }));
    }
    const body = el("div", "plugin-trust-body");
    if (compact) body.append(status);
    const pending = plugin.pending_keep_data !== undefined;
    if (pending) box.open = Boolean(broken && broken.install_id === plugin.install_id);
    else if (plugin.recovery_error)
      body.append(
        el(
          "span",
          "settings-form-error",
          readText("workbench.settings-plugins.could-not-start-error", {
            error: readText(
              plugin.recovery_error === "plugin.package_missing"
                ? "workbench.unavailable-plugin-stage.package-damaged"
                : plugin.recovery_error === "plugin.package_withdrawn"
                  ? "workbench.plugin-package.error.withdrawn"
                : Object.hasOwn(START_REFUSAL, plugin.recovery_error)
                  ? START_REFUSAL[plugin.recovery_error]
                  : "workbench.settings-plugins.retry-start",
            ),
          }),
        ),
      );
    if (plugin.manifest_available)
      body.append(permissions(plugin.permissions), artifactReads(plugin.artifact_reads), jobs(plugin.jobs));
    else if (!pending)
      body.append(
        el(
          "span",
          "settings-muted",
          readText("workbench.settings-plugins.permissions-plugin-was-installed-cannot-be-read"),
        ),
      );
    body.append(consents(plugin, plugin.consents));
    if (
      !pending &&
      act !== homeApi &&
      plugin.manifest_available &&
      (plugin.state === "crashed" || plugin.state === "quarantined")
    ) {
      const quarantined = plugin.state === "quarantined";
      const retry = button(
        readText(
          quarantined
            ? "workbench.unavailable-plugin-stage.release-quarantine-restart"
            : "workbench.home-plugin-page.retry-startup",
        ),
        "mw-btn--secondary",
      );
      retry.addEventListener("click", async () => {
        error.hidden = true;
        retry.disabled = true;
        retry.setAttribute("aria-busy", "true");
        try {
          await molisWorkRequest(
            projectApi +
              "/plugins/" +
              encodeURIComponent(plugin.plugin_id) +
              (quarantined ? "/release-quarantine" : "/restart"),
            { body: {} },
          );
        } catch (failure) {
          fail(failure);
        }
        await readList("list");
        retry.disabled = false;
        retry.removeAttribute("aria-busy");
      });
      body.append(retry);
    }
    // Every installed plugin, preinstalled or not, is switched off, on and taken off in the partition it is installed in (batch 109-3, 129-6 ⑤a);
    // the Home list has no such step.
    if (plugin.uninstall_target && act !== homeApi) body.append(controls(plugin));
    box.append(summary, body);
    const item = el("li");
    if (compact && act === homeApi) item.dataset.homeService = plugin.plugin_id;
    item.append(box);
    return item;
  };
  let outcome: Outcome | null = null,
    broken: { install_id: string; failure: unknown; fresh: boolean } | null = null;
  // The result of an uninstall in place of its row: what was left, each with why, and that the rest is gone; 「知道了」 puts it away.
  const result = (shown: Outcome) => {
    const item = el("li", "plugin-trust-result"),
      list = el("ul", "plugin-trust-kept"),
      actions = el("div", "mw-alert__actions"),
      done = button(readText("workbench.assistant-notice.dismiss"), "mw-btn--secondary");
    const alert = notice(
      shown.retained.some((kept) => kept.reason !== "other_holder") ? "warning" : "info",
      readText("workbench.settings-plugins.plugin-uninstalled-count-left-place", {
        plugin: shown.name,
        count: shown.retained.length,
      }),
      "status",
    );
    for (const kept of shown.retained) {
      const row = el("li"),
        mark = root.querySelector<HTMLTemplateElement>('[data-plugin-trust-kind="' + kept.kind + '"]');
      if (mark) row.append(mark.content.cloneNode(true));
      row.append(
        el("strong", "", KEPT[kept.kind] + (kept.label ? " · " + kept.label : "")),
        el("span", "", WHY[kept.reason]),
      );
      list.append(row);
    }
    // Put away, the focus goes to the row now in its place (or the one before it, or the list), not to the page: a keyboard user carries on from there.
    done.addEventListener("click", () => {
      const was = shown;
      outcome = null;
      void readList("list")
        .then((refreshed) => {
          if (refreshed === undefined) return;
          const target = $("list"),
            rows = [...target.children],
            next = (rows[was.index] ?? rows[was.index - 1])?.querySelector("summary");
          if (next) next.focus();
          else {
            target.tabIndex = -1;
            target.focus();
          }
        })
        .catch(fail);
    });
    // Taken off in a project with its data kept (user decision 2026-11-28), the rest stays there for the same plugin; otherwise the rest is gone.
    actions.append(done);
    alert.append(
      list,
      el(
        "p",
        "settings-muted",
        readText(
          shown.kept
            ? "workbench.settings-plugins.everything-else-kept"
            : "workbench.settings-plugins.everything-else-deleted",
        ),
      ),
      actions,
    );
    item.tabIndex = -1;
    item.append(alert);
    const target = $("list"),
      empty = target.children.length === 1 && target.firstElementChild!.classList.contains("settings-muted");
    if (empty) target.replaceChildren(item);
    else target.insertBefore(item, target.children[shown.index] || null);
    if (shown.fresh) {
      shown.fresh = false;
      item.focus();
    }
  };
  // Late answers update the note and service visibility in place so the other list keeps its focus and open rows.
  let homeIds: Set<string> | null = null;
  const syncPersonal = () => {
    const copies = $("list").querySelectorAll<HTMLElement>("[data-project-plugin]");
    const group = $("home").querySelector<HTMLElement>("[data-service-group]")!;
    if (group) {
      const projectIds = new Set([...copies].map((copy) => copy.dataset.projectPlugin));
      let count = 0;
      for (const item of group.querySelectorAll<HTMLElement>("[data-home-service]")) {
        item.hidden = projectIds.has(item.dataset.homeService);
        if (!item.hidden) count++;
      }
      group.querySelector<HTMLElement>(".plugin-trust-count")!.textContent = String(count);
      group.hidden = !count;
    }
    $("unknown").hidden = homeIds !== null || !copies.length;
    for (const copy of copies) {
      const note = copy.querySelector<HTMLElement>("[data-personal-copy]")!;
      if (!homeIds?.has(copy.dataset.projectPlugin!)) note?.remove();
      else if (!note) {
        const hint = el(
          "span",
          "settings-muted",
          readText("workbench.settings-plugins.also-personal-space-project-s-content-here"),
        );
        hint.dataset.personalCopy = "";
        copy.append(hint);
      }
    }
  };
  // A superseded read returns undefined. A failed one returns null, distinct from a confirmed empty list.
  const loading = { list: 0, home: 0 };
  const readList = async (name: "list" | "home", added?: string): Promise<Plugin[] | null | undefined> => {
    const target = $(name),
      home = name === "home",
      revision = ++loading[name];
    target.setAttribute("aria-busy", "true");
    if (home) {
      homeIds = null;
      syncPersonal();
    }
    let plugins = null;
    try {
      const data = await (home ? homeApi("list") : api<PluginList>("/overview"));
      if (revision !== loading[name]) return;
      plugins = data.plugins;
      if (!home) showRestorable(data.restorable);
      let installedRow: HTMLElement | undefined;
      draw(
        target,
        readText(
          home
            ? "workbench.settings-plugins.no-plugins-personal-space"
            : "workbench.settings-plugins.no-plugins-installed-project",
        ),
        plugins,
        (plugin) => {
          const row = installed(plugin, home ? homeApi : undefined);
          if (plugin.plugin_id === added) installedRow = row;
          return row;
        },
      );
      if (installedRow) window.molisCraft?.land(installedRow);
      if (home) homeIds = new Set(plugins.filter((plugin) => !serviceOnly(plugin)).map((plugin) => plugin.plugin_id));
    } catch (failure) {
      if (revision !== loading[name]) return;
      if (!home) showRestorable();
      const item = el("li"),
        message = el("p", "settings-form-error"),
        retry = button(readText("common.control.retry"), "mw-btn--secondary");
      message.setAttribute("role", "alert");
      molisWorkRequest.show(message, failure);
      retry.dataset.pluginTrustRetry = name;
      retry.addEventListener("click", () => {
        target.replaceChildren(el("li", "settings-muted", readText("workbench.settings-plugins.loading")));
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        void readList(name);
      });
      item.append(message, retry);
      target.replaceChildren(item);
    }
    target.removeAttribute("aria-busy");
    syncPersonal();
    if (!home && outcome) result(outcome);
    if (document.activeElement === target)
      target.querySelector<HTMLElement>("summary, [data-plugin-trust-retry]")?.focus({ preventScroll: true });
    return plugins;
  };
  const showRestorable = restoreChoices(page, readList);
  const load = (added?: Preview) => {
    void readList("home", added?.runtime_scope === "home" ? added.preview.plugin_id : undefined);
    void readList("list", added?.runtime_scope === "project" ? added.preview.plugin_id : undefined);
  };
  bindInstall(page, load);
}
