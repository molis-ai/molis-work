import { DOCUMENT_GENERATION_MODE, DOCUMENT_GENERATION_REQUIREMENTS } from "@molis-ai/molis-work-contracts/platform/actions";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { arraySchema as array, objectSchema as object, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { PAGES_AI_COMMANDS, PAGES_AI_STYLES } from "./ai.js";
import type { PagesRecord } from "./contract.js";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1, pattern: "\\S" } as const;
export const version = { type: "integer", minimum: 1 } as const;
export const body = object({ type: { const: "doc" }, content: array({}), room_checkpoint: { type: "string", maxLength: 160 } }, ["type"]);
export const goalId = { type: "string", maxLength: 80 } as const;
export const markdownInput = { type: "string", minLength: 1, description: "Markdown source. The converter reads up to 1,000,000 Unicode characters in one pass." } as const;
// What an agent or a workflow writes: Markdown that Pages converts, or a body in Pages' own structure (checked before saving).
const writeFields = { title: text,
  body: { ...body, description: "Native Pages document in ProseMirror JSON. Use Pages nodes such as paragraph, heading, bullet_list, ordered_list, list_item, table, table_row, table_header and table_cell. Prefer markdown for assistant and workflow input." },
  folder_id: text, starred: { type: "boolean" }, goal_id: goalId,
  markdown: { ...markdownInput, description: `${markdownInput.description} Supports headings, lists, tables, quotes and code blocks. Provide either this field or body.` } } as const;
export const createInput = object({ ...writeFields, template_id: text, request_id: { type: "string", minLength: 1, maxLength: 160 } }, []);
export type PagesCreate = InferActionInput<typeof createInput>;
export type NewDocument = Omit<PagesCreate, "request_id" | "markdown" | "body"> & Partial<Pick<PagesRecord, "body">>;
export const updateInput = object({ id, ...writeFields,
  /** The version the body was read at (roadmap item 75): blocks written elsewhere after it are merged in. Without it, a body is written whole. */
  read_version: version,
  /** The blocks the person added or changed since that read; without it, every sent block that differs from the stored one. */
  edited_blocks: { type: "array", items: { type: "string", minLength: 1, maxLength: 80 }, maxItems: 20_000 },
}, ["id"]);
export type PagesUpdate = InferActionInput<typeof updateInput>;

export const createFolderInput = object({ title: text }, []);
export type PagesCreateFolder = InferActionInput<typeof createFolderInput>;
export const updateFolderInput = object({ id, title: text }, ["id"]);
export type PagesUpdateFolder = InferActionInput<typeof updateFolderInput>;

export const PAGES_IMPORT_MAX_DOCUMENTS = 1000;
export const files = { ...array(object({ name: text, data: text })), minItems: 1, maxItems: 100 } as const;
export type PagesImportFile = InferActionInput<typeof files>[number];
export const importInput = object({ files, selected_keys: { ...array(id), minItems: 1, maxItems: PAGES_IMPORT_MAX_DOCUMENTS, uniqueItems: true },
  request_id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" }, folder_id: text }, ["files", "selected_keys", "request_id"]);
export type PagesImport = InferActionInput<typeof importInput>;
export const requestIdentity = { request_id: { type: "string", minLength: 1, maxLength: 160 }, request_hash: { type: "string", minLength: 1, maxLength: 160 } } as const;
export const importDocumentsInput = object({ ...requestIdentity, documents: { ...array(object({ title: text, body })), minItems: 1, maxItems: PAGES_IMPORT_MAX_DOCUMENTS },
  folder_id: text }, ["request_id", "request_hash", "documents"]);
export type PagesImportDocuments = InferActionInput<typeof importDocumentsInput>;

export const snapshot = object({ entry_plugin_uuid: { type: "string", pattern: UUID_PATTERN }, entry_id: id, item_id: id, revision: version, title: text, body: text, url: { type: ["string", "null"] }, source_label: text, captured_at: text, provenance: array({ type: "object" }) });
export const generateInput = {
  ...object({ ...requestIdentity, inputs: { ...array(snapshot), minItems: 1, maxItems: 20 }, title: text,
    instructions: text, mode: DOCUMENT_GENERATION_MODE }, ["request_id", "request_hash", "inputs", "title", "instructions"]),
  anyOf: DOCUMENT_GENERATION_REQUIREMENTS,
} as const;
export type PagesGenerate = InferActionInput<typeof generateInput>;

export const aiInput = object({ id, command: { enum: PAGES_AI_COMMANDS.map(command => command.id) }, text: { type: "string", minLength: 1, pattern: "\\S" },
  style: { enum: PAGES_AI_STYLES } }, ["id", "command", "text"]);
export type PagesAiRequest = Omit<InferActionInput<typeof aiInput>, "id">;

export const commentId = { type: "string", minLength: 1, maxLength: 160 } as const;
export const appendCommentInput = object({ page_id: commentId, thread_id: commentId, request_id: commentId,
  body: { type: "string", minLength: 1 }, reply_to: commentId,
  /** What a new thread is about; left out, the whole document. `excerpt`: the words the person picked, kept as the quote when the paragraph is gone by the time the comment lands. */
  anchor: object({ kind: { enum: ["document", "text"] }, mark_id: commentId, excerpt: text }, ["kind"]) }, ["page_id", "thread_id", "request_id", "body"]);
export type AppendPagesComment = InferActionInput<typeof appendCommentInput>;

const position = { type: "integer", minimum: 0 } as const;
const landingFields = { id, expected_version: { type: "integer", minimum: 1, description: "Version at the landing point. If the document has since changed, append the text at the end to preserve other edits." }, anchor: position, head: position,
  text: { type: "string", minLength: 1, description: "Plain text to insert, one paragraph per line." } } as const;
/** Only for a quote: what the text came from, written under it. */
const source = object({ title: { type: "string", minLength: 1 }, url: { type: "string", maxLength: 2000 } }, ["title"]);
export const landingInput = object(landingFields);
export const quoteInput = object({ ...landingFields, source });
export type PagesQuote = InferActionInput<typeof quoteInput>;
export type PagesLanding = (InferActionInput<typeof landingInput> & { readonly mode: "insert" | "replace" })
  | (PagesQuote & { readonly mode: "quote" });
