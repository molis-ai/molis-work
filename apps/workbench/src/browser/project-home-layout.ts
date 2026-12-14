import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import { HOME_PLATFORM_BLOCKS, type HomeBlock, type HomeCustomPageBlock, type HomeLayout, type HomeRowOverride } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e, icon, renderButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";

// The person's home layout (batch 113 home cut 1 + 1b + 2, User 12-06 #13):
// - One column of blocks in the person's order (`platform`, `plugin`, `text`, `custom_page`).
// - A newly installed plugin appends to the end and shows by default; the person can hide it in "调整/Arrange".
// - A block of an uninstalled plugin stays in the layout and is not drawn.
// - Per-row overrides (`row_overrides`) live inside the same layout row so hiding/styling/pinning an item takes effect at once
//   and steps back through the same undo/reset.

export type { HomeCustomPageBlock, HomeRowOverride };

const BLOCK_TITLES = {
  lede: "workbench.home.layout.block.lede",
  since: "workbench.home.layout.block.since",
  outline: "workbench.home.layout.block.outline",
  next: "workbench.home.layout.block.next",
} as const;

const STYLE_TITLES = {
  "": "workbench.home.layout.style.auto",
  row: "workbench.home.layout.style.row",
  card: "workbench.home.layout.style.card",
} as const;

const word = (key: string, args?: Record<string, number | string>): string => say.text({ owner: "workbench", key,
  ...(args ? { args: Object.entries(args).map(([name, value]) => typeof value === "number" ? { name, kind: "number" as const, number: value } : { name, kind: "text" as const, text: value }) } : {}) });
export const layoutWord = word;

export const blockKey = (block: HomeBlock): string =>
  block.kind === "platform" ? "platform:" + block.block
    : block.kind === "plugin" ? "plugin:" + block.plugin_id
      : block.kind === "custom_page" ? "custom_page:" + block.block_id
        : "text:" + block.block_id;

export const rowOverrideKey = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);

export function rowOverridesOf(layout: HomeLayout | null | undefined): HomeRowOverride[] {
  const raw = layout?.row_overrides;
  return Array.isArray(raw) ? raw.map(entry => ({ ...entry, subject: { ...entry.subject } })) : [];
}

/** The blocks the page draws, in order: the saved layout, then any platform block or newly installed plugin it does not name yet (shown by default, User 12-06 #13). */
export function homeBlocks(layout: HomeLayout | null | undefined, plugins: readonly string[]): HomeBlock[] {
  const blocks: HomeBlock[] = layout ? [...layout.blocks] : [];
  const named = new Set(blocks.map(blockKey));
  for (const block of HOME_PLATFORM_BLOCKS) if (!named.has("platform:" + block)) blocks.push({ kind: "platform", block });
  for (const plugin of plugins) if (!named.has("plugin:" + plugin)) blocks.push({ kind: "plugin", plugin_id: plugin });
  return blocks;
}

/** One change the person makes while adjusting or tweaking a home row, applied to the layout and saved whole. */
export type LayoutEdit =
  | { kind: "move"; index: number; by: -1 | 1 }
  | { kind: "toggle"; index: number }
  | { kind: "style"; index: number; style: "row" | "card" | "" }
  | { kind: "count"; index: number; count: number | null }
  | { kind: "text"; index: number; title: string; body: string }
  | { kind: "remove"; index: number }
  | { kind: "add-text"; block_id: string }
  | { kind: "row-hide"; subject: ActionSubject }
  | { kind: "row-form"; subject: ActionSubject; form: FormKind }
  | { kind: "row-restore"; subject: ActionSubject }
  | { kind: "row-reset-hidden" };

function withOverrides(blocks: HomeBlock[], overrides: HomeRowOverride[]): HomeLayout {
  const cleaned = overrides.filter(item => item.hidden === true || item.form !== undefined || item.pinned_position !== undefined);
  return cleaned.length ? { blocks, row_overrides: cleaned } : { blocks };
}

export function editLayout(blocks: readonly HomeBlock[], edit: LayoutEdit, currentOverrides: readonly HomeRowOverride[] = []): HomeLayout | null {
  const next = [...blocks];
  const overrides = currentOverrides.map(item => ({ ...item, subject: { ...item.subject } }));
  if (edit.kind === "add-text") return withOverrides([{ kind: "text", block_id: edit.block_id, title: "", body: "" }, ...next], overrides);
  if (edit.kind === "row-reset-hidden") {
    const remaining = overrides.flatMap(item => {
      if (!item.hidden) return [item];
      const { hidden: _h, ...rest } = item;
      return rest.form !== undefined || rest.pinned_position !== undefined ? [rest] : [];
    });
    return withOverrides(next, remaining);
  }
  if (edit.kind === "row-hide" || edit.kind === "row-form" || edit.kind === "row-restore") {
    const key = rowOverrideKey(edit.subject);
    const idx = overrides.findIndex(item => rowOverrideKey(item.subject) === key);
    if (edit.kind === "row-restore") {
      if (idx >= 0) overrides.splice(idx, 1);
      return withOverrides(next, overrides);
    }
    const existing = idx >= 0 ? overrides[idx]! : { subject: { ...edit.subject } };
    const updated: HomeRowOverride = edit.kind === "row-hide"
      ? { ...existing, hidden: true }
      : { ...existing, form: edit.form };
    if (idx >= 0) overrides[idx] = updated;
    else overrides.push(updated);
    return withOverrides(next, overrides);
  }
  const block = next[edit.index];
  if (!block) return null;
  const without = <Key extends string>(value: HomeBlock, key: Key) =>
    Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) as HomeBlock;
  switch (edit.kind) {
    case "move": {
      const to = edit.index + edit.by;
      if (to < 0 || to >= next.length) return null;
      next.splice(edit.index, 1);
      next.splice(to, 0, block);
      break;
    }
    case "toggle": next[edit.index] = block.hidden ? without(block, "hidden") : { ...block, hidden: true }; break;
    case "style": {
      if (block.kind !== "plugin") return null;
      const { form: _drawn, ...rest } = block;
      next[edit.index] = edit.style ? { ...rest, form: edit.style } : rest;
      break;
    }
    case "count":
      if (block.kind !== "platform" && block.kind !== "plugin") return null;
      next[edit.index] = edit.count === null ? without(block, "count") : { ...block, count: edit.count };
      break;
    case "text":
      if (block.kind !== "text") return null;
      next[edit.index] = { ...block, title: edit.title, body: edit.body };
      break;
    case "remove":
      if (block.kind !== "text" && block.kind !== "custom_page") return null;
      next.splice(edit.index, 1);
      break;
  }
  return withOverrides(next, overrides);
}

/** A block's name in the adjusting view. */
export function blockName(block: HomeBlock, owners: Readonly<Record<string, { name?: string } | undefined>>): string {
  if (block.kind === "platform") return word(BLOCK_TITLES[block.block]);
  if (block.kind === "plugin") return owners[block.plugin_id]?.name ?? block.plugin_id;
  if (block.kind === "custom_page") return block.title.trim() || word("workbench.home.layout.custom-block-untitled");
  return block.title.trim() || word("workbench.home.layout.text-untitled");
}

/** The default number of rows a block opens with, when the person has not set one (「自你上次来」 opens with fewer when nothing is new). */
export const BLOCK_ROWS = { since: 6, recent: 4, next: 3, lede: 3, plugin: 5 } as const;
/** An outline draws its whole tree; the other platform/plugin blocks open with a number of rows. */
export const defaultRows = (block: HomeBlock) =>
  block.kind === "text" || block.kind === "custom_page" || (block.kind === "platform" && block.block === "outline") ? undefined
    : block.kind === "plugin" ? BLOCK_ROWS.plugin
      : BLOCK_ROWS[block.block === "since" ? "since" : block.block === "next" ? "next" : "lede"];

export const hasAdjustDrawer = (block: HomeBlock): boolean =>
  block.kind === "text" || block.kind === "custom_page" || block.kind === "plugin" || defaultRows(block) !== undefined;

export interface AdjustPanelOptions {
  blocks: readonly HomeBlock[];
  owners: Readonly<Record<string, { name?: string } | undefined>>;
  hasContent: ReadonlySet<string>;
  openCfgKey: string | null;
  canUndo: boolean;
  custom: boolean;
  hiddenRowCount: number;
}

function blockMetaText(block: HomeBlock, hasContent: boolean): string {
  if (block.hidden) return word("workbench.home.layout.hidden");
  if (block.kind === "text") return word("workbench.home.layout.custom-text");
  if (block.kind === "custom_page") return word("workbench.home.layout.custom-page");
  if (!hasContent) return word("workbench.home.layout.empty-block");
  const fallback = defaultRows(block);
  const count = (block.kind === "platform" || block.kind === "plugin" ? block.count : undefined) ?? fallback;
  if (block.kind === "plugin") {
    const style = word(STYLE_TITLES[block.form ?? ""]);
    return count !== undefined ? word("workbench.home.layout.plugin-meta", { style, count }) : style;
  }
  return count !== undefined ? word("workbench.home.layout.rows-meta", { count }) : "";
}

function gearDrawerHtml(block: HomeBlock, index: number): string {
  if (block.kind === "text") {
    return `<div class="home-pa-cfg">`
      + `<label class="home-cfg-group"><span class="home-cfg-label">${e(word("workbench.home.layout.text-title"))}</span>`
      + `<input class="home-cfg-field" type="text" data-home-layout-title="${index}" value="${e(block.title)}" placeholder="${e(word("workbench.home.layout.text-title-placeholder"))}"></label>`
      + `<label class="home-cfg-group"><span class="home-cfg-label">${e(word("workbench.home.layout.text-body"))}</span>`
      + `<textarea class="home-cfg-field" rows="3" data-home-layout-body="${index}" placeholder="${e(word("workbench.home.layout.text-body-placeholder"))}">${e(block.body)}</textarea></label>`
      + `<button type="button" class="home-cfg-danger" data-home-control="layout:remove:${index}">${icon("trash")}<span>${e(word("workbench.home.layout.remove"))}</span></button>`
      + `</div>`;
  }
  if (block.kind === "custom_page") {
    return `<div class="home-pa-cfg">`
      + `<button type="button" class="home-cfg-danger" data-home-control="layout:remove:${index}">${icon("trash")}<span>${e(word("workbench.home.layout.remove"))}</span></button>`
      + `</div>`;
  }
  const styleGroup = block.kind === "plugin"
    ? `<div class="home-cfg-group"><span class="home-cfg-label">${e(word("workbench.home.layout.style"))}</span>`
      + `<div class="home-style-seg" role="group" aria-label="${e(word("workbench.home.layout.style"))}">`
      + `<button type="button" class="${!block.form ? "is-on" : ""}" aria-pressed="${!block.form}" data-home-control="layout:style:${index}:"><span>${e(word("workbench.home.layout.style.auto"))}</span></button>`
      + `<button type="button" class="${block.form === "row" ? "is-on" : ""}" aria-pressed="${block.form === "row"}" data-home-control="layout:style:${index}:row">${icon("list")}<span>${e(word("workbench.home.layout.style.row"))}</span></button>`
      + `<button type="button" class="${block.form === "card" ? "is-on" : ""}" aria-pressed="${block.form === "card"}" data-home-control="layout:style:${index}:card">${icon("grid")}<span>${e(word("workbench.home.layout.style.card"))}</span></button>`
      + `</div></div>`
    : "";
  const fallback = defaultRows(block);
  if (fallback === undefined) return styleGroup ? `<div class="home-pa-cfg">${styleGroup}</div>` : "";
  const effectiveCount = block.count ?? fallback;
  const isCustomCount = block.count !== undefined && block.count !== fallback;
  const presets = [3, 5, 8] as const;
  const countGroup = `<div class="home-cfg-group">`
    + `<div class="home-cfg-group__head"><span class="home-cfg-label">${e(word("workbench.home.layout.count"))}</span>`
    + (isCustomCount ? `<button type="button" class="home-cfg-reset" data-home-control="layout:count:${index}:default">${e(word("workbench.home.layout.count-reset", { count: fallback }))}</button>` : "")
    + `</div>`
    + `<div class="home-stepper-row">`
    + `<div class="home-stepper">`
    + `<button type="button" data-home-control="layout:count-step:${index}:-1" aria-label="${e(word("workbench.home.layout.count-dec"))}"${effectiveCount <= 1 ? " disabled" : ""}>${icon("minus")}</button>`
    + `<span class="home-stepper__val">${effectiveCount}</span>`
    + `<button type="button" data-home-control="layout:count-step:${index}:1" aria-label="${e(word("workbench.home.layout.count-inc"))}"${effectiveCount >= 20 ? " disabled" : ""}>${icon("plus")}</button>`
    + `</div>`
    + `<div class="home-count-quick">`
    + presets.map(n => `<button type="button" class="${effectiveCount === n ? "is-on" : ""}" aria-pressed="${effectiveCount === n}" data-home-control="layout:count:${index}:${n}">${e(word("workbench.home.layout.count-preset", { count: n }))}</button>`).join("")
    + `</div></div></div>`;
  return `<div class="home-pa-cfg">${styleGroup}${countGroup}</div>`;
}

/** Plan A right-sidebar layout panel: keeps the main column live WYSIWYG while adjusting block order, visibility, style, count and custom text. */
export function adjustPanelHtml(options: AdjustPanelOptions): string {
  const { blocks, owners, hasContent, openCfgKey, canUndo, custom, hiddenRowCount } = options;
  const items = blocks.map((block, index) => {
    const key = blockKey(block);
    const drawer = hasAdjustDrawer(block);
    const cfgOpen = drawer && openCfgKey === key;
    const meta = blockMetaText(block, hasContent.has(key));
    return `<div class="home-pa-item${block.hidden ? " is-hidden" : ""}${cfgOpen ? " is-editing" : ""}" data-home-block="${e(key)}" data-home-spot="${e(key)}" data-home-adjust="${e(key)}">`
      + `<div class="home-pa-item__row">`
      + `<div class="home-pa-order">`
      + `<button type="button" data-home-control="layout:move-up:${index}" aria-label="${e(word("workbench.home.layout.up"))}" title="${e(word("workbench.home.layout.up"))}"${index === 0 ? " disabled" : ""}>${icon("chevron-up")}</button>`
      + `<button type="button" data-home-control="layout:move-down:${index}" aria-label="${e(word("workbench.home.layout.down"))}" title="${e(word("workbench.home.layout.down"))}"${index === blocks.length - 1 ? " disabled" : ""}>${icon("chevron-down")}</button>`
      + `</div>`
      + `<div class="home-pa-name"><strong>${e(blockName(block, owners))}</strong>${meta ? `<small>${e(meta)}</small>` : ""}</div>`
      + (drawer ? `<button type="button" class="home-pa-gear${cfgOpen ? " is-on" : ""}" data-home-control="layout:cfg:${e(key)}" aria-expanded="${cfgOpen}" aria-label="${e(word("workbench.home.layout.settings"))}" title="${e(word("workbench.home.layout.settings"))}">${icon("settings")}</button>` : "")
      + `<button type="button" class="home-pa-sw" role="switch" aria-checked="${!block.hidden}" data-home-control="layout:toggle:${index}" aria-label="${e(word(block.hidden ? "workbench.home.layout.show" : "workbench.home.layout.hide"))}" title="${e(word(block.hidden ? "workbench.home.layout.show" : "workbench.home.layout.hide"))}"></button>`
      + `</div>`
      + (cfgOpen ? gearDrawerHtml(block, index) : "")
      + `</div>`;
  }).join("");
  const restoreHidden = hiddenRowCount > 0
    ? `<button type="button" class="home-pa-restore" data-home-control="layout:row-reset-hidden">${e(word("workbench.home.layout.restore-hidden-rows", { count: hiddenRowCount }))}</button>`
    : "";
  return `<aside class="mw-first-page__margin home-layout-panel" data-home-adjust-bar role="region" aria-label="${e(word("workbench.home.layout.title"))}">`
    + `<div class="home-pa-card">`
    + `<div class="home-pa-head"><h3>${e(word("workbench.home.layout.title"))}</h3>${renderButton({ label: word("workbench.home.layout.done"), variant: "primary", size: "sm", attrs: { "data-home-control": "layout:done" } })}</div>`
    + `<div class="home-pa-list">${items}</div>`
    + `<div class="home-pa-foot">${restoreHidden}`
    + `<div class="home-pa-add-row">`
    + `<button type="button" class="home-pa-action" data-home-control="layout:add-text">${icon("plus")}<span>${e(word("workbench.home.layout.add-text"))}</span></button>`
    + `<button type="button" class="home-pa-action" data-home-control="layout:ask-assistant">${icon("sparkles")}<span>${e(word("workbench.home.layout.ask-assistant"))}</span></button>`
    + `</div>`
    + `<div class="home-pa-meta-row">`
    + `<button type="button" class="home-pa-link" data-home-control="layout:undo"${canUndo ? "" : " disabled"}>${e(word("workbench.home.layout.undo"))}</button>`
    + `<button type="button" class="home-pa-link" data-home-control="layout:reset"${custom ? "" : " disabled"}>${e(word("workbench.home.layout.reset"))}</button>`
    + `</div></div></div></aside>`;
}

/** A text block as the person wrote it: plain text, never markup (C-05). */
export function textBlockHtml(block: Extract<HomeBlock, { kind: "text" }>): string {
  const body = block.body.trim() ? block.body.split(/\n{2,}/u).map(part => `<p>${e(part).replaceAll("\n", "<br>")}</p>`).join("") : "";
  return `<section class="mw-first-page__section home-text-block" data-home-group="${e(blockKey(block))}">${block.title.trim() ? `<h2>${e(block.title)}</h2>` : ""}${body}</section>`;
}

/** Placeholder section for a `custom_page` block; its isolated `srcdoc` iframe is lazy-mounted when entering the viewport (C-05/C-10). */
export function customPageBlockHtml(block: HomeCustomPageBlock): string {
  const heading = block.title.trim() ? `<h2>${e(block.title)}</h2>` : "";
  return `<section class="mw-first-page__section home-custom-block" data-home-group="${e(blockKey(block))}" data-home-custom-block="${e(block.block_id)}" data-home-custom-asset="${e(block.asset_id)}">${heading}<div class="home-custom-block__slot" data-home-custom-slot="${e(block.asset_id)}"></div></section>`;
}
