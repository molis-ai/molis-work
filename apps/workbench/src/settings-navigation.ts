import { renderChecksSection } from "./checks-view.js";
import { CHECKS_STYLES } from "./styles/checks.js";
import { t as uiText, type PluginIconName, renderDirectoryPanel, renderDirectoryRow, escapeHtml, renderSettingsSection, renderSettingRow, renderButton, renderMenuItem, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { listPluginSettingsNavItems } from "./plugin-settings-catalog.js";
import { listedSettingsSections, settingsGroupLabel, settingsPagesUnder, settingsPageTitle, settingsRowLabel, PLATFORM_PROJECT_SETTINGS_REGISTRY, projectSettingsLabel, settingsSectionPath, type ProjectSettingsPage } from "./platform-settings-registry.js";
import type { DynamicPluginSettingsNavItem, MolisWorkSettingsView, SettingsNotice } from "./settings-view.js";
import { renderJotOpener } from "./project-home.js";
import { WORKBENCH_LANGUAGES } from "./language-resource.js";
import { renderAppearanceSettingsDocument, type AppearanceSettingsModel } from "./settings-appearance.js";
import { withSettingsHelp } from "./settings-help-topics.js";
import { createProjectSettingsFolds, renderProjectGeneralSection, type ProjectSettingsFoldProject } from "./project-settings-folds.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { renderPlatformFrameSurface, renderPluginFrameSurface } from "./declared-stages.js";
import { renderPlatformSettingsContribution } from "./ui-composition.js";

/**
 * The one list of global settings categories: the platform's (`platform-settings-registry.ts`) and the plugins'. The independent settings page and the settings cover in the
 * workbench both draw from it, so a category never exists in one and not the other (specs/archive/page-interaction-flow).
 *
 * Host pages carry a fixed order and a group. A plugin's settings page is placed by the `order` its Manifest
 * gives the view: it joins the group of the host page it follows, or 插件 after all of them. Nothing here names
 * a plugin.
 */
interface GlobalSettingsSection {
  readonly id: string;
  readonly label: string;
  readonly icon: PluginIconName;
  readonly group: string;
  readonly kind: "host" | "plugin";
  /** A plugin page's own address parameters (BL-543), space-joined for the row the shell reads; host pages read the shell's table. */
  readonly addressQuery: string;
  readonly addressHash: string;
  readonly generation?: string;
  readonly digest?: string;
}

/** A host settings page's name in the person's language, for text that points at the page; undefined for an id that is no host page. */
export function hostSettingsSectionLabel(id: string): string | undefined {
  const section = listedSettingsSections().find(entry => entry.id === id);
  return section ? settingsRowLabel(section.id) : undefined;
}

const PAGE_HINT = {
  sync: "workbench.settings-pages.sync", storage: "workbench.settings-pages.storage", usage: "workbench.settings-pages.usage",
  diagnostics: "workbench.settings-pages.diagnostics", history: "workbench.settings-pages.history", "work-records": "workbench.settings-pages.work-records",
  evaluation: "workbench.settings-pages.evaluation", prompts: "workbench.settings-pages.prompts", library: "workbench.settings-pages.library",
  "judgment-rules": "workbench.settings-pages.judgment-rules",
} as const satisfies Record<ReturnType<typeof settingsPagesUnder>[number]["id"], string>;

/** One row for each page that opens under a directory row, with what it is for. */
export function renderPagesUnder(id: string, href: (path: string) => string): string {
  return renderSettingsSection({ body: settingsPagesUnder(id).map(section => renderSettingRow({ name: settingsPageTitle(section.id), hint: t.text(PAGE_HINT[section.id]),
    control: renderButton({ label: t.text("common.control.open"), variant: "secondary", size: "sm", href: href(settingsSectionPath(section.id)), attrs: { "aria-label": `${t.text("common.control.open")} ${settingsPageTitle(section.id)}` } }) })).join("") });
}

/** 「开发与诊断」: a page that only says what is under it. */
export const renderDeveloperSettings = (href: (path: string) => string): string => `<section class="settings-document" aria-labelledby="settings-title" data-developer-settings>
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-sections.developer")}</h1><p>${uiText("workbench.settings-pages.developer")}</p></header>
    ${renderPagesUnder("developer", href)}
  </section>`;

/** Plugin pages past every host page share one group. */
const HOST_ORDER_END = 100;

function globalSettingsSections(
  shown: readonly string[] | undefined,
  dynamicPlugins: readonly DynamicPluginSettingsNavItem[] = [],
): GlobalSettingsSection[] {
  const hostSections = listedSettingsSections();
  const reserved = new Set<string>(hostSections.map(item => item.id));
  const bySection = new Map<string, DynamicPluginSettingsNavItem>();
  const candidates: DynamicPluginSettingsNavItem[] = [...listPluginSettingsNavItems(shown), ...dynamicPlugins];
  for (const item of candidates) {
    if (reserved.has(item.section_id)) continue;
    const prior = bySection.get(item.section_id);
    if (!prior || (!prior.installation_generation && item.installation_generation) || (!prior.manifest_digest && item.manifest_digest)) {
      bySection.set(item.section_id, item);
    }
  }
  const dynamicNav = [...bySection.values()];
  const placed = [
    ...hostSections.map(({ id, row }) => ({ id, label: settingsRowLabel(id), icon: row.icon, group: settingsGroupLabel(id), order: row.order, kind: "host" as const, addressQuery: "", addressHash: "", generation: undefined as string | undefined, digest: undefined as string | undefined })),
    ...dynamicNav.map((item) => ({
      id: item.section_id,
      label: item.label,
      icon: (item.icon ?? "settings") as PluginIconName,
      order: item.order !== undefined && Number.isFinite(item.order) ? item.order : Number.MAX_SAFE_INTEGER,
      group: "",
      kind: "plugin" as const,
      addressQuery: item.address?.query ?? "",
      addressHash: item.address?.hash ?? "",
      generation: item.installation_generation,
      digest: item.manifest_digest,
    })),
  ].sort((left, right) => left.order - right.order);
  let group = settingsGroupLabel(hostSections[0]!.id);
  return placed.map((section) => {
    if (section.kind !== "plugin") group = section.group;
    const own = section.kind === "plugin" ? (section.order < HOST_ORDER_END ? group : uiText.text("workbench.settings-sections.plugins")) : section.group;
    return {
      id: section.id, label: section.label, icon: section.icon, group: own, kind: section.kind,
      addressQuery: section.addressQuery, addressHash: section.addressHash,
      ...(section.generation ? { generation: section.generation } : {}),
      ...(section.digest ? { digest: section.digest } : {}),
    };
  });
}

/** The same list, split where the group changes, for a navigation with group labels. */
export function groupedGlobalSettingsSections(
  shown?: readonly string[],
  dynamicPlugins: readonly DynamicPluginSettingsNavItem[] = [],
): { group: string; sections: GlobalSettingsSection[] }[] {
  const groups: { group: string; sections: GlobalSettingsSection[] }[] = [];
  for (const section of globalSettingsSections(shown, dynamicPlugins)) {
    const last = groups.at(-1);
    if (last?.group === section.group) last.sections.push(section);
    else groups.push({ group: section.group, sections: [section] });
  }
  return groups;
}

export interface WebProjectNavigation {
  project_id: string;
  display_name: string;
  database_path?: string;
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

/** The project circle owns navigation. The line and the in-place editor belong to the shared matters program. */
function renderProjectPanel(
  currentProject: WebProjectNavigation | null,
  projects: readonly WebProjectNavigation[],
  manageHref = "/",
  firstRun = false,
): string {
  const choices = projects.filter(project => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
  if (currentProject && !choices.some(p => p.project_id === currentProject.project_id)) choices.unshift(currentProject);
  const personal = { project_id: PERSONAL_SPACE_PROJECT_ID, display_name: uiText.text("workbench.settings-navigation.personal-space") };
  const library = { label: uiText.text("workbench.artifacts.navigation-name"), attrs: { "data-work-surface-open": "artifacts" } };
  const linkTo = (id: string) => `/projects/${encodeURIComponent(id)}/`;
  const projectLink = (project: Pick<WebProjectNavigation, "project_id" | "display_name">) => `<a class="mw-menu__item" href="${linkTo(project.project_id)}">${icon(project.project_id === PERSONAL_SPACE_PROJECT_ID ? "home" : "folder")}<span>${escapeHtml(project.display_name)}</span></a>`;
  const search = `<button class="mw-menu__item" type="button" data-global-search-open>${icon("search")}<span>${uiText("workbench.immersive-shell.search")}</span><span class="mw-menu__shortcut" aria-hidden="true">⌘K</span></button>`;
  const create = `<a class="mw-menu__item" href="/onboarding?mode=new-project">${icon("plus")}<span>${uiText("workbench.settings-navigation.new-project")}</span></a>`;
  const manage = `<a class="mw-menu__item" href="${manageHref}"${firstRun ? " data-first-run-after hidden" : ""}>${icon("grid")}<span>${uiText("workbench.settings-navigation.all-projects")}</span></a>`;
  const settings = currentProject ? `<a class="mw-menu__item" href="${linkTo(currentProject.project_id)}settings" data-directory-open="project-settings">${icon("tune")}<span>${uiText("workbench.settings-navigation.project-settings")}</span></a>` : "";
  const save = currentProject ? `<button class="mw-menu__item" type="button" data-setup-save-open>${icon("columns")}<span>${uiText("workbench.setups.open")}</span></button>` : "";
  if (!currentProject) {
    const artifacts = renderMenuItem({ label: library.label, iconName: "package", attrs: { ...library.attrs, role: false } });
    const home = `<div class="project-panel-personal">${projectLink(personal)}${renderJotOpener()}</div>`;
    return `<p class="bar-panel__label">${uiText("workbench.settings-navigation.projects")}</p><div class="project-panel-list">${home}${choices.map(projectLink).join("")}</div><hr>${artifacts}${search}${create}${manage}`;
  }

  const id = currentProject.project_id, own = id === PERSONAL_SPACE_PROJECT_ID, at = choices.findIndex(project => project.project_id === id);
  const adjacent = (by: -1 | 1) => {
    if (choices.length < 2 || (choices.length === 2 && by < 0)) return "";
    const other = choices[(at + by + choices.length) % choices.length]!, name = escapeHtml(other.display_name);
    const label = by < 0 ? uiText("workbench.project-menu.previous") : uiText("workbench.project-menu.next");
    return `<a class="project-neighbor" data-project-step="${by}" href="${linkTo(other.project_id)}?projectMenu=1" aria-label="${label} · ${name}" title="${name}">${icon(by < 0 ? "chevron-left" : "chevron-right")}<span>${name}</span></a>`;
  };
  const name = escapeHtml(currentProject.display_name), switcher = uiText("workbench.settings-navigation.switch-project");
  const choose = choices.map(project => {
    const here = project.project_id === id, title = escapeHtml(project.display_name);
    const body = `<span>${title}</span>`;
    return here
      ? `<button type="button" class="mw-menu__item" data-project-choice aria-current="true">${body}<small class="project-panel-waiting" data-project-waiting hidden></small>${icon("check")}</button>`
      : `<a class="mw-menu__item" data-project-choice href="${linkTo(project.project_id)}?projectMenu=1">${body}</a>`;
  }).join("");
  const find = uiText("workbench.project-menu.find");
  const picker = `<div class="project-picker" data-project-picker hidden>
      <div class="project-picker-find"><label>${icon("search")}<input class="mw-input" type="search" data-project-find aria-label="${find}" placeholder="${find}" autocomplete="off"></label>${create}</div>
      <div class="project-picker-items">${choose}<p role="status" data-project-empty hidden>${uiText("workbench.global-search.no-matching-items")}</p></div>${manage}</div>`;
  const homeLabel = own ? escapeHtml(personal.display_name) : uiText("workbench.project-home.project-home");
  const home = `<div class="project-actions-space"><button class="mw-menu__item" type="button" data-project-home title="${homeLabel}" aria-label="${homeLabel}">${icon("home")}<span>${name}</span></button>${renderButton({ ...library, variant: "ghost", size: "sm" })}</div>`;
  const tidy = own ? "" : `<a class="mw-menu__item" href="/onboarding?mode=new-project&amp;project=${encodeURIComponent(id)}&amp;tidy">${icon("rows")}<span>${uiText("workbench.arrange.tidy-menu")}</span></a>`;
  return `<div class="project-panel-list">
    <nav class="project-strip"${choices.length === 2 ? " data-pair" : ""} aria-label="${switcher}">${adjacent(-1)}<button type="button" data-project-choose aria-label="${switcher} · ${name}" title="${name}" aria-expanded="false"><span>${name}</span>${icon("chevron-down")}</button>${adjacent(1)}</nav>
    ${picker}<div class="project-panel-matters" data-project-matters data-settings-href="${linkTo(id)}settings"></div>
    </div><div class="project-actions mw-menu" data-project-actions role="group" aria-label="${uiText("workbench.project-menu.more")}" hidden>
    ${home}${renderJotOpener()}${search}<hr>${settings}${tidy}${save}${own ? "" : "<hr>" + projectLink(personal)}</div>`;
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
 * Workbench entries shown above the account's own rows by browser/team-space-switcher.ts.
 */
export function renderPersonalMenuItems(primitives: SettingsDirectoryPrimitives, appearance = false): string {
  const { icon } = primitives;
  const row = (tag: "a" | "button", glyph: PluginIconName, label: string, attrs: string, after = "") =>
    `<${tag}${tag === "button" ? ' type="button"' : ""} class="mw-menu__item" ${attrs}>${icon(glyph)}<span>${label}</span>${after}</${tag}>`;
  return row("button", "bell", uiText("workbench.account-bar.notices"), "data-bar-notices", `<b class="mw-account-count" data-bar-notices-count hidden></b>`)
    + row("button", "note", uiText("workbench.bar.memory"), `data-work-surface-open="memory"`)
    + row("button", "history", uiText("workbench.sessions.navigation-name"), `data-work-surface-open="${EXTERNAL_SESSION_SURFACE}"`)
    + row("a", "sparkles", uiText("workbench.kit.title"), `href="__SYSTEM_CAPABILITIES__" data-capabilities-open`)
    + row("button", "settings", uiText("workbench.account-bar.settings"), `data-plugin-id="settings" data-directory-open="settings"`)
    + (appearance ? row("button", "undo", uiText("workbench.settings-directory.restore-built-appearance"), "data-appearance-restore") : "");
}

export function renderSettingsNav(
  primitives: SettingsDirectoryPrimitives,
  groups: readonly { group: string; sections: readonly { id: string; label: string; icon: PluginIconName; kind?: "host" | "plugin"; addressQuery?: string; addressHash?: string; generation?: string; digest?: string }[] }[],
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
      density: "compact",
      current: section.id === preset,
      attrs: { "data-settings-section": section.id,
        ...(section.kind === "plugin" ? { "data-settings-plugin-page": true } : {}),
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
  const formOwners = new Map(dynamicPlugins.filter(item => item.kind === "entries").map(item => [item.section_id, item.plugin_id]));
  return `<section class="settings-directory" data-plugin-section="settings" hidden>
      <div class="mw-toggle-group settings-scope-switch settings-scope-switch--drawer" role="group" aria-label="${uiText("workbench.settings-navigation.scope-switch")}"><button class="mw-toggle is-current" type="button" data-directory-open="settings" aria-pressed="true">${uiText("workbench.settings-navigation.scope-global")}</button><button class="mw-toggle" type="button" data-directory-open="project-settings" aria-pressed="false">${uiText("workbench.settings-navigation.scope-project")}</button></div>
      <div class="settings-nav-filter settings-nav-filter--drawer"><input class="mw-input" type="search" data-settings-nav-filter placeholder="${uiText("workbench.settings-navigation.filter-settings")}" aria-label="${uiText("workbench.settings-navigation.filter-settings")}" autocomplete="off"></div>
      ${renderSettingsNav(primitives, groupedGlobalSettingsSections(shown, dynamicPlugins), "appearance", "workbench.settings-directory.system-settings", "settings", formOwners)}
      <p class="settings-nav-empty" data-settings-nav-empty hidden>${uiText("workbench.settings-navigation.no-matching-settings")}</p>
  </section>`;
}

/** Project settings directory: all platform project settings sections are always listed, regardless of installed plugins (H3, PEQ-01). */
export function renderProjectSettingsDirectorySection(primitives: SettingsDirectoryPrimitives): string {
  return `<section class="settings-directory" data-plugin-section="project-settings" hidden>
      <div class="mw-toggle-group settings-scope-switch settings-scope-switch--drawer" role="group" aria-label="${uiText("workbench.settings-navigation.scope-switch")}"><button class="mw-toggle" type="button" data-directory-open="settings" aria-pressed="false">${uiText("workbench.settings-navigation.scope-global")}</button><button class="mw-toggle is-current" type="button" data-directory-open="project-settings" aria-pressed="true">${uiText("workbench.settings-navigation.scope-project")}</button></div>
      <div class="settings-nav-filter settings-nav-filter--drawer"><input class="mw-input" type="search" data-settings-nav-filter placeholder="${uiText("workbench.settings-navigation.filter-settings")}" aria-label="${uiText("workbench.settings-navigation.filter-settings")}" autocomplete="off"></div>
      ${renderSettingsNav(primitives, [{ group: "", sections: PLATFORM_PROJECT_SETTINGS_REGISTRY.flatMap(section => "row" in section ? [{ id: section.id, icon: section.row.icon, label: projectSettingsLabel(section.id) }] : []) }], "general", "workbench.settings-directory.project-settings", "project-settings")}
      <p class="settings-nav-empty" data-settings-nav-empty hidden>${uiText("workbench.settings-navigation.no-matching-settings")}</p>
  </section>`;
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
    <div class="settings-content" data-settings-stage-body>${appearance}</div>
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
  const general = project ? withSettingsHelp("general", renderProjectGeneralSection(folds, project)) : "";
  return `<section class="desktop-work-surface settings-stage" data-work-surface="project-settings" data-work-surface-label="${uiText("workbench.settings-directory.project-settings")}" hidden>
    <div class="settings-content" data-settings-stage-body>${general}</div>
  </section>`;
}

function settingsNotice(notice: SettingsNotice, projectId?: string) {
  const { plugin_id, label, state } = notice;
  if (state === "enable") return renderSettingsSection({
    attrs: {
      "data-settings-plugin-disabled": true,
      "data-plugin-id": plugin_id,
      "data-project-id": notice.project_id,
      "data-expected-revision": notice.revision,
    },
    body: `<div class="mw-settings-section__block">
      <p class="mw-settings-section__note" role="status" data-settings-plugin-enable-status>${t("workbench.settings.plugin-not-enabled", { name: label })}</p>
      <button type="button" class="mw-btn mw-btn--secondary" data-settings-plugin-enable>${t("workbench.settings.plugin-enable", { name: label })}</button>
    </div>`,
  });
  const status = state === "blocked" ? t.text("workbench.unavailable-plugin-stage.blocked")
    : state === "failed" ? t.text("workbench.unavailable-plugin-stage.failed-start") : null;
  const detail = status
    ? `<p class="mw-settings-section__note" data-project-plugin-status>${t("workbench.unavailable-plugin-stage.status-status", { status })}${notice.code ? ` <code>${escapeHtml(notice.code)}</code>` : ""}</p>`
    : "";
  const note = state === "disabled" && projectId
    ? t("workbench.settings.plugin-not-enabled", { name: label })
    : t("workbench.unavailable-plugin-stage.check-plugin-status-then-reopen");
  const href = `/projects/${encodeURIComponent(projectId || PERSONAL_SPACE_PROJECT_ID)}/settings/plugins`;
  return renderSettingsSection({
    title: t.text("workbench.unavailable-plugin-stage.plugin-unavailable", { plugin: label }),
    attrs: { "data-settings-plugin-status": state, "data-plugin-id": plugin_id },
    body: `<div class="mw-settings-section__block" role="${status ? "alert" : "status"}">
      <p class="mw-settings-section__note">${note}</p>
      ${detail}
      <a class="mw-btn mw-btn--secondary" href="${escapeHtml(href)}">${t("workbench.unavailable-plugin-stage.view-plugin-status")}</a>
    </div>`,
  });
}

export function renderSettingsSurface(view: MolisWorkSettingsView): string {
  const frame = view.settings_frame;
  const notice = view.settings_notice ? settingsNotice(view.settings_notice, view.context_project?.project_id) : "";
  // The platform's own part of the page stands outside the plugin's frame: the plugin gives it a place and has no hand in it (S-42).
  const checks = view.settings_checks ? `<style>${CHECKS_STYLES}</style>${renderChecksSection(view.settings_checks.prefix)}` : "";
  if (!frame) return checks + notice;
  const { surface } = frame;
  if ("source" in frame) return checks + renderPluginFrameSurface(surface, frame.source) + notice;
  const content = renderPlatformSettingsContribution(surface.mount.contribution_id, {
    ...frame.platform, primitives: { escape: escapeHtml, text: t.text },
  });
  return renderPlatformFrameSurface(surface, content);
}
