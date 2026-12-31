import { readFileSync } from "node:fs";
import { CATALOG_FRAME_SCROLL, catalogBoardSay, catalogInlinePageText, studio } from "./board-text.js";
import { WORKBENCH_LANGUAGES, DEFAULT_WEB_LOCALE, type WebLocale, PLATFORM_AREA_STYLES, renderInlinePageText, renderLanguageHead, NO_FAVICON_LINK, renderImmersiveHeader, renderPluginRail, renderWorkbenchBar, renderPersonalMenuItems, createWorkbenchSettingsNavigation, type PluginDirectory, hostSurfaceDirectory, railEntries, clientPluginDirectory, appearanceHead, type WorkbenchAppearance } from "@molis-ai/molis-work-app-workbench/board-parts";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ARRIVAL_MOTION_CLIENT_SCRIPT, COMPOSER_LOADER_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT, renderIconSprite, renderToggleGroup, SUBTASK_CONVERSATION_STYLES } from "@molis-ai/molis-work-design-system";
import { renderPrimitiveCatalog, type CatalogChapterId, type CatalogHostSections, type CatalogOptions, type CatalogPage, type CatalogPluginIcon, type CatalogSay } from "@molis-ai/molis-work-design-board";
import {
  ENVIRONMENT_SECTION_SCRIPT, ENVIRONMENT_SECTION_STYLES, FOUNDATION_SPECIMEN_STYLES, ON_DEMAND_HELP_SPECIMEN_STYLES,
  RETURN_TRIP_SECTION_STYLES, SETTINGS_ROWS_SECTION_STYLES, renderFoundationSection, renderOnDemandHelpSection,
  renderReturnTripSection, renderSettingsRowsSection,
} from "./foundation-specimens.js";
import { CONDITIONS_SECTION_SCRIPT, CONDITIONS_SECTION_STYLES, PLUGIN_ROWS_SECTION_STYLES, renderConditionsSection, renderPluginRowsSection } from "./condition-frame.js";
import { ASSISTANT_SECTION_STYLES, renderAssistantBoardSection } from "./assistant-board-frame.js";
import {
  CONNECTION_NEED_SECTION_STYLES, PACKAGE_INSTALL_SECTION_STYLES, SERVICE_CONNECTION_SECTION_SCRIPT, SERVICE_CONNECTION_SECTION_STYLES,
  renderConnectionNeedSection, renderLetterCardSection, renderPackageInstallSection, renderServiceConnectionSection,
} from "./service-connection-specimens.js";
import { renderGrantCardSection } from "./grant-card-specimens.js";
import { CHECKS_CARD_SECTION_STYLES, renderChecksCardSection } from "./checks-card-specimens.js";
import { renderSurfaceCardSection, SURFACE_CARD_SECTION_STYLES } from "./surface-card-specimens.js";
import { renderSendCardSection, SEND_CARD_SECTION_STYLES } from "./send-card-specimens.js";
import {
  COLLAB_SECTION_SCRIPT, COLLAB_SECTION_STYLES, REVIEW_DECK_SECTION_STYLES, SESSION_SOURCE_SECTION_STYLES, SUBTASK_SPECIMEN_STYLES,
  renderCollabSection, renderReviewDeckSection, renderSessionSourceSection, renderSubtaskConversationSection,
} from "./collab-specimens.js";
import { ONBOARDING_SECTION_STYLES, renderOnboardingSection } from "./onboarding-specimens.js";
import { MATTERS_SECTION_STYLES, renderMattersSection } from "./matters-specimens.js";
import { NOTIFICATION_SECTION_STYLES, renderNotificationSection } from "./notification-specimens.js";
import { renderWorkLineSection, WORK_LINE_SECTION_STYLES } from "./work-line-page.js";
import type { PlatformSurfaceId } from "@molis-ai/molis-work-ui-host";

/**
 * The specimen project's plugins (a development tool, W5-02 B1): what a new project starts with — the backbone its Manifests declare
 * (`rail: "core"`); the release profile's default plugins belong to the Host and are not drawn here (Q5). Where a plugin keeps its
 * library says nothing about whether a project has it added. The board names no plugin
 * (44C, D8=A): both come from the declarations of the build-time directory, and the bar specimen draws the rest of it
 * (`pluginMarketCards()`, which already leaves developer plugins out) grey "not added". The board uses the release sample
 * drawn from the sample directory the Host supplies.
 */
function sampleProjectPlugins(directory: PluginDirectory): string[] {
  const backbone = railEntries(directory.map(entry => entry.plugin_id), directory).filter(entry => entry.rail === "core").map(entry => entry.id);
  return [...new Set(backbone)];
}

function htmlLangFor(lang: WebLocale): string {
  return WORKBENCH_LANGUAGES.languages.find(row => row.tag === lang || row.html_lang === lang)?.html_lang
    ?? WORKBENCH_LANGUAGES.languages.find(row => row.tag === DEFAULT_WEB_LOCALE)!.html_lang;
}

const SURFACE_NAMES = {
  home: "workbench.catalog-board.core.surface-home", characters: "workbench.catalog-board.core.surface-characters",
  market: "workbench.catalog-board.core.surface-market", artifacts: "workbench.catalog-board.core.surface-artifacts", sessions: "workbench.catalog-board.core.surface-sessions", memory: "workbench.memory-page.title",
} as const satisfies Readonly<Record<PlatformSurfaceId | "home" | "market", string>>;

/** The board draws the same tab icons as the shell, plus the Characters settings page. */
function iconInventoryPlugins(say: CatalogSay, plugins: PluginDirectory): CatalogPluginIcon[] {
  const directory = [...plugins, ...hostSurfaceDirectory()];
  const icons = new Map(clientPluginDirectory(directory).map(({ id, icon }) => [id, icon]));
  icons.set("characters", "user");
  const surfaces = (Object.keys(SURFACE_NAMES) as (keyof typeof SURFACE_NAMES)[]).map(id => ({ id, name: say(SURFACE_NAMES[id]) }));
  return [...surfaces, ...directory.map(({ plugin_id: id, name }) => ({ id, name }))].map(({ id, name }) => ({ id, name, icon: icons.get(id)! }));
}

/**
 * The top strip and the bottom bar exactly as the workbench composes them (decision 101): the directory's switch, the way back, the
 * tabs' place and the split above; the three circles, the one input and the tools below. Their panels open as in the product.
 */
function renderBarSpecimen(lang: WebLocale, directory: PluginDirectory): string {
  const say = catalogBoardSay(lang), htmlLang = htmlLangFor(lang);
  const primitives = { readText: say, escapeHtml, icon, htmlLang: () => htmlLang }, enabled = sampleProjectPlugins(directory);
  const project = { project_id: "project-demo", display_name: say("workbench.catalog-board.core.bar-demo-project") };
  const { renderProjectPanel } = createWorkbenchSettingsNavigation(primitives);
  const bar = renderWorkbenchBar(primitives, { nav: { enabled, directory, hostSurfaces: true, projectId: project.project_id, rail: renderPluginRail(primitives, enabled, directory),
    projects: renderProjectPanel(project, [project], "#bar"), personal: renderPersonalMenuItems(primitives) } });
  return `<div class="immersive-workspace" data-workspace data-directory="closed" data-catalog-bar>${renderImmersiveHeader()}<div class="immersive-plugin-stage"></div>${bar}</div>`;
}

/** The board shows the bar in its own workbench context: the page the iframe below loads. */
export function renderMolisWorkBarSpecimen(appearance?: WorkbenchAppearance, lang: WebLocale = DEFAULT_WEB_LOCALE, directory: PluginDirectory = []): string {
  const say = catalogBoardSay(lang), htmlLang = htmlLangFor(lang);
  return `<!doctype html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${NO_FAVICON_LINK}
  <title>${escapeHtml(say("workbench.catalog-board.core.bar-page-title"))} · Molis Work</title>
  ${renderInlinePageText([catalogInlinePageText(lang)])}${renderLanguageHead(lang)}
  <script>${THEME_BOOTSTRAP_SCRIPT}</script>
  <link rel="stylesheet" href="/assets/molis-work-workbench.css">
  ${appearanceHead(appearance)}
  <style>${studio.css}${CATALOG_FRAME_SCROLL}</style>
</head>
<body class="immersive-workbench" data-ui-skin="${studio.scope}">
  <script>${studio.script}</script>
  ${renderIconSprite()}
  ${renderBarSpecimen(lang, directory)}
  <script>${VISUAL_FOUNDATION_CLIENT_SCRIPT}${BAR_SPECIMEN_SCRIPT}</script>
</body>
</html>`;
}

function renderBarSection(say: CatalogSay, lang: WebLocale): string {
  return `<section class="mw-catalog__section" id="bar" data-primitive="bar"><h2>${say("workbench.primitive-catalog.bar-and-overlays")}</h2>
    <iframe class="mw-catalog-bar-frame" src="/__ui/catalog/bar?lang=${encodeURIComponent(lang)}" title="${say("workbench.catalog-board.core.bar-frame-title")}" loading="lazy"></iframe>
  </section>`;
}

const BAR_SPECIMEN_SCRIPT = readFileSync(new URL("./board-bar-client.js", import.meta.url), "utf8").trim();
const SPECIMEN_SCRIPT = readFileSync(new URL("./board-specimen-client.js", import.meta.url), "utf8").trim();

/** The board's address for a chapter's page, and for a section on it, in a language (`/__ui/catalog?chapter=<id>&lang=<tag>#<section>`). */
function catalogPageHref(lang: WebLocale, chapter?: CatalogChapterId | "all", section?: string): string {
  const query = new URLSearchParams({ ...(chapter ? { chapter } : {}), lang });
  return `/__ui/catalog?${query}${section ? `#${encodeURIComponent(section)}` : ""}`;
}

/**
 * `page` is which page of the board is drawn: the overview, one chapter, or every chapter on one page (the default; the
 * Host's board opens on the overview).
 * `say` is the page's translator and `lang` its language, which the board's own switch picks: the conditions, Assistant and
 * plugin-row sections are written through it and their frames start in it (the sections keep the same sample structure). `environment` is the
 * 语言与文字 section (`renderEnvironmentSection`), drawn by the Host, which has the language scopes its two renders need; without it the board has none. This entry also supplies the text environment for the presentation forms.
 */
export function renderMolisWorkPrimitiveCatalog(say: (text: string, values?: Record<string, string | number>) => string = t, lang: WebLocale = DEFAULT_WEB_LOCALE, environment: string | (() => string) = "", appearance?: WorkbenchAppearance, delivery?: string, page: CatalogPage | { readonly section: string } = "all", markUri?: (id: string) => string | undefined, directory: PluginDirectory = [], presentations: ReadonlySet<string> = new Set()): string {
  const boardSay: CatalogSay = say === t ? catalogBoardSay(lang) : say;
  const languages = renderToggleGroup({
    label: say("workbench.primitive-catalog.language"),
    items: WORKBENCH_LANGUAGES.languages.map(({ tag, name }) => ({ value: tag, label: name, current: tag === lang, attrs: { "data-board-lang": tag } })),
  });
  const themes = renderToggleGroup({
    label: t.text("workbench.primitive-catalog.theme"),
    items: [
      { value: "light", label: t.text("workbench.context-onboarding.light"), attrs: { "data-theme-option": "light" } },
      { value: "dark", label: t.text("workbench.context-onboarding.dark"), attrs: { "data-theme-option": "dark" } },
      { value: "system", label: t.text("workbench.client-render.system"), current: true, attrs: { "data-theme-option": "system" } },
    ],
  });
  const word = (key: string) => escapeHtml(boardSay(key));
  const colors = renderToggleGroup({
    label: boardSay("workbench.catalog-board.studio.skin"),
    items: [
      { value: "studio", label: say("workbench.skin.garden-pottery"), current: true, attrs: { "data-board-skin": "studio" } },
      { value: "workbench", label: boardSay("workbench.catalog-board.studio.workbench"), attrs: { "data-board-skin": "workbench" } },
    ],
  });
  // The workbench's own surfaces, each in the chapter whose question it answers; the board reads its directory and counts from them.
  const hostSections: CatalogHostSections[] = [
    { chapter: "language", id: "conditions", title: boardSay("workbench.primitive-catalog.conditions-states"), render: () => renderConditionsSection(say, lang) },
    ...(environment ? [{ chapter: "language" as const, id: "environment", title: boardSay("workbench.env.title"), render: () => typeof environment === "function" ? environment() : environment }] : []),
    { chapter: "feedback", id: "on-demand-help", title: boardSay("workbench.on-demand-help-specimens.title"), render: () => renderOnDemandHelpSection(say) },
    { chapter: "lists", id: "settings-rows", title: boardSay("workbench.settings-row-specimens.title"), render: () => renderSettingsRowsSection() },
    { chapter: "lists", id: "plugin-rows", title: boardSay("workbench.board-plugin-rows.plugin-rows"), render: () => renderPluginRowsSection(say, lang) },
    { chapter: "motion", id: "foundation", title: boardSay("workbench.primitive-catalog.foundation"), render: () => renderFoundationSection(boardSay) },
    { chapter: "platform", id: "assistant", title: boardSay("workbench.primitive-catalog.assistant-information-works"), render: () => renderAssistantBoardSection(say, lang) },
    { chapter: "platform", id: "subtask-conversation", title: boardSay("workbench.subtask-conversation.title"), render: () => renderSubtaskConversationSection() },
    { chapter: "platform", id: "service-connections", title: boardSay("workbench.service-connection-specimens.service-connections"), render: () => renderServiceConnectionSection(say, markUri) },
    { chapter: "platform", id: "connection-need", title: boardSay("workbench.connection-need-specimens.connection-card-place-platform-area"), render: () => renderConnectionNeedSection(boardSay) },
    { chapter: "platform", id: "letter-card", title: boardSay("workbench.letter-card.board-title"), render: () => renderLetterCardSection(boardSay) },
    { chapter: "platform", id: "send-card", title: boardSay("workbench.send-card-specimens.section"), render: () => renderSendCardSection(boardSay) },
    { chapter: "platform", id: "grant-card", title: boardSay("workbench.grant-card-specimens.section"), render: () => renderGrantCardSection(boardSay) },
    { chapter: "platform", id: "checks-card", title: boardSay("workbench.checks-card-specimens.section"), render: () => renderChecksCardSection() },
    { chapter: "platform", id: "surface-card", title: boardSay("workbench.surface-card-specimens.section"), render: () => renderSurfaceCardSection() },
    { chapter: "platform", id: "install-sheet", title: boardSay("workbench.package-install-specimens.install-sheet-in-place-platform-area"), render: () => renderPackageInstallSection(say) },
    { chapter: "platform", id: "return-trips", title: boardSay("workbench.return-trip-specimens.back-where-were"), render: () => renderReturnTripSection() },
    { chapter: "platform", id: "onboarding", title: boardSay("workbench.catalog-onboarding.title"), render: () => renderOnboardingSection(boardSay) },
    { chapter: "platform", id: "collab", title: boardSay("workbench.collab-specimens.collaboration-parts"), render: () => renderCollabSection(boardSay) },
    { chapter: "platform", id: "session-sources", title: boardSay("workbench.session-source-specimens.title"), render: () => renderSessionSourceSection() },
    { chapter: "platform", id: "review-deck", title: boardSay("workbench.catalog-review-deck.title"), render: () => renderReviewDeckSection(boardSay) },
    { chapter: "workspace", id: "bar", title: boardSay("workbench.primitive-catalog.bar-and-overlays"), render: () => renderBarSection(boardSay, lang) },
    { chapter: "workspace", id: "notifications", title: t.text("workbench.account-bar.notices"), render: () => renderNotificationSection(boardSay) },
    { chapter: "workspace", id: "work-line", title: boardSay("workbench.work-line-specimens.work-line"), render: () => renderWorkLineSection(lang) },
    { chapter: "workspace", id: "matters", title: boardSay("workbench.catalog.matters.title"), render: () => renderMattersSection(boardSay) },
  ];
  const options: CatalogOptions = {
    get plugins() { return iconInventoryPlugins(boardSay, directory); },
    say: boardSay,
    delivery,
    ...(environment ? {
      presentationLocale: lang,
      presentationPlugins: directory.map(entry => ({
        id: entry.plugin_id, name: entry.name, declared: presentations.has(entry.plugin_id),
      })),
    } : {}),
    hostSections,
    ...(typeof page === "string" ? { page } : { section: page.section }),
    href: (chapter, section) => catalogPageHref(lang, chapter, section),
  };
  const catalog = renderPrimitiveCatalog(options);
  return `<!doctype html>
<html lang="${htmlLangFor(lang)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${NO_FAVICON_LINK}
  <title>${t("workbench.primitive-catalog.component-board")} · Molis Work</title>
  ${renderInlinePageText([catalogInlinePageText(lang)])}${renderLanguageHead(lang)}
  <script>${THEME_BOOTSTRAP_SCRIPT}</script>
  <link rel="stylesheet" href="/assets/molis-work-settings.css">${appearanceHead(appearance)}
  <style>${MATTERS_SECTION_STYLES}${ONBOARDING_SECTION_STYLES}${SUBTASK_CONVERSATION_STYLES}${SUBTASK_SPECIMEN_STYLES}${REVIEW_DECK_SECTION_STYLES}${ON_DEMAND_HELP_SPECIMEN_STYLES}${FOUNDATION_SPECIMEN_STYLES}${CONDITIONS_SECTION_STYLES}${ASSISTANT_SECTION_STYLES}${PLUGIN_ROWS_SECTION_STYLES}${COLLAB_SECTION_STYLES}${SESSION_SOURCE_SECTION_STYLES}${WORK_LINE_SECTION_STYLES}${NOTIFICATION_SECTION_STYLES}${SERVICE_CONNECTION_SECTION_STYLES}${RETURN_TRIP_SECTION_STYLES}${SETTINGS_ROWS_SECTION_STYLES}${PLATFORM_AREA_STYLES}${CONNECTION_NEED_SECTION_STYLES}${SEND_CARD_SECTION_STYLES}${CHECKS_CARD_SECTION_STYLES}${SURFACE_CARD_SECTION_STYLES}${PACKAGE_INSTALL_SECTION_STYLES}${environment ? ENVIRONMENT_SECTION_STYLES : ""}${studio.css}</style>
</head>
<body class="mw-catalog-page settings-page" data-studio="${studio.scope}" data-ui-skin="${studio.scope}">
  <script>${studio.script}</script>
  ${renderIconSprite()}
  <header class="mw-catalog-top">
    <button type="button" data-catalog-browse aria-label="${word("workbench.catalog-board.studio.open")}">${icon("sidebar")}</button>
    <h1><a href="${catalogPageHref(lang)}">Molis <span>Work</span> <b>${t("workbench.primitive-catalog.component-board")}</b></a></h1>
    <div class="mw-catalog-top__tools">
      ${page !== "overview" ? `<button type="button" data-board-notes aria-pressed="false" aria-label="${word("workbench.catalog-board.studio.annotate")}">${icon("tune")}<span>${word("workbench.catalog-board.studio.annotate")}</span></button>` : ""}
      <button type="button" data-catalog-search aria-label="${word("workbench.catalog-board.studio.search")}" aria-keyshortcuts="Meta+K Control+K /">${icon("search")}<span>${word("workbench.catalog-board.studio.search")}</span><kbd>⌘ K</kbd></button>
      <button type="button" popovertarget="board-language" aria-label="${escapeHtml(say("workbench.primitive-catalog.language"))}">${icon("globe")}</button>
      <div id="board-language" class="mw-board-options" popover>${languages}</div>
      <button type="button" popovertarget="board-colors" aria-label="${escapeHtml(say("workbench.primitive-catalog.theme"))}">${icon("moon")}${icon("sun")}</button>
      <div id="board-colors" class="mw-board-options" popover>${themes}<span>${word("workbench.catalog-board.studio.skin")}</span>${colors}</div>
    </div>
  </header>
  ${catalog}
  <script>${VISUAL_FOUNDATION_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}</script>
  <script>${ARRIVAL_MOTION_CLIENT_SCRIPT}${SPECIMEN_SCRIPT}${CONDITIONS_SECTION_SCRIPT}${COLLAB_SECTION_SCRIPT}${SERVICE_CONNECTION_SECTION_SCRIPT}</script>${environment ? `\n  <script>${ENVIRONMENT_SECTION_SCRIPT}</script>` : ""}
</body>
</html>`;
}
