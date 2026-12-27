import { ActionError } from "./action-errors-and-client.js";
import type { ActionSubject } from "./action-types-meta.js";

/**
 * The surfaces plugins opt into with a refresh policy (specs/slimming-and-unified-permissions S01..S22). Host bindings, Manifest
 * readers, author advisories and the plugin Skill derive from this list; a new aggregate is one more row, never a new hand-written list.
 * `participation` says how the host finds a plugin's part: an action role in the action directory, rows the plugin writes into its own
 * library (read without starting it), or the plugin's own views. `policy` is where the plugin writes its `refresh` for this point.
 */
export const PLUGIN_CONTRIBUTION_POINTS = [
  { id: "home", topic: "home", participation: "action-role", policy: "home" },
  { id: "search", topic: "search", participation: "action-role", policy: "actions[].action.search_source" },
  { id: "overview", topic: "overview", participation: "projection-rows", policy: "overview_projection" },
  { id: "mainline", topic: "mainline", participation: "action-role", policy: "mainline" },
  { id: "badges", topic: "badges", participation: "action-role", policy: "badges" },
  { id: "views", topic: null, participation: "views", policy: "ui.views[]" },
] as const;

export type PluginContributionPoint = (typeof PLUGIN_CONTRIBUTION_POINTS)[number];
/** The topic of one aggregate surface: a plugin's slice of it is reread when this topic is invalidated. */
export type AggregateTopic = NonNullable<PluginContributionPoint["topic"]>;

/** "self" reaches this plugin's views in the calling partition. Other topics name one view or the plugin's slice of an aggregate. */
export type InvalidateTopic = "self" | AggregateTopic | `view:${string}`;

const AGGREGATE_TOPICS: ReadonlySet<string> = /* @__PURE__ */ new Set(PLUGIN_CONTRIBUTION_POINTS.flatMap(point => point.topic ? [point.topic] : []));

/** The one recognizer for topics, shared by the Host, the shell and the SDK's Manifest reader. */
export function isInvalidateTopic(value: unknown): value is InvalidateTopic {
  return typeof value === "string" && (value === "self" || AGGREGATE_TOPICS.has(value) || (value.startsWith("view:") && value.length > 5));
}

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

/**
 * One page of a list. A list that stops short says so: `next_cursor` reaches the rest, and `omitted` counts what the owner
 * left out that no page returns. A page with neither is complete.
 */
export interface Page<T> {
  readonly items: readonly T[];
  /** Null on the last page. */
  readonly next_cursor: string | null;
  readonly total?: number;
  /** How many items were left out and are not reachable through `next_cursor`. Absent when none were. */
  readonly omitted?: number;
}

export const PAGE_REQUEST_PROPERTIES = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;
export const NEXT_CURSOR_SCHEMA = { type: ["string", "null"] } as const;
export const OMITTED_SCHEMA = { type: "integer", minimum: 1 } as const;

/** A positive safe integer, clamped to `Number.MAX_SAFE_INTEGER - 1` so `size + 1` lookahead fetches never overflow safe integers. The owner supplies the default and can accept a different size on the next page. */
export function pageSize(value: unknown, defaultSize: number): number {
  const size = value === undefined ? defaultSize : value;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) throw new ActionError("actions.input_invalid", "Invalid page_size", { text_key: "common.error.invalid" });
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

/** Finish a `size + 1` page fetch cleanly: never crashes on empty rows and emits `next_cursor` only when a row past `size` exists. */
export function finishCursorPage<T>(rows: readonly T[], size: number, encodeLast: (last: T) => string): Page<T> {
  const validSize = pageSize(size, size);
  const more = rows.length > validSize;
  const items = more ? rows.slice(0, validSize) : [...rows];
  const last = items.at(-1);
  return { items, next_cursor: more && last !== undefined ? encodeLast(last) : null };
}

/** Synchronously collect all pages with cycle protection and optional AbortSignal checks. */
export function collectPagesSync<T>(
  read: (cursor?: string) => Page<T>,
  options?: { readonly signal?: AbortSignal },
): T[] {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    options?.signal?.throwIfAborted();
    const page = read(cursor);
    for (const item of page.items) items.push(item);
    if (page.next_cursor === null) return items;
    if (typeof page.next_cursor !== "string" || !page.next_cursor || seen.has(page.next_cursor)) {
      throw new ActionError("actions.output_invalid", "Invalid next_cursor", { text_key: "common.error.internal" });
    }
    seen.add(page.next_cursor);
    cursor = page.next_cursor;
  }
}
