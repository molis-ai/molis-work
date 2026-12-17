import { ActionError } from "./action-errors.js";
import type { ActionAudience, ActionDefinition, ActionHandlerBinding } from "./actions.js";
import { bindActionHandler, inputSchemaFor } from "./action-input.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "./action-subjects.js";
import { SEARCH_OPEN_TARGET_SCHEMA, type SearchOpenTarget } from "./search-sources.js";
import { ARTIFACT_SUBJECT_KIND, artifactSubjectId, type ArtifactVersionRecord } from "../modules/artifacts.js";
import { artifactContentOf, type KeptVersionReader } from "./artifact-pins.js";

/**
 * How a plugin shows its files in the side panel (specs/archive/side-panel §3.3, D11). The plugin keeps its own store; the
 * panel lists a source's entries and previews one through these declared actions, with the person's own authority.
 * A source that declares no content action is previewed through the plugin's subject reader (`<plugin>.subject.read`).
 * A plugin turned off leaves the directory, and its files leave the panel with it.
 */
export const FILE_ENTRIES_INPUT_TYPE = "molis.files.entries.window.v1";
export const FILE_ENTRIES_OUTPUT_TYPE = "molis.files.entries.page.v1";
export const FILE_CONTENT_INPUT_TYPE = "molis.files.content.request.v1";
export const FILE_CONTENT_OUTPUT_TYPE = "molis.files.content.v1";

export interface FileSourceKind { kind: string; title: string; surface: string }
export interface FileSourceDeclaration { readonly kinds: readonly FileSourceKind[]; readonly role: "entries" | "content" }

export interface FileEntriesInput { cursor: string | null; limit: number }
export interface FileEntry {
  subject: ActionSubject;
  /** Owner's version token; it changes whenever the file's content or name changes. */
  revision: string;
  /** The name the person knows the file by. */
  title: string;
  /** Where it sits, for grouping (folders, a document's collection); empty at the top. */
  folder: string[];
  /** IANA media type; the panel previews text, Markdown, images and PDF, and names the rest. */
  media_type: string;
  size: number | null;
  updated_at: string | null;
  open: SearchOpenTarget | null;
}
export interface FileEntriesPage { entries: FileEntry[]; next_cursor: string | null; collection_revision: string; omitted?: number }

export interface FileContentInput { subject: ActionSubject }
export interface FileContent {
  subject: ActionSubject;
  revision: string;
  title: string;
  media_type: string;
  encoding: "utf8" | "base64";
  data: string;
  /** The preview is the start of a longer file. */
  truncated: boolean;
}

/** Side panel sources are for the person unless the owner widens them; a source never reaches beyond the owner's reads. */
export const FILE_SOURCE_AUDIENCES: readonly ActionAudience[] = ["user"];

const id = { type: "string", minLength: 1 };
const nullableText = { type: ["string", "null"] } as const;
const mediaType = { type: "string", minLength: 3, pattern: "^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+$" };
const open = { anyOf: [{ type: "null" }, SEARCH_OPEN_TARGET_SCHEMA] };
export const FILE_ENTRIES_INPUT_SCHEMA = { type: "object", properties: { cursor: nullableText, limit: { type: "integer", minimum: 1 } },
  required: ["cursor", "limit"] } as const;
export const FILE_ENTRY_SCHEMA = { type: "object", properties: {
  subject: ACTION_SUBJECT_SCHEMA, revision: { ...id }, title: { type: "string", minLength: 1 },
  folder: { type: "array", items: { type: "string", minLength: 1 } }, media_type: mediaType,
  size: { type: ["integer", "null"], minimum: 0 }, updated_at: nullableText, open,
}, required: ["subject", "revision", "title", "folder", "media_type", "size", "updated_at", "open"] };
export const FILE_ENTRIES_OUTPUT_SCHEMA = { type: "object", properties: { entries: { type: "array", items: FILE_ENTRY_SCHEMA },
  next_cursor: nullableText, collection_revision: { ...id }, omitted: { type: "integer", minimum: 0 } }, required: ["entries", "next_cursor", "collection_revision"] };
export const FILE_CONTENT_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] } as const;
export const FILE_CONTENT_OUTPUT_SCHEMA = { type: "object", properties: {
  subject: ACTION_SUBJECT_SCHEMA, revision: { ...id }, title: { type: "string", minLength: 1 }, media_type: mediaType,
  encoding: { enum: ["utf8", "base64"] }, data: { type: "string" }, truncated: { type: "boolean" },
}, required: ["subject", "revision", "title", "media_type", "encoding", "data", "truncated"] };

const metadata = (kinds: readonly FileSourceKind[], title: string, permissions: readonly string[], scope: "home" | "project", audiences: readonly ActionAudience[], role: FileSourceDeclaration["role"]) => ({
  title, kind: "query" as const, effect: "read" as const, scope, scheduling: "concurrent" as const, audiences: [...audiences],
  permissions: [...permissions], subject_kinds: kinds.map(entry => entry.kind), file_source: { kinds: kinds.map(entry => ({ ...entry })), role },
});

/** One declaration per source: which kinds of files it lists and where each opens. Discovery confers no authority. */
export function defineFileEntriesAction(capabilityId: string, kinds: readonly FileSourceKind[], title: string, permissions: readonly string[],
  scope: "home" | "project" = "project", audiences: readonly ActionAudience[] = FILE_SOURCE_AUDIENCES): ActionDefinition<FileEntriesInput, FileEntriesPage> {
  return { capability_id: capabilityId, operation: "query", action: { ...metadata(kinds, title, permissions, scope, audiences, "entries"),
    description: "List a page of files for the sidebar file tab without changing any file.",
    input_type: FILE_ENTRIES_INPUT_TYPE, output_type: FILE_ENTRIES_OUTPUT_TYPE, input_schema: inputSchemaFor<FileEntriesInput>()(FILE_ENTRIES_INPUT_SCHEMA), output_schema: FILE_ENTRIES_OUTPUT_SCHEMA } };
}

/** Optional: the file itself for a preview as text or bytes. */
export function defineFileContentAction(capabilityId: string, kinds: readonly FileSourceKind[], title: string, permissions: readonly string[],
  scope: "home" | "project" = "project", audiences: readonly ActionAudience[] = FILE_SOURCE_AUDIENCES): ActionDefinition<FileContentInput, FileContent> {
  return { capability_id: capabilityId, operation: "query", action: { ...metadata(kinds, title, permissions, scope, audiences, "content"),
    description: "Read one file for sidebar preview without changing it.",
    input_type: FILE_CONTENT_INPUT_TYPE, output_type: FILE_CONTENT_OUTPUT_TYPE, input_schema: inputSchemaFor<FileContentInput>()(FILE_CONTENT_INPUT_SCHEMA), output_schema: FILE_CONTENT_OUTPUT_SCHEMA } };
}

export function isFileEntriesSource(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === FILE_ENTRIES_INPUT_TYPE && action.output_type === FILE_ENTRIES_OUTPUT_TYPE;
}
export function isFileContentSource(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === FILE_CONTENT_INPUT_TYPE && action.output_type === FILE_CONTENT_OUTPUT_TYPE;
}



/** Encode the complete text or bytes the owner chose for its preview. */
export function fileContentOf(input: { subject: ActionSubject; revision: string; title: string; media_type: string; text?: string; bytes?: Uint8Array }): FileContent {
  if (input.text !== undefined) {
    return { subject: input.subject, revision: input.revision, title: input.title, media_type: input.media_type, encoding: "utf8",
      data: input.text, truncated: false };
  }
  const bytes = input.bytes ?? new Uint8Array();
  let binary = "";
  for (let index = 0; index < bytes.byteLength; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return { subject: input.subject, revision: input.revision, title: input.title, media_type: input.media_type, encoding: "base64", data: btoa(binary), truncated: false };
}

/**
 * A 成果 type's preview (specs/artifact-positioning A4): its owner turns one version into the file the 成果库 and the
 * side panel show. The Host passes the version it read; the owner only converts its own payload and reads no store.
 */
export const ARTIFACT_PREVIEW_INPUT_TYPE = "molis.artifacts.preview.request.v1";
/** The same shape as a side panel file, under its own type: a preview is not a side panel file source. */
export const ARTIFACT_PREVIEW_OUTPUT_TYPE = "molis.artifacts.preview.v1";
export interface ArtifactPreviewInput { artifact: ArtifactVersionRecord }

export function defineArtifactPreviewAction(capabilityId: string, typeTitle: string, permissions: readonly string[]): ActionDefinition<ArtifactPreviewInput, FileContent> {
  return { capability_id: capabilityId, operation: "query", action: {
    title: `Preview · ${typeTitle}`, description: "Render this version as a readable file for the artifact library, sidebar preview or a workflow starting from this version. Do not change any data.",
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "workflow"],
    permissions: [...permissions], subject_kinds: ["artifact"],
    input_type: ARTIFACT_PREVIEW_INPUT_TYPE, output_type: ARTIFACT_PREVIEW_OUTPUT_TYPE,
    input_schema: { type: "object", properties: { artifact: { type: "object" } }, required: ["artifact"] },
    output_schema: FILE_CONTENT_OUTPUT_SCHEMA } };
}

export function isArtifactPreviewAction(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === ARTIFACT_PREVIEW_INPUT_TYPE && action.output_type === ARTIFACT_PREVIEW_OUTPUT_TYPE;
}

/** The owner's half of a preview: its own payload into Markdown, CSV, text or bytes, checked to be its own type. */
export function bindArtifactPreview(definition: ActionDefinition<ArtifactPreviewInput, FileContent>, artifactTypeId: string,
  convert: (artifact: ArtifactVersionRecord, content: unknown) => { media_type: string; text?: string; bytes?: Uint8Array; title?: string },
  kept?: KeptVersionReader): ActionHandlerBinding {
  const answer = (artifact: ArtifactVersionRecord, content: { media_type: string; text?: string; bytes?: Uint8Array; title?: string }) => fileContentOf({
    subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(artifact) }, revision: String(artifact.version), title: content.title ?? artifact.title, media_type: content.media_type,
    ...(content.text !== undefined ? { text: content.text } : { bytes: content.bytes ?? new Uint8Array() }) });
  // A version the owner keeps itself is read from the owner (`kept`), which takes a moment; any other has its content in the record.
  if (kept) return bindActionHandler(definition, async input => {
    const artifact = input.artifact;
    if (artifact?.artifact_type_id !== artifactTypeId) throw new ActionError("actions.input_invalid", "Version type does not match the previewer", { text_key: "workbench.artifacts.error.preview-type" });
    return answer(artifact, convert(artifact, await artifactContentOf(artifact, kept)));
  });
  return bindActionHandler(definition, input => {
    const artifact = input.artifact;
    if (artifact?.artifact_type_id !== artifactTypeId) throw new ActionError("actions.input_invalid", "Version type does not match the previewer", { text_key: "workbench.artifacts.error.preview-type" });
    return answer(artifact, convert(artifact, artifact.payload));
  }, { execution: "sync" });
}
