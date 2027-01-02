import { readFileSync } from "node:fs";
import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { FRAME_VISIBILITY_RELAY_SCRIPT, UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { lazyClientScript } from "../client-script.js";
import { ACCOUNT_CLIENT_SCRIPT, SESSION_CLIENT_SCRIPT } from "../browser-assets.js";
import { t as uiText, escapeHtml, icon, renderButton, renderEmpty, renderKbd, renderSpinner, renderStateRing, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  ARRIVAL_MOTION_CLIENT_SCRIPT,
  DROP_ZONE_CLIENT_SCRIPT,
  SELECT_MENU_CLIENT_SCRIPT,
  VISUAL_FOUNDATION_CLIENT_SCRIPT,
  renderBarCircles,
  renderCaption,
  renderIconSprite,
  renderWordmark,
  THEME_BOOTSTRAP_SCRIPT,
  MOLIS_WORK_THEME_STORAGE_KEY,
} from "@molis-ai/molis-work-design-system";
import { renderAssistantDock } from "../assistant-dock.js";
import { renderGlobalSearchOverlay } from "../immersive-shell.js";
import { homePluginSideTabs } from "../side-view-document.js";
import { SIDE_MEMORY_SCRIPT } from "../memory/ui.js";
import { renderSidePanel, renderSideTools, SIDE_PANEL_SCRIPT, SIDE_PANEL_STYLES } from "../side-panel.js";
import { ACCOUNT_REGISTRATION_BODY, NO_FAVICON_LINK, renderShellEnvironmentBadge, renderWorkbenchDocument } from "../document-shell.js";
import { createWorkbenchLocale, LOCALE_COOKIE } from "../i18n.js";
import { renderInlinePageText, renderLanguageHead, WORKBENCH_LANGUAGES, type InlinePageText } from "../language-resource.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearance, type WorkbenchAppearancePorts, renderAppearanceNotice } from "../settings-appearance.js";
import type { WebProjectNavigation } from "../settings-navigation.js";
import { renderPluginDirectoryData, type PluginDirectory } from "../plugin-directory.js";
import { pluginDirectoryFor } from "../plugin-catalog.js";
import { LOGIN_ENTRY_STYLES } from "../styles/arrival.js";
import { BACKGROUND_TASKS_STYLES } from "../styles/workbench-frame.js";
import { agoWords, projectLineNow, projectLineRunning, renderProjectLine, renderProjectLineFailed, type ProjectLineView } from "./project-line.js";
import type { ProjectLine } from "@molis-ai/molis-work-contracts/services/project-line";


/** Provider marks are part of the sign-in choices, independent of installed integrations. */
export const LOGIN_PROVIDER_MARKS = `<template data-login-mark="GOOGLE">
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M22.6 12.2c0-.75-.07-1.48-.19-2.2H12v4.3h5.95A5.4 5.4 0 0 1 15.65 18a7 7 0 1 1 1.03-10.91l3.19-3.21A11.2 11.2 0 1 0 12 23.2c6.3 0 10.6-4.45 10.6-11Z"/></svg>
</template><template data-login-mark="GITHUB">
  <svg aria-hidden="true" viewBox="0 0 512 512" fill="currentColor"><path d="M256 6.3C114.6 6.3 0 120.9 0 262.3c0 113.3 73.3 209 175 242.9 12.8 2.2 17.6-5.4 17.6-12.2 0-6.1-.3-26.2-.3-47.7-64.3 11.8-81-15.7-86.1-30.1-2.9-7.4-15.4-30.1-26.2-36.2-9-4.8-21.8-16.6-.3-17 20.2-.3 34.6 18.6 39.4 26.2 23 38.7 59.8 27.8 74.6 21.1 2.2-16.6 9-27.8 16.3-34.2-57-6.4-116.5-28.5-116.5-126.4 0-27.8 9.9-50.9 26.2-68.8-2.6-6.4-11.5-32.6 2.6-67.8 0 0 21.4-6.7 70.4 26.2 20.5-5.8 42.2-8.6 64-8.6s43.5 2.9 64 8.6c49-33.3 70.4-26.2 70.4-26.2 14.1 35.2 5.1 61.4 2.6 67.8 16.3 17.9 26.2 40.6 26.2 68.8 0 98.2-59.8 120-116.8 126.4 9.3 8 17.3 23.4 17.3 47.4 0 34.2-.3 61.8-.3 70.4 0 6.7 4.8 14.7 17.6 12.2C438.7 471.3 512 375.3 512 262.3c0-141.4-114.6-256-256-256"/></svg>
</template>`;

export const CHOOSER_CLIENT_SCRIPT = readFileSync(new URL("../../dist/chooser-client.js", import.meta.url), "utf8");

/**
 * The project list's search of the person's own content (BL-041): the workbench's search dialog in its Home variant. Its program is
 * served once as `/assets/molis-work-chooser-search.js` and fetched on the first press of 「找」 (⌘K), so the project list's
 * own document, read on every visit, does not carry it (user 2026-11-12). The dialog's markup and the plugin directory stay in the page.
 */
export const renderMolisWorkChooserSearchClientScript = lazyClientScript("../../dist/chooser-search.js", import.meta.url);

/**
 * The frame every arrival screen shares: a titlebar, a stage and the resident bottom bar on the desk. A screen is
 * what goes inside the stage and the bar's three blocks; the frame itself never moves (specs/archive/project-arrival-flow).
 */
export interface ArrivalShellPrimitives {
  accountRegistration?: boolean;
  environmentName?(): "dev" | "test" | undefined;
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
  htmlLang(): string;
  renderIconSprite(): string;
  controlTokenMeta(token: string): string;
  /** The theme preference, and the native window's safe insets. Runs before the first paint. */
  themeBootstrapScript: string;
  appearance?: WorkbenchAppearancePorts;
}

/** What the chooser remembers about this Home's projects. Presentation only; the Host reads it from `config/project-arrival.json`. */
export interface ChooserArrival {
  eventCursor?: string;
  space_kind?: "local" | "personal" | "team";
  now: string;
  /** The last space opened stays selected, even when the workbench is pinned above it. */
  last_project_id: string | null;
  /** When each project was last opened here. */
  opened: Readonly<Record<string, string>>;
  /** Each project's line of matters as it was last kept, and the sentence that introduces it. Reading them opens no project. */
  lines?: Readonly<Record<string, { line: ProjectLine | null; description: string | null }>>;
  /** The projects open in this Host now: their lines are read again once the page is there. */
  live?: ReadonlySet<string>;
  /** The project list could not be read: the chooser says so where the list would be, and the personal space still opens. */
  load_error?: boolean;
  /** The plugins the Home's pages run, as each project page has them: where a personal search hit opens (BL-041). */
  plugin_directory?: PluginDirectory;
}

type ArrivalScreen = "chooser" | "opening" | "welcome" | "onboard" | "update";

interface ArrivalTitlebarOptions {
  space?: string;
  /** What is within reach at the right: the capabilities, the settings and the right side's tools; or the screen's own controls; or nothing. */
  tools?: string | false;
  /** The onboarding's way past every step, always in the same place: what it says in full, and the one word a narrow window has room for. */
  skip?: { label: string; short: string };
}

interface ArrivalDocumentOptions {
  eventCursor?: string;
  ownerText?: readonly InlinePageText[];
  title: string;
  screen: ArrivalScreen;
  /** What the body carries for tests and styles (`data-arrival`, `data-onboarding-mode`, …). */
  bodyAttrs?: string;
  controlToken: string;
  titlebar: ArrivalTitlebarOptions;
  directory?: PluginDirectory;
  /** Rendered into the stage and bar by the screen. */
  stage: string;
  /** With `side`, the bar's end holds the right side's tools, as the workbench has them. */
  bar: string | ((sideTools: string) => string);
  /** The background tasks as one of the right side's blocks, where the screen reads them (the project list). */
  tasks?: boolean;
  /** Rendered after the frame: templates, dialogs. */
  after?: string;
  /** The scripts of this screen, in order, already joined. */
  scripts: string;
}

// Static boot code is identical across projects and languages. Keep the request helper and page data in the document.
export const ARRIVAL_CLIENT_SCRIPT = SESSION_CLIENT_SCRIPT + VISUAL_FOUNDATION_CLIENT_SCRIPT + ARRIVAL_MOTION_CLIENT_SCRIPT + DROP_ZONE_CLIENT_SCRIPT;
export const ARRIVAL_CLIENT_TAGS = `<script>${UI_REQUEST_CLIENT_SCRIPT}</script><script src="/assets/molis-work-arrival.js"></script>`;

function caption() {
  return renderCaption({ label: uiText.text("workbench.shell.pause-title-animation"), playLabel: uiText.text("workbench.shell.play-title-animation"), title: uiText.text("workbench.shell.click-pause-play") });
}

export function createArrivalShell(p: ArrivalShellPrimitives) {
  const { escapeHtml, icon } = p;

  function tools(options: ArrivalTitlebarOptions, sideTools: string): string {
    const link = (path: string, glyph: PluginIconName, label: string, aria: string) =>
      `<a class="mw-btn mw-btn--ghost mw-btn--md" data-slot="button" href="${path}" aria-label="${escapeHtml(aria)}">${icon(glyph)}<span data-slot="button-label">${escapeHtml(label)}</span></a>`;
    const global = options.tools === false ? "" : options.tools ?? `<span class="arrival-global">${link("/settings/kit", "sparkles", uiText.text("workbench.shell.capabilities"), uiText.text("workbench.shell.open-capabilities"))}${link("/settings/appearance", "settings", uiText.text("workbench.shell.settings"), uiText.text("workbench.shell.open-system-settings"))}${sideTools}</span>`;
    return `<nav class="arrival-tools" aria-label="${uiText("workbench.shell.everywhere")}">${global}${options.skip ? `<button class="mw-btn mw-btn--secondary mw-btn--lg arrival-skip" data-slot="button" type="button" id="cx-skip" data-action="skip" aria-label="${escapeHtml(options.skip.label)}"><span data-slot="button-label">${escapeHtml(options.skip.label)}</span><span class="arrival-skip__short" aria-hidden="true">${escapeHtml(options.skip.short)}</span></button>` : ""}</nav>`;
  }

  /** The titlebar: the mark and its wordmark, and what is within reach on the right. */
  function titlebar(options: ArrivalTitlebarOptions, sideTools: string): string {
    const drag = ' data-tauri-drag-region="deep"';
    const space = options.space ? `<span class="arrival-space"${drag}><span aria-hidden="true">/</span><span data-current-space aria-live="polite">${escapeHtml(options.space)}</span></span>` : "";
    return `<header class="arrival-titlebar" data-region="titlebar"${drag}><span class="arrival-brand"${drag}>${icon("brand")}${renderWordmark()}</span>${space}<span class="arrival-spacer"${drag}></span>${tools(options, sideTools)}</header>`;
  }

  /** The bar: three blocks on the desk. The center is a whole element (the Assistant's island, or a status). */
  function bar(options: { kind: string; start?: string; center?: string; end?: string }): string {
    return `<div class="workbench-bar arrival-bar" data-bar="${escapeHtml(options.kind)}" aria-label="${uiText("workbench.shell.bottom-bar")}"><div class="bar-start">${options.start ?? ""}</div>${options.center ?? '<div class="bar-center"></div>'}<div class="bar-end">${options.end ?? ""}</div></div>`;
  }

  function document(options: ArrivalDocumentOptions): string {
    const sideTabs = options.titlebar.tools === false ? [] : homePluginSideTabs("", options.directory);
    const sideViews = { projectTools: false, tasks: options.tasks === true };
    const hasSide = sideTabs.length > 0 || sideViews.tasks;
    const side = hasSide ? renderSidePanel(p, sideTabs, sideViews) : "";
    const sideTools = hasSide ? renderSideTools(sideTabs, sideViews) : "";
    const appearance = p.appearance?.current();
    return `<!doctype html>
<html lang="${p.htmlLang()}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${NO_FAVICON_LINK}
  ${p.controlTokenMeta(options.controlToken)}${options.eventCursor ? `<meta name="molis-work-event-cursor" content="${escapeHtml(options.eventCursor)}">` : ""}
  <title>${escapeHtml(options.title)}</title>
  ${renderInlinePageText(options.ownerText ?? [])}${renderLanguageHead(p.htmlLang())}
  <script>${p.themeBootstrapScript}</script>
  <link rel="stylesheet" href="/assets/molis-work-arrival.css">${appearanceHead(appearance)}
  ${hasSide ? `<style>${SIDE_PANEL_STYLES}${sideViews.tasks ? BACKGROUND_TASKS_STYLES : ""}body.immersive-workbench.arrival-page{--desktop-titlebar-height:var(--arrival-titlebar-h)}</style>` : ""}
</head>
<body${p.accountRegistration ? ACCOUNT_REGISTRATION_BODY : ''} class="arrival-page immersive-workbench" data-arrival="${options.screen}"${options.bodyAttrs ?? ""}>
  ${p.renderIconSprite()}
  <div class="arrival" data-workspace data-screen="${options.screen}">
    ${titlebar(options.titlebar, sideTools)}
    ${options.stage}
    ${typeof options.bar === "string" ? options.bar : options.bar(sideTools)}
    ${side}
  </div>
  ${options.after ?? ""}${renderAppearanceNotice(appearance)}${renderShellEnvironmentBadge(p.environmentName?.())}
  <script>${options.scripts}${sideTabs.length ? FRAME_VISIBILITY_RELAY_SCRIPT : ""}${hasSide ? SIDE_MEMORY_SCRIPT + SIDE_PANEL_SCRIPT : ""}</script>${appearanceClientTag(appearance)}
</body>
</html>`;
  }

  return { bar, document, caption, wordmark: () => renderWordmark() };
}

const PERSONAL = "personal";

/** One name in the list. `say`: what stands at its right when it has no matters to show. */
interface CreditRow { id: string; name: string; when: string; href: string; opened?: string; say?: string }

export function createWorkbenchProjectChooserRenderer(p: ArrivalShellPrimitives) {
  const { readText, escapeHtml, icon } = p;
  const shell = createArrivalShell(p);

  /**
   * One line of the credits: when it was last opened, small, and its name, with how much waits there or that something runs. The first one
   * is the one shown; the rest stand back by how far they are from it (`--d`).
   */
  const credit = (row: CreditRow, active: boolean, index: number, waiting: number, running: boolean) =>
    `<a class="credit" id="row-${escapeHtml(row.id)}" href="${escapeHtml(row.href)}" style="--d:${Math.min(3, index)}" data-id="${escapeHtml(row.id)}" data-name="${escapeHtml(row.name)}"${row.opened ? ` data-opened-at="${escapeHtml(row.opened)}"` : ""} tabindex="${active ? 0 : -1}"${!active ? "" : ' aria-current="true"'}><span class="credit-when">${escapeHtml(row.when)}</span><span class="credit-name"><span class="credit-words" translate="no">${escapeHtml(row.name)}</span><span class="credit-tail"><span class="credit-count" data-waiting${waiting ? "" : " hidden"}>${waiting || ""}</span><i class="credit-running" data-running${running && !waiting ? "" : " hidden"} aria-hidden="true">${renderStateRing({ state: "running" })}</i>${renderKbd("↵")}</span></span></a>`;

  /**
   * The project list, set like the credits at the end of a film (docs/design/whole-product, 项目入口): one plain ground, a small column of
   * when, a column of names, and at their right the line of matters of the one shown. Every line is in the page already, so moving from name to
   * name waits for nothing. Same frame as the workbench: the input where it always
   * is, you at its left, what opens beside at its right.
   */
  function renderMolisWorkProjectIndex(
    allProjects: readonly WebProjectNavigation[],
    controlToken = "",
    arrival: ChooserArrival = { now: new Date().toISOString(), last_project_id: null, opened: {} },
  ): string {
    const now = new Date(arrival.now);
    const lastVisit = (at?: string) => at
      ? { when: agoWords(at, now), opened: at }
      : { when: uiText.text("workbench.chooser.not-opened-yet") };
    const projects = allProjects.filter(project => project.project_id !== PERSONAL);
    // Most recently opened first; projects never opened here keep the catalog's order after them.
    const rows: CreditRow[] = projects.map((project, index) => ({ project, index, at: arrival.opened[project.project_id] ?? "" }))
      .sort((a, b) => (b.at ? 1 : 0) - (a.at ? 1 : 0) || b.at.localeCompare(a.at) || a.index - b.index)
      .map(({ project, at }) => ({ id: project.project_id, name: project.display_name, href: `/projects/${encodeURIComponent(project.project_id)}/`,
        ...lastVisit(at) }));
    const recent = rows.findIndex(row => row.id === arrival.last_project_id);
    if (recent > 0) rows.unshift(...rows.splice(recent, 1));
    // The workbench stays pinned. Keep the last selected project and its assistant target.
    const personal: CreditRow = { id: PERSONAL, name: uiText.text("workbench.chooser.personal-space"), href: `/projects/${PERSONAL}/`,
      ...lastVisit(arrival.opened[PERSONAL]) };
    const selected = arrival.last_project_id === PERSONAL ? PERSONAL : rows[0]?.id ?? PERSONAL;
    rows.unshift(personal);
    // Offer creation after the workbench only for a confirmed empty catalogue.
    const first = projects.length || arrival.load_error ? [] : [{ id: "new", name: uiText.text("workbench.chooser.new-project"), href: "/onboarding?mode=new-project",
      when: uiText.text("workbench.chooser.start-here"), say: uiText.text("workbench.chooser.one-project-one-piece-of-work") }];
    const shown = [...rows, ...first];
    const current = rows.find(row => row.id === selected)!;
    const focusIndex = shown.indexOf(current);
    const views = new Map(shown.map(row => [row.id, { project_id: row.id, personal: row.id === PERSONAL, line: projectLineNow(arrival.lines?.[row.id]?.line),
      live: arrival.live?.has(row.id) === true, description: arrival.lines?.[row.id]?.description ?? null } satisfies ProjectLineView]));
    const lineOf = (row: CreditRow): string => row.say !== undefined
      ? `<p class="credits-say"><span>${escapeHtml(row.say)}</span></p>`
      : renderProjectLine(views.get(row.id)!);
    const line = arrival.load_error
      ? `<p class="credits-say" role="alert"><span>${uiText("workbench.chooser.list-not-read-personal-works")}</span>${renderButton({ variant: "ghost", size: "sm", label: uiText.text("common.control.retry"), attrs: { "data-act": "reload-list" } })}</p>`
      : lineOf(current);
    // Known before the first paint: the first look in this window plays the opening, so the names are not shown and then taken away.
    const opening = `<script>try{if(!sessionStorage.getItem("molis-work:arrived")&&!navigator.webdriver&&!matchMedia("(prefers-reduced-motion:reduce)").matches){const d=document.documentElement.dataset;d.arriving="";setTimeout(()=>delete d.arriving,3000)}}catch{}</script>`;
    const stage = `${opening}<main class="arrival-stage" id="stage"><div class="chooser" data-view="chooser" data-selected="${escapeHtml(selected)}" data-projects="${projects.length}">
      <nav class="credits" id="chooser-dir" data-overflow-fade="block" aria-label="${uiText("workbench.chooser.personal-space-projects")}">${shown.map((row, index) => credit(row, row === current, Math.abs(index - focusIndex), views.get(row.id)!.line?.waiting ?? 0, projectLineRunning(views.get(row.id)!))).join("")}</nav>
      <section class="credits-line" id="chooser-line" aria-label="${uiText("workbench.project-line.label")}">${line}</section>
      <p class="ob-error" role="alert" data-chooser-search-error hidden></p>
    </div></main>`;

    const find = `<button class="mw-btn mw-btn--ghost mw-btn--md" data-slot="button" type="button" data-global-search-open aria-haspopup="dialog" aria-keyshortcuts="Meta+K" aria-label="${uiText("workbench.chooser.find")}">${icon("search")}<span data-slot="button-label">${uiText("workbench.chooser.find")}</span>${renderKbd("⌘K")}</button>`;
    const create = first.length ? "" : `<a class="mw-btn mw-btn--secondary mw-btn--md" data-slot="button" data-act="new" aria-label="${uiText("workbench.chooser.new-project")}" href="/onboarding?mode=new-project">${icon("plus")}<span data-slot="button-label">${uiText("workbench.chooser.new-project")}</span></a>`;
    // Without a current project the person's sessions open in the personal space.
    const you = uiText.text("workbench.bar.you");
    const circles = renderBarCircles({ label: you, items: [{ icon: "user", label: you, attrs: { "data-account-link": "", "data-bar-you": "", "aria-haspopup": "menu", "aria-expanded": "false" } }] });
    const own = (path: string, glyph: PluginIconName, label: string) => `<a class="mw-menu__item" href="${path}">${icon(glyph)}<span>${escapeHtml(label)}</span></a>`;
    const personalRows = own("/settings/memory", "note", uiText.text("workbench.bar.memory"))
      + own(objectLink(personal.id, { surface: EXTERNAL_SESSION_SURFACE }), "history", uiText.text("workbench.sessions.navigation-name"))
      + own("/settings/kit", "sparkles", uiText.text("workbench.shell.capabilities"))
      + own("/settings/appearance", "settings", uiText.text("workbench.shell.settings"));

    const templates = `${shown.map(row => `<template data-line-of="${escapeHtml(row.id)}">${lineOf(row)}</template>`).join("")}<template data-line-failed>${renderProjectLineFailed()}</template><template data-account-menu-rows>${personalRows}</template>`;
    const data = JSON.stringify({ loadError: Boolean(arrival.load_error) });
    return shell.document({
      title: uiText.text("workbench.chooser.choose-project-molis-work"), screen: "chooser", controlToken, eventCursor: arrival.eventCursor,
      directory: pluginDirectoryFor(arrival.plugin_directory),
      titlebar: {
        tools: find + create,
        space: arrival.space_kind === "team" ? uiText.text("workbench.spaces.team")
          : arrival.space_kind === "personal" ? uiText.text("workbench.account-menu.personal-space") : uiText.text("workbench.account-menu.local-space"),
      }, tasks: true, stage,
      bar: sideTools => shell.bar({ kind: "chooser", start: circles, center: renderAssistantDock({ readText, icon }), end: sideTools }),
      after: `${renderGlobalSearchOverlay({ icon }, { home: true })}${renderPluginDirectoryData(pluginDirectoryFor(arrival.plugin_directory))}${templates}<script type="application/json" id="arrival-data">${data}</script>${ARRIVAL_CLIENT_TAGS}`,
      scripts: CHOOSER_CLIENT_SCRIPT,
    });
  }

  return { renderMolisWorkProjectIndex };
}

const loginMark = readFileSync(new URL("../../dist/login-mark.js", import.meta.url), "utf8").trim();
const login = readFileSync(new URL("../../dist/login-entry.js", import.meta.url), "utf8").trim();
const sameOrigin = readFileSync(new URL("../../dist/account-same-origin.js", import.meta.url), "utf8");

/**
 * The same workbench document and account controls, without opening an anonymous business Home. This document only stands in
 * for the address while the account is not there yet (signing in, switching, not ready), so 「重试」 opens the address again: a
 * navigation to a fresh entry document with a fresh page proof, never a reuse of the one a failed attachment may have spent.
 */
export function renderPersonalAccountEntry(controlToken: string, message?: string,
  locale: Pick<ReturnType<typeof createWorkbenchLocale>, "htmlLang"> = createWorkbenchLocale(() => "zh"), nativeBootstrap = "", installationLogin = false, environmentName?: "dev" | "test", appearance?: WorkbenchAppearance, methods?: readonly string[]): string {
  const showLogin = installationLogin && !message;
  const tools = showLogin ? `<span class="arrival-spacer"></span><nav class="arrival-tools" aria-label="${escapeHtml(uiText.text("workbench.account.appearance"))}">
    <button type="button" class="mw-btn mw-btn--ghost" data-account-theme="${MOLIS_WORK_THEME_STORAGE_KEY}" aria-label="${escapeHtml(uiText.text("workbench.account.appearance"))}">${icon("sun")}</button>
    <select class="mw-select" data-account-language="${LOCALE_COOKIE}" aria-label="${escapeHtml(uiText.text("workbench.i18n.language"))}">
      ${WORKBENCH_LANGUAGES.languages.map(language => `<option value="${escapeHtml(language.tag)}" lang="${escapeHtml(language.html_lang)}"${language.html_lang === locale.htmlLang() ? " selected" : ""}>${escapeHtml(language.name)}</option>`).join("")}
    </select>
  </nav>` : "";
  const client = showLogin ? SELECT_MENU_CLIENT_SCRIPT + ACCOUNT_CLIENT_SCRIPT : `;${login}(${!!message});`;
  return renderWorkbenchDocument({lang: locale.htmlLang(), title: "Molis Work",
    body_attributes: {class: "arrival-page immersive-workbench", "data-arrival": "welcome", "data-account-entry": true, "data-login-methods": methods ? JSON.stringify(methods) : null},
    head_html: `<meta name="molis-work-page-session" content="${escapeHtml(controlToken)}"><script>${THEME_BOOTSTRAP_SCRIPT}${nativeBootstrap}</script><link rel="stylesheet" href="/assets/molis-work-arrival.css">${appearanceHead(appearance)}<style>${LOGIN_ENTRY_STYLES}</style>`,
    body_html: `${renderIconSprite()}<div class="arrival login-page" data-screen="welcome">
      <header class="arrival-titlebar" data-region="titlebar" data-tauri-drag-region="deep"><span class="arrival-brand" data-tauri-drag-region="deep">${icon("brand")}</span>${tools}</header>
      <main class="arrival-stage"><div class="stage-single"><div class="stage-sheet opening login-layout">
        <div class="opening-glow" aria-hidden="true"></div>
        <div class="opening-copy">
          <span class="login-rule" aria-hidden="true"></span>
          <div class="opening-caption">${caption()}</div>
          <h1 class="ob-greeting-wordmark">${renderWordmark()}</h1>
        </div>
        <div class="login-body">
          ${LOGIN_PROVIDER_MARKS}
          <template data-login-mark="login">${icon("key")}</template>
          <template data-login-mark="email">${icon("mail")}</template>
          <template data-login-mark="phone">${icon("message")}</template>
          <template data-login-mark="submit">${icon("arrow")}${renderSpinner()}</template>
          <p role="status" data-account-entry-status>${escapeHtml(message ?? (installationLogin ? "" : uiText.text("workbench.shell.opening-sign-in")))}</p>
          <button type="button" class="mw-btn mw-btn--secondary" data-account-entry-retry${message ? "" : " hidden"}>${escapeHtml(uiText.text("common.control.retry"))}</button>
          <button type="button" class="mw-btn mw-btn--primary" data-unified-account-link hidden>${uiText("workbench.account.sign")}</button>
        </div>
      </div></div></main>
    </div>${renderShellEnvironmentBadge(environmentName)}
      <script>${ARRIVAL_MOTION_CLIENT_SCRIPT};${loginMark}(${installationLogin});</script>
      <script>${UI_REQUEST_CLIENT_SCRIPT}${client}</script>`});
}

/** Credential-free document for external entry; the next navigation uses the normal session rules. */
export function renderAccountSameOriginEntry(): string {
  return '<!doctype html><meta charset="utf-8"><title>Molis Work</title><script>' + sameOrigin + '</script><noscript><a href="/">Molis Work</a></noscript>';
}

/** A failed page can be retried on the same URL even when the Workbench client cannot load. */
export function renderServiceUnavailablePage(lang: string): string {
  const title = uiText.text("workbench.http.service-unavailable");
  const notice = renderEmpty({
    icon: "circle-alert",
    className: "mw-empty--error",
    title,
    body: uiText.text("workbench.http.service-unavailable-next"),
    action: `<a class="mw-btn mw-btn--secondary mw-btn--lg" data-slot="button" href=""><span data-slot="button-label">${uiText("common.control.retry")}</span></a>`,
  });
  return renderWorkbenchDocument({
    lang,
    title: `${title} · Molis Work`,
    body_attributes: { class: "arrival-page immersive-workbench" },
    head_html: `<script>${THEME_BOOTSTRAP_SCRIPT}</script><link rel="stylesheet" href="/assets/molis-work-arrival.css">`,
    body_html: `${renderIconSprite()}<div class="arrival" data-screen="unavailable">
      <header class="arrival-titlebar" data-tauri-drag-region="deep"><span class="arrival-brand">${icon("brand")}${renderWordmark()}</span></header>
      <main class="arrival-stage"><div class="stage-single"><div class="stage-sheet">${notice}</div></div></main>
    </div>`,
  }, { languageScript: false });
}
