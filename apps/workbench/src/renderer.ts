import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderIconSprite, THEME_BOOTSTRAP_SCRIPT as BASE_THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { createWorkbenchShellPageRenderer } from "./shell-page-renderer.js";
import { createWorkbenchOnboardingRenderer } from "./onboarding-renderer.js";
import {
  renderMolisWorkArrivalStylesheet as renderArrivalCss,
  renderMolisWorkPluginBaseStylesheet as renderPluginBaseCss,
  renderMolisWorkSettingsStylesheet as renderSettingsCss,
  renderMolisWorkWorkbenchClientScript as renderWorkbenchClient,
  renderMolisWorkWorkbenchStylesheet as renderWorkbenchCss,
} from "./page-assets.js";
import type { MolisWorkWebView } from "./page-view.js";
import { createWorkbenchProjectChooserRenderer } from "./arrival/chooser.js";
import { renderServiceUnavailablePage } from "./arrival/shell.js";
import { createWorkbenchProjectSettingsPages, type ProjectSettingsPagePorts } from "./project-settings-pages.js";
import { controlTokenMeta as pageSessionMeta, createRendererHelpers, type RendererLocale } from "./renderer-helpers.js";
import { createWorkbenchSettingsNavigation } from "./settings-navigation.js";
import { createWorkbenchSettingsRenderer } from "./settings-renderer.js";
import { createWorkbenchStageRenderers } from "./stage-renderers.js";
import { createWorkbenchDocumentRenderer } from "./document-shell.js";
import { renderSideViewDocument as renderSideView, type SideViewDocumentInput } from "./side-view-document.js";
import type { WorkbenchAppearancePorts } from "./appearance-document.js";
export interface WorkbenchRendererPorts {
  locale: RendererLocale;
  desktop: { appendDesktopQueryToLocalHrefs(html: string): string; withDesktopQuery(path: string): string; bootstrapScript: string };
  /** The installation account owner registers every editable page before it can receive input. */
  accountRegistration?: boolean;
  localWorkbench?: boolean;
  /** Active non-production environment badge displayed by the shell when running in dev or test. */
  environmentName?(): "dev" | "test" | undefined;
  appearance?: WorkbenchAppearancePorts;
  projectDeletionLabels?(): readonly string[];
  catalogTextPacks: ProjectSettingsPagePorts["catalogTextPacks"];
}

/** Compose application pages from registered UI owners; request and desktop state belong to the Host. */
export function createWorkbenchRenderer(ports: WorkbenchRendererPorts) {
  const { readText, currentLocale, htmlLang, dateTimeLocale, listJoin, localeSwitchHref } = ports.locale;
  const { appendDesktopQueryToLocalHrefs, withDesktopQuery, bootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT } = ports.desktop;
  const helpers = createRendererHelpers({ readText, dateTimeLocale, appendDesktopQueryToLocalHrefs });
  const { prefixLocalLinks } = helpers;
  const THEME_BOOTSTRAP_SCRIPT = `${BASE_THEME_BOOTSTRAP_SCRIPT}${NATIVE_DESKTOP_BOOTSTRAP_SCRIPT}`;
  const accountRegistration = ports.accountRegistration ?? false;
  const controlTokenMeta = (token: string) => pageSessionMeta(token) +
    (ports.localWorkbench ? '<meta name="molis-local-workbench" content="true">' : '');

  const { settingsContextHref, renderProjectSwitcher, renderProjectCorner, renderDesktopProjectChrome, renderSettingsNavigation, renderProjectSettingsNavigation } = createWorkbenchSettingsNavigation({ readText, escapeHtml, icon, withDesktopQuery });
  const stages = createWorkbenchStageRenderers({ readText, dateTimeLocale, currentLocale, listJoin, helpers, withDesktopQuery, settingsContextHref });

  const projectChooserRenderer = createWorkbenchProjectChooserRenderer({ readText, escapeHtml, icon, withDesktopQuery, htmlLang, renderIconSprite, controlTokenMeta, themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, visualFoundationClientScript: VISUAL_FOUNDATION_CLIENT_SCRIPT, dateTimeLocale, accountRegistration, environmentName: ports.environmentName, appearance: ports.appearance });

  const { renderMolisWorkProjectIndex, renderProjectBrief: renderMolisWorkProjectBrief } = projectChooserRenderer;

  const renderMolisWorkSettings = createWorkbenchSettingsRenderer({
    readText, escapeHtml, icon, currentLocale, localeSwitchHref, htmlLang, controlTokenMeta, renderIconSprite,
    catalogTextPacks: ports.catalogTextPacks,
    withDesktopQuery, settingsContextHref, renderSettingsNavigation, accountRegistration, environmentName: ports.environmentName, appearance: ports.appearance, projectDeletionLabels: ports.projectDeletionLabels,
    themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, visualFoundationClientScript: VISUAL_FOUNDATION_CLIENT_SCRIPT,
  });

  const renderMolisWorkOnboarding = createWorkbenchOnboardingRenderer({
    catalogTextPacks: ports.catalogTextPacks,
    readText, escapeHtml, htmlLang, controlTokenMeta, withDesktopQuery, icon, renderIconSprite,
    nativeDesktopBootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT, accountRegistration, environmentName: ports.environmentName, appearance: ports.appearance,
  });

  const { renderMolisWorkProjectSettingsHub, renderMolisWorkProjectGeneralSettings, renderMolisWorkProjectSettings, renderMolisWorkProjectGuidanceSettings } = createWorkbenchProjectSettingsPages({
    readText, escapeHtml, icon, htmlLang, controlTokenMeta, renderIconSprite, withDesktopQuery, accountRegistration, environmentName: ports.environmentName,
    themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, visualFoundationClientScript: VISUAL_FOUNDATION_CLIENT_SCRIPT,
    navigation: { renderProjectSettingsNavigation }, appearance: ports.appearance, projectDeletionLabels: ports.projectDeletionLabels,
    catalogTextPacks: ports.catalogTextPacks, formatDate: helpers.formatDate,
  });

  const { renderMolisWorkWeb } =
    createWorkbenchShellPageRenderer<MolisWorkWebView>({
      catalogTextPacks: ports.catalogTextPacks,
      readText, escapeHtml, icon, htmlLang, controlTokenMeta, themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT,
      renderIconSprite, prefixLocalLinks, renderWorkbenchDocument: createWorkbenchDocumentRenderer(accountRegistration, ports.environmentName),
      renderDesktopProjectChrome, renderProjectSwitcher, renderProjectCorner,
      stageModel: stages.declaredStageModel, appearance: ports.appearance, projectDeletionLabels: ports.projectDeletionLabels,
    });
  return {
    renderMolisWorkProjectIndex,
    renderMolisWorkProjectBrief,
    renderMolisWorkSettings,
    stageFragmentModel: stages.stageFragmentModel,
    declaredStageFragment: stages.declaredStageFragment,
    declaredPageSurface: stages.declaredPageSurface,
    renderMolisWorkOnboarding,
    renderServiceUnavailablePage: (desktopShell: boolean): string => renderServiceUnavailablePage(htmlLang(), desktopShell),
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
    declaredStageModel: stages.declaredStageModel,
    /** One plugin tab of the side panel, or null when that view is not declared by a plugin enabled here. */
    renderSideViewDocument: (input: Omit<SideViewDocumentInput, "lang" | "headHtml" | "themeBootstrapScript" | "translate"> & { controlToken: string }): string | null =>
      renderSideView({ ...input, accountRegistration, lang: htmlLang(), headHtml: controlTokenMeta(input.controlToken), themeBootstrapScript: THEME_BOOTSTRAP_SCRIPT, translate: readText, appearance: ports.appearance?.current() }),
  };
}

export type WorkbenchRenderer = ReturnType<typeof createWorkbenchRenderer>;
