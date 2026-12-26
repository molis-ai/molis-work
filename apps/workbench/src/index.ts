export { renderMolisWorkPluginBaseStylesheet, renderMolisWorkRichTextClientScript, workbenchClientSource, renderMolisWorkMainlineClientScript, renderMolisWorkPublishingClientScript, renderMolisWorkCarryClientScript, renderMolisWorkNoteClientScript, renderMolisWorkMakeClientScript, renderMolisWorkSetupSaveClientScript, platformSurfaceClientScript, renderMolisWorkAssistantSubtasksClientScript } from "./page-assets.js";
export type { WorkbenchAppearancePorts } from "./settings-appearance.js";
export type { SideViewDocumentInput } from "./side-view-document.js";
export { renderHomePluginPage } from "./home-plugin-page.js";
export { CLIENT_SCRIPT, STYLES } from "./browser-assets.js";
export type { MolisWorkOnboardingRenderOptions } from "./onboarding-renderer.js";
export type { SettingsEditor, DynamicPluginSettingsNavItem, WebSettingsProject, WebInstallationDiagnostics, WebPeriodicTask, WebPartitionStorageUse, WebPluginStorageUse, WebStorageUse, MolisWorkSettingsView } from "./settings-view.js";
export type { WebProjectNavigation, WebSettingsSection } from "./settings-navigation.js";
export { listPluginSettingsNavItems, findPluginSettingsNavItem, manifestSettingsViews, pluginSettingsNavItemsFrom, type ManifestSettingsViewDescriptor } from "./plugin-settings-catalog.js";
export type { ChooserArrival } from "./arrival/shell.js";
export { composeProjectBrief, type BriefEvent, type BriefProgressItem, type ProjectBriefInput, type ProjectBriefModel, type ProjectBriefSummary } from "./arrival/project-brief.js";
export type { CapabilitiesView, CapabilitySection } from "./settings-capability-library.js";
export { renderMcpAccessRows, type McpAccessModel, type McpAccessEntry } from "./settings-runtimes.js";
export type { MolisWorkWebView, PreparedStageView } from "./document-shell.js";
export type { PluginRestartOffer, UnavailablePluginStage } from "./unavailable-plugin-stage.js";
export { createWorkbenchLocale, DEFAULT_WEB_LOCALE, LOCALE_COOKIE, LOCALE_SWITCH_STYLES, WEB_LOCALES, webLanguage, type WebLocale, type WebLocalePreference } from "./i18n.js";
export { WORKBENCH_LANGUAGES, workbenchPlatformText, workbenchLanguageResource } from "./language-resource.js";
export { ARRIVAL_CLIENT_SCRIPT, renderMolisWorkChooserSearchClientScript, renderPersonalAccountEntry, renderAccountSameOriginEntry } from "./arrival/shell.js";
export { installCatalogTextScope } from "./plugin-text.js";
export {
  artifactWorkbench,
  createWorkbenchUiHost,
  renderPlatformSettingsContribution,
  renderWorkbenchDocument,
  WORKBENCH_UI_SLOTS,
} from "./ui-composition.js";
export type { ProjectSettingsFoldId } from "./project-settings-folds.js";
export { createWorkbenchRenderer, type WorkbenchRendererPorts, type WorkbenchRenderer, renderOwnerUnavailablePage } from "./renderer.js";
export { renderAssistantSavedText } from "./assistant-text-html.js";
export { hostSurfaceDirectory, pluginMarketCards, pluginTabTitles, islandEntries, railEntries, settingsEntries, sideOpenedPlugins, sideOpenedItemPlugins, sidePlaces, pluginDirectoryFor, extendPluginIds } from "./plugin-catalog.js";
export { HOST_FRAMED_SURFACES } from "./host-surfaces.js";
export { clientPluginDirectory, renderPluginDirectoryData, renderPluginTabTitlesData, sanitizePluginDirectory, scriptJson, type PluginDirectoryEntry, pluginFrameDeclarations } from "./plugin-directory.js";
export { viewContributionId, stageContributionId, stageOpeningView, stageDataAction, stageObjectAction, stageSurfaceDescriptors, stageDataInput, renderStagePage, type RenderedStagePage, renderPluginFrameClientScript, renderSandboxPreviewClientScript, renderPlatformFrameSurface, renderPluginFrameSurface } from "./declared-stages.js";
export { refusedAsUnreadable, renderAgentReviewRecovery, reviewDiffFields } from "./agent-review-diff.js";
export {
  isDecidable,
  leakedMarkup,
  renderAgentReviewDocument,
  renderAgentReviewSurface,
  reviewPhase,
  reviewSourceSummary,
  type AgentReviewPrimitives,
  type AgentReviewRow,
} from "./agent-review-surface.js";
export {
  formatContext,
  renderModelSettingsDocument,
  type ModelSettingsModel,
  type ModelSettingsPrimitives,
} from "./settings-models.js";

export { pluginWorkbenchPacks, type PlatformFramePack, deferredSurfaceClients, pluginFrameServedStylesheet, pluginOnDemandStylesheet, pluginSurfaceClients, pluginWorkbenchClientAsset, INSTALLED_PLUGIN_PAGE_CLASS } from "./plugin-workbench.js";
// The return trips' checks and their one writer (specs/draft-and-return §2), for the unit tests of S-return-trip-*.
export {
  RETURN_TRIP_RULES, createReturnOwner, needOfAddress, placeOf, readReturnTrips, returnGo, returnLanding, returnLink, returnTrip, startReturnWindow,
  type ReturnTrip, type ReturnOwnerEnv, type ReturnStorage, type ReturnPlaceRoot,
} from "./browser/return-trips.js";
export { HOME_MODEL_SETTINGS_CLIENT_SCRIPT, settingsClientAsset } from "./scripts/settings.js";
export { HOME_SETTINGS_QUERY_EXTRAS, PROJECT_ID_HASH_SECTION, PROJECT_SETTINGS_QUERY_EXTRAS, SETTINGS_ADDRESS_DEFAULTS, PLATFORM_SETTINGS_REGISTRY, MOVED_SETTINGS_ADDRESSES, PLATFORM_PROJECT_SETTINGS_REGISTRY, PLATFORM_SETTINGS_HASHES, PLATFORM_SETTINGS_QUERY, isHostGlobalSettingsSection, platformSettingsAt, type PlatformSettingsPage } from "./platform-settings-registry.js";
export { renderMolisWorkCapabilitiesClientScript } from "./scripts/capabilities-client.js";
export { writeCheckerFromFields, writeCheckerFieldsOf, writeCheckersAfter } from "./scripts/write-checkers.js";
export { PERMISSION_WORDS, permissionTarget, permissionWords } from "./permission-words.js";
export { connectorSwitchLeft } from "./scripts/connector-replacement.js";
export { renderMolisWorkMemorySettingsClientScript, renderMolisWorkKnowledgeClientScript, renderMolisWorkKitClientScript, renderMolisWorkWorkRecordsClientScript, renderMolisWorkEvaluationClientScript } from "./settings-capability-tabs.js";
export { renderCharacters } from "./characters/ui.js";

export { assistantCitedMaterials, assistantTextHtml, assistantTextStream, assistantReviewHtml, assistantUnsettledHtml } from "./scripts/client/assistant-island.js";
export { connectionNeedHtml, isConnectionLoginUrl, type ConnectionNeedView } from "./connection-need-card.js";

export {PERSONAL_ACCOUNT_CLIENT_SCRIPT} from './scripts/control.js';
export { renderPluginDocumentShell } from "./side-view-document.js";
export { renderOwnerUnavailableCard, type OwnerUnavailableCard, type OwnerUnavailableReason } from "./unavailable-plugin-stage.js";
export { hostSettingsSectionLabel } from "./settings-navigation.js";
export { renderPickerExtend, renderPluginMarket, renderPluginRail } from "./immersive-shell.js";
export { artifactReferenceUiContribution, artifactBrowserUiContribution } from "./artifacts/index.js";

export { accountCacheOwner, ACCOUNT_CACHE_SCOPE_MISSING, pageDraftScope, pageSessionScope } from "./account-cache-key.js";

export { SYNC_SETTINGS_CLIENT_SCRIPT } from './settings-sync.js';

export { replaceHomeSlice } from "./browser/home-slice.js";
export { matchFileHandlers, dispatchFileHandler } from "./file-handlers.js";
export { renderSideFiles } from "./side-panel.js";
