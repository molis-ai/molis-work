import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { INSTALL_REVIEW_STYLES } from "../../../styles/install-details.js";
import { dataOut } from "../../data-out.js";
import type {
  PluginPendingDefaultSource,
  PluginUninstallResult,
  PluginRetainedItem,
} from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { UNREADABLE_PACKAGE } from "../../../unreadable-package.js";
import { closedPermissions, unagreedPermissions } from "../../closed-permissions.js";
import { connectorMarkFallback as connectorMark } from "./connector-mark.js";
import { retainedWords } from "./retained.js";
import { bindInstall } from "./install.js";
import { askDelete } from "./uninstall.js";
import { changeIt, putBack, usedBy, versionBefore } from "./version.js";
import { pluginPage, restoreChoices, type Plugin, type PluginList, type Preview } from "./page.js";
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
const PLUGIN_STATE: Record<string, string> = {
  installed: "workbench.settings-plugins.installed",
  running: "workbench.settings-plugins.running",
  disabled: "workbench.settings-plugins.switched-off",
  uninstalled: "workbench.settings-plugins.uninstalled",
};
const CONSENT_KIND = {
  default_wiring: "workbench.settings-plugins.default-wiring",
  default_group: "workbench.settings-plugins.default-input-group",
  local_directory: "workbench.settings-plugins.local-folders",
};
const SYSTEM_SOURCES: Record<string, string> = { "system.materials": "workbench.settings-plugins.sys-materials" };
const SERVICE_STATE = {
  failed: "workbench.unavailable-plugin-stage.failed-start",
  disabled: "workbench.settings-plugins.switched-off",
};
const START_REFUSAL: Record<string, string> = {
  "plugin.integration_declaration_conflict": "workbench.settings-plugins.integration-id-taken",
  "plugin.declaration_invalid": "workbench.settings-plugins.invalid-declaration",
  "plugin.capability_missing": "workbench.plugin-runtime.error.dependency-unavailable",
};
const formatPluginDay = (iso: string) => (iso ? globalThis.format.date(String(iso), "date") : "");
const isServiceOnly = (plugin: Plugin) => plugin.manifest_available && plugin.has_views === false;
const serviceStatusOf = (plugin: Plugin) =>
  plugin.recovery_error || plugin.state === "crashed" || plugin.state === "quarantined"
    ? "failed"
    : plugin.state === "disabled"
      ? "disabled"
      : null;

/** In a project, a plugin the person is only trying in their own space: it is off there, and back by itself once they keep it. */
const waitsForKeep = (ctx: PluginTrustCtx, plugin: Plugin) => plugin.trial !== undefined && ctx.root.dataset.project !== PERSONAL_SPACE_PROJECT_ID;

interface PluginTrustCtx {
  root: HTMLElement;
  focusedInstall: string | null;
  page: ReturnType<typeof pluginPage>;
  keptWords: ReturnType<typeof retainedWords>;
  outcome: Outcome | null;
  broken: { install_id: string; failure: unknown; fresh: boolean } | null;
  homeIds: Set<string> | null;
  loading: { list: number; home: number };
  showRestorable: ReturnType<typeof restoreChoices>;
  readList(name: "list" | "home", added?: string): Promise<Plugin[] | null | undefined>;
  load(added?: Preview): void;
}

function drawPluginList(ctx: PluginTrustCtx, target: HTMLElement, empty: string, plugins: Plugin[], render: (item: Plugin) => HTMLElement) {
  const { $, el } = ctx.page;
  const readText = globalThis.t.text;
  const rows = [], services = [];
  for (const plugin of plugins) {
    if (isServiceOnly(plugin)) services.push(plugin);
    else rows.push(render(plugin));
  }
  if (services.length) {
    const item = el("li"), group = el("details", "settings-advanced"), summary = el("summary");
    item.dataset.serviceGroup = "";
    services.sort((a, b) => Number(!!serviceStatusOf(b)) - Number(!!serviceStatusOf(a)) || a.name.localeCompare(b.name, document.documentElement.lang));
    const label = el("span");
    label.append(el("strong", "", readText("workbench.settings-plugins.services-and-actions")), " ", el("span", "plugin-trust-count", services.length));
    summary.append(label);
    const mark = $<HTMLTemplateElement>("chevron");
    if (mark) summary.append(mark.content.cloneNode(true));
    const list = el("ul", "plugin-trust-list");
    list.append(...services.map(render));
    group.open = Boolean(target.querySelector("details[open] > .plugin-trust-list") || list.querySelector("details[open]"));
    group.append(summary, list);
    item.append(group);
    rows.push(item);
  }
  target.replaceChildren(...(rows.length ? rows : [el("li", "settings-muted", empty)]));
}

// An installed plugin's default that now reads the platform's materials is the person's to agree to; the Host never does it on an upgrade (BSH-06).
function buildConsentsGroup(ctx: PluginTrustCtx, plugin: Plugin, agreements: Plugin["consents"]) {
  const { button, error, fail, toast, group, row } = ctx.page;
  const readText = globalThis.t.text;
  const pendingRows = (plugin.pending_defaults || []).map((wait: PluginPendingDefaultSource) => {
    const what = {
      plugin: plugin.name,
      port: wait.port,
      source: SYSTEM_SOURCES[wait.source_plugin_id] ? readText(SYSTEM_SOURCES[wait.source_plugin_id]) : wait.source_name,
      source_port: wait.source_port,
    };
    const item = row(readText("workbench.settings-plugins.pending-wiring", what), readText("workbench.settings-plugins.not-agreed"));
    const agree = button(readText("workbench.settings-plugins.agree-source"), "mw-btn--secondary");
    agree.dataset.pendingDefault = wait.port;
    agree.addEventListener("click", async () => {
      error.hidden = true; agree.disabled = true;
      try {
        await molisWorkRequest("/api/settings/plugin-consents/grant-default-source", {
          body: { plugin_id: plugin.plugin_id, port: wait.port, target: plugin.uninstall_target },
        });
        toast(readText("workbench.settings-plugins.source-agreed"));
        ctx.load();
      } catch (failure) { agree.disabled = false; fail(failure); }
    });
    item.append(agree);
    return item;
  });
  const consentRows = agreements.map((consent) => {
    const item = row(
      readText(CONSENT_KIND[consent.kind] ? CONSENT_KIND[consent.kind] : "common.text.unavailable") + " · " + consent.subject,
      consent.revoked_at
        ? readText("workbench.settings-plugins.revoked-date", { date: formatPluginDay(consent.revoked_at) })
        : readText(consent.granted_by === "user" ? "workbench.settings-plugins.agreed" : "workbench.settings-plugins.agreed-molis-work-plugin-ships") + " · " + formatPluginDay(consent.granted_at),
    );
    if (!consent.revoked_at) {
      const revoke = button(readText("workbench.settings-plugins.revoke-agreement"), "mw-btn--ghost");
      revoke.addEventListener("click", async () => {
        error.hidden = true; revoke.disabled = true;
        try {
          await molisWorkRequest("/api/settings/plugin-consents/revoke", { body: { consent_id: consent.consent_id } });
          toast(readText("workbench.settings-plugins.agreement-revoked"));
          ctx.load();
        } catch (failure) { revoke.disabled = false; fail(failure); }
      });
      item.append(revoke);
    }
    return item;
  });
  return group(readText("workbench.settings-plugins.agreements-gave"), readText("workbench.settings-plugins.no-agreements"), pendingRows.concat(consentRows));
}

function addPluginControlStep(
  ctx: PluginTrustCtx,
  plugin: Plugin,
  refresh: () => Promise<Plugin[] | null | undefined>,
  text: string,
  variant: string,
  name: string,
  payload: { keep_data?: boolean; target?: Plugin["uninstall_target"]; expected_installation?: object },
  done: string,
  into: HTMLElement,
  undo?: () => Promise<void>,
  may?: () => boolean,
) {
  const { button, error, fail, toast, api } = ctx.page;
  const readText = globalThis.t.text;
  const node = button(text, variant);
  node.addEventListener("click", async () => {
    if (may && !may()) return;
    error.hidden = true; node.disabled = true; node.setAttribute("aria-busy", "true");
    const row = node.closest("[data-plugin-trust-list] > li");
    try {
      const answer = await api<PluginUninstallResult>("/installed/" + name, { plugin_id: plugin.plugin_id, ...payload });
      ctx.broken = null;
      if (answer && answer.retained && answer.retained.length)
        ctx.outcome = { index: row ? [...row.parentNode!.children].indexOf(row) : 0, name: plugin.name, retained: answer.retained, kept: payload.keep_data === true, fresh: true };
      else toast(done, undo);
      await refresh();
    } catch (failure) {
      if (name !== "uninstall") {
        node.disabled = false; node.removeAttribute("aria-busy");
        fail(name === "enable" && (failure as UiRequestFailure)?.code !== "plugin.integration_declaration_conflict" && Object.hasOwn(START_REFUSAL, (failure as UiRequestFailure)?.code) ? new Error(readText(START_REFUSAL[(failure as UiRequestFailure).code])) : failure);
        return;
      }
      ctx.broken = { install_id: plugin.install_id, failure, fresh: true };
      const refreshed = await refresh();
      if (refreshed === undefined) return;
      if (ctx.broken?.install_id === plugin.install_id && !refreshed?.some((item) => item.install_id === plugin.install_id && item.pending_keep_data !== undefined)) {
        ctx.broken = null; fail(failure);
      }
    }
  });
  into.append(node);
  return node;
}

/** An installed package is switched off and on and taken off here (BL-623): on and off in the partition it is installed in, off for good in every one (`spread`: how many those are). */
function buildPluginControls(ctx: PluginTrustCtx, plugin: Plugin, route: (path: string) => string, out: HTMLElement | undefined): { box: HTMLElement; spread?(places: number): void } {
  const { el, fail, toast, api, notice } = ctx.page;
  const readText = globalThis.t.text;
  const act = (name: string, payload: object) => api<PluginUninstallResult>("/installed/" + name, payload);
  const refresh = () => {
    if (ctx.root.dataset.project === PERSONAL_SPACE_PROJECT_ID) void ctx.readList("home");
    return ctx.readList("list");
  };
  const box = el("div", "plugin-trust-actions");
  const target = plugin.uninstall_target;
  if (plugin.pending_keep_data !== undefined) {
    const said = ctx.broken && ctx.broken.install_id === plugin.install_id ? ctx.broken : null;
    const alert = notice("danger", readText("workbench.settings-plugins.uninstall-didn-t-finish"), "alert");
    const actions = el("div", "mw-alert__actions"), reason = el("p");
    const fallback = readText(
      plugin.pending_keep_data
        ? "workbench.settings-plugins.last-uninstall-keeping-data-did-not-finish"
        : "workbench.settings-plugins.last-uninstall-deleting-data-did-not-finish",
    );
    if (said) molisWorkRequest.show(reason, said.failure, fallback);
    else reason.textContent = fallback;
    alert.append(reason, actions);
    addPluginControlStep(
      ctx,
      plugin,
      refresh,
      readText("workbench.settings-plugins.retry-uninstall"),
      plugin.pending_keep_data ? "mw-btn--primary" : "mw-btn--danger",
      "uninstall",
      { keep_data: plugin.pending_keep_data, target },
      readText("workbench.settings-plugins.uninstalled"),
      actions,
    );
    if (said && ctx.broken?.fresh) {
      ctx.broken.fresh = false;
      requestAnimationFrame(() => { alert.scrollIntoView({ block: "nearest" }); (actions.firstChild as HTMLElement | null)?.focus({ preventScroll: true }); });
    }
    return { box: alert };
  }
  const { install_id, installation_generation, manifest_digest } = plugin;
  const enablePayload = { expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } };
  if (plugin.state === "running") {
    addPluginControlStep(ctx, plugin, refresh, readText("workbench.settings-plugins.deactivate"), "mw-btn--secondary", "disable", {}, readText("workbench.settings-plugins.switched-off"), box, async () => {
      try { await act("enable", { plugin_id: plugin.plugin_id, ...enablePayload }); toast(readText("workbench.settings-plugins.enabled")); await refresh(); } catch (failure) { fail(failure); }
    });
  } else if (plugin.state === "disabled" && !waitsForKeep(ctx, plugin)) {
    addPluginControlStep(ctx, plugin, refresh, readText("workbench.settings-plugins.enable"), "mw-btn--secondary", "enable", enablePayload, readText("workbench.settings-plugins.enabled"), box, async () => {
      try { await act("disable", { plugin_id: plugin.plugin_id }); toast(readText("workbench.settings-plugins.switched-off")); await refresh(); } catch (failure) { fail(failure); }
    });
  }
  const keep = addPluginControlStep(ctx, plugin, refresh, readText("workbench.settings-plugins.uninstall-keep-data"), "mw-btn--ghost", "uninstall", { keep_data: true, target }, readText("workbench.settings-plugins.uninstalled"), box);
  const drop = ctx.page.button(readText("workbench.settings-plugins.uninstall-delete-data"), "mw-btn--danger");
  drop.addEventListener("click", () => {
    const asks: HTMLElement = askDelete(ctx.page, plugin, {
      route, out,
      go: (into, may) => addPluginControlStep(ctx, plugin, refresh, readText("workbench.settings-plugins.uninstall-delete-data"), "mw-btn--danger", "uninstall", { keep_data: false, target }, readText("workbench.settings-plugins.uninstalled"), into, undefined, may),
      leave: () => { asks.replaceWith(...(out ? [out] : []), box); drop.focus(); },
    });
    box.replaceWith(asks);
    asks.querySelector<HTMLElement>("strong")!.focus();
  });
  box.append(drop);
  return { box, spread: (count) => {
    if (count < 2) return;
    keep.textContent = readText("workbench.settings-plugins.uninstall-keep-data-places", { count });
    drop.textContent = readText("workbench.settings-plugins.uninstall-delete-data-places", { count });
  } };
}

function buildInstalledPluginRow(ctx: PluginTrustCtx, installed: Plugin, act?: typeof ctx.page.homeApi) {
  const { projectApi, $, el, button, error, fail, homeApi, permissions, jobs, artifactReads } = ctx.page;
  const readText = globalThis.t.text;
  const plugin = installed.manifest_available ? installed : {
    ...installed, name: installed.puts_back?.name ?? readText("workbench.settings-plugins.name-unavailable", { id: installed.plugin_id }),
  };
  const box = el("details", "settings-advanced plugin-trust-item"), summary = el("summary"), copy = el("span", "setting-copy");
  const compact = isServiceOnly(plugin), status = el("span", compact ? "settings-muted" : ""), state = serviceStatusOf(plugin);
  const waits = act !== homeApi && waitsForKeep(ctx, plugin) ? "workbench.plugin-trial.off-here" : undefined;
  status.append(pluginWord(el("span"), waits ?? PLUGIN_STATE[plugin.state] ?? (state ? SERVICE_STATE[state] : "common.text.unavailable")));
  if (compact) {
    copy.classList.add("plugin-trust-service");
    const mark = el("span", "settings-connector-mark");
    mark.setAttribute("aria-hidden", "true");
    if (plugin.mark_uri) { const image = el("img"); image.alt = ""; image.src = plugin.mark_uri; mark.append(image); }
    else {
      const { symbol, letters } = connectorMark(plugin.service_id || plugin.name, plugin.ui_kind);
      if (symbol) { mark.dataset.on = "light"; mark.append($<HTMLTemplateElement>(symbol).content.cloneNode(true)); }
      else { mark.classList.add("settings-connector-mark--fallback"); mark.textContent = letters; }
    }
    copy.append(mark);
  }
  copy.append(el("strong", "", plugin.name));
  if (!compact) copy.append(status);
  else if (state) copy.append(pluginWord(el("span"), waits ?? SERVICE_STATE[state]));
  if (!act) copy.dataset.projectPlugin = plugin.plugin_id;
  copy.id = "plugin-trust-description-" + (act === homeApi ? "home-" : "project-") + plugin.install_id;
  summary.setAttribute("aria-label", readText("workbench.settings-plugins.plugin-details", { plugin: plugin.name }));
  summary.setAttribute("aria-describedby", copy.id);
  summary.append(copy);
  const mark = $<HTMLTemplateElement>("chevron");
  if (mark) summary.append(mark.content.cloneNode(true));
  if (ctx.focusedInstall === plugin.install_id || ctx.focusedInstall === plugin.plugin_id) { box.open = true; requestAnimationFrame(() => { box.scrollIntoView({ block: "nearest" }); if (!act && ctx.loading.list > 1 && document.activeElement === document.body) summary.focus({ preventScroll: true }); }); }
  const body = el("div", "plugin-trust-body");
  if (compact) body.append(status);
  const pending = plugin.pending_keep_data !== undefined;
  const host: Parameters<typeof closedPermissions>[1] = {
    // The plugins of the personal space are listed from every project; what is off for them is that space's.
    route: act === homeApi ? (path) => "/projects/" + encodeURIComponent(PERSONAL_SPACE_PROJECT_ID) + path : (path) => projectApi.replace(/\/api$/, "") + path,
    changed: () => { ctx.focusedInstall = plugin.install_id; return Promise.all([ctx.readList("list"), ctx.readList("home")]); },
  };
  const off = pending ? null : closedPermissions(plugin, host), waiting = pending ? null : unagreedPermissions(plugin, host);
  if (waiting) {
    copy.append(el("span", "settings-muted", readText("workbench.plugin-update.unagreed-title", { count: plugin.unagreed_permissions!.length })));
    body.append(waiting);
  }
  if (off) {
    copy.append(el("span", "settings-muted", readText("workbench.closed-permissions.title", { count: plugin.closed_permissions!.length })));
    body.append(off);
  }
  if (pending) box.open = Boolean(ctx.broken && ctx.broken.install_id === plugin.install_id);
  else if (plugin.recovery_error) {
    const errorKey =
      plugin.recovery_error === "plugin.package_withdrawn"
        ? "workbench.plugin-package.error.withdrawn"
        : Object.hasOwn(START_REFUSAL, plugin.recovery_error)
          ? START_REFUSAL[plugin.recovery_error]
          : plugin.unreadable ? UNREADABLE_PACKAGE[plugin.unreadable] : "workbench.settings-plugins.retry-start";
    body.append(
      el(
        "span",
        "settings-form-error",
        readText("workbench.settings-plugins.could-not-start-error", { error: plugin.recovery_holder
          ? globalThis.t.text("workbench.settings-plugins.integration-id-taken-by", { plugin: plugin.recovery_holder }) : readText(errorKey) }),
      ),
    );
  }
  if (plugin.puts_back && plugin.uninstall_target && !pending && act !== homeApi) body.append(putBack(ctx.page, plugin, host.changed));
  if (plugin.manifest_available) body.append(permissions(plugin.permissions, plugin.closed_permissions, "workbench.closed-permissions.off"), artifactReads(plugin.artifact_reads), jobs(plugin.jobs));
  else if (!pending) body.append(el("span", "settings-muted", readText("workbench.settings-plugins.permissions-plugin-was-installed-cannot-be-read")));
  body.append(buildConsentsGroup(ctx, plugin, plugin.consents));
  if (!pending && act !== homeApi && plugin.manifest_available && (plugin.state === "crashed" || plugin.state === "quarantined")) {
    const quarantined = plugin.state === "quarantined";
    const retry = button(readText(quarantined ? "workbench.unavailable-plugin-stage.release-quarantine-restart" : "workbench.home-plugin-page.retry-startup"), "mw-btn--secondary");
    retry.addEventListener("click", async () => {
      error.hidden = true; retry.disabled = true; retry.setAttribute("aria-busy", "true");
      try { await molisWorkRequest(projectApi + "/plugins/" + encodeURIComponent(plugin.plugin_id) + (quarantined ? "/release-quarantine" : "/restart"), { body: {} }); }
      catch (failure) { fail(failure); }
      await ctx.readList("list"); retry.disabled = false; retry.removeAttribute("aria-busy");
    });
    body.append(retry);
  }
  if (plugin.uninstall_target && act !== homeApi) {
    // One that may keep nothing has nothing to take out; of one that cannot be read nobody knows.
    const out = !pending && (!plugin.manifest_available || plugin.permissions.some(({ permission }) => permission === "storage:private")) ? dataOut({ route: host.route, plugin_id: plugin.plugin_id }) : undefined;
    const controls = buildPluginControls(ctx, plugin, host.route, out);
    if (!pending) {
      // Of a package that cannot be read nobody can say what came along from the one before.
      const before = plugin.manifest_available ? versionBefore(ctx.page, plugin, host) : null, change = changeIt(ctx.page, plugin);
      if (change) { const own = el("div", "plugin-trust-actions"); own.append(change); body.prepend(own); }
      if (before) body.append(before);
      body.append(usedBy(ctx.page, plugin, count => controls.spread?.(count)));
      // What is under way there stays in sight; what came of it is there for them to close.
      if (out?.querySelector(".data-out__busy, .data-out__ask")) box.open = true;
      if (out) body.append(out);
    }
    body.append(controls.box);
  }
  box.append(summary, body);
  const item = el("li");
  if (compact && act === homeApi) item.dataset.homeService = plugin.plugin_id;
  item.append(box);
  return item;
}

// The result of an uninstall in place of its row: what was left, each with why, and that the rest is gone; 「知道了」 puts it away.
function renderUninstallResult(ctx: PluginTrustCtx, shown: Outcome) {
  const { $, el, button, fail, notice } = ctx.page;
  const { kinds: KEPT, reasons: WHY } = ctx.keptWords;
  const readText = globalThis.t.text;
  const item = el("li", "plugin-trust-result"), list = el("ul", "plugin-trust-kept"), actions = el("div", "mw-alert__actions");
  const done = button(readText("workbench.assistant-notice.dismiss"), "mw-btn--secondary");
  const alert = notice(
    shown.retained.some((kept) => kept.reason !== "other_holder") ? "warning" : "info",
    readText("workbench.settings-plugins.plugin-uninstalled-count-left-place", {
      plugin: shown.name,
      count: shown.retained.length,
    }),
    "status",
  );
  for (const kept of shown.retained) {
    const row = el("li"), mark = ctx.root.querySelector<HTMLTemplateElement>('[data-plugin-trust-kind="' + kept.kind + '"]');
    if (mark) row.append(mark.content.cloneNode(true));
    row.append(el("strong", "", KEPT[kept.kind] + (kept.label ? " · " + kept.label : "")), el("span", "", WHY[kept.reason]));
    list.append(row);
  }
  done.addEventListener("click", () => {
    ctx.outcome = null;
    void ctx.readList("list").then((refreshed) => {
      if (refreshed === undefined) return;
      const target = $("list"), rows = [...target.children], next = (rows[shown.index] ?? rows[shown.index - 1])?.querySelector("summary");
      if (next) next.focus();
      else { target.tabIndex = -1; target.focus(); }
    }).catch(fail);
  });
  actions.append(done);
  alert.append(list, el("p", "settings-muted", readText(shown.kept ? "workbench.settings-plugins.everything-else-kept" : "workbench.settings-plugins.everything-else-deleted")), actions);
  item.tabIndex = -1; item.append(alert);
  const target = $("list"), empty = target.children.length === 1 && target.firstElementChild!.classList.contains("settings-muted");
  if (empty) target.replaceChildren(item);
  else target.insertBefore(item, target.children[shown.index] || null);
  if (shown.fresh) { shown.fresh = false; item.focus(); }
}

function syncPersonalCopies(ctx: PluginTrustCtx) {
  const { $, el } = ctx.page;
  const copies = $("list").querySelectorAll<HTMLElement>("[data-project-plugin]");
  const group = $("home").querySelector<HTMLElement>("[data-service-group]");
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
  $("unknown").hidden = ctx.homeIds !== null || !copies.length;
  for (const copy of copies) {
    const note = copy.querySelector<HTMLElement>("[data-personal-copy]");
    if (!ctx.homeIds?.has(copy.dataset.projectPlugin!)) note?.remove();
    else if (!note) {
      const hint = el("span", "settings-muted", globalThis.t.text("workbench.settings-plugins.also-personal-space-project-s-content-here"));
      hint.dataset.personalCopy = "";
      copy.append(hint);
    }
  }
}

export function mount(root: HTMLElement) {
  if (!root || root.dataset.pluginTrustBound === "1") return;
  if (!document.querySelector("style[data-install-review]")) {
    const style = document.createElement("style");
    style.dataset.installReview = "";
    style.textContent = INSTALL_REVIEW_STYLES;
    document.head.append(style);
  }
  root.dataset.pluginTrustBound = "1";
  const readText = globalThis.t.text;
  const page = pluginPage(root);
  const ctx: PluginTrustCtx = {
    root,
    // One installation, or the plugin by itself where whoever links here knows no installation.
    focusedInstall: new URLSearchParams(location.search).get("installation") ?? new URLSearchParams(location.search).get("plugin"),
    page,
    keptWords: retainedWords(readText),
    outcome: null,
    broken: null,
    homeIds: null,
    loading: { list: 0, home: 0 },
    showRestorable: () => {},
    async readList(name, added) {
      const { $, el, button, api, homeApi } = page;
      const target = $(name), home = name === "home", revision = ++ctx.loading[name];
      target.setAttribute("aria-busy", "true");
      if (home) { ctx.homeIds = null; syncPersonalCopies(ctx); }
      let plugins = null;
      try {
        const data = await (home ? homeApi("list") : api<PluginList>("/overview"));
        if (revision !== ctx.loading[name]) return;
        plugins = data.plugins;
        if (!home) ctx.showRestorable(data.restorable, data.kept);
        let installedRow: HTMLElement | undefined;
        drawPluginList(ctx, target, readText(home ? "workbench.settings-plugins.no-plugins-personal-space" : "workbench.settings-plugins.no-plugins-installed-project"), plugins, (plugin) => {
          const row = buildInstalledPluginRow(ctx, plugin, home ? homeApi : undefined);
          if (plugin.plugin_id === added) {
            installedRow = row;
            // Just put back with something the person had turned off: say which, right here.
            if (plugin.closed_permissions?.length) row.querySelector("details")!.open = true;
          }
          return row;
        });
        if (installedRow) window.molisCraft?.land(installedRow);
        if (home) ctx.homeIds = new Set(plugins.filter((plugin) => !isServiceOnly(plugin)).map((plugin) => plugin.plugin_id));
      } catch (failure) {
        if (revision !== ctx.loading[name]) return;
        if (!home) ctx.showRestorable();
        const item = el("li"), message = el("p", "settings-form-error"), retry = button(readText("common.control.retry"), "mw-btn--secondary");
        message.setAttribute("role", "alert"); molisWorkRequest.show(message, failure);
        retry.dataset.pluginTrustRetry = name;
        retry.addEventListener("click", () => {
          target.replaceChildren(el("li", "settings-muted", readText("workbench.settings-plugins.loading")));
          target.tabIndex = -1;
          target.focus({ preventScroll: true });
          void ctx.readList(name);
        });
        item.append(message, retry); target.replaceChildren(item);
      }
      target.removeAttribute("aria-busy");
      syncPersonalCopies(ctx);
      if (!home && ctx.outcome) renderUninstallResult(ctx, ctx.outcome);
      if (document.activeElement === target) target.querySelector<HTMLElement>("summary, [data-plugin-trust-retry]")?.focus({ preventScroll: true });
      return plugins;
    },
    load(added) {
      void ctx.readList("home", added?.runtime_scope === "home" ? added.preview.plugin_id : undefined);
      void ctx.readList("list", added?.runtime_scope === "project" ? added.preview.plugin_id : undefined);
    },
  };
  ctx.showRestorable = restoreChoices(page, ctx.readList);
  bindInstall(page, ctx.load);
}
