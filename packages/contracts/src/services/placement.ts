import { inputSchemaFor } from "../platform/action-input.js";
import { PAGE_REQUEST_PROPERTIES, type PageRequest } from "../platform/refresh.js";
import type { STATE_VOCABULARIES } from "../platform/state-vocabulary.js";
import type { ActionDefinition } from "../platform/actions.js";
import { defineSubjectContextAction } from "../platform/action-subjects.js";
import type { FileContent } from "../platform/file-sources.js";
import type { PushPublishInput, PushPublishResult, PushReference, PushReferenceVersion, PushTarget, PushWithdrawResult } from "../platform/push-publication.js";
import { objectSchema as object } from "../platform/object-schema.js";
import { MATERIAL_REF_SCHEMA, type MaterialRef } from "../platform/project-materials.js";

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
/** A plugin's station that receives content, or a new target of a 「挂到…」 relation (its subject kind: a Goal is `goal`). */
export type PlacementConvertTarget = { station: string } | { attach_kind: string };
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
  location: nullable(location), moved_from: nullable(location), associations: { type: "array", items: association },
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
    title: "对象放在哪里", description: "Look up an object by identity. Report current storage, visibility, linked work, move and copy options, and opening location. Follow moves to the current location without changing anything.",
    input_schema: inputSchemaFor<{ object: PlacedObject }>()(object({ object: PLACED_OBJECT_SCHEMA })), output_schema: description } } as ActionDefinition<{ object: PlacedObject }, PlacementDescription>,
  spaces: { capability_id: "placement.spaces", operation: "query", action: { ...read,
    title: "可以放的位置", description: "List the person's personal space and all visible projects as destinations for moving, copying, creating or linking an object for project use. No changes are made.",
    input_schema: inputSchemaFor<Record<string, never>>()(object({})), output_schema: object({ spaces: { type: "array", items: object({ project_id: projectRef, title: { type: "string" }, kind: { enum: ["personal", "project"] } }) } }) } } as ActionDefinition<Record<string, never>, { spaces: PlacementSpaceView[] }>,
  related: { capability_id: "placement.related", operation: "query", action: { ...read,
    title: "用于这个项目的资料", description: "List objects linked to this project for use from personal space or other projects. Include current accessibility and opening locations without reading object bodies.",
    input_schema: inputSchemaFor<{ project_id: string }>()(object({ project_id: projectRef })), output_schema: object({ items: { type: "array", items: related } }) } } as ActionDefinition<{ project_id: string }, { items: PlacementRelatedItem[] }>,
  locate: { capability_id: "placement.locate", operation: "query", action: { ...read,
    title: "对象现在在哪里", description: "Resolve an object by identity to its latest location. Follow moves and report moved without changing anything.",
    input_schema: inputSchemaFor<{ object: PlacedObject }>()(object({ object: PLACED_OBJECT_SCHEMA })), output_schema: object({ object: PLACED_OBJECT_SCHEMA, moved: { type: "boolean" } }) } } as ActionDefinition<{ object: PlacedObject }, { object: PlacedObject; moved: boolean }>,
  link: { capability_id: "placement.link", operation: "command", action: { ...write,
    title: "用于项目", description: "把一个对象关联到项目：项目主页列出它，你在项目里能打开；它仍在原位置，项目里的助理和 Runtime 读不到正文。",
    input_schema: inputSchemaFor<{ object: PlacedObject; project_id: string }>()(object({ object: PLACED_OBJECT_SCHEMA, project_id: projectRef })), output_schema: object({ key: { type: "string" } }) } } as ActionDefinition<{ object: PlacedObject; project_id: string }, { key: string }>,
  unlink: { capability_id: "placement.unlink", operation: "command", action: { ...write,
    title: "移除关联", description: "移除一条由系统登记的关联记录（如「用于项目」），写动作；仅解除关联，不删除原对象，也不影响已产生的副本或固定版本。仅限本人执行；关联 key 无效或非系统可移除关联时拒绝。",
    input_schema: inputSchemaFor<{ key: string }>()(object({ key: { type: "string", minLength: 1, maxLength: 600 } })), output_schema: object({ removed: { type: "boolean" } }) } } as ActionDefinition<{ key: string }, { removed: boolean }>,
  move: { capability_id: "placement.move", operation: "command", action: { ...write,
    title: "移到另一个位置", description: "把对象移动到个人空间或另一个项目（写动作，仅限本人执行）；保持同一份内容和原有引用有效，但访问范围与 AI 可读边界随新位置立即变化。目标位置不支持该对象、权限不足或跨区移动被拒时保持原位不丢数据。",
    input_schema: inputSchemaFor<{ object: PlacedObject; to_project_id: string }>()(object({ object: PLACED_OBJECT_SCHEMA, to_project_id: projectRef })), output_schema: moved } } as ActionDefinition<{ object: PlacedObject; to_project_id: string }, PlacementMoveResponse>,
  copy: { capability_id: "placement.copy", operation: "command", action: { ...write,
    title: "复制到另一个位置", description: "在目标位置创建对象的独立副本并记录「复制自」关联，写动作（仅限本人执行）；原对象不变，重试传相同 request_id 幂等不重复创建。原对象不可读、不支持复制或目标位置不可用时拒绝。",
    input_schema: inputSchemaFor<{ object: PlacedObject; to_project_id: string; request_id: string }>()(object({ object: PLACED_OBJECT_SCHEMA, to_project_id: projectRef, request_id: id })), output_schema: moved } } as ActionDefinition<{ object: PlacedObject; to_project_id: string; request_id: string }, PlacementMoveResponse>,
  convert: { capability_id: "placement.convert", operation: "command", action: { ...write,
    title: "转成另一种内容", description: "把对象内容（或显式 payload）交给目标插件在指定位置生成新对象（如转成文档、数据表或可挂接对象）并记录来源，写动作（仅限本人执行）；原对象不变，传相同 request_id 幂等。目标插件未安装、类型不支持或原对象不可读时拒绝。",
    input_schema: inputSchemaFor<PlacementConvertRequest>()(object({ source: PLACED_OBJECT_SCHEMA, to: { anyOf: [object({ station: { type: "string", pattern: "^[a-z][a-z0-9-]{1,40}$" } }), object({ attach_kind: kindSchema })] },
      to_project_id: projectRef, request_id: id, payload: object({ title: { type: "string" }, body: { type: "string" }, url: nullable({ type: "string" }) }, ["title", "body"]) }, ["source", "to", "to_project_id", "request_id"])),
    output_schema: object({ object: PLACED_OBJECT_SCHEMA, title: { type: "string" }, location, open, noun: { type: "string" } }, ["object", "title", "location", "open"]) } } as ActionDefinition<PlacementConvertRequest, PlacementConvertResponse>,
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
    title: "可以挂到哪里", description: "List possible attachment targets at the given location grouped by kind, marking targets already linked to this object. This lookup creates no links.",
    input_schema: inputSchemaFor<{ project_id: string; object: PlacedObject } & PlacementTargetPage>()(object({ project_id: projectRef, object: PLACED_OBJECT_SCHEMA, target_kind: kindSchema, ...PAGE_REQUEST_PROPERTIES }, ["project_id", "object"])), output_schema: object({ kinds: { type: "array", items: object({ kind: { type: "string" }, noun: { type: "string" }, open_view: { type: "string" }, next_cursor: { type: "string" },
      targets: { type: "array", items: object({ id: { type: "string" }, title: { type: "string" }, current: { type: "boolean" } }) } }, ["kind", "noun", "targets"]) } }) } } as ActionDefinition<{ project_id: string; object: PlacedObject } & PlacementTargetPage, { kinds: PlacementAttachKindView[] }>,
  attach: { capability_id: "placement.attach", operation: "command", action: { ...write,
    title: "挂到…", description: "把对象挂到另一个对象上（由对方的主人记录）；不复制、不移动。对象在别处时，同时用于对方所在的项目。给了读到的版本（read_revision）时，对方的主人可以记下它，以后能看出原文改没改；mode 为 fixed 时按固定版本记下输入。",
    input_schema: inputSchemaFor<{ object: PlacedObject; project_id: string; target: { kind: string; id: string }; read_revision?: string; mode?: "live" | "fixed"; material_ref?: MaterialRef }>()(object({ object: PLACED_OBJECT_SCHEMA, project_id: projectRef, target: object({ kind: kindSchema, id }), read_revision: { type: "string", minLength: 1 }, mode: { enum: ["live", "fixed"] }, material_ref: MATERIAL_REF_SCHEMA }, ["object", "project_id", "target"])),
    output_schema: object({ key: { type: "string" } }) } } as ActionDefinition<{ object: PlacedObject; project_id: string; target: { kind: string; id: string }; read_revision?: string; mode?: "live" | "fixed"; material_ref?: MaterialRef }, { key: string }>,
  create: { capability_id: "placement.create", operation: "command", action: { ...write,
    title: "在这里新建", description: "在指定位置调用对应插件新建一份内容（如文档、演示稿或数据表），可选同时挂接到指定目标对象（attach_to）；写动作（仅限本人执行），传相同 request_id 幂等。目标插件未启用或挂接目标不可用时拒绝。",
    input_schema: inputSchemaFor<PlacementCreateRequest>()(object({ station: { type: "string", pattern: "^[a-z][a-z0-9-]{1,40}$" }, project_id: projectRef, title: { type: "string" },
      attach_to: nullable(object({ kind: kindSchema, id })), request_id: id }, ["station", "project_id", "request_id"])),
    output_schema: object({ object: PLACED_OBJECT_SCHEMA, title: { type: "string" }, location, open, attached_key: { type: ["string", "null"] } }) } } as ActionDefinition<PlacementCreateRequest, PlacementConvertResponse & { attached_key: string | null }>,
};

/** A reference as an object of its project: what a Goal, a discussion or the mainline relates to, whichever version it points at now. */
export const PUSH_REFERENCE_KIND = "push_reference";
/** One reference in a project. Beside it a call may name the version meant; with none, the one the reference points at. */
export interface PublishedItem { project_id: string; reference_id: string }
const uuidText = { type: "string", minLength: 1, maxLength: 60 } as const;
const subjectRef = object({ kind: kindSchema, id });
const publicationView = { type: "object", properties: { lineage_id: uuidText, kind: kindSchema, version: { type: "object" }, published_at: { type: "string" } }, required: ["lineage_id", "kind", "version", "published_at"] };
const referenceView = { type: "object", properties: { reference_id: uuidText, partition_id: projectRef, lineage_id: uuidText, kind: kindSchema, version: { type: "object" }, published_at: { type: "string" },
  state: { enum: ["current", "newer_available", "withdrawn"] } }, required: ["reference_id", "partition_id", "lineage_id", "kind", "version", "published_at", "state"] };
const referenceVersion = { type: "object", properties: { version: { type: "object" }, published_at: { type: "string" }, withdrawn_at: { type: ["string", "null"] } }, required: ["version", "published_at", "withdrawn_at"] };

/** Publishing from the personal space, and what a project does with what was published to it (batch 111-1, publish-and-reference §3). */
export const publishingActions = {
  publish: { capability_id: "placement.publish", operation: "command", action: { ...write, audiences: ["user", "agent"],
    title: "发布给项目", description: "Publish a fixed version of a personal object to selected projects. Only that version becomes readable there. Keep the original in personal space. Republish unchanged content without creating another version. Report per project. The assistant may publish only where the person enabled pushing.",
    input_schema: inputSchemaFor<PushPublishInput>()(object({ subject: subjectRef, to_partition_ids: { type: "array", minItems: 1, items: projectRef }, enable_plugin: { type: "boolean" } }, ["subject", "to_partition_ids"])),
    output_schema: object({ publication: publicationView, targets: { type: "array", items: object({ partition_id: projectRef, reference_id: { type: ["string", "null"] }, error_code: { type: ["string", "null"] } }) } }) } } as ActionDefinition<PushPublishInput, PushPublishResult>,
  targets: { capability_id: "placement.publish.targets", operation: "query", action: { ...read, audiences: ["user"],
    title: "发布到了哪里", description: "列出个人空间里一个对象的各版发布到了哪些项目、是否已撤回，以及发布之后原件改过没有；只读。",
    input_schema: inputSchemaFor<{ subject: { kind: string; id: string } }>()(object({ subject: subjectRef })), output_schema: object({ targets: { type: "array", items: object({ partition_id: projectRef, reference_id: uuidText, publication: publicationView, state: { enum: ["published", "withdrawn"] }, settled: { type: "boolean" } }) }, changed: { type: ["boolean", "null"] } }) } } as ActionDefinition<{ subject: { kind: string; id: string } }, { targets: PushTarget[]; changed: boolean | null }>,
  withdraw: { capability_id: "placement.publish.withdraw", operation: "command", action: { ...write,
    title: "撤回发布的一版", description: "从所有项目收回发布的这一版：项目里不能再打开它，只留下当时的标题、类型和时间；已经另存的内容不受影响。撤回后不能恢复，可以重新发布。",
    input_schema: inputSchemaFor<{ version_uuid: string }>()(object({ version_uuid: uuidText })), output_schema: object({ withdrawn: { type: "array", items: projectRef }, unfinished: { type: "array", items: object({ partition_id: projectRef, readable: { type: "boolean" } }) } }) } } as ActionDefinition<{ version_uuid: string }, PushWithdrawResult>,
  references: { capability_id: "placement.references", operation: "query", action: { ...read,
    title: "发布给这个项目的内容", description: "List material this person published from personal space to the current project, the referenced versions, updates and withdrawals. Do not read content.",
    input_schema: inputSchemaFor<{ project_id: string }>()(object({ project_id: projectRef })), output_schema: object({ references: { type: "array", items: referenceView } }) } } as ActionDefinition<{ project_id: string }, { references: PushReference[] }>,
  reference: { capability_id: "placement.references.get", operation: "query", action: { ...read,
    title: "一条引用的各版", description: "Read a project reference and the versions published to this project. Exclude body text.",
    input_schema: inputSchemaFor<PublishedItem>()(object({ project_id: projectRef, reference_id: uuidText })), output_schema: object({ reference: referenceView, versions: { type: "array", items: referenceVersion } }) } } as ActionDefinition<PublishedItem, { reference: PushReference; versions: PushReferenceVersion[] }>,
  subject: defineSubjectContextAction("placement.references.subject", PUSH_REFERENCE_KIND, "发布给项目的内容", [PLACEMENT_READ_PERMISSION]),
  open: { capability_id: "placement.references.open", operation: "query", action: { ...read,
    title: "打开发布的一版", description: "Open a version of the content published to this project as read-only. If no version is given, use the one currently referenced. Refuse withdrawn versions and versions never published here.",
    input_schema: inputSchemaFor<PublishedItem & { version_uuid?: string }>()(object({ project_id: projectRef, reference_id: uuidText, version_uuid: uuidText }, ["project_id", "reference_id"])),
    output_schema: object({ reference: referenceView, version: referenceVersion, file: { type: "object" }, generic: { type: "boolean" },
      related: { type: "array", items: { anyOf: [referenceView, { type: "null" }] } } }, ["reference", "version", "file", "generic"]) } } as ActionDefinition<PublishedItem & { version_uuid?: string }, { reference: PushReference; version: PushReferenceVersion; file: FileContent; generic: boolean; related?: (PushReference | null)[] }>,
  choose: { capability_id: "placement.references.choose", operation: "command", action: { ...write,
    title: "换到另一版", description: "让项目里的这条引用改用发布给它的另一版；引用本身不变，项目里对它的关联都还在。",
    input_schema: inputSchemaFor<PublishedItem & { version_uuid: string }>()(object({ project_id: projectRef, reference_id: uuidText, version_uuid: uuidText })), output_schema: object({ reference: referenceView }) } } as ActionDefinition<PublishedItem & { version_uuid: string }, { reference: PushReference }>,
  saveCopy: { capability_id: "placement.references.save-copy", operation: "command", action: { ...write,
    title: "在项目里另存一份", description: "另存打开的那一版，项目里的副本可独立编辑。传入打开时的 version_uuid，省略时取首次请求的当前版。重试沿用同一 request_id。",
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
