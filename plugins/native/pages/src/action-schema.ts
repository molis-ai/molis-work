import { DOCUMENT_GENERATION_MODE, DOCUMENT_GENERATION_REQUIREMENTS } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionDelegationDeclaration } from "@molis-ai/molis-work-contracts/platform/actions";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { arraySchema as array, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import type { InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { PAGES_AI_COMMANDS, PAGES_AI_STYLES } from "./schema-attrs.js";
import type { PagesRecord } from "./contract.js";
import { PAGES_FOLDER_KIND, PAGES_SUBJECT_KIND } from "./store-support.js";
import { createHash } from "node:crypto";
import type { DocumentDraft, PagesStore } from "./store.js";
import { pagesErrors } from "./document.js";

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
  markdown: { ...markdownInput, description: `${markdownInput.description} Supports headings, lists, tables, quotes, links, HTTPS images and code blocks. Provide either this field or body.` } } as const;
export const createInput = object({ ...writeFields, template_id: { ...text, description: "The id of a template from pages.templates: built in, saved here, or published to this project." }, request_id: { type: "string", minLength: 1 } }, []);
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

export const files = { ...array(object({ name: text, data: text })), minItems: 1 } as const;
export type PagesImportFile = InferActionInput<typeof files>[number];
export const importInput = object({ files, selected_keys: { ...array(id), minItems: 1, uniqueItems: true },
  request_id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" }, folder_id: text }, ["files", "selected_keys", "request_id"]);
export type PagesImport = InferActionInput<typeof importInput>;
export const requestIdentity = { request_id: { type: "string", minLength: 1, maxLength: 160 }, request_hash: { type: "string", minLength: 1, maxLength: 160 } } as const;
export const importDocumentsInput = object({ ...requestIdentity, documents: { ...array(object({ title: text, body })), minItems: 1 },
  folder_id: text }, ["request_id", "request_hash", "documents"]);
export type PagesImportDocuments = InferActionInput<typeof importDocumentsInput>;

export const snapshot = object({ entry_plugin_uuid: { type: "string", pattern: UUID_PATTERN }, entry_id: id, item_id: id, revision: version, title: text, body: text, url: { type: ["string", "null"] }, source_label: text, captured_at: text, provenance: array({ type: "object" }) });
export const generateInput = {
  ...object({ ...requestIdentity, inputs: { ...array(snapshot), minItems: 1 }, title: text,
    instructions: text, mode: DOCUMENT_GENERATION_MODE }, ["request_id", "request_hash", "inputs", "title", "instructions"]),
  anyOf: DOCUMENT_GENERATION_REQUIREMENTS,
} as const;
export type PagesGenerate = InferActionInput<typeof generateInput>;

export const aiInput = object({ id, command: { enum: PAGES_AI_COMMANDS.map(command => command.id) }, text: { type: "string", minLength: 1, pattern: "\\S" },
  style: { enum: PAGES_AI_STYLES },
  target_language: { ...id, description: "For translate or translate_new only, the BCP 47 language tag the person requested. Omit to use the current reply language." } }, ["id", "command", "text"]);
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
const source = object({ title: { type: "string", minLength: 1 }, url: { type: "string" } }, ["title"]);
export const landingInput = object(landingFields);
export const quoteInput = object({ ...landingFields, source });
/** A whole object of any plugin, put in as a link that leads back to it. */
export const linkInput = object({ id, expected_version: landingFields.expected_version, anchor: position, head: position,
  object: object({ kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 }, title: { type: "string", minLength: 1 } }) });
export type PagesLink = InferActionInput<typeof linkInput>;
export type PagesQuote = InferActionInput<typeof quoteInput>;
/** Into a document the person found by name, not one open in front of them: there is no position, so it goes at the end. */
export const appendInput = object({ id, text: landingFields.text, source }, ["id", "text"]);
export type PagesLanding = (InferActionInput<typeof landingInput> & { readonly mode: "insert" | "replace" })
  | (PagesQuote & { readonly mode: "quote" })
  /** `href` is where the object is in the workbench. */
  | (Omit<PagesLink, "object"> & { readonly mode: "link"; readonly text: string; readonly href: string });

const document = { key: "document", title: "Page", title_text: { key: "pages.doc.name" }, kind: PAGES_SUBJECT_KIND, field: "id" };
const folder = { key: "folder", title: "Folder", title_text: { key: "pages.delegation.folder" }, empty_title: { key: "pages.delegation.root" }, kind: PAGES_FOLDER_KIND, field: "folder_id" };
// Pages cannot prove a nonempty Goal's current project/existence at its final write boundary yet.
const goal = { key: "goal", title: "Linked Goal", title_text: { key: "pages.delegation.goal" }, empty_title: { key: "pages.delegation.no-goal" }, kind: "goal", field: "goal_id", allowed_values: [""] };
const content = ["title", "body", "markdown", "starred"];

export const pagesDelegations = {
  create: { targets: [{ ...folder, default_value: "" }, { ...goal, default_value: "" }],
    operations: [{ key: "create", title_text: { key: "pages.delegation.create" }, title: "Create documents", fields: [...content, "template_id", "folder_id", "goal_id"], targets: ["folder", "goal"], when: "always" }], control_fields: ["request_id"] },
  update: { targets: [document, folder, goal], operations: [
    { key: "edit", title_text: { key: "pages.delegation.edit" }, title: "Edit documents", fields: content, targets: ["document"], when: content },
    { key: "move", title_text: { key: "pages.delegation.move" }, title: "Move documents", fields: ["folder_id"], targets: ["document", "folder"], when: ["folder_id"] },
    { key: "associate", title_text: { key: "pages.delegation.associate" }, title: "Link a Goal", fields: ["goal_id"], targets: ["document", "goal"], when: ["goal_id"] },
  ], control_fields: ["read_version", "edited_blocks"] },
  delete: { targets: [document], operations: [{ key: "delete", title_text: { key: "pages.delegation.delete" }, title: "Delete documents and comments", fields: [], targets: ["document"], when: "always" }], control_fields: [] },
  discard: { targets: [document], operations: [{ key: "discard", title_text: { key: "pages.delegation.discard" }, title: "Undo creation of an unchanged document without comments", fields: [], targets: ["document"], when: "always" }], control_fields: ["creation_token"] },
} satisfies Readonly<Record<string, ActionDelegationDeclaration>>;

/** What `pages.create` answers: the document, and the one-time creation token only when this call made it. */
export interface CreatedPagesDocument {
  readonly document: PagesRecord;
  /** Absent when the request had already made the document: this call made nothing, so it has nothing to take back. */
  readonly creation_token?: string;
}

/**
 * The one way `pages.create` writes a document. With a `request_id` the same request makes one document: a retry returns it as it is
 * now, and other content under the same request is refused. That is the import ledger (`page_imports`) the import dialog already
 * keeps, so a request id here shares its namespace.
 *
 * `creation_token` is the one-time ledger token `pages.discard` requires (Decision 88 / Ruling 28 D1, C-08): a retry returns the
 * document as it is now, possibly edited since, so a retry issues no token and offers no undo.
 *
 * `asked` is what the caller sent, by which a retry is known. `fields` may hold what was read for it since (a published template's words),
 * and that may be gone by the time of the retry.
 */
export function createPagesDocument(store: PagesStore, fields: DocumentDraft, requestId: string | undefined, asked: object = fields): CreatedPagesDocument {
  if (requestId === undefined) return store.createTracked(fields);
  const { folder_id, ...document } = fields;
  const request_hash = createHash("sha256").update(JSON.stringify(asked)).digest("hex");
  let creation_token: string | undefined;
  const replay = {
    changed: () => pagesErrors.unavailable("Document content changed on creation replay", { key: "pages.error.creation-changed" }),
    removed: () => pagesErrors.unavailable("Created document was deleted before replay", { key: "pages.error.creation-removed" }),
    onCreate: (made: readonly PagesRecord[]) => { creation_token = store.keepCreation(made[0]!); },
  };
  const [made] = store.importDocuments({ request_id: requestId, request_hash, ...(folder_id === undefined ? {} : { folder_id }), documents: [document], replay });
  return creation_token === undefined ? { document: made! } : { document: made!, creation_token };
}
