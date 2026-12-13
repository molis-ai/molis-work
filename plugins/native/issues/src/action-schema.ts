import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ISSUE_IMAGE_LIMIT, issueImage } from "./images.js";

// What an action takes is written here once. The Kernel checks calls against these schemas; the handlers and the store read their types from them.
export const ISSUE_TYPES = ["bug", "experience", "feature"] as const;
export type IssueType = typeof ISSUE_TYPES[number];

export const text = { type: "string" } as const, id = { type: "string", minLength: 1, maxLength: 100 } as const, version = { type: "integer", minimum: 1 } as const;
export const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } as const;
export const title = { type: "string", minLength: 1, pattern: "\\S" } as const, type = { enum: ISSUE_TYPES } as const;
export const description = { type: "string" } as const;
export const images = { type: "array", maxItems: ISSUE_IMAGE_LIMIT, items: issueImage } as const;
export const cursor = { type: ["string", "null"] } as const;
/** Where the person was when they wrote it, as their page reported it (never proof of what was on screen). */
const page = object({ url: { type: ["string", "null"], maxLength: 500 }, title: { type: ["string", "null"], maxLength: 200 } });

/** The page names its draft, and the record it becomes takes that id. */
const draftId = { type: "string", pattern: UUID_PATTERN } as const;
export const draftInput = object({ draft_id: draftId, description, images, page }, ["draft_id", "description"]);
export type IssueDraft = InferActionInput<typeof draftInput>;
export const namingInput = object({ description, images, page }, ["description"]);
export type IssueNamingInput = InferActionInput<typeof namingInput>;
export const captureInput = object({ draft_id: { ...draftId, title: "录入草稿" }, title: { ...title, title: "标题" }, type: { ...type, title: "问题类型" } });
export type IssueCapture = InferActionInput<typeof captureInput>;
export const listInput = object({ type, id, page_size: { type: "integer", minimum: 1, maximum: 100 }, cursor }, []);
export type IssueList = InferActionInput<typeof listInput>;
export const createInput = object({ title, type, description, images }, ["title", "type", "description"]);
export type IssueCreate = InferActionInput<typeof createInput>;
export const updateInput = object({ id, title, type, description, images }, ["id"]);
export type IssueUpdate = InferActionInput<typeof updateInput>;
export const deleteInput = object({ id });
export type IssueDelete = InferActionInput<typeof deleteInput>;
export const discardInput = object({ id, creation_token: creationToken });
export type IssueDiscard = InferActionInput<typeof discardInput>;
