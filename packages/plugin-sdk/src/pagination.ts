import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PresentationOverview, PresentationOverviewPage } from "@molis-ai/molis-work-contracts/platform/presentation";

/** Stop waiting even when a provider has not settled its current request. Remove each subscription on settlement. */
function readPage<T>(read: (request: PageRequest) => Promise<Page<T>>, request: PageRequest, signal: AbortSignal): Promise<Page<T>> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      read(request).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    } catch (error) {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    }
  });
}

/** Iterate a provider's pages in order. Release the event loop between continuations so a disconnect can be delivered. */
export async function* readPages<T>(read: (request: PageRequest) => Promise<Page<T>>, signal: AbortSignal): AsyncGenerator<Page<T>> {
  let cursor: string | null = null;
  const cursors = new Set<string>();
  do {
    signal.throwIfAborted();
    const page: Page<T> = await readPage(read, cursor === null ? {} : { cursor }, signal);
    signal.throwIfAborted();
    cursor = page.next_cursor;
    if (cursor !== null) {
      if (typeof cursor !== "string" || cursors.has(cursor)) throw new ActionError("actions.output_invalid", "next_cursor");
      cursors.add(cursor);
    }
    yield page;
    if (cursor !== null) {
      signal.throwIfAborted();
      await new Promise<void>(resolve => {
        if (typeof setImmediate === "function") setImmediate(resolve);
        else setTimeout(resolve, 0);
      });
    }
  } while (cursor !== null);
}

/** Aggregate a provider's pages only when the consumer needs the entire result. */
export async function collectPages<T>(read: (request: PageRequest) => Promise<Page<T>>, signal: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  for await (const page of readPages(read, signal)) for (const item of page.items) items.push(item);
  return items;
}

/** Read the owner’s preview in its published order. Each continuation goes through the same authority as the first read. */
export async function readPresentationOverview(read: (request: PageRequest) => Promise<PresentationOverviewPage>, signal: AbortSignal): Promise<PresentationOverview> {
  let header: PresentationOverviewPage | undefined;
  const subjects = await collectPages(async request => {
    const page = await read(request);
    header ??= page;
    return page;
  }, signal);
  const first = header!;
  return { summary: first.summary, start: first.start, ...(first.lede ? { lede: first.lede } : {}),
    ...(first.outline ? { outline: first.outline } : {}), subjects };
}
