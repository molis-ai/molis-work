import type { DirectoryListInput, DirectoryListSection, DirectoryTools } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedApplication } from "./application.js";
import { feedDisplayTitle } from "./helpers.js";

/** At rest each source contributes a short sample. A search or filter looks through its whole history. */
const RECENT = 5;

export function feedDirectory(feed: FeedApplication, project: string, input: DirectoryListInput) {
  const sources = new Map<string, string | undefined>(
    feed.sources.stored(project).map(source => [source.source_id, source.name || source.source_id]));
  // Like the full list, keep history from retired sources reachable without offering those sources again.
  const other = { key: "feed.ui.other-sources" };
  if (feed.reads.facets().some(row => row.count > row.ignored && !sources.has(row.source_id)))
    sources.set("other", undefined);
  const tools: DirectoryTools = {
    search: { key: "feed.ui.search-titles-sources" },
    add: { label: { key: "feed.ui.add-source" }, target: "view", id: "all", panel: "choose" },
    filters: [
      { id: "status", label: { key: "feed.ui.status" }, choices: [
        { value: "all", label: { key: "feed.ui.all" } },
        { value: "unread", label: { key: "feed.ui.unread" } },
        { value: "saved", label: { key: "feed.ui.saved" } },
      ] },
      { id: "source", label: { key: "feed.ui.source" }, choices: [
        { value: "all", label: { key: "feed.ui.all-sources" } },
        ...Array.from(sources, ([value, title]) => ({ value, label: title ? { literal: title } : other })),
      ] },
      { id: "time", label: { key: "feed.ui.time" }, choices: [
        { value: "all", label: { key: "feed.ui.any-time" } },
        { value: "day", label: { key: "feed.ui.last-24-hours" } },
        { value: "week", label: { key: "feed.ui.last-7-days" } },
        { value: "month", label: { key: "feed.ui.last-30-days" } },
      ] },
      { id: "order", label: { key: "feed.ui.sort" }, choices: [
        { value: "newest", label: { key: "feed.ui.newest-first" } },
        { value: "oldest", label: { key: "feed.ui.oldest-first" } },
      ] },
    ],
  };
  const selected = new Map(input.filters?.map(({ id, value }) => [id, value]));
  const sourceId = selected.get("source"), status = selected.get("status");
  const days = new Map([["day", 1], ["week", 7], ["month", 30]]).get(selected.get("time") ?? "");
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : undefined;
  const query = input.search?.trim(), scoped = Boolean(query || selected.size);
  const keepInUnread = status === "unread" ? input.opened : undefined;
  const sections: DirectoryListSection[] = [];
  let more = 0, room = input.limit;
  for (const [id, title] of sources) {
    if (sourceId && sourceId !== "all" && sourceId !== id) continue;
    const matchingSource = query && title?.toLocaleLowerCase().includes(query.toLocaleLowerCase());
    const { items, total } = feed.reads.directory({
      source_id: id, status: status === "saved" ? "saved" : "active",
      unread: status === "unread" ? true : undefined, since, search: matchingSource ? undefined : query,
      sort: selected.get("order") === "oldest" ? "oldest" : "newest", offset: 0,
      countMatches: scoped, keepInUnread, limit: scoped ? Math.max(1, room) : RECENT,
    });
    // An earlier source may have filled the last slot since this article was opened.
    if (!room && keepInUnread && items[0]?.item_id === keepInUnread && items[0].read_at) {
      const previous = sections.at(-1)!;
      previous.rows.pop();
      if (!previous.rows.length) sections.pop();
      room++;
      more++;
    }
    const rows = items.slice(0, room).map(item => ({
      id: item.item_id, title: feedDisplayTitle(item),
      ...(keepInUnread === item.item_id && item.read_at && { retained: true }),
    }));
    room -= rows.length;
    more += total - rows.length;
    if (rows.length) sections.push(title ? { title, rows } : { title_text: other, rows });
  }
  return { sections, more, tools };
}
