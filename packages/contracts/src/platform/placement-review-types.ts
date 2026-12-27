import type { TextRef, OwnedTextRef } from "./ui-surface-types.js";
import { ARTIFACT_REFERENCE_SCHEMA } from "../modules/artifacts.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "./refresh.js";
import { ActionError } from "./action-errors-and-client.js";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext, ActionHandlerBinding, ActionSchema, ActionProvider, ActionUserAction } from "./actions.js";
import { ACTION_SUBJECT_SCHEMA, bindActionHandler, inputSchemaFor, type ActionSubject } from "./action-types-meta.js";
import type { MaterialRef } from "./project-materials.js";

/** The exact running installation that keeps a decision, and where it runs. */
interface InstalledDecisionOwner { readonly plugin_id: string; readonly install_id: string; readonly installation_generation: string; readonly scope: "home" | "project" }

// ── placement-relation.ts ──

/**
 * A relation between an object and a target its owner keeps (a document's Goal, the work item that holds it), which placement lists, binds and
 * releases for the person (PG-032; 「挂到…」, specs/plugin-equal-standing/contract-design.md §2.2). Each action of the owner says which part it
 * plays with `placement_relation`; placement finds them in the directory by that declaration, never by a capability id, so the relation's
 * owner is whoever declares it. `target` is on the `list` role only: the subject kind of the other end and the noun a person reads it by
 * (`noun_text` when the owner's words have it, `noun` as written otherwise).
 */
export const PLACEMENT_RELATION_ROLES = ["list", "bind", "release", "candidates", "create"] as const;
export type PlacementRelationRole = (typeof PLACEMENT_RELATION_ROLES)[number];
export interface PlacementRelationTarget {
  readonly kind: string; readonly noun: string; readonly noun_text?: TextRef;
  /** The owner's view of a target that lists what is attached to it; after 「挂到…」 the shell opens the target there (M3). */
  readonly open_view?: string;
}
export interface PlacementRelationDeclaration {
  readonly relation: string;
  readonly role: PlacementRelationRole;
  readonly target?: PlacementRelationTarget;
}

// ── placement.ts ──

/**
 * How a plugin lets the system move or copy one of its objects between locations (specs/archive/work-placement §7.1).
 * A location is a project partition; the personal space is the reserved project `personal`. The plugin keeps its own
 * store and rules; the system only calls these declared actions, with the person's own authority, in the object's
 * current project, and records the move or copy in its own ledger.
 */
export const PLACEMENT_MOVE_INPUT_TYPE = "molis.placement.move.input.v1";
export const PLACEMENT_MOVE_OUTPUT_TYPE = "molis.placement.move.output.v1";
export const PLACEMENT_COPY_INPUT_TYPE = "molis.placement.copy.input.v1";
export const PLACEMENT_COPY_OUTPUT_TYPE = "molis.placement.copy.output.v1";

export interface PlacementMoveInput { subject: ActionSubject; to_project_id: string }
export interface PlacementCopyInput { subject: ActionSubject; to_project_id: string; request_id: string }
/** The object after the move (same identity) or the new copy, in its new partition, with the owner's revision. */
export interface PlacementResult { subject: ActionSubject; project_id: string; revision: string }

const projectId = { type: "string", minLength: 1, maxLength: 120, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]*$" } as const;
export const PLACEMENT_MOVE_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, to_project_id: projectId },
  required: ["subject", "to_project_id"] } as const;
export const PLACEMENT_COPY_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, to_project_id: projectId,
  request_id: { type: "string", minLength: 1 } }, required: ["subject", "to_project_id", "request_id"] } as const;
export const PLACEMENT_RESULT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, project_id: projectId,
  revision: { type: "string", minLength: 1 } }, required: ["subject", "project_id", "revision"] };

/** Moving or copying changes who can read an object; only the person decides it, never an agent or a workflow. */
const metadata = (kinds: readonly string[], title: string, permissions: readonly string[]) => ({
  title, kind: "operation" as const, effect: "local_write" as const, scope: "project" as const, audiences: ["user" as const], permissions: [...permissions], subject_kinds: [...kinds],
});

/**
 * Move keeps the object's identity and every link to it; only where it belongs changes. The object lives in a partition (a project
 * or the personal space) and the action runs there, moving it to another partition.
 */
export function defineObjectMoveAction(capabilityId: string, kinds: readonly string[], title: string, permissions: readonly string[]): ActionDefinition<PlacementMoveInput, PlacementResult> {
  return { capability_id: capabilityId, operation: "command", action: { ...metadata(kinds, title, permissions),
    description: "Move the object to personal space or a different project, keeping its identity and contents.", effect: "local_write",
    input_type: PLACEMENT_MOVE_INPUT_TYPE, output_type: PLACEMENT_MOVE_OUTPUT_TYPE, input_schema: inputSchemaFor<PlacementMoveInput>()(PLACEMENT_MOVE_INPUT_SCHEMA), output_schema: PLACEMENT_RESULT_SCHEMA } };
}

/** Copy makes an independent object in the target partition; the same request_id always returns the same copy. */
export function defineObjectCopyAction(capabilityId: string, kinds: readonly string[], title: string, permissions: readonly string[]): ActionDefinition<PlacementCopyInput, PlacementResult> {
  return { capability_id: capabilityId, operation: "command", action: { ...metadata(kinds, title, permissions),
    description: "Create an independent copy at another location. Later changes to either copy do not affect the other.", effect: "local_write",
    input_type: PLACEMENT_COPY_INPUT_TYPE, output_type: PLACEMENT_COPY_OUTPUT_TYPE, input_schema: inputSchemaFor<PlacementCopyInput>()(PLACEMENT_COPY_INPUT_SCHEMA), output_schema: PLACEMENT_RESULT_SCHEMA } };
}

/**
 * Moving or copying an object kept in a partition's own library (`databases.partition`, U2): no instance reaches another partition's file
 * (S-partition-isolation), so placement carries it across itself. `export` reads the object in its partition as a self-contained record;
 * `put` writes such a record in the target partition; `remove` lets the object go from where it was, only while it is still the revision
 * that was exported. A move is export → put (same id) → remove, undone by removing what was put; a copy is export → put (a new id, the
 * same `request_id` always the same copy). The record is the plugin's own shape: whatever only means something in the source partition
 * (a folder, a Goal, a pinned version) is the plugin's `put` to let go.
 */
export const PLACEMENT_EXPORT_INPUT_TYPE = "molis.placement.export.input.v1";
export const PLACEMENT_EXPORT_OUTPUT_TYPE = "molis.placement.export.output.v1";
export const PLACEMENT_PUT_INPUT_TYPE = "molis.placement.put.input.v1";
export const PLACEMENT_PUT_OUTPUT_TYPE = "molis.placement.put.output.v1";
export const PLACEMENT_REMOVE_INPUT_TYPE = "molis.placement.remove.input.v1";
export const PLACEMENT_REMOVE_OUTPUT_TYPE = "molis.placement.remove.output.v1";

export type PlacementRecord = Record<string, unknown>;
export interface PlacementExportInput { subject: ActionSubject }
/** The object as one record, with the owner's revision at the time it was read. */
export interface PlacementExport { subject: ActionSubject; revision: string; record: PlacementRecord }
/** `target_id`: write the record under this id (a move keeps the object's identity); absent, make a new object (a copy). */
export interface PlacementPutInput { kind: string; record: PlacementRecord; request_id: string; target_id?: string }
export interface PlacementRemoveInput { subject: ActionSubject; revision: string }
export interface PlacementRemoved { subject: ActionSubject; removed: boolean }

const revision = { type: "string", minLength: 1 } as const;
const record = { type: "object" } as const;
export const PLACEMENT_EXPORT_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] } as const;
export const PLACEMENT_EXPORT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, revision, record },
  required: ["subject", "revision", "record"] };
export const PLACEMENT_PUT_INPUT_SCHEMA = { type: "object", properties: { kind: { type: "string", minLength: 1 }, record,
  request_id: { type: "string", minLength: 1 }, target_id: { type: "string", minLength: 1 } },
required: ["kind", "record", "request_id"] } as const;
export const PLACEMENT_REMOVE_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, revision }, required: ["subject", "revision"] } as const;
export const PLACEMENT_REMOVED_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, removed: { type: "boolean" } },
  required: ["subject", "removed"] };

/** Reads one object as a record to carry to another partition. */
export function defineObjectExportAction(capabilityId: string, kinds: readonly string[], title: string, permissions: readonly string[]): ActionDefinition<PlacementExportInput, PlacementExport> {
  return { capability_id: capabilityId, operation: "query", action: { ...metadata(kinds, title, permissions), kind: "query",
    description: "Read a copy of this object for transfer to another location.", effect: "read",
    input_type: PLACEMENT_EXPORT_INPUT_TYPE, output_type: PLACEMENT_EXPORT_OUTPUT_TYPE, input_schema: inputSchemaFor<PlacementExportInput>()(PLACEMENT_EXPORT_INPUT_SCHEMA), output_schema: PLACEMENT_EXPORT_SCHEMA } };
}

/** Writes a carried record here: under its own id for a move, as a new object for a copy (the same `request_id` makes the same one). */
export function defineObjectPutAction(capabilityId: string, kinds: readonly string[], title: string, permissions: readonly string[]): ActionDefinition<PlacementPutInput, PlacementResult> {
  return { capability_id: capabilityId, operation: "command", action: { ...metadata(kinds, title, permissions),
    description: "Import the object transferred from a different location.", effect: "local_write",
    input_type: PLACEMENT_PUT_INPUT_TYPE, output_type: PLACEMENT_PUT_OUTPUT_TYPE, input_schema: inputSchemaFor<PlacementPutInput>()(PLACEMENT_PUT_INPUT_SCHEMA), output_schema: PLACEMENT_RESULT_SCHEMA } };
}

/** Lets an object that went elsewhere go from here, only while it is still the revision that was carried. */
export function defineObjectRemoveAction(capabilityId: string, kinds: readonly string[], title: string, permissions: readonly string[]): ActionDefinition<PlacementRemoveInput, PlacementRemoved> {
  return { capability_id: capabilityId, operation: "command", action: { ...metadata(kinds, title, permissions),
    description: "Remove the source only after the object has been moved to another location.", effect: "local_write",
    ...(kinds.length === 1 ? { input_subject: { id: "subject.id" }, removes_subject: true as const } : {}),
    input_type: PLACEMENT_REMOVE_INPUT_TYPE, output_type: PLACEMENT_REMOVE_OUTPUT_TYPE, input_schema: inputSchemaFor<PlacementRemoveInput>()(PLACEMENT_REMOVE_INPUT_SCHEMA), output_schema: PLACEMENT_REMOVED_SCHEMA } };
}

/** Only the owner knows which fields encode data and which strings are the person's exact words. */
interface CarriedEncoding {
  readonly json?: readonly string[];
  /** Unordered lists of encoded rows, each with its own JSON fields. Duplicates still count. */
  readonly rows?: Readonly<Record<string, readonly string[]>>;
}

/** A second put may reuse only the same object. Keep text, array order and every nested value unless explicitly encoded. */
export function sameCarriedRecord(here: PlacementRecord, carried: PlacementRecord, encoding?: CarriedEncoding): boolean {
  try { return canonicalRecord(here, encoding) === canonicalRecord(carried, encoding); }
  catch { return false; } // A damaged encoded field cannot prove a replay.
}

function canonicalRecord(value: unknown, encoding?: CarriedEncoding): string {
  if (Array.isArray(value)) return `[${value.map(item => canonicalRecord(item)).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const field = (key: string): string => {
    const item = (value as Record<string, unknown>)[key];
    if (encoding?.json?.includes(key) && typeof item === "string") return `json:${canonicalRecord(JSON.parse(item))}`;
    const rows = encoding?.rows;
    if (rows && Object.hasOwn(rows, key) && Array.isArray(item) && item.every(row => typeof row === "string")) {
      const row = { json: rows[key]! };
      return `rows:[${item.map(text => canonicalRecord(JSON.parse(text), row)).sort().join(",")}]`;
    }
    return canonicalRecord(item);
  };
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${field(key)}`).join(",")}}`;
}

export function isObjectExporter(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === PLACEMENT_EXPORT_INPUT_TYPE && action.output_type === PLACEMENT_EXPORT_OUTPUT_TYPE;
}
export function isObjectPutter(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === PLACEMENT_PUT_INPUT_TYPE && action.output_type === PLACEMENT_PUT_OUTPUT_TYPE;
}
export function isObjectRemover(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === PLACEMENT_REMOVE_INPUT_TYPE && action.output_type === PLACEMENT_REMOVE_OUTPUT_TYPE;
}

export function isObjectMover(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === PLACEMENT_MOVE_INPUT_TYPE && action.output_type === PLACEMENT_MOVE_OUTPUT_TYPE;
}
export function isObjectCopier(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === PLACEMENT_COPY_INPUT_TYPE && action.output_type === PLACEMENT_COPY_OUTPUT_TYPE;
}

/**
 * The type names of a part in the platform's shape (`definePlacementRelationAction`), so placement can tell a part it may call with that
 * shape from a relation kept in another (a background task's `serves`, which the mainline service calls itself).
 */
export const PLACEMENT_RELATION_TYPE = "molis.placement.relation.v1";
export const placementRelationType = (role: PlacementRelationRole, side: "input" | "output") => `${PLACEMENT_RELATION_TYPE}.${role}.${side}`;
export function isPlacementRelationPart(action: { input_type?: string; output_type?: string }, role: PlacementRelationRole): boolean {
  return action.input_type === placementRelationType(role, "input") && action.output_type === placementRelationType(role, "output");
}

/**
 * The parts of a relation as one shape for any relation and any owner (specs/work-mainline/contract-design.md §3): both ends are
 * `ActionSubject`s. `list` says what the object is related to now; `bind` and `release` add or take away one target; `candidates` are
 * the targets the person may pick, the current one first; `create` makes a new target named so and binds it. Each returns what the
 * object is related to after the call; `create` names the target it made first (or made before for the same `request_id`). A relation's owner declares its five parts with this, and placement finds them by
 * `placement_relation`, never by a capability id.
 */
export interface PlacementRelationSubjectInput { subject: ActionSubject }
export interface PlacementRelationTargetInput { subject: ActionSubject; target: ActionSubject }
/**
 * What the person had in hand when they related it, as the caller read it under the person's authority (placement reads the object
 * first): the owner may name the object by `title` and tell later whether it changed since (`revision`); `excerpt` is the start of its
 * content, for a target made from it. An owner that reads the object itself ignores it.
 */
export interface PlacementRelationRead { title: string; revision?: string; excerpt?: string }
export interface PlacementRelationBindInput extends PlacementRelationTargetInput {
  read?: PlacementRelationRead;
  /** `"live"` (default): follow the object as it changes; `"fixed"`: bind an immutable version (artifact or captured snapshot). */
  mode?: "live" | "fixed";
  /** For `"fixed"` binds of a project-folder file captured by the platform materials service: the exact snapshot ref. */
  material_ref?: MaterialRef;
}
/** `request_id`: the same request makes the same target again, so a retry after a cancel or a conflict adds none. */
export interface PlacementRelationCreateInput { subject: ActionSubject; name: string; request_id?: string; read?: PlacementRelationRead }
export interface PlacementRelationResult { targets: ActionSubject[] }
export type PlacementRelationCandidates = Page<{ subject: ActionSubject; current: boolean }>;
type RelationInput<R extends PlacementRelationRole> = R extends "bind" ? PlacementRelationBindInput : R extends "release" ? PlacementRelationTargetInput
  : R extends "create" ? PlacementRelationCreateInput : R extends "candidates" ? PlacementRelationSubjectInput & PageRequest : PlacementRelationSubjectInput;
type RelationOutput<R extends PlacementRelationRole> = R extends "candidates" ? PlacementRelationCandidates : PlacementRelationResult;

/**
 * The shapes a relation part takes and returns, built when a part is defined: top-level schema objects that read the limits would stay
 * in every page bundle that imports this module, used or not.
 */
const relationMaterialRefSchema = () => {
  const version = ARTIFACT_REFERENCE_SCHEMA;
  return { type: "object", properties: {
    subject: { type: "object", properties: { kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } }, required: ["kind", "id"] },
    pin: { oneOf: [
      { type: "object", properties: { mode: { const: "current" }, read_revision: { type: "string", minLength: 1 } }, required: ["mode", "read_revision"] },
      { type: "object", properties: { mode: { const: "fixed" }, version }, required: ["mode", "version"] },
      { type: "object", properties: { mode: { const: "snapshot" }, version }, required: ["mode", "version"] },
    ] },
    range: { type: "object", properties: { anchor: { type: "string", minLength: 1 }, line: { type: "integer", minimum: 1 }, length: { type: "integer", minimum: 1 }, page: { type: "integer", minimum: 1 } }, minProperties: 1 },
  }, required: ["subject", "pin"] } as const;
};

const relationRead = { type: "object", properties: { title: { type: "string" }, revision: { type: "string", minLength: 1 }, excerpt: { type: "string" } },
  required: ["title"] } as const;
const relationInputs: { readonly [R in PlacementRelationRole]: () => ActionSchema } = {
  list: () => inputSchemaFor<RelationInput<"list">>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA }, required: ["subject"] }),
  candidates: () => inputSchemaFor<RelationInput<"candidates">>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, ...PAGE_REQUEST_PROPERTIES }, required: ["subject"] }),
  bind: () => inputSchemaFor<RelationInput<"bind">>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, target: ACTION_SUBJECT_SCHEMA, read: relationRead,
    mode: { enum: ["live", "fixed"] }, material_ref: relationMaterialRefSchema() }, required: ["subject", "target"] }),
  release: () => inputSchemaFor<RelationInput<"release">>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, target: ACTION_SUBJECT_SCHEMA }, required: ["subject", "target"] }),
  create: () => inputSchemaFor<RelationInput<"create">>()({ type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, name: { type: "string", minLength: 1 },
    request_id: { type: "string", minLength: 1 }, read: relationRead }, required: ["subject", "name"] }),
};
function relationOutput(role: PlacementRelationRole): object {
  const item = role === "candidates" ? { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, current: { type: "boolean" } }, required: ["subject", "current"] }
    : ACTION_SUBJECT_SCHEMA;
  if (role === "candidates") return { type: "object", properties: { items: { type: "array", items: item }, next_cursor: NEXT_CURSOR_SCHEMA }, required: ["items", "next_cursor"] };
  return { type: "object", properties: { targets: { type: "array", items: item } }, required: ["targets"] };
}

export interface PlacementRelationOptions {
  /** The kinds of object it relates; empty when any object the caller can read may be related. */
  kinds: readonly string[];
  title: string;
  description: string;
  permissions: readonly string[];
  /** The other end, on the `list` part only: its subject kind and the noun a person reads it by. */
  target?: PlacementRelationTarget;
  audiences?: readonly ("user" | "agent" | "workflow" | "mcp")[];
}

export function definePlacementRelationAction<R extends PlacementRelationRole>(relation: string, role: R, capabilityId: string, 
  options: PlacementRelationOptions): ActionDefinition<RelationInput<R>, RelationOutput<R>> {
  const reads = role === "list" || role === "candidates";
  if (role === "list" && !options.target) throw new ActionError("actions.definition_invalid", "Link listing requires a target kind", { text_key: "common.error.invalid" });
  return { capability_id: capabilityId, operation: reads ? "query" : "command", action: { title: options.title, description: options.description,
    kind: reads ? "query" : "operation", scope: "project", scheduling: "concurrent", effect: reads ? "read" : "local_write",
    audiences: [...options.audiences ?? (reads ? ["user", "agent", "workflow", "mcp"] : ["user", "agent", "mcp"])], permissions: [...options.permissions], subject_kinds: [...options.kinds],
    placement_relation: { relation, role, ...(role === "list" ? { target: options.target! } : {}) },
    input_type: placementRelationType(role, "input"), output_type: placementRelationType(role, "output"),
    input_schema: relationInputs[role](), output_schema: relationOutput(role) } } as ActionDefinition<RelationInput<R>, RelationOutput<R>>;
}

/** The source partition is the caller's project; moving to where it already is has nothing to do. */
export function placementSourceProject(caller: ActionCallContext, to: string): string {
  if (!caller.project_id) throw new ActionError("actions.project_required", "Move or copy requires the source project", { text_key: "workbench.placement.error.source-required" });
  if (caller.project_id === to) throw new ActionError("placement.same_location", "Source and destination are the same", { text_key: "workbench.index.s-already-here" });
  return caller.project_id;
}

export function bindObjectMoveHandler(definition: ActionDefinition<PlacementMoveInput, PlacementResult>,
  move: (input: PlacementMoveInput & { from_project_id: string }, caller: ActionExecutionContext) => PlacementResult | Promise<PlacementResult>): ActionHandlerBinding {
  return bindActionHandler(definition, (input, caller) => move({ ...input, from_project_id: placementSourceProject(caller, input.to_project_id) }, caller));
}

export function bindObjectCopyHandler(definition: ActionDefinition<PlacementCopyInput, PlacementResult>,
  copy: (input: PlacementCopyInput & { from_project_id: string }, caller: ActionExecutionContext) => PlacementResult | Promise<PlacementResult>): ActionHandlerBinding {
  return bindActionHandler(definition, (input, caller) => {
    if (!caller.project_id) throw new ActionError("actions.project_required", "Copy requires the source project", { text_key: "workbench.placement.error.source-required" });
    return copy({ ...input, from_project_id: caller.project_id }, caller);
  });
}

// ── resume-summary.ts ──

/**
 * Where a plugin's own work stands, for an outside Agent picking a session back up (batch 44 C7, contract-design §3). Any plugin may
 * answer it; the project connection tool gathers every one in the project and shows them by plugin. It is not an overview of the
 * project and derives no lifecycle facts: each plugin says, from its own records, what it would look at first and what comes next.
 */
export const RESUME_SUMMARY_INPUT_TYPE = "molis.resume-summary.query.v1";
export const RESUME_SUMMARY_OUTPUT_TYPE = "molis.resume-summary.view.v1";

/** One of the plugin's objects, as the summary names it. `open` has the shape of a subject context's `open`. */
export interface ResumeItem {
  subject: ActionSubject;
  title: string;
  /** What to do next with it, in the owner's words; empty when it says nothing. */
  next_hint: string;
  /** Where it stands, in the owner's words (「进行中」). */
  status_label: string;
  open: { surface: string; id: string };
  /** Optional one-line detail on where the focused item stands (progress summary or purpose). */
  detail?: string;
}
/** Optional item-level progress record reported by a plugin for project brief / progress overview rendering. */
export interface ResumeProgressItem {
  id: string;
  title: string;
  status: "open" | "completed" | "cancelled";
  next_hint: string;
  pending_decision_count: number;
  updated_at: string;
}
/** The request pages progress. Each owner picks its focus and suggestions from the complete directory. */
export type ResumeSummaryInput = PageRequest;
export interface ResumeSummary {
  /** The section's heading: what the plugin calls its work. */
  title: string;
  /** What to look at first, the owner's own pick; null when there is nothing. */
  focus: ResumeItem | null;
  /** The owner’s suggestions, in reading order. */
  next: ResumeItem[];
  /** Optional progress track items for the project brief (distinct from a plugin that does not publish progress counts). */
  progress?: Page<ResumeProgressItem> & { total: number; done: number };
}

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1 } as const;
const RESUME_ITEM_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, title: text, next_hint: text, status_label: { type: "string" },
  open: { type: "object", properties: { surface: id, id }, required: ["surface", "id"] }, detail: text },
  required: ["subject", "title", "next_hint", "status_label", "open"] } as const;
const RESUME_PROGRESS_ITEM_SCHEMA = { type: "object", properties: { id, title: text, status: { enum: ["open", "completed", "cancelled"] },
  next_hint: text, pending_decision_count: { type: "integer", minimum: 0 }, updated_at: { type: "string" } },
  required: ["id", "title", "status", "next_hint", "pending_decision_count", "updated_at"] } as const;
export const RESUME_SUMMARY_SCHEMAS = {
  input: inputSchemaFor<ResumeSummaryInput>()({ type: "object", properties: PAGE_REQUEST_PROPERTIES } as const),
  output: { type: "object", properties: { title: id, focus: { anyOf: [{ type: "null" }, RESUME_ITEM_SCHEMA] }, next: { type: "array", items: RESUME_ITEM_SCHEMA },
    progress: { type: "object", properties: { total: { type: "integer", minimum: 0 }, done: { type: "integer", minimum: 0 }, items: { type: "array", items: RESUME_PROGRESS_ITEM_SCHEMA }, next_cursor: NEXT_CURSOR_SCHEMA },
      required: ["total", "done", "items", "next_cursor"] } },
    required: ["title", "focus", "next"] },
} as const;

/** A plugin's resume summary over the object kinds it names: a query in the project, for the person, their Agents and MCP. */
export function defineResumeSummaryAction(capabilityId: string, kinds: string[], title: string, permissions: string[]): ActionDefinition<ResumeSummaryInput, ResumeSummary> {
  return { capability_id: capabilityId, operation: "query", action: { title,
    description: "Read the recorded stopping point and the first item to revisit when another agent continues the session. Do not infer a new state or change data.",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp"], permissions, subject_kinds: kinds,
    input_type: RESUME_SUMMARY_INPUT_TYPE, output_type: RESUME_SUMMARY_OUTPUT_TYPE, input_schema: RESUME_SUMMARY_SCHEMAS.input, output_schema: RESUME_SUMMARY_SCHEMAS.output } };
}

/** Whether an action is a resume summary, by its types. */
export const isResumeSummaryAction = (action: { input_type?: string; output_type?: string }): boolean =>
  action.input_type === RESUME_SUMMARY_INPUT_TYPE && action.output_type === RESUME_SUMMARY_OUTPUT_TYPE;

// ── reviews.ts ──

/**
 * Why a review stands where it does, as the platform's queue recorded it: `code` for code that reads it, `text` for a person, read in
 * their language (decision 97). A refusal the notice reports keeps its own words in `reason`, which fills the `{reason}` of `text`.
 */
export interface ReviewNotice {
  readonly code: string;
  readonly text: OwnedTextRef;
  readonly reason?: OwnedTextRef;
}

/** A notice as one sentence, each piece read by `read` in the reader's language: the reason first, set into the sentence. */
export function readReviewNotice({ text, reason }: ReviewNotice, read: (text: OwnedTextRef) => string): string {
  return reason && "key" in text ? read({ ...text, args: [...(text.args ?? []), { name: "reason", kind: "text", text: read(reason) }] }) : read(text);
}

/** The owner's current availability of an individual decision option. */
export type ReviewDecisionAvailability = { readonly available: true } | {
  readonly available: false;
  readonly code: string;
  readonly reason: OwnedTextRef;
};

type AgentReviewOwner = {
  readonly kind: "agent-review";
  readonly project_id: string;
  readonly plugin_id: string;
  readonly install_id: string;
};

/** The installation or system provider that owns a request, pinned by the platform once for the life of that request. */
export type ReviewOwner = AgentReviewOwner | ({
  readonly kind: "trusted-decision";
  readonly project_id: string;
} & (
  | InstalledDecisionOwner
  | { readonly scope: "project"; readonly provider_id: string }
));

const reviewIdField = { type: "string", minLength: 1, maxLength: 240, pattern: "\\S" } as const;
export const REVIEW_OWNER_SCHEMA = {
  oneOf: [
    { type: "object", properties: { kind: { const: "agent-review" }, project_id: reviewIdField, plugin_id: reviewIdField, install_id: reviewIdField },
      required: ["kind", "project_id", "plugin_id", "install_id"] },
    { type: "object", properties: { kind: { const: "trusted-decision" }, project_id: reviewIdField, scope: { enum: ["home", "project"] }, plugin_id: reviewIdField, install_id: reviewIdField, installation_generation: reviewIdField },
      required: ["kind", "project_id", "scope", "plugin_id", "install_id", "installation_generation"] },
    { type: "object", properties: { kind: { const: "trusted-decision" }, project_id: reviewIdField, scope: { const: "project" }, provider_id: reviewIdField },
      required: ["kind", "project_id", "scope", "provider_id"] },
  ],
} as const;
export const REVIEW_REFERENCE_SCHEMA = {
  type: "object",
  properties: { owner: REVIEW_OWNER_SCHEMA, id: { ...reviewIdField, maxLength: 2800 }, version: reviewIdField },
  required: ["owner", "id", "version"],
} as const;

/** A reference routes a review to its fact owner; it is never permission to decide or execute. */
export interface ReviewReference<Owner extends ReviewOwner = AgentReviewOwner> {
  readonly owner: Owner;
  readonly id: string;
  /** The owner's frozen proposal/object version, independent of presentation and current permissions. */
  readonly version: string;
}

/** A finite delegation version and work lifetime, as read by its owner at the decision boundary. */
export interface ReviewDelegationReference {
  readonly id: string;
  readonly revision: number;
  readonly work_epoch: string;
  readonly grantor_id: string;
}

/** Host-produced facts. A page, model or plugin cannot select a source by submitting this shape. */
export type ReviewDecisionSource =
  | { readonly kind: "person"; readonly actor_id: string; readonly handoff?: true }
  | { readonly kind: "delegation"; readonly delegation: ReviewDelegationReference }
  | { readonly kind: "policy"; readonly owner: string; readonly id: string; readonly revision: number;
      readonly set_by: string; readonly set_at: string };

/** Decision and provenance are one fact. Absence of this fact is not evidence of a person's vote. */
export interface ReviewDecisionRecord<Choice extends string = "approve" | "reject", Source extends ReviewDecisionSource = ReviewDecisionSource,
  Ref extends ReviewReference<ReviewOwner> = ReviewReference> {
  readonly reference: Ref;
  readonly decision: Choice;
  readonly actor_id: string;
  readonly decided_at: string;
  readonly note: string | null;
  readonly source: Source;
}

/** Each decision reference points to an immutable record owned by the original review. */
export interface ReviewDecisionReference {
  readonly reference: ReviewReference<ReviewOwner>;
  readonly decision_id: string;
}

/** A person decides in the workbench alone, so every trusted decision carries the page entry it was made through. */
export interface TrustedReviewDecisionRecord extends ReviewDecisionRecord<string,
  Extract<ReviewDecisionSource, { kind: "person" }> & {
    readonly entry: ActionUserAction & { readonly source: "web" };
  },
  ReviewReference<Extract<ReviewOwner, { kind: "trusted-decision" }> & { readonly scope: "project" }>> {
  readonly decision_id: string;
}

type ReviewTargetPartition = { readonly scope: "project"; readonly project_id: string } |
  { readonly scope: "home"; readonly project_id: string | null };

type ReviewTargetOwner = Pick<ActionProvider, "provider_id"> & ReviewTargetPartition & (
  | { readonly kind: "system" }
  | { readonly kind: "plugin" } & Omit<InstalledDecisionOwner, "scope">
);

/** Objective identity and visibility are independently established by the object's owner. */
export interface ReviewTarget {
  readonly owner: ReviewTargetOwner;
  readonly subject: Readonly<ActionSubject>;
  readonly version: string;
}

/**
 * Objective evidence attached to a review requirement (no grading tiers; AGENTS「验收证据不分档」):
 * either a factual check report stating who reported it, what method ran (with platform command receipts when present),
 * its objective verdict and any gap, or an immutable reference to a prior trusted decision by the person.
 */
export type ReviewEvidence = { readonly target: ReviewTarget } & (
  | {
      readonly kind: "check";
      readonly reported_by: string;
      readonly method: string;
      readonly verdict: "supports" | "contradicts";
      readonly gap: string | null;
      readonly command_receipts?: readonly { readonly run_id: string; readonly call_id: string }[];
    }
  | {
      readonly kind: "person_decision";
      readonly decision: ReviewDecisionReference;
    }
);

export interface ReviewRequirement {
  readonly id: string;
  readonly version: string;
  readonly target: ReviewTarget;
  readonly statement: string;
  readonly requires_person: boolean;
  readonly evidence: readonly ReviewEvidence[];
}

/** Owner projection of an original frozen request. Options and their availability carry no authority. */
export interface ReviewRequest {
  readonly reference: ReviewReference<ReviewOwner>;
  readonly target: ReviewTarget;
  readonly summary: string;
  readonly requirements: readonly ReviewRequirement[];
  readonly approver: { readonly kind: "person"; readonly actor_id?: string; readonly minimum_people?: number };
  readonly choices: readonly {
    readonly id: string;
    readonly label: OwnedTextRef;
    readonly availability: ReviewDecisionAvailability;
    readonly accepts: readonly string[];
    readonly returns: readonly string[];
  }[];
  readonly expires_at: string | null;
  readonly decision?: ReviewDecisionReference;
}
