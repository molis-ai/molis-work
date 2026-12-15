export { renderMolisWorkPluginBaseStylesheet, workbenchClientSource } from "./page-assets.js";
export type { WorkbenchAppearancePorts } from "./appearance-document.js";
export type { SideViewDocumentInput } from "./side-view-document.js";
export { renderHomePluginPage } from "./home-plugin-page.js";
export { CLIENT_SCRIPT, STYLES } from "./browser-assets.js";
export { ASSISTANT_RECEIPTS_FACTORY_SCRIPT } from "./scripts/client/assistant-send.js";
export { PANE_MESSAGES_SCRIPT, SIDE_FORWARD_SCRIPT } from "./scripts/client/pane-messages.js";
export { CONTEXT_ACTIONS_FACTORY_SCRIPT } from "./scripts/client/context-actions.js";
export { CARD_TARGET_ASK_SCRIPT } from "./scripts/client/context-card-target.js";
export { ASSISTANT_WORK_OBJECTS_FACTORY_SCRIPT } from "./scripts/client/assistant-work-objects.js";
export { WORK_RECORDS_FACTORY_SCRIPT } from "./scripts/client/work-records.js";
export { ASSISTANT_STEP_ROW_FACTORY_SCRIPT, ASSISTANT_THREAD_REPLY_SCRIPT } from "./scripts/client/assistant-step-row.js";
export type { MolisWorkOnboardingRenderOptions } from "./onboarding-renderer.js";
export type { WebProjectNavigation, WebSettingsSection } from "./settings-navigation.js";
export { listPluginSettingsNavItems, findPluginSettingsNavItem, manifestSettingsViews, pluginSettingsDataAction, pluginSettingsNavItemsFrom, type ManifestSettingsViewDescriptor } from "./plugin-settings-catalog.js";
export type { ChooserArrival } from "./arrival/chooser.js";
export { composeProjectBrief, summarizeProjectBrief, type BriefEvent, type BriefProgressItem, type ProjectBriefInput, type ProjectBriefModel, type ProjectBriefSummary } from "./arrival/project-brief.js";
export type { DynamicPluginSettingsNavItem, WebSettingsProject, WebInstallationDiagnostics, WebPeriodicTask, MolisWorkSettingsView } from "./settings-view.js";
export type { CapabilitiesView, CapabilitySection } from "./settings-capability-library.js";
export { renderMcpAccessRows, type McpAccessModel, type McpAccessEntry } from "./mcp-access.js";
export type { MolisWorkWebView, PreparedStageView } from "./page-view.js";
export type { PluginRestartOffer, UnavailablePluginStage } from "./unavailable-plugin-stage.js";
export { createWorkbenchLocale, DEFAULT_WEB_LOCALE, LOCALE_COOKIE, LOCALE_SWITCH_STYLES, WEB_LOCALES, webLanguage, type WebLocale, type WebLocalePreference } from "./i18n.js";
export { WORKBENCH_LANGUAGES, workbenchPlatformText } from "./platform-languages.js";
export { workbenchLanguageResource } from "./language-resource.js";
export { installCatalogTextScope } from "./plugin-text.js";
export {
  artifactWorkbench,
  createArtifactReferenceRenderer,
  createWorkbenchUiHost,
  mountContributionsOf,
  renderPluginSettingsContribution,
  renderWorkbenchDocument,
  WORKBENCH_UI_SLOTS,
} from "./ui-composition.js";
export { renderWorkbenchRefreshDocument } from "./document-shell.js";
export type { ProjectSettingsFoldId } from "./project-settings-folds.js";
export { createWorkbenchRenderer, type WorkbenchRendererPorts, type WorkbenchRenderer } from "./renderer.js";
export { renderAssistantNoticeText, renderAssistantSavedText } from "./assistant-text-html.js";
export { readAssistantReviewWords } from "./assistant-review-html.js";
export { BUILTIN_PLUGIN_CATALOG, hostSurfaceDirectory, manifestFor, pluginMarketCards, pluginTabTitles, islandEntries, railEntries, settingsEntries, sideOpenedPlugins, sideOpenedItemPlugins, sidePlaces, creatableKinds, builtinPluginDirectory, pluginDirectoryFor, extendPluginIds } from "./plugin-catalog.js";
export { HOST_FRAMED_SURFACES } from "./host-surfaces.js";
export { clientPluginDirectory, renderPluginDirectoryData, renderPluginTabTitlesData, sanitizePluginDirectory, scriptJson, type PluginDirectoryEntry } from "./plugin-directory.js";
export { viewContributionId, stageContributionId, stageOpeningView, stageDataAction, stageObjectAction, stageSurfaceDescriptors, stageDataInput, renderStagePage, type RenderedStagePage } from "./declared-stages.js";
export { BUILTIN_PLUGIN_WORKBENCH, pluginWorkbenchPacks } from "./plugin-workbench.js";
export type { BuiltinPluginWorkbenchPack } from "./plugin-workbench.js";
export { renderAgentReviewRecovery } from "./agent-review-recovery.js";
export {
  isDecidable,
  isReviewDocumentReadable,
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
  type ModelTemplateChoice,
  type ModelSettingsPrimitives,
} from "./settings-models.js";

export { deferredSurfaceClients, pluginFrameServedStylesheet, pluginOnDemandStylesheet, pluginSurfaceClients, pluginWorkbenchClientAsset } from "./plugin-workbench.js";
export { pluginSettingsStyleLinks } from "./plugin-workbench.js";
export { SETTINGS_DIRECTORY_FACTORY_SCRIPT } from "./scripts/client/settings-directory.js";
// The return trips' checks and their one writer (specs/draft-and-return §2), for the unit tests of S-return-trip-*.
export {
  RETURN_TRIP_RULES, createReturnOwner, needOfAddress, placeOf, readReturnTrips, returnGo, returnLanding, returnLink, returnTrip, startReturnWindow,
  type ReturnTrip, type ReturnOwnerEnv, type ReturnStorage, type ReturnPlaceRoot,
} from "./browser/return-trips.js";
export { HOME_MODEL_SETTINGS_CLIENT_SCRIPT } from "./scripts/home-model-settings.js";
export {
  HOME_SETTINGS_QUERY_EXTRAS,
  PROJECT_ID_HASH_SECTION,
  PROJECT_SETTINGS_QUERY_EXTRAS,
  SETTINGS_ADDRESS_DEFAULTS,
} from "./settings-address-params.js";
export { renderMolisWorkCapabilitiesClientScript } from "./scripts/capabilities-client.js";
export { writeCheckerFromFields, writeCheckerFieldsOf, writeCheckersAfter } from "./scripts/write-checkers.js";
export { PERMISSION_WORDS, permissionTarget, permissionWords } from "./permission-words.js";
export { connectorSwitchLeft } from "./scripts/connector-replacement.js";
export { settingsClientAsset } from "./scripts/settings.js";
export { renderMolisWorkMemorySettingsClientScript } from "./settings-memory.js";
export { renderMolisWorkKnowledgeClientScript } from "./settings-knowledge.js";
export { renderMolisWorkMainlineClientScript } from "./page-assets.js";
export { renderMolisWorkKitClientScript } from "./settings-kit.js";
export { renderMolisWorkWorkRecordsClientScript } from "./settings-work-records.js";
export { renderMolisWorkChooserSearchClientScript } from "./arrival/chooser-search.js";
export { renderCharacters } from "./characters/ui.js";
export { platformSurfaceClientScript } from "./platform-surfaces.js";
export { INSTALLED_PLUGIN_PAGE_CLASS, renderInstalledPluginBody, renderMolisWorkInstalledPluginStylesheet } from "./installed-plugin/client-asset.js";

export { assistantTextHtml, assistantReviewHtml } from "./scripts/client/assistant-island.js";
export { connectionNeedHtml, isConnectionLoginUrl, type ConnectionNeedView } from "./connection-need-card.js";

export {PERSONAL_ACCOUNT_CLIENT_SCRIPT} from './scripts/personal-account.js';
export {renderPersonalAccountEntry,renderAccountSameOriginEntry} from './arrival/shell.js';
export { renderPluginFrameClientScript, renderPluginFrameSurface } from "./plugin-frame.js";
export { renderPluginDocumentShell } from "./plugin-document-shell.js";
export { renderOwnerUnavailablePage } from "./owner-unavailable.js";
export { renderOwnerUnavailableCard, type OwnerUnavailableCard, type OwnerUnavailableReason } from "./owner-unavailable-card.js";
export { hostSettingsSectionLabel } from "./settings-sections.js";
export { renderPickerExtend, renderPluginMarket, renderPluginRail } from "./immersive-shell.js";
export { artifactReferenceUiContribution, isProjectReference, artifactBrowserUiContribution } from "./artifacts/index.js";

export { accountCacheOwner, ACCOUNT_CACHE_SCOPE_MISSING } from './account-cache-owner.js';
export { pageSessionScope } from './account-cache-key.js';

export { renderMolisWorkAssistantSubtasksClientScript } from "./assistant-subtasks-client.js";
export { PLATFORM_SETTINGS_REGISTRY, MOVED_SETTINGS_ADDRESSES, PLATFORM_PROJECT_SETTINGS_REGISTRY, PLATFORM_SETTINGS_HASHES, PLATFORM_SETTINGS_QUERY, isHostGlobalSettingsSection, platformSettingsAt, type PlatformSettingsPage } from "./platform-settings-registry.js";

export { SYNC_SETTINGS_CLIENT_SCRIPT } from './settings-sync.js';

export { replaceHomeSlice } from "./browser/home-slice.js";
export { matchFileHandlers, dispatchFileHandler } from "./file-handlers.js";
export { TAB_WORKSPACE_FACTORY_SCRIPT } from "./scripts/client/tab-workspace.js";
export { PLUGIN_WORKBENCH_FACTORY_SCRIPT } from "./scripts/client/plugin-workbench.js";
export { SIDE_FILES_FACTORY_SCRIPT, renderSideFiles } from "./side-panel-files.js";

export { reviewDiffFields } from "./agent-review-diff.js";
export { pluginFrameDeclarations } from "./plugin-directory.js";
