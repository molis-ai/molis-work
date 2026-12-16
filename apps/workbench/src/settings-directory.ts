import { WORKBENCH_LANGUAGES } from "./platform-languages.js";
import { t as uiText, renderDirectoryPanel, renderDirectoryRow, renderReturnBar, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderAppearanceSettingsDocument, type AppearanceSettingsModel } from "./settings-appearance.js";
import { withSettingsHelp } from "./settings-help-topics.js";
import { createProjectSettingsFolds, type ProjectSettingsFoldProject } from "./project-settings-folds.js";
import { groupedGlobalSettingsSections } from "./settings-sections.js";
import type { DynamicPluginSettingsNavItem } from "./settings-view.js";
import { PLATFORM_PROJECT_SETTINGS_REGISTRY, projectSettingsLabel } from "./platform-settings-registry.js";

export interface SettingsDirectoryPrimitives {
  readText(text: string): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
  htmlLang(): string;
  projectDeletionLabels?(projectId: string): readonly string[];
}

function localeSwitchHref(locale: import("./i18n.js").WebLocalePreference, nextPath: string): string {
  return `/locale?lang=${locale}&next=${encodeURIComponent(nextPath)}`;
}

/**
 * The rows the 你 circle's menu carries above the account's own (browser/account-menu.ts puts them there): 通知 with how many want
 * a hand, 记忆, 能力 and 设置.
 */
export function renderPersonalMenuItems(primitives: SettingsDirectoryPrimitives, appearance = false): string {
  const { icon } = primitives;
  const row = (tag: "a" | "button", glyph: PluginIconName, label: string, attrs: string, after = "") =>
    `<${tag}${tag === "button" ? ' type="button"' : ""} class="mw-menu__item" ${attrs}>${icon(glyph)}<span>${label}</span>${after}</${tag}>`;
  return row("button", "bell", uiText("workbench.account-bar.notices"), "data-bar-notices", `<b class="mw-account-count" data-bar-notices-count hidden></b>`)
    + row("a", "note", uiText("workbench.bar.memory"), `href="/settings/memory"`)
    + row("a", "sparkles", uiText("workbench.kit.title"), `href="__SYSTEM_CAPABILITIES__" data-capabilities-open`)
    + row("button", "settings", uiText("workbench.account-bar.settings"), `data-plugin-id="settings" data-directory-open="settings"`)
    + (appearance ? row("button", "undo", uiText("workbench.settings-directory.restore-built-appearance"), "data-appearance-restore") : "");
}

export function renderSettingsNav(
  primitives: SettingsDirectoryPrimitives,
  groups: readonly { group: string; sections: readonly { id: string; label: string; icon: PluginIconName; addressQuery?: string; addressHash?: string; generation?: string; digest?: string }[] }[],
  preset: string,
  label: string,
  pluginId: string,
  formOwners?: ReadonlyMap<string, string>,
): string {
  const { escapeHtml } = primitives;
  // Group labels only when there is more than one group (project settings are one short list).
  const labelled = groups.length > 1;
  return renderDirectoryPanel({
    pluginId,
    listLabel: uiText.text(label),
    listRole: "none",
    listClassName: "settings-directory-nav",
    listAttrs: { "data-settings-directory-nav": true },
    body: groups.map(({ group, sections }) => `${labelled ? `<p class="settings-directory-group" aria-hidden="true">${escapeHtml(group)}</p>` : ""}${sections.map((section) => renderDirectoryRow({
      title: section.label,
      icon: section.icon,
      density: "compact",
      current: section.id === preset,
      attrs: { "data-settings-section": section.id,
        ...(formOwners?.has(section.id) ? { "data-settings-form-owner": formOwners.get(section.id) } : {}),
        ...(section.addressQuery ? { "data-settings-address-query": section.addressQuery } : {}),
        ...(section.addressHash ? { "data-settings-address-hash": section.addressHash } : {}),
        ...(section.generation ? { "data-settings-generation": section.generation } : {}),
        ...(section.digest ? { "data-settings-digest": section.digest } : {}) },
    })).join("")}`).join(""),
  });
}

export function renderSettingsDirectorySection(
  primitives: SettingsDirectoryPrimitives,
  shown?: readonly string[],
  dynamicPlugins: readonly DynamicPluginSettingsNavItem[] = [],
): string {
  const { icon } = primitives;
  const formOwners = new Map(dynamicPlugins.filter(item => item.kind === "entries").map(item => [item.section_id, item.plugin_id]));
  return `<section class="plugin-section is-expanded" data-plugin-section="settings" data-plugin-expanded="true" hidden>
    <div class="immersive-plugin-link" aria-hidden="true">${icon("settings")}<span>${uiText("workbench.settings-directory.settings")}</span></div>
    <div class="plugin-section-body">
      <div class="mw-toggle-group settings-scope-switch settings-scope-switch--drawer" role="group" aria-label="${uiText("workbench.settings-navigation.scope-switch")}"><button class="mw-toggle is-current" type="button" data-directory-open="settings" aria-pressed="true">${uiText("workbench.settings-navigation.scope-global")}</button><button class="mw-toggle" type="button" data-directory-open="project-settings" aria-pressed="false">${uiText("workbench.settings-navigation.scope-project")}</button></div>
      <div class="settings-nav-filter settings-nav-filter--drawer"><input class="mw-input" type="search" data-settings-nav-filter placeholder="${uiText("workbench.settings-navigation.filter-settings")}" aria-label="${uiText("workbench.settings-navigation.filter-settings")}" autocomplete="off"></div>
      ${renderSettingsNav(primitives, groupedGlobalSettingsSections(shown, dynamicPlugins), "appearance", "workbench.settings-directory.system-settings", "settings", formOwners)}
      <p class="settings-nav-empty" data-settings-nav-empty hidden>${uiText("workbench.settings-navigation.no-matching-settings")}</p>
    </div>
  </section>`;
}

/** Project settings directory: all platform project settings sections are always listed, regardless of installed plugins (H3, PEQ-01). */
export function renderProjectSettingsDirectorySection(primitives: SettingsDirectoryPrimitives): string {
  const { icon } = primitives;
  return `<section class="plugin-section is-expanded" data-plugin-section="project-settings" data-plugin-expanded="true" hidden>
    <div class="immersive-plugin-link" aria-hidden="true">${icon("settings")}<span>${uiText("workbench.settings-directory.project-settings")}</span></div>
    <div class="plugin-section-body">
      <div class="mw-toggle-group settings-scope-switch settings-scope-switch--drawer" role="group" aria-label="${uiText("workbench.settings-navigation.scope-switch")}"><button class="mw-toggle" type="button" data-directory-open="settings" aria-pressed="false">${uiText("workbench.settings-navigation.scope-global")}</button><button class="mw-toggle is-current" type="button" data-directory-open="project-settings" aria-pressed="true">${uiText("workbench.settings-navigation.scope-project")}</button></div>
      <div class="settings-nav-filter settings-nav-filter--drawer"><input class="mw-input" type="search" data-settings-nav-filter placeholder="${uiText("workbench.settings-navigation.filter-settings")}" aria-label="${uiText("workbench.settings-navigation.filter-settings")}" autocomplete="off"></div>
      ${renderSettingsNav(primitives, [{ group: "", sections: PLATFORM_PROJECT_SETTINGS_REGISTRY.flatMap(section => "row" in section ? [{ id: section.id, icon: section.row.icon, label: projectSettingsLabel(section.id) }] : []) }], "general", "workbench.settings-directory.project-settings", "project-settings")}
      <p class="settings-nav-empty" data-settings-nav-empty hidden>${uiText("workbench.settings-navigation.no-matching-settings")}</p>
    </div>
  </section>`;
}

/** The return bar the settings-return owner puts on top of the settings it opened for a page (specs/draft-and-return §9); it fills the words. */
function returnBarTemplate(_L: SettingsDirectoryPrimitives["readText"]): string {
  return `<template data-settings-return-bar-template>${renderReturnBar({ title: "", body: "", back: uiText.text("workbench.settings-directory.go-back-now"), label: uiText.text("workbench.settings-directory.where-came") })}</template>`;
}

/** Settings inside a project. `nextPath` is where switching the language lands: this project with Settings open on the same page (VUX-40). */
export function renderSettingsWorkSurface(primitives: SettingsDirectoryPrimitives, nextPath: string, model?: AppearanceSettingsModel): string {
  const { readText, htmlLang } = primitives;
  const locale = WORKBENCH_LANGUAGES.languages.find(row => row.html_lang === htmlLang())?.tag ?? WORKBENCH_LANGUAGES.default;
  const appearance = withSettingsHelp("appearance", renderAppearanceSettingsDocument({
    readText,
    currentLocale: () => locale,
    localeSwitchHref,
  }, nextPath, model).replace(
    '<section class="settings-document appearance-document"',
    '<section class="settings-document appearance-document" data-settings-panel="appearance"',
  ));
  return `<section class="desktop-work-surface settings-stage" data-work-surface="settings" data-work-surface-label="${uiText("workbench.settings-directory.settings")}" hidden>
    ${returnBarTemplate(readText)}<div class="settings-content" data-settings-stage-body>${appearance}</div>
  </section>`;
}

export function renderProjectSettingsWorkSurface(
  primitives: SettingsDirectoryPrimitives,
  project?: ProjectSettingsFoldProject,
): string {
  const { readText, escapeHtml, icon } = primitives;
  const folds = createProjectSettingsFolds({
    readText,
    escapeHtml,
    icon: (name) => icon(name),
    projectDeletionLabels: primitives.projectDeletionLabels,
  });
  const general = project ? withSettingsHelp("general", folds.renderGeneralPage(project)) : "";
  return `<section class="desktop-work-surface settings-stage" data-work-surface="project-settings" data-work-surface-label="${uiText("workbench.settings-directory.project-settings")}" hidden>
    ${returnBarTemplate(readText)}<div class="settings-content" data-settings-stage-body>${general}</div>
  </section>`;
}
