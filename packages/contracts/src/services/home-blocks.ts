import type { HomePlatformBlock } from "../platform/presentation.js";
import type { HomeBlock, HomeLayout, HomeLayoutSave } from "./surface-composition.js";

/** The widths of a block, in columns of six (`HomeBlockFrame.width`). */
export const HOME_BLOCK_WIDTHS = [2, 3, 4, 6] as const;
export type HomeBlockWidth = (typeof HOME_BLOCK_WIDTHS)[number];

/** The page's own blocks in the order a home nobody arranged has them. Its type keeps the list whole when the contract's changes. */
const PLATFORM_BLOCKS = { lede: true, since: true, going: true, sessions: true, outline: true } as const satisfies Record<HomePlatformBlock, true>;

/**
 * The blocks the page holds, in order: the saved arrangement, then any of the page's own blocks or newly installed plugins it does not name
 * yet (shown by default, User 12-06 #13). A block that stands there by itself keeps the same id, so an arrangement saved later finds it.
 * The page and the Host read it here; it stands by itself so a page that needs it loads none of the schemas.
 */
export function homeBlocks(layout: HomeLayout | null | undefined, plugins: readonly string[]): HomeBlock[] {
  const blocks: HomeBlock[] = [...layout?.blocks ?? []];
  for (const block of Object.keys(PLATFORM_BLOCKS) as HomePlatformBlock[]) {
    if (!blocks.some(held => held.kind === "platform" && held.block === block)) blocks.push({ id: "platform:" + block, kind: "platform", block });
  }
  for (const plugin_id of plugins) if (!blocks.some(held => held.kind === "plugin" && held.plugin_id === plugin_id)) blocks.push({ id: "plugin:" + plugin_id, kind: "plugin", plugin_id });
  return blocks;
}

/** Apply just the drawing to the current arrangement. An older name must not undo a rename or a cleared title. */
export function replaceHomePage(layout: HomeLayout | null, original: NonNullable<HomeLayoutSave["replacing"]>, page: HomeBlock): HomeLayout | null {
  const block = layout?.blocks.find(held => held.id === original.block_id);
  if (!layout || block?.kind !== "piece" || page.kind !== "piece" || block.id !== page.id) return null;
  if (block.piece_id === page.piece_id) return layout;
  if (block.piece_id !== original.piece_id) return null;
  const next = { ...block, piece_id: page.piece_id, ...(original.suggest_name && !block.name && page.name ? { name: page.name } : {}) };
  return { ...layout, blocks: layout.blocks.map(held => held === block ? next : held) };
}
