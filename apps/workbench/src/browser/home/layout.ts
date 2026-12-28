import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormKind, HomePlatformBlock, PresentationBlockLook } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { HomeBlock, HomeBlockWidth, HomeLayout, HomeRowOverride } from "@molis-ai/molis-work-contracts/services/surface-composition";

// The arrangement of the person's home as the page holds it: which blocks stand in which order, and every change to it. Nothing here draws.

/** The page's own blocks in the order a home nobody arranged has them. Its type keeps the list whole when the contract's changes. */
const PLATFORM_BLOCKS = { lede: true, since: true, going: true, outline: true } as const satisfies Record<HomePlatformBlock, true>;
export const HOME_WIDTHS: readonly HomeBlockWidth[] = [2, 3, 4, 6];
export const widthOf = (block: Pick<HomeBlock, "width">): HomeBlockWidth => block.width ?? 6;

const rowKey = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);
export const rowOverrideKey = rowKey;

export function rowOverridesOf(layout: HomeLayout | null | undefined): HomeRowOverride[] {
  return layout?.row_overrides?.map(entry => ({ ...entry, subject: { ...entry.subject } })) ?? [];
}

/**
 * The blocks the page holds, in order: the saved arrangement, then any of the page's own blocks or newly installed plugins it does not name
 * yet (shown by default, User 12-06 #13). A block that stands there by itself keeps the same id, so an arrangement saved later finds it.
 */
export function homeBlocks(layout: HomeLayout | null | undefined, plugins: readonly string[]): HomeBlock[] {
  const blocks: HomeBlock[] = layout ? [...layout.blocks] : [];
  for (const block of Object.keys(PLATFORM_BLOCKS) as HomePlatformBlock[]) {
    if (!blocks.some(held => held.kind === "platform" && held.block === block)) blocks.push({ id: "platform:" + block, kind: "platform", block });
  }
  for (const plugin_id of plugins) if (!blocks.some(held => held.kind === "plugin" && held.plugin_id === plugin_id)) blocks.push({ id: "plugin:" + plugin_id, kind: "plugin", plugin_id });
  return blocks;
}

/** What can be set on a block; `null` takes it back to what the block does by itself. */
export interface BlockChange {
  width?: HomeBlockWidth | null; name?: string | null; untitled?: true | null; tinted?: true | null; hidden?: true | null;
  form?: "row" | "card" | null; count?: number | null; look?: PresentationBlockLook | null; choice?: string | null; body?: string;
}
/** One change the person makes, applied to the arrangement and saved whole. */
export type LayoutEdit =
  /** Stand before another block, or last; `beside` puts the two on one row. */
  | { kind: "place"; id: string; before: string | null; beside?: string }
  | { kind: "set"; id: string; change: BlockChange }
  | { kind: "add"; blocks: readonly HomeBlock[]; before?: string | null }
  /** New content for a block of the person's own: what it showed stays as it was, for undo to bring back. */
  | { kind: "piece"; id: string; piece_id: string; name?: string }
  /** The whole page at once: a suggestion the person agreed to. */
  | { kind: "all"; blocks: readonly HomeBlock[] }
  | { kind: "remove"; id: string }
  | RowEdit;
type RowEdit =
  | { kind: "row-hide"; subject: ActionSubject }
  | { kind: "row-restore"; subject: ActionSubject }
  | { kind: "row-form"; subject: ActionSubject; form: FormKind }
  | { kind: "row-reset-hidden" };

/** Which of a block's fields a change may touch, by what is in the block: a chart has no row count and a list no variant. */
const OWN_FIELDS: Readonly<Record<HomeBlock["kind"], readonly (keyof BlockChange)[]>> = {
  platform: ["count"], plugin: ["form", "count"], figure: ["look", "choice"], view: [], text: ["body"], piece: [], kept: [],
};
const FRAME_FIELDS: readonly (keyof BlockChange)[] = ["width", "name", "untitled", "tinted", "hidden"];

/** Only what the person put there can be taken away; what the page or a plugin brings is put away and can be found again. */
export const isRemovable = (block: HomeBlock, blocks: readonly HomeBlock[]): boolean => block.kind === "platform" ? false
  : block.kind === "plugin" ? blocks.filter(held => held.kind === "plugin" && held.plugin_id === block.plugin_id).length > 1 : true;

const withRows = (blocks: HomeBlock[], rows: HomeRowOverride[]): HomeLayout => {
  const kept = rows.filter(row => row.hidden || row.form !== undefined || row.pinned_position !== undefined);
  return kept.length ? { blocks, row_overrides: kept } : { blocks };
};

function editRows(rows: HomeRowOverride[], edit: RowEdit): HomeRowOverride[] {
  if (edit.kind === "row-reset-hidden") return rows.map(({ hidden: _hidden, ...row }) => row);
  const at = rows.findIndex(row => rowKey(row.subject) === rowKey(edit.subject)), held = rows[at] ?? { subject: { ...edit.subject } };
  const rest = rows.filter((_, index) => index !== at);
  return edit.kind === "row-restore" ? rest : [...rest, edit.kind === "row-hide" ? { ...held, hidden: true } : { ...held, form: edit.form }];
}

/** The arrangement after one change, or `null` when it names nothing that is there. */
export function editLayout(blocks: readonly HomeBlock[], edit: LayoutEdit, rows: readonly HomeRowOverride[] = []): HomeLayout | null {
  const next = [...blocks], held = rows.map(row => ({ ...row, subject: { ...row.subject } }));
  if (edit.kind === "row-hide" || edit.kind === "row-form" || edit.kind === "row-restore" || edit.kind === "row-reset-hidden") return withRows(next, editRows(held, edit));
  if (edit.kind === "all") return withRows([...edit.blocks], held);
  const insert = (block: HomeBlock, before: string | null | undefined) => {
    const at = before == null ? -1 : next.findIndex(entry => entry.id === before);
    next.splice(at < 0 ? next.length : at, 0, block);
  };
  if (edit.kind === "add") {
    if (edit.blocks.some(added => next.some(block => block.id === added.id))) return null;
    for (const block of edit.blocks) insert(block, edit.before);
    return withRows(next, held);
  }
  const at = next.findIndex(block => block.id === edit.id), block = next[at];
  if (!block) return null;
  if (edit.kind === "piece") {
    if (block.kind !== "piece") return null;
    next[at] = { ...block, piece_id: edit.piece_id, ...(edit.name && !block.name ? { name: edit.name } : {}) };
  } else if (edit.kind === "remove") {
    if (!isRemovable(block, next)) return null;
    next.splice(at, 1);
  } else if (edit.kind === "place") {
    if (edit.before === edit.id) return null;
    next.splice(at, 1);
    const beside = next.findIndex(entry => entry.id === edit.beside), partner = next[beside];
    // Two that do not fit one row together take half each; two that do keep the widths the person gave them.
    const halve = partner && widthOf(partner) + widthOf(block) > 6;
    if (halve) next[beside] = { ...partner, width: 3 };
    insert(halve ? { ...block, width: 3 } : block, edit.before);
  } else {
    const allowed = [...FRAME_FIELDS, ...OWN_FIELDS[block.kind]], changed: Record<string, unknown> = { ...block };
    for (const [field, value] of Object.entries(edit.change)) {
      if (!allowed.includes(field as keyof BlockChange)) return null;
      if (value === null || field === "width" && value === 6) delete changed[field];
      else if (value !== undefined) changed[field] = value;
    }
    next[at] = changed as unknown as HomeBlock;
  }
  return withRows(next, held);
}
