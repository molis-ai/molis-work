import { pageCaller, pageCursor } from "./page-cursor.js";
import {
  ActionError, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionExecutionContext,
  type ActionHandlerBinding, type WorkflowStartItem, type WorkflowStartPosition,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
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
  return { ...(first.revision !== undefined ? { revision: first.revision } : {}), summary: first.summary, start: first.start, ...(first.lede ? { lede: first.lede } : {}),
    ...(first.outline ? { outline: first.outline } : {}), subjects };
}

/** Page a collection in the owner's key order, including after deletion of the last row. */
export function pageByKey<T>(rows: readonly T[], request: PageRequest, defaultSize: number, key: (row: T) => string, reader: string, resource: readonly unknown[]): Page<T> {
  const size = pageSize(request.page_size, defaultSize);
  const cursor = pageCursor(["text"], reader, ["collection", ...resource]);
  const after = cursor.decode(request.cursor)?.[0];
  const remaining = rows.map(row => ({ row, key: key(row) })).filter(entry => after === undefined || entry.key > after);
  remaining.sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  const page = remaining.slice(0, size);
  return { items: page.map(entry => entry.row), next_cursor: remaining.length > size ? cursor.encode(page[page.length - 1]!.key) : null };
}

/** For owners with a composed preview in memory. A database-backed reader can return the same page directly. */
export function bindPresentationOverviewHandler(definition: ActionDefinition<PageRequest, PresentationOverviewPage>, defaultSize: number,
  read: (input: PageRequest, caller: ActionExecutionContext) => PresentationOverview | Promise<PresentationOverview>,
  availability?: ActionHandlerBinding["availability"] | Pick<ActionHandlerBinding, "availability" | "owner_only">): ActionHandlerBinding {
  return bindActionHandler(definition, async (request, caller) => {
    const size = pageSize(request.page_size, defaultSize);
    const cursor = pageCursor(["text", "text"], pageCaller(caller), ["presentation.overview", definition.capability_id]);
    const position = cursor.decode(request.cursor);
    const { subjects, summary, ...header } = await read(request, caller);
    const first = position === null;
    const after = first ? -1 : subjects.findIndex(subject => subject.kind === position[0] && subject.id === position[1]);
    if (!first && after === -1) throw new ActionError("actions.conflict", "overview cursor");
    const items = subjects.slice(after + 1, after + 1 + size);
    const next_cursor = after + 1 + items.length < subjects.length ? cursor.encode(items[items.length - 1]!.kind, items[items.length - 1]!.id) : null;
    return { summary, ...(first ? header : { start: [], revision: header.revision }), items, next_cursor };
  }, typeof availability === "function" ? { availability } : availability);
}

/** The same position for in-memory and storage-backed content stations. */
export const workflowListCursor = (caller: ActionCallContext) => pageCursor(["nullableText", "text"], pageCaller(caller), ["workflow.list"]);

/** Newest dated items first, then the unique ID. The cursor remains usable after its item is removed. */
export function workflowStartPage(items: readonly WorkflowStartItem[], request: PageRequest, defaultSize: number, caller: ActionCallContext): Page<WorkflowStartItem> {
  const size = pageSize(request.page_size, defaultSize);
  const cursor = workflowListCursor(caller);
  const compare = (a: WorkflowStartPosition, b: WorkflowStartPosition) => {
    const first = a.at ?? "", second = b.at ?? "";
    if (first !== second) return first > second ? -1 : 1;
    return a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0;
  };
  const after = cursor.decode(request.cursor);
  const ordered = items.filter(item => !after || compare(item, { at: after[0], item_id: after[1] }) > 0).sort(compare);
  const page = ordered.slice(0, size), last = page.at(-1);
  return { items: page, next_cursor: last && ordered.length > size ? cursor.encode(last.at, last.item_id) : null };
}
