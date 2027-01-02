import { objectSchema as object } from "./shared-helpers.js";
import type { ActionAudience, ActionDefinition, ActionExecutionContext, ActionHandlerBinding, ActionSchema } from "./actions.js";
import { type PluginRefreshPolicy, NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "./refresh.js";
import { ACTION_SUBJECT_SCHEMA, inputSchemaFor, bindActionHandler, type ActionSubject } from "./action-types-meta.js";
import type { ActionIntake } from "./intake-file-types.js";
import { isRecord } from "./json.js";
import type { TextRef } from "./ui-surface-types.js";

// ── schema-fit.ts ──

/**
 * Whether an owner's schema keeps a protocol's shape, read for meaning rather than bytes: key order, added descriptions and annotations,
 * extra optional fields and an omitted optional `output_schema` do not matter. One check for the SDK (on a Manifest) and the platform's
 * services (on a directory), so every owner is held to the same reading.
 */
const branchesOf = (schema: Record<string, unknown>, key: "anyOf" | "oneOf" | "allOf"): Record<string, unknown>[] | undefined => {
  const value = schema[key];
  return Array.isArray(value) && value.length > 0 && value.every(isRecord) ? value : undefined;
};

const unionBranches = (schema: Record<string, unknown>): Record<string, unknown>[] | undefined =>
  branchesOf(schema, "anyOf") ?? branchesOf(schema, "oneOf");

function withCombinatorBase(base: Record<string, unknown>, branch: Record<string, unknown>, keys: readonly ("anyOf" | "oneOf" | "allOf")[]): Record<string, unknown> {
  const rest = { ...base };
  for (const key of keys) delete rest[key];
  return { ...rest, ...branch };
}

// A reader accepts every protocol argument and guarantees the common result fields. Owners may describe more fields or annotations.
function schemaFits(actual: unknown, expected: Record<string, unknown>, input: boolean): boolean {
  if (!isRecord(actual)) return false;
  const expUnion = unionBranches(expected);
  const actUnion = unionBranches(actual);
  if (expUnion) {
    if (input) {
      if (!expUnion.every(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["anyOf", "oneOf"]), true))) return false;
    } else if (actUnion) {
      if (!actUnion.every(actualBranch => {
        const mergedActual = withCombinatorBase(actual, actualBranch, ["anyOf", "oneOf"]);
        return expUnion.some(expectedBranch => schemaFits(mergedActual, withCombinatorBase(expected, expectedBranch, ["anyOf", "oneOf"]), false));
      })) return false;
    } else if (!expUnion.some(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["anyOf", "oneOf"]), false))) {
      return false;
    }
    return true;
  } else if (actUnion) {
    const merged = actUnion.map(branch => withCombinatorBase(actual, branch, ["anyOf", "oneOf"]));
    return input ? merged.some(branch => schemaFits(branch, expected, true)) : merged.every(branch => schemaFits(branch, expected, false));
  }
  const expAll = branchesOf(expected, "allOf");
  const actAll = branchesOf(actual, "allOf");
  if (expAll) {
    if (!input) {
      if (!expAll.every(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["allOf"]), false))) return false;
    } else if (actAll) {
      const mergedActual = actAll.map(branch => withCombinatorBase(actual, branch, ["allOf"]));
      const mergedExpected = expAll.map(branch => withCombinatorBase(expected, branch, ["allOf"]));
      if (!mergedActual.every(actualBranch => mergedExpected.some(expectedBranch => schemaFits(actualBranch, expectedBranch, true)))) return false;
    } else if (!expAll.some(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["allOf"]), true))) {
      return false;
    }
    return true;
  } else if (actAll) {
    const merged = actAll.map(branch => withCombinatorBase(actual, branch, ["allOf"]));
    return input ? merged.every(branch => schemaFits(branch, expected, true)) : merged.some(branch => schemaFits(branch, expected, false));
  }
  // Every input accepted by the protocol must fit the owner. For results, the inclusion runs the other way.
  const [offered, accepted] = input ? [expected, actual] : [actual, expected];
  for (const key of ["maxLength", "maximum", "maxItems", "maxProperties"]) {
    const limit = accepted[key], bound = offered[key];
    if (typeof limit === "number" && (typeof bound !== "number" || bound > limit)) return false;
  }
  for (const key of ["minLength", "minimum", "minItems", "minProperties"]) {
    const limit = accepted[key], bound = offered[key] ?? (key === "minimum" ? undefined : 0);
    if (typeof limit === "number" && (typeof bound !== "number" || bound < limit)) return false;
  }
  if (accepted.pattern !== undefined && accepted.pattern !== offered.pattern) return false;
  if (accepted.const !== undefined && accepted.const !== offered.const) return false;
  if (input && Array.isArray(actual.enum) && !Array.isArray(expected.enum) && !actual.enum.includes(expected.const)) return false;
  if (Array.isArray(expected.enum)) {
    if (!Array.isArray(actual.enum)) return false;
    const expectedSet = new Set(expected.enum);
    const actualSet = new Set(actual.enum);
    if (input ? !expected.enum.every(v => actualSet.has(v)) : !actual.enum.every(v => expectedSet.has(v))) return false;
  }
  if (expected.type !== undefined) {
    const declared = Array.isArray(actual.type) ? actual.type : [actual.type];
    const types = Array.isArray(expected.type) ? expected.type : [expected.type];
    if (!declared.length || !(input ? types.every(type => declared.includes(type)) : declared.every(type => types.includes(type)))) return false;
  }
  if (isRecord(expected.items) && !schemaFits(actual.items, expected.items, input)) return false;
  if (!isRecord(expected.properties)) return true;
  const properties = actual.properties;
  if (!isRecord(properties)) return false;
  const required = Array.isArray(expected.required) ? expected.required : [];
  const guaranteed = Array.isArray(actual.required) ? actual.required : [];
  if (input ? guaranteed.some(key => !required.includes(key)) : required.some(key => !guaranteed.includes(key))) return false;
  return Object.entries(expected.properties).every(([key, field]) => isRecord(field)
    && (!input && !required.includes(key) && !(key in properties) || schemaFits(properties[key], field, input)));
}

/** Structural protocol schema check: tolerates added descriptions/annotations and omitted optional `output_schema`. */
export function protocolSchemaFits(actual: unknown, expected: Record<string, unknown>, input: boolean): boolean {
  if (!input && actual === undefined) return true;
  return schemaFits(actual, expected, input);
}

// ── search-sources.ts ──

/**
 * How a plugin hands its searchable objects to the system search (specs/archive/system-search §5.1).
 * The plugin keeps its own store and rules; search only calls these declared actions with the caller's authority.
 */
export const SEARCH_ENTRIES_INPUT_TYPE = "molis.search.entries.window.v1";
export const SEARCH_ENTRIES_OUTPUT_TYPE = "molis.search.entries.page.v1";

/** Where the person opens an object: the Workbench plugin surface and the object's id inside it. */
export interface SearchOpenTarget { surface: string; id: string }
/** Static declaration read from the directory: which object kinds a source lists, and where each opens. */
export interface SearchSourceKind {
  kind: string;
  /** What an object of this kind is called, in English: models read it, and people do where `title_text` has no word. */
  title: string;
  /** The same name in the declaring plugin's own dictionary (the Workbench's for a platform source), shown to people in their language. One line, no arguments. */
  title_text?: TextRef;
  surface: string;
  /** The icon an object of this kind shows wherever the shell draws one (the SDK's `PLUGIN_ICON_NAMES`); none is a plain file (M8). */
  glyph?: string;
  /**
   * One of these can be waited for to change (`services.due.watch`): whenever one is created, changed or deleted here, its owner names it, by the
   * new version its command answers with (`result_subject`), by `removes_subject`, or by `subjects` in `services.ui.invalidate`. Left out, a person is told it cannot be watched yet.
   */
  watchable?: true;
}
/**
 * An action's `search_source` role: the kinds it lists. `refresh` is this source's own policy; declaring one (or a command that
 * invalidates `search`) tells the index the source announces its changes, so a listed revision is trusted until invalidated.
 */
export interface SearchSourceDeclaration {
  readonly kinds: readonly SearchSourceKind[];
  readonly refresh?: PluginRefreshPolicy;
}

export interface SearchEntriesInput { cursor: string | null; limit: number }
export interface SearchEntry {
  subject: ActionSubject;
  /** Owner's own version token; it changes whenever anything indexable of this object changes. Compared exactly. */
  revision: string;
  title: string;
  /** Plain text the owner allows to persist in the index; may be empty. */
  summary: string;
  updated_at: string | null;
  /**
   * `context`: search reads the object's content through the same provider's subject reader and indexes it.
   * `summary`: only title and summary are indexed; the content stays with its owner (encrypted or private).
   */
  content: "context" | "summary";
  open: SearchOpenTarget | null;
}
export interface SearchEntriesPage {
  entries: SearchEntry[];
  next_cursor: string | null;
  /** Changes whenever any entry of the collection is created, changed or removed. Fresh every call when unknown. */
  collection_revision?: string;
}

export const SEARCH_SURFACE_SCHEMA = { type: "string", minLength: 1, pattern: "^[a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+)*$" } as const;
const id = { type: "string", minLength: 1 };
const searchTextSchema = { type: "string" };
const searchNullableText = { type: ["string", "null"] } as const;
export const SEARCH_OPEN_TARGET_SCHEMA = { type: "object", properties: { surface: SEARCH_SURFACE_SCHEMA, id }, required: ["surface", "id"] };
const open = { anyOf: [{ type: "null" }, SEARCH_OPEN_TARGET_SCHEMA] };
export const SEARCH_ENTRIES_INPUT_SCHEMA = { type: "object", properties: { cursor: searchNullableText, limit: { type: "integer", minimum: 1 } },
  required: ["cursor", "limit"] } as const;
export const SEARCH_ENTRY_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, revision: { ...id }, title: searchTextSchema, summary: searchTextSchema,
  updated_at: searchNullableText, content: { enum: ["context", "summary"] }, open }, required: ["subject", "revision", "title", "summary", "updated_at", "content", "open"] };
export const SEARCH_ENTRIES_OUTPUT_SCHEMA = { type: "object", properties: { entries: { type: "array", items: SEARCH_ENTRY_SCHEMA },
  next_cursor: searchNullableText, collection_revision: { ...id } }, required: ["entries", "next_cursor"] };

/**
 * Who may list a source unless the owner narrows it. A source never reaches further than the owner's own reads:
 * content the plugin keeps for the local person (Shelf's clipboard history) is a separate source limited to `["user"]`.
 * The index is always built as the local person, so every source must be open to `user`.
 */
export const SEARCH_SOURCE_AUDIENCES: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp", "plugin"];

const metadata = (kinds: readonly SearchSourceKind[], title: string, permissions: readonly string[], scope: "home" | "project", audiences: readonly ActionAudience[]) => ({
  title, kind: "query" as const, effect: "read" as const, scope, scheduling: "concurrent" as const, audiences: [...audiences],
  permissions: [...permissions], subject_kinds: kinds.map(entry => entry.kind), search_source: { kinds: kinds.map(entry => ({ ...entry })) },
});

/** One declaration per source: which kinds it lists and where they open. Discovery confers no authority. */
export function defineSearchEntriesAction(capabilityId: string, kinds: readonly SearchSourceKind[], title: string, permissions: readonly string[],
  scope: "home" | "project" = "project", audiences: readonly ActionAudience[] = SEARCH_SOURCE_AUDIENCES): ActionDefinition<SearchEntriesInput, SearchEntriesPage> {
  return { capability_id: capabilityId, operation: "query", action: { ...metadata(kinds, `List searchable ${title}`, permissions, scope, audiences),
    description: "Page through the provider’s searchable entries by revision to build or refresh the index. Leave source data unchanged.",
    input_type: SEARCH_ENTRIES_INPUT_TYPE, output_type: SEARCH_ENTRIES_OUTPUT_TYPE, input_schema: inputSchemaFor<SearchEntriesInput>()(SEARCH_ENTRIES_INPUT_SCHEMA), output_schema: SEARCH_ENTRIES_OUTPUT_SCHEMA } };
}

export function isSearchEntriesSource(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === SEARCH_ENTRIES_INPUT_TYPE && action.output_type === SEARCH_ENTRIES_OUTPUT_TYPE;
}

/** Text a plain-text index may hold: control characters removed, whitespace folded, cut to `max` UTF-16 units; a cut between the two halves of a character drops the lone half. */
export function searchText(value: unknown, max?: number): string {
  const raw = typeof value === "string" ? value : value == null ? "" : String(value);
  // eslint-disable-next-line no-control-regex
  const normalized = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (max === undefined || normalized.length <= max) return normalized;
  const cut = normalized.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** FNV-1a over a list of strings; the same list always gives the same token. Pure, for any runtime. */
export function searchRevisionOf(parts: readonly string[]): string {
  let hash = 0x811c9dc5;
  let second = 0x01000193;
  for (const part of parts) {
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      hash = Math.imul(hash ^ code, 0x01000193) >>> 0;
      second = Math.imul(second ^ code, 0x5bd1e995) >>> 0;
    }
    hash = Math.imul(hash ^ 0x1f, 0x01000193) >>> 0;
    second = Math.imul(second ^ 0x1f, 0x5bd1e995) >>> 0;
  }
  return `${parts.length.toString(36)}-${hash.toString(36)}${second.toString(36)}`;
}

// ── workflow-content.ts ──

/** Content handoffs are one explicit workflow protocol, not a claim that every action returns text. */
export type WorkflowContentRole = "list" | "read" | "receive" | "create" | "append" | "summary" | "pictures";
export interface WorkflowContentStation {
  readonly id: string;
  readonly title: string;
  readonly title_text?: TextRef;
  readonly icon: string;
  readonly role: WorkflowContentRole;
  readonly protocol: 1;
  /** On every role: `false`, the station only starts a run; `"table"`, it receives nothing but tables (CSV). One that receives any text says nothing. */
  readonly receives?: false | "table";
}
/** Whether what a person reads (a message, a note, an event) can be handed to this station. A table goes to a `"table"` station from whoever has one and names it. */
export const receivesText = (station: WorkflowContentStation | undefined): boolean => station?.role === "receive" && station.receives !== "table";
export interface WorkflowPayload {
  readonly title: string;
  readonly body: string;
  readonly url?: string | null;
  readonly source?: string | null;
  /** The object the content was read from, when the receiver may take that object itself instead of a copy (an Inbox entry for a Feed item). */
  readonly source_ref?: ActionSubject;
}
/** What a station made or received: its object (`kind` is the station's `subject_kind`) and its title. */
export interface WorkflowCreateInput { title: string; request_id?: string }
export interface WorkflowItemRef { readonly subject: ActionSubject; readonly title: string }
/** `at` orders the list: when the station took the item in or last changed it. `published_at` is when the item's own source says it was
 * published, given only by a station that keeps that date and only where it has one. */
export interface WorkflowStartItem { readonly item_id: string; readonly title: string; readonly caption: string; readonly at: string | null; readonly published_at?: string }
export type WorkflowStartPosition = Pick<WorkflowStartItem, "at" | "item_id">;
/** The version each role of the protocol is at now; a station declares every role at this version (the platform refuses another).
 * Until the first external install (contract phase one, `docs/system/CONTRACT-CHANGES.md` §3) a role changes shape at its current number;
 * after it, only by raising its own number here, so a saved reference to an older one stays pinned and reports why. */
export const WORKFLOW_CONTENT_VERSIONS = { list: 1, read: 1, receive: 1, create: 1, append: 1, summary: 1, pictures: 1 } as const;

/** The version each role's output format is at, maintained apart from the role's protocol number above. */
export const WORKFLOW_CONTENT_OUTPUT_VERSIONS = { list: 1, read: 1, receive: 1, create: 1, append: 1, summary: 1, pictures: 1 } as const;

export interface WorkflowReceiveInput extends WorkflowPayload {
  /** One delivery. A receiver makes one object for a request id and returns that same object when the id arrives again with the same content (a
   * retry after a crash or a lost race); with other content it may refuse (`actions.request_reused`). The entry point that makes the delivery gives it, never a drafter or a model; who delivered is
   * read from the trusted call context (`caller.audience`), never from this input. 1 to 160 characters. */
  readonly request_id: string;
}

/** One column of the rows handed over: `key` says which one it is whatever it is called, `title` is its name now. */
export interface WorkflowAppendColumn { readonly key: string; readonly title: string;
  /** Filled in when the item has this column; without it, a column the item lacks is added. */
  readonly optional?: boolean }
/**
 * Rows for an item the station already has. Each row says which thing it is (`key`): a row whose key the item holds is left out, so the same
 * delivery may be sent again, and one missed while the station was away can be made up later. What the item holds stays as it is.
 */
export interface WorkflowAppendInput {
  readonly item_id: string;
  readonly columns: readonly WorkflowAppendColumn[];
  /** Cells in the order of `columns`. */
  readonly rows: readonly { readonly key: string; readonly cells: readonly string[] }[];
}
export interface WorkflowAppendResult extends WorkflowItemRef { readonly added: number; readonly skipped: number }

/** Which table to add up, and by which of its columns (`key`) to group. Without `by` only the columns and the whole are answered. */
export interface WorkflowSummaryInput extends PageRequest { readonly item_id: string; readonly by?: string }
/** `numeric`: the column can be added up. */
export interface WorkflowSummaryColumn { readonly key: string; readonly title: string; readonly numeric: boolean }
/** What each numeric column adds up to, as an exact decimal; null when no cell of it holds a number. */
export interface WorkflowSummaryFigures { readonly row_count: number; readonly sums: readonly { readonly key: string; readonly sum: string | null }[] }
/** A table's own figures, worked out by its owner in code. Groups come in the order the table first says each value. */
export interface WorkflowSummary extends WorkflowSummaryFigures {
  readonly title: string;
  readonly columns: readonly WorkflowSummaryColumn[];
  readonly groups: Page<WorkflowSummaryFigures & { readonly value: string }> | null;
}

/** One picture an item holds itself: its words and its bytes as Base64. */
export interface WorkflowPicture { readonly alt: string; readonly media_type: string; readonly data: string }
/** `linked`: how many more the item only shows from a web address. They are not fetched. */
export interface WorkflowPictures { readonly title: string; readonly pictures: readonly WorkflowPicture[]; readonly linked: number }

const workflowText = { type: "string" } as const;
const workflowNullableText = { type: ["string", "null"] } as const;
// The outputs stay erased: only the inputs are compared, and the exported type keeps no literal.
const item: ActionSchema = object({ subject: ACTION_SUBJECT_SCHEMA, title: workflowText });
const startItem: ActionSchema = object({ item_id: { type: "string", minLength: 1 }, title: workflowText, caption: workflowText, at: workflowNullableText, published_at: workflowText }, ["item_id", "title", "caption", "at"]);
const requestId = { type: "string", minLength: 1, maxLength: 160 } as const;
const payloadProperties = { title: workflowText, body: workflowText, url: workflowNullableText, source: workflowNullableText, source_ref: ACTION_SUBJECT_SCHEMA } as const;
const payload: ActionSchema = object(payloadProperties, ["title", "body"]);
const figures = { row_count: { type: "integer", minimum: 0 }, sums: { type: "array", items: object({ key: { type: "string", minLength: 1 }, sum: workflowNullableText }) } } as const;
export const WORKFLOW_CONTENT_SCHEMAS = {
  list: { input: inputSchemaFor<PageRequest>()(object(PAGE_REQUEST_PROPERTIES, [])), output: object({ items: { type: "array", items: startItem }, next_cursor: NEXT_CURSOR_SCHEMA }) },
  read: { input: inputSchemaFor<{ item_id: string }>()(object({ item_id: { type: "string", minLength: 1 } })), output: payload },
  receive: { input: inputSchemaFor<WorkflowReceiveInput>()(object({ ...payloadProperties, request_id: requestId }, ["title", "body", "request_id"])), output: item },
  create: { input: inputSchemaFor<WorkflowCreateInput>()(object({ title: workflowText, request_id: requestId }, ["title"])), output: item },
  append: { input: inputSchemaFor<WorkflowAppendInput>()(object({ item_id: { type: "string", minLength: 1 },
    columns: { type: "array", minItems: 1, items: object({ key: { type: "string", minLength: 1 }, title: workflowText, optional: { type: "boolean" } }, ["key", "title"]) },
    rows: { type: "array", items: object({ key: { type: "string", minLength: 1, maxLength: 200 }, cells: { type: "array", items: workflowText } }) } })),
  output: object({ subject: ACTION_SUBJECT_SCHEMA, title: workflowText, added: { type: "integer", minimum: 0 }, skipped: { type: "integer", minimum: 0 } }) as ActionSchema },
  summary: { input: inputSchemaFor<WorkflowSummaryInput>()(object({ item_id: { type: "string", minLength: 1 }, by: { type: "string", minLength: 1 }, ...PAGE_REQUEST_PROPERTIES }, ["item_id"])),
    output: object({ title: workflowText, columns: { type: "array", items: object({ key: { type: "string", minLength: 1 }, title: workflowText, numeric: { type: "boolean" } }) }, ...figures,
      groups: { anyOf: [{ type: "null" }, object({ items: { type: "array", items: object({ value: workflowText, ...figures }) }, next_cursor: NEXT_CURSOR_SCHEMA })] } }) as ActionSchema },
  pictures: { input: inputSchemaFor<{ item_id: string }>()(object({ item_id: { type: "string", minLength: 1 } })),
    output: object({ title: workflowText, pictures: { type: "array", items: object({ alt: workflowText, media_type: workflowText, data: workflowText }) }, linked: { type: "integer", minimum: 0 } }) as ActionSchema },
} as const;

export interface WorkflowContentActions {
  readonly list: ActionDefinition<PageRequest, Page<WorkflowStartItem>>;
  readonly read: ActionDefinition<{ item_id: string }, WorkflowPayload>;
  readonly receive: ActionDefinition<WorkflowReceiveInput, WorkflowItemRef>;
  readonly create?: ActionDefinition<WorkflowCreateInput, WorkflowItemRef>;
  readonly append?: ActionDefinition<WorkflowAppendInput, WorkflowAppendResult>;
  readonly summary?: ActionDefinition<WorkflowSummaryInput, WorkflowSummary>;
  readonly pictures?: ActionDefinition<{ item_id: string }, WorkflowPictures>;
}
/** A station that only starts a run (the 成果库: its versions are read, never written by a workflow). */
export type WorkflowSourceContentActions = Omit<WorkflowContentActions, "receive">;
/**
 * `create`: the station makes a blank one. `true` for a workflow only; with words (`{ title, title_text }`), it is also one of the kinds a
 * person makes new from a Goal (「从目标新建…」), so its `create` carries a blank intake (contract-design §2.3).
 */
export type WorkflowStationCreate = boolean | { readonly title: string; readonly title_text?: TextRef };
interface WorkflowStationSpec { id: string; title: string; icon: string; create?: WorkflowStationCreate; subject_kind: string;
  /** `false`: the station only starts a run. `"table"`: `body` must be a table as CSV, so what people write is never offered to it. */
  receive?: boolean | "table";
  /** What a person reads for `title`, from the plugin's dictionary. Left out, a station called what its `create` is called uses those words. */
  title_text?: TextRef;
  /** The station's items are tables: it takes rows for one it already has. */
  append?: true;
  /** The station's items are tables: it adds one up, whole or by one of its columns. */
  summary?: true;
  /** The station's items can hold pictures: it hands out the ones in an item. */
  pictures?: true;
  read_permissions: readonly string[]; write_permissions: readonly string[];
  /** `concurrent` for a station whose receive waits for a model (the next-step judgment) after saving: it then runs beside the project's queue. */
  receive_scheduling?: "concurrent" }

const ROLE_TITLE = { list: "List available content", read: "Read content", receive: "Receive content", create: "Create blank content", append: "Append rows", summary: "Add up a table", pictures: "Read the pictures in an item" } as const;
const ROLE_SUMMARY = {
  list: "List all content this provider offers for workflow handoff. at is when the provider took the item in or last changed it. published_at is when the item's source says it was published, present only where that date is kept.",
  read: "Read existing content for a workflow by its exact reference.",
  receive: "Write incoming workflow content at the receiving station.",
  create: "Create empty content for the workflow at this station.",
  append: "Add rows to an item this station already has. Match columns by key or title, and add required columns it lacks. Skip a row whose key is already there.",
  summary: "Count a table's rows and add up its number columns exactly, without a model. With by, a column key, also page through the same figures for each value of that column.",
  pictures: "Read the pictures an item holds, as Base64 with their captions. Pictures shown from a web address are only counted.",
} as const;
const RECEIVE_TABLE_SUMMARY = "Write an incoming table at the receiving station. body is CSV whose first line names the columns, never prose.";
/** The roles that only read; every other one writes at its station. */
export const isWorkflowQueryRole = (role: WorkflowContentRole): boolean => role === "read" || role === "list" || role === "summary" || role === "pictures";

/** Input types follow their role; each output format has its own independently maintained version. */
function roleTypes(role: WorkflowContentRole) {
  return { input_type: `molis.workflow.content.${role}.input.v${WORKFLOW_CONTENT_VERSIONS[role]}`, output_type: `molis.workflow.content.${role}.output.v${WORKFLOW_CONTENT_OUTPUT_VERSIONS[role]}` };
}

function roleStation(station: WorkflowStationSpec, role: WorkflowContentRole): WorkflowContentStation {
  const title_text = station.title_text ?? (typeof station.create === "object" && station.create.title === station.title ? station.create.title_text : undefined);
  return { id: station.id, title: station.title, ...(title_text ? { title_text } : {}), icon: station.icon, role, protocol: 1, ...(station.receive === false || station.receive === "table" ? { receives: station.receive } : {}) };
}

/**
 * The intake a role declares (contract-design §2.3): `receive` takes a workflow's hand-in (`<station>.receive`), and a `create` with words is
 * a blank one a person makes (`<station>.create`). The author declares the station once; these come with it.
 */
function roleIntake(station: WorkflowStationSpec, role: WorkflowContentRole): ActionIntake | undefined {
  if (role === "receive") return { intake_id: `${station.id}.receive`, item_kind: station.subject_kind, accepts: [{ kind: "handoff" }] };
  if (role !== "create" || typeof station.create !== "object") return undefined;
  const { title, title_text } = station.create;
  return { intake_id: `${station.id}.create`, item_kind: station.subject_kind, title, ...(title_text ? { title_text } : {}), verb: "New", verb_text: { key: "common.intake.new" },
    describe: `Create a blank ${title}`, accepts: [], examples: [] };
}

/** One role of one station, at the role's current version. Every station gets its roles from here, so a version moves for all of them at once. */
function defineRole<I, O>(station: WorkflowStationSpec, role: WorkflowContentRole): ActionDefinition<I, O> {
  const intake = roleIntake(station, role);
  const query = isWorkflowQueryRole(role);
  return {
    capability_id: `${station.id}.content.${role}`, operation: query ? "query" : "command",
    action: { title: `${station.title} · ${ROLE_TITLE[role]}`, description: role === "receive" && station.receive === "table" ? RECEIVE_TABLE_SUMMARY : ROLE_SUMMARY[role],
      kind: query ? "query" : "operation", effect: query ? "read" : "local_write", scope: "project",
      ...(role === "receive" && station.receive_scheduling ? { scheduling: station.receive_scheduling } : {}),
      // Picture bytes are for the plugin that places them: a model would only be handed long Base64.
      audiences: role === "pictures" ? ["user", "workflow"] : ["user", "agent", "workflow", "mcp"], subject_kinds: [station.subject_kind],
      permissions: query ? station.read_permissions : station.write_permissions,
      input_schema: WORKFLOW_CONTENT_SCHEMAS[role].input, output_schema: WORKFLOW_CONTENT_SCHEMAS[role].output,
      ...roleTypes(role), workflow_content: roleStation(station, role), ...(intake ? { intake } : {}), ...(role === "list" ? { result_items: { list: "items", id: "item_id", title: "title" } } : {}),
      ...(role === "read" || role === "summary" || role === "pictures" ? { input_subject: { id: "item_id" } } : {}),
    },
  };
}

/**
 * A plugin declares the protocol once; all consumers use these very definitions. `subject_kind` names the kind of object
 * the station's content is, the kind its subject reader reads back (`tests/workflow-content-actions.test.ts`); a station id
 * is not an object kind. `receive: false` declares a station that only starts a run: workflows put it first and never hand
 * content to it. `receive: "table"` declares one that takes only tables.
 */
export function defineWorkflowContentActions(station: WorkflowStationSpec & { receive: false }): WorkflowSourceContentActions;
export function defineWorkflowContentActions(station: WorkflowStationSpec & { receive?: true | "table" }): WorkflowContentActions;
export function defineWorkflowContentActions(station: WorkflowStationSpec): WorkflowContentActions | WorkflowSourceContentActions {
  return { list: defineRole(station, "list"), read: defineRole(station, "read"),
    ...(station.receive === false ? {} : { receive: defineRole<WorkflowReceiveInput, WorkflowItemRef>(station, "receive") }),
    ...(station.create ? { create: defineRole<WorkflowCreateInput, WorkflowItemRef>(station, "create") } : {}),
    ...(station.append ? { append: defineRole<WorkflowAppendInput, WorkflowAppendResult>(station, "append") } : {}),
    ...(station.summary ? { summary: defineRole<WorkflowSummaryInput, WorkflowSummary>(station, "summary") } : {}),
    ...(station.pictures ? { pictures: defineRole<{ item_id: string }, WorkflowPictures>(station, "pictures") } : {}) };
}

export interface WorkflowContentHandlers {
  list(input: PageRequest, caller: ActionExecutionContext): Page<WorkflowStartItem> | Promise<Page<WorkflowStartItem>>;
  read(input: { item_id: string }, caller: ActionExecutionContext): WorkflowPayload | Promise<WorkflowPayload>;
  receive?(input: WorkflowReceiveInput, caller: ActionExecutionContext): WorkflowItemRef | Promise<WorkflowItemRef>;
  create?(input: WorkflowCreateInput, caller: ActionExecutionContext): WorkflowItemRef | Promise<WorkflowItemRef>;
  append?(input: WorkflowAppendInput, caller: ActionExecutionContext): WorkflowAppendResult | Promise<WorkflowAppendResult>;
  summary?(input: WorkflowSummaryInput, caller: ActionExecutionContext): WorkflowSummary | Promise<WorkflowSummary>;
  pictures?(input: { item_id: string }, caller: ActionExecutionContext): WorkflowPictures | Promise<WorkflowPictures>;
}
function bindRole<I, O>(definition: ActionDefinition<I, O>, handler: ((input: I, caller: ActionExecutionContext) => O | Promise<O>) | undefined): ActionHandlerBinding {
  if (!handler) throw new Error(`Missing workflow content handler for ${definition.capability_id}`);
  return bindActionHandler(definition, handler);
}
export function bindWorkflowContentHandlers(definitions: WorkflowContentActions | WorkflowSourceContentActions, handlers: WorkflowContentHandlers): ActionHandlerBinding[] {
  const receive = "receive" in definitions ? definitions.receive : undefined;
  return [bindRole(definitions.list, handlers.list), bindRole(definitions.read, handlers.read),
    ...(receive ? [bindRole(receive, handlers.receive)] : []), ...(definitions.create ? [bindRole(definitions.create, handlers.create)] : []),
    ...("append" in definitions && definitions.append ? [bindRole(definitions.append, handlers.append)] : []),
    ...("summary" in definitions && definitions.summary ? [bindRole(definitions.summary, handlers.summary)] : []),
    ...("pictures" in definitions && definitions.pictures ? [bindRole(definitions.pictures, handlers.pictures)] : [])];
}
