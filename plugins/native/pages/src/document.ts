import { compareTexts, defineErrorCodes, isRecord, mergeUnseenItems, stampItems } from "@molis-ai/molis-work-plugin-sdk";
import type { StampedItem } from "@molis-ai/molis-work-plugin-sdk";
import type { PagesBody } from "./contract.js";
import { withoutPictureData } from "./picture-refs.js";
import { EMPTY_PAGES_BODY, readPagesText as localized } from "./schema-attrs.js";
import { isDeepStrictEqual } from "node:util";
import { pagesSchema } from "./schema.js";

/**
 * Pages' own error codes, every one `pages.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so Pages keeps no status table of its own. Every status is the one Pages' own route answered before.
 */
export const pagesErrors = defineErrorCodes("pages", {
  invalid: "invalid",
  not_found: "not_found",
  /** The document (or folder) changed since the caller read it. */
  conflict: "conflict",
  /** The request cannot proceed in this state: a generation still running, an import whose files or choice changed. */
  unavailable: "conflict",
  /** A Markdown text converts to a body over what one Pages document holds; nothing is cut and no body is returned. */
  body_too_large: "invalid",
  /** A Pages file reader cannot read this version of a 成果. */
  unsupported: "invalid",
});

export const generationErrors = {
  changed: () => pagesErrors.invalid("Generation inputs changed on replay", { key: "pages.error.generation-changed" }),
  busy: () => pagesErrors.unavailable("Document generation is still in progress", { key: "pages.error.generation-busy" }),
  superseded: () => pagesErrors.unavailable("Another attempt took over document generation", { key: "pages.error.generation-superseded" }),
};

/** Only reasons owned by Pages can be displayed again in the reader's current language. */
export const generationWords = {
  empty: "pages.generate.empty-result",
  missing: "pages.generate.missing-model",
  interrupted: "pages.generate.interrupted",
  too_large: "pages.error.body-too-large",
  failed: "pages.editor.could-not-write",
} as const;
export type GenerationFailure = keyof typeof generationWords;

export { EMPTY_PAGES_BODY };

/** L5-16: one editor document's serialized storage and parsing budget, in UTF-16 units. */
export const MAX_BODY_CHARS = 1_500_000;

function validateBodyNodes(nodes: readonly unknown[]): void {
  const stack: unknown[] = [...nodes];
  while (stack.length) {
    const current = stack.pop();
    if (!isRecord(current) || typeof current.type !== "string" || !current.type || (current.content !== undefined && !Array.isArray(current.content))) {
      throw pagesErrors.invalid("Document contains an invalid node", { key: "pages.error.body-format" });
    }
    const node = current as { type?: unknown; attrs?: unknown; content?: unknown };
    if (node.type === "heading" && node.attrs !== undefined && node.attrs !== null) {
      if (typeof node.attrs !== "object" || Array.isArray(node.attrs)) {
        throw pagesErrors.invalid("Heading level must be an integer from 1 to 3", { key: "pages.error.heading-level" });
      }
      const level = (node.attrs as { level?: unknown }).level;
      if (level !== undefined && (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 3)) {
        throw pagesErrors.invalid("Heading level must be an integer from 1 to 3", { key: "pages.error.heading-level" });
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) stack.push(child);
    }
  }
}

/**
 * Only top-level blocks say which block they are (roadmap item 75): a nested block's `id` or copy mark, from Markdown, the
 * assistant or a pasted body, is cleared, and the block is compared as part of the top-level block that holds it.
 */
function withoutNestedIdentity(blocks: readonly unknown[]): readonly unknown[] {
  const clear = (node: unknown): unknown => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return node;
    const { attrs, content } = node as { attrs?: unknown; content?: unknown };
    const held = attrs && typeof attrs === "object" && !Array.isArray(attrs) ? attrs as Record<string, unknown> : undefined;
    const marked = held !== undefined && ((held.id ?? null) !== null || (held.copy_of ?? null) !== null);
    const children = Array.isArray(content) ? content : undefined;
    const cleared = children && clearChildren(children);
    if (!marked && cleared === children) return node;
    const { id: _id, copy_of: _copy, ...unmarked } = held ?? {};
    return { ...node, ...(marked ? { attrs: unmarked } : {}), ...(cleared === children ? {} : { content: cleared }) };
  };
  const clearChildren = (children: readonly unknown[]): readonly unknown[] => {
    const cleared = children.map(clear);
    return cleared.some((child, index) => child !== children[index]) ? cleared : children;
  };
  const kept = blocks.map(block => {
    if (!block || typeof block !== "object" || Array.isArray(block)) return block;
    const { content } = block as { content?: unknown };
    if (!Array.isArray(content)) return block;
    const cleared = clearChildren(content);
    return cleared === content ? block : { ...block, content: cleared };
  });
  return kept.some((block, index) => block !== blocks[index]) ? kept : blocks;
}

/**
 * How much a body holds, against `MAX_BODY_CHARS`: its JSON, less the pictures carried whole in it (each has its own limit) and the
 * top-level blocks' `id` and `copy_of` (roadmap item 75).
 * The store gives every block an id, so a body that fit when it was written still fits when it is read back.
 */
export function pagesBodyChars(body: PagesBody): number {
  const { room_checkpoint: _checkpoint, ...measured } = withoutPictureData(body);
  let identity = 0;
  for (const block of Array.isArray(measured.content) ? measured.content : []) {
    const attrs = block && typeof block === "object" ? (block as { attrs?: Record<string, unknown> }).attrs : undefined;
    if (!attrs || typeof attrs !== "object" || (!("id" in attrs) && !("copy_of" in attrs))) continue;
    const { id: _id, copy_of: _copy, ...kept } = attrs;
    const { attrs: _attrs, ...rest } = block as Record<string, unknown>;
    identity += JSON.stringify(block).length - JSON.stringify(Object.keys(kept).length ? { ...rest, attrs: kept } : rest).length;
  }
  return JSON.stringify(measured).length - identity;
}

export function assertPagesBodySize(body: PagesBody): void {
  if (pagesBodyChars(body) > MAX_BODY_CHARS) {
    throw pagesErrors.body_too_large("Serialized document exceeds the storage limit", { key: "pages.error.body-too-large", args: { limit: MAX_BODY_CHARS } });
  }
}

export function parsePagesBody(value: unknown): PagesBody {
  if (value === undefined || value === null) return { ...EMPTY_PAGES_BODY, content: [...(EMPTY_PAGES_BODY.content ?? [])] };
  if (typeof value !== "object" || Array.isArray(value)) {
    throw pagesErrors.invalid("Expected a document root", { key: "common.error.invalid" });
  }
  const raw = value as { type?: unknown; content?: unknown; room_checkpoint?: unknown };
  if (raw.type !== "doc") throw pagesErrors.invalid("Expected a document root", { key: "common.error.invalid" });
  assertPagesBodySize(value as PagesBody);
  const content = raw.content === undefined
    ? undefined
    : Array.isArray(raw.content)
      ? raw.content
      : (() => { throw pagesErrors.invalid("Document content must be an array", { key: "common.error.invalid" }); })();
  if (content) validateBodyNodes(content);
  const checkpoint = typeof raw.room_checkpoint === "string" ? raw.room_checkpoint : undefined;
  return { type: "doc", ...(content && { content: withoutNestedIdentity(content) }), ...(checkpoint && { room_checkpoint: checkpoint }) };
}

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

const attrsOf = (node: BlockNode): Record<string, unknown> => (isRecord(node.attrs) ? node.attrs : {});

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
  const next = blocks.length || body.content ? { ...body, content: blocks.map(nodeOf) } : body;
  // A merge can keep both edits. Each may fit on its own, but the stored document must still open.
  assertPagesBodySize(next);
  return {
    body: next,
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

interface JsonNode {
  type?: unknown;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  text?: unknown;
}

interface ExtractedKnowledgePage {
  readonly title: string;
  readonly body: PagesBody;
}

interface ExtractResult {
  readonly body: PagesBody;
  readonly cards: number;
  readonly knowledge: readonly ExtractedKnowledgePage[];
}

export function extractFromPagesBody(title: string, body: PagesBody): ExtractResult {
  const content = Array.isArray(body.content) ? (body.content as JsonNode[]) : [];
  const cards = taskCardsFrom(content);
  const knowledge = knowledgePagesFrom(title, content);
  const next = cards.length ? [...content, ...cards] : content;
  return {
    body: next.length ? { type: "doc", content: next } : { ...EMPTY_PAGES_BODY, content: [...(EMPTY_PAGES_BODY.content ?? [])] },
    cards: cards.length,
    knowledge,
  };
}

export function unpublishedKnowledgePages(
  existingTitles: readonly string[],
  knowledge: readonly ExtractedKnowledgePage[],
): ExtractedKnowledgePage[] {
  const seen = new Set(existingTitles);
  return knowledge.filter((page) => {
    if (seen.has(page.title)) return false;
    seen.add(page.title);
    return true;
  });
}

function taskCardsFrom(nodes: readonly JsonNode[]): JsonNode[] {
  const existing = new Set<string>();
  walk(nodes, (node) => {
    if (node.type === "task_card") existing.add(textOf(node).trim() || String(node.attrs?.title || ""));
  });
  const cards: JsonNode[] = [];
  walk(nodes, (node) => {
    if (node.type !== "task_item") return;
    const title = textOf(node).trim();
    if (!title || existing.has(title)) return;
    existing.add(title);
    cards.push({
      type: "task_card",
      attrs: {
        title,
        description: "",
        status: node.attrs?.checked === true ? "done" : "todo",
        due: "",
        note: "",
      },
    });
  });
  return cards;
}

function knowledgePagesFrom(sourceTitle: string, nodes: readonly JsonNode[]): ExtractedKnowledgePage[] {
  const pages: ExtractedKnowledgePage[] = [];
  let current: { heading: string; blocks: JsonNode[] } | null = null;
  const flush = () => {
    if (!current) return;
    const text = current.blocks.map((block) => textOf(block).trim()).join("\n").trim();
    if (text.length >= 8) {
      pages.push({
        title: [sourceTitle.trim(), current.heading].filter(Boolean).join(" · "),
        body: {
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 1, note: "" }, content: [{ type: "text", text: current.heading }] },
            ...current.blocks,
          ],
        },
      });
    }
    current = null;
  };
  for (const node of nodes) {
    if (node.type === "heading" && Number(node.attrs?.level) === 2) {
      flush();
      current = { heading: textOf(node).trim() || localized("pages.extract.section-fallback", "Section"), blocks: [] };
      continue;
    }
    if (current && node.type !== "heading") current.blocks.push(node);
    if (node.type === "heading" && Number(node.attrs?.level) === 1) flush();
  }
  flush();
  return pages;
}

function walk(nodes: readonly JsonNode[], visit: (node: JsonNode) => void): void {
  for (const node of nodes) {
    visit(node);
    if (Array.isArray(node.content)) walk(node.content, visit);
  }
}

function textOf(node: JsonNode): string {
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  return node.content.map((child) => textOf(child)).join("");
}
