import { feedErrors } from "./contract/feed.js";
import type { FeedSourceRegistration } from "./action-schema.js";
import type { RegisterFeedSourceInput } from "./source-ports.js";

export function sourceRegistrationInput(body: FeedSourceRegistration): RegisterFeedSourceInput | null {
  if (body.kind === "research_library" && body.repository !== undefined && body.research_source !== undefined) return { kind: "research_library", repository: body.repository, research_source: body.research_source, ...(body.name !== undefined ? { name: body.name } : {}) };
  if (body.kind === "rss" && body.definition_id !== undefined) return { kind: "rss", definition_id: body.definition_id };
  if (body.kind === "web_query" && body.query !== undefined) return { kind: "web_query", query: body.query, ...(body.name !== undefined ? { name: body.name } : {}) };
  if (body.kind === "youtube_channel" && body.channel_id !== undefined) return { kind: "youtube_channel", channel_id: body.channel_id, ...(body.name !== undefined ? { name: body.name } : {}) };
  if (body.kind === "custom_rss" && body.feed_url !== undefined) return { kind: "custom_rss", feed_url: body.feed_url, ...(body.name !== undefined ? { name: body.name } : {}) };
  return null;
}

export function requireParam(value: string | undefined, message: string): string {
  if (!value) throw feedErrors.item_not_found(message);
  return value;
}
