import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DatasetHost, DatasetRequest, Scope } from "./types.js";

const uiText = globalThis.t;

/** Dataset's routes carry the current project in the query and each JSON write. */
export function datasetRequest(host: DatasetHost, scope: Scope): DatasetRequest {
  return pluginRequest(host, {
    scope,
    readRefusal: true,
    project: { id: () => host.projectId(), missing: () => uiText.text("dataset.error.no-project"), includeInRequest: true },
    fallback: () => uiText.text("dataset.error.request"),
    codes: {
      "dataset.conflict": () => uiText.text("dataset.error.conflict"),
      // A table over its route's bound: refused by the import before it is written, or by the Host when a save body is too large.
      "dataset.too_large": () => uiText.text("dataset.error.too-large"),
      "actions.input_too_large": () => uiText.text("dataset.error.too-large"),
    },
  });
}

/** Follow the owner's cursor. A directory stops at its visible window, a filter or summary can request every page. */
export async function readPages<P extends Page<unknown>>(path: string, get: (path: string) => Promise<P>, options: {
  signal?: AbortSignal; cursor?: string | null; enough?: (items: readonly P["items"][number][]) => boolean;
} = {}): Promise<Omit<P, "items"> & { items: P["items"][number][] }> {
  const items: P["items"][number][] = [];
  let cursor = options.cursor ?? null, page: P;
  do {
    options.signal?.throwIfAborted();
    page = await get(cursor === null ? path : path + (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(cursor));
    options.signal?.throwIfAborted();
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null && !options.enough?.(items));
  return { ...page, items };
}
