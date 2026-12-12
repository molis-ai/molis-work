import { objectSchema as object, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const chain = { type: "object", properties: { stations: { type: "array", maxItems: 12 }, links: { type: "array" } }, required: ["stations"] } as const;

export const createInput = object({ title: text, chain }, []);
export const updateInput = object({ id, revision: { type: "integer", minimum: 1 }, title: text, chain }, ["id"]);
export type WorkflowUpdate = Omit<InferActionInput<typeof updateInput>, "id" | "chain">;
export const continueInput = object({ id, from: { type: "integer", minimum: 0 }, updated_at: text, title: text, body: text, retry_action: { type: "boolean" } }, ["id"]);
export type ContinueInput = InferActionInput<typeof continueInput>;
