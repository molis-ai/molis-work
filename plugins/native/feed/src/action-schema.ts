import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { pageFields } from "./pagination.js";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;
export const sourceId = { type: "string", minLength: 1, maxLength: 200 } as const;

const values = { type: "object", additionalProperties: text } as const;
/** A configured source's setup declares the fields inside values. */
export const registerInput = { type: "object", oneOf: [
  object({ kind: { const: "web_query" }, query: text, name: text }, ["kind", "query"]),
  object({ kind: { const: "configured" }, integration_id: id, values, preset_id: id, name: text }, ["kind", "integration_id", "values"]),
] } as const;
export type FeedSourceRegistration = InferActionInput<typeof registerInput>;
/**
 * L5 / R8 physical upper bound for scheduled pull intervals (100 years in minutes):
 * keeps `now.getTime() + interval_minutes * 60_000` safely within JS `Date` physical range (`±8.64e15` ms)
 * and standard 4-digit ISO 8601 timestamps so oversized values fail cleanly at validation instead of throwing `RangeError`.
 */
export const MAX_FEED_INTERVAL_MINUTES = 52_560_000;
const manual = { mode: { const: "manual" } } as const;
const interval = { mode: { const: "interval" }, enabled: { type: "boolean" }, interval_minutes: { type: "integer", minimum: 1, maximum: MAX_FEED_INTERVAL_MINUTES } } as const;
export const scheduleInput = { type: "object", oneOf: [object({ source_id: sourceId, ...manual }), object({ source_id: sourceId, ...interval })] } as const;
const schedule = { oneOf: [object(manual), object(interval)] } as const;
export type ConfigureFeedSourceScheduleInput = InferActionInput<typeof schedule>;
export const addAccountInput = object({ service: { type: "string", minLength: 1 }, integration_id: { type: "string", minLength: 1 }, name: { type: "string", minLength: 1 } }, ["service", "name"]);
export type AddFeedAccountSourceInput = InferActionInput<typeof addAccountInput>;
export const updateSourceInput = object({ source_id: sourceId, name: text, description: text, scope: text, values }, ["source_id"]);
export type UpdateFeedSourceInput = Omit<InferActionInput<typeof updateSourceInput>, "source_id">;

export const reference = { type: "object", properties: { capability_id: id, provider_id: id }, required: ["capability_id", "provider_id"] } as const;
const match = { type: "object", description: "A new or enabled rule needs at least one nonblank condition in contains, source_id or source_kind.", properties: { contains: { type: "string" }, source_id: text, source_kind: text } } as const;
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
