import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { FEED_PAGE_SIZE } from "../contract/feed-page.js";
import type { FeedPage } from "./factory.js";

const byId = (attribute: string, id: string) => `[${attribute}="${CSS.escape(id)}"]`;
const parse = (html: string, selector: string) => new DOMParser().parseFromString(html, "text/html").querySelector<HTMLElement>(selector);

function replacePart(base: HTMLElement, partial: HTMLElement, selector: string) {
  const old = base.querySelector(selector), next = partial.querySelector(selector);
  if (old && next) old.replaceWith(next);
}

function assignSource(entry: HTMLElement, sourceIds: Set<string>) {
  const id = entry.dataset.feedEntrySourceId;
  entry.dataset.feedEntryTask = id && sourceIds.has(id) ? id : "other";
}

/** Compose the next document off screen. Unchanged rows and source panels come from the last owner render. */
export async function readFeedDocument(page: FeedPage, input: Record<string, string>, signal: AbortSignal,
  previous: string, subjects?: readonly ActionSubject[], more?: string): Promise<HTMLElement> {
  const workbench = page.host.mount?.surface === "workbench";
  const selector = workbench ? "[data-feed-workbench]" : "[data-source-workbench]";
  const read = async (query?: Record<string, string>) => {
    const html = await page.host.view.readDocument({ ...(query && { input: query }), signal });
    signal.throwIfAborted();
    const root = parse(html, selector);
    if (!root) throw new Error(globalThis.t.text("feed.factory.could-not-refresh-feed"));
    return root;
  };
  if (!subjects?.length && !more) return read(workbench ? input : undefined);
  const base = parse(previous, selector) ?? page.host.root.cloneNode(true) as HTMLElement;
  const list = base.querySelector("[data-feed-rows]"), reader = base.querySelector("[data-feed-stage-workspace]");
  if (more) {
    const part = await read({ ...input, part: "messages", cursor: more, page_size: String(FEED_PAGE_SIZE) });
    signal.throwIfAborted();
    const known = new Set([...base.querySelectorAll<HTMLElement>("[data-feed-task]")].map(row => row.dataset.feedTask!));
    for (const node of part.querySelectorAll("[data-feed-item-wrap]")) {
      const entry = node.querySelector<HTMLElement>("[data-feed-entry-id]")!;
      assignSource(entry, known);
      if (!list?.querySelector(byId("data-feed-entry-id", entry.dataset.feedEntryId!))) list?.append(node);
    }
    for (const node of part.querySelectorAll<HTMLElement>("[data-feed-entry-detail]")) {
      if (!reader?.querySelector(byId("data-feed-entry-detail", node.dataset.feedEntryDetail!))) reader?.append(node);
    }
    replacePart(base, part, "[data-feed-page]");
    return base;
  }

  const items = new Set(subjects!.filter(row => row.kind === "feed_item").map(row => row.id));
  const sources = new Set(subjects!.filter(row => row.kind === "source").map(row => row.id));
  if (!items.size && !sources.size) return base;
  let index: HTMLElement | undefined;
  let order: { items: string[]; sources: string[]; other_count: number } | undefined;
  if (list && reader) {
    index = await read({ ...input, part: "index" });
    signal.throwIfAborted();
    order = JSON.parse(index.querySelector<HTMLElement>("[data-feed-order]")!.dataset.feedOrder!);
    const visible = new Set(order!.items);
    for (const id of items) if (!visible.has(id)) items.delete(id);
    for (const id of visible) if (!list.querySelector(byId("data-feed-entry-id", id))) items.add(id);
    for (const id of order!.sources) if (!base.querySelector(byId("data-feed-task", id))) sources.add(id);
    // The toolbar contains the current source facets. The caller restores the person's filter values.
    replacePart(base, index, "[data-feed-stage-chrome]");
    replacePart(base, index, "[data-feed-page]");
    replacePart(base, index, '[data-feed-task="all"] em');
    replacePart(base, index, ".feed-rail-label");
    replacePart(base, index, "[data-feed-empty]");
  } else {
    items.clear();
  }
  const rows = new Map<string, HTMLElement>(), details = new Map<string, HTMLElement>();
  for (const row of base.querySelectorAll<HTMLElement>("[data-feed-entry-id]")) rows.set(row.dataset.feedEntryId!, row.closest<HTMLElement>("[data-feed-item-wrap]")!);
  for (const detail of base.querySelectorAll<HTMLElement>("[data-feed-entry-detail]")) details.set(detail.dataset.feedEntryDetail!, detail);
  if (order && items.size && items.size === order.items.length && items.size > 1) {
    const part = await read({ ...input, part: "messages" });
    signal.throwIfAborted();
    rows.clear(); details.clear();
    for (const entry of part.querySelectorAll<HTMLElement>("[data-feed-entry-id]")) rows.set(entry.dataset.feedEntryId!, entry.closest<HTMLElement>("[data-feed-item-wrap]")!);
    for (const detail of part.querySelectorAll<HTMLElement>("[data-feed-entry-detail]")) details.set(detail.dataset.feedEntryDetail!, detail);
  } else await Promise.all([...items].map(async id => {
    const part = await read({ ...input, part: "item:" + id });
    signal.throwIfAborted();
    const row = part.querySelector<HTMLElement>("[data-feed-item-wrap]"), detail = part.querySelector<HTMLElement>("[data-feed-entry-detail]");
    if (row && detail) { rows.set(id, row); details.set(id, detail); }
    else { rows.delete(id); details.delete(id); }
  }));
  signal.throwIfAborted();
  if (order && list && reader) {
    list.replaceChildren(...order.items.flatMap(id => rows.get(id) ?? []));
    const known = new Set(order.sources);
    for (const entry of list.querySelectorAll<HTMLElement>("[data-feed-entry-id]")) assignSource(entry, known);
    for (const detail of reader.querySelectorAll("[data-feed-entry-detail]")) detail.remove();
    for (const id of order.items) { const detail = details.get(id); if (detail) reader.append(detail); }
  }
  await Promise.all([...sources].map(async id => {
    const part = await read({ part: (workbench ? "source:" : "source-panel:") + id });
    signal.throwIfAborted();
    const hasPanel = !!part.querySelector("[data-real-source-id]");
    for (const [attribute, parent] of [["data-feed-task", "[data-feed-source-rail] nav"], ["data-feed-task-config", "[data-feed-task-configs]"],
      ["data-real-source-id", "[data-source-workbench]"]] as const) {
      const select = byId(attribute, id), old = base.querySelector(select), next = part.querySelector(select);
      if (!next) old?.remove();
      else if (old) old.replaceWith(next);
      else (base.matches(parent) ? base : base.querySelector(parent))?.append(next);
    }
    if (!workbench && !!base.querySelector("[data-real-source-id]") === hasPanel) {
      replacePart(base, part, "[data-source-detail-empty]");
    }
  }));
  signal.throwIfAborted();
  const nav = base.querySelector("[data-feed-source-rail] nav");
  if (order && nav && index) {
    for (const id of order.sources) { const button = nav.querySelector(byId("data-feed-task", id)); if (button) nav.append(button); }
    nav.querySelector('[data-feed-task="other"]')?.remove();
    const other = index.querySelector('[data-feed-task="other"]');
    if (order.other_count && other) { other.querySelector("em")!.textContent = String(order.other_count); nav.append(other); }
  }
  return base;
}
