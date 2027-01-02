import { assistantSymbol } from "./assistant-face.js";
import { assistantShown } from "./assistant-shown.js";
import { escapeHtml, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { COPY_FEEDBACK_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, DEVICE_PREFERENCES_CLIENT_SCRIPT, renderIconSprite as renderIcons, THEME_BOOTSTRAP_SCRIPT as BASE_THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { createWorkbenchShellPageRenderer } from "./shell-page-renderer.js";
import { createWorkbenchOnboardingRenderer } from "./onboarding-renderer.js";
import {
  renderMolisWorkArrivalStylesheet as renderArrivalCss,
  renderMolisWorkPluginBaseStylesheet as renderPluginBaseCss,
  renderMolisWorkSettingsStylesheet as renderSettingsCss,
  renderMolisWorkWorkbenchClientScript as renderWorkbenchClient,
  renderMolisWorkWorkbenchStylesheet as renderWorkbenchCss,
} from "./page-assets.js";
import { createWorkbenchProjectChooserRenderer, renderServiceUnavailablePage } from "./arrival/shell.js";
import { createWorkbenchProjectSettingsPages, type ProjectSettingsPagePorts } from "./project-settings-pages.js";
import { controlTokenMeta, createRendererHelpers, createWorkbenchDocumentRenderer, renderWorkbenchDocument, type MolisWorkWebView, type RendererLocale } from "./document-shell.js";
import { createWorkbenchSettingsNavigation } from "./settings-navigation.js";
import { createWorkbenchSettingsRenderer } from "./settings-renderer.js";
import { renderSideViewDocument as renderSideView, type SideViewDocumentInput } from "./side-view-document.js";
import { appearanceHead, type WorkbenchAppearancePorts } from "./settings-appearance.js";
import { OWNER_UNAVAILABLE_COPY_CLIENT_SCRIPT } from "./browser-assets.js";
import { renderOwnerUnavailableCard, type OwnerUnavailableCard } from "./unavailable-plugin-stage.js";
/** The page's icons, the person's own Assistant among them. */
const renderIconSprite = () => renderIcons(assistantSymbol(assistantShown()));

export interface WorkbenchRendererPorts {
  locale: RendererLocale;
  /** The desktop shell's page script: it marks the app's own window and does nothing in a browser. */
  desktop: { bootstrapScript: string };
  /** The installation account owner registers every editable page before it can receive input. */
  accountRegistration?: boolean;
  /** Active non-production environment badge displayed by the shell when running in dev or test. */
  environmentName?(): "dev" | "test" | undefined;
  appearance?: WorkbenchAppearancePorts;
  projectDeletionLabels?(projectId: string): readonly string[];
  catalogTextPacks: ProjectSettingsPagePorts["catalogTextPacks"];
}

/** Compose application pages from registered UI owners; request state belongs to the Host. */
export function createWorkbenchRenderer(ports: WorkbenchRendererPorts) {
  const { readText, currentLocale, htmlLang, dateTimeLocale, localeSwitchHref } = ports.locale;
  const { bootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } = ports.desktop;
  const helpers = createRendererHelpers({ readText, dateTimeLocale });
  const { prefixLocalLinks } = helpers;
  const THEME_BOOTSTRAP_SCRIPT = `${BASE_THEME_BOOTSTRAP_SCRIPT}${NATIVE_DESKTOP_BOOTSTRAP_SCRIPT}`;
  const accountRegistration = ports.accountRegistration ?? false;

  const { settingsContextHref, renderProjectPanel, renderSettingsNavigation, renderProjectSettingsNavigation } = createWorkbenchSettingsNavigation({ readText, escapeHtml, icon });

  const projectChooserRenderer = createWorkbenchProjectChooserRenderer({ readText, escapeHtml, icon, htmlLang, renderIconSprite, controlTokenMeta, themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, accountRegistration, environmentName: ports.environmentName, appearance: ports.appearance });

  const { renderMolisWorkProjectIndex } = projectChooserRenderer;

  const renderMolisWorkSettings = createWorkbenchSettingsRenderer({
    readText, escapeHtml, icon, currentLocale, localeSwitchHref, htmlLang, controlTokenMeta, renderIconSprite,
    catalogTextPacks: ports.catalogTextPacks,
    settingsContextHref, renderSettingsNavigation, accountRegistration, environmentName: ports.environmentName, appearance: ports.appearance, projectDeletionLabels: ports.projectDeletionLabels,
    themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, visualFoundationClientScript: VISUAL_FOUNDATION_CLIENT_SCRIPT,
  });

  const renderMolisWorkOnboarding = createWorkbenchOnboardingRenderer({
    catalogTextPacks: ports.catalogTextPacks,
    readText, escapeHtml, htmlLang, controlTokenMeta, icon, renderIconSprite,
    nativeDesktopBootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, accountRegistration, environmentName: ports.environmentName, appearance: ports.appearance,
  });

  const { renderMolisWorkProjectSettingsHub, renderMolisWorkProjectGeneralSettings, renderMolisWorkProjectSettings, renderMolisWorkProjectGuidanceSettings } = createWorkbenchProjectSettingsPages({
    readText, escapeHtml, icon, htmlLang, controlTokenMeta, renderIconSprite, accountRegistration, environmentName: ports.environmentName,
    themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, visualFoundationClientScript: VISUAL_FOUNDATION_CLIENT_SCRIPT,
    navigation: { renderProjectSettingsNavigation }, appearance: ports.appearance, projectDeletionLabels: ports.projectDeletionLabels,
    catalogTextPacks: ports.catalogTextPacks, formatDate: helpers.formatDate,
  });

  const { renderMolisWorkWeb } =
    createWorkbenchShellPageRenderer<MolisWorkWebView>({
      catalogTextPacks: ports.catalogTextPacks,
      readText, escapeHtml, icon, htmlLang, controlTokenMeta, themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT,
      renderIconSprite, prefixLocalLinks, renderWorkbenchDocument: createWorkbenchDocumentRenderer(accountRegistration, ports.environmentName),
      renderProjectPanel,
      appearance: ports.appearance, projectDeletionLabels: ports.projectDeletionLabels,
    });
  return {
    renderMolisWorkProjectIndex,
    renderMolisWorkSettings,
    renderMolisWorkOnboarding,
    renderServiceUnavailablePage: (): string => renderServiceUnavailablePage(htmlLang()),
    renderMolisWorkProjectSettingsHub,
    renderMolisWorkProjectGeneralSettings,
    renderMolisWorkProjectSettings,
    renderMolisWorkProjectGuidanceSettings,
    renderMolisWorkWorkbenchStylesheet: (): string => renderWorkbenchCss(),
    renderMolisWorkPluginBaseStylesheet: (): string => renderPluginBaseCss(),
    renderMolisWorkArrivalStylesheet: (): string => renderArrivalCss(),
    renderMolisWorkSettingsStylesheet: (): string => renderSettingsCss(),
    renderMolisWorkWorkbenchClientScript: (): string => renderWorkbenchClient(),
    renderMolisWorkWeb,
    /** A closed or removed panel has no client or page session. It still shares the device theme. */
    renderUnavailableSideView: (slot: "home" | "side"): string => renderWorkbenchDocument({
      lang: htmlLang(), title: "",
      head_html: `<script>${BASE_THEME_BOOTSTRAP_SCRIPT}</script><link rel="stylesheet" href="/assets/molis-work-workbench.css">${appearanceHead(ports.appearance?.current())}`,
      body_html: `<p role="status" style="margin:16px;color:var(--ink-soft)">${escapeHtml(uiText.text(slot === "home" ? "workbench.home.view-gone" : "workbench.project-platform-routes.side-panel-content-gone-plugin-may-have-been"))}</p><script>${DEVICE_PREFERENCES_CLIENT_SCRIPT}</script>`,
    }, { languageScript: false }),
    /** One plugin tab of the side panel, or null when that view is not declared by a plugin enabled here. */
    renderSideViewDocument: (input: Omit<SideViewDocumentInput, "lang" | "headHtml" | "themeBootstrapScript" | "translate"> & { controlToken: string }): string | null =>
      renderSideView({ ...input, accountRegistration, lang: htmlLang(), headHtml: controlTokenMeta(input.controlToken), themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, translate: readText, appearance: ports.appearance?.current() }),
  };
}

export type WorkbenchRenderer = ReturnType<typeof createWorkbenchRenderer>;

/**
 * A page for a part that has no page of its own to hold the card: the project list, a whole project, the Home plugin ledger. It has no
 * plugin client, snapshot or execution authority. `membership` is the stored display projection, given only for the Home plugin ledger,
 * whose page also lists the project's saved plugins and the Home plugins it stopped.
 */
export function renderOwnerUnavailablePage(input: {
  project: { project_id: string; display_name: string } | null;
  card: OwnerUnavailableCard;
  membership?: ProjectPluginMembership;
}, locale: { readText(text: string, values?: Record<string, string | number>): string; htmlLang(): string; desktop: WorkbenchRendererPorts["desktop"] }): string {
  const membership = input.membership;
  const members = membership ? [...new Set(membership.plugins)].map((pluginId, index) =>
    `<li data-stored-project-plugin="${escapeHtml(pluginId)}">${escapeHtml(uiText.text("workbench.plugin-store-unavailable.saved-project-plugin", { number: index + 1 }))}</li>`).join("") : "";
  const statuses = membership ? `<p data-home-plugin-unavailable="workbench">${escapeHtml(uiText.text("workbench.plugin-store-unavailable.home-plugin-store-unavailable"))}</p>` : "";
  const saved = membership && input.project ? `<section><h2>${escapeHtml(uiText.text("workbench.plugin-store-unavailable.saved-project-plugins"))}</h2>${members ? `<ul>${members}</ul>` : `<p>${escapeHtml(uiText.text("workbench.plugin-store-unavailable.no-saved-project-plugins"))}</p>`}</section>` : "";
  const back = uiText.text("workbench.plugin-store-unavailable.back-projects");
  return renderWorkbenchDocument({
    lang: locale.htmlLang(), title: uiText.text("workbench.owner-unavailable.title", { part: input.card.title }),
    head_html: `<script>${BASE_THEME_BOOTSTRAP_SCRIPT}${locale.desktop.bootstrapScript}${COPY_FEEDBACK_CLIENT_SCRIPT}${FEEDBACK_CLIENT_SCRIPT}${OWNER_UNAVAILABLE_COPY_CLIENT_SCRIPT}</script><link rel="stylesheet" href="/assets/molis-work-settings.css"><style>body[data-owner-unavailable-page] .mw-btn { min-height: var(--control-h); min-width: var(--control-h); }</style>`,
    body_attributes: { class: "settings-page project-preferences-page global-preferences-page", "data-owner-unavailable-page": true,
      "data-copied": uiText.text("common.request-client.copied"), "data-copy-failed": uiText.text("common.request-client.could-not-copy"),
      ...(membership ? { "data-home-plugin-store-unavailable": true } : {}),
      "data-desktop-shell": "false", style: "--control-h:44px" },
    body_html: `${renderIconSprite()}<header class="project-preferences-chrome" data-tauri-drag-region="deep"><span>${escapeHtml(input.project?.display_name ?? "Molis Work")}</span><a class="mw-btn mw-btn--ghost mw-btn--icon-only" href="/" aria-label="${escapeHtml(back)}" title="${escapeHtml(back)}">${icon("x")}</a></header>
      <main class="settings-shell settings-shell--standalone"><div class="settings-content" style="overflow-wrap:anywhere;min-width:0">
        ${renderOwnerUnavailableCard(input.card)}
        ${saved}
        ${statuses}
      </div></main>`,
  }, { languageScript: false });
}
