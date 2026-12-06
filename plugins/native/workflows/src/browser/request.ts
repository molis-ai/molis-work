import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { WorkflowsHost, WorkflowsRequest } from "./types.js";

const uiText = globalThis.t;

/** Requests to Workflows' routes in the current project (`path` follows `/workflows`). */
export function workflowsRequest(host: WorkflowsHost): WorkflowsRequest {
  const request = pluginRequest(host, { readRefusal: true, fallback: () => uiText.text("workflows.error.request") });
  return (path, body, signal) => request(body === undefined ? "GET" : "POST", "/workflows" + path, body, signal);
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
