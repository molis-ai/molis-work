/**
 * Plain-string UI parts: data in, HTML out, no DOM and no dependencies. The host's page styles define every class name and
 * `data-*` hook they write (`tests/sdk-ui-markup.test.ts` holds each class to a rule in the host's style sheets), so
 * the markup is a contract with the host page, not only with this package. `icon()` writes a reference into the page's sprite,
 * so the glyph drawings are not here.
 */
export * from "./ui/html.js";
export * from "./ui/icon.js";
export * from "./ui/svg-sanitize.js";
export * from "./ui/state-ring-states.js";
export * from "./ui/state-ring-geometry.js";
export * from "./ui/state-ring.js";
export * from "./ui/plugin-stage-shell.js";
export * from "./ui/page.js";
export * from "./ui/artifact.js";
export { safeExternalHref } from "./ui/external-href.js";
export * from "./ui/button.js";
export * from "./ui/feedback.js";
export * from "./ui/source-ladder.js";
export * from "./ui/source-preview.js";
export { renderMenu, renderMenuItem, renderPopover, renderPreviewCard, renderSheet } from "./ui/overlay.js";
export { presentationOwnerHue, renderListColumns, renderPresentationForm, type PresentationFormValues } from "./ui/presentation-form.js";
export * from "./ui/return-trip.js";
export * from "./ui/resume-prompt.js";
export * from "./ui/skill-line.js";
export * from "./ui/field.js";
export * from "./ui/interaction.js";
export * from "./ui/settings-rows.js";
export * from "./ui/first-page.js";
export * from "./ui/calendar.js";
export { addLocalDays, firstDayOfWeek, localDate } from "./local-date.js";
export * from "./ui/directory.js";
export * from "./ui/layout.js";
export * from "./ui/list-stage.js";
export * from "./ui/notices.js";
export * from "./ui/charts.js";
export * from "./ui/composition.js";
export * from "./ui/task-board.js";
export * from "./ui/conversation-board.js";
export * from "./ui/process-fold.js";
export { activeUiIntlLocale, activeUiLocale, format, installTextForTest, installUiText, say, t, tryUiText, uiTextOrFallback, UI_TEXT_UNAVAILABLE, type TextForTest } from "./ui/text.js";
export * from "./ui/text-ref.js";
export { PLATFORM_TEXT_OWNER, SHARED_OWNER, STABLE_KEY, textPrefixProblem } from "./ui/text-keys.js";
export * from "./ui/text-owner.js";
export { formatDate, formatMessage, formatNumber, type MessageFormatOptions } from "./ui/message-format.js";
export * from "./ui/locale-pack.js";
export { directoryPackProblems } from "./ui/directory-words.js";
export * from "./ui/language-catalog.js";
export {
  assertPluginLocales, inspectPluginLocales, refuseLocaleProblems, pluginLocaleFilePath, pluginLocaleFilePaths,
  pluginLocaleReader, type PluginLocaleManifest, type PluginLocaleRead, type PluginLocaleReader,
} from "./ui/plugin-locales.js";
export * from "./ui/text-reader.js";
export * from "./ui/strict-json.js";
export * from "./ui/appearance-files.js";
export * from "./ui/appearance-resolve.js";
export * from "./ui/environment.js";
export * from "./ui/composer.js";
export * from "./ui/composer-strip.js";
export * from "./ui/recovery-parts.js";
export * from "./ui/code-basics.js";

export { renderSubtaskConversation, type MwSubtaskContent, type MwSubtaskLink, type MwSubtaskAction, type MwSubtaskMessage, type MwSubtaskDetail, type MwSubtaskConversationView, type MwSubtaskConversationLabels } from "./ui/subtask-conversation.js";
export * from "./ui/on-demand-help.js";
