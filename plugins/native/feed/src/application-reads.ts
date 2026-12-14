import type { FeedApplicationPorts } from "./application-ports.js";
import type { FeedItemPage } from "./contract/feed-page.js";
import { feedItemRecord } from "./application-projection.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageOf, pageSize } from "./pagination.js";
import { feedSortColumn } from "./store/items/page.js";

/** Read projections belong to Feed. Background walks retain only one stable-key page at a time. */
export class FeedReads {
  constructor(private readonly ports: FeedApplicationPorts) {}

  page(projectId: string, page: FeedItemPage) {
    return this.ports.feed.query.list(projectId, page).map(feedItemRecord);
  }

  messagePage(projectId: string, page: FeedItemPage) {
    const column = feedSortColumn[page.sort ?? "newest"];
    return pageOf(this.page(projectId, { ...page, limit: page.limit + 1 }), page.limit,
      item => JSON.stringify([item[column] ?? item.source_created_at ?? item.imported_at, item.item_id]));
  }

  *items(projectId: string, sourceId?: string) {
    let after: string | undefined;
    for (;;) {
      const page = this.page(projectId, { limit: 200, offset: 0, sort: "id", after_id: after, source_id: sourceId });
      if (!page.length) return;
      yield* page;
      after = page.at(-1)!.item_id;
    }
  }

  detail(projectId: string, itemId: string, request: PageRequest) {
    const size = pageSize(request);
    const item = feedItemRecord(this.ports.feed.query.get(projectId, itemId, { cursor: request.cursor, limit: size + 1 }));
    const page = pageOf(item.materials, size, row => row.material_id);
    return { item: { ...item, materials: [...page.items] }, next_cursor: page.next_cursor };
  }

  interruptedBodies(sourceId: string): string[] {
    const refs = new Set(this.ports.historyReads.interrupted(sourceId));
    if (refs.size) for (const page of this.history(sourceId, true)) for (const ref of page) refs.delete(ref);
    return [...refs];
  }

  *history(sourceId: string, keptOnly = false) {
    let after = "";
    for (;;) {
      const page = this.ports.historyReads.refs(sourceId, after, keptOnly);
      if (!page.length) return;
      yield page;
      after = page.at(-1)!;
    }
  }

  *projectBodyRefs() {
    let afterSourceId = "";
    let afterRef = "";
    for (;;) {
      const page = this.ports.historyReads.projectRefs(afterSourceId, afterRef);
      if (!page.length) return;
      yield page;
      const last = page.at(-1)!;
      afterSourceId = last.source_id;
      afterRef = last.ref;
    }
  }

  facets() { return this.ports.feed.query.facets(); }


  hasVersion(sourceId: string, externalId: string, hash: string) {
    return this.ports.feed.query.hasVersion(sourceId, externalId, hash);
  }
}
