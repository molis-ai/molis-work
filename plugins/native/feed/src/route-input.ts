import { feedErrors } from "./contract/feed.js";
import type { FeedSourceRegistration } from "./action-schema.js";
import type { RegisterFeedSourceInput } from "./source-ports.js";

export function sourceRegistrationInput(body: FeedSourceRegistration): RegisterFeedSourceInput | null {
  if (body.kind === "web_query" && body.query !== undefined) return { kind: "web_query", query: body.query, ...(body.name !== undefined ? { name: body.name } : {}) };
  if (body.kind === "configured" && body.integration_id && body.values) return { kind: "configured", integration_id: body.integration_id,
    values: body.values as Record<string, string>, preset_id: body.preset_id, name: body.name };
  return null;
}

export function requireParam(value: string | undefined, message: string): string {
  if (!value) throw feedErrors.item_not_found(message);
  return value;
}
