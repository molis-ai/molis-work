import { feedDisplayTitle } from "./display-title.js";
import { bindPresentationOverviewHandler } from "@molis-ai/molis-work-plugin-sdk";
import { PERSONAL_SPACE_PROJECT_ID, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationHeldIn, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { sourceDeletedAt, type SourceQuery, type SourceRecord } from "./contract/sources.js";
import { feedPresentationRecords } from "./store/presentation.js";

const values = definePresentationValuesAction("feed.presentation.values", ["feed_item", "source"], "Feed 显示字段", ["feed:read"]);
const overview = definePresentationOverviewAction("feed.presentation.overview", "Feed 首页概况", ["feed:read"]);
export const feedPresentationActions = [values, overview];

const fields = [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" },
  { key: "origin", role: "origin" }, { key: "held_in", role: "held_in" }] as const;
const displayFields = ["title", "status", "updated_at", "origin", "held_in"] as const;
const forms = { chip: { fields: ["title"] }, row: { fields: displayFields }, card: { fields: displayFields } } as const;
export const feedPresentation = {
  objects: [
    { kind: "feed_item", fields, forms, status: { field: "status", map: { read: { ring: "read" }, unread: { ring: "unread" } } } },
    { kind: "source", fields, forms, status: { field: "status", map: { active: { ring: "connected" }, paused: { ring: "paused" },
      error: { ring: "failed", attention: "failed" }, disconnected: { ring: "disconnected" } } } },
  ],
  overview: { capability_id: overview.capability_id, note: { key: "feed.presentation.note" } },
} as const satisfies PresentationDeclaration;

const heldIn = (source: SourceRecord): PresentationHeldIn => source.project_id === PERSONAL_SPACE_PROJECT_ID ? "personal" : "project";
const gone = (subject: ActionSubject): PresentationValueItem => ({ subject, revision: "0", state: "deleted" });

export function createFeedPresentationHandlers(projectId: string, items: ReturnType<typeof feedPresentationRecords>, sources: SourceQuery) {
  return [
    bindPresentationValuesHandler(values, async input => {
      const wantsSource = input.fields.includes("held_in") || input.fields.includes("origin");
      const feedItemIds = input.subjects.filter(subject => subject.kind === "feed_item").map(subject => subject.id);
      const itemMap = feedItemIds.length ? items.items(feedItemIds) : new Map();
      const hasSourceSubject = input.subjects.some(subject => subject.kind === "source");
      const needsSources = hasSourceSubject || (wantsSource && [...itemMap.values()].some(item => Boolean(item.source_id)));
      const sourceMap = needsSources
        ? new Map(sources.list(projectId).filter(source => source.project_id === projectId && !sourceDeletedAt(source)).map(source => [source.source_id, source]))
        : undefined;
      return { items: input.subjects.flatMap((subject): PresentationValueItem[] => {
        if (subject.kind === "source") {
          const source = sourceMap?.get(subject.id);
          return [source ? { subject, revision: source.updated_at, state: "ok",
            values: { title: source.name, status: source.status, updated_at: source.updated_at, held_in: heldIn(source) } } : gone(subject)];
        }
        if (subject.kind !== "feed_item") return [];
        const item = itemMap.get(subject.id);
        if (!item) return [gone(subject)];
        const source = item.source_id && wantsSource ? sourceMap?.get(item.source_id) : undefined;
        return [{ subject, revision: source ? `${item.revision}:${source.updated_at}` : String(item.revision), state: "ok",
          values: { title: feedDisplayTitle(item), status: item.read_at ? "read" : "unread", updated_at: item.updated_at, origin: source?.name ?? item.source_label,
            ...(source ? { held_in: heldIn(source) } : {}) } }];
      }) };
    }),
    bindPresentationOverviewHandler(overview, 50, async () => {
      const limit = 5;
      const faults = sources.list(projectId).filter(source => source.status === "error" || source.status === "disconnected")
        .slice(0, limit).map(source => ({ kind: "source", id: source.source_id }));
      const subjects = [...faults, ...items.recent(limit - faults.length).map(item => ({ kind: "feed_item", id: item.item_id }))];
      return { summary: { key: subjects.length ? "feed.presentation.summary" : "feed.presentation.empty" }, subjects, start: [] };
    }),
  ];
}
