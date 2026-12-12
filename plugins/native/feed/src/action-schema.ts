import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { pageFields } from "./pagination.js";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;
export const sourceId = { type: "string", minLength: 1, maxLength: 200 } as const;

export const registerInput = { type: "object", properties: { kind: { enum: ["research_library", "rss", "web_query", "youtube_channel", "custom_rss"] }, name: text, repository: text, research_source: text,
  definition_id: text, query: text, channel_id: text, feed_url: text }, required: ["kind"] } as const;
export type FeedSourceRegistration = InferActionInput<typeof registerInput>;
export const addAccountInput = object({ service: { type: "string", minLength: 1 }, integration_id: { type: "string", minLength: 1 }, name: { type: "string", minLength: 1 } }, ["service", "name"]);
export type AddFeedAccountSourceInput = InferActionInput<typeof addAccountInput>;
export const updateSourceInput = object({ source_id: sourceId, name: text, description: text, scope: text, feed_url: text }, ["source_id"]);
export type UpdateFeedSourceInput = Omit<InferActionInput<typeof updateSourceInput>, "source_id">;

export const reference = { type: "object", properties: { capability_id: id, provider_id: id }, required: ["capability_id", "provider_id"] } as const;
const match = { type: "object", properties: { contains: { type: "string" }, source_id: text, source_kind: text } } as const;
export type FeedOutRuleMatch = InferActionInput<typeof match>;
export const ruleFields = { name: { type: "string", minLength: 1 }, match, enabled: { type: "boolean" },
  judgment: { anyOf: [reference, { type: "null" }] }, admission: { enum: ["suggest", "inbox"] } } as const;
export const createRuleInput = object(ruleFields, ["name", "match"]);
export type FeedOutRuleWrite = InferActionInput<typeof createRuleInput>;

export const linkedContextInput = { type: "object", properties: { goal_id: { type: "string", minLength: 1 }, item_id: { type: "string", minLength: 1 } }, required: ["goal_id"] } as const;
export type LinkedContextInput = InferActionInput<typeof linkedContextInput>;
export const feedPageSchema = { type: "object", properties: { ...pageFields, filter: { type: "string" } } } as const;
export type FeedPageRequest = InferActionInput<typeof feedPageSchema>;
// Stage routes forward URL query parameters as strings. Direct action and HTTP callers use PageRequest.
export const stagePageFields = { ...pageFields, page_size: { anyOf: [pageFields.page_size, { type: "string", pattern: "^[1-9][0-9]*$" }] } } as const;
/** `runs`: the page read with one listed source's earlier runs, from that source's run cursor (see `earlierRunsInput`). */
export const stageInput = { type: "object", properties: { ...feedPageSchema.properties, ...stagePageFields, runs: { type: "string", maxLength: 2000 } } } as const;
export type StageRequest = InferActionInput<typeof stageInput>;
