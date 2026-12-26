import { objectSchema as object } from "../platform/shared-helpers.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { PAGE_REQUEST_PROPERTIES, type PageRequest } from "../platform/refresh.js";
import type { STATE_VOCABULARIES } from "../platform/state-vocabulary.js";
import type { ActionDefinition } from "../platform/actions.js";
import { defineSubjectContextAction } from "../platform/action-presentation.js";
import type { FileContent } from "../platform/intake-file-types.js";
import { PUSH_REFERENCE_KIND, type PushPreview, type PushPublished, type PushPublishInput, type PushPublishResult, type PushPublishTargetResult, type PushReference, type PushReferenceVersion, type PushTargetView, type PushWithdrawResult } from "../platform/push-publication.js";
import { MATERIAL_REF_SCHEMA, type MaterialRef } from "../platform/project-materials.js";

export { PUSH_REFERENCE_KIND };
export const PLACEMENT_PROVIDER_ID = "system.placement";
export const PLACEMENT_READ_PERMISSION = "placement:read";
export const PLACEMENT_WRITE_PERMISSION = "placement:write";
export const PLACEMENT_PERMISSIONS = [PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION] as const;

/**
 * One object by its owner's identity. `project_id` is the partition it was last seen in: a project, or the personal space
 * (`personal`). Home-level content (Shelf entries) is not a placed object.
 */
export interface PlacedObject { kind: string; id: string; project_id: string }
/** `private`: only the person (the personal space); `project`: the project's environment. */
export type PlacementAccess = "private" | "project";
/** Where an object is, in words a person reads: never an internal id. */
export interface PlacementLocation {
  kind: "personal" | "project";
  /** The partition: a project id or `personal`. */
  project_id: string;
  title: string;
  access: PlacementAccess;
  access_label: string;
}
export type PlacementObjectState = keyof typeof STATE_VOCABULARIES.placementObject.states;
export type PlacementAssociationType = "used_in" | "attached" | "derived_from" | "derived_into" | "copied_from" | "copied_into";
/** What an object is attached to (「挂到…」): another plugin's object, by its subject kind, and the noun its owner gives that kind. */
export interface PlacementAttachedTarget { kind: "attached"; project_id: string; object: { kind: string; id: string }; noun: string; title: string }
export interface PlacementAssociation {
  /** Ledger key for links the system owns, and for attachments placement made; null for relations the owner plugin keeps itself. */
  key: string | null;
  type: PlacementAssociationType;
  label: string;
  /** The other end: a project, what the object is attached to, or another object. */
  target: { kind: "project"; project_id: string; title: string } | PlacementAttachedTarget
    | { kind: "object"; object: PlacedObject; title: string; state: PlacementObjectState; location: PlacementLocation | null;
      /** The plugin that keeps the object, as its owner names it; null when nothing reads it (a deleted object, a disabled plugin). */
      plugin: { plugin_id: string; title: string } | null };
  since: string | null;
  removable: boolean;
}
export interface PlacementOpen { project_id: string; surface: string; id: string }
export interface PlacementDescription {
  state: PlacementObjectState;
  /** Why it cannot be read now, or that it was deleted; null when ok. */
  reason: string | null;
  /** Where it is now: moves are followed, so an old reference still finds it. */
  object: PlacedObject;
  title: string;
  plugin: { plugin_id: string; title: string } | null;
  location: PlacementLocation | null;
  moved_from: PlacementLocation | null;
  associations: PlacementAssociation[];
  /** Some owner could not say now what this is attached to: there may be more than `associations` lists. */
  associations_partial?: true;
  can: { move: boolean; copy: boolean; use_in_project: boolean };
  open: PlacementOpen | null;
}
export interface PlacementRelatedItem {
  key: string;
  object: PlacedObject;
  title: string;
  state: PlacementObjectState;
  reason: string | null;
  location: PlacementLocation | null;
  plugin: { plugin_id: string; title: string } | null;
  since: string;
  open: PlacementOpen | null;
}
/** Where content can go: a plugin's station that receives it, a plugin's entry that takes text (`intake`), or a new target of a 「挂到…」 relation (its subject kind: a Goal is `goal`). */
export type PlacementConvertTarget = { station: string } | { intake: { provider_id: string; intake_id: string } } | { attach_kind: string };
/**
 * One place offered to convert into. A plugin declares once that it takes text, either way: a content station (`receive`) or an entry with a `prepare`; one
 * that declares both for the same kind of object is offered once. An attach kind is offered when it is unambiguous and can be made new.
 */
export interface PlacementConvertTargetView { kind: "station" | "intake" | "attach"; /** Unique among those of its `kind`. */ id: string; to: PlacementConvertTarget; title: string; icon?: string }
export interface PlacementConvertRequest {
  source: PlacedObject;
  to: PlacementConvertTarget;
  to_project_id: string;
  request_id: string;
  /** What the source hands over, when it is not the object's own content (a form's responses as CSV). */
  payload?: { title: string; body: string; url?: string | null };
}
export interface PlacementConvertResponse {
  object: PlacedObject; title: string; location: PlacementLocation; open: PlacementOpen | null;
  /** Made into a target of a 「挂到…」 relation: the noun its owner gives that kind (a Goal), so the person reads what it became. */
  noun?: string;
  /** The source could be read only in part, so the new object holds the part from its beginning. */
  partial?: true;
}
export interface PlacementMoveResponse { object: PlacedObject; location: PlacementLocation; open: PlacementOpen | null }
export interface PlacementSpaceView { project_id: string; title: string; kind: "personal" | "project" }

const id = { type: "string", minLength: 1 } as const;
const nullable = <const S extends Record<string, unknown>>(schema: S) => ({ anyOf: [{ type: "null" }, schema] }) as const;
const projectRef = { type: "string", minLength: 1, maxLength: 120, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]*$" } as const;
const kindSchema = { type: "string", minLength: 1, maxLength: 80 } as const;
export const PLACED_OBJECT_SCHEMA = { type: "object", properties: { kind: { ...id, maxLength: 80 }, id, project_id: projectRef },
  required: ["kind", "id", "project_id"] } as const;
const location = { type: "object", properties: { kind: { enum: ["personal", "project"] }, project_id: projectRef, title: { type: "string" },
  access: { enum: ["private", "project"] }, access_label: { type: "string" } }, required: ["kind", "project_id", "title", "access", "access_label"] };
const open = nullable({ type: "object", properties: { project_id: projectRef, surface: { type: "string" }, id: { type: "string" } }, required: ["project_id", "surface", "id"] });
const state = { enum: ["ok", "missing", "unavailable"] };
const plugin = nullable({ type: "object", properties: { plugin_id: { type: "string" }, title: { type: "string" } }, required: ["plugin_id", "title"] });
const association = { type: "object", properties: { key: { type: ["string", "null"] }, type: { enum: ["used_in", "attached", "derived_from", "derived_into", "copied_from", "copied_into"] },
  label: { type: "string" }, target: { type: "object" }, since: { type: ["string", "null"] }, removable: { type: "boolean" } },
  required: ["key", "type", "label", "target", "since", "removable"] };
const description = { type: "object", properties: { state, reason: { type: ["string", "null"] }, object: PLACED_OBJECT_SCHEMA, title: { type: "string" }, plugin,
  location: nullable(location), moved_from: nullable(location), associations: { type: "array", items: association }, associations_partial: { const: true },
  can: { type: "object", properties: { move: { type: "boolean" }, copy: { type: "boolean" }, use_in_project: { type: "boolean" } }, required: ["move", "copy", "use_in_project"] },
  open }, required: ["state", "reason", "object", "title", "plugin", "location", "moved_from", "associations", "can", "open"] };
const related = { type: "object", properties: { key: { type: "string" }, object: PLACED_OBJECT_SCHEMA, title: { type: "string" }, state, reason: { type: ["string", "null"] },
  location: nullable(location), plugin, since: { type: "string" }, open }, required: ["key", "object", "title", "state", "reason", "location", "plugin", "since", "open"] };
const moved = { type: "object", properties: { object: PLACED_OBJECT_SCHEMA, location, open }, required: ["object", "location", "open"] };

const read = { kind: "query" as const, effect: "read" as const, scope: "home" as const, scheduling: "concurrent" as const, subject_kinds: [] as string[],
  audiences: ["user", "agent"] as ("user" | "agent")[], permissions: [PLACEMENT_READ_PERMISSION],
  /** Placement spans every space of the Home; a plugin working in one space never reads where things sit in the others (batch 113 P3). */
  space: "home" as const };
/** Changing where something is or who can read it is the person's decision; agents propose, never apply. */
const write = { kind: "operation" as const, scope: "home" as const, subject_kinds: [] as string[], effect: "local_write" as const,
  audiences: ["user"] as ("user")[], permissions: [PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION] };

/** Registered once by the Host as `system.placement`. */
export const placementActions = {
  describe: { capability_id: "placement.describe", operation: "query", action: { ...read,
    title: "View object location and access", description: "Look up an object by identity. Report current storage, visibility, linked work, move and copy options, and opening location. Follow moves to the current location without changing anything.",
    input_schema: inputSchemaFor<{ object: PlacedObject }>()(object({ object: PLACED_OBJECT_SCHEMA })), output_schema: description } } as ActionDefinition<{ object: PlacedObject }, PlacementDescription>,
  spaces: { capability_id: "placement.spaces", operation: "query", action: { ...read,
    title: "List destinations", description: "List the person's personal space and all visible projects as destinations for moving, copying, creating or linking an object for project use. No changes are made.",
    input_schema: inputSchemaFor<Record<string, never>>()(object({})), output_schema: object({ spaces: { type: "array", items: object({ project_id: projectRef, title: { type: "string" }, kind: { enum: ["personal", "project"] } }) } }) } } as ActionDefinition<Record<string, never>, { spaces: PlacementSpaceView[] }>,
  related: { capability_id: "placement.related", operation: "query", action: { ...read,
    title: "View materials linked for project use", description: "List objects linked to this project for use from personal space or other projects. Include current accessibility and opening locations without reading object bodies.",
    input_schema: inputSchemaFor<{ project_id: string }>()(object({ project_id: projectRef })), output_schema: object({ items: { type: "array", items: related } }) } } as ActionDefinition<{ project_id: string }, { items: PlacementRelatedItem[] }>,
  locate: { capability_id: "placement.locate", operation: "query", action: { ...read,
    title: "Find the current location", description: "Resolve an object by identity to its latest location. Follow moves and report moved without changing anything.",
    input_schema: inputSchemaFor<{ object: PlacedObject }>()(object({ object: PLACED_OBJECT_SCHEMA })), output_schema: object({ object: PLACED_OBJECT_SCHEMA, moved: { type: "boolean" } }) } } as ActionDefinition<{ object: PlacedObject }, { object: PlacedObject; moved: boolean }>,
  link: { capability_id: "placement.link", operation: "command", action: { ...write,
    title: "Use in project", description: "Link an object to a project so the person can open it from the project home. Keep it in its original location and deny the project assistant and runtime access to its contents.",
    input_schema: inputSchemaFor<{ object: PlacedObject; project_id: string }>()(object({ object: PLACED_OBJECT_SCHEMA, project_id: projectRef })), output_schema: object({ key: { type: "string" } }) } } as ActionDefinition<{ object: PlacedObject; project_id: string }, { key: string }>,
  unlink: { capability_id: "placement.unlink", operation: "command", action: { ...write,
    title: "Remove link", description: "Only the person may unlink a system-managed relation such as project use. Reject invalid or non-removable keys. Preserve the object, existing copies and pinned revisions.",
    input_schema: inputSchemaFor<{ key: string }>()(object({ key: { type: "string", minLength: 1, maxLength: 600 } })), output_schema: object({ removed: { type: "boolean" } }) } } as ActionDefinition<{ key: string }, { removed: boolean }>,
  move: { capability_id: "placement.move", operation: "command", action: { ...write,
    title: "Move to another location", description: "Only the person may move an object to personal space or another project. Preserve content and references. Apply the destination's access and AI rules immediately. Keep the original in place if the type, access or move is refused.",
    input_schema: inputSchemaFor<{ object: PlacedObject; to_project_id: string }>()(object({ object: PLACED_OBJECT_SCHEMA, to_project_id: projectRef })), output_schema: moved } } as ActionDefinition<{ object: PlacedObject; to_project_id: string }, PlacementMoveResponse>,
  copy: { capability_id: "placement.copy", operation: "command", action: { ...write,
    title: "Copy to another location", description: "Only the person may create an independent copy with a source link. Preserve the original and reuse request_id on retries. Reject unreadable or unsupported sources and unavailable destinations.",
    input_schema: inputSchemaFor<{ object: PlacedObject; to_project_id: string; request_id: string }>()(object({ object: PLACED_OBJECT_SCHEMA, to_project_id: projectRef, request_id: id })), output_schema: moved } } as ActionDefinition<{ object: PlacedObject; to_project_id: string; request_id: string }, PlacementMoveResponse>,
  convert: { capability_id: "placement.convert", operation: "command", action: { ...write,
    title: "Convert to another content type", description: "Only the person may send content or an explicit payload to a destination plugin to create a new object with provenance. Preserve the source and reuse request_id on retries. Reject missing plugins, unsupported types and unreadable sources.",
    input_schema: inputSchemaFor<PlacementConvertRequest>()(object({ source: PLACED_OBJECT_SCHEMA, to: { anyOf: [object({ station: { type: "string", pattern: "^[a-z][a-z0-9-]{1,40}$" } }), object({ intake: object({ provider_id: id, intake_id: id }) }), object({ attach_kind: kindSchema })] },
      to_project_id: projectRef, request_id: id, payload: object({ title: { type: "string" }, body: { type: "string" }, url: nullable({ type: "string" }) }, ["title", "body"]) }, ["source", "to", "to_project_id", "request_id"])),
    output_schema: object({ object: PLACED_OBJECT_SCHEMA, title: { type: "string" }, location, open, noun: { type: "string" }, partial: { const: true } }, ["object", "title", "location", "open"]) } } as ActionDefinition<PlacementConvertRequest, PlacementConvertResponse>,
};

/**
 * The targets of one 「挂到…」 relation in a location for one object: their subject kind, the noun their owner gives it, and the ones it
 * offers (the ones the object is attached to now are `current`).
 */
export interface PlacementTargetPage extends PageRequest { target_kind?: string }
export interface PlacementAttachKindView {
  next_cursor?: string;
  kind: string; noun: string;
  /** The owner's view that lists what is attached to a target of this kind (`PlacementRelationTarget.open_view`). */
  open_view?: string;
  targets: { id: string; title: string; current: boolean }[];
}
export interface PlacementCreateRequest { station: string; project_id: string; title?: string; attach_to?: { kind: string; id: string } | null; request_id: string }

/** 「挂到…」 and creating straight onto a target: the target's owner keeps the binding; this service only asks it. */
export const placementAttachActions = {
  targets: { capability_id: "placement.attach.targets", operation: "query", action: { ...read,
    title: "Find attachment targets", description: "List possible attachment targets at the given location grouped by kind, marking targets already linked to this object. This lookup creates no links.",
    input_schema: inputSchemaFor<{ project_id: string; object: PlacedObject } & PlacementTargetPage>()(object({ project_id: projectRef, object: PLACED_OBJECT_SCHEMA, target_kind: kindSchema, ...PAGE_REQUEST_PROPERTIES }, ["project_id", "object"])), output_schema: object({ kinds: { type: "array", items: object({ kind: { type: "string" }, noun: { type: "string" }, open_view: { type: "string" }, next_cursor: { type: "string" },
      targets: { type: "array", items: object({ id: { type: "string" }, title: { type: "string" }, current: { type: "boolean" } }) } }, ["kind", "noun", "targets"]) } }) } } as ActionDefinition<{ project_id: string; object: PlacedObject } & PlacementTargetPage, { kinds: PlacementAttachKindView[] }>,
  attach: { capability_id: "placement.attach", operation: "command", action: { ...write,
    title: "Attach to another object", description: "Ask the target owner to record an attachment without copying or moving the source. Also link an external source to the target project. The owner may record read_revision to track changes. Use the pinned input when mode is fixed.",
    input_schema: inputSchemaFor<{ object: PlacedObject; project_id: string; target: { kind: string; id: string }; read_revision?: string; mode?: "live" | "fixed"; material_ref?: MaterialRef }>()(object({ object: PLACED_OBJECT_SCHEMA, project_id: projectRef, target: object({ kind: kindSchema, id }), read_revision: { type: "string", minLength: 1 }, mode: { enum: ["live", "fixed"] }, material_ref: MATERIAL_REF_SCHEMA }, ["object", "project_id", "target"])),
    output_schema: object({ key: { type: "string" } }) } } as ActionDefinition<{ object: PlacedObject; project_id: string; target: { kind: string; id: string }; read_revision?: string; mode?: "live" | "fixed"; material_ref?: MaterialRef }, { key: string }>,
  create: { capability_id: "placement.create", operation: "command", action: { ...write,
    title: "Create content here", description: "Only the person may create content through the destination plugin and optionally attach it to attach_to. Reuse request_id on retries. Refuse disabled plugins and unavailable attachment targets.",
    input_schema: inputSchemaFor<PlacementCreateRequest>()(object({ station: { type: "string", pattern: "^[a-z][a-z0-9-]{1,40}$" }, project_id: projectRef, title: { type: "string" },
      attach_to: nullable(object({ kind: kindSchema, id })), request_id: id }, ["station", "project_id", "request_id"])),
    output_schema: object({ object: PLACED_OBJECT_SCHEMA, title: { type: "string" }, location, open, attached_key: { type: ["string", "null"] } }) } } as ActionDefinition<PlacementCreateRequest, PlacementConvertResponse & { attached_key: string | null }>,
};

/** One reference in a project. Beside it a call may name the version meant; with none, the one the reference points at. */
export interface PublishedItem { project_id: string; reference_id: string }
const uuidText = { type: "string", minLength: 1, maxLength: 60 } as const;
const subjectRef = object({ kind: kindSchema, id });
const publicationView = { type: "object", properties: { lineage_id: uuidText, kind: kindSchema, version: { type: "object" }, published_at: { type: "string" } }, required: ["lineage_id", "kind", "version", "published_at"] };
const referenceView = { type: "object", properties: { reference_id: uuidText, partition_id: projectRef, lineage_id: uuidText, kind: kindSchema, version: { type: "object" }, published_at: { type: "string" },
  state: { enum: ["current", "newer_available", "withdrawn"] } }, required: ["reference_id", "partition_id", "lineage_id", "kind", "version", "published_at", "state"] };
const referenceVersion = { type: "object", properties: { version: { type: "object" }, published_at: { type: "string" }, withdrawn_at: { type: ["string", "null"] } }, required: ["version", "published_at", "withdrawn_at"] };

const nullableBoolean = { type: ["boolean", "null"] } as const;
const publishTargets = { type: "array", items: object({ partition_id: projectRef, reference_id: { type: ["string", "null"] }, error_code: { type: ["string", "null"] } }) };

/** Publishing from the personal space, and what a project does with what was published to it (batch 111-1, publish-and-reference §3). */
export const publishingActions = {
  publish: { capability_id: "placement.publish", operation: "command", action: { ...write, audiences: ["user", "agent"],
    title: "Publish to projects", description: "Publish a fixed version of a personal object to selected projects. Only that version becomes readable there. Keep the original in personal space. Republish unchanged content without creating another version. Report per project. The assistant may publish only where the person enabled pushing.",
    input_schema: inputSchemaFor<PushPublishInput>()(object({ subject: subjectRef, to_partition_ids: { type: "array", minItems: 1, items: projectRef }, enable_plugin: { type: "boolean" } }, ["subject", "to_partition_ids"])),
    output_schema: object({ publication: publicationView, targets: publishTargets }) } } as ActionDefinition<PushPublishInput, PushPublishResult>,
  preview: { capability_id: "placement.publish.preview", operation: "query", action: { ...read, audiences: ["user"],
    title: "Preview publishing", description: "Show what publishing these personal objects would meet: whether each changed since its newest published version, what every project already has, and which plugins would be turned on. Fix, enable and send nothing.",
    input_schema: inputSchemaFor<{ subjects: { kind: string; id: string }[] }>()(object({ subjects: { type: "array", items: subjectRef } })),
    output_schema: object({ kinds: { type: "array", items: kindSchema }, items: { type: "array", items: object({ subject: subjectRef, newest: nullable(publicationView), newest_in: { type: "array", items: projectRef }, changed: nullableBoolean }) },
      projects: { type: "array", items: object({ project_id: projectRef, title: { type: "string" }, turns_on: { type: "array", items: uuidText }, references: nullable({ type: "array", items: nullable(referenceView) }) }) } }) } } as ActionDefinition<{ subjects: { kind: string; id: string }[] }, PushPreview>,
  published: { capability_id: "placement.publish.list", operation: "query", action: { ...read, audiences: ["user"],
    title: "List published objects", description: "List the personal objects that were published, the projects that can read them and whether something recorded is still to be carried out. Read only.",
    input_schema: inputSchemaFor<Record<string, never>>()(object({})),
    output_schema: object({ published: { type: "array", items: object({ subject: nullable(subjectRef), latest: publicationView, projects: { type: "array", items: projectRef }, unfinished: { type: "boolean" } }) } }) } } as ActionDefinition<Record<string, never>, { published: PushPublished[] }>,
  resume: { capability_id: "placement.publish.resume", operation: "command", action: { ...write,
    title: "Finish a publication", description: "Carry out what is recorded for this version and did not reach every project. Send exactly this version, never later edits. Report per project.",
    input_schema: inputSchemaFor<{ version_uuid: string }>()(object({ version_uuid: uuidText })), output_schema: object({ targets: publishTargets }) } } as ActionDefinition<{ version_uuid: string }, { targets: PushPublishTargetResult[] }>,
  targets: { capability_id: "placement.publish.targets", operation: "query", action: { ...read, audiences: ["user"],
    title: "View publication destinations", description: "List which projects received each version of a personal object, which of them use it now, whether it was withdrawn and whether the original has changed since publication. Read only.",
    input_schema: inputSchemaFor<{ subject: { kind: string; id: string } }>()(object({ subject: subjectRef })), output_schema: object({ targets: { type: "array", items: object({ partition_id: projectRef, reference_id: uuidText, publication: publicationView, state: { enum: ["published", "withdrawn"] }, settled: { type: "boolean" }, in_use: nullableBoolean }) }, changed: nullableBoolean }) } } as ActionDefinition<{ subject: { kind: string; id: string } }, { targets: PushTargetView[]; changed: boolean | null }>,
  withdraw: { capability_id: "placement.publish.withdraw", operation: "command", action: { ...write,
    title: "Withdraw a published version", description: "Withdraw this version from all projects. Keep only its title, type and date there. Saved copies are unaffected. Withdrawal cannot be undone, but the person may publish again.",
    input_schema: inputSchemaFor<{ version_uuid: string }>()(object({ version_uuid: uuidText })), output_schema: object({ withdrawn: { type: "array", items: projectRef }, unfinished: { type: "array", items: object({ partition_id: projectRef, readable: { type: "boolean" } }) } }) } } as ActionDefinition<{ version_uuid: string }, PushWithdrawResult>,
  references: { capability_id: "placement.references", operation: "query", action: { ...read,
    title: "List published material", description: "List material this person published from personal space to the current project, the referenced versions, updates and withdrawals. Do not read content.",
    input_schema: inputSchemaFor<{ project_id: string }>()(object({ project_id: projectRef })), output_schema: object({ references: { type: "array", items: referenceView } }) } } as ActionDefinition<{ project_id: string }, { references: PushReference[] }>,
  reference: { capability_id: "placement.references.get", operation: "query", action: { ...read,
    title: "List published versions", description: "Read a project reference and the versions published to this project. Exclude body text.",
    input_schema: inputSchemaFor<PublishedItem>()(object({ project_id: projectRef, reference_id: uuidText })), output_schema: object({ reference: referenceView, versions: { type: "array", items: referenceVersion } }) } } as ActionDefinition<PublishedItem, { reference: PushReference; versions: PushReferenceVersion[] }>,
  subject: defineSubjectContextAction("placement.references.subject", PUSH_REFERENCE_KIND, "published project content", [PLACEMENT_READ_PERMISSION]),
  open: { capability_id: "placement.references.open", operation: "query", action: { ...read,
    title: "Open a published version", description: "Open a version of the content published to this project as read-only. If no version is given, use the one currently referenced. Refuse withdrawn versions and versions never published here.",
    input_schema: inputSchemaFor<PublishedItem & { version_uuid?: string }>()(object({ project_id: projectRef, reference_id: uuidText, version_uuid: uuidText }, ["project_id", "reference_id"])),
    output_schema: object({ reference: referenceView, version: referenceVersion, file: { type: "object" }, generic: { type: "boolean" },
      related: { type: "array", items: { anyOf: [referenceView, { type: "null" }] } } }, ["reference", "version", "file", "generic"]) } } as ActionDefinition<PublishedItem & { version_uuid?: string }, { reference: PushReference; version: PushReferenceVersion; file: FileContent; generic: boolean; related?: (PushReference | null)[] }>,
  choose: { capability_id: "placement.references.choose", operation: "command", action: { ...write,
    title: "Switch the referenced version", description: "Switch a project reference to another version published to the same project. Preserve the reference and all project links to it.",
    input_schema: inputSchemaFor<PublishedItem & { version_uuid: string }>()(object({ project_id: projectRef, reference_id: uuidText, version_uuid: uuidText })), output_schema: object({ reference: referenceView }) } } as ActionDefinition<PublishedItem & { version_uuid: string }, { reference: PushReference }>,
  saveCopy: { capability_id: "placement.references.save-copy", operation: "command", action: { ...write,
    title: "Save a copy in the project", description: "Save an editable project copy of the opened version. Supply its version_uuid or use the current version at the first request. Reuse request_id on retries.",
    input_schema: inputSchemaFor<PublishedItem & { version_uuid?: string; request_id: string }>()(object({ project_id: projectRef, reference_id: uuidText, version_uuid: uuidText, request_id: id }, ["project_id", "reference_id", "request_id"])),
    output_schema: object({ object: PLACED_OBJECT_SCHEMA, title: { type: "string" }, open }) } } as ActionDefinition<PublishedItem & { version_uuid?: string; request_id: string }, { object: PlacedObject; title: string; open: PlacementOpen }>,
};

/** Frozen, owner-interpreted saved data. No execution or storage handle is a transferable asset. */
export interface ProjectCopyAsset { readonly key:string; readonly value:unknown }
export interface ProjectCopyReference {readonly kind:string;readonly id:string;readonly projectId:string}
/** Generated by the trusted copy receipt before any import; repeated lookup returns the same new identity. */
export interface ProjectCopyIdentity {
 readonly sourceSpaceId:string;readonly targetSpaceId:string;
 readonly sourceProjectId:string;readonly targetProjectId:string;readonly targetTitle:string;
 id(kind:string,sourceId:string,sourceProjectId?:string):string;
 project(sourceProjectId:string):string;
}
/** Existing owner data API, separate from personal-sync admission. Forking cannot execute or import. */
export interface ProjectCopyOwner {
 /** Materialize immutable assets before the synchronous, create-once target transaction. */
 prepare?(asset:ProjectCopyAsset):Promise<void>;
 /** Kinds use the bound owner ID plus a colon; a Runtime cannot claim another publisher’s owner namespace. */
 readonly kinds:readonly string[];
 read(reference:ProjectCopyReference):ProjectCopyAsset|null;
 snapshot(projectId:string):readonly ProjectCopyAsset[];
 references(asset:ProjectCopyAsset):readonly ProjectCopyReference[];
 fork(asset:ProjectCopyAsset,identity:ProjectCopyIdentity):ProjectCopyAsset;
 /** Create once, or verify an identical prior result. Never overwrite an independently changed target. */
 apply(asset:ProjectCopyAsset):void;
}
