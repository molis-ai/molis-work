import type { FeedItemDisposition } from "./feed.js";

// Initial size of the message and material reading panes.
export const FEED_PAGE_SIZE = 200;
// Feed's own choice for a source's pull history: the latest page of runs per source; earlier runs follow the page's cursor.
export const FEED_SOURCE_RUN_PAGE_SIZE = 20;

/** Owner-side selection. Every field is data, never SQL supplied by a caller. */
export interface FeedItemPage {
  limit: number;
  offset: number;
  /** Exclusive stable sort key of the previous page, independent of its row's continued existence. */
  cursor?: string | null;
  source_id?: string;
  item_id?: string;
  after_id?: string;
  search?: string;
  status?: FeedItemDisposition | "active" | "all";
  unread?: boolean;
  since?: string;
  provider?: string;
  source_label?: string;
  sort?: "newest" | "oldest" | "title" | "source" | "id";
}
