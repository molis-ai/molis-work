// The workbench's frame as decision 101 draws it (docs/design/whole-product; on the board, 「工作台骨架」). The top only says how
// pages are laid out; what is at hand all the time is at the bottom: three circles, the input, six tools. The left is one quiet
// list of words, closed until asked for. The right holds several blocks one under another; the sheet gives way and nothing is
// covered. These draw the static parts; the product's shell takes them over in 91B-1 and owns what they do.
import { type AttrValue, cx, escapeHtml, icon, renderAttrs, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

type Attrs = Record<string, AttrValue>;

export type TextDirectoryRow = { label: string; /** Something is going on in it: the words are darker. */ live?: boolean; current?: boolean; mark?: string; attrs?: Attrs;
  /** Not a place to go: the name of the rows under it (a folder, a source), or a line that says there are none. */
  as?: "heading" | "note" };
export type TextDirectoryGroup = { label: string; icon: PluginIconName; hue?: string; attrs?: Attrs; rows: readonly TextDirectoryRow[] };

const directoryRow = (row: TextDirectoryRow): string => row.as ? `<p class="mw-text-dir__${row.as}">${escapeHtml(row.label)}</p>`
  : `<button type="button" class="mw-text-dir__row"${row.live ? " data-live" : ""}${row.current ? ' aria-current="page"' : ""}${renderAttrs({ title: row.label, ...row.attrs })}><span>${escapeHtml(row.label)}</span>${row.mark ?? ""}</button>`;

/** One list of words: no frame, no ground, no bar under the current row. A group is its plugin's small coloured glyph and name; opening the name lays that plugin's whole list on the sheet. */
export function renderTextDirectory(options: { label: string; top: readonly TextDirectoryRow[]; groups: readonly TextDirectoryGroup[]; className?: string; attrs?: Attrs }): string {
  const groups = options.groups.map(group => `<section><button type="button" class="mw-text-dir__group" style="--group:var(--hue-${escapeHtml(group.hue ?? "gray")})"${renderAttrs(group.attrs)}>${icon(group.icon)}<span>${escapeHtml(group.label)}</span></button>${group.rows.map(directoryRow).join("")}</section>`).join("");
  return `<nav class="${cx("mw-text-dir", options.className)}" data-slot="text-directory" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}><section>${options.top.map(directoryRow).join("")}</section>${groups}</nav>`;
}

/**
 * One block of the right column: its name, what it lets the person do (`tools`), and ×. `fill` takes the height the others leave;
 * folded, only its name is left and the name opens it again. `flush` is a body that brings its own edges and scrolling.
 */
export function renderSideBlock(options: { id: string; title: string; body: string; closeLabel: string; tools?: string; folded?: boolean; fill?: boolean; flush?: boolean; attrs?: Attrs; bodyAttrs?: Attrs }): string {
  return `<section class="mw-side-block" data-side-block="${escapeHtml(options.id)}"${options.folded ? " data-folded" : ""}${options.fill ? " data-fill" : ""}${options.flush ? " data-flush" : ""} aria-label="${escapeHtml(options.title)}"${renderAttrs(options.attrs)}><header><button type="button" class="mw-side-block__title" aria-expanded="${options.folded ? "false" : "true"}" data-side-fold>${escapeHtml(options.title)}</button>${options.tools ? `<span class="mw-side-block__tools">${options.tools}</span>` : ""}<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon mw-btn--sm" data-side-close aria-label="${escapeHtml(options.closeLabel)}">${icon("x")}</button></header><div class="mw-side-block__body"${renderAttrs(options.bodyAttrs)}>${options.body}</div></section>`;
}

export function renderSideColumn(options: { label: string; blocks: readonly string[]; attrs?: Attrs }): string {
  return `<aside class="mw-side-column" data-slot="side-column" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${options.blocks.join("")}</aside>`;
}

type BarKey = { icon: PluginIconName; label: string; on?: boolean; /** Something new or unfinished behind it. */ dot?: "news" | "wait"; attrs?: Attrs };

/** Left of the input: you, the project, the plugins. Each opens a menu from itself. */
export function renderBarCircles(options: { label: string; items: readonly BarKey[] }): string {
  return `<div class="mw-bar-circles" role="group" aria-label="${escapeHtml(options.label)}">${options.items.map(item => `<button type="button" class="mw-bar-circle" aria-label="${escapeHtml(item.label)}" title="${escapeHtml(item.label)}"${item.dot ? ` data-dot="${item.dot}"` : ""}${renderAttrs(item.attrs)}>${icon(item.icon)}</button>`).join("")}</div>`;
}

/** Right of the input: the tools that open a block in the right column. A pressed one has its block open. */
export function renderBarTools(options: { label: string; items: readonly BarKey[] }): string {
  return `<div class="mw-bar-tools" role="group" aria-label="${escapeHtml(options.label)}">${options.items.map(item => `<button type="button" class="mw-bar-tool" aria-pressed="${item.on ? "true" : "false"}" aria-label="${escapeHtml(item.label)}" title="${escapeHtml(item.label)}"${renderAttrs(item.attrs)}>${icon(item.icon)}</button>`).join("")}</div>`;
}

/**
 * The one input. The circle at its start is the state of the conversation in front: amber while something waits for the person,
 * the accent while work is under way, quiet otherwise. Next steps sit inside it as its first row and give way as soon as the
 * person types; `role` is who this message is for, in place of nobody in particular.
 */
export function renderCapsule(options: {
  placeholder: string; value?: string; label: string; status: { state: "wait" | "run" | "idle"; label: string; attrs?: Attrs };
  next?: ReadonlyArray<{ label: string; attrs?: Attrs }>; role?: { icon: PluginIconName; label: string; hue?: string }; tools?: string; send: { label: string; disabled?: boolean; attrs?: Attrs }; attrs?: Attrs;
}): string {
  const { status, send, role } = options;
  const who = role ? `<span class="mw-capsule__role" style="--group:var(--hue-${escapeHtml(role.hue ?? "gray")})" role="img" aria-label="${escapeHtml(role.label)}" title="${escapeHtml(role.label)}">${icon(role.icon)}</span>` : "";
  const next = options.next?.length ? `<div class="mw-capsule__next">${options.next.map(item => `<button type="button"${renderAttrs(item.attrs)}>${escapeHtml(item.label)}</button>`).join("")}</div>` : "";
  return `<div class="mw-capsule" data-slot="capsule"${next ? " data-tall" : ""}${renderAttrs(options.attrs)}>${next}<div class="mw-capsule__line"><button type="button" class="mw-capsule__state" data-state="${status.state}" aria-label="${escapeHtml(status.label)}" title="${escapeHtml(status.label)}"${renderAttrs(status.attrs)}>${icon(status.state === "wait" ? "clipboard" : "clock")}</button>${who}<textarea rows="1" data-mw-plain-input aria-label="${escapeHtml(options.label)}" placeholder="${escapeHtml(options.placeholder)}">${escapeHtml(options.value ?? "")}</textarea>${options.tools ?? ""}<button type="button" class="mw-capsule__send" aria-label="${escapeHtml(send.label)}"${send.disabled ? " disabled" : ""}${renderAttrs(send.attrs)}>${icon("send")}</button></div></div>`;
}
