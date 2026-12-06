import { HOME_PLATFORM_BLOCKS, type HomeBlock, type HomeLayout } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e, renderButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";

// The person's home layout (batch 113 home cut 1): the page is one column of blocks in the person's order. Without a saved layout the
// page is the default arrangement: its own blocks in their usual order and, after them, one block per plugin, hidden until the person
// shows it (the default page names no plugin for its own sake). A plugin installed later joins at the end, hidden; a block of a plugin
// that is gone stays in the layout and is not drawn.

const word = (key: string, args?: Record<string, number | string>): string => say.text({ owner: "workbench", key: "workbench.home.layout." + key,
  ...(args ? { args: Object.entries(args).map(([name, value]) => typeof value === "number" ? { name, kind: "number" as const, number: value } : { name, kind: "text" as const, text: value }) } : {}) });
export const layoutWord = word;

export const blockKey = (block: HomeBlock): string => block.kind === "platform" ? "platform:" + block.block : block.kind === "plugin" ? "plugin:" + block.plugin_id : "text:" + block.block_id;

/** The blocks the page draws, in order: the saved layout, then any block of the page or of a plugin it does not name yet. */
export function homeBlocks(layout: HomeLayout | null | undefined, plugins: readonly string[]): HomeBlock[] {
  const blocks: HomeBlock[] = layout ? [...layout.blocks] : [];
  const named = new Set(blocks.map(blockKey));
  for (const block of HOME_PLATFORM_BLOCKS) if (!named.has("platform:" + block)) blocks.push({ kind: "platform", block });
  for (const plugin of plugins) if (!named.has("plugin:" + plugin)) blocks.push({ kind: "plugin", plugin_id: plugin, hidden: true });
  return blocks;
}

/** One change the person makes while adjusting, applied to the blocks as drawn; the result is saved whole. */
export type LayoutEdit =
  | { kind: "move"; index: number; by: -1 | 1 }
  | { kind: "toggle"; index: number }
  | { kind: "style"; index: number; style: "row" | "card" | "" }
  | { kind: "count"; index: number; count: number | null }
  | { kind: "text"; index: number; title: string; body: string }
  | { kind: "remove"; index: number }
  | { kind: "add-text"; block_id: string };

export function editLayout(blocks: readonly HomeBlock[], edit: LayoutEdit): HomeLayout | null {
  const next = [...blocks];
  if (edit.kind === "add-text") return { blocks: [{ kind: "text", block_id: edit.block_id, title: "", body: "" }, ...next] };
  const block = next[edit.index];
  if (!block) return null;
  const without = <Key extends string>(value: HomeBlock, key: Key) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) as HomeBlock;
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
    case "count": if (block.kind === "text") return null;
      next[edit.index] = edit.count === null ? without(block, "count") : { ...block, count: edit.count }; break;
    case "text": if (block.kind !== "text") return null;
      next[edit.index] = { ...block, title: edit.title, body: edit.body }; break;
    case "remove": if (block.kind !== "text") return null;
      next.splice(edit.index, 1); break;
  }
  return { blocks: next };
}

/** A block's name in the adjusting view. */
export function blockName(block: HomeBlock, owners: Readonly<Record<string, { name?: string } | undefined>>): string {
  if (block.kind === "platform") return word("block." + block.block);
  if (block.kind === "plugin") return owners[block.plugin_id]?.name ?? block.plugin_id;
  return block.title.trim() || word("text-untitled");
}

/** The default number of rows a block opens with, when the person has not set one (「自你上次来」 opens with fewer when nothing is new). */
export const BLOCK_ROWS = { since: 6, recent: 4, next: 3, lede: 3, plugin: 5 } as const;
/** An outline draws its whole tree; the other blocks open with a number of rows. */
const defaultRows = (block: HomeBlock) => block.kind === "text" || block.kind === "platform" && block.block === "outline" ? undefined
  : block.kind === "plugin" ? BLOCK_ROWS.plugin : BLOCK_ROWS[block.block === "since" ? "since" : block.block === "next" ? "next" : "lede"];

const control = (label: string, key: string, extra: Record<string, string> = {}) =>
  renderButton({ label, variant: "ghost", size: "sm", attrs: { "data-home-control": key, ...extra } });

/** The quiet controls one block carries while the person adjusts the page. */
export function adjustControls(block: HomeBlock, index: number, total: number): string {
  const key = blockKey(block), count = block.kind === "text" ? undefined : block.count;
  const style = block.kind === "plugin" ? `<label class="home-adjust__field"><span>${e(word("style"))}</span><select class="mw-select" data-home-layout-style="${index}">${
    (["", "row", "card"] as const).map(value => `<option value="${value}"${(block.form ?? "") === value ? " selected" : ""}>${e(word("style." + (value || "auto")))}</option>`).join("")}</select></label>` : "";
  const placeholder = defaultRows(block);
  const rows = placeholder === undefined ? "" : `<label class="home-adjust__field"><span>${e(word("count"))}</span><input class="mw-input" type="number" min="1" step="1" inputmode="numeric" data-home-layout-count="${index}" value="${count ?? ""}" placeholder="${placeholder}"></label>`;
  const text = block.kind === "text" ? `<label class="home-adjust__field"><span>${e(word("text-title"))}</span><input class="mw-input" data-home-layout-title="${index}" value="${e(block.title)}"></label>`
    + `<label class="home-adjust__field home-adjust__field--wide"><span>${e(word("text-body"))}</span><textarea class="mw-input" rows="3" data-home-layout-body="${index}">${e(block.body)}</textarea></label>` : "";
  return `<div class="home-adjust" data-home-adjust="${e(key)}">`
    + control(word("up"), "layout:move-up:" + index, index === 0 ? { disabled: "" } : {})
    + control(word("down"), "layout:move-down:" + index, index === total - 1 ? { disabled: "" } : {})
    + control(word(block.hidden ? "show" : "hide"), "layout:toggle:" + index, { "aria-pressed": String(!block.hidden) })
    + style + rows + text
    + (block.kind === "text" ? control(word("remove"), "layout:remove:" + index) : "")
    + `</div>`;
}

/** The bar over the blocks while the person adjusts: add a text block, go back one step, the default again, done. */
export function adjustBar(canUndo: boolean, custom: boolean): string {
  return `<div class="home-adjust-bar" data-home-adjust-bar role="toolbar" aria-label="${e(word("title"))}">`
    + control(word("add-text"), "layout:add-text")
    + control(word("undo"), "layout:undo", canUndo ? {} : { disabled: "" })
    + control(word("reset"), "layout:reset", custom ? {} : { disabled: "" })
    + renderButton({ label: word("done"), variant: "secondary", size: "sm", attrs: { "data-home-control": "layout:done" } })
    + `</div>`;
}

/** A text block as the person wrote it: plain text, never markup (C-05). */
export function textBlockHtml(block: Extract<HomeBlock, { kind: "text" }>): string {
  const body = block.body.trim() ? block.body.split(/\n{2,}/u).map(part => `<p>${e(part).replaceAll("\n", "<br>")}</p>`).join("") : "";
  return `<section class="mw-first-page__section home-text-block" data-home-group="${e(blockKey(block))}">${block.title.trim() ? `<h2>${e(block.title)}</h2>` : ""}${body}</section>`;
}
