// The workbench's frame as decision 101 draws it (docs/design/whole-product; on the board, 「工作台骨架」). The top only says how
// pages are laid out; what is at hand all the time is at the bottom: three circles, the input, six tools. The left is one quiet
// list of words, closed until asked for. The right holds the selected tool; the sheet gives way and nothing is
// covered. These draw the static parts; the product's shell takes them over in 91B-1 and owns what they do.
import type { DirectoryTools } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { type AttrValue, cx, escapeHtml, format, icon, renderAttrs, renderMenu, renderMenuItem, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

type Attrs = Record<string, AttrValue>;

export type TextDirectoryRow = { label: string; /** The glyph of a place at the top of the list; an item under a group has none. */ icon?: PluginIconName; /** Something is going on in it: the words are darker. */ live?: boolean; current?: boolean; mark?: string; attrs?: Attrs;
  /** Not a place to go: the name of the rows under it (a folder, a source), or a line that says there are none. */
  as?: "heading" | "note";
  /** Speaks for the whole group ("12 more"), so it stands under the group's name and not under its last heading. */
  whole?: boolean;
  /** A word or two after the name, quieter than it; `news` is something the person has not looked at. */
  note?: string; news?: boolean;
  /** One thing to do with the row without opening it, at its end: there when the row is pointed at, has the focus, is current or has it done (`pressed`). */
  key?: { icon: PluginIconName; label: string; pressed: boolean; attrs?: Attrs } };
export type TextDirectoryControls = {
  owner: string; tools: DirectoryTools<string>; query?: string; selected: ReadonlyMap<string, string>;
  filterLabel: string; clearLabel: string; closeLabel: string; count?: string;
};
export type TextDirectoryGroup = { controls?: TextDirectoryControls; label: string; icon: PluginIconName; hue?: string; attrs?: Attrs; rows: readonly TextDirectoryRow[] };

/** Find an already lowercased fragment. Text excerpts and DOM ranges use UTF-16 offsets in the original, even when a letter such as İ expands. */
export function matchInOriginal(text: string, needle: string, fold = (value: string) => value.toLowerCase()): [number, number] | undefined {
  const lower = fold(text);
  const at = lower.indexOf(needle);
  if (at < 0) return;
  const end = at + needle.length;
  if (lower.length === text.length) return [at, end];
  let start = 0, original = 0, folded = 0;
  for (const letter of text) {
    if (folded <= at) start = original;
    original += letter.length;
    folded += fold(letter).length;
    if (folded >= end) return [start, original];
  }
}

const directoryCase = (value: string) => value.toLocaleLowerCase();
function directoryLabel(text: string, query?: string) {
  const term = query?.trim();
  if (!term) return escapeHtml(text);
  const match = matchInOriginal(text, directoryCase(term), directoryCase);
  if (!match) return escapeHtml(text);
  const [start, end] = match;
  return escapeHtml(text.slice(0, start)) + "<mark>" + escapeHtml(text.slice(start, end)) + "</mark>" + escapeHtml(text.slice(end));
}

const directoryRow = (row: TextDirectoryRow, query?: string): string => {
  if (row.as) return `<p class="mw-text-dir__${row.as}">${directoryLabel(row.label, row.as === "heading" ? query : undefined)}</p>`;
  const place = `<button type="button" class="mw-text-dir__row"${row.live ? " data-live" : ""}${row.whole ? " data-whole" : ""}${row.current ? ' aria-current="page"' : ""}${renderAttrs({ title: row.label, ...row.attrs })}>${row.icon ? icon(row.icon) : ""}<span>${directoryLabel(row.label, row.whole ? undefined : query)}</span>${
    row.note ? `<small${row.news ? " data-news" : ""}>${escapeHtml(row.note)}</small>` : ""}${row.mark ?? ""}</button>`;
  return row.key ? `<div class="mw-text-dir__line">${place}<button type="button" class="mw-text-dir__key" aria-pressed="${row.key.pressed}" aria-label="${escapeHtml(row.key.label)}" title="${escapeHtml(row.key.label)}"${renderAttrs(row.key.attrs)}>${icon(row.key.icon)}</button></div>` : place;
};

/** The first filter is a quick choice. Every other filter opens inside the same anchored menu. */
export function renderDirectoryChoices(controls: TextDirectoryControls, field?: string): string {
  const filters = controls.tools.filters ?? [];
  const current = (group: typeof filters[number]) =>
    group.choices.find(option => option.value === controls.selected.get(group.id)) ?? group.choices[0];
  const group = field ? filters.find(filter => filter.id === field) : filters[0];
  if (!group) return "";
  const choices = group.choices.map(choice => renderMenuItem({
    label: choice.label, checked: choice === current(group),
    attrs: { "data-dir-filter": group.id, "data-dir-value": choice.value },
  })).join("");
  if (field) return renderMenuItem({ label: group.label, iconName: "chevron-left", attrs: { "data-dir-field": "" } }) + "<hr>" + choices;
  const rest = filters.slice(1).map(filter => renderMenuItem({
    label: filter.label, shortcut: current(filter)?.label, attrs: { "data-dir-field": filter.id },
  })).join("");
  return choices + (rest ? "<hr>" + rest : "") + (controls.selected.size ? "<hr>" + renderMenuItem({
    label: controls.clearLabel, attrs: { "data-dir-clear": "" },
  }) : "");
}

function groupControls(controls: TextDirectoryControls): { keys: string; fields: string } {
  const { owner, tools, query, filterLabel, clearLabel, closeLabel, selected, count } = controls;
  const id = "mw-directory-" + owner, attrs = renderAttrs({ "data-dir-owner": owner });
  const button = (glyph: PluginIconName, label: string, extra: Attrs) =>
    `<button class="mw-text-dir__tool" type="button"${renderAttrs({ title: label, "aria-label": label, ...extra })}>${icon(glyph)}</button>`;
  const names = (tools.filters ?? []).flatMap(filter =>
    filter.choices.filter(choice => choice.value === selected.get(filter.id)).map(choice => choice.label));
  const keys = (tools.search ? button("search", tools.search, { "data-dir-search": "", "aria-expanded": String(query !== undefined) }) : "")
    + (tools.filters?.length ? button("filter", filterLabel, { "data-dir-menu": "", "data-anchored-menu": true,
        "data-active": names.length ? "" : undefined, id: id + "-trigger", popovertarget: id, "aria-haspopup": "menu", "aria-expanded": "false" })
      + renderMenu({ items: renderDirectoryChoices(controls), labelledBy: id + "-trigger",
          className: "mw-anchored-menu mw-text-dir__menu", attrs: { id, popover: "auto" } }) : "")
    + (tools.add ? button("plus", tools.add.label, { "data-dir-add": "" }) : "");
  const search = query !== undefined && tools.search
    ? `<div class="mw-text-dir__query"${attrs}><input type="search" autocomplete="off" data-dir-query data-mw-plain-input${renderAttrs({
        "aria-label": tools.search, placeholder: tools.search, value: query })}>${button("x", closeLabel, { "data-dir-close": "" })}</div>` : "";
  const label = names.length ? format.list(names) : "";
  const summary = names.length ? `<div class="mw-text-dir__summary"${attrs}><button type="button" data-dir-edit title="${label}"><span>${label}</span></button><small>${escapeHtml(count ?? "")}</small>${button("x", clearLabel, { "data-dir-clear": "" })}</div>` : "";
  return { keys: `<span class="mw-text-dir__tools"${attrs}>${keys}</span>`, fields: search + summary };
}

/** One list of words: no frame, no ground, no bar under the current row. A place at the top and a group each have a small glyph and a name; opening a group's name lays that plugin's whole list on the sheet. What is in a group stands in under its name, and what is under a heading one step further. */
export function renderTextDirectory(options: { label: string; top: readonly TextDirectoryRow[]; groups: readonly TextDirectoryGroup[]; className?: string; attrs?: Attrs }): string {
  const groups = options.groups.map(group => {
    const title = `<button type="button" class="mw-text-dir__group" style="--group:var(--hue-${escapeHtml(group.hue ?? "gray")})"${renderAttrs(group.attrs)}>${icon(group.icon)}<span>${escapeHtml(group.label)}</span></button>`;
    const controls = group.controls && groupControls(group.controls);
    const head = controls ? `<div class="mw-text-dir__head">${title}${controls.keys}</div>${controls.fields}` : title;
    return `<section>${head}${group.rows.map(row => directoryRow(row, group.controls?.query)).join("")}</section>`;
  }).join("");
  return `<nav class="${cx("mw-text-dir", options.className)}" data-slot="text-directory" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}><section>${options.top.map(row => directoryRow(row)).join("")}</section>${groups}</nav>`;
}

/**
 * One block of the right column: its name, what it lets the person do (`tools`), and ×. `fill` takes the height the others leave;
 * folded, only its name is left and the name opens it again. `flush` is a body that brings its own edges and scrolling.
 */
export function renderSideBlock(options: { id: string; title: string; body: string; closeLabel: string; tools?: string; switchIcon?: PluginIconName; folded?: boolean; fill?: boolean; flush?: boolean; attrs?: Attrs; bodyAttrs?: Attrs }): string {
  const title = options.switchIcon
    ? `<button type="button" class="mw-side-block__title" aria-haspopup="menu" aria-expanded="false" data-side-switch>${icon(options.switchIcon)}<span data-side-label>${escapeHtml(options.title)}</span>${icon("chevron-down")}</button>`
    : `<button type="button" class="mw-side-block__title" aria-expanded="${options.folded ? "false" : "true"}" data-side-fold>${escapeHtml(options.title)}</button>`;
  return `<section class="mw-side-block" data-side-block="${escapeHtml(options.id)}"${options.folded ? " data-folded" : ""}${options.fill ? " data-fill" : ""}${options.flush ? " data-flush" : ""} aria-label="${escapeHtml(options.title)}"${renderAttrs(options.attrs)}><header>${title}${options.tools ? `<span class="mw-side-block__tools">${options.tools}</span>` : ""}<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon mw-btn--sm" data-side-close aria-label="${escapeHtml(options.closeLabel)}">${icon("x")}</button></header><div class="mw-side-block__body"${renderAttrs(options.bodyAttrs)}>${options.body}</div></section>`;
}

export function renderSideColumn(options: { label: string; blocks: readonly string[]; attrs?: Attrs }): string {
  return `<aside class="mw-side-column" data-slot="side-column" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${options.blocks.join("")}</aside>`;
}

type BarKey = { icon: PluginIconName; label: string; on?: boolean; /** Something new or unfinished behind it. */ dot?: "news" | "wait"; /** How many are behind it; `wait` in amber: something there is unfinished. */ badge?: { text: string; tone?: "wait" }; attrs?: Attrs };

/** Left of the input: you, the project, the plugins. Each opens a menu from itself. */
export function renderBarCircles(options: { label: string; items: readonly BarKey[] }): string {
  return `<div class="mw-bar-circles" role="group" aria-label="${escapeHtml(options.label)}">${options.items.map(item => `<button type="button" class="mw-bar-circle" aria-label="${escapeHtml(item.label)}" title="${escapeHtml(item.label)}"${item.dot ? ` data-dot="${item.dot}"` : ""}${item.badge ? ` data-badge="${escapeHtml(item.badge.text)}"${item.badge.tone ? ` data-badge-tone="${item.badge.tone}"` : ""}` : ""}${renderAttrs(item.attrs)}>${icon(item.icon)}</button>`).join("")}</div>`;
}

/** Right of the input: the tools that open a block in the right column. A pressed one has its block open. */
export function renderBarTools(options: { label: string; items: readonly BarKey[] }): string {
  return `<div class="mw-bar-tools" role="group" aria-label="${escapeHtml(options.label)}">${options.items.map(item => `<button type="button" class="mw-bar-tool" aria-pressed="${item.on ? "true" : "false"}" aria-label="${escapeHtml(item.label)}" title="${escapeHtml(item.label)}"${item.dot ? ` data-dot="${item.dot}"` : ""}${renderAttrs(item.attrs)}>${icon(item.icon)}</button>`).join("")}</div>`;
}
