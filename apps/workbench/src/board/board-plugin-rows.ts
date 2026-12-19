import { WORKBENCH_LANGUAGES, DEFAULT_WEB_LOCALE, type WebLocale, pluginSurfaceClients } from "@molis-ai/molis-work-app-workbench/board-parts";
import { t as uiText, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEV_BOARD_PLUGINS } from "@molis-ai/molis-work-design-board";
import { boardFrameParam, type BoardFrameParam } from "./condition-specimens.js";

type Say = (text: string, values?: Record<string, string | number>) => string;

/** The board owns the headings. Only the row frame in the browser loads the specimen renderers. */
export function renderBoardPluginRows(): string {
  return `<section data-board-plugin-rows><h2>${escapeHtml(uiText.text("workbench.board-plugin-rows.plugin-rows"))}</h2><p class="mw-cond-note">${escapeHtml(uiText.text("workbench.board-plugin-rows.drawn-each-plugin-s-own-row-renderer-data"))}</p>
    <div class="mw-cond-plugins"></div></section>`;
}

/** The sheets the specimens' plugins bring beside the workbench sheet (and those of the plugins their rows draw), so a specimen is styled as its page is. */
export function boardPluginStyleLinks(): string {
  const manifests = Object.values(DEV_BOARD_PLUGINS).map(row => row.manifest);
  const drawn = new Set(manifests.map(manifest => manifest.plugin_uuid));
  const ids = new Set(pluginSurfaceClients().filter((client) => drawn.has(client.id)).flatMap((client) => client.styles));
  const features = manifests.flatMap(manifest => (manifest.ui.style_features ?? []).map(feature => "feature-" + feature));
  // Trusted specimen styles stay on this developer-only page. No plugin file is exposed at an unkeyed asset URL.
  const own = Object.values(DEV_BOARD_PLUGINS).flatMap(row => "stylesheet" in row ? [row.stylesheet] : []).join("\n");
  return "<style>" + own.replaceAll("<", "\\3c ") + "</style>" + [...new Set([...features, ...ids])].map((id) => `<link rel="stylesheet" href="/assets/molis-work-plugins/${encodeURIComponent(id)}.css">`).join("");
}

/** The board page's own rule for the section's frame: as tall as its rows need, not the conditions frame's height. */
export const PLUGIN_ROWS_SECTION_STYLES = `.mw-cond-frame.mw-rows-frame{height:820px}`;

export const BOARD_PLUGIN_ROW_STYLES = `.mw-cond-plugins{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr));gap:16px;align-items:start}`
  + `.mw-cond-plugin{margin:0;min-width:0;display:grid;gap:8px}.mw-cond-plugin[data-place=page]{grid-column:1/-1}`
  + `.mw-cond-plugin figcaption{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;font-size:12px;color:var(--muted)}.mw-cond-plugin figcaption strong{color:var(--ink);font-weight:var(--weight-control)}`
  + `.mw-cond-tag{margin-inline-start:auto}`
  + `.mw-cond-plugin__body{min-width:0;overflow:hidden;padding:6px;border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-1)}.mw-cond-plugin[data-place=page] .mw-cond-plugin__body{padding:12px}`;

const params = (say: Say): readonly BoardFrameParam[] => [
  ["lang", say("workbench.board-plugin-rows.language"), WORKBENCH_LANGUAGES.languages.map(row => [row.tag, row.name] as const)],
  ["text", say("workbench.board-plugin-rows.sample-words"), [["zh", "中文"], ["en", "English"], ["mixed", say("workbench.board-plugin-rows.mixed")]]],
  ["width", say("workbench.board-plugin-rows.container"), [["760", say("workbench.board-plugin-rows.wide-window")], ["420", say("workbench.board-plugin-rows.one-split-pane")], ["360", say("workbench.board-plugin-rows.phone")]]],
];

/** The board's section: one strip (read by the catalog's shared parameter handler) and the conditions frame's rows part. */
export function renderPluginRowsSection(say: Say, lang: WebLocale = DEFAULT_WEB_LOCALE): string {
  return `<section class="mw-catalog__section" id="plugin-rows" data-primitive="plugin-rows"><h2>${escapeHtml(say("workbench.board-plugin-rows.plugin-rows"))}</h2>
    <div class="mw-cond-params" data-rows-params>${params(say).map((one) => boardFrameParam(one, one[0] === "lang" ? lang : undefined)).join("")}</div>
    <iframe class="mw-cond-frame mw-rows-frame" data-rows-frame src="/__ui/catalog/conditions?part=rows&amp;lang=${lang}&amp;text=zh" title="${escapeHtml(say("workbench.board-plugin-rows.plugin-rows-specimen"))}" style="width:760px" loading="lazy"></iframe>
  </section>`;
}
