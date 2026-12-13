import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { renderButton } from "./button.js";
import { icon } from "./icon.js";

export type ListDetailStageOptions = {
  /** The accessible name of the list side. */
  label: string;
  list: string;
  detail: string;
  /** `focus` (default): one thing a page, the list is the page until an item is opened. `split`: list and item side by side. */
  mode?: "focus" | "split";
  /** The list side's width when it stands beside the item: 240px, or 280px for rows that carry a summary. */
  listWidth?: "standard" | "wide";
  /** Which side a narrow stage (and a `focus` stage) shows. */
  view?: "list" | "detail";
  /** `focus` only: the list is opened beside the item (wide stages only). */
  listOpen?: boolean;
  /** `split` only: the list is folded away. */
  collapsed?: boolean;
  className?: string;
  attrs?: Record<string, AttrValue>;
};

/**
 * The container a list and its open item share. It answers to its own width (960px and wider: side by side; 680–959px: a
 * narrower list; under 680px: one side at a time), so it lays out the same in a pane, a split pane and a side panel.
 * A plugin that draws it, or the selection bar, declares `ui.style_features: ["list-stage"]` for their rules.
 */
export function renderListDetailStage(options: ListDetailStageOptions): string {
  const mode = options.mode ?? "focus";
  return `<div class="${cx("mw-stage-list-detail", options.className)}" data-stage-list-detail data-detail-mode="${mode}" data-stage-view="${options.view ?? "list"}"${
    options.listWidth === "wide" ? ' data-list-width="wide"' : ""}${mode === "focus" && options.listOpen ? " data-list-open" : ""}${
    mode === "split" && options.collapsed ? " data-list-collapsed" : ""}${renderAttrs(options.attrs)}>
    <nav class="mw-stage-list-detail__list" aria-label="${escapeHtml(options.label)}">${options.list}</nav>
    <div class="mw-stage-list-detail__detail">${options.detail}</div>
  </div>`;
}

/**
 * The one-line bar at the head of an open item: the way back (drawn only when the list is not beside the item), the title,
 * then the actions. Give it at most one primary and one secondary action; everything else goes in a "more" menu.
 */
export function renderStageDetailBar(options: {
  title: string;
  backLabel: string;
  /** The buttons after the title, already drawn. */
  actions?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const back = escapeHtml(options.backLabel);
  return `<header class="${cx("plugin-stage-detail-bar", options.className)}"${renderAttrs(options.attrs)}><button class="plugin-stage-back" type="button" data-stage-back aria-label="${back}" title="${back}">${icon("chevron-right")}</button><h1>${escapeHtml(options.title)}</h1>${options.actions ?? ""}</header>`;
}

/**
 * What a multi-select list shows while rows are selected: how many (one translated sentence), what can be done to them all,
 * and the way out. Draw it `hidden` with nothing selected; it stays at the foot of the list it belongs to. Its rules come with
 * the `list-stage` style feature.
 */
export function renderSelectionBar(options: {
  /** The whole sentence, for example "已选 3 项". */
  count: string;
  /** The buttons that act on the selection, already drawn; in a 240px list give icon buttons. */
  actions: string;
  clearLabel: string;
  /** The accessible name of the bar. */
  label: string;
  hidden?: boolean;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<div class="mw-selection-bar" role="toolbar" aria-label="${escapeHtml(options.label)}" data-selection-bar${options.hidden ? " hidden" : ""}${renderAttrs(options.attrs)}>
    <span class="mw-selection-bar__count" data-selection-count aria-live="polite">${escapeHtml(options.count)}</span>
    <span class="mw-selection-bar__actions">${options.actions}</span>
    <span class="mw-selection-bar__clear">${renderButton({ label: options.clearLabel, icon: "x", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-selection-clear": "" } })}</span>
  </div>`;
}
