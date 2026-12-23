import { readFileSync } from "node:fs";
import { FRAME_VISIBILITY_RELAY_SCRIPT, UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { AUTOMATION_RECOMMENDATIONS_LOADER, CAPABILITY_ASSET_LOADER, RUNTIME_PANEL_CLIENT_SCRIPT, SESSION_CLIENT_SCRIPT } from "../scripts/control.js";
import { ACCOUNT_CLIENT_SCRIPT } from "../scripts/account.js";
import { t as uiText, escapeHtml, icon, renderButton, renderDirectoryHeading, renderDirectoryRow, renderEmpty, renderKbd, renderSpinner, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  ARRIVAL_MOTION_CLIENT_SCRIPT,
  COMPOSER_LOADER_CLIENT_SCRIPT,
  DROP_ZONE_CLIENT_SCRIPT,
  INPUT_RECEIPTS_CLIENT_SCRIPT,
  INTERACTION_CLIENT_SCRIPT_TYPED_DATES,
  VISUAL_FOUNDATION_CLIENT_SCRIPT,
  renderBarContext,
  renderCaption,
  renderIconSprite,
  renderProjectMonogram,
  renderWordmark,
  THEME_BOOTSTRAP_SCRIPT,
  MOLIS_WORK_THEME_STORAGE_KEY,
} from "@molis-ai/molis-work-design-system";
import { renderAssistantDock } from "../assistant-dock.js";
import { renderGlobalSearchOverlay } from "../immersive-shell.js";
import { homePluginSideTabs } from "../side-view-document.js";
import { renderSidePanel, renderSideTools, SIDE_PANEL_SCRIPT, SIDE_PANEL_STYLES } from "../side-panel.js";
import { ACCOUNT_REGISTRATION_BODY, NO_FAVICON_LINK, renderShellEnvironmentBadge, renderWorkbenchDocument } from "../document-shell.js";
import { createWorkbenchLocale, LOCALE_COOKIE } from "../i18n.js";
import { renderInlinePageText, renderLanguageHead, WORKBENCH_LANGUAGES, type InlinePageText } from "../language-resource.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearance, type WorkbenchAppearancePorts, renderAppearanceNotice } from "../settings-appearance.js";
import type { WebProjectNavigation } from "../settings-navigation.js";
import { renderPluginDirectoryData, type PluginDirectory } from "../plugin-directory.js";
import { pluginDirectoryFor } from "../plugin-catalog.js";
import { LOGIN_ENTRY_STYLES } from "../styles/arrival.js";
import { createBriefTime, createWorkbenchProjectBriefRenderer } from "./project-brief.js";

export { RUNTIME_PANEL_CLIENT_SCRIPT } from "../scripts/control.js";

/** Provider marks are part of the sign-in choices, independent of installed integrations. */
export const LOGIN_PROVIDER_MARKS = `<template data-login-mark="GOOGLE">
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M22.6 12.2c0-.75-.07-1.48-.19-2.2H12v4.3h5.95A5.4 5.4 0 0 1 15.65 18a7 7 0 1 1 1.03-10.91l3.19-3.21A11.2 11.2 0 1 0 12 23.2c6.3 0 10.6-4.45 10.6-11Z"/></svg>
</template><template data-login-mark="GITHUB">
  <svg aria-hidden="true" viewBox="0 0 512 512" fill="currentColor"><path d="M256 6.3C114.6 6.3 0 120.9 0 262.3c0 113.3 73.3 209 175 242.9 12.8 2.2 17.6-5.4 17.6-12.2 0-6.1-.3-26.2-.3-47.7-64.3 11.8-81-15.7-86.1-30.1-2.9-7.4-15.4-30.1-26.2-36.2-9-4.8-21.8-16.6-.3-17 20.2-.3 34.6 18.6 39.4 26.2 23 38.7 59.8 27.8 74.6 21.1 2.2-16.6 9-27.8 16.3-34.2-57-6.4-116.5-28.5-116.5-126.4 0-27.8 9.9-50.9 26.2-68.8-2.6-6.4-11.5-32.6 2.6-67.8 0 0 21.4-6.7 70.4 26.2 20.5-5.8 42.2-8.6 64-8.6s43.5 2.9 64 8.6c49-33.3 70.4-26.2 70.4-26.2 14.1 35.2 5.1 61.4 2.6 67.8 16.3 17.9 26.2 40.6 26.2 68.8 0 98.2-59.8 120-116.8 126.4 9.3 8 17.3 23.4 17.3 47.4 0 34.2-.3 61.8-.3 70.4 0 6.7 4.8 14.7 17.6 12.2C438.7 471.3 512 375.3 512 262.3c0-141.4-114.6-256-256-256"/></svg>
</template>`;

export const CHOOSER_CLIENT_SCRIPT = readFileSync(new URL("../../dist/chooser-client.js", import.meta.url), "utf8");

/**
 * The project list's search of the person's own content (BL-041): the workbench's search dialog in its Home variant. Its program is
 * served once as `/assets/molis-work-chooser-search.js` and fetched on the first press of 「搜索个人内容」, so the project list's
 * own document, read on every visit, does not carry it (user 2026-11-12). The dialog's markup and the plugin directory stay in the page.
 */
let chooserSearchClient: string | undefined;
export function renderMolisWorkChooserSearchClientScript(): string {
  return chooserSearchClient ??= readFileSync(new URL("../../dist/chooser-search.js", import.meta.url), "utf8");
}

/**
 * Where what runs on its own here is shown (specs/proactive-assistant/resident-runtime-design.md §4): the notice of what was missed at
 * the top of the project chooser when Molis Work opens again. The page's program (`RUNTIME_PANEL_CLIENT_SCRIPT`) fills it from
 * `/api/runtime/overview`; it stays hidden until there is something to say.
 */
export function renderRuntimePanel(): string {
  return `<section class="runtime-panel" data-runtime-panel aria-label="${uiText("workbench.runtime-panel.label")}" hidden><div data-runtime-body aria-live="polite"></div></section>`;
}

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

/** What the chooser needs besides the frame: dates in the person's language. */
export interface ArrivalPrimitives extends ArrivalShellPrimitives {
  dateTimeLocale(): string;
}

/** What the chooser remembers about this Home's projects. Presentation only; the Host reads it from `config/project-arrival.json`. */
export interface ChooserArrival {
  eventCursor?: string;
  space_kind?: "local" | "personal" | "team";
  now: string;
  /** The project last opened, preselected so Enter continues where the person was. */
  last_project_id: string | null;
  /** When each project was last opened here. */
  opened: Readonly<Record<string, string>>;
  /** The project list could not be read: the chooser says so where the list would be, and the personal space still opens. */
  load_error?: boolean;
  /** The plugins the Home's pages run, as each project page has them: where a personal search hit opens (BL-041). */
  plugin_directory?: PluginDirectory;
}

type ArrivalScreen = "chooser" | "opening" | "welcome" | "onboard" | "update";

interface ArrivalTitlebarOptions {
  /** The chooser keeps the account/space switcher available before opening a project. */
  account?: boolean;
  /** The AI caption sits beside the wordmark on the chooser only. */
  caption?: boolean;
  /** The account, capabilities, settings and the right side's tabs; the opening has none of them. */
  tools?: boolean;
  /** The background tasks as a tab of the right side, where the screen reads them (the chooser). */
  tasks?: boolean;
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
  bar: string;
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
    const global = options.tools === false ? "" : `<span class="arrival-global">${link("/settings/kit", "sparkles", uiText.text("workbench.shell.capabilities"), uiText.text("workbench.shell.open-capabilities"))}${link("/settings/appearance", "settings", uiText.text("workbench.shell.settings"), uiText.text("workbench.shell.open-system-settings"))}${sideTools}</span>`;
    const account = options.account ? `<button class="mw-btn mw-btn--ghost mw-btn--md" data-slot="button" type="button" data-account-link aria-label="${uiText("workbench.shell.account")}">${icon("user")}<span data-slot="button-label" data-personal-name>${uiText("workbench.shell.not-signed")}</span></button>` : "";
    return `<nav class="arrival-tools" aria-label="${uiText("workbench.shell.everywhere")}">${account}${global}${options.skip ? `<button class="mw-btn mw-btn--secondary mw-btn--lg arrival-skip" data-slot="button" type="button" id="cx-skip" data-action="skip" aria-label="${escapeHtml(options.skip.label)}"><span data-slot="button-label">${escapeHtml(options.skip.label)}</span><span class="arrival-skip__short" aria-hidden="true">${escapeHtml(options.skip.short)}</span></button>` : ""}</nav>`;
  }

  /** The titlebar: the mark and its wordmark, the caption on the chooser, and what is within reach on the right. */
  function titlebar(options: ArrivalTitlebarOptions, sideTools: string): string {
    const drag = ' data-tauri-drag-region="deep"';
    return `<header class="arrival-titlebar" data-region="titlebar"${drag}><span class="arrival-brand"${drag}>${icon("brand")}${renderWordmark()}</span>${options.caption ? caption() : ""}<span class="arrival-spacer"${drag}></span>${tools(options, sideTools)}</header>`;
  }

  /** The bar: three blocks on the desk. The center is a whole element (the Assistant's island, or a status). */
  function bar(options: { kind: string; start?: string; center?: string; end?: string }): string {
    return `<div class="workbench-bar arrival-bar" data-bar="${escapeHtml(options.kind)}" aria-label="${uiText("workbench.shell.bottom-bar")}"><div class="bar-start">${options.start ?? ""}</div>${options.center ?? '<div class="bar-center"></div>'}<div class="bar-end">${options.end ?? ""}</div></div>`;
  }

  function document(options: ArrivalDocumentOptions): string {
    const sideTabs = options.titlebar.tools === false ? [] : homePluginSideTabs("", options.directory);
    const sideViews = { projectTools: false, tasks: options.titlebar.tools !== false && options.titlebar.tasks === true };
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
  ${hasSide ? `<style>${SIDE_PANEL_STYLES}body.immersive-workbench.arrival-page{--desktop-titlebar-height:var(--arrival-titlebar-h)}</style>` : ""}
</head>
<body${p.accountRegistration ? ACCOUNT_REGISTRATION_BODY : ''} class="arrival-page immersive-workbench" data-arrival="${options.screen}"${options.bodyAttrs ?? ""}>
  ${p.renderIconSprite()}
  <div class="arrival" data-workspace data-screen="${options.screen}">
    ${titlebar(options.titlebar, sideTools)}
    ${options.stage}
    ${options.bar}
    ${side}
  </div>
  ${options.after ?? ""}${renderAppearanceNotice(appearance)}${renderShellEnvironmentBadge(p.environmentName?.())}
  <script>${options.scripts}${options.screen === "chooser" ? ACCOUNT_CLIENT_SCRIPT : ""}${sideTabs.length ? FRAME_VISIBILITY_RELAY_SCRIPT : ""}${hasSide ? SIDE_PANEL_SCRIPT : ""}</script>${appearanceClientTag(appearance)}
</body>
</html>`;
  }

  return { bar, document, caption, wordmark: () => renderWordmark() };
}

const PERSONAL = "personal";

export function createWorkbenchProjectChooserRenderer(p: ArrivalPrimitives) {
  const { readText, escapeHtml, icon } = p;
  const shell = createArrivalShell(p);
  const brief = createWorkbenchProjectBriefRenderer({ readText, escapeHtml, dateTimeLocale: p.dateTimeLocale });

  const greeting = (now: Date) => {
    const hour = now.getHours();
    return hour < 5 ? uiText.text("workbench.chooser.working-late") : hour < 11 ? uiText.text("workbench.chooser.good-morning") : hour < 13 ? uiText.text("workbench.chooser.good-midday") : hour < 18 ? uiText.text("workbench.chooser.good-afternoon") : uiText.text("workbench.chooser.good-evening");
  };

  const mark = (entry: { project_id: string; display_name: string }) =>
    entry.project_id === PERSONAL ? icon("user") : renderProjectMonogram(entry.display_name, entry.project_id, escapeHtml);

  function renderMolisWorkProjectIndex(
    allProjects: readonly WebProjectNavigation[],
    controlToken = "",
    arrival: ChooserArrival = { now: new Date().toISOString(), last_project_id: null, opened: {} },
  ): string {
    const time = createBriefTime({ readText, dateTimeLocale: p.dateTimeLocale }, arrival.now);
    const now = new Date(arrival.now);
    // The personal space is a location, not a project: it is always offered first and made when first opened.
    const personal = { project_id: PERSONAL, display_name: uiText.text("workbench.chooser.personal-space"), data_class: "user" as const };
    const projects = allProjects.filter(project => project.project_id !== PERSONAL);
    // Most recently opened first; projects never opened here keep the catalog's order after them.
    const ordered = projects.map((project, index) => ({ project, index, at: arrival.opened[project.project_id] ?? "" }))
      .sort((a, b) => (b.at ? 1 : 0) - (a.at ? 1 : 0) || b.at.localeCompare(a.at) || a.index - b.index).map(entry => entry.project);
    const last = ordered.find(project => project.project_id === arrival.last_project_id) ?? ordered[0] ?? null;
    const selected = last ? last.project_id : PERSONAL;
    const entryPath = (id: string) => `/projects/${encodeURIComponent(id)}/`;

    const row = (entry: { project_id: string; display_name: string; data_class?: string }, captionText: string) => {
      const on = entry.project_id === selected;
      return renderDirectoryRow({
        title: entry.display_name, caption: captionText, density: "meta", selected: on,
        attrs: {
          id: `row-${entry.project_id}`, role: "option", "aria-selected": String(on), tabindex: on ? "0" : "-1",
          "data-id": entry.project_id, "data-name": entry.display_name, "data-mark": mark(entry), "data-href": entryPath(entry.project_id), "data-opened-at": arrival.opened[entry.project_id] ?? null,
        },
      });
    };
    const projectRows = ordered.map(project => {
      const opened = arrival.opened[project.project_id];
      const captionText = opened ? time.ago(opened) : uiText.text("workbench.chooser.not-opened-yet");
      return row(project, captionText);
    }).join("");
    const failed = `<div class="mw-empty mw-empty--error chooser-error" role="alert"><span class="mw-empty__mark">${icon("circle-alert")}</span><h2>${uiText("workbench.chooser.can-t-read-project-list-right-now")}</h2><p>${uiText("workbench.chooser.project-directory-computer-didn-t-answer-personal-space")}</p>${renderButton({ variant: "secondary", size: "md", icon: "refresh", label: uiText.text("common.control.retry"), attrs: { "data-act": "reload-list" } })}</div>`;
    const rows = `${renderDirectoryHeading(uiText.text("workbench.chooser.personal"))}${row(personal, uiText.text("workbench.chooser.materials-work-that-belong-no-project"))}${arrival.load_error ? failed : projectRows ? `${renderDirectoryHeading(uiText.text("workbench.chooser.projects-most-recently-opened-first"))}${projectRows}` : ""}`;

    const entry = last ?? personal;
    const subtitle = last && arrival.opened[last.project_id]
      ? uiText.text("workbench.chooser.last-name-when", { name: last.display_name, when: time.ago(arrival.opened[last.project_id]!) }) : uiText.text("workbench.chooser.welcome-molis-work");
    const list = `<header class="chooser-head"><p class="chooser-greeting" data-greeting><strong>${greeting(now)}</strong><span>${escapeHtml(subtitle)}</span></p></header>${renderRuntimePanel()}
      <label class="mw-input-group chooser-search">${icon("search")}<input class="mw-input" id="chooser-q" type="search" placeholder="${uiText("workbench.chooser.search-projects")}" aria-label="${uiText("workbench.chooser.search-projects")}" autocomplete="off" spellcheck="false" aria-controls="chooser-dir"><span class="chooser-search__key">${renderKbd("⌘K")}</span></label>
      ${renderButton({ variant: "secondary", icon: "search", label: uiText("workbench.chooser.search-everywhere"), className: "chooser-personal-search", attrs: { "data-global-search-open": "", "aria-haspopup": "dialog" } })}
      <p class="ob-error" role="alert" data-chooser-search-error hidden></p>
      <div class="chooser-dir" id="chooser-dir" role="listbox" aria-label="${uiText("workbench.chooser.personal-space-projects")}">${rows}</div>
      <p class="chooser-none" data-chooser-none hidden role="status">${uiText("workbench.chooser.no-matching-projects")}</p>
      <p class="chooser-foot">${icon("folder")}<span>${uiText("workbench.chooser.projects-documents-saved-computer")}</span></p>`;

    // The right-hand sheet starts with what is known (the name); the brief arrives from the Host a moment after.
    const detail = projects.length || selected !== PERSONAL
      ? brief.renderProjectBriefLoading(entry.display_name, entry.project_id)
      : brief.renderProjectBriefLoading(personal.display_name, PERSONAL);
    const stage = `<main class="arrival-stage" id="stage"><div class="stage-split chooser" data-view="chooser" data-selected="${escapeHtml(selected)}" data-projects="${projects.length}">
      <aside class="stage-side chooser-list" id="chooser-list">${list}</aside>
      <section class="stage-sheet chooser-detail" id="chooser-detail" role="region" aria-label="${uiText("workbench.chooser.project-brief")}" aria-live="polite" tabindex="0" data-scroll>${detail}</section>
    </div></main>`;

    const personalSelected = selected === PERSONAL;
    const context = renderBarContext({ mark: mark(entry), title: entry.display_name, caption: uiText.text("workbench.chooser.previewing-enter-open") });
    const enter = `<a class="mw-btn mw-btn--primary mw-btn--lg" data-slot="button" data-act="enter" href="${entryPath(selected)}" aria-keyshortcuts="Enter"><span data-slot="button-label">${personalSelected ? uiText("workbench.chooser.open-personal-space") : uiText("workbench.chooser.open-project")}</span><kbd class="mw-btn__key" aria-hidden="true">↵</kbd></a>`;
    const create = `<a class="mw-btn mw-btn--secondary mw-btn--lg" data-slot="button" data-act="new" aria-label="${uiText("workbench.chooser.new-project")}" href="/onboarding?mode=new-project">${icon("plus")}<span data-slot="button-label">${uiText("workbench.chooser.new-project")}</span></a>`;
    const bar = shell.bar({ kind: "chooser", start: context, center: renderAssistantDock({ readText, icon }), end: `${create}${enter}` });

    // Fragments the chooser cannot make without the person's words: what to say when nothing matches, and when nothing exists yet.
    const none = renderEmpty({ icon: "search", title: uiText.text("workbench.chooser.no-project-called-q"), body: uiText.text("workbench.chooser.try-another-word-start-new-project-anything-that"),
      action: `<div class="brief-none__actions">${renderButton({ variant: "secondary", size: "lg", icon: "x", label: uiText.text("workbench.chooser.clear-search"), attrs: { "data-act": "clear-search" } })}${renderButton({ variant: "primary", size: "lg", icon: "plus", label: uiText.text("workbench.chooser.new-q"), attrs: { "data-act": "new-named" } })}</div>` });
    const nobody = renderEmpty({ icon: "folder", title: uiText.text("workbench.chooser.start-real-project"), body: uiText.text("workbench.chooser.bring-files-pages-chats-working-sort-them-into"),
      action: `<div class="brief-none__actions"><a class="mw-btn mw-btn--secondary mw-btn--lg" data-slot="button" href="/onboarding?mode=new-project">${icon("plus")}<span data-slot="button-label">${uiText("workbench.chooser.new-project")}</span></a></div>` });
    const templates = `<template data-tpl="loading">${brief.renderProjectBriefLoading("{name}", "{id}")}</template>
      <template data-tpl="error">${brief.renderProjectBriefError("{name}", "{id}", "")}</template>
      <template data-tpl="none"><article class="mw-brief brief-none">${none}</article></template>
      <template data-tpl="nobody"><article class="mw-brief brief-none">${nobody}</article></template>`;
    const data = JSON.stringify({ selected, projects: ordered.map(project => project.project_id), personalTitle: personal.display_name, firstName: last?.display_name ?? null, loadError: Boolean(arrival.load_error) })
      .replaceAll("<", "\\u003c");
    const scripts = `${COMPOSER_LOADER_CLIENT_SCRIPT}
${CHOOSER_CLIENT_SCRIPT}({ interaction: (${INTERACTION_CLIENT_SCRIPT_TYPED_DATES}), receipts: (${INPUT_RECEIPTS_CLIENT_SCRIPT}) });
${RUNTIME_PANEL_CLIENT_SCRIPT}${CAPABILITY_ASSET_LOADER}${AUTOMATION_RECOMMENDATIONS_LOADER}`;
    return shell.document({
      title: uiText.text("workbench.chooser.choose-project-molis-work"), screen: "chooser", controlToken, eventCursor: arrival.eventCursor,
      directory: pluginDirectoryFor(arrival.plugin_directory),
      titlebar: { caption: true, tasks: true, account: true }, stage, bar,
      after: `${renderGlobalSearchOverlay({ icon }, { home: true })}${renderPluginDirectoryData(pluginDirectoryFor(arrival.plugin_directory))}${templates}<script type="application/json" id="arrival-data">${data}</script>${ARRIVAL_CLIENT_TAGS}`,
      scripts,
    });
  }

  return { renderMolisWorkProjectIndex, renderProjectBrief: brief.renderProjectBrief };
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
  const tools = installationLogin && !message ? `<span class="arrival-spacer"></span><nav class="arrival-tools" aria-label="${escapeHtml(uiText.text("workbench.account.appearance"))}">
    <button type="button" class="mw-btn mw-btn--ghost" data-account-theme="${MOLIS_WORK_THEME_STORAGE_KEY}" aria-label="${escapeHtml(uiText.text("workbench.account.appearance"))}">${icon("sun")}</button>
    <select class="mw-select" data-account-language="${LOCALE_COOKIE}" aria-label="${escapeHtml(uiText.text("workbench.i18n.language"))}">
      ${WORKBENCH_LANGUAGES.languages.map(language => `<option value="${escapeHtml(language.tag)}" lang="${escapeHtml(language.html_lang)}"${language.html_lang === locale.htmlLang() ? " selected" : ""}>${escapeHtml(language.name)}</option>`).join("")}
    </select>
  </nav>` : "";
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
          <template data-login-mark="signup">${icon("mail")}</template>
          <template data-login-mark="phone">${icon("message")}</template>
          <template data-login-mark="submit">${icon("arrow")}${renderSpinner()}</template>
          <p role="status" data-account-entry-status>${escapeHtml(message ?? (installationLogin ? "" : uiText.text("workbench.shell.opening-sign-in")))}</p>
          <button type="button" class="mw-btn mw-btn--secondary" data-account-entry-retry${message ? "" : " hidden"}>${escapeHtml(uiText.text("common.control.retry"))}</button>
          <button type="button" class="mw-btn mw-btn--primary" data-unified-account-link hidden>${uiText("workbench.account.sign")}</button>
        </div>
      </div></div></main>
    </div>${renderShellEnvironmentBadge(environmentName)}
      <script>${ARRIVAL_MOTION_CLIENT_SCRIPT};${loginMark}(${installationLogin}, ${!!message});</script>
      <script>${UI_REQUEST_CLIENT_SCRIPT}${!message && installationLogin ? ACCOUNT_CLIENT_SCRIPT : `;${login}(${!!message});`}</script>`});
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
