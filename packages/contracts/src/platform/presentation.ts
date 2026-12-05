import { ActionError } from "./action-errors.js";
import { collectPages, NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "./refresh.js";
import type { ActionAudience, ActionDefinition, ActionExecutionContext, ActionHandlerBinding } from "./actions.js";
import { bindActionHandler, inputSchemaFor } from "./action-input.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "./action-subjects.js";
import { TEXT_REF_SCHEMA, type TextRef } from "./ui-text.js";

export * from "./presentation-declaration.js";

/** A `judgment` value: the owner's call on the thing. `reason` may be a `literal`: a sentence the owner writes (a-section §2.4). */
export interface PresentationJudgment {
  readonly label: TextRef;
  readonly reason?: TextRef;
}
/** A `held_in` value: whether the thing is the project's or the person's own, given by the owner from its real relation. Not `scope`. */
export type PresentationHeldIn = "project" | "personal";

// ---- values: what the owner gives, each time it is asked ------------------------------------------------------------------------

export const PRESENTATION_VALUES_INPUT_TYPE = "molis.presentation.values.request.v1";
export const PRESENTATION_VALUES_OUTPUT_TYPE = "molis.presentation.values.v1";

/**
 * `forbidden`: the caller may not read it now; `deleted`: it is gone; `stale`: the owner cannot read it this moment and gives the last
 * values it read, with `read_at`, so the page writes 「x 分钟前的值」 and never shows them as current (IUI-10).
 */
export const PRESENTATION_VALUE_STATES = ["ok", "forbidden", "deleted", "stale"] as const;
export type PresentationValueState = (typeof PRESENTATION_VALUE_STATES)[number];

export interface PresentationValuesInput { subjects: ActionSubject[]; fields: string[] }
export interface PresentationValueItem {
  subject: ActionSubject;
  revision: string;
  state: PresentationValueState;
  /** Field key → value, only the fields asked for; none for `forbidden` and `deleted`. */
  values?: Record<string, unknown>;
  /** When these values were read. A `stale` item always has it. */
  read_at?: string;
}
export interface PresentationValues { items: PresentationValueItem[] }

const SUBJECTS = { type: "array", items: ACTION_SUBJECT_SCHEMA, minItems: 1 } as const;
const FIELD_KEYS = { type: "array", items: { type: "string", minLength: 1 } } as const;
export const PRESENTATION_VALUES_INPUT_SCHEMA = { type: "object", properties: { subjects: SUBJECTS, fields: FIELD_KEYS }, required: ["subjects", "fields"] } as const;
const VALUE_ITEM = { type: "object", required: ["subject", "revision", "state"], properties: {
  subject: ACTION_SUBJECT_SCHEMA, revision: { type: "string", minLength: 1 }, state: { type: "string", enum: PRESENTATION_VALUE_STATES },
  values: { type: "object" }, read_at: { type: "string", format: "date-time" } } } as const;
export const PRESENTATION_VALUES_OUTPUT_SCHEMA = { type: "object", required: ["items"],
  properties: { items: { type: "array", items: VALUE_ITEM } } } as const;

/** Who may read the values unless the owner narrows it: the composition service and a page ask as the caller, an external Agent reads the text form. */
export const PRESENTATION_VALUES_AUDIENCES: readonly ActionAudience[] = ["user", "plugin", "agent", "mcp"];

/** The owner's values for its objects of these kinds, read with the caller's authority each time, so a revoked, deleted or unreadable object shows as such (IUI-09). */
export function definePresentationValuesAction(capabilityId: string, version: number, kinds: readonly string[], title: string, permissions: readonly string[],
  scope: "project" | "home" = "project", audiences: readonly ActionAudience[] = PRESENTATION_VALUES_AUDIENCES): ActionDefinition<PresentationValuesInput, PresentationValues> {
  return { capability_id: capabilityId, version, operation: "query", action: { title, kind: "query", scope, effect: "read", scheduling: "concurrent", audiences: [...audiences],
    description: "按调用方此刻的授权读取这些对象要显示的字段；读不了、已删除、此刻读不到的如实给出状态；不修改数据。",
    permissions: [...permissions], subject_kinds: [...kinds], input_type: PRESENTATION_VALUES_INPUT_TYPE, output_type: PRESENTATION_VALUES_OUTPUT_TYPE,
    execution: { cost: "none" }, input_schema: inputSchemaFor<PresentationValuesInput>()(PRESENTATION_VALUES_INPUT_SCHEMA), output_schema: PRESENTATION_VALUES_OUTPUT_SCHEMA } };
}

export function isPresentationValuesAction(action: { input_type?: string; output_type?: string; execution?: { cost?: string } }): boolean {
  return action.input_type === PRESENTATION_VALUES_INPUT_TYPE && action.output_type === PRESENTATION_VALUES_OUTPUT_TYPE && action.execution?.cost === "none";
}

/** What the owner answers, kept to what was asked: only the asked fields, and nothing but the state for an object the caller may not read or that is gone. */
function answered(input: PresentationValuesInput, output: PresentationValues): PresentationValues {
  const asked = new Set(input.fields);
  return { items: output.items.map(({ values, read_at, ...item }) => item.state === "forbidden" || item.state === "deleted" ? item
    : { ...item, ...(values ? { values: Object.fromEntries(Object.entries(values).filter(([key]) => asked.has(key))) } : {}), ...(read_at ? { read_at } : {}) }) };
}

/** Bind the owner's reader: it answers for the subjects asked, and the helper drops whatever it gives beyond the fields asked or for an object the caller cannot see. */
export function bindPresentationValuesHandler(definition: ActionDefinition<PresentationValuesInput, PresentationValues>,
  read: (input: PresentationValuesInput, caller: ActionExecutionContext) => PresentationValues | Promise<PresentationValues>,
  availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => answered(input, await read(input, caller)), availability ? { availability } : undefined);
}

// ---- overview: the plugin as a whole --------------------------------------------------------------------------------------------

export const PRESENTATION_OVERVIEW_OUTPUT_TYPE = "molis.presentation.overview.v1";

/** `summary` has no owner: the service binds the action's provider from the directory. `start` picks among the declaration's `start`. */
export interface PresentationOverview {
  summary: TextRef;
  subjects: ActionSubject[];
  start: Array<{ capability_id: string; version: number }>;
  /** How far the plugin's own work has come, as a short tree of its objects (the project's first page shows it under `title`). Optional. */
  outline?: PresentationOutline;
  /** A few sentences that say where the project stands, for the head of the project's first page. Optional. */
  lede?: PresentationLede;
}

/**
 * Sentences a plugin wrote and keeps (their versions, bases and revisions stay in its own page, which the page's label opens). They
 * are stored words, shown as they are and never translated. `as_of` is when this writing was last saved.
 */
export interface PresentationLede {
  /** What this writing is called, with its version: "简报 · 第 12 版". */
  label: TextRef;
  as_of?: string;
  /** In reading order; none when nothing has been written yet. */
  sentences: PresentationLedeSentence[];
  /** With no sentences: one line that says so, and the words of the button that opens the plugin's page to write them. */
  invite?: { text: TextRef; action: TextRef };
}
export interface PresentationLedeSentence {
  text: string;
  /** The plugins whose content the sentence stands on, by plugin id: the page numbers them where it lists its sources. */
  sources?: string[];
  /** `yours`: something in it waits for the person. `changed`: it differs from the version before. `gap`: something it stands on cannot be read now. */
  mark?: "yours" | "changed" | "gap";
}

/**
 * A plugin's own objects as a two-level tree, in the order to read them: a node at depth 1 belongs to the nearest node at depth 0
 * before it. `progress` is a real count the owner holds (children done of children), never an estimate. Every object is read like any
 * other the overview names: by its declared presentation, with the caller's authority; one the caller cannot read is left out.
 */
export interface PresentationOutline {
  title: TextRef;
  nodes: PresentationOutlineNode[];
}
export interface PresentationOutlineNode {
  subject: ActionSubject;
  depth: 0 | 1;
  progress?: { done: number; total: number };
}

const ACTION_TARGET = { type: "object", required: ["capability_id", "version"], properties: {
  capability_id: { type: "string", minLength: 1 }, version: { type: "integer", minimum: 1 } } } as const;
const OUTLINE_PROGRESS = { type: "object", required: ["done", "total"], properties: {
  done: { type: "integer", minimum: 0 }, total: { type: "integer", minimum: 1 } } } as const;
export const PRESENTATION_OUTLINE_NODE_SCHEMA = { type: "object", required: ["subject", "depth"], properties: {
  subject: ACTION_SUBJECT_SCHEMA, depth: { enum: [0, 1] }, progress: OUTLINE_PROGRESS } } as const;
const PRESENTATION_OUTLINE_SCHEMA = { type: "object", required: ["title", "nodes"], properties: {
  title: TEXT_REF_SCHEMA, nodes: { type: "array", items: PRESENTATION_OUTLINE_NODE_SCHEMA } } } as const;
const LEDE_SENTENCE = { type: "object", required: ["text"], properties: {
  text: { type: "string", minLength: 1, pattern: "\\S" },
  sources: { type: "array", uniqueItems: true, items: { type: "string", minLength: 1 } },
  mark: { enum: ["yours", "changed", "gap"] } } } as const;
export const PRESENTATION_LEDE_SENTENCES_SCHEMA = { type: "array", items: LEDE_SENTENCE } as const;
const PRESENTATION_LEDE_SCHEMA = { type: "object", required: ["label", "sentences"], properties: {
  label: TEXT_REF_SCHEMA, as_of: { type: "string", format: "date-time" }, sentences: PRESENTATION_LEDE_SENTENCES_SCHEMA,
  invite: { type: "object", required: ["text", "action"], properties: { text: TEXT_REF_SCHEMA, action: TEXT_REF_SCHEMA } } } } as const;
/** Fixed by the platform: the action a declaration's `overview` names carries exactly these two schemas (SSC-18). */
export const PRESENTATION_OVERVIEW_INPUT_SCHEMA = { type: "object", properties: PAGE_REQUEST_PROPERTIES } as const;
export const PRESENTATION_OVERVIEW_OUTPUT_SCHEMA = { type: "object", required: ["summary", "items", "next_cursor", "start"], properties: {
  summary: TEXT_REF_SCHEMA,
  items: { type: "array", items: ACTION_SUBJECT_SCHEMA }, next_cursor: NEXT_CURSOR_SCHEMA,
  start: { type: "array", items: ACTION_TARGET },
  outline: PRESENTATION_OUTLINE_SCHEMA, lede: PRESENTATION_LEDE_SCHEMA } } as const;

/**
 * The plugin's overview: a read that calls no model and costs nothing; the input names no project.
 * Besides the person's own page, a plugin the person granted `actions:delegate` reads it as that person: a delegated call is checked under
 * the `workflow` audience, with the person's permissions as they are.
 */
export function definePresentationOverviewAction(capabilityId: string, version: number, title: string, permissions: readonly string[],
  scope: "project" | "home" = "project"): ActionDefinition<PageRequest, PresentationOverviewPage> {
  return { capability_id: capabilityId, version, operation: "query", action: { title, kind: "query", scope, effect: "read", audiences: ["user", "workflow"],
    description: "这个插件现在怎么样：一句概况、前几个对象和开始的入口，还可以带一棵进展树和它存下的开头几句话；只读，不调用模型。", permissions: [...permissions], subject_kinds: [],
    execution: { cost: "none" }, output_type: PRESENTATION_OVERVIEW_OUTPUT_TYPE,
    input_schema: PRESENTATION_OVERVIEW_INPUT_SCHEMA, output_schema: PRESENTATION_OVERVIEW_OUTPUT_SCHEMA } };
}

/** A page of the owner’s ordered home subjects. The first page carries its outline, opening text and start actions. */
export type PresentationOverviewPage = Omit<PresentationOverview, "subjects"> & Page<ActionSubject>;

/** For owners with a composed preview in memory. A database-backed reader can return the same page directly. */
export function bindPresentationOverviewHandler(definition: ActionDefinition<PageRequest, PresentationOverviewPage>, defaultSize: number,
  read: (input: PageRequest, caller: ActionExecutionContext) => PresentationOverview | Promise<PresentationOverview>,
  availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding {
  return bindActionHandler(definition, async (request, caller) => {
    const { subjects, summary, ...header } = await read(request, caller);
    const key = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
    const first = request.cursor == null;
    const after = first ? -1 : subjects.findIndex(subject => key(subject) === request.cursor);
    if (!first && after === -1) throw new ActionError("actions.conflict", "overview cursor");
    const size = request.page_size ?? defaultSize;
    const items = subjects.slice(after + 1, after + 1 + size);
    const next_cursor = after + 1 + items.length < subjects.length ? key(items[items.length - 1]!) : null;
    return { summary, ...(first ? header : { start: [] }), items, next_cursor };
  }, availability ? { availability } : undefined);
}

/** Read the owner’s preview in its published order. Each continuation goes through the same authority as the first read. */
export async function readPresentationOverview(read: (request: PageRequest) => Promise<PresentationOverviewPage>): Promise<PresentationOverview> {
  const first = await read({});
  const subjects = await collectPages(read, first);
  return { summary: first.summary, start: first.start, ...(first.lede ? { lede: first.lede } : {}),
    ...(first.outline ? { outline: first.outline } : {}), subjects };
}
