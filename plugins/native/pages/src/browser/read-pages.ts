import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";

export function withCursor(path: string, cursor: string | null, size?: number): string {
  const query = new URLSearchParams();
  if (cursor !== null) query.set("cursor", cursor);
  if (size !== undefined) query.set("page_size", String(size));
  return query.size ? path + "?" + query : path;
}

/** Folder counts, local search and opening a comment by its mark all need the complete collection. */
export async function readAllPages<T>(path: string, read: (path: string) => Promise<Page<T>>, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    signal?.throwIfAborted();
    const page: Page<T> = await read(withCursor(path, cursor));
    signal?.throwIfAborted();
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}
