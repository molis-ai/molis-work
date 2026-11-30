/**
 * The unified refresh, precise invalidation and paging primitives (batch 113, specs/slimming-and-unified-permissions §5.7.1,
 * contract-identity-design §2.5). A plugin opts in: one that declares nothing is never woken, polled or refreshed by the platform. Whether
 * it refreshes, how (manual, on an event, on its own interval, by push) and whether a refresh rereads locally or reaches out is the plugin's
 * call. The service and frame methods that carry these shapes (`services.ui.invalidate`, `host.onRefresh`) arrive with the wave 3 contracts.
 */
import type { ActionSubject } from "./action-subject.js";

/**
 * A refresh policy, declared on a view, presentation, home card, search source or badge. `interval_ms` is the plugin's own and applies only
 * to `interval`; the platform pauses it while the page is hidden. Nothing rereads on visibility or focus unless the plugin asks.
 */
export interface PluginRefreshPolicy {
  readonly mode: "manual" | "event" | "interval" | "push";
  readonly interval_ms?: number;
  readonly revalidate_on_visible?: boolean;
  readonly revalidate_on_focus?: boolean;
  /** Invalidation topics it listens to, such as `workspace.changed`, `connection.changed` or `plugin:<uuid>:<topic>`. */
  readonly triggers?: readonly string[];
}

/** The surfaces an invalidation reaches: the plugin's own pages, an aggregate surface, or one named view. */
export type InvalidateTopic = "self" | "home" | "overview" | "search" | "mainline" | "badges" | `view:${string}`;

/** The input of the one refresh action a plugin declares when it takes part in a surface's refresh. */
export interface PluginRefreshInput {
  readonly scope: "home" | "overview" | "view" | "search" | "all";
  readonly view_id?: string;
  readonly subjects?: readonly ActionSubject[];
  /** `manual`: the person pressed refresh (the plugin decides whether to reach out); the rest are light rechecks. */
  readonly trigger: "manual" | "revalidate" | "scheduled" | "event";
}

export interface PluginRefreshOutput {
  readonly changed: boolean;
  /** Unchanged revisions let the platform keep its per-plugin cached slice and skip the redraw. */
  readonly revision?: string;
  readonly refreshed_at: string;
  /** Only the aggregate surfaces this refresh affects; the rest are left alone. */
  readonly invalidated_topics?: readonly Exclude<InvalidateTopic, "self">[];
}

/** A precise invalidation: which surfaces and which objects changed, carried on the one shared push stream. Left empty, it means the plugin's own pages. */
export interface InvalidateTarget {
  readonly topics?: readonly InvalidateTopic[];
  readonly subjects?: readonly ActionSubject[];
  readonly revision?: string;
  readonly reason?: string;
}

/** A cursor page request. The page size is the plugin's; the platform sets no business limit on it. */
export interface PageRequest {
  readonly cursor?: string;
  readonly page_size?: number;
}

/** One page; `next_cursor` is null on the last one. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly next_cursor: string | null;
}
