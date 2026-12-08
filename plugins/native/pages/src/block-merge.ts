import { compareTexts, mergeUnseenItems, stampItems, type StampedItem } from "@molis-ai/molis-work-plugin-sdk";
import type { PagesBody } from "./contract.js";
import { isDeepStrictEqual } from "node:util";
import { pagesSchema } from "./schema.js";

/**
 * A document save without the version check that refused it (roadmap item 75): the save lands on the latest body, and
 * the top-level blocks another writer added or changed after the person's read are merged in by block id instead of
 * overwritten. A block both changed differently keeps the person's, with the other right after it as a copy
 * (`attrs.copy_of`), which the editor marks as another place's change.
 *
 * When each block was added and last changed is kept beside the body (`block_stamps_json`), never in it.
 */
export type PagesBlockStamps = Readonly<Record<string, { readonly added_at_version: number; readonly changed_at_version: number }>>;

/** A document's body with its stamps, as the store keeps them. */
export interface StampedBody {
  readonly body: PagesBody;
  readonly stamps: PagesBlockStamps;
}

type BlockNode = Readonly<Record<string, unknown>>;
interface Block extends StampedItem {
  readonly node: BlockNode;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const attrsOf = (node: BlockNode): Record<string, unknown> => (isRecord(node.attrs) ? node.attrs : {});

/** The body with every top-level block holding its own id (see `identify`), for a body with nothing stored to meet. */
export function withBlockIds(body: PagesBody): PagesBody {
  return identify(body, []).body;
}

/** A body written whole at `version` (a new document, an import, a carried one, a replacement without a read): every block stamped against what was there. */
export function stampBody(previous: StampedBody | null, body: PagesBody, version: number): StampedBody {
  const stored = previous ? blocksOf(previous) : [];
  const next = identify(body, stored).body;
  return written(next, stampItems(stored, blocksOf({ body: next, stamps: {} }), version, sameBlock));
}

/**
 * A save made on a read of `readVersion`: what another writer added or changed after it stays. `edited` names the blocks
 * the person added or changed since that read; without it every sent block that differs from the stored one counts as
 * changed. A block sent without an id that meets no stored block, or meets one it differs from, counts as edited too.
 * Without `readVersion` the body is written whole.
 */
export function mergeBody(current: StampedBody, body: PagesBody, readVersion: number | undefined, edited: readonly string[] | undefined, version: number): StampedBody {
  if (readVersion === undefined) return stampBody(current, body, version);
  const stored = blocksOf(current);
  // A block added after the read is not one the person could have sent, so a block they sent without an id never takes its place.
  const { body: next, changed } = identify(body, stored.filter(block => (block.added_at_version ?? 0) <= readVersion));
  const merged = mergeUnseenItems({ server: stored, body: blocksOf({ body: next, stamps: {} }), readVersion,
    edited: edited && new Set([...edited, ...changed]), same: sameBlock, bothChanged: "keep_both", newId: () => crypto.randomUUID() }).items;
  return written(next, stampItems(stored, merged, version, sameBlock));
}

/**
 * The body with every top-level block holding its own id. A block sent without one (Markdown, the assistant), or with the
 * id of a block before it (a copy pasted in whole), meets a stored block the body does not name: in order, one that reads
 * the same keeps its id and copy mark, and among the blocks that changed, one standing in a stored block's place keeps that
 * block's id. A rewrite of the whole document so still meets the blocks another writer changed after the read, instead of
 * dropping them as blocks it never sent. Only a block that meets none gets a new id. `changed` names the blocks given an id
 * here that do not read as the stored block they met.
 */
function identify(body: PagesBody, stored: readonly Block[]): { readonly body: PagesBody; readonly changed: readonly string[] } {
  const content = body.content ?? [];
  const named = new Set<string>();
  const unnamed: number[] = [];
  content.forEach((node, index) => {
    if (!isRecord(node)) return;
    const id = attrsOf(node).id;
    if (typeof id === "string" && id && !named.has(id)) named.add(id);
    else unnamed.push(index);
  });
  if (!unnamed.length) return { body, changed: [] };
  const met = meet(unnamed.map(index => content[index] as BlockNode), stored.filter(block => !named.has(block.id)));
  const changed: string[] = [];
  const next = [...content];
  unnamed.forEach((index, at) => {
    const node = content[index] as BlockNode;
    const block = met[at];
    const id = block?.block.id ?? crypto.randomUUID();
    if (!block?.same) changed.push(id);
    const { copy_of: _copy, ...attrs } = attrsOf(node);
    const copyOf = block?.same ? block.block.copy_of : undefined;
    next[index] = { ...node, attrs: { ...attrs, id, ...(copyOf === undefined ? {} : { copy_of: copyOf }) } };
  });
  return { body: { ...body, content: next }, changed };
}

/** Lines up `sent` with `stored` by what they read: equal blocks meet, and within each run that differs, the blocks meet in order. */
function meet(sent: readonly BlockNode[], stored: readonly Block[]): ({ readonly block: Block; readonly same: boolean } | undefined)[] {
  const met: ({ readonly block: Block; readonly same: boolean } | undefined)[] = sent.map(() => undefined);
  if (!stored.length) return met;
  // One line per block: a block's content key holds no line break, as JSON writes one inside a string as an escape.
  const lines = (keys: readonly string[]) => keys.map(key => `${key}\n`).join("");
  const { ops } = compareTexts(lines(stored.map(block => contentOf(block.node))), lines(sent.map(contentOf)));
  let removed: number[] = [];
  let added: number[] = [];
  const pair = () => {
    for (let at = 0; at < Math.min(removed.length, added.length); at += 1) met[added[at]!] = { block: stored[removed[at]!]!, same: false };
    removed = [];
    added = [];
  };
  for (const op of ops) {
    if (op.kind === "equal") {
      pair();
      met[op.after - 1] = { block: stored[op.before - 1]!, same: true };
    } else if (op.kind === "delete") removed.push(op.before - 1);
    else added.push(op.after - 1);
  }
  pair();
  return met;
}

/** Two bodies are one document once read through the editor's schema: an attribute left at its default and one written out read alike, block ids included. */
export function sameBody(a: PagesBody, b: PagesBody): boolean {
  try { return pagesSchema.nodeFromJSON(a).eq(pagesSchema.nodeFromJSON(b)); }
  catch { return isDeepStrictEqual(a, b); }
}

/** Stamps as stored: a body written before any stamp (none, after a clean rebuild) counts every block as added at 0. */
export function parseBlockStamps(value: unknown): PagesBlockStamps {
  if (typeof value !== "string" || !value) return {};
  const parsed: unknown = JSON.parse(value);
  return isRecord(parsed) ? (parsed as PagesBlockStamps) : {};
}

function written(body: PagesBody, blocks: readonly Block[]): StampedBody {
  return {
    body: blocks.length || body.content ? { ...body, content: blocks.map(nodeOf) } : body,
    stamps: Object.fromEntries(blocks.map(block => [block.id, { added_at_version: block.added_at_version ?? 0, changed_at_version: block.changed_at_version ?? 0 }])),
  };
}

function blocksOf({ body, stamps }: StampedBody): Block[] {
  return (body.content ?? []).filter(isRecord).map(node => {
    const attrs = attrsOf(node);
    const id = String(attrs.id);
    return { ...stamps[id], id, node, ...(typeof attrs.copy_of === "string" ? { copy_of: attrs.copy_of } : {}) };
  });
}

/** The block as the body holds it: its id, and on a copy the merge kept, the block it copies. */
function nodeOf(block: Block): BlockNode {
  const attrs = attrsOf(block.node);
  if (attrs.id === block.id && (block.copy_of === undefined || attrs.copy_of === block.copy_of)) return block.node;
  return { ...block.node, attrs: { ...attrs, id: block.id, ...(block.copy_of === undefined ? {} : { copy_of: block.copy_of }) } };
}

/** Two blocks say the same when they are the same node once read through the editor's schema; ids and copy marks are not content. */
function sameBlock(a: Block, b: Block): boolean {
  return contentOf(a.node) === contentOf(b.node);
}

const contents = new WeakMap<object, string>();
function contentOf(node: BlockNode): string {
  const known = contents.get(node);
  if (known !== undefined) return known;
  let canonical: unknown = node;
  // Through the schema, an attribute left at its default and one written out read alike. A node the schema refuses compares as written.
  try { canonical = pagesSchema.nodeFromJSON(node).toJSON(); } catch { /* compared as written */ }
  const { id: _id, copy_of: _copy, ...attrs } = isRecord(canonical) ? attrsOf(canonical) : {};
  const content = JSON.stringify({ ...(canonical as object), attrs });
  contents.set(node, content);
  return content;
}
