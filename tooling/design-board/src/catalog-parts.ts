import { escapeHtml, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The lightweight index and each rendered heading share these keys. Body builders run only for the chapter opened. */
export const CATALOG_DIRECTORY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  language: {
    "language": "workbench.catalog.language.principles",
    "palette": "workbench.catalog-board.ds.palette-title",
    "pairing": "workbench.catalog.language.pairing",
    "typeface": "workbench.env.font",
    "look-card": "workbench.catalog-appearance.look-card",
    "look-proof": "workbench.catalog-appearance.look-specimen",
    "look-fade": "workbench.catalog-appearance.look-fade",
    "craft": "workbench.catalog-board.ds.craft-title",
    "zones": "workbench.catalog.language.zones",
  },
  composition: {
    "composition": "workbench.catalog-board.cp.title",
    "composition-levels": "workbench.catalog-board.cp.levels-title",
    "composition-settings": "workbench.catalog-board.cp.wells-title",
    "composition-budget": "workbench.catalog-board.cp.budget-title",
  },
  icons: {
    "icons": "workbench.catalog-board.ds.icons-title",
    "mic": "workbench.catalog-composer.mic",
    "icon-inventory": "workbench.catalog-board.ds.icon-inv-title",
    "status-ring": "workbench.catalog-board.ds.ring-section-title",
    "badge": "workbench.catalog-board.ds.title-badge",
    "severity-grid": "workbench.catalog-board.ds.title-severity-grid",
    "kind-mark": "workbench.catalog-work-records.kind-mark",
    "icon-counts": "workbench.catalog-kit.icon-counts",
  },
  controls: {
    "button": "workbench.catalog-board.ds.title-button",
    "button-group": "workbench.catalog-board.ds.title-button-group",
    "choice": "workbench.catalog-board.ds.title-choice",
    "field": "workbench.catalog-board.ds.title-field",
    "groups": "workbench.catalog-board.ds.title-groups",
    "advanced-field": "workbench.catalog-board.ds.title-advanced-field",
    "tag-input": "workbench.catalog-board.ds.title-tag-input",
    "form": "workbench.catalog-board.ds.title-form",
    "drop-zone": "workbench.catalog-board.ds.title-drop-zone",
    "composer": "workbench.catalog-composer.composer",
    "commands": "workbench.catalog-composer.cmd-section",
    "calendar": "workbench.catalog-board.ds.title-calendar",
    "tabs": "workbench.catalog-board.ds.title-tabs",
    "separator": "workbench.catalog-board.ds.title-separator",
  },
  feedback: {
    "feedback": "workbench.catalog-board.ds.title-feedback",
    "platform-feedback": "workbench.catalog-board.ds.pfb-title",
    "alert-actions": "workbench.catalog-keep-edits.alert-actions",
    "kept": "workbench.catalog-keep-edits.kept-value",
    "step-dot": "workbench.catalog-keep-edits.step-dot",
    "note": "workbench.catalog-source-ladder.note-title",
    "source-ladder": "workbench.catalog-source-ladder.title",
    "overlay": "workbench.catalog-board.ds.title-overlay",
    "menu": "workbench.catalog-board.ds.title-menu",
    "menu-desc": "workbench.catalog-composer.menu-description",
    "leave-bar": "workbench.catalog-kit.leave-bar",
    "notifications": "workbench.catalog-board.nt.title",
  },
  lists: {
    "directory": "workbench.catalog-board.ds.title-directory",
    "rows": "workbench.catalog-board.ds.title-rows",
    "item-choice": "workbench.catalog-skill-packs.item-row-choice",
    "item-details": "workbench.catalog-skill-packs.item-row-details",
    "list-detail": "workbench.catalog-skill-packs.list-and-detail",
    "list-stage": "workbench.catalog-board.st.stage-title",
    "selection-bar": "workbench.catalog-board.st.select-title",
    "detail-bar": "workbench.catalog-board.st.bar-title",
    "dimmed-rows": "workbench.catalog-board.st.dim-title",
    "status-link": "workbench.catalog-skill-packs.status-with-link",
    "now-block": "workbench.catalog-kit.state-and-next-steps",
    "item-group": "workbench.catalog-kit.item-group",
    "cell-grid": "workbench.catalog-kit.compact-cells",
    "detail-trail": "workbench.catalog-kit.third-level-trail",
    "state-rows": "workbench.catalog-kit.state-rows",
    "sticky-detail": "workbench.catalog-kit.sticky-detail",
    "category-bar": "workbench.catalog-work-records.category-bar",
    "data-table": "workbench.catalog-board.ds.title-data-table",
    "layout": "workbench.catalog-board.ds.title-layout",
  },
  motion: {
    "motion": "workbench.catalog-board.ds.motion-title",
    "transfer": "workbench.catalog-board.tr.title",
    "reflow": "workbench.catalog-board.st.reflow-title",
    "field-wash": "workbench.catalog-keep-edits.field-arrival",
  },
  display: {
    "content-states": "workbench.catalog-board.dp.states-title",
    "overflow": "workbench.catalog-board.dp.overflow-title",
    "widths": "workbench.catalog-board.st.widths-title",
    "window-blur": "workbench.catalog-board.st.blur-title",
    "stat": "workbench.catalog-board.ds.title-stat",
    "usage-figure": "workbench.catalog-kit.usage",
    "charts": "workbench.catalog-board.ch.title",
    "text-count": "workbench.catalog-kit.text-count",
    "before-after": "workbench.catalog-board.dp.diff-title",
    "presentation-forms": "workbench.presentation.forms",
  },
  patterns: {
    "arrival": "workbench.catalog-board.ds.arrival-title",
    "compose": "workbench.catalog-board.ds.compose-title",
    "recovery-closures": "workbench.catalog-recovery.section-title",
    "coding-basics": "workbench.catalog-coding-basics.section-title",
    "compare-adopt-bar": "workbench.catalog-home-adoption.section-compare-adopt-bar",
    "check-summary": "workbench.catalog-home-adoption.section-check-summary",
    "edit-conflict": "workbench.catalog-home-adoption.section-edit-conflict",
    "save-bar": "workbench.catalog-kit.save-bar",
    "replay-grid": "workbench.catalog-kit.replay-grid",
    "ask-row": "workbench.catalog-kit.ask-row",
    "placeholder-list": "workbench.catalog-kit.placeholder-list",
    "skill-line": "workbench.catalog-skill-selection.skill-line",
    "skill-why": "workbench.catalog-skill-selection.skill-why",
  },
  platform: {
    "interaction": "workbench.catalog-board.ex.sec-interaction",
    "context-toolbar": "workbench.catalog-board.ex.sec-context-toolbar",
    "input-receipts": "workbench.catalog-board.ex.sec-input-receipts",
    "conversation-reading": "workbench.catalog-reading.title",
    "reading-index": "workbench.catalog-reading.index",
    "generated-connection": "common.component-connection-need.name",
  },
  workspace: {
    "workspace-frame": "workbench.catalog-board.ws.frame-title",
    "task-board": "workbench.catalog-board.ws.board-title",
    "record-tabs": "workbench.catalog-board.ws.record-title",
    "text-directory": "workbench.catalog-board.ws.directory-title",
    "side-column": "workbench.catalog-board.ws.side-title",
    "resident-bar": "workbench.catalog-board.ws.bar-title",
  },
  shell: {
  },
};

const chapterOf = new Map(Object.entries(CATALOG_DIRECTORY).flatMap(([chapter, titles]) =>
  Object.keys(titles).map(id => [id, chapter] as const)));

export function catalogTitleKey(id: string): string {
  const chapter = chapterOf.get(id);
  if (!chapter) throw new Error(`Board chapter ${id} has no title`);
  return CATALOG_DIRECTORY[chapter]![id]!;
}

// Shared builders for the catalog board: a titled section, an addressable mark and a labelled specimen.

export type CatalogSay = (key: string, values?: Readonly<Record<string, string | number>>) => string;
type CatalogBoardLookup = (key: string, values?: Readonly<Record<string, string | number>>) => string | null;

let boardLookup: CatalogBoardLookup | null = null;

/** Registers the workbench's on-demand `locales/catalog/` sub-pack for direct server-side catalog renders (e.g. unit tests). */
export function registerCatalogBoardText(lookup: CatalogBoardLookup): void {
  boardLookup = lookup;
}

/** Resolves catalog board keys through an explicit translator, the registered catalog sub-pack, or the active plain-text provider. */
export function resolveCatalogSay(explicit?: CatalogSay): CatalogSay {
  if (explicit) return explicit;
  const catalogText: CatalogSay = (key, values) => {
    if (boardLookup) {
      const found = boardLookup(key, values);
      if (found !== null) return found;
    }
    return t.text(key, values);
  };
  return catalogText;
}

export function section(id: string, say: CatalogSay, body: string): string {
  const title = escapeHtml(say(catalogTitleKey(id)));
  return `<section class="mw-catalog__section" id="${id}" data-primitive="${id}"><h2>${title}</h2>${body}</section>`;
}

export function mark(id: string, body: string): string {
  return `<div data-primitive="${id}">${body}</div>`;
}

export function specimen(label: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${label}</figcaption><div class="mw-catalog__row">${body}</div></figure>`;
}

/** A plain-text caption with already-rendered content. */
export function catalogFigure(caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption>${body}</figure>`;
}

export const catalogStage = (className: string) => (caption: string, body: string) =>
  catalogFigure(caption, `<div class="${escapeHtml(className)}">${body}</div>`);
