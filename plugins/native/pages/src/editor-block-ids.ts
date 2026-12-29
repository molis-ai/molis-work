import { Fragment, Mark, Slice } from "prosemirror-model";
import type { Node } from "prosemirror-model";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import type { Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { EditorView } from "prosemirror-view";
import { pagesSchema } from "./schema.js";
import { t } from "./editor-ui.js";
import type { Translate } from "./editor-ui.js";

/**
 * Keeps every top-level block's `id` (roadmap item 75): a save made on an older read merges by these. A block without one
 * gets a new one; of two blocks with the same id (a split, a duplicate) the later gets a new one; a block that took the place
 * of one whose id is gone (turned into a heading, wrapped in a quote) takes that id, so another writer's change to it still
 * meets the person's. A block a save kept because both sides changed it (`copy_of`) is marked as another writer's change.
 */
/** Marks the transaction that brings a save's merged blocks in (see `absorbBlocks`). */
const absorbed = "pages-absorbed-blocks";

export function blockIdsPlugin(translate: Translate | undefined) {
  return new Plugin({
    appendTransaction(transactions, before, after) {
      if (!transactions.some(tr => tr.docChanged)) return null;
      const map = (position: number) => transactions.reduce((at, tr) => tr.mapping.map(at, -1), position);
      const tr = assignBlockIds(after.tr, before.doc, map);
      // A copy the person has since written in is theirs now: it is no longer marked as another place's change.
      if (!transactions.every(each => each.getMeta(absorbed))) {
        const was = blocksById(before.doc);
        tr.doc.forEach((node, offset) => {
          const earlier = typeof node.attrs.copy_of === "string" ? was.get(String(node.attrs.id)) : undefined;
          if (earlier && !sameBlock(earlier, node)) tr.setNodeMarkup(offset, undefined, { ...node.attrs, copy_of: null });
        });
      }
      if (!tr.docChanged) return null;
      // Giving a block its id is not an edit: a shortcut just turned into a block ("# " into a heading) still goes back on Backspace.
      for (const plugin of after.plugins) {
        const undoable = (plugin.spec as { isInputRules?: boolean }).isInputRules ? plugin.getState(after) : null;
        if (undoable) tr.setMeta(plugin, undoable);
      }
      return tr.setMeta("addToHistory", false);
    },
    props: {
      transformPasted(slice, view) {
        return view.dragging?.move ? slice : withoutBlockIdentity(slice);
      },
      decorations(state) {
        const marks: Decoration[] = [];
        state.doc.forEach((node, offset) => {
          if (typeof node.attrs.copy_of === "string") {
            marks.push(Decoration.node(offset, offset + node.nodeSize, { class: "pages-block-copy", "data-pages-copy-label": t(translate, "pages.block.copy-of") }));
          }
        });
        return marks.length ? DecorationSet.create(state.doc, marks) : null;
      },
    },
  });
}

/** Gives the top-level blocks of `tr.doc` their ids; `previous` and `map` say where each block of the earlier document went. */
export function assignBlockIds(tr: Transaction, previous: Node | null = null, map: ((position: number) => number) | null = null): Transaction {
  const present = new Set<string>();
  tr.doc.forEach(node => { if (typeof node.attrs.id === "string") present.add(node.attrs.id); });
  // Where a block whose id is gone now starts: a block without an id there takes its id.
  const gone = new Map<number, string>();
  if (previous && map) {
    previous.forEach((node, offset) => {
      const id = node.attrs.id;
      if (typeof id === "string" && !present.has(id)) gone.set(map(offset), id);
    });
  }
  const seen = new Set<string>();
  tr.doc.forEach((node, offset) => {
    if (!("id" in node.attrs)) return;
    let id = typeof node.attrs.id === "string" ? node.attrs.id : null;
    const duplicate = id !== null && seen.has(id);
    if (id === null || duplicate) {
      const inherited = gone.get(offset);
      gone.delete(offset);
      id = !duplicate && inherited && !seen.has(inherited) ? inherited : crypto.randomUUID();
      tr.setNodeMarkup(offset, undefined, { ...node.attrs, id, copy_of: duplicate ? null : node.attrs.copy_of });
    }
    seen.add(id);
  });
  // Only top-level blocks say which block they are: one wrapped into a list or quote leaves its id to the wrapper, and is
  // compared as part of it.
  const nested: number[] = [];
  tr.doc.forEach((block, offset) => block.descendants((node, position) => {
    if (node.attrs.id != null || node.attrs.copy_of != null) nested.push(offset + 1 + position);
  }));
  for (const position of nested) tr.setNodeMarkup(position, undefined, { ...tr.doc.nodeAt(position)!.attrs, id: null, copy_of: null });
  return tr;
}

/**
 * A document as the editor opens it: every top-level block already has its id, so what the editor holds before the first
 * edit is what it holds after that edit is undone (ids are not part of the person's history).
 */
export function withBlockIds(doc: Node): Node {
  return assignBlockIds(EditorState.create({ doc }).tr).doc;
}

/** A pasted or copied-in slice is a new block, not the one it was copied from: it gets its own id and no copy mark. A block moved by dragging keeps both. */
export function withoutBlockIdentity(slice: Slice): Slice {
  const strip = (fragment: Fragment): Fragment => {
    const nodes: Node[] = [];
    fragment.forEach(node => {
      const attrs = node.attrs.id != null || node.attrs.copy_of != null ? { ...node.attrs, id: null, copy_of: null } : node.attrs;
      nodes.push(node.isText ? node : node.type.create(attrs, strip(node.content), node.marks));
    });
    return Fragment.fromArray(nodes);
  };
  return new Slice(strip(slice.content), slice.openStart, slice.openEnd);
}

/** Two top-level blocks say the same: ids and copy marks are not content. */
function sameBlock(a: Node, b: Node): boolean {
  if (a === b) return true;
  if (a.type !== b.type || !a.content.eq(b.content) || !Mark.sameSet(a.marks, b.marks)) return false;
  const { id: _a, copy_of: _ac, ...left } = a.attrs;
  const { id: _b, copy_of: _bc, ...right } = b.attrs;
  return JSON.stringify(left) === JSON.stringify(right);
}

function blocksById(doc: Node): Map<string, Node> {
  const blocks = new Map<string, Node>();
  doc.forEach(node => { if (typeof node.attrs.id === "string") blocks.set(node.attrs.id, node); });
  return blocks;
}

function docOf(value: unknown): Node | null {
  try { return pagesSchema.nodeFromJSON(value); } catch { return null; }
}

function checkpoint(value: unknown) {
  return value && typeof value === "object" && "room_checkpoint" in value ? value.room_checkpoint : undefined;
}

/**
 * The top-level blocks of `body` the person added or changed since `base` (the body of the version the page read): what a
 * save sends as `edited_blocks`, so a block only another place changed meanwhile keeps that change.
 * null omits an unchanged body (including schema defaults). [] still writes a move, deletion or new room checkpoint.
 */
export function editedBlocks(body: unknown, base: unknown): string[] | null {
  const doc = docOf(body);
  if (!doc) return [];
  const before = docOf(base);
  const nextCheckpoint = checkpoint(body);
  if (before && doc.eq(before) && (!nextCheckpoint || nextCheckpoint === checkpoint(base))) return null;
  const known = before ? blocksById(before) : new Map<string, Node>();
  const edited: string[] = [];
  doc.forEach(node => {
    const id = node.attrs.id;
    if (typeof id !== "string") return;
    const was = known.get(id);
    if (!was || !sameBlock(was, node)) edited.push(id);
  });
  return edited;
}

/** A matching text edit alone cannot confirm a lost save: the same write may also delete or move blocks. */
export function hasSavedEdits(body: unknown, base: unknown, saved: unknown): boolean {
  const sent = docOf(body), prior = docOf(base), stored = docOf(saved);
  if (!sent || !prior || !stored) return false;
  const point = checkpoint(body);
  if (point && point !== checkpoint(base) && point !== checkpoint(saved)) return false;
  if (sent.eq(prior) || sent.eq(stored)) return true;
  const before = blocksById(prior), wanted = blocksById(sent), now = blocksById(stored);
  for (const id of before.keys()) if (!wanted.has(id) && now.has(id)) return false;
  let added = false;
  for (const [id, block] of wanted) {
    const was = before.get(id), kept = now.get(id);
    if (!was) added = true;
    if ((!was || !sameBlock(was, block)) && (!kept || !sameBlock(kept, block))) return false;
  }
  // Only a move or insertion asks for an order. Ignore remote additions and removals in that comparison.
  const inOrder = (other: Map<string, Node>) => {
    const common = [...other.keys()].filter(id => wanted.has(id));
    let index = 0;
    for (const id of wanted.keys()) if (other.has(id) && common[index++] !== id) return false;
    return true;
  };
  return (!added && inOrder(before)) || inOrder(now);
}

/**
 * Brings what a save returned into the editor (roadmap item 75): `sent` is the body that save sent, `saved` the merged body
 * it wrote. A block the person changed since `sent` keeps the person's text; any other block becomes the saved one: another
 * place's change, a block another place added, a copy kept because both changed it; one the save dropped goes. The caret
 * stays in its block. Not part of the person's undo history. Returns whether the editor changed.
 */
export function absorbBlocks(view: EditorView, sent: unknown, saved: unknown): boolean {
  const target = docOf(saved);
  const base = docOf(sent);
  if (!target || !base || target.eq(base)) return false;
  const doc = view.state.doc;
  const current: Node[] = [];
  doc.forEach(node => { current.push(node); });
  const sentIds = blocksById(base);
  const savedIds = blocksById(target);
  const typedSince = (node: Node) => {
    const was = sentIds.get(String(node.attrs.id));
    return !was || !sameBlock(was, node);
  };
  // Keep moves made while the write was pending. Otherwise follow the saved order, including remote moves.
  const positions = new Map([...sentIds.keys()].map((id, index) => [id, index]));
  let last = -1, moved = false;
  const local: Node[] = [], received: Node[] = [];
  for (const mine of current) {
    const id = String(mine.attrs.id);
    const was = positions.get(id), saved = savedIds.get(id);
    if (was !== undefined && saved) {
      if (was < last) moved = true;
      last = was;
    }
    if (saved) local.push(typedSince(mine) || (sameBlock(mine, saved) && mine.attrs.copy_of === saved.attrs.copy_of) ? mine : saved);
    else if (typedSince(mine)) local.push(mine);
  }
  const surviving = new Map(local.map(node => [node.attrs.id, node]));
  target.forEach(node => {
    const mine = surviving.get(node.attrs.id);
    if (mine) received.push(mine);
    else if (!sentIds.has(String(node.attrs.id))) received.push(node);
  });
  // Both orders now use the same node for each shared block, even when its saved content changed.
  // New blocks in the other order follow the last surviving predecessor.
  const [primary, secondary] = moved ? [local, received] : [received, local];
  const shared = new Set(primary), additions = new Map<Node | undefined, Node[]>();
  let anchor: Node | undefined;
  for (const node of secondary) {
    if (shared.has(node)) { anchor = node; continue; }
    const following = additions.get(anchor);
    if (following) following.push(node);
    else additions.set(anchor, [node]);
  }
  const next = additions.get(undefined) ?? [];
  for (const node of primary) {
    next.push(node);
    for (const item of additions.get(node) ?? []) next.push(item);
  }
  if (next.length === current.length && next.every((node, index) => node === current[index])) return false;
  const tr = view.state.tr.replaceWith(0, doc.content.size, Fragment.from(next)).setMeta("addToHistory", false).setMeta(absorbed, true);
  const selection = view.state.selection;
  if (selection instanceof TextSelection) {
    const position = (at: typeof selection.$head) => {
      if (!at.depth) return tr.doc.resolve(tr.mapping.map(at.pos));
      const id = at.node(1).attrs.id, within = at.pos - at.before(1);
      let pos = Math.min(at.pos, tr.doc.content.size);
      tr.doc.forEach((node, offset) => {
        if (node.attrs.id === id) pos = offset + Math.min(within, node.nodeSize - 1);
      });
      return tr.doc.resolve(pos);
    };
    tr.setSelection(TextSelection.between(position(selection.$anchor), position(selection.$head)));
  }
  view.dispatch(tr);
  return true;
}
