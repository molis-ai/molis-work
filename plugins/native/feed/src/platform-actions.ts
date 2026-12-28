import { objectOrMissing, PERSONAL_SPACE_PROJECT_ID, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import {
  bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationHeldIn, type PresentationValueItem,
} from "@molis-ai/molis-work-contracts/platform/presentation";
import { bindPresentationOverviewHandler, definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedApplication } from "./application.js";
import { FEED_PLUGIN_ID, isHandInSource } from "./constants.js";
import { sourceDeletedAt, type SourceQuery, type SourceRecord } from "./contract/sources.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { feedDisplayTitle, feedSourceKindName } from "./helpers.js";
import type { FeedOutRuleRecord, FeedSourceRecord } from "./projection.js";
import type { FeedWriter } from "./runtime-writes.js";
import type { feedPresentationRecords } from "./store/presentation.js";

// --- Presentation ---
const presentationValues = definePresentationValuesAction("feed.presentation.values", ["feed_item", "source"], "Feed 显示字段", ["feed:read"]);
const presentationOverview = definePresentationOverviewAction("feed.presentation.overview", "订阅首页概况", ["feed:read"]);
export const feedPresentationActions = [presentationValues, presentationOverview];

const PRESENTATION_FIELDS = [
  { key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" },
  { key: "origin", role: "origin" }, { key: "held_in", role: "held_in" },
] as const;
const DISPLAY_FIELDS = ["title", "status", "updated_at", "origin", "held_in"] as const;
const PRESENTATION_FORMS = { chip: { fields: ["title"] }, row: { fields: DISPLAY_FIELDS }, card: { fields: DISPLAY_FIELDS } } as const;
export const feedPresentation = {
  objects: [
    { kind: "feed_item", fields: PRESENTATION_FIELDS, forms: PRESENTATION_FORMS, status: { field: "status", map: { read: { ring: "read" }, unread: { ring: "unread" } } } },
    { kind: "source", fields: PRESENTATION_FIELDS, forms: PRESENTATION_FORMS, status: { field: "status", map: { active: { ring: "connected" }, paused: { ring: "paused" }, error: { ring: "failed", attention: "failed" }, disconnected: { ring: "disconnected" } } } },
  ],
  overview: { capability_id: presentationOverview.capability_id, note: { key: "feed.presentation.note" } },
} as const satisfies PresentationDeclaration;

const heldIn = (source: SourceRecord): PresentationHeldIn => source.project_id === PERSONAL_SPACE_PROJECT_ID ? "personal" : "project";
const gone = (subject: ActionSubject): PresentationValueItem => ({ subject, revision: "0", state: "deleted" });

export function createFeedPresentationHandlers(projectId: string, items: ReturnType<typeof feedPresentationRecords>, sources: SourceQuery) {
  return [
    bindPresentationValuesHandler(presentationValues, async input => {
      const wantsSource = input.fields.includes("held_in") || input.fields.includes("origin");
      const feedItemIds = input.subjects.filter(subject => subject.kind === "feed_item").map(subject => subject.id);
      const itemMap = feedItemIds.length ? items.items(feedItemIds) : new Map();
      const hasSourceSubject = input.subjects.some(subject => subject.kind === "source");
      const needsSources = hasSourceSubject || (wantsSource && [...itemMap.values()].some(item => Boolean(item.source_id)));
      const sourceMap = needsSources
        ? new Map(sources.list(projectId).filter(source => source.project_id === projectId && !sourceDeletedAt(source)).map(source => [source.source_id, source]))
        : undefined;
      return {
        items: input.subjects.flatMap((subject): PresentationValueItem[] => {
          if (subject.kind === "source") {
            const source = sourceMap?.get(subject.id);
            return [source ? { subject, revision: source.updated_at, state: "ok", values: { title: source.name, status: source.status, updated_at: source.updated_at, held_in: heldIn(source) } } : gone(subject)];
          }
          if (subject.kind !== "feed_item") return [];
          const item = itemMap.get(subject.id);
          if (!item) return [gone(subject)];
          const source = item.source_id && wantsSource ? sourceMap?.get(item.source_id) : undefined;
          return [{
            subject, revision: source ? `${item.revision}:${source.updated_at}` : String(item.revision), state: "ok",
            values: { title: feedDisplayTitle(item), status: item.read_at ? "read" : "unread", updated_at: item.updated_at, origin: source?.name ?? item.source_label, ...(source ? { held_in: heldIn(source) } : {}) },
          }];
        }),
      };
    }),
    bindPresentationOverviewHandler(presentationOverview, 50, async () => {
      const faults = sources.list(projectId).filter(source => source.status === "error" || source.status === "disconnected").map(source => ({ kind: "source", id: source.source_id }));
      const subjects = [...faults, ...items.recent().map(item => ({ kind: "feed_item", id: item.item_id }))];
      return { summary: { key: subjects.length ? "feed.presentation.summary" : "feed.presentation.empty" }, subjects, start: [] };
    }),
  ];
}

// --- Publication ---
function sourceSnapshot(source: FeedSourceRecord) {
  if (sourceDeletedAt(source) || isHandInSource(source.source_id)) return null;
  const { name, description, kind, definition_id, sync_kind } = source;
  const config: Record<string, unknown> = {};
  if (sync_kind === "public_source") {
    if (source.config.input) Object.assign(config, { input: source.config.input, values: source.config.values });
    for (const field of ["preset_id", "query"]) if (typeof source.config[field] === "string") config[field] = source.config[field];
  }
  return { title: name, description, kind, definition_id, sync_kind, config };
}

function ruleSnapshot({ name, match, admission }: FeedOutRuleRecord) {
  const { contains, source_kind, source_id } = match;
  return { title: name, admission, match: { ...(contains ? { contains } : {}), ...(source_kind ? { source_kind } : {}) }, links: source_id ? [{ kind: "source", id: source_id }] : [] };
}

const PUB_PERMISSIONS = { read: ["feed:read"], write: ["feed:write"] };
export const sourcePublication = definePublishedKind<NonNullable<ReturnType<typeof sourceSnapshot>>>({
  ...PUB_PERMISSIONS, kind: "source", artifact_type_id: "feed.source", title: "订阅来源", title_text: { key: "feed.source.artifact" },
});
export const rulePublication = definePublishedKind<ReturnType<typeof ruleSnapshot>>({
  ...PUB_PERMISSIONS, kind: "feed_rule", artifact_type_id: "feed.rule", title: "捕捉规则", title_text: { key: "feed.rule.artifact" },
});

export function feedPublicationHandlers(projectId: string, feed: FeedApplication, writer: FeedWriter, versions: PluginFixedVersionsClient) {
  return [
    ...sourcePublication.bind(versions, {
      snapshot: id => sourceSnapshot(feed.sources.get(projectId, id)),
      preview: ({ title, description, kind, config }) => ({ media_type: "text/plain", text: [title, description, feedSourceKindName(kind), ...Object.values(config.input ?? {}), config.query].filter(Boolean).join("\n") }),
      save: ({ title, description, kind, definition_id, sync_kind, config }, caller, id) => writer.commit(caller, () => {
        const prior = objectOrMissing(() => feed.sources.get(projectId, id));
        const now = new Date().toISOString();
        const source = prior ?? feed.sources.upsert({
          project_id: projectId, source_id: id, name: title, description, kind, definition_id, sync_kind,
          config, status: "paused", enabled: false, origin: "molis_work", schedule: { mode: "manual" }, cursor: {}, item_count: 0,
          credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
        });
        return { surface: FEED_PLUGIN_ID, id, title: source.name };
      }),
    }),
    ...rulePublication.bind(versions, {
      snapshot: id => ruleSnapshot(feed.outRules.get(projectId, id)),
      preview: ({ title, admission, match }) => ({ media_type: "text/plain", text: [title, match.contains, match.source_kind && feedSourceKindName(match.source_kind),
        uiText.text(admission === "inbox" ? "feed.ui.automatically-add-matches-inbox" : "feed.ui.suggest-manual-review")].filter(Boolean).join("\n") }),
      save: ({ title, admission, match }, caller, id) => writer.commit(caller, () => {
        const prior = objectOrMissing(() => feed.outRules.get(projectId, id));
        const rule = prior ?? feed.outRules.create(projectId, { name: title, admission, match }, id);
        return { surface: FEED_PLUGIN_ID, id, title: rule.name };
      }),
    }),
  ];
}
