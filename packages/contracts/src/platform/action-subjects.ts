import { NEXT_CURSOR_SCHEMA, OMITTED_SCHEMA, PAGE_REQUEST_PROPERTIES, type PageRequest } from "./refresh.js";
import { inputSchemaFor } from "./action-input.js";
import type { ActionSubject } from "./action-subject.js";
import { actionDotPathValue } from "./action-undo.js";
import type { ActionDefinition, ActionView, ExactActionReference, RetainedActionAuthority } from "./actions.js";

export const SUBJECT_REFERENCE_TYPE = "molis.subject-reference.v1";
export const SUBJECT_CONTEXT_TYPE = "molis.subject-context.v1";
/** Current owner visibility; deleted means currently absent, not a permanent tombstone. */
export const SUBJECT_STATE_TYPE = "molis.subject-state.v1";
export interface ActionSubjectState { subject: ActionSubject; state: "active" | "archived" | "deleted" }
/** Host-only current owner control. Never serialized as an Action result. */
export interface ActionSubjectCurrentState extends ActionSubjectState {
  execution_session: Readonly<{ runtime_id: string; session_id: string }> | null;
}
export interface RetainedSubjectState {
  authority: RetainedActionAuthority;
  current(): ActionSubjectCurrentState;
}
export interface SubjectStateCapture {
  subject: ActionSubject;
  reader: ExactActionReference;
  source: ExactActionReference;
  accept(control: RetainedSubjectState): void;
}
const stateId = { type: "string", minLength: 1, maxLength: 200 } as const;
export const SUBJECT_STATE_INPUT_SCHEMA = { type: "object", properties: { subject_id: stateId }, required: ["subject_id"] } as const;
export const SUBJECT_STATE_OUTPUT_SCHEMA = { type: "object", properties: {
  subject: { type: "object", properties: { kind: stateId, id: stateId }, required: ["kind", "id"] },
  state: { enum: ["active", "archived", "deleted"] },
}, required: ["subject", "state"] };
export type { ActionSubject } from "./action-subject.js";
export interface ActionSubjectContext {
  subject: ActionSubject;
  revision: string;
  title: string;
  content: string;
  truncated: boolean;
  /**
   * Other objects the owner itself attaches this one to (a document's 「挂到…」 a Goal, any plugin's object), each by the kind its reader
   * declares. Left out when it keeps no such relation; placement lists these as kept elsewhere.
   */
  attached_to?: ActionSubject[];
  /** Where the person opens it: the workbench surface and item. Absent when the object has no page of its own. */
  open?: { surface: string; id: string };
  /**
   * Only for objects kept in the person's Home that belong to a project (a todo of that project): which project.
   * Objects stored in a project partition leave it out — the partition says where they are (specs/archive/work-placement §7.2).
   */
  project_id?: string | null;
  /** Opaque continuation for the same object revision, or null when the available content is complete. */
  next_cursor: string | null;
  /**
   * The page shape's `omitted` for text: with `truncated`, how many Unicode code points (the unit `page_size` counts) the owner
   * left out that no `next_cursor` returns. Absent when nothing was left out that way.
   */
  omitted?: number;
}
export interface SubjectContextRequest extends PageRequest { subject_id: string }
const id = { type: "string", minLength: 1 } as const;
export const ACTION_SUBJECT_SCHEMA = { type: "object", properties: { kind: id, id }, required: ["kind", "id"] } as const;
export const SUBJECT_CONTEXT_INPUT_SCHEMA = { type: "object", properties: { subject_id: id, ...PAGE_REQUEST_PROPERTIES }, required: ["subject_id"] } as const;
const required = { subject: ACTION_SUBJECT_SCHEMA, revision: id, title: { type: "string" }, content: { type: "string" },
  truncated: { type: "boolean" }, next_cursor: NEXT_CURSOR_SCHEMA };
const properties = { ...required, attached_to: { type: "array", items: ACTION_SUBJECT_SCHEMA }, omitted: OMITTED_SCHEMA };
const open = { type: "object", properties: { surface: { ...id, pattern: "^[a-zA-Z0-9_.-]+$" }, id }, required: ["surface", "id"] };
const belongsTo = { type: ["string", "null"], maxLength: 120 };
export const SUBJECT_CONTEXT_OUTPUT_SCHEMA = { type: "object", properties: { ...properties, open, project_id: belongsTo }, required: Object.keys(required) };
/** The v1 output before `open` was added: readers declared with it keep working. */
export const SUBJECT_CONTEXT_OUTPUT_SCHEMA_WITHOUT_OPEN = { type: "object", properties, required: Object.keys(required) };
/**
 * A reader of one object kind's context. `scope` is where its objects live: a project's (the default), or the
 * person's own Home (a calendar, personal notes), so personal work can read them back too. An object attached to nothing can omit `attached_to`.
 */
export function defineSubjectContextAction(capabilityId: string, kind: string, title: string, permissions: string[], scope: "project" | "home" = "project"): ActionDefinition<SubjectContextRequest, ActionSubjectContext> {
  return { capability_id: capabilityId, operation: "query", action: { title: `读取${/^[A-Za-z]/.test(title) ? " " : ""}${title}${/[A-Za-z]$/.test(title) ? " " : ""}的正文与关联`, description: "Read the requested subject’s current text, revision and actual links for explicit citation.",
    kind: "query", effect: "read", scope, scheduling: "concurrent", audiences: ["user", "agent", "workflow", "mcp", "plugin"], permissions, subject_kinds: [kind],
    input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE, input_schema: inputSchemaFor<SubjectContextRequest>()(SUBJECT_CONTEXT_INPUT_SCHEMA), output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA } };
}
/** A complete subject read. A provider offering pages uses the SDK's subjectContextPage. */
export function subjectContext(input: Omit<ActionSubjectContext, "truncated" | "next_cursor"> & { truncated?: boolean }): ActionSubjectContext {
  const { attached_to: attached, ...rest } = input;
  return { ...rest, next_cursor: null, truncated: input.truncated === true, ...(attached?.length ? { attached_to: uniqueSubjects(attached) } : {}) };
}

/** Each object once, in the order first named. */
function uniqueSubjects(subjects: readonly ActionSubject[]): ActionSubject[] {
  const seen = new Set<string>();
  return subjects.filter(subject => { const key = JSON.stringify([subject.kind, subject.id]); if (seen.has(key)) return false; seen.add(key); return true; })
    .map(({ kind, id }) => ({ kind, id }));
}

/**
 * The object a completed command created or changed, and its new revision, when the action says or shows it.
 * Only an action that is neither a query nor a navigation and names exactly one subject kind has one. Declared, `result_subject` names where the id (and revision) are in
 * the output. Undeclared, the rule is: the output itself when it has a string `id`, else its only top-level field that is an object
 * with a string `id`; the revision is that object's `version`, else its `revision`. When the output shows no such object, the input
 * decides: an input that has a string `id` names the object, with no revision. Nothing checks that this reads the right object, so
 * an action that writes should declare `result_subject` (docs/platform/PLUGIN-DEVELOPMENT.md).
 */
export function actionResultSubject(action: Pick<ActionDefinition["action"], "kind" | "subject_kinds" | "result_subject">, input: unknown, output: unknown):
  { subject: ActionSubject; revision: string | null } | null {
  if (action.kind === "query" || action.kind === "navigation" || action.subject_kinds.length !== 1) return null;
  const kind = action.subject_kinds[0]!;
  const at = actionDotPathValue;
  const token = (value: unknown): string | null => typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" && value ? value : null;
  if (action.result_subject) {
    const id = at(output, action.result_subject.id);
    return typeof id === "string" && id ? { subject: { kind, id }, revision: action.result_subject.revision ? token(at(output, action.result_subject.revision)) : null } : null;
  }
  // Undeclared: the output itself, or its one nested record, when it carries an id and a version or revision.
  const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) && typeof (value as Record<string, unknown>).id === "string" ? value as Record<string, unknown> : null;
  const nested = output && typeof output === "object" ? Object.values(output as Record<string, unknown>).map(record).filter(Boolean) : [];
  const found = record(output) ?? (nested.length === 1 ? nested[0]! : null);
  if (found) return { subject: { kind, id: String(found.id) }, revision: token(found.version ?? found.revision) };
  const named = record(input);
  return named ? { subject: { kind, id: String(named.id) }, revision: null } : null;
}

/**
 * The expected target revision a command's input declared for `expectedId` (`CORE-14`).
 * Declared, `input_subject` names the dot paths to the target id and expected revision in `input`.
 * Undeclared, falls back to `{ id, expected_revision }` or `{ id, expected_version }`.
 * Returns `undefined` when the target id does not match `expectedId` or no valid numeric/string revision is present.
 */
export function actionInputRevision(
  action: Pick<ActionDefinition["action"], "input_subject">,
  input: unknown,
  expectedId: string,
): string | number | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input) || !expectedId) return undefined;
  const at = actionDotPathValue;
  const rev = (value: unknown): string | number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value ? value : undefined;
  if (action.input_subject) {
    if (at(input, action.input_subject.id) !== expectedId) return undefined;
    return action.input_subject.expected_revision ? rev(at(input, action.input_subject.expected_revision)) : undefined;
  }
  const record = input as Record<string, unknown>;
  if (record.id !== expectedId) return undefined;
  return rev(record.expected_revision ?? record.expected_version);
}

/** An action that reads one object's context by the shared subject protocol. */
export function isSubjectReader(action: Pick<ActionDefinition["action"], "input_type" | "output_type">): boolean {
  return action.input_type === SUBJECT_REFERENCE_TYPE && action.output_type === SUBJECT_CONTEXT_TYPE;
}
/** Optional owner hint when the caller already knows which plugin or provider owns the object kind. */
export interface SubjectReaderOwnerFilter {
  readonly plugin_id?: string;
  readonly provider_id?: string;
}
/** What looking for the reader of one kind of object among the actions a caller discovered found. */
export type SubjectReaderLookup =
  /** Exactly one reader is available now. */
  | { found: "one"; view: ActionView }
  /** Readers are declared but none is available now: the first one, for its availability and its provider. */
  | { found: "unavailable"; view: ActionView }
  /** More than one is available: all available candidate readers are returned so callers/AI can disambiguate. */
  | { found: "ambiguous"; views: readonly ActionView[] }
  | { found: "none" };
/**
 * Every reader of `kind`'s objects (`isSubjectReader`, with `kind` in its `subject_kinds`), optionally narrowed to a known
 * owner (`plugin_id` or `provider_id`).
 */
export function findSubjectReaders(views: readonly ActionView[], kind: string, owner?: SubjectReaderOwnerFilter): ActionView[] {
  return views.filter(view => {
    if (!isSubjectReader(view.action) || !view.action.subject_kinds.includes(kind)) return false;
    if (owner?.provider_id !== undefined && view.provider.provider_id !== owner.provider_id) return false;
    if (owner?.plugin_id !== undefined && (view.provider.plugin_id ?? view.provider.provider_id) !== owner.plugin_id) return false;
    return true;
  });
}
/**
 * The reader of `kind`'s objects (`isSubjectReader`, with `kind` in its `subject_kinds`). When an optional `owner` is supplied,
 * other plugins declaring the same `kind` do not cause false ambiguity; when multiple readers remain available, all candidate
 * views are returned under `found: "ambiguous"`.
 */
export function findSubjectReader(views: readonly ActionView[], kind: string, owner?: SubjectReaderOwnerFilter): SubjectReaderLookup {
  const matches = findSubjectReaders(views, kind, owner);
  const available = matches.filter(view => view.availability.available);
  if (available.length > 1) return { found: "ambiguous", views: available };
  if (available[0]) return { found: "one", view: available[0] };
  return matches[0] ? { found: "unavailable", view: matches[0] } : { found: "none" };
}
