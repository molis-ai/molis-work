import { ActionError } from "./action-errors.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "./refresh.js";
import { bindActionHandler, inputSchemaFor } from "./action-input.js";
import { objectSchema as object } from "./object-schema.js";
import type { ActionDefinition, ActionExecutionContext, ActionHandlerBinding, ActionReference, ActionSchema } from "./actions.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "./action-subjects.js";
import type { ActionIntake } from "./item-intake.js";
import type { TextRef } from "./ui-text.js";

/** Content handoffs are one explicit workflow protocol, not a claim that every action returns text. */
export type WorkflowContentRole = "list" | "read" | "receive" | "create";
export interface WorkflowContentStation {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly role: WorkflowContentRole;
  readonly protocol: 1;
  /** `false` on every role of a station that only starts a run; a station that receives says nothing. */
  readonly receives?: false;
}
export interface WorkflowContentBinding {
  readonly provider_id: string;
  readonly actions: Readonly<Partial<Record<WorkflowContentRole, ActionReference>>>;
}
export interface WorkflowPayload {
  readonly title: string;
  readonly body: string;
  readonly url?: string | null;
  readonly source?: string | null;
  /** The object the content was read from, when the receiver may take that object itself instead of a copy (an Inbox entry for a Feed item). */
  readonly source_ref?: ActionSubject;
}
/** What a station made or received: its object (`kind` is the station's `subject_kind`) and its title. */
export interface WorkflowItemRef { readonly subject: ActionSubject; readonly title: string }
export interface WorkflowStartItem { readonly item_id: string; readonly title: string; readonly caption: string; readonly at: string | null }
export type WorkflowStartPosition = Pick<WorkflowStartItem, "at" | "item_id">;
export function workflowStartCursor(item: WorkflowStartPosition): string {
  return JSON.stringify([item.at, item.item_id]);
}
export function workflowStartPosition(cursor?: string | null): WorkflowStartPosition | undefined {
  if (cursor == null) return undefined;
  let key: unknown;
  try { key = JSON.parse(cursor); } catch { throw new ActionError("actions.input_invalid", "cursor"); }
  if (!Array.isArray(key) || key.length !== 2 || (key[0] !== null && typeof key[0] !== "string") || typeof key[1] !== "string") {
    throw new ActionError("actions.input_invalid", "cursor");
  }
  return { at: key[0], item_id: key[1] };
}

/** Newest dated items first, then the unique ID. The cursor remains usable after its item is removed. */
export function workflowStartPage(items: readonly WorkflowStartItem[], request: PageRequest, defaultSize: number): Page<WorkflowStartItem> {
  const size = request.page_size ?? defaultSize;
  if (!Number.isSafeInteger(size) || size < 1) throw new ActionError("actions.input_invalid", "page_size");
  const compare = (a: WorkflowStartPosition, b: WorkflowStartPosition) => {
    const first = a.at ?? "", second = b.at ?? "";
    if (first !== second) return first > second ? -1 : 1;
    return a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0;
  };
  const after = workflowStartPosition(request.cursor);
  const ordered = items.filter(item => !after || compare(item, after) > 0).sort(compare);
  const page = ordered.slice(0, size), last = page.at(-1);
  return { items: page, next_cursor: last && ordered.length > size ? workflowStartCursor(last) : null };
}

/** The version each role of the protocol is at now; a station declares every role at this version (the platform refuses another).
 * Until the first external install (contract phase one, `docs/system/CONTRACT-CHANGES.md` §3) a role changes shape at its current number;
 * after it, only by raising its own number here, so a saved reference to an older one stays pinned and reports why. */
export const WORKFLOW_CONTENT_VERSIONS = { list: 1, read: 1, receive: 1, create: 1 } as const;

/** The version each role's output format is at, maintained apart from the role's protocol number above. */
export const WORKFLOW_CONTENT_OUTPUT_VERSIONS = { list: 1, read: 1, receive: 1, create: 1 } as const;

export interface WorkflowReceiveInput extends WorkflowPayload {
  /** One delivery. A receiver makes one object for a request id and returns that same object when the id arrives again (a retry
   * after a crash or a lost race). The entry point that makes the delivery gives it, never a drafter or a model; who delivered is
   * read from the trusted call context (`caller.audience`), never from this input. 1 to 160 characters. */
  readonly request_id: string;
}

const text = { type: "string" } as const;
const nullableText = { type: ["string", "null"] } as const;
// The outputs stay erased: only the inputs are compared, and the exported type keeps no literal.
const item: ActionSchema = object({ subject: ACTION_SUBJECT_SCHEMA, title: text });
const startItem: ActionSchema = object({ item_id: { type: "string", minLength: 1 }, title: text, caption: text, at: nullableText });
const requestId = { type: "string", minLength: 1, maxLength: 160 } as const;
const payloadProperties = { title: text, body: text, url: nullableText, source: nullableText, source_ref: ACTION_SUBJECT_SCHEMA } as const;
const payload: ActionSchema = object(payloadProperties, ["title", "body"]);
export const WORKFLOW_CONTENT_SCHEMAS = {
  list: { input: inputSchemaFor<PageRequest>()(object(PAGE_REQUEST_PROPERTIES, [])), output: object({ items: { type: "array", items: startItem }, next_cursor: NEXT_CURSOR_SCHEMA }) },
  read: { input: inputSchemaFor<{ item_id: string }>()(object({ item_id: { type: "string", minLength: 1 } })), output: payload },
  receive: { input: inputSchemaFor<WorkflowReceiveInput>()(object({ ...payloadProperties, request_id: requestId }, ["title", "body", "request_id"])), output: item },
  create: { input: inputSchemaFor<{ title: string }>()(object({ title: text })), output: item },
} as const;

export interface WorkflowContentActions {
  readonly list: ActionDefinition<PageRequest, Page<WorkflowStartItem>>;
  readonly read: ActionDefinition<{ item_id: string }, WorkflowPayload>;
  readonly receive: ActionDefinition<WorkflowReceiveInput, WorkflowItemRef>;
  readonly create?: ActionDefinition<{ title: string }, WorkflowItemRef>;
}
/** A station that only starts a run (the 成果库: its versions are read, never written by a workflow). */
export type WorkflowSourceContentActions = Omit<WorkflowContentActions, "receive">;
/**
 * `create`: the station makes a blank one. `true` for a workflow only; with words (`{ title, title_text }`), it is also one of the kinds a
 * person makes new from a Goal (「从目标新建…」), so its `create` carries a blank intake (contract-design §2.3).
 */
export type WorkflowStationCreate = boolean | { readonly title: string; readonly title_text?: TextRef };
interface WorkflowStationSpec { id: string; title: string; icon: string; create?: WorkflowStationCreate; subject_kind: string;
  read_permissions: readonly string[]; write_permissions: readonly string[];
  /** `concurrent` for a station whose receive waits for a model (the next-step judgment) after saving: it then runs beside the project's queue. */
  receive_scheduling?: "concurrent" }

const ROLE_TITLE = { list: "可交接内容", read: "读取内容", receive: "接收内容", create: "新建空白内容" } as const;
const ROLE_SUMMARY = { list: "列出全部可选内容", read: "读取现有内容", receive: "写入交接内容", create: "创建空白内容" } as const;
const isQueryRole = (role: WorkflowContentRole) => role === "read" || role === "list";

/** Input types follow their role; each output format has its own independently maintained version. */
function roleTypes(role: WorkflowContentRole) {
  return { input_type: `molis.workflow.content.${role}.input.v${WORKFLOW_CONTENT_VERSIONS[role]}`, output_type: `molis.workflow.content.${role}.output.v${WORKFLOW_CONTENT_OUTPUT_VERSIONS[role]}` };
}

function roleStation(station: WorkflowStationSpec & { receive?: boolean }, role: WorkflowContentRole): WorkflowContentStation {
  return { id: station.id, title: station.title, icon: station.icon, role, protocol: 1, ...(station.receive === false ? { receives: false as const } : {}) };
}

/**
 * The intake a role declares (contract-design §2.3): `receive` takes a workflow's hand-in (`<station>.receive`), and a `create` with words is
 * a blank one a person makes (`<station>.create`). The author declares the station once; these come with it.
 */
function roleIntake(station: WorkflowStationSpec, role: WorkflowContentRole): ActionIntake | undefined {
  if (role === "receive") return { intake_id: `${station.id}.receive`, item_kind: station.subject_kind, accepts: [{ kind: "handoff" }] };
  if (role !== "create" || typeof station.create !== "object") return undefined;
  const { title, title_text } = station.create;
  return { intake_id: `${station.id}.create`, item_kind: station.subject_kind, title, ...(title_text ? { title_text } : {}), verb: "新建",
    describe: `新建一份空白的${title}`, accepts: [], examples: [] };
}

/** One role of one station, at the role's current version. Every station gets its roles from here, so a version moves for all of them at once. */
function defineRole<I, O>(station: WorkflowStationSpec & { receive?: boolean }, role: WorkflowContentRole): ActionDefinition<I, O> {
  const intake = roleIntake(station, role);
  const query = isQueryRole(role);
  return {
    capability_id: `${station.id}.content.${role}`, version: WORKFLOW_CONTENT_VERSIONS[role], operation: query ? "query" : "command",
    action: { title: `${station.title} · ${ROLE_TITLE[role]}`, description: `按工作流内容合同${ROLE_SUMMARY[role]}`,
      kind: query ? "query" : "operation", effect: query ? "read" : "local_write", scope: "project",
      ...(role === "receive" && station.receive_scheduling ? { scheduling: station.receive_scheduling } : {}),
      audiences: ["user", "agent", "workflow", "mcp"], subject_kinds: [station.subject_kind],
      permissions: query ? station.read_permissions : station.write_permissions,
      input_schema: WORKFLOW_CONTENT_SCHEMAS[role].input, output_schema: WORKFLOW_CONTENT_SCHEMAS[role].output,
      ...roleTypes(role), workflow_content: roleStation(station, role), ...(intake ? { intake } : {}),
    },
  };
}

/**
 * A plugin declares the protocol once; all consumers use these very definitions. `subject_kind` names the kind of object
 * the station's content is, the kind its subject reader reads back (`tests/workflow-station-kinds.test.ts`); a station id
 * is not an object kind. `receive: false` declares a station that only starts a run: workflows put it first and never hand
 * content to it.
 */
export function defineWorkflowContentActions(station: WorkflowStationSpec & { receive: false }): WorkflowSourceContentActions;
export function defineWorkflowContentActions(station: WorkflowStationSpec & { receive?: true }): WorkflowContentActions;
export function defineWorkflowContentActions(station: WorkflowStationSpec & { receive?: boolean }): WorkflowContentActions | WorkflowSourceContentActions {
  return { list: defineRole(station, "list"), read: defineRole(station, "read"),
    ...(station.receive === false ? {} : { receive: defineRole<WorkflowReceiveInput, WorkflowItemRef>(station, "receive") }),
    ...(station.create ? { create: defineRole<{ title: string }, WorkflowItemRef>(station, "create") } : {}) };
}

export interface WorkflowContentHandlers {
  list(input: PageRequest, caller: ActionExecutionContext): Page<WorkflowStartItem> | Promise<Page<WorkflowStartItem>>;
  read(input: { item_id: string }, caller: ActionExecutionContext): WorkflowPayload | Promise<WorkflowPayload>;
  receive?(input: WorkflowReceiveInput, caller: ActionExecutionContext): WorkflowItemRef | Promise<WorkflowItemRef>;
  create?(input: { title: string }, caller: ActionExecutionContext): WorkflowItemRef | Promise<WorkflowItemRef>;
}
function bindRole<I, O>(definition: ActionDefinition<I, O>, handler: ((input: I, caller: ActionExecutionContext) => O | Promise<O>) | undefined): ActionHandlerBinding {
  if (!handler) throw new Error(`工作流内容能力缺少实现：${definition.capability_id}`);
  return bindActionHandler(definition, handler);
}
export function bindWorkflowContentHandlers(definitions: WorkflowContentActions | WorkflowSourceContentActions, handlers: WorkflowContentHandlers): ActionHandlerBinding[] {
  const receive = "receive" in definitions ? definitions.receive : undefined;
  return [bindRole(definitions.list, handlers.list), bindRole(definitions.read, handlers.read),
    ...(receive ? [bindRole(receive, handlers.receive)] : []), ...(definitions.create ? [bindRole(definitions.create, handlers.create)] : [])];
}
