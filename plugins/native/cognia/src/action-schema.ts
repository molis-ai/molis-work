import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { nullableSchema as nullable, arraySchema as array, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { COGNIA_LIMITS } from "./import-file-type.js";
import { SKIP_REASON } from "./import-reasons.js";
export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1, maxLength: 500 } as const;
export const integer = { type: "integer", minimum: 0 };
export const revision = { type: "integer", minimum: 1 } as const;
export const domain = object({ id, name: text });
export const kind = { enum: ["obsidian", "llm-wiki", "markdown"] } as const;
const role = { enum: ["material", "wiki", "index", "log", "attachment"] };
export const source = object({ id, name: text, kind, locator: text, domain_id: nullable(id) });
const materialFields = { id, source_id: id, path: text, title: text, tags: array(text), aliases: array(text), domain_id: nullable(id), role, revision, hash: text, bytes: integer, updated_at: text, mime: text };
const edited = { type: "boolean" };
export const material = object({ ...materialFields, body: text, frontmatter: text, edited }, [...Object.keys(materialFields), "body", "frontmatter"]);
export const summary = object({ ...materialFields, excerpt: text, edited }, [...Object.keys(materialFields), "excerpt"]);
const reference = object({ label: id, material_id: id, revision, title: text, path: text, body: text, changed: { const: true } }, ["label", "material_id", "revision", "title", "path", "body"]);
const draftRequired = { id, title: text, domain_id: nullable(id), mode: { enum: ["synthesize", "query"] }, saved_id: nullable(id), created_at: text };
const uncited = { type: "boolean" };
export const answerFlags = { json_invalid: { const: true }, truncated: { const: true } } as const;
export const draftSummary = object({ ...draftRequired, cited: integer, uncited, ...answerFlags }, [...Object.keys(draftRequired), "cited"]);
export const draft = object({ ...draftRequired, body: text, references: array(reference), uncited, ...answerFlags }, [...Object.keys(draftRequired), "body", "references"]);
const link = object({ target: text, label: text, status: { enum: ["resolved", "missing", "ambiguous", "external", "unsafe"] }, material_id: id }, ["target", "label", "status"]);
const detailFields = { material, current_revision: nullable(revision), outgoing: array(link), incoming: array(material), references: array(reference) };
export const detail = object({ ...detailFields, ...answerFlags }, Object.keys(detailFields));
const skipReason = { enum: Object.values(SKIP_REASON) } as const;
const file = object({ path: { ...id, maxLength: 1000 }, data: text, reason: skipReason }, ["path"]);
export type ImportFile = InferActionInput<typeof file>;
export const files = { ...array(file), maxItems: 1000 } as const;
const entry = object({ path: text, status: { enum: ["new", "update", "unchanged", "kept", "skipped"] }, reason: skipReason, role, bytes: integer }, ["path", "status"]);
export const preview = object({ id, source, entries: array(entry), expires_at: integer });
export const receipt = object({ id, source_id: id, added: integer, updated: integer, unchanged: integer, kept: integer, skipped: integer, material_ids: array(id), entries: array(entry) });
const materialInput = { title: { ...text, minLength: 1, pattern: "\\S" }, body: { ...text, description: `Full material text, up to ${COGNIA_LIMITS.text_bytes} bytes in UTF-8.` }, domain_id: nullable(text) } as const;
const importFields = { kind, name: { ...text, minLength: 1 }, source_id: id, domain_id: nullable(text) } as const;
export const readInput = object({ id, revision }, ["id"]);
export const deleted = object({ deleted: { const: true } });

export const pageFields = { page_size: { type: "integer", minimum: 1 }, cursor: { type: ["string", "null"] } } as const;
const filterFields = { domain_id: text, source_id: text } as const;
export const workspaceInput = object({ ...pageFields, query: text, ...filterFields }, []);
export type Filters = InferActionInput<typeof workspaceInput>;
export const searchInput = object({ ...pageFields, query: { ...id, pattern: "\\S" }, ...filterFields }, ["query"]);

export const createMaterialInput = object(materialInput, ["title", "body"]);
export type CreateMaterialInput = InferActionInput<typeof createMaterialInput>;
export const updateMaterialInput = object({ id, ...materialInput }, ["id", "title", "body"]);
export type UpdateMaterialInput = InferActionInput<typeof updateMaterialInput>;
export const previewInput = object({ ...importFields, files, locator: text }, ["kind", "name", "files"]);
export type ImportInput = InferActionInput<typeof previewInput>;

const aiFields = { question: { ...text, minLength: 1 }, domain_id: text } as const;
export const synthesizeInput = { ...object({
  material_ids: { ...array(id), minItems: 1, maxItems: 5, uniqueItems: true },
  material_refs: { ...array(object({ id, revision })), minItems: 1, maxItems: 5, uniqueItems: true },
  question: aiFields.question,
}, []), oneOf: [{ required: ["material_ids"] }, { required: ["material_refs"] }] } as const;
export const queryInput = object(aiFields, ["question"]);
export type DraftInput = (InferActionInput<typeof synthesizeInput> & { mode: "synthesize" }) | (InferActionInput<typeof queryInput> & { mode: "query" });
