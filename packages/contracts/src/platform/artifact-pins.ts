import { ARTIFACT_REFERENCE_SCHEMA } from "../modules/artifact-reference.js";
import { ActionError } from "./action-errors.js";
import { actionErrorFromAvailability, retainActionAuthority } from "./action-client.js";
import type { ActionCallContext, ActionClient, ActionDefinition, ActionExecutionContext, ActionHandlerBinding } from "./actions.js";
import { bindActionHandler, inputSchemaFor } from "./action-input.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "./action-subjects.js";
import type { ArtifactOrigin, ArtifactReference, ArtifactVersionRecord } from "../modules/artifacts.js";
import { isUuid } from "./uuid.js";
import type { ArtifactFileDeclaration } from "./plugin-manifest.js";

/**
 * How a work object is pinned into the 成果库 on the spot (specs/artifact-positioning A5): the owner fixes its current
 * revision as a new version and says which one. Callers such as a Goal handing in a deliverable find the owner by the
 * object's kind through these types, never by a list of plugins.
 */
export const ARTIFACT_PIN_INPUT_TYPE = "molis.artifacts.pin.request.v1";
export const ARTIFACT_PIN_OUTPUT_TYPE = "molis.artifacts.pin.v1";
export interface ArtifactPinInput { subject_id: string }
/** `recovered`: an interrupted earlier pin of the same revision was finished instead of writing another version. */
export interface ArtifactPinResult { artifact: ArtifactReference; recovered: boolean }

const id = { type: "string", minLength: 1 } as const;
export const ARTIFACT_PIN_INPUT_SCHEMA = { type: "object", properties: { subject_id: id }, required: ["subject_id"] } as const;
export const ARTIFACT_PIN_OUTPUT_SCHEMA = { type: "object", properties: {
  artifact: ARTIFACT_REFERENCE_SCHEMA,
  recovered: { type: "boolean" } }, required: ["artifact", "recovered"] };

export function defineArtifactPinAction(capabilityId: string, subjectKind: string, typeTitle: string, permissions: readonly string[]): ActionDefinition<ArtifactPinInput, ArtifactPinResult> {
  return { capability_id: capabilityId, operation: "command", action: {
    title: `Pin current version · ${typeTitle}`, description: "Pin the current contents and return the fixed version. If the owner reuses an unchanged version, its identifier stays the same. The original remains editable. Later edits cannot change this version.",
    kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent", "workflow", "mcp"], permissions: [...permissions], subject_kinds: [subjectKind],
    input_type: ARTIFACT_PIN_INPUT_TYPE, output_type: ARTIFACT_PIN_OUTPUT_TYPE, input_schema: inputSchemaFor<ArtifactPinInput>()(ARTIFACT_PIN_INPUT_SCHEMA), output_schema: ARTIFACT_PIN_OUTPUT_SCHEMA } };
}

export function isArtifactPinAction(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === ARTIFACT_PIN_INPUT_TYPE && action.output_type === ARTIFACT_PIN_OUTPUT_TYPE;
}

/**
 * What a project's 成果库 holds of one work object's line of pinned versions: its newest version, and the revision of the
 * object that version pinned (null when the owner has no numeric source revision).
 */
export interface ArtifactLineHead { version_uuid: string; version: number; source_revision: number | null }

/** The head a line's newest version gives: a pinned origin whose revision is a number names the source revision. */
export function artifactLineHeadOf(latest: { version_uuid: string; version: number; origin: ArtifactOrigin }): ArtifactLineHead {
  const revision = latest.origin.kind === "pinned" && /^\d+$/u.test(latest.origin.revision) ? Number(latest.origin.revision) : null;
  return { version_uuid: latest.version_uuid, version: latest.version, source_revision: revision };
}

/**
 * The version number an object's next pin gets. The object's own record counts the versions it has seen written
 * (`recorded`); the line in the 成果库 can hold more, because a move lets the record go of its count while the old
 * project keeps its versions. An unfinished pin keeps its persisted pending number. Without a pending pin,
 * numbering continues after both the object's own count and the newest version in this project's line.
 */
export function nextPinnedVersion(input: { recorded: number; pending: number | null; head: ArtifactLineHead | null }): number {
  if (input.pending !== null) return input.pending;
  const { recorded, head } = input;
  return Math.max(recorded, head?.version ?? 0) + 1;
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
 * Reads a version the owner keeps itself (batch 111): its own fixed version by UUID, e.g. `uuid => services.fixedVersions.readJson(uuid, artifactTypeId)`. The 成果库 only
 * indexes such a version, so the record it hands over has no content of its own.
 */
export type KeptVersionReader = (versionUuid: string) => Promise<unknown>;

export function isFixedArtifact(artifact: Pick<ArtifactVersionRecord, "content_kind" | "content_ref" | "version_uuid">): boolean {
  return artifact.content_kind === "reference" && artifact.content_ref === artifact.version_uuid && isUuid(artifact.version_uuid);
}

/** A version's content: the 成果库's own copy, or for a version the owner keeps itself, the owner's read of it. */
export async function artifactContentOf(artifact: Pick<ArtifactVersionRecord, "content_kind" | "content_ref" | "version_uuid" | "payload">, kept?: KeptVersionReader): Promise<unknown> {
  if (isFixedArtifact(artifact)) {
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
    if (artifact?.artifact_type_id !== artifactTypeId || artifact.origin?.kind !== "pinned") throw new ActionError("actions.input_invalid", "Version was not pinned by this plugin", { text_key: "workbench.plugin-runtime.error.own-version" });
    const objectId = artifact.origin.subject.id;
    const object = await current(objectId, caller);
    if (object == null) return { state: elsewhere?.(objectId, caller) ? "moved" : "missing" } satisfies ArtifactCompareResult;
    return { state: same(await artifactContentOf(artifact, kept), object) ? "same" : "changed" } satisfies ArtifactCompareResult;
  });
  return bindActionHandler(definition, (input, caller) => {
    const artifact = input.artifact;
    if (artifact?.artifact_type_id !== artifactTypeId || artifact.origin?.kind !== "pinned") throw new ActionError("actions.input_invalid", "Version was not pinned by this plugin", { text_key: "workbench.plugin-runtime.error.own-version" });
    const objectId = artifact.origin.subject.id;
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

/** An owner's read of one of its objects for a comparison: null when it is gone (its `not_found`), other failures stand. */
export function objectOrMissing<T>(read: () => T): T | null {
  try { return read(); } catch (error) {
    if (/not_found$/u.test(String((error as { code?: unknown }).code ?? ""))) return null;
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
    intake: { intake_id: `artifact.${capabilityId}`, item_kind: from.item_kind, title: objectTitle, verb: "从这一版继续", describe: `用成果库里的一版新建一份${objectTitle}继续编辑`,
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

/** The version a link points at, as the 成果库 gives it out (`…/artifacts/versions/<uuid>`, with or without a project). */
export function linkedArtifactVersion(href: string): ArtifactReference | null {
  let path: string;
  try { path = new URL(href, "http://molis.invalid").pathname; } catch { return null; }
  const match = /(?:^|\/)artifacts\/versions\/([0-9a-f-]{36})\/?$/u.exec(path);
  return match && isUuid(match[1]) ? { version_uuid: match[1]! } : null;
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
