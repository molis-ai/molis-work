import { DOCUMENT_GENERATION_MODE, DOCUMENT_GENERATION_REQUIREMENTS, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";

export const text = { type: "string" } as const;
export const ids = { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1 } } as const;

/** `seen_revision`: the entry revision the person acted on (the page sends the one it showed); without it, the revision read when the call writes. */
export const statusInput = {
  type: "object", properties: { entry_key: { type: "string", minLength: 1 }, status: { enum: ["open", "in_progress", "done", "dismissed"] }, seen_revision: { type: "integer", minimum: 1 } },
  required: ["entry_key", "status"],
} as const;
export type InboxStatusInput = InferActionInput<typeof statusInput>;

export const pagesInput = {
  type: "object", properties: { request_id: { type: "string", pattern: "^[a-zA-Z0-9:_-]{8,128}$" }, entry_keys: ids,
    title: text, instructions: text, mode: DOCUMENT_GENERATION_MODE },
  anyOf: DOCUMENT_GENERATION_REQUIREMENTS,
  required: ["request_id", "entry_keys", "title", "instructions"],
} as const;
export type InboxPagesInput = InferActionInput<typeof pagesInput>;
