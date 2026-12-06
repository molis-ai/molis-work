import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { TodoItem } from "../contract.js";
import type { TodoClientHost, TodoRequest } from "./types.js";

const uiText = globalThis.t;

/** The todos a write's answer names, so works that relate to them read them again. */
const changedItems = (payload: unknown): TodoItem[] => {
  const answer = payload as { item?: TodoItem; items?: TodoItem[] } | null;
  return (answer?.item ? [answer.item] : answer?.items ?? []).filter((item) => item && item.id);
};

/** Requests to Todo's routes. Every write that answers with todos tells `changed` about each of them. */
export function todoRequest(host: TodoClientHost, changed: (item: TodoItem) => void): TodoRequest {
  const request = pluginRequest(host, { readRefusal: true, scope: host.scope, fallback: () => uiText.text("todo.error.request") });
  return async <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal) => {
    const payload = await request<T>(method, path, body, signal);
    if (method === "POST") changedItems(payload).forEach(changed);
    return payload;
  };
}

/** These surfaces use all matches (review counts, due reminders and link choices). Follow the owner's cursor on each read. */
export async function readTodoPages<T>(request: TodoRequest, path: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    signal?.throwIfAborted();
    const url: string = cursor === null ? path : path + (path.includes("?") ? "&" : "?") + new URLSearchParams({ cursor });
    const page = await request<Page<T>>("GET", url, undefined, signal);
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}
