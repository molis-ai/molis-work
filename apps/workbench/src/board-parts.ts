// What the component board (`src/board/`, `./board`, developer mode only) draws with: the product's own parts, so a specimen is exactly what a page draws.
// The board reaches them only here; nothing in the product imports this entry.
export { appearanceHead, type WorkbenchAppearance } from "./settings-appearance.js";
export { AGENT_REVIEW_STYLES, renderAgentReviewSurface } from "./agent-review-surface.js";
export { assistantComposerLabels, subtaskConversationLabels } from "./assistant-composer-labels.js";
export { CONNECTION_NEED_HEIGHTS, connectionNeedHtml, type ConnectionNeedView } from "./connection-need-card.js";
export { NO_FAVICON_LINK } from "./document-shell.js";
export { HOST_FRAMED_SURFACES } from "./host-surfaces.js";
export { DEFAULT_WEB_LOCALE, WEB_LOCALES, type WebLocale } from "./i18n.js";
export { renderImmersiveHeader, renderPluginRail, renderWorkbenchBar } from "./immersive-shell.js";
export { renderInlinePageText, renderLanguageHead, readWorkbenchSubPacks, WORKBENCH_LANGUAGES, workbenchPlatformText } from "./language-resource.js";
export { packageInstallHeight, packageInstallHtml, type PackageInstallPermission, type PackageInstallSheet, type PackageInstallView } from "./package-install-card.js";
export { hostSurfaceDirectory, railEntries } from "./plugin-catalog.js";
export { clientPluginDirectory, type PluginDirectory } from "./plugin-directory.js";
export { pluginSurfaceClients } from "./plugin-workbench.js";
export { createAssistantCodeGrow } from "./scripts/client/assistant-code-grow.js";
export { assistantTextHtml } from "./scripts/client/assistant-island.js";

export { type ConnectionProgressState, renderConnectionCard, renderConnectionProgress, SERVICE_CONNECTION_PART_STYLES } from "./service-connection-parts.js";
export { sendCardHtml, type SendCardContent, type SendCardView } from "./send-card.js";
export { grantCardHtml, type GrantCardContent, type GrantCardView } from "./grant-card.js";
export { renderCatchingUp, renderHeldStep, renderRepositoryAsk } from "./checks-view.js";
export { CHECKS_STYLES } from "./styles/checks.js";
export { renderConnectorMark } from "./settings-connectors.js";
export { renderConnectionLine } from "./settings-connection-lines.js";
export { CONNECTION_PAGE_STYLES } from "./styles/connection-page.js";
export type { ConnectorSettingsCardView, ConnectorSettingsConnection } from "./settings-view.js";
export { renderPersonalMenuItems, createWorkbenchSettingsNavigation } from "./settings-navigation.js";
export { CONNECTION_NEED_AREA_STYLES, LETTER_AREA_STYLES, PACKAGE_INSTALL_AREA_STYLES, SEND_AREA_STYLES, PLATFORM_AREA_STYLES } from "./styles/platform-area.js";
export { LETTER_CARD_HEIGHTS, letterCardHtml, type LetterCardView } from "./letter-card.js";
export { type LineEventState, type LineEventView, type LineOwnerView, renderCardOwn, renderEventCard, renderEventPage, renderInfoLists, renderInfoTabs, renderLaterGroup, renderLineEvent, renderLineUnreadable, renderListEarlier, renderListGroup, renderOwnerMark, renderPlaceCard, renderReplyCarried, renderReplyPlaced, renderReplyReturned, renderReplyWaiting, renderStackAnswered, renderStackHeading, renderStackItem, renderStackLook, renderTaskCard, renderTaskDecision, renderTaskRow, renderTaskSteps, renderWorkLine, workState, type TaskRowView } from "./work-line-parts.js";
export { MATTERS_STYLES } from "./styles/matters.js";
export { type AwaySceneView, type MatterLinkView, type PathNowView, type PathView, renderAwayFoot, renderAwayGroups, renderAwayScene, renderMatterCard, renderMatterCheck, renderMatterDay, renderMatterKin, renderMatterList, renderMatterScene, renderMatterStart, renderMattersEmpty, renderMattersFailed, renderMattersHead, renderMattersLoading, renderMatterThings, renderPath, renderPathRail, renderPathStrip, renderSceneChoice } from "./matters-parts.js";
export * as onboardingParts from "./onboarding-parts.js";
export { ONBOARDING_PART_STYLES } from "./styles/arrival.js";
export { renderChoices, renderNoticeBanner, renderNoticeList, renderNoticeRow } from "./notification-parts.js";
export { renderNotificationSettings, renderSystemNoticesOff, renderSystemQuiet } from "./settings-notifications.js";
export { NOTIFICATION_STYLES } from "./styles/notifications.js";
