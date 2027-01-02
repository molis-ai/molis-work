import { t as uiText, escapeHtml, renderSkeleton, renderButton, renderObjectRow, renderSelect, renderSettingRow, renderSettingsSection, renderSwitch, t, icon, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ConnectorSettingsCardView, ConnectorSettingsConnection, MolisWorkSettingsView } from "./settings-view.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { scriptJson } from "./plugin-directory.js";
import { renderPriceFields } from "./settings-models.js";
import { settingsPageTitle, settingsSectionPath, UPDATE_SETTINGS_PAGES } from "./platform-settings-registry.js";
import { retainedWords } from "./browser/settings/plugins/retained.js";
import type { PluginRetainedKind } from "@molis-ai/molis-work-contracts/platform/plugin-trust";

interface PluginSlotsPrimitives {
  escapeHtml(value: unknown): string;
  /** The service's mark, drawn as the connection rows above draw it. */
  mark(serviceId: string): string;
}

/**
 * 服务连接 › 插件用的账号 (BL-350): for each installation slot a plugin declares, which of the person's accounts it sends with. Choosing
 * saves at once (`connectors.plugin_slot.bind@1`, the person's own call); a service with no account offers the way to connect one.
 * Only the person's own connections of that service are offered: a project's MCP connection is not an account a plugin can use.
 */
export function renderPluginSlots(view: Pick<MolisWorkSettingsView, "plugin_slots" | "context_project">, cards: readonly ConnectorSettingsCardView[],
  connections: readonly ConnectorSettingsConnection[], p: PluginSlotsPrimitives): string {
  const { escapeHtml: e } = p, slots = view.plugin_slots ?? [];
  if (!slots.length) return "";
  const rows = slots.map(slot => {
    const card = cards.find(card => card.connector_id === slot.service_id);
    const service = card?.title ?? slot.service_id;
    const name = uiText.text("workbench.settings-plugin-slots.plugin-service", { plugin: slot.plugin_name, service });
    const accounts = connections.filter(connection => connection.service_id === slot.service_id && !connection.project_id
      && (connection.state !== "disconnected" || connection.connection_id === slot.connection_id));
    // A tenant's account saved before its site was pinned (BL-595) sends nothing until it is connected again: it says so, and only the
    // one already bound can stay chosen.
    const stale = (connection: ConnectorSettingsConnection) => connection.state !== "connected" || connection.enabled === false
      || Boolean(connection.confirmation) || slot.tenant && !connection.target_origin;
    const options = accounts.map(connection => {
      const chosen = connection.connection_id === slot.connection_id;
      const note = connection.enabled === false ? uiText.text("workbench.settings-connector-account.switched-off")
        : connection.state === "disconnected" ? uiText.text("workbench.settings-plugin-slots.disconnected")
        : connection.confirmation ? uiText.text("workbench.settings-connector-account.confirm-required")
        : stale(connection) ? uiText.text("workbench.settings-plugin-slots.needs-reconnecting") : "";
      return `<option value="${e(connection.connection_id)}"${chosen ? " selected" : stale(connection) ? " disabled" : ""}${stale(connection) ? " data-needs-reconnect" : ""}>${e(connection.display_name)}${connection.account_label ? ` · ${e(connection.account_label)}` : ""}${note ? ` · ${note}` : ""}</option>`;
    }).join("");
    const selected = accounts.find(connection => connection.connection_id === slot.connection_id);
    const available = accounts.some(connection => !stale(connection));
    const needsAccount = selected ? stale(selected) : !available;
    const none = uiText(slot.tenant ? "workbench.settings-plugin-slots.no-account-plugin-cannot-send-requests-service" : "workbench.settings-plugin-slots.no-account-requests-carry-no-credentials");
    const picker = selected || available ? renderSelect({
      optionsHtml: `<option value=""${slot.connection_id ? "" : " selected"}>${none}</option>${options}`,
      attrs: { "data-plugin-slot-account": true, "data-saved": slot.connection_id ?? "", "data-tenant": slot.tenant,
        "aria-label": uiText.text("workbench.settings-plugin-slots.account-used", { name }) },
    }) : "";
    const connectLabel = uiText.text("workbench.settings-plugin-slots.connect-service", { service });
    const manage = selected?.enabled === false || Boolean(selected?.confirmation) || (!selected && accounts.length > 0);
    const label = manage ? uiText("workbench.settings-plugin-slots.manage-account", { service })
      : selected ? uiText("workbench.settings-plugin-slots.reconnect-service", { service }) : e(connectLabel);
    const action = !needsAccount ? "" : !card || card.availability === "placeholder"
      ? `<span class="connection-unavailable">${uiText("workbench.settings-plugin-slots.unavailable")}</span>`
      : `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-connect-label="${e(connectLabel)}" data-connector-open="${e(slot.service_id)}">${label}</button>`;
    const target = { install_id: slot.install_id, plugin_id: slot.plugin_id, slot_id: slot.slot_id, service_id: slot.service_id };
    return `<div class="settings-plugin-slot" data-plugin-slot="${e(JSON.stringify(target))}">
      ${renderObjectRow({ name, mark: p.mark(slot.service_id), hint: slot.reason, action: picker + action })}
      <div class="settings-connection-result" role="status" data-plugin-slot-result hidden></div>
    </div>`;
  }).join("");
  const project = view.context_project;
  return renderSettingsSection({
    title: uiText.text("workbench.settings-plugin-slots.accounts-plugins-use"),
    lead: `<p class="connection-say connection-say--quiet">${uiText("workbench.settings-plugin-slots.which-account-plugin-uses-when-sends-requests-these")}</p>`,
    attrs: { "data-plugin-slots": "plugin-slots" + (project ? "?project=" + encodeURIComponent(project.project_id) : "") },
    body: rows + (project ? "" : `<p class="connection-say connection-say--quiet">${uiText("workbench.settings-plugin-slots.only-personal-plugins-listed-here-open-settings-project")}</p>`),
  });
}

/** 设置 › 最近删除: its program (`browser/settings/deleted/entry.ts`) asks for the list with the page. */
export function renderDeletedSettings(): string {
  return `<section class="settings-document" data-deleted-settings aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.recent-deletions.title")}</h1><p>${uiText("workbench.recent-deletions.lead")}</p></header>
    <p class="settings-form-error" role="alert" data-deleted-error hidden></p>
    <ul class="up-perm-card deleted-rows" data-deleted-rows aria-busy="true"></ul>
    <div class="mw-empty up-empty-dashed" data-deleted-empty hidden><strong class="mw-empty__title">${uiText("workbench.recent-deletions.empty")}</strong><p class="mw-empty__body">${uiText("workbench.recent-deletions.empty-body")}</p></div>
  </section>`;
}

/**
 * 设置 › 存储占用 (batch 111-3a). Nothing is measured to draw it: its program (`browser/settings/storage/entry.ts`), loaded with the page, asks for
 * the sizes when the page is on screen. It frees nothing itself and only says where that is done.
 */
export function renderStorageSettings(projectId: string | null): string {
  const pluginsHref = `/projects/${encodeURIComponent(projectId ?? PERSONAL_SPACE_PROJECT_ID)}/settings/plugins`;
  const by = (view: "space" | "plugin", label: string) => `<button type="button" aria-pressed="${view === "space"}" data-storage-by="${view}">${label}</button>`;
  return `<section class="settings-document storage-page" data-storage-settings aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-storage.title")}</h1></header>
    <div class="storage-head">
      <p role="status"><strong data-storage-total></strong><span class="settings-muted mw-loading" data-storage-measuring>${uiText("workbench.settings-storage.measuring")}</span></p>
      <div class="mw-toggle-group settings-segmented" data-view-switch role="group" aria-label="${uiText("workbench.settings-storage.view")}" data-storage-views hidden>${
        by("space", uiText("workbench.settings-storage.by-space"))}${by("plugin", uiText("workbench.settings-storage.by-plugin"))}</div>
    </div>
    <p class="settings-form-error" role="alert" data-storage-error hidden></p>
    <button type="button" class="mw-btn mw-btn--secondary" data-storage-measure data-storage-retry hidden>${uiText("common.control.retry")}</button>
    <ul class="storage-rows" data-storage-rows aria-busy="true">${["100%", "62%", "40%"].map(width => `<li class="storage-waiting" style="width:${width}">${renderSkeleton()}</li>`).join("")}</ul>
    <p class="storage-note">${uiText("workbench.settings-storage.what-counts")}</p>
    <p class="storage-note">${uiText("workbench.settings-storage.free-up")} <a href="${escapeHtml(pluginsHref)}">${uiText("workbench.settings-storage.uninstall-plugins")}</a> <a href="/settings/projects">${uiText("workbench.settings-storage.delete-projects")}</a></p>
  </section>`;
}

/**
 * 运行 (specs/proactive-assistant/resident-runtime-design.md §5): whether the desktop opens at login and whether Molis Work keeps running
 * with the window closed. Both are the desktop's own (the system's login items, `config/desktop.json`), read and changed through its native
 * commands, so the section stays hidden until the page program finds them (`molisWorkBindUpdateSettings`): a page fetched into the
 * settings area carries no desktop marker, and a browser has no such switches at all.
 */
function runningSection(): string {
  const toggle = (key: "launch_at_login" | "keep_running", title: string, description: string) => renderSettingRow({
    name: uiText.text(title), nameAttrs: { id: `running-${key}` }, hint: uiText.text(description), label: true,
    control: renderSwitch({ disabled: true, attrs: { "data-running-setting": key, "aria-labelledby": `running-${key}` } }),
  });
  return renderSettingsSection({
    title: uiText.text("workbench.settings-running.title"), className: "settings-section", attrs: { "data-running-switches": true, hidden: true },
    body: toggle("launch_at_login", "workbench.settings-running.launch-at-login", "workbench.settings-running.launch-at-login-hint")
      + toggle("keep_running", "workbench.settings-running.keep-running", "workbench.settings-running.keep-running-hint")
      + `<p class="settings-form-error" role="alert" data-running-error hidden></p>`
      + renderButton({ label: uiText.text("workbench.settings-running.read-again"), variant: "secondary", size: "sm", attrs: { "data-running-reread": true, hidden: true } }),
  });
}

/**
 * 设置 › 运行与更新 (运行 folded in by batch 113): the desktop's two running switches and the version in use. There is no way back to an
 * earlier version: the Home has no upgrade or rollback engine (zero migration, decision 70).
 */
export function renderUpdateSettings(view: MolisWorkSettingsView, href: (path: string) => string): string {
  const current = view.diagnostics.version ?? uiText.text("workbench.settings-update.unknown-version");
  const version = renderSettingsSection({ className: "settings-section", attrs: { "aria-label": uiText.text("workbench.settings-update.version") },
    body: renderSettingRow({ name: uiText.text("workbench.settings-update.current-version"), hint: "Molis Work", control: `<span class="setting-number">${escapeHtml(current)}</span>` }) });
  const open = uiText.text("common.control.open");
  const hints = { sync: uiText.text("workbench.settings-pages.sync"), storage: uiText.text("workbench.settings-pages.storage") };
  const links = UPDATE_SETTINGS_PAGES.map(({ id }) => {
    const name = settingsPageTitle(id);
    return renderSettingRow({ name, hint: hints[id], control: renderButton({
      label: open, variant: "secondary", size: "sm", href: href(settingsSectionPath(id)),
      attrs: { "aria-label": uiText.text("workbench.settings-update.open-page", { name }) },
    }) });
  });
  return `<section class="settings-document" aria-labelledby="settings-title" data-update-settings>
    <header class="settings-heading"><div class="settings-heading-title"><h1 id="settings-title" tabindex="-1">${uiText("workbench.settings-sections.running-and-updates")}</h1></div></header>
    <div hidden data-running-open>${renderButton({ label: uiText.text("workbench.settings-running.open"), variant: "secondary", size: "sm" })}<p class="settings-form-error" role="alert" hidden></p></div>
    ${runningSection()}${version}${renderSettingsSection({ body: links.join("") })}
  </section>`;
}

/** Settings loads the panel and its styles on demand. No counts or model settings go into the page. */
export function renderUsageSettings(view: Pick<MolisWorkSettingsView, "projects" | "usage_names">): string {
  const names = { ...view.usage_names, project: view.projects.map(row => [row.project_id, row.display_name]) };
  return `<section class="settings-document usage-page" data-usage-settings data-usage-names="${escapeHtml(scriptJson(names))}" aria-labelledby="usage-title">
    <header class="settings-heading">
      <h1 id="usage-title">${t("workbench.settings-usage.title")}</h1>
      <p>${t("workbench.settings-usage.local")}</p>
    </header>
    ${renderSettingsSection({ body: renderSettingRow({
      name: t.text("workbench.settings-usage.show"), nameAttrs: { id: "usage-toggle" },
      hint: t.text("workbench.settings-usage.excluded"),
      control: renderSwitch({ disabled: true, attrs: { "data-usage-enabled": "", "aria-labelledby": "usage-toggle" } }),
    }) })}
    <div data-usage-body><p class="mw-loading" role="status">${t("workbench.settings-usage.loading")}</p></div>
    <dialog class="mw-dialog usage-editor" data-slot="dialog" aria-labelledby="usage-model">
      <form data-usage-form>
        <h2 id="usage-model"></h2>
        <p class="settings-muted">${t("workbench.model-price.per-million")}</p>
        ${renderPriceFields()}
        <p class="settings-muted">${t("workbench.model-price.explain")}</p>
        <div role="alert" data-usage-price-error></div>
        <footer><button type="button" class="mw-btn mw-btn--ghost" data-usage-cancel>${t("common.control.cancel")}</button>
        <button type="submit" class="mw-btn mw-btn--primary">${t("common.control.save")}</button></footer>
      </form>
    </dialog>
  </section>`;
}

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
export const PLUGIN_RETAINED_ICONS = { owner_files: "folder", network_credential: "key", declared_rule: "tune" } as const satisfies Record<PluginRetainedKind, PluginIconName>;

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
    <div data-plugin-trust-restore hidden>${section("restore", "workbench.settings-plugins.restorable", list("choices"))}</div>
    ${section("list", "workbench.settings-plugins.installed-plugins", `<p class="mw-settings-section__note" data-plugin-trust-unknown hidden>${uiText("workbench.settings-plugins.personal-space-unknown")}</p>${list("list")}`)}
    ${section("home", "workbench.settings-plugins.plugins-personal-space", `<p class="mw-settings-section__note">${uiText("workbench.settings-plugins.personal-space-scope")}</p>${list("home")}`)}
    <template data-plugin-trust-network>${icon("network")}</template>
    <template data-plugin-trust-sparkles>${icon("sparkles")}</template>
    <template data-plugin-trust-chevron>${chevron}</template>
    ${Object.entries(kinds).map(([kind, mark]) => `<template data-plugin-trust-kind="${kind}">${mark}</template>`).join("")}
  </section>`;
}
