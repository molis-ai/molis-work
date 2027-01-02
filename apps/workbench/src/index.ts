// What the product takes from the Workbench: apps/local-host and its renderers/routes. What only tests take is in `testing.ts` (`./testing`).
export {
  renderMolisWorkPluginBaseStylesheet,
  renderMolisWorkRichTextClientScript,
  renderMolisWorkMainlineClientScript,
  renderMolisWorkPublishingClientScript,
  renderMolisWorkCarryClientScript,
  renderMolisWorkNoteClientScript,
  renderMolisWorkMakeClientScript,
  renderMolisWorkSetupSaveClientScript,
  platformSurfaceClientScript,
  renderMolisWorkAssistantSubtasksClientScript,
} from "./page-assets.js";
export type { WorkbenchAppearancePorts } from "./settings-appearance.js";
export { renderPluginDocumentShell, type SideViewDocumentInput } from "./side-view-document.js";
export { renderHomePluginPage } from "./home-plugin-page.js";
export { renderMolisWorkCapabilitiesClientScript, settingsClientAsset } from "./browser-assets.js";
export type { MolisWorkOnboardingRenderOptions } from "./onboarding-renderer.js";
export type {
  SettingsEditor,
  DynamicPluginSettingsNavItem,
  WebSettingsProject,
  WebInstallationDiagnostics,
  WebPeriodicTask,
  WebPartitionStorageUse,
  WebPluginStorageUse,
  WebStorageUse,
  MolisWorkSettingsView,
} from "./settings-view.js";
export { hostSettingsSectionLabel, type WebProjectNavigation } from "./settings-navigation.js";
export { checksAddress, manifestSettingsViews, type ManifestSettingsViewDescriptor } from "./plugin-settings-catalog.js";
export {
  ARRIVAL_CLIENT_SCRIPT,
  renderMolisWorkChooserSearchClientScript,
  renderPersonalAccountEntry,
  renderAccountSameOriginEntry,
  type ChooserArrival,
} from "./arrival/shell.js";
export { PROJECT_LINE_ROWS, projectLineNow, projectLineRunning, renderProjectLine } from "./arrival/project-line.js";
export { otherMatter, placeOf as matterPlaceOf } from "./matters-words.js";
export type { CapabilitiesView, CapabilitySection } from "./settings-capability-library.js";
export { renderMcpAccessRows, type McpAccessModel, type McpAccessEntry } from "./settings-runtimes.js";
export type { MolisWorkWebView, PreparedStageView } from "./document-shell.js";
export type { PluginRestartOffer, UnavailablePluginStage, OwnerUnavailableCard } from "./unavailable-plugin-stage.js";
export {
  createWorkbenchLocale,
  DEFAULT_WEB_LOCALE,
  LOCALE_COOKIE,
  LOCALE_SWITCH_STYLES,
  WEB_LOCALES,
  webLanguage,
  type WebLocale,
  type WebLocalePreference,
} from "./i18n.js";
export { WORKBENCH_LANGUAGES, workbenchPlatformText, workbenchLanguageResource } from "./language-resource.js";
export { provideAssistantShown } from "./assistant-shown.js";
export { installCatalogTextScope } from "./plugin-text.js";
export { artifactWorkbench, createWorkbenchUiHost } from "./ui-composition.js";
export type { ProjectSettingsFoldId } from "./project-settings-folds.js";
export {
  createWorkbenchRenderer,
  type WorkbenchRendererPorts,
  type WorkbenchRenderer,
  renderOwnerUnavailablePage,
} from "./renderer.js";
export { pluginTabTitles } from "./plugin-catalog.js";
export { HOST_FRAMED_SURFACES } from "./host-surfaces.js";
export { sanitizePluginDirectory, type PluginDirectoryEntry, pluginFrameDeclarations } from "./plugin-directory.js";
export {
  viewContributionId,
  stageContributionId,
  stageOpeningView,
  stageDataAction,
  stageObjectAction,
  stageSurfaceDescriptors,
  stageDataInput,
  renderStagePage,
  type RenderedStagePage,
  renderPluginFrameClientScript,
  renderSandboxPreviewClientScript,
  renderPluginFrameSurface,
} from "./declared-stages.js";
export { renderAgentReviewRecovery } from "./agent-review-diff.js";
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
export {
  pluginWorkbenchPacks,
  pluginFrameServedStylesheet,
  pluginWorkbenchClientAsset,
  INSTALLED_PLUGIN_PAGE_CLASS,
} from "./plugin-workbench.js";
export {
  PLATFORM_PROJECT_SETTINGS_REGISTRY,
  platformSettingsAt,
  type PlatformSettingsPage,
} from "./platform-settings-registry.js";
export { PERMISSION_WORDS, permissionTarget, permissionWords } from "./permission-words.js";
export { UNREADABLE_PACKAGE } from "./unreadable-package.js";
export {
  renderMolisWorkMemorySettingsClientScript,
  renderMolisWorkKnowledgeClientScript,
  renderMolisWorkKitClientScript,
  renderMolisWorkWorkRecordsClientScript,
  renderMolisWorkEvaluationClientScript,
} from "./settings-capability-tabs.js";
export {
  assistantCitedMaterials,
  assistantTextHtml,
  assistantTextStream,
  assistantAskedFromHtml,
  assistantReviewHtml,
  assistantUnsettledHtml,
} from "./scripts/client/assistant-island.js";
export { connectionNeedHtml, type ConnectionNeedView } from "./connection-need-card.js";
export { renderPluginRail } from "./immersive-shell.js";
