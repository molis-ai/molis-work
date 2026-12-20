import { type WebLocale, appearanceHead, type WorkbenchAppearance, renderInlinePageText, renderLanguageHead } from "@molis-ai/molis-work-app-workbench/board-parts";
import { catalogInlinePageText } from "./board-text.js";
import { CATALOG_FRAME_SCROLL } from "./frame-styles.js";
import { readFileSync } from "node:fs";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { studio } from "./board-skin.js";
import { WORK_LINE_FRAME_STYLES } from "./work-line-gallery-styles.js";
import { renderWorkLineSpecimens } from "./work-line-specimens.js";
import { COMPOSER_LOADER_CLIENT_SCRIPT, THEME_BOOTSTRAP_SCRIPT, VISUAL_FOUNDATION_CLIENT_SCRIPT, renderIconSprite } from "@molis-ai/molis-work-design-system";

/**
 * The page the component board's 事项线 section loads, in the board's language: a workbench page (`body.immersive-workbench` with the
 * workbench sheet), so the work line and the conversation are drawn by the rules the product loads, on the product's own markup.
 * The bar around them is the board's own section (`/__ui/catalog/bar`).
 */
export function renderMolisWorkLineSpecimen(htmlLang: string, appearance?: WorkbenchAppearance): string {
  return `<!doctype html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(uiText.text("workbench.work-line-specimens.work-line"))} · Molis Work</title>
  ${renderInlinePageText([catalogInlinePageText(htmlLang)])}${renderLanguageHead(htmlLang)}
  <script>${THEME_BOOTSTRAP_SCRIPT}</script>
  <link rel="stylesheet" href="/assets/molis-work-workbench.css">
  ${appearanceHead(appearance)}
  <style>${FRAME_STYLES}${studio.css}${WORK_LINE_FRAME_STYLES}${CATALOG_FRAME_SCROLL}</style>
</head>
<body class="immersive-workbench mw-wls-page" data-ui-skin="${studio.scope}">
  ${renderIconSprite()}
  <main class="mw-wls" data-wl-board>${renderWorkLineSpecimens(htmlLang)}</main>
  <script>${VISUAL_FOUNDATION_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}${FRAME_SCRIPT}</script>
</body>
</html>`;
}

/** Only the board's scaffolding: the column of specimens on the desk and their captions. The parts are drawn by the workbench sheet. */
const FRAME_STYLES = `html:has(> body.mw-wls-page),html body.mw-wls-page{height:auto;max-height:none;overflow-x:hidden;overflow-y:visible}
body.mw-wls-page{margin:0;background:var(--paper);color:var(--ink)}
.mw-wls{display:grid;gap:42px;margin:0 auto;padding:4px 0 48px}
.mw-wls__item{display:grid;gap:10px;min-width:0}
.mw-wls__item h2{margin:0;font-size:15px;font-weight:560;letter-spacing:-.01em}
.mw-wls__note{margin:0;color:var(--muted);font-size:12px;line-height:1.5;max-width:72ch}
.mw-wls__stage{display:grid;gap:14px;min-width:0;padding:clamp(12px,3vw,28px);border-radius:16px;background:color-mix(in srgb,var(--ink) 3.5%,var(--paper))}`;

/** The board's section: the frame above, in the board's language, at a fixed height that scrolls inside. */
export function renderWorkLineSection(lang: WebLocale): string {
  return `<section class="mw-catalog__section" id="work-line" data-primitive="work-line"><h2>${escapeHtml(uiText.text("workbench.work-line-specimens.work-line"))}</h2>`
    + `<p class="mw-wls-section__note">${escapeHtml(uiText.text("workbench.work-line-specimens.section-note"))}</p>`
    + `<iframe class="mw-wls-frame" src="/__ui/catalog/work-line?lang=${lang}" title="${escapeHtml(uiText.text("workbench.work-line-specimens.work-line-specimen"))}" loading="lazy"></iframe></section>`;
}

export const WORK_LINE_SECTION_STYLES = ".mw-wls-section__note{margin:0 0 12px;color:var(--muted);font-size:12px}.mw-wls-frame{display:block;width:100%;height:min(1400px,85vh);border:0;border-radius:var(--r-card,12px);background:var(--desk)}";

/** The frame's program, written in `browser/work-line-frame.ts` and bundled into `dist-board/` when the package builds. */
const FRAME_SCRIPT = readFileSync(new URL("./board-work-line-frame.js", import.meta.url), "utf8").trim();
