import { renderMenu, renderMenuItem } from "./feedback.js";
import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { icon, renderButton } from "./state-ring.js";
import { t as uiText } from "#ui-text";

/**
 * A page's head: its name is the largest words on the screen, with a quiet count beside it and the page's tools on the
 * same line. No sentence under it; a page that needs explaining says so once, on demand. Every plugin's front page has it, so
 * its name, its one main button and what is used less are in the same place whichever plugin is open.
 */
export function renderPageHead(options: {
  title: string;
  /** How many, as words: “8 件在办”. Empty, with `countAttrs`, where the page's script says it once it knows. */
  count?: string;
  countAttrs?: Record<string, AttrValue>;
  search?: { label: string; attrs: Record<string, AttrValue> };
  /** Open the full list registered by host.bindDirectoryPage, even with the workbench directory closed. */
  directory?: boolean;
  /** The page's tools as markup: icon buttons, then at most one primary button. */
  actions?: string;
  /** What is used less, behind one button at the end: menu items, then the page's help where it declares one. With help alone there is no menu: the help is the button. */
  more?: { id: string; items?: string; help?: boolean };
  /** How the list under it is cut, as markup: a toggle group, and choices beside it. */
  views?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const { search, more } = options;
  const count = options.count || options.countAttrs ? `<small class="mw-num"${renderAttrs(options.countAttrs)}>${escapeHtml(options.count ?? "")}</small>` : "";
  const find = options.directory ? renderDirectoryButton() : search ? `<label class="mw-input-group mw-page-head__search">${icon("search")}<input class="mw-input" type="search" autocomplete="off" placeholder="${escapeHtml(search.label)}" aria-label="${escapeHtml(search.label)}"${renderAttrs(search.attrs)}></label>` : "";
  const actions = find || options.actions || more ? `<div class="mw-page-head__actions">${find}${options.actions ?? ""}${more ? renderPageMore(more) : ""}</div>` : "";
  const views = options.views ? `<div class="mw-page-head__views">${options.views}</div>` : "";
  return `<header class="${cx("mw-page-head", options.className)}"${renderAttrs(options.attrs)}><h1>${escapeHtml(options.title)}${count}</h1>${actions}${views}</header>`;
}

export function renderDirectoryButton(): string {
  const label = uiText.text("common.directory-list.search");
  return renderButton({ label, variant: "ghost", icon: "search", iconOnly: true, attrs: { title: label, "data-mw-open-directory": true } });
}

/** The page's less used things behind one button (`renderPageHead`'s `more`), for a page whose head is its own. `end`: the menu keeps to the side of the button the page's words are on. */
export function renderPageMore({ id, items = "", help = false, end = false }: { id: string; items?: string; help?: boolean; end?: boolean }): string {
  const label = uiText.text("common.presentation.more"), helpLabel = uiText.text("common.help.title");
  const helpAttrs = { "data-mw-help-trigger": true, "data-help-topic": "page", "aria-controls": "mw-help-region" };
  // A menu of one is a button: the page's help is the only thing here, so it is pressed directly.
  if (!items) return help ? renderButton({ label: helpLabel, variant: "ghost", icon: "question", iconOnly: true, attrs: { ...helpAttrs, title: helpLabel } }) : "";
  const helped = help ? renderMenuItem({ label: helpLabel, iconName: "question", attrs: helpAttrs }) : "";
  return renderButton({ label, variant: "ghost", icon: "more", iconOnly: true, attrs: { id: `${id}-button`, title: label, "data-anchored-menu": true, popovertarget: id, "aria-controls": id, "aria-haspopup": "menu", "aria-expanded": "false" } })
    + renderMenu({ items: items + helped, labelledBy: `${id}-button`, className: "mw-anchored-menu", attrs: { id, popover: "auto", ...(end ? { "data-menu-end": true } : {}) } });
}

export function renderDirectoryViews(views: {
  label: string;
  choices: readonly { label: string; active: boolean; attrs: Record<string, AttrValue>; count?: number }[];
  countAttrs?: Record<string, AttrValue>;
  actions?: string;
}): string {
  return `<nav class="mw-toggle-group mw-directory-views" data-slot="toggle-group" data-view-switch data-overflow-fade aria-label="${escapeHtml(views.label)}">
    ${views.choices.map(choice => {
      const count = choice.count === undefined ? "" : `<small class="mw-num"${renderAttrs(views.countAttrs)}>${choice.count}</small>`;
      return `<button class="${cx("mw-toggle", choice.active && "is-current")}" type="button"${renderAttrs(choice.attrs)} aria-pressed="${choice.active}"><span>${escapeHtml(choice.label)}</span>${count}</button>`;
    }).join("")}
  </nav>${views.actions ?? ""}`;
}

/** An opt-in, full-page directory. The stage swaps it for the open record. Keep the page's own rows,
 * paging and actions here so the workbench's short list never limits what a person can browse. */
export function renderDirectoryPage(options: {
  head: Omit<Parameters<typeof renderPageHead>[0], "views">;
  views?: Parameters<typeof renderDirectoryViews>[0];
  className?: string;
  attrs?: Record<string, AttrValue>;
  body: string;
}): string {
  const { head, views } = options;
  const filters = views ? renderDirectoryViews(views) : "";
  return `<div class="${cx("plugin-stage-list", options.className)}" data-slot="directory-page"${renderAttrs(options.attrs)}>
    ${renderPageHead({ ...head, views: filters })}
    ${options.body}
  </div>`;
}
