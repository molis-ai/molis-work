import { ActionError } from "./action-errors.js";
import type { ActionSubject } from "./action-subject.js";

/** "self" reaches this plugin's views in the calling partition. Other topics name one view or the plugin's slice of an aggregate. */
export type InvalidateTopic = "self" | "home" | "overview" | "search" | "mainline" | "badges" | `view:${string}`;

export type RefreshTrigger = "manual" | "invalidated" | "interval" | "visible" | "focus" | "event";

/** Extra refresh triggers for a view or aggregate slice. A listening surface receives its own invalidations even without a policy. */
export interface PluginRefreshPolicy {
  /** Milliseconds between refreshes while visible. Only the JavaScript timer ceiling (2^31 - 1 ms) applies. */
  readonly interval_ms?: number;
  /** Refresh on becoming visible. Defaults to false. */
  readonly revalidate_on_visible?: boolean;
  /** Refresh on gaining focus. Defaults to false. */
  readonly revalidate_on_focus?: boolean;
  /** Event types already in events.subscribes, or host events from HOST_EVENT_TYPES. Uses the existing subscription. */
  readonly triggers?: readonly string[];
  /** This plugin's refresh capability_id. When omitted the host rereads the slice or notifies the view directly. */
  readonly action?: string;
}

/** ActionService calls the refresh action for these topics. Delivery of its own invalidation only rereads the surface. */
export interface PluginRefreshInput {
  readonly topics: readonly InvalidateTopic[];
  readonly subjects?: readonly ActionSubject[];
  readonly trigger: Exclude<RefreshTrigger, "invalidated">;
}

export interface PluginRefreshOutput {
  /** False reuses the cached slice and skips invalidation. */
  readonly changed: boolean;
  /** Opaque plugin revision. A match with the cached revision also skips rereading and delivery. */
  readonly revision?: string;
  /** ISO timestamp of the refresh, for display. */
  readonly refreshed_at: string;
  /** Defaults to the input topics. */
  readonly invalidated_topics?: readonly InvalidateTopic[];
}

/** The host takes the plugin and partition exclusively from the caller's context (C-11). */
export interface InvalidateTarget {
  /** Defaults to ["self"]. */
  readonly topics?: readonly InvalidateTopic[];
  /** When omitted the receiver rereads the whole topic. */
  readonly subjects?: readonly ActionSubject[];
  readonly revision?: string;
  /** For diagnostics and observation only. */
  readonly reason?: string;
}

export interface RefreshEvent {
  readonly trigger: RefreshTrigger;
  /** Omit for a whole-surface reread, including replay recovery after a disconnect. */
  readonly target?: InvalidateTarget;
  /** Aborted when the receiving surface or its authority goes away. */
  readonly signal: AbortSignal;
}

/** The plugin chooses the page size. An absent or null cursor starts at the first page. */
export interface PageRequest {
  readonly cursor?: string | null;
  readonly page_size?: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  /** Null on the last page. */
  readonly next_cursor: string | null;
  readonly total?: number;
}

export const PAGE_REQUEST_PROPERTIES = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;
export const NEXT_CURSOR_SCHEMA = { type: ["string", "null"] } as const;

/** Page an in-memory collection by the owner's unique ordering key. The cursor still works after its row disappears. */
export function pageByKey<T>(rows: readonly T[], request: PageRequest, defaultSize: number, key: (row: T) => string): Page<T> {
  const size = request.page_size ?? defaultSize;
  if (!Number.isSafeInteger(size) || size <= 0) throw new ActionError("actions.input_invalid", "page_size");
  const remaining = rows.map(row => ({ row, key: key(row) })).filter(entry => request.cursor == null || entry.key > request.cursor);
  remaining.sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  const page = remaining.slice(0, size);
  return { items: page.map(entry => entry.row), next_cursor: remaining.length > size ? page[page.length - 1]!.key : null };
}

/** Aggregate a provider's pages for a caller that needs all items. Every read uses the caller's current authority. */
export async function collectPages<T>(read: (request: PageRequest) => Promise<Page<T>>, firstPage?: Page<T>): Promise<T[]> {
  const items: T[] = [], cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: Page<T> = firstPage ?? await read(cursor === null ? {} : { cursor });
    firstPage = undefined;
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
    if (cursor !== null) {
      if (typeof cursor !== "string" || cursors.has(cursor)) throw new ActionError("actions.output_invalid", "next_cursor");
      cursors.add(cursor);
    }
  } while (cursor !== null);
  return items;
}
