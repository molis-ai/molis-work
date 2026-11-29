import { inputSchemaFor } from "./action-input.js";
import type { ActionSubject } from "./action-subject.js";
import { ActionError } from "./action-errors.js";
import type { ActionCallContext, ActionClient, ActionDefinition, ActionReference, ActionView, ExactActionReference, RetainedActionAuthority } from "./actions.js";

export const SUBJECT_REFERENCE_TYPE = /* @version type.molis.subject-reference "molis.subject-reference.v{version}" */ "molis.subject-reference.v1";
export const SUBJECT_CONTEXT_TYPE = /* @version type.molis.subject-context "molis.subject-context.v{version}" */ "molis.subject-context.v1";
/** Current owner visibility; deleted means currently absent, not a permanent tombstone. */
export const SUBJECT_STATE_TYPE = /* @version type.molis.subject-state "molis.subject-state.v{version}" */ "molis.subject-state.v1";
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
export interface SubjectStateRequest { subject_id: string }
const stateId = { type: "string", minLength: 1, maxLength: 200 };
export const SUBJECT_STATE_INPUT_SCHEMA = { type: "object", properties: { subject_id: stateId }, required: ["subject_id"], additionalProperties: false };
export const SUBJECT_STATE_OUTPUT_SCHEMA = { type: "object", properties: {
  subject: { type: "object", properties: { kind: stateId, id: stateId }, required: ["kind", "id"], additionalProperties: false },
  state: { enum: ["active", "archived", "deleted"] },
}, required: ["subject", "state"], additionalProperties: false };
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
  /**
   * Where `content` starts in the object's whole text and how long that text is, in Unicode code points. A reader gives both when it reads a page
   * past the first (`offset` in its input; specs/project-knowledge §4.4); a reader that leaves them out gives only the first page.
   */
  offset?: number;
  length?: number;
}
/** What one reader call gives at most; a longer text is read page by page from `offset` by a reader that takes it. */
export const SUBJECT_CONTEXT_PAGE_CHARS = 32_000;
export interface SubjectContextRequest { subject_id: string; offset?: number }
const id = { type: "string", minLength: 1 } as const;
const position = { type: "integer", minimum: 0 } as const;
export const ACTION_SUBJECT_SCHEMA = { type: "object", properties: { kind: id, id }, required: ["kind", "id"], additionalProperties: false } as const;
export const SUBJECT_CONTEXT_INPUT_SCHEMA = { type: "object", properties: { subject_id: id, offset: position }, required: ["subject_id"], additionalProperties: false } as const;
const required = { subject: ACTION_SUBJECT_SCHEMA, revision: id, title: { type: "string", maxLength: 1000 }, content: { type: "string", maxLength: SUBJECT_CONTEXT_PAGE_CHARS },
  truncated: { type: "boolean" } };
const properties = { ...required, attached_to: { type: "array", maxItems: 100, items: ACTION_SUBJECT_SCHEMA } };
const paging = { offset: position, length: position };
const open = { type: "object", properties: { surface: { ...id, pattern: "^[a-zA-Z0-9_.-]+$" }, id }, required: ["surface", "id"], additionalProperties: false };
const belongsTo = { type: ["string", "null"], maxLength: 120 };
export const SUBJECT_CONTEXT_OUTPUT_SCHEMA = { type: "object", properties: { ...properties, open, project_id: belongsTo, ...paging }, required: Object.keys(required), additionalProperties: false };
/** The v1 output before `project_id` was added: readers declared with it keep working. */
export const SUBJECT_CONTEXT_OUTPUT_SCHEMA_WITHOUT_PROJECT = { type: "object", properties: { ...properties, open }, required: Object.keys(required), additionalProperties: false };
/** The v1 output before `open` was added: readers declared with it keep working. */
export const SUBJECT_CONTEXT_OUTPUT_SCHEMA_WITHOUT_OPEN = { type: "object", properties, required: Object.keys(required), additionalProperties: false };
/**
 * A reader of one object kind's context. `scope` is where its objects live: a project's (the default), or the
 * person's own Home (a calendar, personal notes), so personal work can read them back too. An object attached to nothing can omit `attached_to`.
 */
export function defineSubjectContextAction(capabilityId: string, version: number, kind: string, title: string, permissions: string[], scope: "project" | "home" = "project"): ActionDefinition<SubjectContextRequest, ActionSubjectContext> {
  return { capability_id: capabilityId, version: version, operation: "query", action: { title: `读取${/^[A-Za-z]/.test(title) ? " " : ""}${title}${/[A-Za-z]$/.test(title) ? " " : ""}的正文与关联`, description: `读取${title}的当前正文、版本及真实关联，供调用者明确引用。`,
    kind: "query", scope, scheduling: "concurrent", audiences: ["user", "agent", "workflow", "mcp", "plugin"], permissions, subject_kinds: [kind],
    input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE, input_schema: inputSchemaFor<SubjectContextRequest>()(SUBJECT_CONTEXT_INPUT_SCHEMA), output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA } };
}
/**
 * One page of an object's context. A reader that passes its own `request` reads from `request.offset` and says where the page
 * starts and how long the whole text is, so a long object is read page by page; without it the first page is all there is.
 */
export function subjectContext(input: Omit<ActionSubjectContext, "truncated" | "offset" | "length"> & { truncated?: boolean }, request?: Pick<SubjectContextRequest, "offset">): ActionSubjectContext {
  const requested = Math.max(0, Math.floor(request?.offset ?? 0));
  let length = 0, content = "";
  for (const character of input.content) {
    if (length >= requested && length < requested + SUBJECT_CONTEXT_PAGE_CHARS) content += character;
    length++;
  }
  const offset = Math.min(requested, length);
  // An object attached to nothing has no `attached_to`, not an empty one.
  const { attached_to: attached, ...rest } = input;
  return { ...rest, title: [...input.title].slice(0, 1000).join(""), content, truncated: input.truncated === true || offset + [...content].length < length,
    ...(attached?.length ? { attached_to: uniqueSubjects(attached) } : {}), ...(request ? { offset, length } : {}) };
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
  const at = (value: unknown, path: string): unknown => path.split(".").reduce<unknown>((node, key) => node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined, value);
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
  const at = (value: unknown, path: string): unknown =>
    path.split(".").reduce<unknown>((node, key) => node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined, value);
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
/** What looking for the reader of one kind of object among the actions a caller discovered found. */
export type SubjectReaderLookup =
  /** Exactly one reader is available now. */
  | { found: "one"; view: ActionView }
  /** Readers are declared but none is available now: the first one, for its availability and its provider. */
  | { found: "unavailable"; view: ActionView }
  /** More than one is available: the platform never picks one. */
  | { found: "ambiguous" }
  | { found: "none" };
/**
 * The reader of `kind`'s objects (`isSubjectReader`, with `kind` in its `subject_kinds`). The one lookup `resolveActionSubject` and the
 * origins of references (`materials.origins@1`) both use, so who owns an object never comes out two ways.
 */
export function findSubjectReader(views: readonly ActionView[], kind: string): SubjectReaderLookup {
  const matches = views.filter(view => isSubjectReader(view.action) && view.action.subject_kinds.includes(kind));
  const available = matches.filter(view => view.availability.available);
  if (available.length > 1) return { found: "ambiguous" };
  if (available[0]) return { found: "one", view: available[0] };
  return matches[0] ? { found: "unavailable", view: matches[0] } : { found: "none" };
}
/**
 * Protocol discovery confers no authority; invocation keeps the original caller and exact provider. A caller that already discovered
 * its directory in this request passes it, so the reader is found without discovering again.
 */
export async function resolveActionSubject(client: ActionClient, caller: ActionCallContext, subject: ActionSubject, directory?: readonly ActionView[]): Promise<{ context: ActionSubjectContext; reader: ActionReference }> {
  const lookup = findSubjectReader(directory ?? await client.discover(caller), subject.kind);
  if (lookup.found === "ambiguous") throw new ActionError("actions.subject_ambiguous", "有多个能力提供此对象上下文，不能任意选择提供方");
  if (lookup.found !== "one") {
    const state = lookup.found === "unavailable" ? lookup.view.availability : undefined;
    throw new ActionError(state && !state.available ? state.code : "actions.subject_unavailable", state && !state.available ? state.reason : "此对象尚未提供可读取的上下文");
  }
  const selected = lookup.view;
  const reader = { capability_id: selected.capability_id, version: selected.version, provider_id: selected.provider.provider_id };
  const context = await client.invoke(caller, reader, { subject_id: subject.id }) as ActionSubjectContext;
  if (context.subject.id !== subject.id || context.subject.kind !== subject.kind) throw new ActionError("actions.subject_mismatch", "对象上下文与当前选择不一致");
  return { context, reader };
}
