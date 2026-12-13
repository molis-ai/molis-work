import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;
export const sourceSchema = object({ kind: id, id, title: text }, ["kind", "id"]);
const fields = { title: text, body: text } as const;

export const listInput = object({ cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } }, []);
export type LingguangList = InferActionInput<typeof listInput>;
export const createInput = object({ ...fields, source: sourceSchema, request_id: { type: "string", minLength: 1, maxLength: 160 } }, []);
export type LingguangCreate = InferActionInput<typeof createInput>;
export const updateInput = object({ id, ...fields }, ["id"]);
export type LingguangUpdate = InferActionInput<typeof updateInput>;
export const uploadInput = object({ file_name: { type: "string", minLength: 1, maxLength: 240 }, data_base64: { type: "string", minLength: 1 } }, ["file_name", "data_base64"]);
export type MaterialUpload = InferActionInput<typeof uploadInput>;
export const sourceInput = object({ url: { type: "string", minLength: 1, maxLength: 2000 } }, ["url"]);
export type MaterialSource = InferActionInput<typeof sourceInput>;
