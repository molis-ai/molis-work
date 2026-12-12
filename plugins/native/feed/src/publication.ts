import { FEED_PLUGIN_ID } from "./identity.js";
import { objectOrMissing } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedApplication } from "./application.js";
import { isHandInSource } from "./hand-in-sources.js";
import { sourceDeletedAt } from "./contract/sources.js";
import type { FeedSourceRecord, FeedOutRuleRecord } from "./projection.js";
import type { FeedWriter } from "./runtime-writes.js";

/** Only public pull settings travel. An account's scope, credentials, cursor and schedule belong to the subscriber. */
function sourceSnapshot(source: FeedSourceRecord) {
  if (sourceDeletedAt(source) || isHandInSource(source.source_id)) return null;
  const { name, description, kind, definition_id, sync_kind } = source;
  const config: Record<string, unknown> = {};
  if (sync_kind === "public_source") {
    for (const field of ["feed_url", "feed_url_input", "channel_id", "channel_input", "repository", "repository_input", "research_source", "query"]) {
      if (typeof source.config[field] === "string") config[field] = source.config[field];
    }
  }
  return { title: name, description, kind, definition_id, sync_kind, config };
}

function ruleSnapshot({ name, match, admission }: FeedOutRuleRecord) {
  const { contains, source_kind, source_id } = match;
  return { title: name, admission, match: { ...(contains ? { contains } : {}), ...(source_kind ? { source_kind } : {}) }, links: source_id ? [{ kind: "source", id: source_id }] : [] };
}

const permissions = { read: ["feed:read"], write: ["feed:write"] };
export const sourcePublication = definePublishedKind<NonNullable<ReturnType<typeof sourceSnapshot>>>({
  ...permissions, kind: "source", artifact_type_id: "feed.source", title: "订阅来源", title_text: { key: "feed.source.artifact" },
});
export const rulePublication = definePublishedKind<ReturnType<typeof ruleSnapshot>>({
  ...permissions, kind: "feed_rule", artifact_type_id: "feed.rule", title: "捕捉规则", title_text: { key: "feed.rule.artifact" },
});

export function feedPublicationHandlers(projectId: string, feed: FeedApplication, writer: FeedWriter, versions: PluginFixedVersionsClient) {
  return [
    ...sourcePublication.bind(versions, {
      snapshot: id => sourceSnapshot(feed.sources.get(projectId, id)),
      preview: ({ title, description, kind, config }) => ({ media_type: "text/plain", text: [title, description, kind,
        config.feed_url_input ?? config.feed_url, config.channel_input, config.repository_input, config.research_source, config.query].filter(Boolean).join("\n") }),
      save: ({ title, description, kind, definition_id, sync_kind, config }, caller, id) => writer.commit(caller, () => {
        const prior = objectOrMissing(() => feed.sources.get(projectId, id));
        const now = new Date().toISOString();
        const source = prior ?? feed.sources.upsert({ project_id: projectId, source_id: id, name: title, description, kind, definition_id, sync_kind,
          config, status: "paused", enabled: false, origin: "molis_work", schedule: { mode: "manual" }, cursor: {}, item_count: 0,
          credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now });
        return { surface: FEED_PLUGIN_ID, id, title: source.name };
      }),
    }),
    ...rulePublication.bind(versions, {
      snapshot: id => ruleSnapshot(feed.outRules.get(projectId, id)),
      preview: ({ title, admission, match }) => ({ media_type: "text/plain", text: [title, match.contains, match.source_kind, admission].filter(Boolean).join("\n") }),
      save: ({ title, admission, match }, caller, id) => writer.commit(caller, () => {
        const prior = objectOrMissing(() => feed.outRules.get(projectId, id));
        const rule = prior ?? feed.outRules.create(projectId, { name: title, admission, match }, id);
        return { surface: FEED_PLUGIN_ID, id, title: rule.name };
      }),
    }),
  ];
}
