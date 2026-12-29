import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormKind, PresentationBlockLook } from "@molis-ai/molis-work-contracts/platform/presentation";
import { HOME_BLOCK_WIDTHS, type HomeBlockWidth } from "@molis-ai/molis-work-contracts/services/home-blocks";
import type { HomeBlock, HomeLayout, HomeRowOverride } from "@molis-ai/molis-work-contracts/services/surface-composition";

// The arrangement of the person's home as the page holds it: which blocks stand in which order, and every change to it. Nothing here draws.

export const HOME_WIDTHS: readonly HomeBlockWidth[] = HOME_BLOCK_WIDTHS;
export const widthOf = (block: Pick<HomeBlock, "width">): HomeBlockWidth => block.width ?? 6;

const rowKey = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);
export const rowOverrideKey = rowKey;

export function rowOverridesOf(layout: HomeLayout | null | undefined): HomeRowOverride[] {
  return layout?.row_overrides?.map(entry => ({ ...entry, subject: { ...entry.subject } })) ?? [];
}

/** What can be set on a block; `null` takes it back to what the block does by itself. */
export interface BlockChange {
  width?: HomeBlockWidth | null; name?: string | null; untitled?: true | null; tinted?: true | null; hidden?: true | null;
  form?: "row" | "card" | null; count?: number | null; look?: PresentationBlockLook | null; choice?: string | null; body?: string; height?: "short" | "medium" | "tall" | null; whole?: true | null;
}
/** The widths of the blocks that make way for a change or take up the room it leaves (`rows.ts`). */
export type BlockWidths = Readonly<Record<string, HomeBlockWidth>>;
/** One change the person makes, applied to the arrangement and saved whole. */
export type LayoutEdit =
  /** Stand before another block, or last. */
  | { kind: "place"; id: string; before: string | null; widths?: BlockWidths }
  /** Several widths at once: the edge between two blocks gives to one what it takes from the other. */
  | { kind: "widths"; widths: BlockWidths }
  | { kind: "set"; id: string; change: BlockChange; widths?: BlockWidths }
  | { kind: "add"; blocks: readonly HomeBlock[]; before?: string | null; widths?: BlockWidths }
  /** New content for a block of the person's own: what it showed stays as it was, for undo to bring back. */
  | { kind: "piece"; id: string; piece_id: string; name?: string }
  /** The whole page at once: a suggestion the person agreed to. */
  | { kind: "all"; blocks: readonly HomeBlock[] }
  | { kind: "remove"; id: string; widths?: BlockWidths }
  | RowEdit;
type RowEdit =
  | { kind: "row-pin"; subject: ActionSubject }
  | { kind: "row-hide"; subject: ActionSubject }
  | { kind: "row-restore"; subject: ActionSubject }
  | { kind: "row-form"; subject: ActionSubject; form: FormKind }
  | { kind: "row-reset-hidden" };

/** Which of a block's fields a change may touch, by what is in the block: a chart has no row count and a list no variant. */
const OWN_FIELDS: Readonly<Record<HomeBlock["kind"], readonly (keyof BlockChange)[]>> = {
  platform: ["count"], plugin: ["form", "count"], figure: ["look", "choice"], view: [], text: ["body"], piece: ["height", "whole"], kept: [],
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
  if (edit.kind === "row-restore") return rest;
  if (edit.kind === "row-pin") return [...rest, { ...held, pinned_position: 0 }];
  return [...rest, edit.kind === "row-hide" ? { ...held, hidden: true } : { ...held, form: edit.form }];
}

/** A whole row is what a block does by itself, so that width is not kept. */
const withWidth = <Block extends HomeBlock>({ width: _width, ...block }: Block, width: HomeBlockWidth) => (width === 6 ? block : { ...block, width }) as Block;
const withWidths = (blocks: readonly HomeBlock[], widths: BlockWidths = {}): HomeBlock[] => blocks.map(block => Object.hasOwn(widths, block.id) ? withWidth(block, widths[block.id]!) : block);

/** The arrangement after one change, or `null` when it names nothing that is there. */
export function editLayout(blocks: readonly HomeBlock[], edit: LayoutEdit, rows: readonly HomeRowOverride[] = []): HomeLayout | null {
  const next = [...blocks], held = rows.map(row => ({ ...row, subject: { ...row.subject } }));
  if (edit.kind === "row-pin" || edit.kind === "row-hide" || edit.kind === "row-form" || edit.kind === "row-restore" || edit.kind === "row-reset-hidden") return withRows(next, editRows(held, edit));
  if (edit.kind === "all") return withRows([...edit.blocks], held);
  if (edit.kind === "widths") return Object.keys(edit.widths).every(id => next.some(block => block.id === id)) ? withRows(withWidths(next, edit.widths), held) : null;
  const insert = (block: HomeBlock, before: string | null | undefined) => {
    const at = before == null ? -1 : next.findIndex(entry => entry.id === before);
    next.splice(at < 0 ? next.length : at, 0, block);
  };
  if (edit.kind === "add") {
    if (edit.blocks.some(added => next.some(block => block.id === added.id))) return null;
    for (const block of edit.blocks) insert(block, edit.before);
    return withRows(withWidths(next, edit.widths), held);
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
    insert(block, edit.before);
  } else {
    const allowed = [...FRAME_FIELDS, ...OWN_FIELDS[block.kind]], changed: Record<string, unknown> = { ...block };
    for (const [field, value] of Object.entries(edit.change)) {
      if (!allowed.includes(field as keyof BlockChange)) return null;
      if (value === null || field === "width" && value === 6) delete changed[field];
      else if (value !== undefined) changed[field] = value;
    }
    next[at] = changed as unknown as HomeBlock;
  }
  return withRows(withWidths(next, edit.kind === "piece" ? undefined : edit.widths), held);
}
