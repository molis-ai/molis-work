import { retainedWords } from "./browser/settings/plugins/retained.js";
import type { PluginRetainedKind } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { t as uiText, icon, renderButton, renderSettingsSection, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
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
