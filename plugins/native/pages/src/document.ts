import type { PagesBody } from "./contract.js";
import { EMPTY_PAGES_BODY } from "./empty.js";
import { pagesErrors } from "./error.js";

export { EMPTY_PAGES_BODY };

/** L5-16: one editor document's serialized storage and parsing budget, in UTF-16 units. */
export const MAX_BODY_CHARS = 1_500_000;

function validateHeadingLevels(nodes: readonly unknown[]): void {
  const stack: unknown[] = [...nodes];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== "object" || Array.isArray(current)) continue;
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
 * How much a body holds, against `MAX_BODY_CHARS`: its JSON, less the top-level blocks' `id` and `copy_of` (roadmap item 75).
 * The store gives every block an id, so a body that fit when it was written still fits when it is read back.
 */
export function pagesBodyChars(body: PagesBody): number {
  let identity = 0;
  for (const block of Array.isArray(body.content) ? body.content : []) {
    const attrs = block && typeof block === "object" ? (block as { attrs?: Record<string, unknown> }).attrs : undefined;
    if (!attrs || typeof attrs !== "object" || (!("id" in attrs) && !("copy_of" in attrs))) continue;
    const { id: _id, copy_of: _copy, ...kept } = attrs;
    const { attrs: _attrs, ...rest } = block as Record<string, unknown>;
    identity += JSON.stringify(block).length - JSON.stringify(Object.keys(kept).length ? { ...rest, attrs: kept } : rest).length;
  }
  const { room_checkpoint: _checkpoint, ...content } = body;
  return JSON.stringify(content).length - identity;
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
  if (content) validateHeadingLevels(content);
  const checkpoint = typeof raw.room_checkpoint === "string" ? raw.room_checkpoint : undefined;
  return { type: "doc", ...(content && { content: withoutNestedIdentity(content) }), ...(checkpoint && { room_checkpoint: checkpoint }) };
}
