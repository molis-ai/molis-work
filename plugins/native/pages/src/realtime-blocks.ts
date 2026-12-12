import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { Fragment, type Node } from "prosemirror-model";
import { pagesSchema } from "./schema.js";

/** Each edit names its preceding block, so concurrent insertions and reordering do not rely on array indices. */
type BlockEdit = { id: string; after: string | null; move: boolean; before: JsonValue; next: JsonValue };
const children = (doc: Node): Node[] => Array.from({ length: doc.childCount }, (_, i) => doc.child(i));

export function pageEdits(before: Node, next: Node): BlockEdit[] {
  const prior = children(before), result = children(next);
  const old = new Map(prior.map(node => [node.attrs.id as string, node]));
  const present = new Set(result.map(node => node.attrs.id));
  const order = prior.filter(node => present.has(node.attrs.id)).map(node => node.attrs.id);
  const edits: BlockEdit[] = [];
  for (const node of prior) {
    if (!present.has(node.attrs.id)) edits.push({ id: node.attrs.id, after: null, move: false, before: node.toJSON(), next: null });
  }
  let after: string | null = null, priorExisting: string | null = null;
  const predecessors = new Map(order.map((id, i) => [id, order[i - 1] ?? null]));
  for (const node of result) {
    const id: string = node.attrs.id, was = old.get(id);
    const move = !was || predecessors.get(id) !== priorExisting;
    if (move || !was?.eq(node)) edits.push({ id, after, move, before: was?.toJSON() ?? null, next: node.toJSON() });
    if (was) priorExisting = id;
    after = id;
  }
  return edits;
}

export function patchRange(base: Node, next: Node) {
  const start = base.content.findDiffStart(next.content);
  if (start === null) return null;
  const end = base.content.findDiffEnd(next.content)!;
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  return { start, fromEnd: end.a + overlap, toEnd: end.b + overlap };
}

/** Rebase disjoint ranges (including two insertions at the same caret) inside the same rich-text block. */
function mergeBlock(base: Node, current: Node, next: Node): Node | null {
  if (!base.sameMarkup(current) || !base.sameMarkup(next)) return null;
  const mine = patchRange(base, current), incoming = patchRange(base, next);
  if (!mine) return next;
  if (!incoming) return current;
  let offset = 0;
  if (mine.fromEnd <= incoming.start) offset = mine.toEnd - mine.fromEnd;
  else if (incoming.fromEnd > mine.start) return null;
  try {
    return current.replace(incoming.start + offset, incoming.fromEnd + offset, next.slice(incoming.start, incoming.toEnd));
  } catch { return null; }
}

function parseBlock(value: JsonValue, id: string) {
  if (value === null) return null;
  const node = pagesSchema.nodeFromJSON(value);
  node.check();
  if (!node.isBlock || node.attrs.id !== id) throw new Error("invalid block");
  return node;
}

export function readSeed(value: JsonValue): Node | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || !value.seed) return null;
  try {
    const seed = pagesSchema.nodeFromJSON(value.seed);
    seed.check();
    return seed.type === pagesSchema.topNodeType ? seed : null;
  } catch { return null; }
}

/** The same ordered room log produces the same document, including the identity of each conflict copy. */
export function applyPageEdits(doc: Node, value: JsonValue, opId: string): Node {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray(value.edits)) return doc;
  const blocks = children(doc);
  try {
    for (const [entry, edit] of value.edits.entries()) {
      if (!edit || typeof edit !== "object" || Array.isArray(edit) || typeof edit.id !== "string") return doc;
      const { id, after, move } = edit;
      const before = parseBlock(edit.before, id), incoming = parseBlock(edit.next, id);
      const index = blocks.findIndex(node => node.attrs.id === id);
      const current = blocks[index];
      if (!incoming) {
        if (current && before?.eq(current)) blocks.splice(index, 1);
        continue;
      }
      let next = incoming;
      if (current && !current.eq(incoming) && !before?.eq(current)) {
        const merged = before && mergeBlock(before, current, incoming);
        if (merged) next = merged;
        else {
          const copyId = opId + "/" + entry;
          const copy = incoming.type.create({ ...incoming.attrs, id: copyId, copy_of: id }, incoming.content, incoming.marks);
          blocks.splice(index + 1, 0, copy);
          continue;
        }
      }
      if (current && !move) blocks[index] = next;
      else {
        if (current) blocks.splice(index, 1);
        const anchor = blocks.findIndex(node => node.attrs.id === after);
        blocks.splice(after !== null && anchor < 0 ? blocks.length : anchor + 1, 0, next);
      }
    }
    return doc.type.createChecked(doc.attrs, Fragment.fromArray(blocks));
  } catch { return doc; }
}
