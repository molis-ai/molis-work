import { ARTIFACT_REFERENCE_SCHEMA, type ArtifactReference, type ArtifactVersionRecord, ARTIFACT_SUBJECT_KIND, artifactSubjectId } from "../modules/artifacts.js";
import { ActionError, platformErrorKind, actionErrorFromAvailability, retainActionAuthority } from "./action-errors-and-client.js";
import type { ActionCallContext, ActionClient, ActionDefinition, ActionExecutionContext, ActionHandlerBinding, ActionAudience, ActionReference } from "./actions.js";
import { ACTION_SUBJECT_SCHEMA, bindActionHandler, inputSchemaFor, type ActionSubject } from "./action-types-meta.js";
import { isUuid } from "./uuid.js";
import type { ArtifactFileDeclaration } from "./plugin-core-specs.js";
import { SEARCH_OPEN_TARGET_SCHEMA, type SearchOpenTarget } from "./search-workflow-types.js";
import type { PresentationStartForm } from "./plugin-role-state-specs.js";
import type { TextRef } from "./ui-surface-types.js";
import type { SurfacePlace } from "../services/contextual.js";

// ── artifact-pins.ts ──

/**
 * How a work object is pinned into the 成果库 on the spot (specs/artifact-positioning A5): the owner fixes its current
 * revision as a new version and says which one. Callers such as a Goal handing in a deliverable find the owner by the
 * object's kind through these types, never by a list of plugins.
 */
export const ARTIFACT_PIN_INPUT_TYPE = "molis.artifacts.pin.request.v1";
export const ARTIFACT_PIN_OUTPUT_TYPE = "molis.artifacts.pin.v1";
export interface ArtifactPinInput { subject_id: string }
/** `ordinal` is the version's display number. `recovered`: the contents had not changed, so the version already kept was answered instead of another. */
export interface ArtifactPinResult { artifact: ArtifactReference; ordinal: number; recovered: boolean }

const id = { type: "string", minLength: 1 } as const;
export const ARTIFACT_PIN_INPUT_SCHEMA = { type: "object", properties: { subject_id: id }, required: ["subject_id"] } as const;
export const ARTIFACT_PIN_OUTPUT_SCHEMA = { type: "object", properties: {
  artifact: ARTIFACT_REFERENCE_SCHEMA,
  ordinal: { type: "integer", minimum: 1 },
  recovered: { type: "boolean" } }, required: ["artifact", "ordinal", "recovered"] };

export function defineArtifactPinAction(capabilityId: string, subjectKind: string, typeTitle: string, permissions: readonly string[]): ActionDefinition<ArtifactPinInput, ArtifactPinResult> {
  return { capability_id: capabilityId, operation: "command", action: {
    title: `Pin current version · ${typeTitle}`, description: "Pin the current contents and return the fixed version. If the owner reuses an unchanged version, its identifier stays the same. The original remains editable. Later edits cannot change this version.",
    kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent", "workflow", "mcp"], permissions: [...permissions], subject_kinds: [subjectKind],
    input_subject: { id: "subject_id" }, input_type: ARTIFACT_PIN_INPUT_TYPE, output_type: ARTIFACT_PIN_OUTPUT_TYPE, input_schema: inputSchemaFor<ArtifactPinInput>()(ARTIFACT_PIN_INPUT_SCHEMA), output_schema: ARTIFACT_PIN_OUTPUT_SCHEMA } };
}

export function isArtifactPinAction(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === ARTIFACT_PIN_INPUT_TYPE && action.output_type === ARTIFACT_PIN_OUTPUT_TYPE;
}

/** The kinds of work object the caller can pin right now: one owner each. */
export async function pinnableSubjectKinds(client: ActionClient, caller: ActionCallContext): Promise<string[]> {
  const kinds = (await client.discover(caller)).filter(view => isArtifactPinAction(view.action) && view.availability.available).flatMap(view => view.action.subject_kinds);
  return [...new Set(kinds)].filter(kind => kinds.indexOf(kind) === kinds.lastIndexOf(kind));
}

/** Pins one object through its owner, with the original caller's authority. Discovery confers no authority. */
export async function pinActionSubject(client: ActionClient, caller: ActionExecutionContext, subject: ActionSubject): Promise<ArtifactPinResult> {
  await caller.beforeEffect();
  const matches = (await client.discover(caller)).filter(view => isArtifactPinAction(view.action) && view.action.subject_kinds.includes(subject.kind));
  await caller.beforeEffect();
  const available = matches.filter(view => view.availability.available);
  if (available.length > 1) throw new ActionError("actions.subject_ambiguous", "Multiple plugins can pin the subject", { text_key: "workbench.artifacts.error.pin-ambiguous" });
  const selected = available[0];
  if (!selected) {
    const state = matches[0]?.availability;
    if (state && !state.available) throw actionErrorFromAvailability(state);
    throw new ActionError("actions.subject_unavailable", "No plugin can pin this subject", { text_key: "workbench.artifacts.error.pin-unavailable" });
  }
  const owner = { capability_id: selected.capability_id, provider_id: selected.provider.provider_id };
  return await client.invoke(retainActionAuthority(caller, owner, caller.beforeEffect), owner, { subject_id: subject.id }) as ArtifactPinResult;
}

/**
 * Whether a pinned version still matches its work object (A4b, 「原文已改」): the owner compares the version's content with
 * the object as it is now. Revisions alone cannot tell: owners bump them for renames, stars and the pin itself.
 */
export const ARTIFACT_COMPARE_INPUT_TYPE = "molis.artifacts.compare.request.v1";
export const ARTIFACT_COMPARE_OUTPUT_TYPE = "molis.artifacts.compare.v1";
/** `moved`: the object still exists in this Home, in another place than the project holding the version; `missing`: it is gone. */
export type ArtifactCompareState = "same" | "changed" | "moved" | "missing";
export interface ArtifactCompareInput { artifact: ArtifactVersionRecord }
export interface ArtifactCompareResult { state: ArtifactCompareState }

export function defineArtifactCompareAction(capabilityId: string, typeTitle: string, permissions: readonly string[]): ActionDefinition<ArtifactCompareInput, ArtifactCompareResult> {
  return { capability_id: capabilityId, operation: "query", action: {
    title: `Compare with original · ${typeTitle}`, description: "Compare the pinned version with the current source contents without modifying data.",
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: [...permissions], subject_kinds: [],
    input_type: ARTIFACT_COMPARE_INPUT_TYPE, output_type: ARTIFACT_COMPARE_OUTPUT_TYPE,
    input_schema: { type: "object", properties: { artifact: { type: "object" } }, required: ["artifact"] },
    output_schema: { type: "object", properties: { state: { enum: ["same", "changed", "moved", "missing"] } }, required: ["state"] } } };
}

export function isArtifactCompareAction(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === ARTIFACT_COMPARE_INPUT_TYPE && action.output_type === ARTIFACT_COMPARE_OUTPUT_TYPE;
}

/**
 * Reads a version whose record carries no content (batch 111): the owner's own fixed version by UUID, e.g.
 * `uuid => services.fixedVersions.readJson(uuid, artifactTypeId)`, and a body the 成果库 keeps as bytes (a version restored from a work-assets
 * bundle), which the owner reads through `services.artifacts.content`. The 成果库 only indexes such a version, so its record has no content.
 */
export type KeptVersionReader = (versionUuid: string) => Promise<unknown>;

export function isFixedArtifact(artifact: Pick<ArtifactVersionRecord, "content_kind" | "content_ref" | "version_uuid">): boolean {
  return artifact.content_kind === "reference" && artifact.content_ref === artifact.version_uuid && isUuid(artifact.version_uuid);
}

/**
 * A version's content: what its record carries, or, for a record that carries none (a version the owner keeps itself, or a body the 成果库 keeps
 * as bytes), the owner's read of it.
 */
export async function artifactContentOf(artifact: Pick<ArtifactVersionRecord, "content_kind" | "content_ref" | "version_uuid" | "payload">, kept?: KeptVersionReader): Promise<unknown> {
  if (isFixedArtifact(artifact) || artifact.content_kind === "reference" && artifact.payload === null) {
    if (!kept) throw new ActionError("actions.unavailable", "Pinned version is unavailable from its owner", { text_key: "workbench.artifacts.error.owner-unavailable" });
    return kept(artifact.version_uuid);
  }
  return artifact.payload;
}

/**
 * The owner's half: the work object a version was pinned from (origin `pinned`, this owner's type), read as it is now and
 * compared with the version's content. `current` reads it in the project holding the version and answers null when it is
 * not there; `elsewhere` then says whether the owner still has it outside that project (it was moved: only a delete is
 * "missing").
 */
export function bindArtifactCompare(definition: ActionDefinition<ArtifactCompareInput, ArtifactCompareResult>, artifactTypeId: string,
  current: (objectId: string, caller: ActionExecutionContext) => unknown | null, same: (payload: unknown, object: unknown) => boolean,
  elsewhere?: (objectId: string, caller: ActionCallContext) => boolean, kept?: KeptVersionReader): ActionHandlerBinding {
  if (kept) return bindActionHandler(definition, async (input, caller) => {
    const artifact = input.artifact;
    const objectId = artifact?.origin?.kind === "pinned" ? artifact.origin.subject?.id : undefined;
    if (artifact?.artifact_type_id !== artifactTypeId || typeof objectId !== "string" || objectId.length === 0) {
      throw new ActionError("actions.input_invalid", "Version was not pinned by this plugin", { text_key: "workbench.plugin-runtime.error.own-version" });
    }
    const object = await current(objectId, caller);
    if (object == null) return { state: elsewhere?.(objectId, caller) ? "moved" : "missing" } satisfies ArtifactCompareResult;
    return { state: same(await artifactContentOf(artifact, kept), object) ? "same" : "changed" } satisfies ArtifactCompareResult;
  });
  return bindActionHandler(definition, (input, caller) => {
    const artifact = input.artifact;
    const objectId = artifact?.origin?.kind === "pinned" ? artifact.origin.subject?.id : undefined;
    if (artifact?.artifact_type_id !== artifactTypeId || typeof objectId !== "string" || objectId.length === 0) {
      throw new ActionError("actions.input_invalid", "Version was not pinned by this plugin", { text_key: "workbench.plugin-runtime.error.own-version" });
    }
    const object = current(objectId, caller);
    if (object == null) return { state: elsewhere?.(objectId, caller) ? "moved" : "missing" } satisfies ArtifactCompareResult;
    return { state: same(artifact.payload, object) ? "same" : "changed" } satisfies ArtifactCompareResult;
  }, { execution: "sync" });
}

/**
 * The content fields of a pinned payload equal the object's. Both sides go through the JSON round trip the version went
 * through and are compared with sorted keys: the 成果库 stores payloads canonically, owners keep their own key order.
 */
export function sameArtifactFields(payload: unknown, object: unknown, fields: readonly string[]): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])])) : value;
  const pick = (value: unknown) => JSON.stringify(canonical(fields.map(field => value && typeof value === "object" ? (value as Record<string, unknown>)[field] ?? null : null)));
  return pick(JSON.parse(JSON.stringify(payload ?? null))) === pick(JSON.parse(JSON.stringify(object ?? null)));
}

/** An owner's read of one of its objects for a comparison: null when it is gone (a failure of kind `not_found`, read by its kind, never its code's words), other failures stand. */
export function objectOrMissing<T>(read: () => T): T | null {
  try { return read(); } catch (error) {
    if (error instanceof ActionError && (error.kind ?? platformErrorKind(error.code)) === "not_found") return null;
    throw error;
  }
}

/**
 * 「从这一版继续」 (A4b): a plugin starts a new work object of its own from a version in the 成果库 and says where it opens.
 * The version itself never changes. A plugin declares it on the types it can continue from, its own or another's
 * (Pages continues from imported text files).
 */
export const ARTIFACT_CONTINUE_INPUT_TYPE = "molis.artifacts.continue.request.v1";
export const ARTIFACT_CONTINUE_OUTPUT_TYPE = "molis.artifacts.continue.v1";
/** `request_id`: the same request asked again answers the object the first one made. */
export interface ArtifactContinueInput { artifact: ArtifactVersionRecord; request_id?: string }
export interface ArtifactContinueResult { open: { surface: string; id: string; title: string } }

/**
 * What a continue action starts from (contract-design §2.3): the 成果 types it continues, the files it reads when one is an imported file,
 * and the kind of object it makes. It becomes the action's intake, which the 成果库 reads to list who can continue from a version.
 */
export interface ArtifactContinueFrom {
  readonly item_kind: string;
  readonly artifact_types: readonly { readonly artifact_type_id: string; readonly schema_version: number }[];
  readonly file?: ArtifactFileDeclaration;
}

export function defineArtifactContinueAction(capabilityId: string, objectTitle: string, permissions: readonly string[], from: ArtifactContinueFrom): ActionDefinition<ArtifactContinueInput, ArtifactContinueResult> {
  return { capability_id: capabilityId, operation: "command", action: {
    title: `Create from this version · ${objectTitle}`, description: "Create a new editable object from this saved version. Leave the version unchanged.",
    kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [...permissions], subject_kinds: [],
    intake: { intake_id: `artifact.${capabilityId}`, item_kind: from.item_kind, title: objectTitle, verb: "Continue from this version", verb_text: { key: "common.intake.continue" }, describe: `Create a new ${objectTitle} from a saved version in the artifact library to keep editing`,
      accepts: [{ kind: "artifact", artifact_types: from.artifact_types.map(type => ({ ...type })), ...(from.file ? { file: { ...from.file, extensions: [...from.file.extensions] } } : {}) }], examples: [] },
    input_type: ARTIFACT_CONTINUE_INPUT_TYPE, output_type: ARTIFACT_CONTINUE_OUTPUT_TYPE,
    input_schema: { type: "object", properties: { artifact: { type: "object" }, request_id: id }, required: ["artifact"] },
    output_schema: { type: "object", properties: { open: { type: "object", properties: { surface: id, id, title: { type: "string" } }, required: ["surface", "id", "title"] } },
      required: ["open"] } } };
}

export function isArtifactContinueAction(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === ARTIFACT_CONTINUE_INPUT_TYPE && action.output_type === ARTIFACT_CONTINUE_OUTPUT_TYPE;
}

/** The plugin's half: a new object from the version, for the types it declared; a version it cannot read is refused. */
export function bindArtifactContinue(definition: ActionDefinition<ArtifactContinueInput, ArtifactContinueResult>, artifactTypeIds: readonly string[],
  start: (artifact: ArtifactVersionRecord, caller: ActionExecutionContext, content: unknown, requestId?: string) => ArtifactContinueResult["open"] | Promise<ArtifactContinueResult["open"]>,
  kept?: KeptVersionReader): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => {
    const artifact = input.artifact;
    if (!artifact || !artifactTypeIds.includes(artifact.artifact_type_id) || artifact.availability !== "available") throw new ActionError("actions.input_invalid", "Cannot continue from this artifact version", { text_key: "workbench.artifacts.error.continue-unavailable" });
    return { open: await start(artifact, caller, await artifactContentOf(artifact, kept), input.request_id) } satisfies ArtifactContinueResult;
  });
}

/**
 * 「被谁引用」 beyond Goals (artifact-positioning 五.1): a plugin whose objects can point at a version in the 成果库 (a Pages
 * document linking to it) says which of its objects do. The 成果库 asks every plugin that declares it; none is named.
 */
export const ARTIFACT_REFERRERS_INPUT_TYPE = "molis.artifacts.referrers.request.v1";
export const ARTIFACT_REFERRERS_OUTPUT_TYPE = "molis.artifacts.referrers.v1";
export interface ArtifactReferrersInput { reference: ArtifactReference }
export interface ArtifactReferrer { subject: { kind: string; id: string }; title: string; open: { surface: string; id: string } }
export interface ArtifactReferrersResult { referrers: ArtifactReferrer[] }

export function defineArtifactReferrersAction(capabilityId: string, objectTitle: string, permissions: readonly string[]): ActionDefinition<ArtifactReferrersInput, ArtifactReferrersResult> {
  return { capability_id: capabilityId, operation: "query", action: {
    title: `List references to this version · ${objectTitle}`, description: "List the objects linked to this exact artifact version without changing them.",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent"], permissions: [...permissions], subject_kinds: [],
    input_type: ARTIFACT_REFERRERS_INPUT_TYPE, output_type: ARTIFACT_REFERRERS_OUTPUT_TYPE,
    input_schema: inputSchemaFor<ArtifactReferrersInput>()({ type: "object", properties: { reference: ARTIFACT_REFERENCE_SCHEMA }, required: ["reference"] }),
    output_schema: { type: "object", properties: { referrers: { type: "array", items: { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, title: { type: "string" },
      open: { type: "object", properties: { surface: id, id }, required: ["surface", "id"] } }, required: ["subject", "title", "open"] } } },
      required: ["referrers"] } } };
}

export function isArtifactReferrersAction(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === ARTIFACT_REFERRERS_INPUT_TYPE && action.output_type === ARTIFACT_REFERRERS_OUTPUT_TYPE;
}

/**
 * 「被谁引用」 for the links a plugin declares (`artifacts.links`, BL-646): the 成果库 finds the edges itself and asks the plugin
 * that declared their kind what its objects are called and where they open. An id the plugin cannot name (gone, or not for the
 * caller) is left out of the answer, and the 成果库 shows the id. It is asked as the caller of `artifacts.links`, so it reaches the
 * same audiences that action does; at most 200 ids per call, the 成果库 asks in batches.
 */
export const ARTIFACT_LINK_SUBJECTS_INPUT_TYPE = "molis.artifacts.link_subjects.request.v1";
export const ARTIFACT_LINK_SUBJECTS_OUTPUT_TYPE = "molis.artifacts.link_subjects.v1";
export interface ArtifactLinkSubjectsInput { ids: string[] }
export interface ArtifactLinkSubject { id: string; title: string; open: { surface: string; id: string } }
export interface ArtifactLinkSubjectsResult { objects: ArtifactLinkSubject[] }

export function defineArtifactLinkSubjectsAction(capabilityId: string, objectTitle: string, permissions: readonly string[]): ActionDefinition<ArtifactLinkSubjectsInput, ArtifactLinkSubjectsResult> {
  return { capability_id: capabilityId, operation: "query", action: {
    title: `Read linked objects · ${objectTitle}`, description: "Read names and opening locations for objects linked to artifact versions by ID. Omit unreadable objects. No data changes.",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "workflow", "mcp"], permissions: [...permissions], subject_kinds: [],
    input_type: ARTIFACT_LINK_SUBJECTS_INPUT_TYPE, output_type: ARTIFACT_LINK_SUBJECTS_OUTPUT_TYPE,
    input_schema: inputSchemaFor<ArtifactLinkSubjectsInput>()({ type: "object", properties: { ids: { type: "array", items: id, minItems: 1 } }, required: ["ids"] }),
    output_schema: { type: "object", properties: { objects: { type: "array", items: { type: "object", properties: { id, title: { type: "string" },
      open: { type: "object", properties: { surface: id, id }, required: ["surface", "id"] } }, required: ["id", "title", "open"] } } },
      required: ["objects"] } } };
}

export function isArtifactLinkSubjectsAction(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === ARTIFACT_LINK_SUBJECTS_INPUT_TYPE && action.output_type === ARTIFACT_LINK_SUBJECTS_OUTPUT_TYPE;
}

/** The version a link points at: as the 成果库 gives it out (`…/artifacts/versions/<uuid>`, with or without a project), or by reference (`objectLink`). */
export function linkedArtifactVersion(href: string): ArtifactReference | null {
  let url: URL;
  try { url = new URL(href, "http://molis.invalid"); } catch { return null; }
  const id = url.searchParams.get("openObject") === ARTIFACT_SUBJECT_KIND ? url.searchParams.get("openItem") : /(?:^|\/)artifacts\/versions\/([0-9a-f-]{36})\/?$/u.exec(url.pathname)?.[1];
  return isUuid(id) ? { version_uuid: id } : null;
}

/** Whether a structured document (any JSON of nodes, marks and attributes) links to one version anywhere in it. */
export function linksToArtifactVersion(value: unknown, reference: ArtifactReference): boolean {
  if (Array.isArray(value)) return value.some(item => linksToArtifactVersion(item, reference));
  if (!value || typeof value !== "object") return false;
  for (const [key, item] of Object.entries(value)) {
    if ((key === "href" || key === "url") && typeof item === "string") {
      const linked = linkedArtifactVersion(item);
      if (linked && linked.version_uuid === reference.version_uuid) return true;
    } else if (linksToArtifactVersion(item, reference)) return true;
  }
  return false;
}

// ── file-sources.ts ──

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
  /** The owner can deliver individual pages to the reader. */
  paged?: true;
  /** Where it sits, for grouping (folders, a document's collection); empty at the top. */
  folder: string[];
  /** IANA media type; the panel previews text, Markdown, images and PDF, and names the rest. */
  media_type: string;
  size: number | null;
  updated_at: string | null;
  open: SearchOpenTarget | null;
}
export interface FileEntriesPage { entries: FileEntry[]; next_cursor: string | null; collection_revision: string; omitted?: number }

export interface FileContentInput {
  subject: ActionSubject;
  /** Only what the file is: its title, its type and whether it is sensitive, with `data` empty. An owner answers this for a folder, and for a file it holds no copy of. */
  name_only?: true;
  /** The person is reading a specific page. Owners without a pager return the ordinary file. */
  preview_page?: number;
}
export interface FileContent {
  subject: ActionSubject;
  revision: string;
  title: string;
  media_type: string;
  encoding: "utf8" | "base64";
  data: string;
  /** When present, data holds just this page's plain text, never the bytes of the original file. */
  page?: { number: number; total: number; preview?: { mime: "image/jpeg" | "image/png"; base64: string } };
  /** The preview is the start of a longer file. */
  truncated: boolean;
  /** Whether its owner keeps it from plugins and AI (C-03): shown to the person, never handed on. A file whose owner does not say is not handed on either. */
  sensitive?: boolean;
}

/** Side panel sources are for the person unless the owner widens them; a source never reaches beyond the owner's reads. */
export const FILE_SOURCE_AUDIENCES: readonly ActionAudience[] = ["user"];

const fileSourceId = { type: "string", minLength: 1 };
const nullableText = { type: ["string", "null"] } as const;
const mediaType = { type: "string", minLength: 3, pattern: "^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+$" };
const open = { anyOf: [{ type: "null" }, SEARCH_OPEN_TARGET_SCHEMA] };
export const FILE_ENTRIES_INPUT_SCHEMA = { type: "object", properties: { cursor: nullableText, limit: { type: "integer", minimum: 1 } },
  required: ["cursor", "limit"] } as const;
export const FILE_ENTRY_SCHEMA = { type: "object", properties: {
  paged: { const: true },
  subject: ACTION_SUBJECT_SCHEMA, revision: { ...fileSourceId }, title: { type: "string", minLength: 1 },
  folder: { type: "array", items: { type: "string", minLength: 1 } }, media_type: mediaType,
  size: { type: ["integer", "null"], minimum: 0 }, updated_at: nullableText, open,
}, required: ["subject", "revision", "title", "folder", "media_type", "size", "updated_at", "open"] };
export const FILE_ENTRIES_OUTPUT_SCHEMA = { type: "object", properties: { entries: { type: "array", items: FILE_ENTRY_SCHEMA },
  next_cursor: nullableText, collection_revision: { ...fileSourceId }, omitted: { type: "integer", minimum: 0 } }, required: ["entries", "next_cursor", "collection_revision"] };
export const FILE_CONTENT_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, name_only: { const: true }, preview_page: { type: "integer", minimum: 1 } }, required: ["subject"] } as const;
export const FILE_CONTENT_OUTPUT_SCHEMA = { type: "object", properties: {
  page: { type: "object", required: ["number", "total"], properties: {
    number: { type: "integer", minimum: 1 }, total: { type: "integer", minimum: 1 },
    preview: { type: "object", required: ["mime", "base64"], properties: { mime: { enum: ["image/jpeg", "image/png"] }, base64: { type: "string" } } },
  } },
  subject: ACTION_SUBJECT_SCHEMA, revision: { ...fileSourceId }, title: { type: "string", minLength: 1 }, media_type: mediaType,
  encoding: { enum: ["utf8", "base64"] }, data: { type: "string" }, truncated: { type: "boolean" }, sensitive: { type: "boolean" },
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

// ── intake-start.ts ──

/**
 * Where a person can start one from nothing (contract-design §2.4): the home's and the overview's starting points read this. `open`, when
 * given, opens a form on this plugin's own stage instead of calling the action at once.
 */
export interface IntakeStart {
  readonly title: string;
  readonly title_text?: TextRef;
  readonly hint: string;
  readonly hint_text?: TextRef;
  /** An icon from the Host's catalog; omitted, the view's own. */
  readonly icon?: string;
  readonly open?: PresentationStartForm;
}

// ── item-intake.ts ──

/**
 * Putting what the person has in hand somewhere (specs/context-program §3.3–§3.4, quick-create §4). Two declarations on a
 * provider's own write action, so a capability is still registered once and an undo is still the action's own `undo`:
 *
 * - `intake`: this action creates an Item. The workbench derives a candidate `intake.<provider>.<intake_id>` for what is in
 *   hand and a “✦ 一句话新建” entry for the plugin's page; nobody keeps a list of destinations.
 * - `attach`: this action puts material into an Item that already exists, at a position in it. The candidate is
 *   `attach.<provider>.<attach_id>`; when the open object on the left is of the declared kind, the landing is the target.
 *
 * Both are claims by the provider's own Manifest, checked when it registers (plugin SDK) and read by the kernel; they
 * grant nothing. The action still needs the person's authority to run.
 */

/** Where in the landing object an `attach` can put things; omitted, the landing is the object itself (a Goal, a session). */
export const ITEM_ATTACH_POSITIONS = ["cursor", "selection", "end"] as const;
export type ItemAttachPosition = (typeof ITEM_ATTACH_POSITIONS)[number];

interface DestinationDeclaration {
  /** The destination's name: 「待办」「灵光」. */
  readonly title: string;
  /** The button's words: 「记成待办」. */
  readonly verb: string;
  /** The language key of `verb`, the button a person reads; `verb` stays the original. */
  readonly verb_text?: TextRef;
  /** One sentence a judgment reads to tell this destination from the others: what it holds, what it does not. */
  readonly describe: string;
  /** The top-level field of this action's input that receives the selected text, when there is one. */
  readonly material_field?: string;
  /**
   * A fragment-offers query of the same provider (`defineFragmentOffersAction`) whose offer named like this declaration's id
   * computes this action's whole input from the selected text and its source, without a model. Today's “记成待办” offers
   * become the `prepare` of the matching `intake`.
   */
  readonly prepare?: Pick<ActionReference, "capability_id">;
  /** Narrows where the person must be holding something for this to be offered; omitted, anywhere. */
  readonly places?: readonly SurfacePlace[];
}

/**
 * One thing to have before the Item is made (119-2): 「截止日期」「放进哪张表」. The platform lists them in declared order wherever
 * it drafts this entry, marks the ones it could not fill and never asks back; a guide for a whole task (118-4) reads the same list.
 *
 * Everything else such a guide needs is already the action's own: the field's schema checks what is entered, a field the schema
 * requires must be there, the action that declares the intake is what adopts it, and its `result_subject` and `result_view` say
 * where the finished Item is.
 */
export interface IntakeNeed {
  /** The top-level field of this action's input that holds it. */
  readonly field: string;
  /** What it is, as a person says it. */
  readonly title: string;
  readonly title_text?: TextRef;
  /** What leaving it out means: 「空着就是没有期限」. Every field the schema does not require says so. */
  readonly blank?: string;
  readonly blank_text?: TextRef;
  /** It depends on another object of this kind: the field takes that object's id, and the person picks the object. */
  readonly item_kind?: string;
}

/** This action creates an Item from what a person has in hand, or from nothing (`accepts: []`). */
export interface PersonIntake extends DestinationDeclaration {
  /** Stable and unique among this provider's intakes; lowercase letters, digits, `_`, `.` and `-`, at most 50. */
  readonly intake_id: string;
  /** The language key of `title`, where a list shows it to a person (「从目标新建…」); `title` stays the original. */
  readonly title_text?: TextRef;
  /** The kind of the Item it creates, as its owner names its objects. */
  readonly item_kind: string;
  /** One to three sentences a person might say, for the model that drafts it (never shown on a page); may be empty only with `accepts: []`. */
  readonly examples: readonly string[];
  /** `proposes`: it only files a proposal that its owner confirms elsewhere (Goals); the person always sees a card first. */
  readonly effect?: "creates" | "proposes";
  /** One passage can become several Items; the person sees them together and can drop single ones. */
  readonly multiple?: boolean;
  /** What to have ready first, in the order a person would gather it (119-2). */
  readonly needs?: readonly IntakeNeed[];
  /** What it takes; omitted, the selected text (contract-design §2.1); `[]` makes a blank one. */
  readonly accepts?: readonly PersonMaterial[];
  /** A starting point for making one from nothing (§2.4). */
  readonly start?: IntakeStart;
}

/**
 * This action takes what the platform delivers (contract-design §2.1): a workflow's hand-in, a notification, onboarding's materials.
 * No person picks it from a bar, so it has no words of its own; the platform shows the plugin's name when it asks who takes it. Its
 * input and output are the platform's shape for that material, exactly.
 */
export interface DeliveredIntake {
  readonly intake_id: string;
  readonly item_kind: string;
  readonly accepts: readonly [DeliveredMaterial];
}

export type ActionIntake = PersonIntake | DeliveredIntake;

/**
 * What a person hands over: the selected text, a file, or a 成果 version (「从这一版继续」).
 *
 * `file` (119-3): dropped on the desktop's edge wheel, one Item for each. Its `prepare`, a query like the entry's own (or that one),
 * computes the whole input from the file (`FragmentOffersInput.fragment.file`). It is named here because reading a file can need a
 * permission that reading a passage does not. The Item is made at once, so the action needs an `undo`.
 *
 * With `name_only` the entry works from what the file is called: nothing is read, so a file of any size and a folder can be handed over.
 */
export type PersonMaterial =
  | { readonly kind: "text" }
  | { readonly kind: "file"; /** What letting go here does, in a few words: 「建一条待办，标题用文件名」. */ readonly hint: string; readonly hint_text?: TextRef;
      readonly prepare: Pick<ActionReference, "capability_id">; readonly name_only?: true }
  | { readonly kind: "artifact"; readonly artifact_types: readonly { readonly artifact_type_id: string; readonly schema_version: number }[]; readonly file?: ArtifactFileDeclaration };

/**
 * What the platform delivers. `handoff`: a workflow's content (a station's `receive`);
 * `code_root`, `documents`, `drafts`: onboarding's (§2.5); `documents` also takes a project's automation report. `drafts` names its `get` and `keep` actions of the same Manifest.
 */
export type DeliveredMaterial =
  | { readonly kind: "handoff" } | { readonly kind: "code_root" } | { readonly kind: "documents" }
  | { readonly kind: "drafts"; readonly get: Pick<ActionReference, "capability_id">; readonly keep: Pick<ActionReference, "capability_id"> };

/** What a declaration takes (contract-design §2.1). Omitted, it is `[{ kind: "text" }]`: what the person has selected. */
export type ItemMaterial = PersonMaterial | DeliveredMaterial;
export type DeliveredMaterialKind = DeliveredMaterial["kind"];
export const DELIVERED_MATERIAL_KINDS: readonly DeliveredMaterialKind[] = ["handoff", "code_root", "documents", "drafts"];

/** Whether an intake takes what the platform delivers (and so has no words for a person). */
export function isDeliveredIntake(intake: ActionIntake): intake is DeliveredIntake {
  return Array.isArray(intake.accepts) && intake.accepts.length === 1 && (DELIVERED_MATERIAL_KINDS as readonly string[]).includes(intake.accepts[0]!.kind);
}

/** The materials an intake takes, with the default made explicit: the selected text. */
export function intakeAccepts(intake: Pick<ActionIntake, "accepts">): readonly ItemMaterial[] {
  return intake.accepts ?? [{ kind: "text" }];
}

/** The one material of `kind` an intake takes, if it takes it. */
export function intakeMaterial<K extends ItemMaterial["kind"]>(intake: Pick<ActionIntake, "accepts"> | undefined, kind: K): Extract<ItemMaterial, { kind: K }> | undefined {
  return intake ? intakeAccepts(intake).find((material): material is Extract<ItemMaterial, { kind: K }> => material.kind === kind) : undefined;
}

/** A person's intake that takes the selected text: the only kind a page may draft by its id (§2.1). */
export function takesSelectedText(intake: ActionIntake): intake is PersonIntake {
  return !isDeliveredIntake(intake) && intakeAccepts(intake).some(material => material.kind === "text");
}

/**
 * What goes into an existing Item: the selected text, or a whole object of any plugin (119-4). An object goes in as a reference, never as
 * its words: `material_field` receives `{ kind, id, title }` (`AttachedObject`), and the Item keeps a way back to it (`objectLink`).
 */
export type AttachMaterial = { readonly kind: "text" } | { readonly kind: "object" };
/** A whole object as the action that takes it receives it; `title` is what its own page called it at that moment. */
export type AttachedObject = ActionSubject & { readonly title: string };

/** This action puts material into an existing Item of the provider's own kind. */
export interface ActionAttach extends DestinationDeclaration {
  /** What it takes; omitted, the selected text. One, since one field receives it: an Item that takes both declares two actions. */
  readonly accepts?: readonly [AttachMaterial];
  /** Stable and unique among this provider's attaches; same alphabet and length as an intake id. */
  readonly attach_id: string;
  /** A kind the same provider owns (it has an object reader for it): nobody writes into another plugin's objects. */
  readonly item_kind: string;
  /** Cursor and selection need an `expected_version` in the input, so a write to a document that changed is refused. */
  readonly positions?: readonly ItemAttachPosition[];
  /**
   * It also takes an Item the person finds by name (system search, over `item_kind`), not only the one open on the left. The input
   * then carries that Item's `id` and the material, without a position or a version: it goes at the end.
   */
  readonly find?: true;
}

/** The material an attach takes, with the default made explicit: the selected text. */
export const attachTakes = (attach: Pick<ActionAttach, "accepts">): AttachMaterial["kind"] => attach.accepts?.[0]?.kind ?? "text";
