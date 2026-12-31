/** Tests take the Workbench's internal parts one by one through this entry; no product code imports it. */
export { workbenchClientSource } from "./page-assets.js";
export {
  CLIENT_SCRIPT,
  CONTEXT_ONBOARDING_CLIENT,
  HOME_MODEL_SETTINGS_CLIENT_SCRIPT,
  PERSONAL_ACCOUNT_CLIENT_SCRIPT,
  STYLES,
  WEB_SERVICE_SETTINGS_SCRIPT,
} from "./browser-assets.js";
export type { WebSettingsSection } from "./settings-navigation.js";
export {
  listPluginSettingsNavItems,
  findPluginSettingsNavItem,
  pluginSettingsNavItemsFrom,
} from "./plugin-settings-catalog.js";
export {
  renderPlatformSettingsContribution,
  renderWorkbenchDocument,
  WORKBENCH_UI_SLOTS,
} from "./ui-composition.js";
export { renderAssistantSavedText } from "./assistant-text-html.js";
export {
  hostSurfaceDirectory,
  pluginMarketCards,
  islandEntries,
  railEntries,
  settingsEntries,
  sideOpenedPlugins,
  sideOpenedItemPlugins,
  sidePlaces,
  pluginDirectoryFor,
  extendPluginIds,
} from "./plugin-catalog.js";
export {
  clientPluginDirectory,
  renderPluginDirectoryData,
  renderPluginTabTitlesData,
  scriptJson,
} from "./plugin-directory.js";
export { renderPlatformFrameSurface } from "./declared-stages.js";
export {
  type PlatformFramePack,
  deferredSurfaceClients,
  pluginOnDemandStylesheet,
  pluginSurfaceClients,
} from "./plugin-workbench.js";
// The return trips' checks and their one writer (specs/draft-and-return §2), for the unit tests of S-return-trip-*.
export {
  RETURN_TRIP_RULES,
  createReturnOwner,
  needOfAddress,
  placeOf,
  readReturnTrips,
  returnGo,
  returnLanding,
  returnLink,
  returnTrip,
  startReturnWindow,
  type ReturnTrip,
  type ReturnOwnerEnv,
  type ReturnStorage,
  type ReturnPlaceRoot,
} from "./browser/return-trips.js";
export {
  HOME_SETTINGS_QUERY_EXTRAS,
  PROJECT_ID_HASH_SECTION,
  PROJECT_SETTINGS_QUERY_EXTRAS,
  SETTINGS_ADDRESS_DEFAULTS,
  PLATFORM_SETTINGS_REGISTRY,
  PLATFORM_SETTINGS_HASHES,
  PLATFORM_SETTINGS_QUERY,
  isHostGlobalSettingsSection,
} from "./platform-settings-registry.js";
export {
  connectorSwitchLeft,
  createConnectorAuthorizationMonitor,
} from "./scripts/settings-helpers.js";
export { renderCharacters } from "./characters/ui.js";
export { isConnectionLoginUrl } from "./connection-need-card.js";
export { renderOwnerUnavailableCard, type OwnerUnavailableReason } from "./unavailable-plugin-stage.js";
export { renderPickerExtend, renderPluginMarket } from "./immersive-shell.js";
export { artifactReferenceUiContribution, artifactBrowserUiContribution } from "./artifacts/index.js";
export {
  accountCacheOwner,
  ACCOUNT_CACHE_SCOPE_MISSING,
  pageDraftScope,
  pageSessionScope,
} from "./account-cache-key.js";
export { SYNC_SETTINGS_CLIENT_SCRIPT } from "./settings-sync.js";
export { replaceHomeSlice } from "./browser/home-slice.js";
export { matchFileHandlers, dispatchFileHandler } from "./file-handlers.js";
export { renderSideFiles } from "./side-panel.js";
export type { ProjectLineView } from "./arrival/project-line.js";
// What a form of the person's checks asks to keep, for the unit test of a hook taken over from a file.
export { checkFromForm, formOf, renderChecksList, renderRepositoryAsk } from "./checks-view.js";
