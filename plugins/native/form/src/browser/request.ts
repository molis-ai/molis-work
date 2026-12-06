import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FormClientHost, FormFailure, FormRequest } from "./types.js";

const uiText = globalThis.t;

/** Requests to this project's Forms routes; `path` follows `/forms`. */
export function formRequest(host: FormClientHost): FormRequest {
  const request = pluginRequest(host, {
    project: { id: () => host.projectId(), missing: () => uiText.text("form.error.no-project"), includeInRequest: true },
    fallback: () => uiText.text("form.error.request"),
    codes: { "form.conflict": () => uiText.text("form.error.conflict") },
  });
  return async <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal) => {
    try {
      return await request<T>(method, "/forms" + path, body, signal);
    } catch (error) {
      const failure = error as UiRequestFailure & FormFailure;
      const answer = failure?.body;
      if (answer && typeof answer === "object") failure.details = (answer as { details?: unknown }).details;
      throw error;
    }
  };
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
