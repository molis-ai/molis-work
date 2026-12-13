import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import { HOME_PLATFORM_BLOCKS, type HomeBlock, type HomeCustomPageBlock, type HomeLayout, type HomeRowOverride } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e, renderButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";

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
const defaultRows = (block: HomeBlock) =>
  block.kind === "text" || block.kind === "custom_page" || (block.kind === "platform" && block.block === "outline") ? undefined
    : block.kind === "plugin" ? BLOCK_ROWS.plugin
      : BLOCK_ROWS[block.block === "since" ? "since" : block.block === "next" ? "next" : "lede"];

const control = (label: string, key: string, extra: Record<string, string> = {}) =>
  renderButton({ label, variant: "ghost", size: "sm", attrs: { "data-home-control": key, ...extra } });

/** The quiet controls one block carries while the person adjusts the page. */
export function adjustControls(block: HomeBlock, index: number, total: number): string {
  const key = blockKey(block);
  const count = block.kind === "platform" || block.kind === "plugin" ? block.count : undefined;
  const style = block.kind === "plugin" ? `<label class="home-adjust__field"><span>${e(word("workbench.home.layout.style"))}</span><select class="mw-select" data-home-layout-style="${index}">${
    (["", "row", "card"] as const).map(value => `<option value="${value}"${(block.form ?? "") === value ? " selected" : ""}>${e(word(STYLE_TITLES[value]))}</option>`).join("")}</select></label>` : "";
  const placeholder = defaultRows(block);
  const rows = placeholder === undefined ? "" : `<label class="home-adjust__field"><span>${e(word("workbench.home.layout.count"))}</span><input class="mw-input" type="number" min="1" step="1" inputmode="numeric" data-home-layout-count="${index}" value="${count ?? ""}" placeholder="${placeholder}"></label>`;
  const text = block.kind === "text" ? `<label class="home-adjust__field"><span>${e(word("workbench.home.layout.text-title"))}</span><input class="mw-input" data-home-layout-title="${index}" value="${e(block.title)}"></label>`
    + `<label class="home-adjust__field home-adjust__field--wide"><span>${e(word("workbench.home.layout.text-body"))}</span><textarea class="mw-input" rows="3" data-home-layout-body="${index}">${e(block.body)}</textarea></label>` : "";
  const removable = block.kind === "text" || block.kind === "custom_page";
  return `<div class="home-adjust" data-home-adjust="${e(key)}">`
    + control(word("workbench.home.layout.up"), "layout:move-up:" + index, index === 0 ? { disabled: "" } : {})
    + control(word("workbench.home.layout.down"), "layout:move-down:" + index, index === total - 1 ? { disabled: "" } : {})
    + control(word(block.hidden ? "workbench.home.layout.show" : "workbench.home.layout.hide"), "layout:toggle:" + index, { "aria-pressed": String(!block.hidden) })
    + style + rows + text
    + (removable ? control(word("workbench.home.layout.remove"), "layout:remove:" + index) : "")
    + `</div>`;
}

/** The bar over the blocks while the person adjusts: add a text block, ask Assistant, undo, restore default, restore hidden rows, done. */
export function adjustBar(canUndo: boolean, custom: boolean, hiddenRowCount = 0): string {
  return `<div class="home-adjust-bar" data-home-adjust-bar role="toolbar" aria-label="${e(word("workbench.home.layout.title"))}">`
    + control(word("workbench.home.layout.add-text"), "layout:add-text")
    + control(word("workbench.home.layout.ask-assistant"), "layout:ask-assistant")
    + (hiddenRowCount > 0 ? control(word("workbench.home.layout.restore-hidden-rows", { count: hiddenRowCount }), "layout:row-reset-hidden") : "")
    + control(word("workbench.home.layout.undo"), "layout:undo", canUndo ? {} : { disabled: "" })
    + control(word("workbench.home.layout.reset"), "layout:reset", custom ? {} : { disabled: "" })
    + renderButton({ label: word("workbench.home.layout.done"), variant: "secondary", size: "sm", attrs: { "data-home-control": "layout:done" } })
    + `</div>`;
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
