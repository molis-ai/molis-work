import { renderCatalogExamples } from "../catalog-examples.js";
import { escapeHtml, icon, renderButton, renderDirectoryRow, renderStatusMark, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ICON_LIBRARY } from "../icons.js";
import { BASELINE_SPEC, baselineToken } from "../baseline.js";
import { renderStateRingCatalog } from "./status-ring-catalog.js";
import { renderProjectMonogram } from "../monogram.js";
import { MW_ACTION_TONES, MW_CONTENT_MARKS, MW_CONTENT_SURFACES, MW_HUES, MW_STATUS_TONES, MW_SURFACES, MW_TYPE_TONES, type MwContentMarkId, type MwHueId } from "../palette.js";
import { renderBarContext, renderBarStatus, renderBrief, renderBriefFocus, renderBriefRecent, renderBriefSection, renderBriefStatus, renderCaption, renderFileGroup, renderFileRow, renderProgressTrack, renderSteps, renderWordmark } from "./arrival.js";
import { mark, resolveCatalogSay, section, specimen, type CatalogSay } from "./catalog-parts.js";
import { CATALOG_CLIENT_SCRIPT } from "../page-clients.js";
import { choiceSection, composeSection } from "./catalog-compose.js";
import { advancedFieldSection, badgeSection, buttonSection, severityGridSection, calendarSection, feedbackSection, fieldSection, formSection, groupsSection, menuSection, overlaySection, separatorSection, tabsSection } from "./catalog-controls.js";
import { directorySection, layoutSection } from "./catalog-layout.js";
import { COMPOSER_STYLES } from "../composer-styles.js";
import { COMPOSER_BOARD_STYLES, commandsSection, composerSection, menuDescSection, micSection } from "./catalog-composer.js";
import { keepEditsSections, KEEP_EDITS_BOARD_STYLES } from "./catalog-keep-edits.js";
import { noteSection, sourceLadderSection } from "./catalog-source-ladder.js";
import { buttonGroupSection, CATALOG_PATTERN_STYLES, dataTableSection, dropZoneSection, rowsSection, statSection, tagInputSection } from "./catalog-patterns.js";
import { lookSections } from "./catalog-appearance.js";
import { APPEARANCE_BOARD_STYLES } from "./catalog-appearance-styles.js";
import { PRESENTATION_BOARD_STYLES, presentationSection, type CatalogPresentationPlugin } from "./catalog-presentation.js";
import { PRESENTATION_FORM_STYLES } from "../styles/presentation.js";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { SKILL_SELECTION_BOARD_STYLES, skillLineSection, skillWhySection } from "./catalog-skill-selection.js";
import { itemChoiceSection, itemDetailsSection, listDetailSection, SKILL_PACK_BOARD_STYLES, statusLinkSection } from "./catalog-skill-packs.js";
import { CAPABILITY_PACK_BOARD_STYLES, adoptBarSection, askRowSection, cellGridSection, detailTrailSection, iconCountsSection, itemGroupSection, leaveBarSection, nowBlockSection, placeholderListSection, replayGridSection, stateRowsSection, stickyDetailSection, textCountSection, usageSection } from "./catalog-capability-packs.js";
import { WORK_RECORDS_BOARD_STYLES, categoryBarSection, kindMarkSection } from "./catalog-work-records.js";
import { LANGUAGE_BOARD_STYLES, languageSection, motionGrammarSpecimens, pairingSection, zonesSection } from "./catalog-language.js";
import { RECOVERY_BOARD_STYLES, recoverySections } from "./recovery-parts.js";
import { CODING_BASICS_BOARD_STYLES, codingBasicsSection } from "./coding-basics.js";
import { HOME_PAGE_ADOPTION_BOARD_STYLES, homePageAdoptionSections } from "./catalog-home-page-adoption.js";
import { CATALOG_USAGE } from "./catalog-usage.js";
import { contentStatesSection, diffSection, DISPLAY_BOARD_STYLES, overflowSection } from "./catalog-display.js";
import { DIFF_VIEW_STYLES } from "../styles/diff-view.js";
import { LIST_STAGE_STYLES, STAGE_DETAIL_BAR_STYLES } from "../styles/list-stage.js";
import { NOTICE_STYLES } from "../styles/notices.js";
import { CHART_STYLES } from "../styles/charts.js";
import { COMPOSITION_STYLES } from "../styles/composition.js";
import { chartsSection, NOTICE_BOARD_STYLES, notificationsSection } from "./catalog-notices.js";
import { COMPOSITION_BOARD_STYLES, compositionBudgetSection, compositionLevelsSection, compositionSection, compositionSettingsSection } from "./catalog-composition.js";
import { detailBarSection, dimmedRowsSection, listStageSection, reflowSection, selectionBarSection, STAGE_BOARD_STYLES, widthsSection, windowBlurSection } from "./catalog-stage.js";

/** The baseline's UI catalog components (`BASELINE_SPEC.components`): the board lists one entry per kind. */
const CATALOG_COMPONENTS = BASELINE_SPEC.components;
export const PRIMITIVE_CATALOG_IDS = CATALOG_COMPONENTS.map(({ kind }) => kind);
const catalogComponents = new Map(CATALOG_COMPONENTS.map(component => [component.kind, component]));
const componentText = (ref: TextRef, read: (key: string) => string): string => "literal" in ref ? ref.literal : read(ref.key);

const SURFACE_ROLE_KEY: Record<typeof MW_SURFACES[number]["token"], string> = {
  "--page": "workbench.catalog-board.ds.pal-surf-page",
  "--paper": "workbench.catalog-board.ds.pal-surf-paper",
  "--surface-soft": "workbench.catalog-board.ds.pal-surf-soft",
  "--rail": "workbench.catalog-board.ds.pal-surf-rail",
  "--line": "workbench.catalog-board.ds.pal-surf-line",
  "--line-strong": "workbench.catalog-board.ds.pal-surf-line-strong",
};

const TYPE_TONE_ROLE_KEY: Record<typeof MW_TYPE_TONES[number]["token"], string> = {
  "--ink": "workbench.catalog-board.ds.pal-type-ink",
  "--ink-soft": "workbench.catalog-board.ds.pal-type-soft",
  "--muted": "workbench.catalog-board.ds.pal-type-muted",
  "--faint": "workbench.catalog-board.ds.pal-type-faint",
};

const ACTION_TONE_ROLE_KEY: Record<typeof MW_ACTION_TONES[number]["token"], string> = {
  "--action": "workbench.catalog-board.ds.pal-act-action",
  "--action-ink": "workbench.catalog-board.ds.pal-act-ink",
  "--accent": "workbench.catalog-board.ds.pal-act-accent",
  "--accent-soft": "workbench.catalog-board.ds.pal-act-soft",
};

const STATUS_TONE_ROLE_KEY: Record<typeof MW_STATUS_TONES[number]["token"], string> = {
  "--tone-idle": "workbench.catalog-board.ds.pal-stat-idle",
  "--tone-progress": "workbench.catalog-board.ds.pal-stat-progress",
  "--tone-attention": "workbench.catalog-board.ds.pal-stat-attention",
  "--tone-hold": "workbench.catalog-board.ds.pal-stat-hold",
  "--tone-blocked": "workbench.catalog-board.ds.pal-stat-blocked",
  "--tone-done": "workbench.catalog-board.ds.pal-stat-done",
  "--tone-quiet": "workbench.catalog-board.ds.pal-stat-quiet",
};

const HUE_ROLE_KEY: Record<MwHueId, string> = {
  gray: "workbench.catalog-board.ds.pal-hue-gray",
  brown: "workbench.catalog-board.ds.pal-hue-brown",
  orange: "workbench.catalog-board.ds.pal-hue-orange",
  yellow: "workbench.catalog-board.ds.pal-hue-yellow",
  green: "workbench.catalog-board.ds.pal-hue-green",
  mint: "workbench.catalog-board.ds.pal-hue-mint",
  cyan: "workbench.catalog-board.ds.pal-hue-cyan",
  blue: "workbench.catalog-board.ds.pal-hue-blue",
  indigo: "workbench.catalog-board.ds.pal-hue-indigo",
  purple: "workbench.catalog-board.ds.pal-hue-purple",
  pink: "workbench.catalog-board.ds.pal-hue-pink",
  red: "workbench.catalog-board.ds.pal-hue-red",
  steel: "workbench.catalog-board.ds.pal-hue-steel",
  slate: "workbench.catalog-board.ds.pal-hue-slate",
};

const CONTENT_SURFACE_ROLE_KEY: Record<typeof MW_CONTENT_SURFACES[number]["token"], string> = {
  "--content-side": "workbench.catalog-board.ds.pal-csurf-side",
  "--content-paper": "workbench.catalog-board.ds.pal-csurf-paper",
  "--content-ink": "workbench.catalog-board.ds.pal-csurf-ink",
  "--content-muted": "workbench.catalog-board.ds.pal-csurf-muted",
  "--content-line": "workbench.catalog-board.ds.pal-csurf-line",
  "--content-accent": "workbench.catalog-board.ds.pal-csurf-accent",
  "--content-select": "workbench.catalog-board.ds.pal-csurf-select",
};

const CONTENT_MARK_LABEL_KEY: Record<MwContentMarkId, string> = {
  slate: "workbench.catalog-board.ds.pal-mark-slate-label",
  blue: "workbench.catalog-board.ds.pal-mark-blue-label",
  ochre: "workbench.catalog-board.ds.pal-mark-ochre-label",
  plum: "workbench.catalog-board.ds.pal-mark-plum-label",
  clay: "workbench.catalog-board.ds.pal-mark-clay-label",
};

const CONTENT_MARK_ROLE_KEY: Record<MwContentMarkId, string> = {
  slate: "workbench.catalog-board.ds.pal-mark-slate-role",
  blue: "workbench.catalog-board.ds.pal-mark-blue-role",
  ochre: "workbench.catalog-board.ds.pal-mark-ochre-role",
  plum: "workbench.catalog-board.ds.pal-mark-plum-role",
  clay: "workbench.catalog-board.ds.pal-mark-clay-role",
};

const ICON_GROUP_KEY = {
  chrome: "workbench.catalog-board.ds.icons-group-chrome",
  action: "workbench.catalog-board.ds.icons-group-action",
  object: "workbench.catalog-board.ds.icons-group-object",
  status: "workbench.catalog-board.ds.icons-group-status",
} as const;


/** The board's chapters, in the order a designer reads it: the language, what it is made of, how it moves and shows, then what is built from it. */
export const CATALOG_CHAPTER_IDS = ["language", "composition", "icons", "controls", "feedback", "lists", "motion", "display", "patterns", "platform", "shell"] as const;
export type CatalogChapterId = typeof CATALOG_CHAPTER_IDS[number];
/** Which page of the board is drawn: the overview, one chapter, or every chapter on one page. */
export type CatalogPage = CatalogChapterId | "overview" | "all";
export const isCatalogChapterId = (value: unknown): value is CatalogChapterId => CATALOG_CHAPTER_IDS.some(id => id === value);

/** Sections a host board adds to a chapter (the workbench's own surfaces): the index, the overview and the counts are read from them. */
export interface CatalogHostSections {
  readonly chapter: CatalogChapterId;
  readonly html: string;
}

/** Where a chapter's page, or a section on it, is: the host owns the board's address; alone, every chapter is on this page. */
export type CatalogHref = (chapter: CatalogChapterId, section?: string) => string;
const samePageHref: CatalogHref = (chapter, section) => `#${section ?? `chapter-${chapter}`}`;

interface CatalogEntry { readonly id: string; readonly title: string; readonly html: string }
interface CatalogChapter { readonly id: CatalogChapterId; readonly title: string; readonly summary: string; readonly entries: readonly CatalogEntry[] }

/** Cuts rendered sections apart where each one starts: a builder that draws several can have them placed in different chapters. */
function catalogEntries(html: string): CatalogEntry[] {
  const starts = [...html.matchAll(/<section class="mw-catalog__section" id="([^"]+)"[^>]*>/g)];
  return starts.map((match, at) => {
    const part = html.slice(match.index, starts[at + 1]?.index ?? html.length).trimEnd();
    const heading = /<h2[^>]*>([\s\S]*?)<\/h2>/u.exec(part)?.[1]?.replace(/<[^>]+>/gu, "").trim();
    if (!heading) throw new Error(`组件板的 ${match[1]} 一节没有标题。`);
    return { id: match[1]!, title: heading, html: part };
  });
}
/** Classes every section draws for its own scaffolding or as plain utilities: they say nothing about which part the section shows. */
const PLAIN_CLASSES = new Set(["mw-sr-only", "mw-num", "mw-icon", "mw-kbd", "mw-spinner"]);
const BUTTON_SECTIONS = new Set(["button", "button-group"]);
/**
 * What the parts a section shows are called: the `mw-*` blocks its specimens are drawn with, most used first. Read from the
 * specimens themselves, so the names cannot drift from what the product writes. A demo's buttons are left out wherever the
 * section is not about buttons.
 */
function sectionNames(entry: CatalogEntry): string[] {
  const counts = new Map<string, number>();
  for (const [, classes] of entry.html.matchAll(/class="([^"]+)"/gu)) {
    for (const name of classes!.split(/\s+/u)) {
      if (!name.startsWith("mw-") || name.includes("__") || name.includes("--") || name.startsWith("mw-catalog") || PLAIN_CLASSES.has(name)) continue;
      if (name === "mw-btn" && !BUTTON_SECTIONS.has(entry.id)) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name);
}

/** A section as its page draws it: under the heading, what its parts are called (each copied with a press) and, where the board says so, when to use it and when not to. */
function drawEntry(entry: CatalogEntry, say: CatalogSay): string {
  const guide = CATALOG_USAGE[entry.id];
  const names = (guide?.names ?? sectionNames(entry).map(name => `.${name}`)).map(name => `<button type="button" class="mw-catalog__name" data-catalog-name="${escapeHtml(name)}" title="${escapeHtml(say("workbench.catalog-board.ds.use-copy"))}"><code>${escapeHtml(name)}</code></button>`).join("");
  const lines = [
    guide ? `<p><span>${escapeHtml(say("workbench.catalog-board.ds.use-when"))}</span>${escapeHtml(say(`workbench.catalog-board.use.${entry.id}-when`))}</p>` : "",
    guide?.avoid ? `<p><span>${escapeHtml(say("workbench.catalog-board.ds.use-avoid"))}</span>${escapeHtml(say(`workbench.catalog-board.use.${entry.id}-avoid`))}</p>` : "",
    names ? `<p><span>${escapeHtml(say("workbench.catalog-board.ds.use-names"))}</span><span class="mw-catalog__names">${names}</span></p>` : "",
  ].join("");
  if (!lines) return entry.html;
  const at = entry.html.indexOf("</h2>") + 5;
  return `${entry.html.slice(0, at)}<div class="mw-catalog__use" data-catalog-use>${lines}</div>${entry.html.slice(at)}`;
}

/** The sections of `html` whose ids are named, in the order named; the rest stay for `without`. */
const only = (html: string, ...ids: string[]) => { const entries = catalogEntries(html); return ids.map(id => entries.find(entry => entry.id === id)?.html ?? "").join("\n"); };
const without = (html: string, ...ids: string[]) => catalogEntries(html).filter(entry => !ids.includes(entry.id)).map(entry => entry.html).join("\n");

/** The chapter every section is in. */
function catalogSectionChapters(chapters: readonly { readonly id: CatalogChapterId; readonly entries: readonly { readonly id: string }[] }[]): ReadonlyMap<string, CatalogChapterId> {
  return new Map(chapters.flatMap(chapter => chapter.entries.map(entry => [entry.id, chapter.id] as const)));
}

/**
 * The board's directory, on every page: each chapter's name opens its page, and under it are its sections. On a chapter's
 * page only that chapter's sections are listed until something is typed in the find field, which looks through all of them.
 * Derived from the rendered sections, so a new section cannot be left out of it.
 */
function catalogIndex(chapters: readonly CatalogChapter[], page: CatalogPage, say: CatalogSay, href: CatalogHref): string {
  // The directory stands beside every row of this page (one per chapter heading and section, or the overview alone), never more: an empty row would still take the grid's gap.
  const rows = page === "overview" ? 1 : chapters.filter(chapter => page === "all" || chapter.id === page).reduce((sum, chapter) => sum + 1 + chapter.entries.length, 0);
  const links = chapters.map((chapter) => {
    const here = page === "all" || page === chapter.id;
    const head = `<a class="mw-catalog__index-group" data-catalog-group="${chapter.id}" href="${escapeHtml(page === "all" ? `#chapter-${chapter.id}` : href(chapter.id))}"${page === chapter.id ? ' aria-current="page"' : ""}><span>${escapeHtml(chapter.title)}</span><small class="mw-num">${chapter.entries.length}</small></a>`;
    return head + chapter.entries.map((entry) => {
      // The directory says the section's own name, as its heading does; a baseline component's description is what the find field also looks through.
      const component = catalogComponents.get(entry.id);
      const description = component ? escapeHtml(componentText(component.description, say)) : entry.title;
      return `<a href="${escapeHtml(here ? `#${entry.id}` : href(chapter.id, entry.id))}" data-catalog-section="${entry.id}" data-catalog-in="${chapter.id}" title="${description}"${here ? "" : " hidden"}>${entry.title}</a>`;
    }).join("");
  }).join("");
  const home = `<a class="mw-catalog__index-home" data-catalog-home href="${escapeHtml(page === "all" ? "#" : href("language").replace(/#.*$/u, "").replace(/([?&])chapter=[^&]*&?/u, "$1").replace(/[?&]$/u, "") || "?")}"${page === "overview" ? ' aria-current="page"' : ""}>${icon("grid")}<span>${escapeHtml(say("workbench.catalog-board.ds.index-overview"))}</span></a>`;
  const find = `<div class="mw-catalog__index-find"><input class="mw-input" type="search" data-catalog-find placeholder="${escapeHtml(say("workbench.catalog-board.ds.index-find-placeholder"))}" aria-label="${escapeHtml(say("workbench.catalog-board.ds.index-find-aria"))}" autocomplete="off"></div>`;
  return `<nav class="mw-catalog__index" data-catalog-index data-catalog-page="${page}" aria-label="${escapeHtml(say("workbench.catalog-board.ds.index-nav-aria"))}" style="grid-row: 1 / span ${rows}">${find}${home}${links}<p class="mw-catalog__index-none" data-catalog-none hidden>${escapeHtml(say("workbench.catalog-board.ds.index-none"))}</p></nav>`;
}

/** A chapter's own heading on its page: its name, what belongs in it, and how many specimens it holds. */
function chapterHead(chapter: CatalogChapter, say: CatalogSay): string {
  return `<header class="mw-catalog__chapter" id="chapter-${chapter.id}" data-catalog-chapter-head="${chapter.id}"><h1>${escapeHtml(chapter.title)}</h1><p>${escapeHtml(chapter.summary)}</p><small class="mw-num">${escapeHtml(say("workbench.catalog-board.ds.chapter-count", { count: chapter.entries.length }))}</small></header>`;
}

/** The board's first page: how to use it, then every chapter with all of its specimens' names, so the whole board is one screen of links. */
function catalogOverview(chapters: readonly CatalogChapter[], say: CatalogSay, href: CatalogHref): string {
  const steps = ["find", "use", "add"].map((step, at) => `<li><span class="mw-num">${at + 1}</span><div><strong>${escapeHtml(say(`workbench.catalog-board.ds.overview-${step}-title`))}</strong><p>${escapeHtml(say(`workbench.catalog-board.ds.overview-${step}-body`))}</p></div></li>`).join("");
  const cards = chapters.map((chapter) => `<article class="mw-catalog__chapter-card" data-catalog-card="${chapter.id}">
      <a class="mw-catalog__chapter-card-head" href="${escapeHtml(href(chapter.id))}"><h2>${escapeHtml(chapter.title)}</h2><small class="mw-num">${chapter.entries.length}</small>${icon("chevron-right")}</a>
      <p>${escapeHtml(chapter.summary)}</p>
      <ul>${chapter.entries.map((entry) => `<li><a href="${escapeHtml(href(chapter.id, entry.id))}">${entry.title}</a></li>`).join("")}</ul>
    </article>`).join("");
  const total = chapters.reduce((sum, chapter) => sum + chapter.entries.length, 0);
  return `<div class="mw-catalog__overview" data-catalog-overview>
    <header class="mw-catalog__chapter"><h1>${escapeHtml(say("workbench.catalog-board.ds.overview-title"))}</h1><p>${escapeHtml(say("workbench.catalog-board.ds.overview-lede"))}</p><small class="mw-num">${escapeHtml(say("workbench.catalog-board.ds.overview-count", { chapters: chapters.length, count: total }))}</small></header>
    <ol class="mw-catalog__overview-steps">${steps}</ol>
    <div class="mw-catalog__chapter-cards">${cards}</div>
  </div>`;
}

function swatch(token: string, label: string, role: string, fillToken?: string): string {
  const fill = fillToken
    ? `<i class="mw-swatch__fill" style="background: var(${fillToken})"></i>`
    : "";
  return `<div class="mw-swatch"><i class="mw-swatch__chip" style="background: var(${token})"></i>${fill}<span>${escapeHtml(label)}</span><small>${escapeHtml(role)}</small></div>`;
}

function paletteSection(say: CatalogSay): string {
  const surfaces = MW_SURFACES.map((item) => swatch(item.token, item.label, say(SURFACE_ROLE_KEY[item.token]))).join("");
  const type = MW_TYPE_TONES.map((item) => swatch(item.token, item.label, say(TYPE_TONE_ROLE_KEY[item.token]))).join("");
  const action = MW_ACTION_TONES.map((item) => swatch(item.token, item.label, say(ACTION_TONE_ROLE_KEY[item.token]))).join("");
  const hues = MW_HUES.map((hue) => swatch(`--hue-${hue.id}`, hue.label, say(HUE_ROLE_KEY[hue.id]), `--hue-${hue.id}-fill`)).join("");
  const status = MW_STATUS_TONES.map((item) => swatch(item.token, item.label, say(STATUS_TONE_ROLE_KEY[item.token]))).join("");
  const content = MW_CONTENT_SURFACES.map((item) => swatch(item.token, item.label, say(CONTENT_SURFACE_ROLE_KEY[item.token]))).join("");
  const marks = MW_CONTENT_MARKS.map((item) => swatch(`--mark-${item.id}`, say(CONTENT_MARK_LABEL_KEY[item.id]), say(CONTENT_MARK_ROLE_KEY[item.id]), `--mark-${item.id}-fill`)).join("");
  return section("palette", escapeHtml(say("workbench.catalog-board.ds.palette-title")), `<div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.palette-spec-surfaces")), `<div class="mw-swatch-row">${surfaces}</div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.palette-spec-type")), `<div class="mw-swatch-row">${type}</div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.palette-spec-action")), `<div class="mw-swatch-row">${action}</div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.palette-spec-status")), `<div class="mw-swatch-row">${status}</div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.palette-spec-hues")), `<div class="mw-swatch-row">${hues}</div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.palette-spec-content")), `<div class="mw-swatch-row">${content}</div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.palette-spec-marks")), `<div class="mw-swatch-row">${marks}</div>`)}
  </div>`);
}

function typefaceSection(say: CatalogSay): string {
  return section("typeface", say("workbench.env.font"), `<div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.type-weight-roles")), `<div class="mw-type-sample">
      <p class="mw-type-sample__display">${escapeHtml(say("workbench.catalog-board.ds.type-sample-display"))}</p>
      <p class="mw-type-sample__title">${escapeHtml(say("workbench.catalog-board.ds.type-sample-title"))}</p>
      <p class="mw-type-sample__item">${escapeHtml(say("workbench.catalog-board.ds.type-sample-item"))}</p>
      <p class="mw-type-sample__body">${escapeHtml(say("workbench.catalog-board.ds.type-sample-body"))}</p>
      <p class="mw-type-sample__caption">${escapeHtml(say("workbench.catalog-board.ds.type-sample-caption"))}</p>
      <p class="mw-type-sample__mono"><code>pnpm --filter ./packages/design-system run build</code></p>
    </div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.type-stack-heading")), `<div class="mw-type-sample">
      <p class="mw-type-sample__item">Inter Variable · Noto Sans SC (400 / 500 / 600) <span class="mw-type-sample__caption">${escapeHtml(say("workbench.catalog-board.ds.type-stack-primary-note"))}</span></p>
      <p class="mw-type-sample__item">PingFang SC · Hiragino Sans GB · Microsoft YaHei UI <span class="mw-type-sample__caption">${escapeHtml(say("workbench.catalog-board.ds.type-stack-fallback-note"))}</span></p>
      <p class="mw-type-sample__caption">${escapeHtml(say("workbench.catalog-board.ds.type-stack-metrics"))}</p>
    </div>`)}
  </div>`);
}

/** Soft Workbench space, depth, corners, motion and the few moments that get one. */
function craftSection(say: CatalogSay): string {
  const escape = (value: string) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char);
  const lifts = [
    ["--sheet-shadow", say("workbench.catalog-board.ds.craft-lift-sheet")],
    ["--lift-1", say("workbench.catalog-board.ds.craft-lift-1")],
    ["--lift-2", say("workbench.catalog-board.ds.craft-lift-2")],
    ["--lift-3", say("workbench.catalog-board.ds.craft-lift-3")],
  ].map(([token, role]) => `<div class="mw-craft-lift" style="box-shadow: var(${token})"><code>${token}</code><small>${escapeHtml(role)}</small></div>`).join("");
  const radii = [["--r-tag", "6"], ["--r-control", "8"], ["--r-row", "10"], ["--r-card", "12"], ["--r-sheet", "14"], ["--r-composer", "15"], ["--r-dialog", "16"]]
    .map(([token, px]) => `<div class="mw-craft-radius" style="border-radius: var(${token})"><code>${token}</code><small>${px}px</small></div>`).join("");
  const monograms = [
    [say("workbench.catalog-board.ds.craft-mono-demo"), "project-demo"],
    [say("workbench.catalog-board.ds.craft-mono-growth"), "project-growth"],
    ["Research", "project-research"],
    [say("workbench.catalog-board.ds.craft-mono-brand"), "project-brand"],
    ["Onboarding", "project-onboard"],
  ].map(([name, id]) => `<span class="mw-craft-mono">${renderProjectMonogram(name!, id!, escape)}<span>${escape(name!)}</span></span>`).join("");
  const expandLabel = escapeHtml(say("workbench.catalog-board.ds.craft-inset-expand"));
  return section("craft", escapeHtml(say("workbench.catalog-board.ds.craft-title")), `
    <div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-space")), `<div class="mw-craft-space" aria-hidden="true"><i class="mw-craft-space__dir"></i><div class="mw-craft-space__main"><i class="mw-craft-space__tabs"></i><div class="mw-craft-space__sheet"><b></b><b></b><b></b></div></div><div class="mw-craft-space__bar"><i></i><em></em><i></i></div></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-lift")), `<div class="mw-craft-row">${lifts}</div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-radii")), `<div class="mw-craft-row">${radii}</div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-monograms")), `<div class="mw-craft-row">${monograms}</div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-tabs-tips")), `<div class="mw-craft-row mw-craft-strip"><span class="mw-craft-tab">${icon("home")}<span>${escapeHtml(say("workbench.catalog-board.ds.craft-tab-home"))}</span></span><span class="craft-tip mw-craft-tip" data-shown>Inbox<kbd>⌥5</kbd></span></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-inset")), `<div class="mw-section-well" style="max-width:560px"><div class="mw-inset-group">
        <div class="mw-inset-row" data-catalog-inset-row data-open="false">
          <span class="mw-inset-row__lead mw-glyph-status mw-status--progress" title="${escapeHtml(say("workbench.catalog-board.ds.craft-inset-progress-title"))}">${icon("play")}</span>
          <div class="mw-inset-row__body">
            <p class="mw-inset-row__title">${escapeHtml(say("workbench.catalog-board.ds.craft-inset-1-title"))}</p>
            <div class="mw-inset-row__signals"><span class="mw-signal"><i class="mw-signal-dot mw-status--progress"></i>${escapeHtml(say("workbench.catalog-board.ds.craft-inset-1-sig1"))}</span><span class="mw-signal">${icon("file")}${escapeHtml(say("workbench.catalog-board.ds.craft-inset-1-sig2"))}</span></div>
          </div>
          <span class="mw-inset-row__end"><span class="mw-num">2m</span><button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-catalog-inset-toggle>${expandLabel}</button></span>
          <div class="mw-inset-row__drawer"><div><p class="mw-catalog__hint" style="padding-top:4px">${escapeHtml(say("workbench.catalog-board.ds.craft-inset-1-drawer"))}</p></div></div>
        </div>
        <div class="mw-inset-row" data-catalog-inset-row data-open="false">
          <span class="mw-inset-row__lead mw-glyph-status mw-status--done" title="${escapeHtml(say("workbench.catalog-board.ds.craft-inset-done-title"))}">${icon("check")}</span>
          <div class="mw-inset-row__body">
            <p class="mw-inset-row__title">${escapeHtml(say("workbench.catalog-board.ds.craft-inset-2-title"))}</p>
            <div class="mw-inset-row__signals"><span class="mw-signal"><i class="mw-signal-dot mw-status--done"></i>${escapeHtml(say("workbench.catalog-board.ds.craft-inset-2-sig1"))}</span><span class="mw-signal">${icon("clock")}7.04 MB</span></div>
          </div>
          <span class="mw-inset-row__end"><span class="mw-num">${escapeHtml(say("workbench.catalog-board.ds.craft-inset-just-now"))}</span><button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-catalog-inset-toggle>${expandLabel}</button></span>
          <div class="mw-inset-row__drawer"><div><p class="mw-catalog__hint" style="padding-top:4px">${escapeHtml(say("workbench.catalog-board.ds.craft-inset-2-drawer"))}</p></div></div>
        </div>
      </div></div>`)}
    </div>`);
}

/** One row of the icon inventory: a plugin (or surface of the workbench), its name, and the glyph it draws. */
export interface CatalogPluginIcon {
  readonly id: string;
  readonly name: string;
  readonly icon: PluginIconName;
}

/** The icon inventory: which glyph each plugin and each state uses, and the four sizes. The plugin rows are given by the workbench, from the Manifests. */
function iconInventorySection(pluginIcons: readonly CatalogPluginIcon[], say: CatalogSay): string {
  const plugins = pluginIcons.map(({ name, icon: glyph }) => `<li>${icon(glyph)}<span><strong>${name}</strong><code>${glyph}</code></span></li>`).join("");
  const sizes = [
    [12, say("workbench.catalog-board.ds.icon-inv-size-12", { stroke: "2" })],
    [14, say("workbench.catalog-board.ds.icon-inv-size-14", { stroke: "2" })],
    [16, say("workbench.catalog-board.ds.icon-inv-size-16", { stroke: "2" })],
    [20, say("workbench.catalog-board.ds.icon-inv-size-20", { stroke: "1.6" })],
  ].map(([size, detail]) => `<li><span class="mw-icon-size" style="--s:${size}px">${icon("target")}</span><span><strong>${size}px</strong><small>${escapeHtml(String(detail))}</small></span></li>`).join("");
  return section("icon-inventory", escapeHtml(say("workbench.catalog-board.ds.icon-inv-title")), `
    <div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.icon-inv-spec-plugins")), `<ul class="mw-icon-inventory">${plugins}</ul>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.icon-inv-spec-sizes")), `<ul class="mw-icon-inventory mw-icon-inventory--sizes">${sizes}</ul>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.icon-inv-spec-empty")), `<div class="mw-craft-row"><div class="mw-empty"><span class="mw-empty__mark">${icon("clipboard")}</span><strong>${escapeHtml(say("workbench.catalog-board.ds.icon-inv-empty-title"))}</strong><p>${escapeHtml(say("workbench.catalog-board.ds.icon-inv-empty-body"))}</p></div></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.icon-inv-spec-loading")), `<div class="mw-craft-row"><p class="mw-loading" role="status">${escapeHtml(say("workbench.catalog-board.ds.icon-inv-loading-text"))}</p></div><p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-board.ds.icon-inv-loading-hint"))}</p>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.icon-inv-spec-error")), `<div class="mw-craft-row"><div class="mw-empty mw-empty--error" role="alert"><span class="mw-empty__mark">${icon("circle-alert")}</span><strong>${escapeHtml(say("workbench.catalog-board.ds.icon-inv-error-title"))}</strong><p>${escapeHtml(say("workbench.catalog-board.ds.icon-inv-error-body"))}</p>${renderButton({ label: say("common.control.retry"), variant: "secondary" })}</div></div>`)}
    </div>`);
}

/** Every motion in the product, one specimen each, all on the four durations and two curves. */
/**
 * The clocks and curves every motion is written with, and the three one-off motions to try (rise, land, celebrate). They open
 * the motion section, above the grammar that says which change gets which motion: one table of clocks, one of changes.
 */
function motionTokenSpecimens(say: CatalogSay): string {
  const escape = (value: string) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char);
  const motion = [
    ["--dur-press", "130ms", say("workbench.catalog-board.ds.craft-dur-press")],
    ["--dur-move", "250ms", say("workbench.catalog-board.ds.craft-dur-move")],
    ["--dur-arrive", "420ms", say("workbench.catalog-board.ds.craft-dur-arrive")],
    [say("workbench.catalog-board.ds.craft-dur-guide-token"), "130 + 420ms", say("workbench.catalog-board.ds.craft-dur-guide")],
    ["--dur-moment", "640ms", say("workbench.catalog-board.ds.craft-dur-moment")],
    ["--dur-stagger", "60ms", say("workbench.catalog-board.ds.craft-dur-stagger")],
  ].map(([token, value, role]) => `<tr><td><code>${escapeHtml(token!)}</code></td><td>${value}</td><td>${escapeHtml(role!)}</td></tr>`).join("") +
    // The curves' values are read from the baseline, the one place they are written (POLISH-33).
    [["ease-quint", say("workbench.catalog-board.ds.craft-ease-quint")], ["ease-spring", say("workbench.catalog-board.ds.craft-ease-spring")]]
      .map(([name, role]) => `<tr><td><code>--${name}</code></td><td>${escape(baselineToken(name!).replace(/^[^:]*:\s*|;\s*$/gu, ""))}</td><td>${escapeHtml(role!)}</td></tr>`).join("");
  return `
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-motion")), `<div class="mw-lang-scroll"><table class="mw-table mw-craft-motion"><thead><tr><th>Token</th><th>${escapeHtml(say("workbench.catalog-board.ds.craft-col-duration"))}</th><th>${escapeHtml(say("workbench.catalog-board.ds.craft-col-usage"))}</th></tr></thead><tbody>${motion}</tbody></table></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.craft-spec-try")), `<div class="mw-craft-row">
        ${renderButton({ label: say("workbench.catalog-board.ds.craft-try-press"), variant: "primary" })}
        ${renderButton({ label: say("workbench.catalog-board.ds.craft-try-rise"), variant: "secondary", attrs: { "data-craft-demo": "rise" } })}
        ${renderButton({ label: say("workbench.catalog-board.ds.craft-try-land"), variant: "secondary", attrs: { "data-craft-demo": "land" } })}
        ${renderButton({ label: say("workbench.catalog-board.ds.craft-try-celebrate"), variant: "secondary", attrs: { "data-craft-demo": "celebrate" } })}
      </div>
      <div class="mw-craft-stage" data-craft-demo-target><span class="mw-craft-stage__title">${escapeHtml(say("workbench.catalog-board.ds.craft-stage-title"))}</span><span class="mw-object-status mw-object-status--in_progress" data-craft-demo-status>${icon("play")}<span>${escapeHtml(say("workbench.catalog-board.ds.craft-stage-status"))}</span></span></div>`)}`;
}

function motionSection(say: CatalogSay): string {
  const demo = (id: string, label: string) => renderButton({ label, variant: "secondary", size: "sm", attrs: { "data-motion-demo": id } });
  const closeLabel = say("common.control.close");
  return section("motion", escapeHtml(say("workbench.catalog-board.ds.motion-title")), `
    <div class="mw-catalog__specimens">${motionTokenSpecimens(say)}</div>
    <div class="mw-catalog__specimens mw-motion-grid">${motionGrammarSpecimens(say)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-press")), `<div class="mw-craft-row">${renderButton({ label: say("workbench.catalog-board.ds.motion-press-label"), variant: "primary" })}</div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-hover")), `<div class="mw-motion-rows"><button type="button" class="mw-motion-row">${escapeHtml(say("workbench.catalog-board.ds.motion-hover-1"))}</button><button type="button" class="mw-motion-row">${escapeHtml(say("workbench.catalog-board.ds.motion-hover-2"))}</button></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-menu")), `<details class="mw-motion-menu"><summary class="mw-btn mw-btn--secondary mw-btn--sm">${escapeHtml(say("workbench.catalog-board.ds.motion-menu-open"))}</summary><div class="mw-menu"><button type="button" class="mw-menu__item">${escapeHtml(say("workbench.catalog-board.ds.motion-menu-rename"))}</button><button type="button" class="mw-menu__item">${escapeHtml(say("workbench.catalog-board.ds.motion-menu-move"))}</button></div></details>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-dialog")), `<div class="mw-motion-stack"><div class="mw-craft-row">${demo("dialog", say("workbench.catalog-board.ds.motion-dialog-open"))}</div><dialog class="mw-dialog" data-motion-dialog><p>${escapeHtml(say("workbench.catalog-board.ds.motion-dialog-body"))}</p><div class="mw-craft-row">${renderButton({ label: closeLabel, variant: "primary", attrs: { "data-motion-close": "" } })}</div></dialog></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-sheet")), `<div class="mw-motion-stack"><div class="mw-craft-row">${demo("sheet", say("workbench.catalog-board.ds.motion-sheet-open"))}</div><dialog class="mw-dialog mw-sheet" data-motion-sheet><p>${escapeHtml(say("workbench.catalog-board.ds.motion-sheet-body"))}</p><div class="mw-craft-row">${renderButton({ label: closeLabel, variant: "primary", attrs: { "data-motion-close": "" } })}</div></dialog></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-tabs")), `<div class="mw-motion-tabs" role="tablist"><button type="button" class="tab-item" aria-selected="true" data-motion-tab>${escapeHtml(say("workbench.catalog-board.ds.motion-tab-overview"))}</button><button type="button" class="tab-item" data-motion-tab>${escapeHtml(say("workbench.catalog-board.ds.motion-tab-terminal"))}</button></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-seg")), `<div class="mw-toggle-group" data-slot="toggle-group" data-seg-thumb role="group"><button class="mw-toggle is-current" type="button" aria-pressed="true">${escapeHtml(say("workbench.catalog-board.ds.motion-seg-all"))}</button><button class="mw-toggle" type="button" aria-pressed="false">${escapeHtml(say("workbench.catalog-board.ds.motion-seg-unread"))}</button><button class="mw-toggle" type="button" aria-pressed="false">${escapeHtml(say("workbench.catalog-board.ds.motion-seg-saved"))}</button></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-list")), `<div class="mw-motion-stack"><div class="mw-craft-row">${demo("arrive", say("workbench.catalog-board.ds.craft-try-rise"))}</div><ol class="mw-motion-list" data-motion-list><li>${escapeHtml(say("workbench.catalog-board.ds.motion-list-1"))}</li><li>${escapeHtml(say("workbench.catalog-board.ds.motion-list-2"))}</li><li>${escapeHtml(say("workbench.catalog-board.ds.motion-list-3"))}</li><li>${escapeHtml(say("workbench.catalog-board.ds.motion-list-4"))}</li><li>${escapeHtml(say("workbench.catalog-board.ds.motion-list-5"))}</li></ol></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-expand")), `<details class="mw-motion-row-detail mw-disclosure"><summary>${escapeHtml(say("workbench.catalog-board.ds.motion-expand-summary"))}</summary><p>${escapeHtml(say("workbench.catalog-board.ds.motion-expand-body"))}</p></details>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-switch")), `<div class="mw-motion-stack"><div class="mw-craft-row">${demo("switch", say("workbench.catalog-board.ds.motion-switch-action"))}</div><div class="mw-motion-pages"><section data-motion-page>${escapeHtml(say("workbench.catalog-board.ds.motion-page-goals"))}</section><section data-motion-page hidden>${escapeHtml(say("workbench.catalog-board.ds.motion-page-feed"))}</section></div></div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-toast")), `<div class="mw-craft-row">${demo("toast", say("workbench.catalog-board.ds.motion-toast-action"))}</div>`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.motion-spec-moment")), `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-board.ds.motion-moment-hint"))}</p>`)}
    </div>`);
}

/** The parts the opening, the Welcome questions, the project chooser and the new-project journey share. */
function arrivalSection(say: CatalogSay): string {
  const monogram = renderProjectMonogram("FlyLeaf-V0.1", "flyleaf", (value) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char));
  const focusGoalTitle = say("workbench.catalog-board.ds.arrival-goal-5");
  const goals = [
    [say("workbench.catalog-board.ds.arrival-goal-1"), "done"],
    [say("workbench.catalog-board.ds.arrival-goal-2"), "done"],
    [say("workbench.catalog-board.ds.arrival-goal-3"), "done"],
    [say("workbench.catalog-board.ds.arrival-goal-4"), "done"],
    [focusGoalTitle, "doing"],
    [say("workbench.catalog-board.ds.arrival-goal-6"), "todo"],
  ] as const;
  const track = renderProgressTrack({ items: goals.map(([title, state]) => ({ title, state })), label: say("workbench.catalog-board.ds.arrival-track-label") });
  const next = renderBriefSection({
    title: say("workbench.catalog-board.ds.arrival-next-title"),
    body: `<div class="mw-brief__list">${renderDirectoryRow({ title: say("workbench.catalog-board.ds.arrival-next-1-title"), caption: say("workbench.catalog-board.ds.arrival-next-1-caption"), density: "meta", status: say("workbench.assistant-delivery.progress"), statusTone: "progress", statusIcon: "status-progress" })}${renderDirectoryRow({ title: say("workbench.catalog-board.ds.arrival-next-2-title"), caption: say("workbench.catalog-board.ds.arrival-next-2-caption"), density: "meta", status: say("workbench.catalog-board.ds.arrival-status-confirm"), statusTone: "attention", statusIcon: "status-needs-you" })}</div>`,
  });
  const recent = renderBriefSection({
    title: say("workbench.catalog-board.ds.arrival-recent-title"),
    body: renderBriefRecent([
      { when: say("workbench.catalog-board.ds.arrival-recent-1-when"), text: say("workbench.catalog-board.ds.arrival-recent-1-text") },
      { when: say("workbench.catalog-board.ds.arrival-recent-2-when"), text: say("workbench.catalog-board.ds.arrival-recent-2-text") },
    ]),
  });
  const brief = renderBrief({
    kicker: `${renderBriefStatus({ label: say("workbench.assistant-delivery.progress"), tone: "progress", glyph: "status-progress" })}<span>${escapeHtml(say("workbench.catalog-board.ds.arrival-opened-2h"))}</span>`,
    title: "FlyLeaf-V0.1",
    description: say("workbench.catalog-board.ds.arrival-brief-desc"),
    focus: renderBriefFocus({ label: say("workbench.catalog-board.ds.arrival-focus-label"), count: `<b>4</b> ${escapeHtml(say("workbench.catalog-board.ds.arrival-focus-count", { total: 6 }))}`, title: focusGoalTitle, body: say("workbench.catalog-board.ds.arrival-focus-body"), track }),
    sections: [next, recent],
  });
  const unreadState = `<span class="mw-file-row__state">${escapeHtml(say("workbench.catalog-board.ds.arrival-file-unread"))}</span>`;
  const files = renderFileGroup({
    glyph: "folder", title: say("workbench.catalog-board.ds.arrival-folder-title"), caption: say("workbench.catalog-board.ds.arrival-folder-caption"), count: "2/3",
    check: { checked: false, mixed: true }, status: renderStatusMark({ label: say("workbench.catalog-board.ds.arrival-status-authorized"), tone: "done", icon: "status-done", plain: true }),
    rows: [
      renderFileRow({ name: say("workbench.catalog-board.ds.arrival-file-scope"), size: "12 KB", state: unreadState, check: { checked: true } }),
      renderFileRow({ name: say("workbench.catalog-board.ds.arrival-file-interview"), size: "412 KB", state: unreadState, check: { checked: true } }),
      renderFileRow({ name: say("workbench.catalog-board.ds.arrival-file-competitor"), size: "9 KB", state: unreadState, check: { checked: false } }),
    ],
    note: say("workbench.catalog-board.ds.arrival-folder-note"),
  });
  const singleTitle = say("workbench.catalog-board.ds.arrival-single-title");
  const brandFile = say("workbench.catalog-board.ds.arrival-file-brand");
  const heroFile = say("workbench.catalog-board.ds.arrival-file-hero");
  const added = renderFileGroup({
    glyph: "file", title: singleTitle, caption: say("workbench.catalog-board.ds.arrival-single-caption"),
    remove: { label: say("workbench.catalog-board.ds.arrival-remove-item", { name: singleTitle }) },
    rows: [
      renderFileRow({ name: brandFile, size: "524 KB", remove: { label: say("workbench.catalog-board.ds.arrival-remove-item", { name: brandFile }) } }),
      renderFileRow({ name: heroFile, size: "4 KB", remove: { label: say("workbench.catalog-board.ds.arrival-remove-item", { name: heroFile }) } }),
    ],
  });
  return section("arrival", escapeHtml(say("workbench.catalog-board.ds.arrival-title")), `
    <div class="mw-catalog__specimens">
      ${mark("wordmark", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-wordmark")), `<div class="mw-arrival-demo">${renderWordmark({ attrs: { "data-arrival-wordmark": true } })}${renderButton({ label: say("workbench.catalog-board.ds.arrival-replay"), variant: "secondary", size: "sm", attrs: { "data-arrival-demo": "wordmark" } })}</div>`))}
      ${mark("caption", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-caption")), renderCaption({ label: say("workbench.catalog-board.ds.arrival-caption-pause"), playLabel: say("workbench.catalog-board.ds.arrival-caption-play"), title: say("workbench.catalog-board.ds.arrival-caption-title") })))}
      ${mark("steps", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-steps")), `<div class="mw-arrival-bar-strip">${renderSteps({ total: 6, current: 2, label: say("workbench.catalog-board.ds.arrival-steps-label") })}</div>`))}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-enter-btn")), `${renderButton({ label: say("workbench.catalog-board.ds.arrival-continue"), variant: "primary", size: "lg", key: "↵" })}${renderButton({ label: say("workbench.catalog-board.ds.arrival-back-project"), variant: "ghost", size: "lg", icon: "back" })}`)}
      ${mark("bar-context", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-bar-context")), `<div class="mw-arrival-bar-strip">${renderBarContext({ mark: monogram, title: "FlyLeaf-V0.1", caption: say("workbench.catalog-board.ds.arrival-preview-enter") })}</div>`))}
      ${mark("bar-status", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-bar-status")), `<div class="mw-arrival-bar-strip">${renderBarStatus({ spin: true, title: say("workbench.catalog-board.ds.arrival-organizing-title"), caption: say("workbench.catalog-board.ds.arrival-organizing-caption") })}${renderBarStatus({ glyph: "shield", title: say("workbench.catalog-board.ds.arrival-selected-title"), caption: say("workbench.catalog-board.ds.arrival-selected-caption") })}</div>`))}
      ${mark("progress-track", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-goal-track")), `<div class="mw-arrival-wide">${track}</div>`))}
      ${mark("file-list", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-file-list")), `<div class="mw-arrival-wide">${files}${added}</div>`))}
      ${mark("brief", specimen(escapeHtml(say("workbench.catalog-board.ds.arrival-spec-brief")), `<div class="mw-arrival-brief">${brief}</div>`))}
    </div>`);
}

function iconSection(say: CatalogSay): string {
  const groups = ICON_LIBRARY.map((group) => {
    const items = group.icons.map((name) => `<li>${icon(name)}<span>${name}</span></li>`).join("");
    const label = Object.hasOwn(ICON_GROUP_KEY, group.id)
      ? say(ICON_GROUP_KEY[group.id as keyof typeof ICON_GROUP_KEY])
      : group.label;
    return `<div class="mw-icon-lib__group"><h3>${escapeHtml(label)}</h3><ul>${items}</ul></div>`;
  }).join("");
  return section("icons", escapeHtml(say("workbench.catalog-board.ds.icons-title")), `<div class="mw-icon-lib">${groups}</div>`);
}

/**
 * `plugins` fills the icon inventory's plugin rows; the design system keeps no list of plugins (PG-075), so omitted means none.
 * `say` is the page's translator: the sections written through it follow the board's language.
 * `delivery` is the running send's name by its stable key, where the page has the platform's words.
 * `presentationLocale` is supplied by the board's Host entry, which has the workbench's owned text environment installed.
 */
function platformFeedbackSection(say: CatalogSay): string {
  return section("platform-feedback", escapeHtml(say("workbench.catalog-board.ds.pfb-title")), `<div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.pfb-spec-busy")), `<div class="mw-catalog__row">
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-busy-fast"), variant: "secondary", attrs: { "data-fb-busy": "fast" } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-busy-slow"), variant: "primary", attrs: { "data-fb-busy": "slow" } })}
      <span class="mw-catalog__hint" style="width:auto" data-fb-busy-status>${escapeHtml(say("workbench.catalog-board.ds.pfb-busy-hint"))}</span>
    </div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.pfb-spec-toast")), `<div class="mw-catalog__row">
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-toast-short"), variant: "secondary", size: "sm", attrs: { "data-fb-toast": "short" } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-toast-warning"), variant: "secondary", size: "sm", attrs: { "data-fb-toast": "warning" } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-toast-error"), variant: "danger-outline", size: "sm", attrs: { "data-fb-toast": "error" } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-toast-undo"), variant: "secondary", size: "sm", attrs: { "data-fb-toast": "undo" } })}
    </div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.pfb-spec-autosave")), `<div class="mw-catalog__row" data-fb-autosave-box>
      <input class="mw-input" style="max-width:260px" data-fb-autosave-input value="${escapeHtml(say("workbench.catalog-board.ds.pfb-autosave-value"))}" aria-label="${escapeHtml(say("workbench.catalog-board.ds.pfb-autosave-aria"))}">
      <label class="mw-check-row"><input type="checkbox" class="mw-check" data-fb-autosave-fail><span>${escapeHtml(say("workbench.catalog-board.ds.pfb-autosave-fail"))}</span></label>
      <span class="mw-badge mw-badge--neutral" data-fb-autosave-status>${escapeHtml(say("workbench.catalog-board.ds.pfb-autosave-synced"))}</span>
      ${renderButton({ label: say("common.control.retry"), variant: "ghost", size: "sm", attrs: { "data-fb-autosave-retry": "", hidden: true } })}
    </div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.pfb-spec-optimistic")), `<div class="mw-catalog__row" style="gap:20px 24px">
      <label class="mw-check-row" style="min-height:44px;align-items:center"><span class="mw-switch"><input type="checkbox" data-fb-opt-ok><span class="mw-switch__track"></span></span><span>${escapeHtml(say("workbench.catalog-board.ds.pfb-opt-ok"))}</span></label>
      <label class="mw-check-row" style="min-height:44px;align-items:center"><span class="mw-switch"><input type="checkbox" data-fb-opt-fail><span class="mw-switch__track"></span></span><span>${escapeHtml(say("workbench.catalog-board.ds.pfb-opt-fail"))}</span></label>
    </div>`)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.pfb-spec-ring-danger")), `<div class="mw-catalog__row">
      <span class="mw-catalog__row" style="gap:6px"><svg class="mw-state-ring" data-mw-state="running" data-fb-ring-demo aria-hidden="true"></svg><span data-fb-ring-label>running</span></span>
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-ring-next"), variant: "secondary", size: "sm", attrs: { "data-fb-ring-next": "" } })}
      ${renderButton({ label: say("workbench.catalog-board.ds.pfb-confirm-danger"), variant: "danger", size: "sm", attrs: { "data-fb-confirm-danger": "" } })}
      <input type="date" data-mw-date value="2026-11-21" style="width:156px" aria-label="${escapeHtml(say("workbench.catalog-board.ds.pfb-date-aria"))}">
      <input type="time" data-mw-time value="09:30" style="width:124px" aria-label="${escapeHtml(say("workbench.catalog-board.ds.pfb-time-aria"))}">
    </div>
    <dialog class="mw-dialog mw-dialog--alert" data-fb-danger-dialog data-tone="danger">
      <form class="mw-form mw-dialog__shell" method="dialog">
        <header class="mw-form__header"><h2>${escapeHtml(say("workbench.catalog-board.ds.pfb-danger-title"))}</h2></header>
        <div class="mw-form__body"><p>${escapeHtml(say("workbench.catalog-board.ds.pfb-danger-body"))}</p></div>
        <footer class="mw-form__footer">
          ${renderButton({ label: say("common.control.cancel"), variant: "ghost", attrs: { "data-dialog-close": "" } })}
          ${renderButton({ label: say("workbench.catalog-board.ds.pfb-danger-confirm"), variant: "danger", attrs: { "data-dialog-close": "" } })}
        </footer>
      </form>
    </dialog>`)}
  </div>`);
}

const CATALOG_EXTRA_STYLES = `
  .mw-catalog { grid-template-columns: 200px minmax(0, 1fr); }
  .mw-catalog > .mw-catalog__chapter, .mw-catalog > .mw-catalog__overview { grid-column: 2; min-width: 0; max-width: 1040px; }
  .mw-catalog > .mw-catalog__chapter { scroll-margin-top: 24px; }
  @media (max-width: 760px), (pointer: coarse) { .mw-catalog { grid-template-columns: minmax(0, 1fr); } .mw-catalog > .mw-catalog__chapter, .mw-catalog > .mw-catalog__overview { grid-column: 1; } }
  .mw-catalog > .mw-catalog__chapter:not(:first-of-type) { padding-top: 32px; border-top: 1px solid var(--line); }
  .mw-catalog__chapter { display: grid; gap: 8px; justify-items: start; }
  .mw-catalog__chapter h1 { margin: 0; color: var(--ink); font-size: 20px; line-height: 1.3; font-weight: var(--weight-title, 600); }
  .mw-catalog__chapter p { margin: 0; max-width: 640px; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-catalog__chapter small { color: var(--faint); font-size: 12px; }
  .mw-catalog__index .mw-catalog__index-find { padding-bottom: 8px; }
  .mw-catalog__index a.mw-catalog__index-home,
  .mw-catalog__index a.mw-catalog__index-group { gap: 8px; margin-top: 8px; padding: 0 8px; color: var(--ink); font-weight: var(--weight-control, 500); }
  .mw-catalog__index a.mw-catalog__index-home { margin-top: 0; }
  .mw-catalog__index a.mw-catalog__index-home svg { flex: none; width: 14px; height: 14px; color: var(--ink-soft); }
  .mw-catalog__index a.mw-catalog__index-group span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .mw-catalog__index a.mw-catalog__index-group small { flex: none; color: var(--faint); font-size: 11px; font-weight: 400; }
  .mw-catalog__index a[aria-current="page"] { color: var(--ink); background: var(--nav-active); }
  .mw-catalog__index a[data-catalog-section] { margin-left: 8px; }
  .mw-catalog__index a[hidden], .mw-catalog__index [data-catalog-none][hidden] { display: none; }
  .mw-catalog__index-none { margin: 8px 0 0; padding: 0 8px; color: var(--muted); font-size: 12px; }
  .mw-catalog__section > h2:has(+ .mw-catalog__use) { margin-bottom: 8px; }
  .mw-catalog__use { display: grid; gap: 4px; margin: 0 0 20px; }
  .mw-catalog__use p { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 12px; align-items: baseline; margin: 0; max-width: 760px; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-catalog__use p > span:first-child { color: var(--faint); font-size: 12px; }
  .mw-catalog__names { display: flex; flex-wrap: wrap; gap: 4px; }
  .mw-catalog__name {
    display: inline-flex; align-items: center; min-height: 22px; padding: 0 6px; border: 0; border-radius: var(--r-tag, 6px);
    background: var(--surface-soft); color: var(--ink-soft); cursor: pointer;
    transition: background-color var(--dur-hover, 130ms) var(--ease-quint), color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .mw-catalog__name code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
  .mw-catalog__name:hover { background: var(--nav-hover); color: var(--ink); }
  .mw-catalog__name:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  @media (pointer: coarse) { .mw-catalog__name { min-height: 44px; padding: 0 12px; } }
  @media (prefers-reduced-motion: reduce) { .mw-catalog__name { transition: none; } }
  .mw-catalog__overview { display: grid; gap: 32px; }
  .mw-catalog__overview-steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
  .mw-catalog__overview-steps li { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; padding: 16px; border-radius: var(--r-card, 12px); background: var(--surface-soft); }
  .mw-catalog__overview-steps li > span { color: var(--accent); font-size: 12px; line-height: 22px; }
  .mw-catalog__overview-steps strong { display: block; color: var(--ink); font-size: 15px; line-height: 22px; font-weight: var(--weight-title, 600); }
  .mw-catalog__overview-steps p { margin: 4px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-catalog__chapter-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; align-items: start; }
  .mw-catalog__chapter-card { display: grid; gap: 8px; min-width: 0; padding: 4px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); box-shadow: var(--edge-highlight, none); }
  .mw-catalog__chapter-card-head {
    display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 8px 0 12px; border-radius: var(--radius-item, 8px);
    color: var(--ink); text-decoration: none; transition: background-color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .mw-catalog__chapter-card-head:hover { background: var(--nav-hover); }
  .mw-catalog__chapter-card-head:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .mw-catalog__chapter-card-head h2 { margin: 0; font-size: 15px; font-weight: var(--weight-title, 600); }
  .mw-catalog__chapter-card-head small { flex: 1; color: var(--faint); font-size: 12px; }
  .mw-catalog__chapter-card-head svg { flex: none; width: 16px; height: 16px; color: var(--muted); transition: transform var(--dur-hover, 130ms) var(--ease-quint), color var(--dur-hover, 130ms) var(--ease-quint); }
  .mw-catalog__chapter-card-head:hover svg { color: var(--ink); transform: translateX(2px); }
  .mw-catalog__chapter-card > p { margin: 0; padding: 0 12px; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-catalog__chapter-card > ul { display: flex; flex-wrap: wrap; gap: 2px; margin: 0; padding: 4px 4px 4px; list-style: none; }
  .mw-catalog__chapter-card li a {
    display: inline-flex; align-items: center; min-height: 24px; padding: 0 8px; border-radius: var(--r-tag, 6px);
    color: var(--muted); font-size: 12px; text-decoration: none;
    transition: background-color var(--dur-hover, 130ms) var(--ease-quint), color var(--dur-hover, 130ms) var(--ease-quint);
  }
  .mw-catalog__chapter-card li a:hover { color: var(--ink); background: var(--nav-hover); }
  .mw-catalog__chapter-card li a:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; color: var(--ink); }
  @media (pointer: coarse) { .mw-catalog__chapter-card li a { min-height: 44px; padding: 0 12px; } .mw-catalog__chapter-card-head { min-height: 44px; } }
  @media (prefers-reduced-motion: reduce) { .mw-catalog__chapter-card-head, .mw-catalog__chapter-card-head svg, .mw-catalog__chapter-card li a { transition: none; } }
`;

export interface CatalogOptions {
  readonly plugins?: readonly CatalogPluginIcon[];
  readonly say?: CatalogSay;
  readonly delivery?: string;
  readonly presentationLocale?: string;
  readonly presentationPlugins?: readonly CatalogPresentationPlugin[];
  /** The workbench's own sections, each placed in the chapter it belongs to. */
  readonly hostSections?: readonly CatalogHostSections[];
  /** Which page is drawn; without it, every chapter on one page. */
  readonly page?: CatalogPage;
  /** Draws the chapter this section is in instead (`?section=<id>`: a link or a check that knows the part, not where the board keeps it); the overview when no chapter has it. */
  readonly section?: string;
  /** Where the board's pages are (the host's address for a chapter and a section on it). */
  readonly href?: CatalogHref;
}

/** One page of the board: the directory, then the overview, one chapter, or every chapter (the default, which a direct render and the whole-board checks use). */
export function renderPrimitiveCatalog(options: CatalogOptions = {}): string {
  const chapters = catalogChapters(options);
  const say = resolveCatalogSay(options.say);
  const page: CatalogPage = options.section !== undefined
    ? catalogSectionChapters(chapters).get(options.section) ?? "overview"
    : options.page ?? "all";
  const href = options.href ?? samePageHref;
  const drawn = page === "overview" ? [] : chapters.filter(chapter => page === "all" || chapter.id === page);
  const body = page === "overview"
    ? catalogOverview(chapters, say, href)
    : drawn.map(chapter => `${chapterHead(chapter, say)}\n${chapter.entries.map(entry => drawEntry(entry, say)).join("\n")}`).join("\n");
  return `<div class="mw-catalog" data-catalog-page="${page}">
    ${catalogIndex(chapters, page, say, href)}
    <style>${CATALOG_EXTRA_STYLES}${COMPOSER_STYLES}${CATALOG_PATTERN_STYLES}${COMPOSER_BOARD_STYLES}${KEEP_EDITS_BOARD_STYLES}${APPEARANCE_BOARD_STYLES}${SKILL_PACK_BOARD_STYLES}${SKILL_SELECTION_BOARD_STYLES}${CAPABILITY_PACK_BOARD_STYLES}${WORK_RECORDS_BOARD_STYLES}${LANGUAGE_BOARD_STYLES}${RECOVERY_BOARD_STYLES}${CODING_BASICS_BOARD_STYLES}${HOME_PAGE_ADOPTION_BOARD_STYLES}${DISPLAY_BOARD_STYLES}${DIFF_VIEW_STYLES}${STAGE_DETAIL_BAR_STYLES}${LIST_STAGE_STYLES}${STAGE_BOARD_STYLES}${NOTICE_STYLES}${CHART_STYLES}${NOTICE_BOARD_STYLES}${COMPOSITION_STYLES}${COMPOSITION_BOARD_STYLES}${options.presentationLocale ? PRESENTATION_FORM_STYLES + PRESENTATION_BOARD_STYLES : ""}</style>
    ${body}
  </div>
  <script>${CATALOG_CLIENT_SCRIPT}</script>`;
}

/**
 * Every chapter with its sections, the host's among them. Each chapter answers one question a person building a surface
 * has, so a part is looked for where its question is: what the product looks like, what marks a state, what is pressed
 * and typed in, what answers and floats, how rows are laid, how things move, how content is shown, and what is built from them.
 */
function catalogChapters(options: CatalogOptions): CatalogChapter[] {
  const say = resolveCatalogSay(options.say);
  const hostSections = options.hostSections ?? [];
  // The trusted shell supplies the live card. The standalone directory links to its existing specimen.
  const connectionCardLink = hostSections.some(part => part.html.includes('data-primitive="connection-need"')) ? '' :
    section('generated-connection', say('common.component-connection-need.name'), mark('connection-need', renderButton({
      label: say('common.component-connection-need.name'), href: (options.href ?? samePageHref)("platform", "connection-need"),
    })));
  const keepEdits = keepEditsSections(say);
  const examples = renderCatalogExamples(section, say);
  const core: Record<CatalogChapterId, string[]> = {
    language: [languageSection(say), paletteSection(say), pairingSection(say), typefaceSection(say), lookSections(say), craftSection(say), zonesSection(say)],
    composition: [compositionSection(say), compositionLevelsSection(say), compositionSettingsSection(say), compositionBudgetSection(say)],
    icons: [iconSection(say), micSection(say), iconInventorySection(options.plugins ?? [], say), renderStateRingCatalog(say), badgeSection(say), severityGridSection(say), kindMarkSection(say), iconCountsSection(say)],
    controls: [buttonSection(say), buttonGroupSection(say), choiceSection(say), fieldSection(say), groupsSection(say), advancedFieldSection(say), tagInputSection(say), formSection(say), dropZoneSection(say), composerSection(say, options.delivery), commandsSection(say, options.delivery), calendarSection(say), tabsSection(say), separatorSection(say)],
    feedback: [feedbackSection(say), platformFeedbackSection(say), without(keepEdits, "field-wash"), noteSection(say), sourceLadderSection(say), overlaySection(say), menuSection(say), menuDescSection(say, options.delivery), leaveBarSection(say), notificationsSection(say)],
    lists: [directorySection(say), rowsSection(say), itemChoiceSection(say), itemDetailsSection(say), listDetailSection(say), listStageSection(say), selectionBarSection(say), detailBarSection(say), dimmedRowsSection(say), statusLinkSection(say), nowBlockSection(say), itemGroupSection(say), cellGridSection(say), detailTrailSection(say), stateRowsSection(say), stickyDetailSection(say), categoryBarSection(say), dataTableSection(say), layoutSection(say)],
    motion: [motionSection(say), reflowSection(say), only(keepEdits, "field-wash")],
    display: [contentStatesSection(say), overflowSection(say), widthsSection(say), windowBlurSection(say), statSection(say), usageSection(say), chartsSection(say), textCountSection(say), diffSection(say), options.presentationLocale ? presentationSection(options.presentationLocale, options.presentationPlugins) : ""],
    patterns: [arrivalSection(say), composeSection(say), recoverySections(say), codingBasicsSection(say), homePageAdoptionSections(say), adoptBarSection(say), replayGridSection(say), askRowSection(say), placeholderListSection(say), skillLineSection(say), skillWhySection(say)],
    platform: [examples, connectionCardLink],
    shell: [],
  };
  const chapters = CATALOG_CHAPTER_IDS.map((id): CatalogChapter => ({
    id,
    title: say(`workbench.catalog-board.ds.chapter-${id}`),
    summary: say(`workbench.catalog-board.ds.chapter-${id}-summary`),
    entries: catalogEntries([...core[id], ...hostSections.filter(part => part.chapter === id).map(part => part.html)].join("\n")),
  })).filter(chapter => chapter.entries.length > 0);
  const specimens = new Set(chapters.flatMap(chapter => chapter.entries).flatMap(entry => [...entry.html.matchAll(/data-primitive="([^"]+)"/gu)].map(([, id]) => id)));
  for (const kind of PRIMITIVE_CATALOG_IDS) {
    if (!specimens.has(kind)) throw new Error(`组件板缺少 ${kind} 的标本。`);
  }
  return chapters;
}
