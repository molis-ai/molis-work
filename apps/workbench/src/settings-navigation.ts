import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderJotOpener } from "./jot.js";
import { groupedGlobalSettingsSections } from "./settings-sections.js";
import { PLATFORM_PROJECT_SETTINGS_REGISTRY, projectSettingsLabel, settingsSectionPath, type ProjectSettingsPage } from "./platform-settings-registry.js";
import type { DynamicPluginSettingsNavItem } from "./settings-view.js";

export interface WebProjectNavigation {
  project_id: string;
  display_name: string;
  data_class?: "user";
  database_path?: string;
  source?: "created";
  can_delete?: boolean;
  /** Host observation only; never an installation or activation request. */
  plugin_requirements?: readonly { plugin_id: string; installed: boolean }[];
}


export type { PlatformSettingsPage as WebSettingsSection } from "./platform-settings-registry.js";
type SettingsNavigationActive = string;


export interface SettingsNavigationPrimitives {
  readText(text: string): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
}
export function createWorkbenchSettingsNavigation(primitives: SettingsNavigationPrimitives) {
  const { escapeHtml, icon } = primitives;
function settingsContextHref(
  path: string,
  project: Pick<WebProjectNavigation, "project_id"> | null,
): string {
  return project && path.startsWith("/settings/")
    ? path + (path.includes("?") ? "&" : "?") + "project=" + encodeURIComponent(project.project_id)
    : path;
}

/**
 * The 项目 circle's panel (decision 101; docs/design/whole-product `switch`): one list — 个人空间 first, then the projects, the
 * current one with how much waits in it and its matters under it — and, below, the matters' own page, the settings and the two
 * ways to a project that is not listed; search, for a hand with no keyboard. The matters are the page's to draw (browser/mainline-switcher.ts, `[data-project-matters]`).
 * `firstRun`: 「所有项目」 only leads back here until the first card is put away (browser/first-run.ts shows it then).
 */
function renderProjectPanel(
  currentProject: WebProjectNavigation | null,
  projects: readonly WebProjectNavigation[],
  manageHref = "/",
  firstRun = false,
): string {
  const all = projects.length ? projects : currentProject ? [currentProject] : [];
  const personal = { project_id: "personal", display_name: uiText.text("workbench.settings-navigation.personal-space") };
  const row = (project: Pick<WebProjectNavigation, "project_id" | "display_name">) => {
    const path = `/projects/${encodeURIComponent(project.project_id)}/`, words = `${icon(project.project_id === "personal" ? "home" : "folder")}<span>${escapeHtml(project.display_name)}</span>`;
    if (project.project_id !== currentProject?.project_id) {
      const link = `<a class="mw-menu__item" href="${path}">${words}</a>`;
      // A sentence for oneself goes there without leaving this project (R14).
      return project.project_id === "personal" ? `<div class="project-panel-personal">${link}${renderJotOpener()}</div>` : link;
    }
    // The space being worked in: a press goes to its home, out of any one matter. The personal space has no matters to leave.
    if (project.project_id === "personal") return `<button class="mw-menu__item" type="button" data-work-surface-open="home" aria-current="true">${words}</button>`;
    return `<button class="mw-menu__item" type="button" data-project-home aria-current="true">${words}<small class="project-panel-waiting" data-project-waiting hidden></small></button>`
      + `<div class="project-panel-matters" data-project-matters data-settings-href="${path}settings"></div>`;
  };
  const settings = currentProject ? `<a class="mw-menu__item" href="/projects/${encodeURIComponent(currentProject.project_id)}/settings" data-directory-open="project-settings">${icon("tune")}<span>${uiText("workbench.settings-navigation.project-settings")}</span></a>` : "";
  return `<p class="bar-panel__label">${uiText("workbench.settings-navigation.projects")}</p><div class="project-panel-list">${[personal, ...all.filter(project => project.project_id !== "personal")].map(row).join("")}</div><hr>`
    // Search is ⌘K from anywhere; here it is a row too, for a hand with no keyboard.
    + `<button class="mw-menu__item" type="button" data-global-search-open>${icon("search")}<span>${uiText("workbench.immersive-shell.search")}</span><span class="mw-menu__shortcut" aria-hidden="true">⌘K</span></button>`
    + `${settings}<a class="mw-menu__item" href="/onboarding?mode=new-project">${icon("plus")}<span>${uiText("workbench.settings-navigation.new-project")}</span></a><a class="mw-menu__item" href="${manageHref}"${firstRun ? " data-first-run-after hidden" : ""}>${icon("grid")}<span>${uiText("workbench.settings-navigation.all-projects")}</span></a>`;
}

function renderSettingsNavigation(
  active: SettingsNavigationActive,
  project: WebProjectNavigation | null,
  _projects: readonly WebProjectNavigation[] = [],
  shownPlugins?: readonly string[],
  dynamicPlugins?: readonly DynamicPluginSettingsNavItem[],
): string {
  const href = (path: string) => settingsContextHref(path, project);
  const current = (section: SettingsNavigationActive) => active === section ? ' aria-current="page"' : "";
  const projectHome = project ? `/projects/${encodeURIComponent(project.project_id)}/` : "/";
  const projectSettingsHref = project ? `/projects/${encodeURIComponent(project.project_id)}/settings${active === "kit" ? "/kit" : ""}` : "";
  const scopeSwitch = project
    ? `<div class="mw-toggle-group settings-scope-switch" role="group" aria-label="${uiText("workbench.settings-navigation.scope-switch")}"><a class="mw-toggle is-current" href="${href(active === "kit" ? "/settings/kit" : "/settings/appearance")}" aria-current="true">${uiText("workbench.settings-navigation.scope-global")}</a><a class="mw-toggle" href="${projectSettingsHref}">${uiText("workbench.settings-navigation.scope-project")}</a></div>`
    : "";
  return `<nav class="settings-navigation settings-navigation--codex" aria-label="${uiText("workbench.settings-navigation.system-settings")}">
    <a class="settings-nav-back" href="${href(projectHome)}">${icon("arrow")} ${uiText("workbench.settings-navigation.return-project")}</a>
    ${scopeSwitch}
    <div class="settings-nav-filter"><input class="mw-input" type="search" data-settings-nav-filter placeholder="${uiText("workbench.settings-navigation.filter-settings")}" aria-label="${uiText("workbench.settings-navigation.filter-settings")}" autocomplete="off"></div>
    <div class="settings-nav-body">
      ${groupedGlobalSettingsSections(shownPlugins, dynamicPlugins).map(({ group, sections }) => `<div class="settings-nav-group-label">${escapeHtml(group)}</div>
      ${sections.map((section) => `<a href="${href(settingsSectionPath(section.id))}"${current(section.id)}>${icon(section.icon)}${escapeHtml(section.label)}</a>`).join("")}`).join("")}
    </div>
    <p class="settings-nav-empty" data-settings-nav-empty hidden>${uiText("workbench.settings-navigation.no-matching-settings")}</p>
  </nav>`;
}

function renderProjectSettingsNavigation(
  active: ProjectSettingsPage,
  project: WebProjectNavigation,
  _projects: readonly WebProjectNavigation[] = [],
): string {
  const routePrefix = `/projects/${encodeURIComponent(project.project_id)}`;
  const current = (section: ProjectSettingsPage) => active === section ? ' aria-current="page"' : "";
  const globalSettingsHref = settingsContextHref(active === "kit" ? "/settings/kit" : "/settings/appearance", project);
  return `<nav class="settings-navigation settings-navigation--codex project-settings-navigation" aria-label="${uiText("workbench.settings-navigation.project-settings")}">
    <a class="settings-nav-back" href="${routePrefix}/">${icon("arrow")} ${uiText("workbench.settings-navigation.back-workbench")}</a>
    <div class="mw-toggle-group settings-scope-switch" role="group" aria-label="${uiText("workbench.settings-navigation.scope-switch")}"><a class="mw-toggle" href="${globalSettingsHref}">${uiText("workbench.settings-navigation.scope-global")}</a><a class="mw-toggle is-current" href="${routePrefix}/settings${active === "kit" ? "/kit" : ""}" aria-current="true">${uiText("workbench.settings-navigation.scope-project")}</a></div>
    <div class="settings-project-identity"><strong title="${escapeHtml(project.display_name)}">${escapeHtml(project.display_name)}</strong><span>${uiText("workbench.settings-navigation.project-settings")}</span></div>
    <div class="settings-nav-filter"><input class="mw-input" type="search" data-settings-nav-filter placeholder="${uiText("workbench.settings-navigation.filter-settings")}" aria-label="${uiText("workbench.settings-navigation.filter-settings")}" autocomplete="off"></div>
    <div class="settings-nav-body">
      ${PLATFORM_PROJECT_SETTINGS_REGISTRY.flatMap(section => "row" in section ? [`<a href="${`${routePrefix}/settings${section.id === "general" ? "" : `/${section.id}`}`}"${current(section.id)}>${icon(section.row.icon)}${"standalone" in section.row ? uiText("workbench.settings-navigation.project-memory") : escapeHtml(projectSettingsLabel(section.id))}</a>`] : []).join("\n      ")}
    </div>
    <p class="settings-nav-empty" data-settings-nav-empty hidden>${uiText("workbench.settings-navigation.no-matching-settings")}</p>
  </nav>`;
}


  return { settingsContextHref, renderProjectPanel, renderSettingsNavigation, renderProjectSettingsNavigation };
}
