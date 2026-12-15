import { studio } from "./board-skin.js";
import { catalogBoardSay, catalogInlinePageText } from "./board-text.js";
import { CATALOG_FRAME_SCROLL } from "./frame-styles.js";
import { WORKBENCH_LANGUAGES, DEFAULT_WEB_LOCALE, type WebLocale, PLATFORM_AREA_STYLES, renderInlinePageText, renderLanguageHead, NO_FAVICON_LINK, renderImmersiveHeader, renderPluginRail, renderWorkbenchBar, renderWorkspaceChrome, renderPersonalMenuItems, builtinPluginDirectory, manifestFor, hostSurfaceDirectory, railEntries, clientPluginDirectory, appearanceHead, type WorkbenchAppearance } from "@molis-ai/molis-work-app-workbench/board-parts";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ARRIVAL_MOTION_CLIENT_SCRIPT, COMPOSER_LOADER_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT, renderIconSprite, renderProjectMonogram, renderToggleGroup, SUBTASK_CONVERSATION_STYLES } from "@molis-ai/molis-work-design-system";
import { renderPrimitiveCatalog, type CatalogChapterId, type CatalogHostSections, type CatalogOptions, type CatalogPage, type CatalogPluginIcon, type CatalogSay } from "@molis-ai/molis-work-design-board";
import { FOUNDATION_SPECIMEN_STYLES, renderFoundationSection } from "./foundation-specimens.js";
import { CONDITIONS_SECTION_STYLES, renderConditionsSection } from "./condition-specimens.js";
import { ASSISTANT_SECTION_STYLES, renderAssistantBoardSection } from "./assistant-board-specimens.js";
import { PLUGIN_ROWS_SECTION_STYLES, renderPluginRowsSection } from "./board-plugin-rows.js";
import { renderServiceConnectionSection, SERVICE_CONNECTION_SECTION_SCRIPT, SERVICE_CONNECTION_SECTION_STYLES } from "./service-connection-specimens.js";
import { RETURN_TRIP_SECTION_STYLES, renderReturnTripSection } from "./return-trip-specimens.js";
import { SETTINGS_ROWS_SECTION_STYLES, renderSettingsRowsSection } from "./settings-row-specimens.js";
import { CONNECTION_NEED_SECTION_STYLES, renderConnectionNeedSection } from "./connection-need-specimens.js";
import { PACKAGE_INSTALL_SECTION_STYLES, renderPackageInstallSection } from "./package-install-specimens.js";
import { COLLAB_SECTION_SCRIPT, COLLAB_SECTION_STYLES, renderCollabSection } from "./collab-specimens.js";
import { NAVIGATION_SECTION_STYLES, renderNavigationSection } from "./navigation-specimens.js";
import { renderWorkLineSection } from "./work-line-specimens.js";
import { renderSessionSourceSection, SESSION_SOURCE_SECTION_STYLES } from "./session-source-specimens.js";
import { renderReviewDeckSection, REVIEW_DECK_SECTION_STYLES } from "./review-deck-specimens.js";
import { renderSubtaskConversationSection, SUBTASK_SPECIMEN_STYLES } from "./subtask-conversation-specimen.js";
import { ON_DEMAND_HELP_SPECIMEN_STYLES, renderOnDemandHelpSection } from "./on-demand-help-specimens.js";
import { ENVIRONMENT_SECTION_SCRIPT, ENVIRONMENT_SECTION_STYLES } from "./environment-specimens.js";
import type { PlatformSurfaceId } from "@molis-ai/molis-work-ui-host";

/**
 * The specimen project's plugins (a development tool, W5-02 B1): what a new project starts with — the backbone its Manifests declare
 * (`rail: "core"`); the release profile's default plugins belong to the Host and are not drawn here (Q5). Where a plugin keeps its
 * library says nothing about whether a project has it added. The board names no plugin
 * (44C, D8=A): both come from the declarations of the build-time directory, and the bar specimen draws the rest of it
 * (`pluginMarketCards()`, which already leaves developer plugins out) grey "not added". The board runs no Runtime and no Host, so it is
 * drawn from the built-in catalog's directory; a project page is drawn from the one the Host supplies.
 */
function sampleProjectPlugins(): string[] {
  const directory = builtinPluginDirectory();
  const backbone = railEntries(directory.map(entry => entry.plugin_id), directory).filter(entry => entry.rail === "core").map(entry => entry.id);
  return [...new Set(backbone)];
}

function htmlLangFor(lang: WebLocale): string {
  return WORKBENCH_LANGUAGES.languages.find(row => row.tag === lang || row.html_lang === lang)?.html_lang
    ?? WORKBENCH_LANGUAGES.languages.find(row => row.tag === DEFAULT_WEB_LOCALE)!.html_lang;
}

const SURFACE_NAMES = {
  home: "workbench.catalog-board.core.surface-home", characters: "workbench.catalog-board.core.surface-characters",
  market: "workbench.catalog-board.core.surface-market", artifacts: "workbench.catalog-board.core.surface-artifacts", sessions: "workbench.catalog-board.core.surface-sessions",
} as const satisfies Readonly<Record<PlatformSurfaceId | "home" | "market", string>>;

/** The board draws the same tab icons as the shell, plus the Characters settings page. */
function iconInventoryPlugins(say: CatalogSay): CatalogPluginIcon[] {
  const directory = [...builtinPluginDirectory(), ...hostSurfaceDirectory()];
  const icons = new Map(clientPluginDirectory(directory).map(({ id, icon }) => [id, icon]));
  icons.set("characters", "user");
  const surfaces = (Object.keys(SURFACE_NAMES) as (keyof typeof SURFACE_NAMES)[]).map(id => ({ id, name: say(SURFACE_NAMES[id]) }));
  return [...surfaces, ...directory.map(({ plugin_id: id, name }) => ({ id, name }))].map(({ id, name }) => ({ id, name, icon: icons.get(id)! }));
}

/**
 * The top strip and the bottom line exactly as the workbench composes them, on a strip of desk: the first place
 * (「项目 › 项目主页」), the tabs' place and the start page's ＋ with the project at the top; the work line with the one input
 * at the bottom. The start page opens with the same popover.
 */
function renderBarSpecimen(lang: WebLocale = DEFAULT_WEB_LOCALE): string {
  const say = catalogBoardSay(lang), htmlLang = htmlLangFor(lang);
  const primitives = { readText: say, escapeHtml, icon, htmlLang: () => htmlLang };
  const project = { project_id: "project-demo", display_name: say("workbench.catalog-board.core.bar-demo-project") };
  const monogram = renderProjectMonogram(project.display_name, project.project_id, escapeHtml);
  const switchLabel = escapeHtml(say("workbench.catalog-board.core.bar-switch-project"));
  const manageLabel = escapeHtml(say("workbench.catalog-board.core.bar-manage-projects"));
  const homeLabel = escapeHtml(say("workbench.catalog-board.core.bar-project-home"));
  const projectName = escapeHtml(project.display_name);
  const projectMenu = `<div class="navigator-project-primary"><details class="navigator-project-menu" data-project-menu><summary class="navigator-project-selector" aria-label="${switchLabel}">${monogram}<strong>${projectName}</strong>${icon("chevron-down")}</summary><div class="navigator-project-menu-popover"><span>${switchLabel}</span><nav><a class="navigator-project-option is-current" href="#bar" aria-current="page"><span>${monogram}<strong>${projectName}</strong></span>${icon("check")}</a></nav><a class="navigator-project-manage" href="#bar">${icon("database")}<span>${manageLabel}</span></a>${renderPersonalMenuItems(primitives)}</div></details></div>`;
  // The first place, 「项目 › 项目主页」 with ⌂ in it, as the project home's tab (§4「底栏第十三版」第 1 条).
  const corner = `<div class="top-corner" data-top-corner><button type="button" class="top-corner-cell" aria-current="page" aria-expanded="false" aria-label="${projectName} › ${homeLabel}">${icon("home")}<span class="top-corner-project-name">${projectName}</span>${icon("chevron-right")}<span class="top-corner-page-name">${homeLabel}</span>${icon("chevron-down")}</button></div>`;
  const strip = renderImmersiveHeader(primitives, [], {
    corner,
    enabled: sampleProjectPlugins(),
    rail: renderPluginRail(primitives, sampleProjectPlugins(), builtinPluginDirectory()),
    projectChrome: renderWorkspaceChrome(primitives, projectMenu), hostSurfaces: true,
  });
  const bar = renderWorkbenchBar(primitives);
  return `<div class="mw-catalog-bar-stage" data-catalog-bar>${strip}${bar}</div>`;
}

/** The board shows the bar in its own workbench context: the page the iframe below loads. */
export function renderMolisWorkBarSpecimen(appearance?: WorkbenchAppearance, lang: WebLocale = DEFAULT_WEB_LOCALE): string {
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
  <style>${CATALOG_FRAME_SCROLL}</style>
</head>
<body class="immersive-workbench mw-bar-specimen-page">
  ${renderIconSprite()}
  ${renderBarSpecimen(lang)}
  <script>${VISUAL_FOUNDATION_CLIENT_SCRIPT}${BAR_SPECIMEN_SCRIPT}</script>
</body>
</html>`;
}

function renderBarSection(say: CatalogSay, lang: WebLocale): string {
  return `<section class="mw-catalog__section" id="bar" data-primitive="bar"><h2>${say("workbench.primitive-catalog.bar-and-overlays")}</h2>
    <iframe class="mw-catalog-bar-frame" src="/__ui/catalog/bar?lang=${encodeURIComponent(lang)}" title="${say("workbench.catalog-board.core.bar-frame-title")}" loading="lazy"></iframe>
  </section>`;
}

const BAR_SPECIMEN_SCRIPT = `
(() => {
  const stage = document.querySelector("[data-catalog-bar]");
  if (!stage) return;
  const toggle = stage.querySelector("[data-plugin-picker-toggle]");
  const popover = stage.querySelector("[data-plugin-picker-popover]");
  // The composer is its first screen only (nothing is sent from the board): typing just wakes the send button.
  const input = stage.querySelector("[data-assistant-composer] .mw-composer__input");
  const send = stage.querySelector("[data-assistant-composer] [data-composer-send]");
  const setPicker = (open) => { if (!toggle || !popover) return; popover.hidden = !open; toggle.setAttribute("aria-expanded", String(open)); };
  toggle?.addEventListener("click", () => setPicker(popover.hidden));
  input?.addEventListener("input", () => { if (send) send.disabled = !input.value.trim(); });
  stage.addEventListener("click", (event) => {
    // The switcher's buttons answer here the way the workbench's do (the specimen holds no project, so nothing is kept).
    const toggle = event.target.closest("[data-plugin-toggle]");
    if (toggle && !toggle.disabled) {
      const tile = toggle.closest(".plugin-rail-tile"); const adding = toggle.dataset.state === "available";
      tile.classList.toggle("is-available", !adding);
      toggle.dataset.state = adding ? "added" : "available";
      toggle.classList.toggle("mw-btn--primary", !adding); toggle.classList.toggle("mw-btn--secondary", adding);
      return;
    }
  });
  document.addEventListener("click", (event) => {
    if (!stage.contains(event.target)) { setPicker(false); stage.querySelectorAll("details[open]").forEach((node) => node.removeAttribute("open")); }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (popover && !popover.hidden) { setPicker(false); toggle?.focus(); }
    stage.querySelectorAll("details[open]").forEach((node) => { node.removeAttribute("open"); node.querySelector("summary")?.focus(); });
  });
})();`;

/** The board's specimens move: the copy buttons copy (one is refused), the live number counts through its range, the arrival
 * wordmark types again on demand and the caption cycles its words. */
const SPECIMEN_SCRIPT = `
(() => {
  const escapeHtml = ${escapeHtml};
  document.addEventListener("click", (event) => {
    const copy = event.target.closest("[data-catalog-copy]");
    if (copy) window.molisCopy?.(copy, () => copy.dataset.catalogCopy === "ok" ? "Molis Work" : Promise.reject(new Error("refused")));
  });
  const elapsed = document.querySelector("[data-catalog-elapsed]");
  let seconds = 0;
  const paintElapsed = () => { if (elapsed) elapsed.textContent = seconds < 60 ? globalThis.t.text("workbench.catalog-board.core.elapsed-sec", { seconds }) : globalThis.t.text("workbench.catalog-board.core.elapsed-min-sec", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 }); };
  if (elapsed) setInterval(() => { seconds = (seconds + 7) % 3600; paintElapsed(); }, 400);
  // A log that keeps growing: it follows while at the end; scrolled up, the lines wait behind the button.
  const log = document.querySelector("[data-catalog-follow]"), latest = document.querySelector("[data-catalog-latest]");
  const follow = log && window.molisFollow?.(log, { onChange: (state) => { if (state === "following") latest.hidden = true; } });
  let line = 0;
  if (follow) setInterval(() => { const row = document.createElement("div"); row.textContent = globalThis.t.text("workbench.catalog-board.core.follow-line", { line: ++line }); log.append(row); if (follow.state === "following") follow.pin(); else latest.hidden = false; }, 700);
  latest?.addEventListener("click", () => follow?.toLatest());
  // Newly written text, the way a reply comes in: short pieces at a model's pace, the same reveal in both, only the blur differs.
  const sampleLines = () => [globalThis.t.text("workbench.catalog-board.core.stream-line-1"), globalThis.t.text("workbench.catalog-board.core.stream-line-2"), globalThis.t.text("workbench.catalog-board.core.stream-line-3")];
  const streams = [...document.querySelectorAll("[data-catalog-stream]")], replay = document.querySelector("[data-catalog-stream-replay]");
  let timer = 0;
  const play = () => {
    clearInterval(timer); streams.forEach((box) => box.replaceChildren());
    // Pieces are cut by code point, as a model's stream is: an emoji sequence may still arrive in two pieces.
    const parts = sampleLines().map((part) => [...part]), total = parts.flat().length; let at = 0;
    const html = (upto) => parts.map((part, i) => part.slice(0, Math.max(0, upto - parts.slice(0, i).flat().length)).join("")).filter(Boolean).map((part) => "<p>" + escapeHtml(part) + "</p>").join("");
    timer = setInterval(() => { at = Math.min(total, at + 3 + Math.floor(Math.random() * 4)); streams.forEach((box) => window.molisStreamText?.(box, html(at), { reveal: at < total })); if (at >= total) clearInterval(timer); }, 60);
  };
  replay?.addEventListener("click", play);
  document.querySelector("[data-catalog-stream-slow]")?.addEventListener("change", (event) => streams.forEach((box) => box.toggleAttribute("data-slow", event.target.checked)));
  if (streams.length) play();
  // The media zoom: the button says what it does next, as a preview's own control would.
  const media = document.querySelector("[data-catalog-media]"), button = document.querySelector("[data-catalog-media-zoom]");
  const paintZoom = (state) => { if (button) button.textContent = globalThis.t.text(state === "fit" ? "workbench.primitive-catalog.actual-size" : "workbench.primitive-catalog.fit-window"); };
  const zoom = media && window.molisMediaZoom?.(media, media.querySelector("img"), { onChange: paintZoom });
  button?.addEventListener("click", () => { if (zoom) zoom.state() === "fit" ? zoom.actual() : zoom.fit(); });
})();
(() => {
  const arrival = window.molisArrival;
  if (!arrival) return;
  const wordmark = document.querySelector("[data-arrival-wordmark]");
  arrival.settleWordmark(wordmark);
  document.querySelectorAll("[data-caption]").forEach((button) => arrival.mountCaption(button));
  document.addEventListener("click", (event) => {
    if (event.target.closest('[data-arrival-demo="wordmark"]')) arrival.typeWordmark(wordmark, { pace: "ritual", delay: 200 });
  });
})();`;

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
export function renderMolisWorkPrimitiveCatalog(say: (text: string, values?: Record<string, string | number>) => string = t, lang: WebLocale = DEFAULT_WEB_LOCALE, environment: string | (() => string) = "", appearance?: WorkbenchAppearance, delivery?: string, page: CatalogPage | { readonly section: string } = "all", markUri?: (id: string) => string | undefined): string {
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
      { value: "studio", label: say("workbench.skin.pure-studio"), current: true, attrs: { "data-board-skin": "studio" } },
      { value: "workbench", label: boardSay("workbench.catalog-board.studio.workbench"), attrs: { "data-board-skin": "workbench" } },
    ],
  });
  const directory = builtinPluginDirectory();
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
    { chapter: "platform", id: "install-sheet", title: boardSay("workbench.package-install-specimens.install-sheet-in-place-platform-area"), render: () => renderPackageInstallSection(say) },
    { chapter: "platform", id: "return-trips", title: boardSay("workbench.return-trip-specimens.back-where-were"), render: () => renderReturnTripSection(say) },
    { chapter: "platform", id: "collab", title: boardSay("workbench.collab-specimens.collaboration-parts"), render: () => renderCollabSection(boardSay) },
    { chapter: "platform", id: "session-sources", title: boardSay("workbench.session-source-specimens.title"), render: () => renderSessionSourceSection() },
    { chapter: "platform", id: "review-deck", title: boardSay("workbench.catalog-review-deck.title"), render: () => renderReviewDeckSection(boardSay) },
    { chapter: "shell", id: "bar", title: boardSay("workbench.primitive-catalog.bar-and-overlays"), render: () => renderBarSection(boardSay, lang) },
    { chapter: "shell", id: "navigation", title: boardSay("workbench.navigation-specimens.workbench-navigation"), render: () => renderNavigationSection(say, lang) },
    { chapter: "shell", id: "work-line", title: boardSay("workbench.work-line-specimens.work-line"), render: () => renderWorkLineSection(lang) },
  ];
  const options: CatalogOptions = {
    get plugins() { return iconInventoryPlugins(boardSay); },
    say: boardSay,
    delivery,
    ...(environment ? {
      presentationLocale: lang,
      presentationPlugins: directory.map(entry => ({
        id: entry.plugin_id, name: entry.name, declared: (manifestFor(entry.plugin_id)?.presentation?.objects.length ?? 0) > 0,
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
  <style>${SUBTASK_CONVERSATION_STYLES}${SUBTASK_SPECIMEN_STYLES}${REVIEW_DECK_SECTION_STYLES}${ON_DEMAND_HELP_SPECIMEN_STYLES}${FOUNDATION_SPECIMEN_STYLES}${CONDITIONS_SECTION_STYLES}${ASSISTANT_SECTION_STYLES}${PLUGIN_ROWS_SECTION_STYLES}${COLLAB_SECTION_STYLES}${SESSION_SOURCE_SECTION_STYLES}${NAVIGATION_SECTION_STYLES}${SERVICE_CONNECTION_SECTION_STYLES}${RETURN_TRIP_SECTION_STYLES}${SETTINGS_ROWS_SECTION_STYLES}${PLATFORM_AREA_STYLES}${CONNECTION_NEED_SECTION_STYLES}${PACKAGE_INSTALL_SECTION_STYLES}${environment ? ENVIRONMENT_SECTION_STYLES : ""}${studio.css}</style>
</head>
<body class="mw-catalog-page settings-page" data-studio="${studio.scope}" data-ui-skin="${studio.scope}">
  <script>try { if (sessionStorage.getItem("mw-board-skin") === "workbench") delete document.body.dataset.uiSkin; } catch {}</script>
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
  <script>${ARRIVAL_MOTION_CLIENT_SCRIPT}${SPECIMEN_SCRIPT}${COLLAB_SECTION_SCRIPT}${SERVICE_CONNECTION_SECTION_SCRIPT}</script>${environment ? `\n  <script>${ENVIRONMENT_SECTION_SCRIPT}</script>` : ""}
</body>
</html>`;
}
