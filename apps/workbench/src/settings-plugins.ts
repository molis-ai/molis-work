import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRetainedKind, PluginRetainedReason } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { t as uiText, icon, renderButton, renderSettingsSection, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { connectorMarkFallback } from "./service-connection-parts.js";
import { PERMISSION_WORDS_SOURCE } from "./permission-words.js";
/**
 * 插件 in a project's settings (ac-trust T7, specs/archive/repository-anti-corruption/slices/ac-trust-install.md): what is installed in the project
 * with where each came from, what it asked for and why (each permission by the platform's plain name, permission-words.ts), what it keeps doing in the
 * background and the agreements the person gave it; installing a package (preview, then confirm; changed content under the same UUID replaces
 * it) and switching a plugin off and on or taking it off (BL-623); taking an agreement back. What it shows and installs goes through
 * `/projects/<id>/api/plugin-trust/*`, which invokes the shared `plugins.*` actions as the person; an agreement is taken back through the
 * Host's one settings door for it, `/api/settings/plugin-consents/revoke` (S-77), never through a route of the plugin page's own.
 * Installing is the one consent for every permission a plugin declares (install means grant, user decision 2026-11-28): the page lists what each
 * plugin holds, and the way not to use one is switching the plugin off or taking it off. The plugins that run as the Home's own instance, shared
 * by every project, are listed below the project's with the same rows, read through the Host settings door for them,
 * `/api/settings/plugin-permissions/list` (BL-700, S-94). A package is installed in a partition (batch 109-3) and is switched off, on and
 * taken off at that partition's door.
 */
/** The mark each kind of thing an uninstall left behind is shown with (BL-915); the page draws them from these templates. */
export const PLUGIN_RETAINED_ICONS = { owner_files: "folder", network_credential: "key", declared_rule: "tune", image_slot: "sparkles" } as const satisfies Record<PluginRetainedKind, PluginIconName>;

/** What each kind of thing an uninstall left behind is called, and why it was left (BL-915): typed over the contract's unions so a new kind or reason
 * cannot ship without its words; the page program reads these maps. */
function retainedWords(readText: (key: string) => string) {
  const kinds = {
    owner_files: readText("workbench.settings-plugins.files-saved"),
    network_credential: readText("workbench.settings-plugins.network-credentials-used"),
    declared_rule: readText("workbench.settings-plugins.judgment-rules-brought"),
    image_slot: readText("workbench.settings-plugins.image-slots-bound"),
  } as const satisfies Record<PluginRetainedKind, string>;
  const reasons = {
    ownership_unverified: readText("workbench.settings-plugins.couldn-t-confirm-plugin-s-so-left"),
    other_holder: readText("workbench.settings-plugins.same-plugin-elsewhere-another-project-personal-space"),
    inventory_unavailable: readText("workbench.settings-plugins.some-data-couldn-t-read-check-whether"),
  } as const satisfies Record<PluginRetainedReason, string>;
  return { kinds, reasons };
}
export const { kinds: PLUGIN_RETAINED_WORDS, reasons: PLUGIN_RETAINED_REASON_WORDS } = retainedWords(key => key);

export function renderPluginTrustSettings({ projectId, chevron, kinds }: { readText(text: string): string; projectId: string; chevron: string; kinds: Readonly<Record<string, string>> }): string {
  // One part of the page: its title outside, one card under it. The install card's one step sits at its title's end.
  const section = (name: string, title: string, body: string, action?: string) =>
    renderSettingsSection({ title: uiText.text(title), id: `plugin-trust-${name}-title`, className: "settings-section", body, action });
  const list = (name: string) => `<ul class="plugin-trust-list" data-plugin-trust-${name}><li class="settings-muted">${uiText("workbench.settings-plugins.loading")}</li></ul>`;
  return `<section class="settings-document plugin-trust-settings" aria-labelledby="plugin-trust-title" data-plugin-trust-settings data-project="${projectId}">
    <header class="settings-page-heading"><h1 id="plugin-trust-title">${uiText("workbench.settings-plugins.plugin")}</h1>
      <p>${uiText("workbench.settings-plugins.plugins-installed-project-where-from-what-they")}</p></header>
    <p class="settings-form-error" data-plugin-trust-error role="alert" hidden></p>
    ${section("install", "workbench.settings-plugins.install-plugin-package", `<p class="mw-settings-section__note">${uiText("workbench.settings-plugins.choose-plugin-package-see-what-it-can-do-first")}</p>
      <input type="file" accept=".json,application/json" hidden data-plugin-trust-pick>
      <div class="mw-settings-section__block plugin-trust-bundled" data-plugin-trust-bundled hidden></div>
      <div class="plugin-trust-preview" data-plugin-trust-preview hidden></div>`,
      renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.settings-plugins.choose-package"), attrs: { "data-plugin-trust-choose": true } }))}
    ${section("list", "workbench.settings-plugins.installed-plugins", `<p class="mw-settings-section__note" data-plugin-trust-unknown hidden>${uiText("workbench.settings-plugins.personal-space-unknown")}</p>${list("list")}`)}
    ${section("home", "workbench.settings-plugins.plugins-personal-space", `<p class="mw-settings-section__note">${uiText("workbench.settings-plugins.personal-space-scope")}</p>${list("home")}`)}
    <template data-plugin-trust-network>${icon("network")}</template>
    <template data-plugin-trust-sparkles>${icon("sparkles")}</template>
    <template data-plugin-trust-chevron>${chevron}</template>
    ${Object.entries(kinds).map(([kind, mark]) => `<template data-plugin-trust-kind="${kind}">${mark}</template>`).join("")}
  </section>`;
}

/**
 * The page's program: it draws the overview with textContent only (nothing a Manifest or a package says is ever parsed as markup), reads a
 * chosen package file, and sends the person's steps to the routes. A step that takes something back asks first in the catalog's alert
 * dialog. Bound to every 插件 page, also one the settings cover places later. Its lines are flush left: the page budget counts every byte
 * of the workbench program.
 */
export const PLUGIN_TRUST_SETTINGS_CLIENT_SCRIPT = String.raw`
(() => {
const pluginWord = (node, key) => { node.dataset.pluginWord = key; node.textContent = globalThis.t.text(key); return node; };
const bind = (root) => {
if (!root || root.dataset.pluginTrustBound === "1") return;
root.dataset.pluginTrustBound = "1";
const readText = globalThis.t.text;
const focusedInstall = new URLSearchParams(location.search).get("installation");
const projectApi = "/projects/" + encodeURIComponent(root.dataset.project || "") + "/api";
const base = projectApi + "/plugin-trust";
const $ = (name) => root.querySelector("[data-plugin-trust-" + name + "]");
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined && text !== null) node.textContent = text; return node; };
const button = (text, variant) => { const node = el("button", "mw-btn " + variant + " mw-btn--sm", text); node.type = "button"; return node; };
const STATE = { installed: "workbench.settings-plugins.installed", running: "workbench.settings-plugins.running", disabled: "workbench.settings-plugins.switched-off", uninstalled: "workbench.settings-plugins.uninstalled" };
const KIND = { default_wiring: "workbench.settings-plugins.default-wiring", default_group: "workbench.settings-plugins.default-input-group", local_directory: "workbench.settings-plugins.local-folders" };
const SYSTEM_SOURCES = { "system.materials": "workbench.settings-plugins.sys-materials" };
// What an uninstall that deleted data left in place, and why (BL-915): each owner's own kind and reason, never a path, an id or a credential.
const { kinds: KEPT, reasons: WHY } = (${retainedWords.toString()})(readText);
${PERMISSION_WORDS_SOURCE}
const day = (iso) => iso ? globalThis.format.date(String(iso), "date") : "";
const error = $("error");
const board = () => document.querySelector("[data-settings-toast], [data-toast]");
const showFailure = (failure, nothingInstalled = false) => { const shown = nothingInstalled && failure?.message ? new Error(readText("workbench.settings-plugins.nothing-was-installed-the-previous-installation-is-unchanged") + " " + failure.message) : failure; molisWorkRequest.show(error, shown); error.hidden = false; return shown; };
const fail = (failure, nothingInstalled) => { const shown = showFailure(failure, nothingInstalled), target = board(); if (target) molisWorkRequest.toast(target, shown, undefined, { ms: 5000 }); };
// A package the Host read and refused: nothing was kept or installed (SKP-08). Say so next to its problems.
const badPackage = (failure) => failure && (failure.code === "plugin.declaration_invalid" || failure.code === "plugin.package_invalid");
let toastTimer = 0;
const toast = (text, onUndo) => {
  const box = board(); if (!box) return;
  clearTimeout(toastTimer);
  box.replaceChildren(document.createTextNode(text));
  if (onUndo) {
    const undo = button(readText("common.control.undo"), "mw-btn--ghost");
    undo.dataset.pluginTrustUndo = "";
    undo.addEventListener("click", () => { clearTimeout(toastTimer); box.classList.remove("is-visible"); void onUndo(); });
    box.append(document.createTextNode(" "), undo);
  }
  box.classList.remove("is-error"); box.classList.add("is-visible");
  toastTimer = setTimeout(() => box.classList.remove("is-visible"), onUndo ? 6000 : 2600);
};
const api = (path, payload) => molisWorkRequest(base + path, { body: payload });
const homeApi = (name, payload = {}) => molisWorkRequest("/api/settings/plugin-permissions/" + name, { body: payload });
const ask = (title, body, confirmLabel) => globalThis.molisWorkPageConfirm({ title, body, confirmLabel, tone: "danger" });
const group = (title, empty, rows) => {
const box = el("div", "plugin-trust-group"); box.append(el("strong", "", title));
if (!rows.length) box.append(el("span", "settings-muted", empty)); else { const list = el("ul", "plugin-trust-rows"); list.append(...rows); box.append(list); }
return box;
};
const row = (head, ...notes) => { const item = el("li"); item.append(el("span", "", head)); notes.filter(Boolean).forEach((note) => item.append(el("span", "settings-muted", note))); return item; };
// What a plugin asked for, by the platform's name for it: the plugin's own reason, and what the platform itself says the permission is. A
// permission the platform does not name is the plugin's own, and its reason is shown as the plugin's words. Installing granted every one of them.
const permissionName = (permission) => permissionWords(PERMISSION_WORDS, permission).label(readText);
const permissions = (items) => group(readText("workbench.settings-plugins.what-asks"), readText("workbench.settings-plugins.asks-no-permissions"), items.map((item) => {
const words = permissionWords(PERMISSION_WORDS, item.permission), said = words.own && item.reason ? readText("workbench.permission-words.it-says", { said: item.reason }) : item.reason;
return row(words.label(readText), said, words.describe(readText, item.permission));
}));
const jobs = (items) => group(readText("workbench.settings-plugins.what-keeps-doing-background"), readText("workbench.settings-plugins.no-background-jobs"), items.map((item) =>
row(item.job_id, item.reason, item.permissions.length ? globalThis.t.text("workbench.settings-plugins.uses-permissions", { permissions: globalThis.listArg([...new Set(item.permissions.map(permissionName))]) }) : globalThis.t.text("workbench.settings-plugins.needs-no-extra-permission"))));
const connectorMark = ${connectorMarkFallback.toString()};
const serviceOnly = (plugin) => plugin.manifest_available && plugin.has_views === false;
const SERVICE_STATE = { failed: "workbench.unavailable-plugin-stage.failed-start", disabled: "workbench.settings-plugins.switched-off" };
const serviceStatus = (plugin) => plugin.recovery_error || plugin.state === "crashed" || plugin.state === "quarantined"
  ? "failed" : plugin.state === "disabled" ? "disabled" : null;
const draw = (target, empty, plugins, render) => {
const rows = [], services = [];
for (const plugin of plugins) {
if (serviceOnly(plugin)) services.push(plugin); else rows.push(render(plugin));
}
if (services.length) {
const item = el("li"), group = el("details", "settings-advanced"), summary = el("summary");
item.dataset.serviceGroup = "";
services.sort((a, b) => Number(!!serviceStatus(b)) - Number(!!serviceStatus(a)) || a.name.localeCompare(b.name, document.documentElement.lang));
const label = el("span");
label.append(el("strong", "", readText("workbench.settings-plugins.services-and-actions")), " ", el("span", "plugin-trust-count", services.length));
summary.append(label);
const mark = $("chevron"); if (mark) summary.append(mark.content.cloneNode(true));
const list = el("ul", "plugin-trust-list"); list.append(...services.map(render));
group.open = Boolean(target.querySelector("details[open] > .plugin-trust-list") || list.querySelector("details[open]"));
group.append(summary, list); item.append(group); rows.push(item);
}
target.replaceChildren(...(rows.length ? rows : [el("li", "settings-muted", empty)]));
};
// A bundled plugin's default that now reads the platform's materials is the person's to agree to; the Host never does it on an upgrade (BSH-06).
const pending = (plugin, wait) => {
const what = { plugin: plugin.name, port: wait.port, source: SYSTEM_SOURCES[wait.source_plugin_id] ? readText(SYSTEM_SOURCES[wait.source_plugin_id]) : wait.source_name, source_port: wait.source_port };
const item = row(readText("workbench.settings-plugins.pending-wiring", what), readText("workbench.settings-plugins.not-agreed"));
const agree = button(readText("workbench.settings-plugins.agree-source"), "mw-btn--secondary"); agree.dataset.pendingDefault = wait.port;
agree.addEventListener("click", async () => {
error.hidden = true; agree.disabled = true;
try { await molisWorkRequest("/api/settings/plugin-consents/grant-default-source", { body: { plugin_id: plugin.plugin_id, port: wait.port } }); toast(readText("workbench.settings-plugins.source-agreed")); load(); }
catch (failure) { agree.disabled = false; fail(failure); }
});
item.append(agree); return item;
};
const consents = (plugin, agreements) => group(readText("workbench.settings-plugins.agreements-gave"), readText("workbench.settings-plugins.no-agreements"), (plugin.pending_defaults || []).map((wait) => pending(plugin, wait)).concat(agreements.map((consent) => {
const item = row(readText(KIND[consent.kind] ? KIND[consent.kind] : "common.text.unavailable") + " · " + consent.subject,
consent.revoked_at ? readText("workbench.settings-plugins.revoked-date", { date: day(consent.revoked_at) }) : readText(consent.granted_by === "user" ? "workbench.settings-plugins.agreed" : "workbench.settings-plugins.agreed-molis-work-plugin-ships") + " · " + day(consent.granted_at));
if (!consent.revoked_at) {
const revoke = button(readText("workbench.settings-plugins.revoke-agreement"), "mw-btn--ghost");
revoke.addEventListener("click", async () => {
error.hidden = true; revoke.disabled = true;
try { await molisWorkRequest("/api/settings/plugin-consents/revoke", { body: { consent_id: consent.consent_id } }); toast(readText("workbench.settings-plugins.agreement-revoked")); load(); } catch (failure) { revoke.disabled = false; fail(failure); }
});
item.append(revoke);
}
return item;
})));
// An installed package is switched off and on and taken off here (BL-623), in the partition it is installed in.
const START_REFUSAL = { "plugin.integration_declaration_conflict": "workbench.settings-plugins.integration-id-taken",
  "plugin.declaration_invalid": "workbench.settings-plugins.invalid-declaration" };
const controls = (plugin) => {
const act = (name, payload) => api("/installed/" + name, payload);
// The personal partition's installations also appear in the Home list. Invalidate both reads without waiting on Home.
const refresh = () => {
if (root.dataset.project === ${JSON.stringify(PERSONAL_SPACE_PROJECT_ID)}) void readList("home");
return readList("list");
};
const box = el("div", "plugin-trust-actions");
const step = (text, variant, name, payload, done, title, detail, into = box, undo) => {
const node = button(text, variant);
node.addEventListener("click", async () => {
if (title && !await ask(title, detail, text)) return;
error.hidden = true; node.disabled = true; node.setAttribute("aria-busy", "true");
const row = node.closest("[data-plugin-trust-list] > li");
try {
const answer = await act(name, { plugin_id: plugin.plugin_id, ...payload });
broken = null;
// What an uninstall left stays where its row was until 「知道了」 (BL-915, option A); nothing left is the usual toast.
if (answer && answer.retained && answer.retained.length) outcome = { index: row ? [...row.parentNode.children].indexOf(row) : 0, name: plugin.name, retained: answer.retained, kept: payload.keep_data === true, fresh: true };
else toast(done, undo);
await refresh();
} catch (failure) {
if (name !== "uninstall") {
node.disabled = false; node.removeAttribute("aria-busy");
fail(name === "enable" && Object.hasOwn(START_REFUSAL, failure?.code) ? new Error(readText(START_REFUSAL[failure.code])) : failure); return;
}
// An uninstall that stopped part way is said and retried in its own row; anything else is the page's error.
broken = { install_id: plugin.install_id, message: failure && failure.message, fresh: true };
const refreshed = await refresh();
if (refreshed === undefined) return;
if (broken?.install_id === plugin.install_id && !refreshed?.some((item) => item.install_id === plugin.install_id && item.pending_keep_data !== undefined)) { broken = null; fail(failure); }
}
});
into.append(node);
};
const name = plugin.name, target = plugin.uninstall_target;
// An uninstall whose clean-up did not finish (BL-915) is said in place and only retried, with the choice it was made with.
if (plugin.pending_keep_data !== undefined) {
const said = broken && broken.install_id === plugin.install_id ? broken.message : "", alert = notice("danger", readText("workbench.settings-plugins.uninstall-didn-t-finish"), "alert"), actions = el("div", "mw-alert__actions");
alert.append(el("p", "", said ? said : readText(plugin.pending_keep_data ? "workbench.settings-plugins.last-uninstall-keeping-data-did-not-finish" : "workbench.settings-plugins.last-uninstall-deleting-data-did-not-finish")), actions);
step(readText("workbench.settings-plugins.retry-uninstall"), "mw-btn--primary", "uninstall", { keep_data: plugin.pending_keep_data, target }, readText("workbench.settings-plugins.uninstalled"), undefined, undefined, actions);
// Just failed here: bring it into view and put the retry under the person's hand, once.
if (said && broken.fresh) { broken.fresh = false; requestAnimationFrame(() => { alert.scrollIntoView({ block: "nearest" }); actions.firstChild?.focus({ preventScroll: true }); }); }
return alert;
}
const { install_id, installation_generation, manifest_digest } = plugin;
const enablePayload = { expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } };
if (plugin.state === "running") step(readText("workbench.settings-plugins.deactivate"), "mw-btn--secondary", "disable", {}, readText("workbench.settings-plugins.switched-off"), undefined, undefined, box, async () => {
  try { await act("enable", { plugin_id: plugin.plugin_id, ...enablePayload }); toast(readText("workbench.settings-plugins.enabled")); await refresh(); } catch (failure) { fail(failure); }
});
else if (plugin.state === "disabled") {
  step(readText("workbench.settings-plugins.enable"), "mw-btn--secondary", "enable", enablePayload, readText("workbench.settings-plugins.enabled"), undefined, undefined, box, async () => {
    try { await act("disable", { plugin_id: plugin.plugin_id }); toast(readText("workbench.settings-plugins.switched-off")); await refresh(); } catch (failure) { fail(failure); }
  });
}
step(readText("workbench.settings-plugins.uninstall-keep-data"), "mw-btn--ghost", "uninstall", { keep_data: true, target }, readText("workbench.settings-plugins.uninstalled"));
step(readText("workbench.settings-plugins.uninstall-delete-data"), "mw-btn--ghost", "uninstall", { keep_data: false, target }, readText("workbench.settings-plugins.uninstalled"), readText("workbench.settings-plugins.uninstall-plugin"), readText("workbench.settings-plugins.plugin-uninstalled-its-data-deleted-cannot-be-undone", { plugin: name }));
return box;
};
const artifactReads = (types) => types?.length ? el("p", "settings-muted", readText("workbench.package-install-card.artifact-reads", {
  types: globalThis.listArg(types.map(type => type.artifact_type_id + " @" + type.schema_version)),
})) : document.createDocumentFragment();
const installed = (plugin, act) => {
const box = el("details", "settings-advanced plugin-trust-item"), summary = el("summary"), copy = el("span", "setting-copy");
const compact = serviceOnly(plugin), status = el("span", compact ? "settings-muted" : "");
const state = serviceStatus(plugin);
status.append(pluginWord(el("span"), plugin.uninstall_target ? "workbench.package-install-card.installed-from-package" : "workbench.package-install-card.ships-with-molis-work"), " · ");
status.append(pluginWord(el("span"), STATE[plugin.state] ? STATE[plugin.state] : state ? SERVICE_STATE[state] : "common.text.unavailable"));
if (compact) {
copy.classList.add("plugin-trust-service");
const mark = el("span", "settings-connector-mark");
mark.setAttribute("aria-hidden", "true");
if (plugin.mark_uri) {
const image = el("img"); image.alt = ""; image.src = plugin.mark_uri; mark.append(image);
} else {
const { symbol, letters } = connectorMark(plugin.service_id || plugin.name, plugin.ui_kind);
if (symbol) { mark.dataset.on = "light"; mark.append($(symbol).content.cloneNode(true)); }
else { mark.classList.add("settings-connector-mark--fallback"); mark.textContent = letters; }
}
copy.append(mark);
}
copy.append(el("strong", "", plugin.name));
if (!compact) copy.append(status); else if (state) copy.append(pluginWord(el("span"), SERVICE_STATE[state]));
if (!act) copy.dataset.projectPlugin = plugin.plugin_id;
copy.id = "plugin-trust-description-" + (act === homeApi ? "home-" : "project-") + plugin.install_id;
summary.setAttribute("aria-label", readText("workbench.settings-plugins.plugin-details", { plugin: plugin.name }));
summary.setAttribute("aria-describedby", copy.id);
summary.append(copy); const mark = $("chevron"); if (mark) summary.append(mark.content.cloneNode(true));
if (plugin.install_id === focusedInstall) { box.open = true; requestAnimationFrame(() => box.scrollIntoView({ block: "nearest" })); }
const body = el("div", "plugin-trust-body");
if (compact) body.append(status);
body.append(el("span", "settings-muted", plugin.plugin_id));
const pending = plugin.pending_keep_data !== undefined;
if (pending) box.open = Boolean(broken && broken.install_id === plugin.install_id);
else if (plugin.recovery_error) body.append(el("span", "settings-form-error", readText("workbench.settings-plugins.could-not-start-error", { error: readText(plugin.recovery_error === "plugin.package_missing" ? "workbench.unavailable-plugin-stage.package-damaged" : Object.hasOwn(START_REFUSAL, plugin.recovery_error) ? START_REFUSAL[plugin.recovery_error] : "workbench.settings-plugins.retry-start") })));
if (plugin.manifest_available) body.append(permissions(plugin.permissions), artifactReads(plugin.artifact_reads), jobs(plugin.jobs)); else if (!pending) body.append(el("span", "settings-muted", readText("workbench.settings-plugins.permissions-plugin-was-installed-cannot-be-read")));
body.append(consents(plugin, plugin.consents));
if (!pending && act !== homeApi && plugin.manifest_available && (plugin.state === "crashed" || plugin.state === "quarantined")) {
const quarantined = plugin.state === "quarantined";
const retry = button(readText(quarantined ? "workbench.unavailable-plugin-stage.release-quarantine-restart" : "workbench.home-plugin-page.retry-startup"), "mw-btn--secondary");
retry.addEventListener("click", async () => {
error.hidden = true; retry.disabled = true; retry.setAttribute("aria-busy", "true");
try { await molisWorkRequest(projectApi + "/plugins/" + encodeURIComponent(plugin.plugin_id) + (quarantined ? "/release-quarantine" : "/restart"), { body: {} }); }
catch (failure) { fail(failure); }
await readList("list");
retry.disabled = false; retry.removeAttribute("aria-busy");
});
body.append(retry);
}
// A sandboxed package is switched off, on and taken off in the partition it is installed in (batch 109-3); the Home's own plugins have no such step.
if (plugin.uninstall_target && act !== homeApi) body.append(controls(plugin)); box.append(summary, body);
const item = el("li");
if (compact && act === homeApi) item.dataset.homeService = plugin.plugin_id;
item.append(box); return item;
};
const notice = (tone, title, role) => { const box = el("div", "mw-alert mw-alert--" + tone + " mw-alert--rise"); box.dataset.slot = "alert"; box.setAttribute("role", role); box.append(el("strong", "", title)); return box; };
let outcome = null, broken = null;
// The result of an uninstall in place of its row: what was left, each with why, and that the rest is gone; 「知道了」 puts it away.
const result = () => {
const item = el("li", "plugin-trust-result"), list = el("ul", "plugin-trust-kept"), actions = el("div", "mw-alert__actions"), done = button(readText("workbench.assistant-notice.dismiss"), "mw-btn--secondary");
const alert = notice(outcome.retained.some((kept) => kept.reason !== "other_holder") ? "warning" : "info", readText("workbench.settings-plugins.plugin-uninstalled-count-left-place", { plugin: outcome.name, count: outcome.retained.length }), "status");
for (const kept of outcome.retained) {
const row = el("li"), mark = root.querySelector('[data-plugin-trust-kind="' + kept.kind + '"]');
if (mark) row.append(mark.content.cloneNode(true));
row.append(el("strong", "", KEPT[kept.kind] + (kept.label ? " · " + kept.label : "")), el("span", "", WHY[kept.reason])); list.append(row);
}
// Put away, the focus goes to the row now in its place (or the one before it, or the list), not to the page: a keyboard user carries on from there.
done.addEventListener("click", () => { const was = outcome; outcome = null; readList("list").then(refreshed => {
if (refreshed === undefined) return;
const target = $("list"), rows = [...target.children], next = (rows[was.index] ?? rows[was.index - 1])?.querySelector("summary");
if (next) next.focus(); else { target.tabIndex = -1; target.focus(); }
}).catch(fail); });
// Taken off in a project with its data kept (user decision 2026-11-28), the rest stays there for the same plugin; otherwise the rest is gone.
actions.append(done); alert.append(list, el("p", "settings-muted", readText(outcome.kept ? "workbench.settings-plugins.everything-else-kept" : "workbench.settings-plugins.everything-else-deleted")), actions); item.tabIndex = -1; item.append(alert);
const target = $("list"), empty = target.children.length === 1 && target.firstElementChild.classList.contains("settings-muted");
if (empty) target.replaceChildren(item); else target.insertBefore(item, target.children[outcome.index] || null);
if (outcome.fresh) { outcome.fresh = false; item.focus(); }
};
// Late answers update the note and service visibility in place so the other list keeps its focus and open rows.
let homeIds = null;
const syncPersonal = () => {
const copies = $("list").querySelectorAll("[data-project-plugin]");
const group = $("home").querySelector("[data-service-group]");
if (group) {
const projectIds = new Set([...copies].map(copy => copy.dataset.projectPlugin));
let count = 0;
for (const item of group.querySelectorAll("[data-home-service]")) {
item.hidden = projectIds.has(item.dataset.homeService);
if (!item.hidden) count++;
}
group.querySelector(".plugin-trust-count").textContent = count;
group.hidden = !count;
}
$("unknown").hidden = homeIds !== null || !copies.length;
for (const copy of copies) {
const note = copy.querySelector("[data-personal-copy]");
if (!homeIds?.has(copy.dataset.projectPlugin)) note?.remove();
else if (!note) {
const hint = el("span", "settings-muted", readText("workbench.settings-plugins.also-personal-space-project-s-content-here"));
hint.dataset.personalCopy = ""; copy.append(hint);
}
}
};
// A superseded read returns undefined. A failed one returns null, distinct from a confirmed empty list.
const loading = { list: 0, home: 0 };
const readList = async (name) => {
const target = $(name), home = name === "home", revision = ++loading[name];
target.setAttribute("aria-busy", "true");
if (home) { homeIds = null; syncPersonal(); }
let plugins = null;
try {
const data = await (home ? homeApi("list") : api("/overview"));
if (revision !== loading[name]) return;
plugins = data.plugins;
draw(target, readText(home ? "workbench.settings-plugins.no-plugins-personal-space" : "workbench.settings-plugins.no-plugins-installed-project"),
plugins, plugin => installed(plugin, home ? homeApi : undefined));
if (home) homeIds = new Set(plugins.filter(plugin => !serviceOnly(plugin)).map(plugin => plugin.plugin_id));
} catch (failure) {
if (revision !== loading[name]) return;
const item = el("li"), message = el("p", "settings-form-error"), retry = button(readText("common.control.retry"), "mw-btn--secondary");
message.setAttribute("role", "alert"); molisWorkRequest.show(message, failure);
retry.dataset.pluginTrustRetry = name;
retry.addEventListener("click", () => {
target.replaceChildren(el("li", "settings-muted", readText("workbench.settings-plugins.loading")));
target.tabIndex = -1; target.focus({ preventScroll: true }); void readList(name);
});
item.append(message, retry); target.replaceChildren(item);
}
target.removeAttribute("aria-busy");
syncPersonal();
if (!home && outcome) result();
if (document.activeElement === target) target.querySelector("summary, [data-plugin-trust-retry]")?.focus({ preventScroll: true });
return plugins;
};
const load = () => { void readList("list"); void readList("home"); };
const preview = $("preview");
const close = () => { preview.replaceChildren(); preview.hidden = true; $("choose").focus(); };
// Where the package came from is the platform's word: one of this release's own (the list above), or a package the person chose. The author a package names is only what it says, a plain second line, whatever the name.
const review = async (shown, { fromRelease = false, picked = true } = {}) => {
// The same bytes again (decision 70): nothing is asked. Installed in another space, it joins this one, and the person is told so.
if (shown.already_installed) {
const here = shown.already_installed_here;
if (picked || !here) await api("/install/confirm", { preview_id: shown.preview_id, consent: false });
close(); load(); toast(readText(here ? "workbench.settings-plugins.installed" : "workbench.settings-plugins.already-installed-join")); return;
}
const view = shown.preview, panel = el("div", "plugin-trust-review"); panel.style.overflowWrap = "anywhere";
const origin = readText(fromRelease ? "workbench.package-install-card.ships-with-molis-work" : "workbench.package-install-card.installed-from-package");
panel.append(el("h3", "", shown.name), el("span", "settings-muted", view.plugin_id + " · " + origin));
if (!fromRelease && shown.publisher.publisher_id) { const author = el("span", "settings-muted", readText("workbench.package-install-card.package-author", { author: shown.publisher.publisher_id })); panel.append(author); }
panel.append(el("p", "settings-muted", readText(shown.runtime_scope === "home" ? "workbench.settings-plugins.install-personal-space" : "workbench.settings-plugins.install-project")));
if (shown.runtime_scope === "home") { const warn = el("p", "mw-alert mw-alert--warning", readText("workbench.plugins.install.personal-space-scope-warning")); warn.dataset.personalSpaceWarning = ""; panel.append(warn); }
let inheritPredecessorCheckbox = null;
if (shown.predecessor) {
const predLabel = shown.predecessor.name || shown.predecessor.plugin_id;
const predNotice = el("p", "mw-alert mw-alert--info", readText("workbench.plugins.install.predecessor-read-notice", { name: predLabel }));
predNotice.dataset.predecessorNotice = shown.predecessor.plugin_id;
panel.append(predNotice);
if (shown.predecessor.can_inherit_grants) {
const label = el("label", "settings-checkbox"), input = el("input");
input.type = "checkbox"; input.dataset.inheritPredecessorGrants = "";
label.append(input, el("span", "", readText("workbench.settings-plugins.takes-over-agreements")));
inheritPredecessorCheckbox = input;
panel.append(label);
}
}
if (shown.replacing_author !== undefined) panel.append(el("p", "", readText("workbench.settings-plugins.author-change", { previous: shown.replacing_author, current: shown.publisher.publisher_id })));
if (shown.replacing) panel.append(el("p", "", readText("workbench.settings-plugins.replacement-access")), el("p", "settings-muted", readText("workbench.settings-plugins.uninstall-first")));
// Nothing of this UUID is installed, but an earlier uninstall left what this other content takes over.
else if (shown.takes_over_uninstalled) {
if (shown.takes_over_uninstalled.data_kept) panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-kept-data")));
if (shown.takes_over_uninstalled.agreements_kept) panel.append(el("p", "", readText("workbench.settings-plugins.takes-over-agreements")));
}
panel.append(permissions(view.permissions), artifactReads(view.artifact_reads), jobs(view.jobs));
// The package's own code reads and writes this computer's files or goes online by itself (Manifest local_access, spec §3.4): agreed with the rest, each kept as lasting.
if (shown.local_access) { const local = shown.local_access; panel.append(group(readText("workbench.settings-plugins.uses-this-computer"), "", [...(local.files ? [row(readText("workbench.settings-plugins.local-files"), local.reason)] : []), ...(local.network ? [row(readText("workbench.settings-plugins.local-network"), local.reason)] : [])])); }
globalThis.molisSkillUI?.preview(panel, shown.skills, shown.skill_scenes);
// The role instructions a code package brings (S-105, RAC-2640): each under the name 「Prompt 与 Character」 lists it by, with its opening and, in an upgrade, what changed.
if (shown.agent_prompts?.length) {
const CHANGE = { added: "workbench.settings-plugins.origin-new", body_changed: "workbench.settings-skills.body-changed", removed: "workbench.settings-skills.will-be-removed" };
panel.append(group(readText("workbench.settings-plugins.role-instructions"), "", shown.agent_prompts.map(prompt => { const item = row(prompt.title, prompt.excerpt, prompt.change ? readText(CHANGE[prompt.change]) : ""); item.dataset.agentPrompt = prompt.prompt_id; if (prompt.change) item.dataset.agentPromptChange = prompt.change; return item; })));
}
if (shown.requires?.length) panel.append(group(readText("workbench.settings-plugins.required-capabilities"), "", shown.requires.map(item => row(item.capability_id, item.reason, readText(item.satisfied ? "workbench.settings-agent-diagnostics.present" : "workbench.settings-plugins.not-available")))));
const accountAddresses = [...(shown.origins || []), ...(shown.auth_pins || []).map(pin =>
  ({ title: pin.title + " · " + pin.method, origins: pin.addresses, added: pin.added }))];
if (accountAddresses.length) {
const services = el("ul", "plugin-trust-services");
for (const service of accountAddresses) {
const item = el("li"), addresses = el("ul", "plugin-trust-origins"); item.append(el("span", "plugin-trust-service-name", service.title), addresses);
for (const origin of service.origins) { const line = el("li"); line.append(el("code", "", origin)); if (service.added?.includes(origin)) { const mark = el("span", "plugin-trust-origin-new", readText("workbench.settings-plugins.origin-new")); mark.dataset.originAdded = ""; line.append(mark); } addresses.append(line); }
services.append(item);
}
const box = el("div", "plugin-trust-group"); box.append(el("strong", "", readText("workbench.settings-plugins.addresses-reached-with-your-account")), services); panel.append(box);
}
const footer = el("div", "plugin-trust-actions"), cancel = button(readText("common.control.cancel"), "mw-btn--secondary"), install = button(readText("workbench.settings-plugins.agree-install"), "mw-btn--primary");
footer.style.flexWrap = "wrap"; install.style.maxWidth = "100%"; install.style.whiteSpace = "normal";
cancel.addEventListener("click", close);
install.addEventListener("click", async () => {
install.disabled = true; error.hidden = true;
const inheritPredecessor = Boolean(inheritPredecessorCheckbox?.checked);
try { await api("/install/confirm", { preview_id: shown.preview_id, consent: true, ...(inheritPredecessor ? { inherit_predecessor_grants: true } : {}) }); toast(readText("workbench.settings-plugins.installed")); load(); await globalThis.molisSkillUI.enable(preview, root.dataset.project, view.plugin_id, close); }
catch (failure) { close(); fail(failure, badPackage(failure)); }
});
footer.append(cancel, install); panel.append(footer);
preview.replaceChildren(panel); preview.hidden = false; panel.scrollIntoView?.({ block: "nearest" });
};
$("choose").addEventListener("click", () => $("pick").click());
$("pick").addEventListener("change", async (event) => {
const file = event.target.files && event.target.files[0];
event.target.value = ""; if (!file) return;
error.hidden = true; close();
try {
let bundle;
try { bundle = JSON.parse(await file.text()); } catch { throw new Error(readText("workbench.settings-plugins.file-not-plugin-package")); }
await review(await api("/install/preview", { bundle }));
} catch (failure) { showFailure(failure, badPackage(failure)); }
});
api("/bundled/list", {}).then(data => {
const box = $("bundled"); if (!data.plugins.length && !data.refused.length) return; box.hidden = false;
box.append(el("h3", "", readText("workbench.settings-plugins.included-with-this-release")));
for (const item of data.plugins) { const pick = button(item.name, "mw-btn--secondary");
pick.addEventListener("click", async () => { pick.disabled = true; try { await review(await api("/install/preview", { bundled: { plugin_id: item.plugin_id, package_digest: item.package_digest } }), { fromRelease: true }); } catch (cause) { fail(cause, badPackage(cause)); } finally { pick.disabled = false; } }); box.append(pick); }
for (const item of data.refused) box.append(el("p", "settings-form-error", item.file + " · " + item.message));
}).catch(fail);
load();
// A content package 「能力包」's import handed over (browser/kit/files.ts): it goes through this same install review, read once.
let handed = null; try { handed = sessionStorage.getItem("molis-work:kit-package"); sessionStorage.removeItem("molis-work:kit-package"); } catch { /* no storage here: nothing was handed */ }
if (handed) (async () => { try { await review(await api("/install/preview", { bundle: JSON.parse(handed) }), { picked: false }); } catch (failure) { fail(failure, badPackage(failure)); } })();
};
globalThis.molisWorkBindPluginTrustSettings = (container = document) => {
if (container.matches?.("[data-plugin-trust-settings]")) bind(container);
else container.querySelectorAll?.("[data-plugin-trust-settings]").forEach(bind);
};
document.addEventListener("molis-work:settings-embed", (event) => globalThis.molisWorkBindPluginTrustSettings(event.detail && event.detail.root));
const start = () => globalThis.molisWorkBindPluginTrustSettings(document);
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
`;
