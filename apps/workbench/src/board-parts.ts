// What the component board (`src/board/`, `./board`, developer mode only) draws with: the product's own parts, so a specimen is exactly what a page draws.
// The board reaches them only here; nothing in the product imports this entry.
export { appearanceHead, type WorkbenchAppearance } from "./appearance-document.js";
export { AGENT_REVIEW_STYLES, renderAgentReviewSurface } from "./agent-review-surface.js";
export { assistantComposerLabels } from "./assistant-composer-labels.js";
export { CONNECTION_NEED_HEIGHTS, connectionNeedHtml, type ConnectionNeedView } from "./connection-need-card.js";
export { NO_FAVICON_LINK } from "./document-shell.js";
export { HOST_FRAMED_SURFACES, WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
export { DEFAULT_WEB_LOCALE, WEB_LOCALES, type WebLocale } from "./i18n.js";
export { renderImmersiveHeader, renderPluginRail, renderWorkbenchBar, renderWorkspaceChrome } from "./immersive-shell.js";
export { renderInlinePageText, renderLanguageHead } from "./language-resource.js";
export { packageInstallHeight, packageInstallHtml, type PackageInstallPermission, type PackageInstallSheet, type PackageInstallView } from "./package-install-card.js";
export { readWorkbenchSubPacks, WORKBENCH_LANGUAGES, workbenchPlatformText } from "./platform-languages.js";
export { builtinPluginDirectory, hostSurfaceDirectory, manifestFor, railEntries } from "./plugin-catalog.js";
export { clientPluginDirectory } from "./plugin-directory.js";
export { drawCatalogText } from "./plugin-text.js";
export { pluginSurfaceClients } from "./plugin-workbench.js";
export { createAssistantCodeGrow } from "./scripts/client/assistant-code-grow.js";
export { ASSISTANT_ISLAND_FACTORY_SCRIPT, assistantTextHtml } from "./scripts/client/assistant-island.js";
export { ATTENTION_FACTORY_SCRIPT } from "./scripts/client/attention.js";
export { type ConnectionProgressState, renderConnectionCard, renderConnectionItem, renderConnectionProgress, renderConnectionUseMatrix, SERVICE_CONNECTION_PART_STYLES } from "./service-connection-parts.js";
export { renderConnectorMark } from "./settings-connectors.js";
export { renderPersonalMenuItems } from "./settings-directory.js";
export { CONNECTION_NEED_AREA_STYLES } from "./styles/connection-need-area.js";
export { PACKAGE_INSTALL_AREA_STYLES } from "./styles/package-install-area.js";
export { PLATFORM_AREA_STYLES } from "./styles/platform-area.js";
export { subtaskConversationLabels } from "./subtask-conversation-labels.js";
export { type LineEventState, type LineEventView, type LineOwnerView, renderCardOwn, renderEventCard, renderEventPage, renderInfoLists, renderInfoTabs, renderLineEvent, renderLineUnreadable, renderListEarlier, renderListGroup, renderOwnerMark, renderPlaceCard, renderReplyCarried, renderReplyPlaced, renderReplyReturned, renderReplyWaiting, renderStackCard, renderStackEmpty, renderStackLook, renderTaskCard, renderTaskDecision, renderTaskRow, renderTaskSteps, renderWorkLine, type TaskRowView } from "./work-line-parts.js";
