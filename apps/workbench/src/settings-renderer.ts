import { ACCOUNT_CLIENT_SCRIPT } from "./scripts/account.js";
import { renderKitSettings } from "./settings-kit.js";
import { renderWebSearchSection } from "./settings-web-search.js";
import { renderModelSettingsDocument } from "./settings-models.js";
import { ACCOUNT_REGISTRATION_BODY, NO_FAVICON_LINK, renderShellEnvironmentBadge } from "./document-shell.js";
import { renderInlinePageText, renderLanguageHead } from "./language-resource.js";
import { t as uiText, icon as modelIcon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderBreadcrumb } from "@molis-ai/molis-work-design-system";
import { SETTINGS_CLIENT_SCRIPT } from "./browser-assets.js";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./scripts/control.js";
import type { MolisWorkSettingsView } from "./settings-view.js";
import type { createWorkbenchSettingsNavigation } from "./settings-navigation.js";
import { renderAppearanceNotice, renderAppearanceSettingsDocument, renderRuntimePlanDialog } from "./settings-appearance.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearancePorts } from "./appearance-document.js";
import { findPluginSettingsNavItem } from "./plugin-settings-catalog.js";
import { BUILTIN_PLUGIN_WORKBENCH, pluginSettingsStyleLinks } from "./plugin-workbench.js";
import { SHIPPED_WORKBENCH_PARTS } from "./host-surfaces.js";
import type { ProjectSettingsPagePorts } from "./project-settings-pages.js";
import { renderConnectorsSettings } from "./settings-connectors.js";
import { renderPromptSettings } from "./settings-prompts.js";
import { renderAssistantSettings } from "./settings-assistant.js";
import { renderAuthorizationSettings } from "./settings-authorizations.js";
import { renderMemorySettings } from "./settings-memory.js";
import { renderWorkRecordsSettings } from "./settings-work-records.js";
import { renderDiagnosticsSettings } from "./settings-call-diagnostics.js";
import { renderUpdateSettings } from "./settings-update.js";
export { renderUpdateSettings } from "./settings-update.js";
import { renderSyncSettings } from './settings-sync.js';
import { createCapabilitiesRenderer } from "./settings-capability-library.js";
import { renderRuntimeSettings } from "./settings-runtimes.js";
import { renderProjectSettings } from "./settings-project-manager.js";
import { renderFunctionsWorkbench } from "./judgment-rules/ui.js";
import { groupedGlobalSettingsSections } from "./settings-sections.js";
import { withSettingsHelp } from "./settings-help-topics.js";
import { platformSettingsHelp, platformSettingsPage, settingsSectionPage, type PlatformSettingsPage } from "./platform-settings-registry.js";
import { FUNCTIONS_SYSTEM_CLIENT_SCRIPT } from "./judgment-rules/bootstrap.js";
/** The docs page that lists every outbound network class (docs/platform/NETWORK.md), per interface language. */
const NETWORK_DOC_HREF: Readonly<Record<string, string>> = {
  zh: "https://github.com/molis-ai/molis-work/blob/main/docs/platform/NETWORK.md",
  en: "https://github.com/molis-ai/molis-work/blob/main/docs/platform/NETWORK.en.md",
  // The network reference is published in Chinese and English. Japanese links to its English edition.
  ja: "https://github.com/molis-ai/molis-work/blob/main/docs/platform/NETWORK.en.md",
};

function networkDocHrefFor(locale: string): string {
  const normalized = locale.trim().toLowerCase();
  return NETWORK_DOC_HREF[normalized] ?? NETWORK_DOC_HREF[normalized.split("-")[0] ?? ""] ?? NETWORK_DOC_HREF.en!;
}
export interface SettingsRenderPrimitives {
  accountRegistration?: boolean;
  environmentName?(): "dev" | "test" | undefined;
  catalogTextPacks: ProjectSettingsPagePorts["catalogTextPacks"];
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: "check" | "sun" | "moon" | "system" | "workflow" | "settings" | "chevron-down" | "chevron-right" | "database" | "refresh" | "x" | "brand" | "blocked" | "tree" | "plus" | "book" | "shield" | "link" | "mail" | "back", className?: string): string;
  currentLocale(): string;
  localeSwitchHref(locale: import("./i18n.js").WebLocalePreference, nextPath: string): string;
  htmlLang(): string;
  controlTokenMeta(token: string): string;
  renderIconSprite(): string;
  withDesktopQuery(path: string): string;
  themeBootstrapScript: string;
  visualFoundationClientScript: string;
  settingsContextHref: ReturnType<typeof createWorkbenchSettingsNavigation>["settingsContextHref"];
  renderSettingsNavigation: ReturnType<typeof createWorkbenchSettingsNavigation>["renderSettingsNavigation"];
  appearance?: WorkbenchAppearancePorts;
  projectDeletionLabels?(): readonly string[];
}

/** Settings clients use stable keys carried as literals in the registered bundle. */
function settingsText(page: ReturnType<typeof findPluginSettingsNavItem>, packsFor: SettingsRenderPrimitives["catalogTextPacks"]): string {
  if (!page) return "";
  const manifest = SHIPPED_WORKBENCH_PARTS.find(entry => entry.manifest.plugin_uuid === page.plugin_id)?.manifest;
  const client = BUILTIN_PLUGIN_WORKBENCH.find(pack => pack.contributions.some(contribution =>
    contribution.descriptor.contribution_id === page.contribution_id))?.settingsClient;
  if (!manifest || !client) return "";
  const packs = packsFor(manifest).map(pack => ({ ...pack, messages: Object.fromEntries(
    Object.entries(pack.messages).filter(([key]) => client.includes(JSON.stringify(key))),
  ) })).filter(pack => Object.keys(pack.messages).length);
  return packs.length ? renderInlinePageText([{ slot: `settings:${page.section_id}`, producer: manifest.plugin_uuid, packs }]) : "";
}

interface SettingsPageInput {
  readonly view: MolisWorkSettingsView;
  readonly primitives: SettingsRenderPrimitives;
  readonly capabilities: ReturnType<typeof createCapabilitiesRenderer> | undefined;
  readonly contextProject: NonNullable<MolisWorkSettingsView["context_project"]> | null;
  readonly settingsPath: string;
  readonly desktopShell: boolean;
}

/** What draws each platform settings page (`PLATFORM_SETTINGS_REGISTRY`); a page declared there without an entry here does not compile. */
const PLATFORM_SETTINGS_PAGES: Readonly<Record<PlatformSettingsPage, (page: SettingsPageInput) => string>> = {
  appearance: ({ primitives: { readText, currentLocale, localeSwitchHref, appearance }, settingsPath }) => {
    const current = appearance?.current();
    return renderAppearanceSettingsDocument({ readText, currentLocale, localeSwitchHref }, settingsPath, current && appearance ? { current, choices: appearance.choices() } : undefined);
  },
  memory: ({ view }) => renderMemorySettings({ scope: "personal", projectId: null, projects: view.projects }),
  "work-records": ({ view }) => renderWorkRecordsSettings({ projects: view.projects }),
  sync: ({ primitives: { readText } }) => renderSyncSettings(readText),
  models: ({ view, primitives: { readText, escapeHtml } }) => view.model_settings
    ? renderModelSettingsDocument({ ...view.model_settings, primitives: { readText, escape: escapeHtml, icon: modelIcon } }) : "",
  assistant: ({ primitives: { readText }, contextProject }) => renderAssistantSettings({ readText, projectId: contextProject?.project_id ?? null }),
  // 角色 is drawn with the person's own roles, which the Host reads (`plugin_settings_html`).
  characters: ({ view }) => view.plugin_settings_html ?? "",
  prompts: ({ view }) => renderPromptSettings({ displayModel: view.agent_display_model }),
  kit: () => renderKitSettings({ projectId: null }),
  runtimes: ({ view, primitives, desktopShell }) => renderRuntimeSettings(view, primitives, desktopShell),
  library: ({ capabilities }) => capabilities?.library() ?? "",
  "judgment-rules": ({ primitives: { readText, escapeHtml } }) => renderFunctionsWorkbench({ primitives: { escape: escapeHtml, text: readText } }),
  // 服务连接, with 网页搜索 as one of its sections.
  connectors: ({ view, primitives: { readText, escapeHtml, icon, currentLocale } }) => renderConnectorsSettings(view, { readText, escapeHtml, icon,
    networkDocHref: networkDocHrefFor(currentLocale()), webSearch: renderWebSearchSection(view.web_search) }),
  authorizations: ({ view, contextProject }) => renderAuthorizationSettings(view.projects, contextProject?.project_id ?? null, view.show_project_approval_rules),
  history: ({ capabilities }) => capabilities?.history() ?? "",
  projects: ({ view, primitives, desktopShell }) => renderProjectSettings(view, desktopShell, primitives),
  update: ({ view, desktopShell }) => renderUpdateSettings(view, desktopShell),
  diagnostics: ({ view, primitives, desktopShell }) => renderDiagnosticsSettings(view, primitives, desktopShell),
};

export function createWorkbenchSettingsRenderer(primitives: SettingsRenderPrimitives) {
  const { readText, escapeHtml, icon, htmlLang, controlTokenMeta, renderIconSprite,
    withDesktopQuery, settingsContextHref, renderSettingsNavigation,
    themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, visualFoundationClientScript: VISUAL_FOUNDATION_CLIENT_SCRIPT } = primitives;
function renderMolisWorkSettings(view: MolisWorkSettingsView, controlToken = "", desktopShell = false): string {
  const appearance = primitives.appearance?.current();
  const capabilities = view.capabilities ? createCapabilitiesRenderer(primitives, view.capabilities, view.context_project ?? null, view.projects, desktopShell) : undefined;
  const pluginPage = findPluginSettingsNavItem(view.section);
  const declared = platformSettingsPage(view.section);
  const title = declared?.title ? uiText.text(declared.title)
    : pluginPage?.label ?? view.dynamic_plugin_settings?.find(item => item.section_id === view.section)?.label ?? groupedGlobalSettingsSections().flatMap(group => group.sections).find(section => section.id === view.section)?.label ?? view.section;
  const contextProject = view.context_project ?? null;
  const settingsPath = settingsContextHref(`/settings/${encodeURIComponent(view.section)}`, contextProject, desktopShell);
  const rawReturnHref = contextProject ? `/projects/${encodeURIComponent(contextProject.project_id)}/` : "/";
  const returnHref = desktopShell ? withDesktopQuery(rawReturnHref) : rawReturnHref;
  const projectManager = view.section === "projects";
  // The row lit in the directory: a page's own, or the row a page without one opens under (全部能力 under 能力包, 服务连接 by its id).
  const navRow = declared ? (declared.row ? declared.id : declared.under ?? declared.id) : view.section;
  const drawn = declared ? PLATFORM_SETTINGS_PAGES[settingsSectionPage(declared)]({ view, primitives, capabilities, contextProject, settingsPath, desktopShell }) : view.plugin_settings_html ?? "";
  // A page without a row of its own says where it sits: 能力包 › 提示词, 诊断 › 调用记录.
  const parent = declared?.under ? platformSettingsPage(declared.under) : undefined;
  const content = parent?.row ? renderBreadcrumb({ className: "settings-breadcrumb", items: [
    { label: uiText.text(parent.row.label), href: settingsContextHref(`/settings/${encodeURIComponent(parent.id)}`, contextProject, desktopShell) }, { label: title }] }) + drawn : drawn;
  return `<!doctype html>
<html lang="${escapeHtml(htmlLang())}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${NO_FAVICON_LINK}${controlTokenMeta(controlToken)}<title>${escapeHtml(title)} · ${uiText("workbench.settings-renderer.molis-work-settings")}</title><script>${THEME_BOOTSTRAP_SCRIPT}</script><link rel="stylesheet" href="/assets/molis-work-settings.css">${pluginSettingsStyleLinks(pluginPage?.contribution_id ?? "")}${appearanceHead(appearance)}</head>
<body${primitives.accountRegistration ? ACCOUNT_REGISTRATION_BODY : ''} class="settings-page project-preferences-page global-preferences-page" data-settings-section="${escapeHtml(view.section)}" data-desktop-shell="false"${desktopShell ? ' data-native-desktop="true"' : ""}>
  ${renderIconSprite()}
  <header class="project-preferences-chrome"${desktopShell ? ' data-tauri-drag-region="deep"' : ""}><span>${projectManager ? uiText("workbench.settings-renderer.project-management") : uiText("workbench.settings-renderer.global-settings")}</span><a href="${escapeHtml(returnHref)}" aria-label="${uiText("workbench.settings-renderer.close-global-settings")}">${icon("x")}</a></header>
  <main class="settings-shell${projectManager ? " settings-shell--standalone" : ""}">
    ${projectManager ? "" : renderSettingsNavigation(navRow, contextProject, desktopShell, view.projects, view.shown_plugins, view.dynamic_plugin_settings)}
    <div class="settings-content">${withSettingsHelp(platformSettingsHelp(view.section), content)}</div>
  </main>
  ${renderRuntimePlanDialog({ readText, icon })}
  <div class="mw-toast toast" data-settings-toast role="status" aria-live="polite"></div>${renderAppearanceNotice(appearance)}${renderShellEnvironmentBadge(primitives.environmentName?.())}
  ${settingsText(pluginPage, primitives.catalogTextPacks)}${renderLanguageHead(htmlLang())}<script>${UI_REQUEST_CLIENT_SCRIPT}${SETTINGS_CLIENT_SCRIPT}${view.section === "sync" ? ACCOUNT_CLIENT_SCRIPT : ""}${view.section === "judgment-rules" ? FUNCTIONS_SYSTEM_CLIENT_SCRIPT : ""}${VISUAL_FOUNDATION_CLIENT_SCRIPT}</script>${view.section === "authorizations" ? '<script defer src="/assets/molis-work-capabilities.js"></script>' : ""}${appearanceClientTag(appearance)}
</body></html>`;
}


  return renderMolisWorkSettings;
}
