import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "./refresh.js";
import type { ActionAudience, ActionDefinition, ActionExecutionContext, ActionHandlerBinding } from "./actions.js";
import { ACTION_SUBJECT_SCHEMA, bindActionHandler, inputSchemaFor, type ActionSubject } from "./action-types-meta.js";
import type { PresentationBlockGives } from "./plugin-role-state-specs.js";
import { TEXT_REF_SCHEMA, type TextRef } from "./ui-surface-types.js";

export { type AttentionState, type FieldRole, type FormKind, HOME_PLATFORM_BLOCKS, type HomePlatformBlock, type OwnedPresentationObject, PRESENTATION_ATTENTION_STATES, PRESENTATION_BLOCK_GIVES, PRESENTATION_BLOCK_LOOKS, type PresentationBlockDeclaration, type PresentationBlockGives, type PresentationBlockLook, PRESENTATION_FIELD_ROLES, PRESENTATION_FORM_KINDS, type PresentationDeclaration, type PresentationField, type PresentationItemSource, type PresentationObject, type PresentationObjectAction, type PresentationOverviewDeclaration, type PresentationStartForm, type PresentationStatusMapping, SURFACE_SLOT_KINDS, type SurfaceSlotKind } from "./plugin-role-state-specs.js";

/** A `held_in` value: whether the thing is the project's or the person's own, given by the owner from its real relation. Not `scope`. */
export type PresentationHeldIn = "project" | "personal";

// ---- values: what the owner gives, each time it is asked ------------------------------------------------------------------------

export const PRESENTATION_VALUES_INPUT_TYPE = "molis.presentation.values.request.v1";
export const PRESENTATION_VALUES_OUTPUT_TYPE = "molis.presentation.values.v1";

/**
 * `forbidden`: the caller may not read it now; `deleted`: the owner finds no current object (including IDs that never existed).
 * `stale`: the owner cannot read it now and gives the last values with `read_at`, so the page writes 「x 分钟前的值」 and never shows them as current (IUI-10).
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

/** How many objects the platform asks an owner for in one read. An owner may refuse more, so whoever has more asks again. */
export const PRESENTATION_SUBJECTS_AT_ONCE = 50;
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
export function definePresentationValuesAction(capabilityId: string, kinds: readonly string[], title: string, permissions: readonly string[],
  scope: "project" | "home" = "project", audiences: readonly ActionAudience[] = PRESENTATION_VALUES_AUDIENCES): ActionDefinition<PresentationValuesInput, PresentationValues> {
  return { capability_id: capabilityId, operation: "query", action: { title, kind: "query", scope, effect: "read", scheduling: "concurrent", audiences: [...audiences],
    description: "Read display fields with current permissions. Results can be forbidden, stale or deleted. Deleted means no matching object was found, even for an ID that never existed.",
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
  availability?: ActionHandlerBinding["availability"] | Pick<ActionHandlerBinding, "availability">): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => answered(input, await read(input, caller)),
    typeof availability === "function" ? { availability } : availability);
}

// ---- overview: the plugin as a whole --------------------------------------------------------------------------------------------

export const PRESENTATION_OVERVIEW_OUTPUT_TYPE = "molis.presentation.overview.v1";

/** `summary` has no owner: the service binds the action's provider from the directory. `start` picks among the declaration's `start`. */
export interface PresentationOverview {
  revision?: string;
  summary: TextRef;
  subjects: ActionSubject[];
  /** How many there are in all, where fewer were read than the owner has. `bindPresentationOverviewHandler` counts them. */
  total?: number;
  start: Array<{ capability_id: string }>;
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
  /** The writing itself, opened by that label; without it the label opens the plugin's page. */
  subject?: ActionSubject;
  as_of?: string;
  /** In reading order; none when nothing has been written yet. */
  sentences: PresentationLedeSentence[];
  /** With no sentences: one line that says so, and the words of the button that opens the plugin's page to write them. */
  invite?: { text: TextRef; action: TextRef };
  /** The newest of what the plugin writes at times the person set, as one line under the sentences that opens it. It is not among the overview's items. */
  latest?: PresentationLedeLatest;
}
/** `text`: how it begins, in its stored words; without it the label says all there is. */
export interface PresentationLedeLatest<Word = TextRef> { label: Word; at: string; text?: string; subject: ActionSubject }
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

const ACTION_TARGET = { type: "object", required: ["capability_id"], properties: {
  capability_id: { type: "string", minLength: 1 } } } as const;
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
/** The newest line of a lede, with its label as the overview (`TextRef`) or the surface (`OwnedTextRef`) writes one. */
export const presentationLedeLatestSchema = <const Word extends object>(label: Word) => ({ type: "object", required: ["label", "at", "subject"], properties: {
  label, at: { type: "string", format: "date-time" }, text: { type: "string", minLength: 1, pattern: "\\S" }, subject: ACTION_SUBJECT_SCHEMA } } as const);
const PRESENTATION_LEDE_SCHEMA = { type: "object", required: ["label", "sentences"], properties: {
  label: TEXT_REF_SCHEMA, subject: ACTION_SUBJECT_SCHEMA, as_of: { type: "string", format: "date-time" }, sentences: PRESENTATION_LEDE_SENTENCES_SCHEMA,
  invite: { type: "object", required: ["text", "action"], properties: { text: TEXT_REF_SCHEMA, action: TEXT_REF_SCHEMA } }, latest: presentationLedeLatestSchema(TEXT_REF_SCHEMA) } } as const;
/** Fixed by the platform: the action a declaration's `overview` names carries exactly these two schemas (SSC-18). */
export const PRESENTATION_OVERVIEW_INPUT_SCHEMA = { type: "object", properties: PAGE_REQUEST_PROPERTIES } as const;
export const PRESENTATION_OVERVIEW_OUTPUT_SCHEMA = { type: "object", required: ["summary", "items", "next_cursor", "start"], properties: {
  revision: { type: "string", minLength: 1 },
  summary: TEXT_REF_SCHEMA,
  items: { type: "array", items: ACTION_SUBJECT_SCHEMA }, next_cursor: NEXT_CURSOR_SCHEMA, total: { type: "integer", minimum: 0 },
  start: { type: "array", items: ACTION_TARGET },
  outline: PRESENTATION_OUTLINE_SCHEMA, lede: PRESENTATION_LEDE_SCHEMA } } as const;

/**
 * The plugin's overview: a read that calls no model and costs nothing; the input names no project.
 * Besides the person's own page, a plugin the person granted `actions:delegate` reads it as that person: a delegated call is checked under
 * the `workflow` audience, with the person's permissions as they are.
 */
export function definePresentationOverviewAction(capabilityId: string, title: string, permissions: readonly string[],
  scope: "project" | "home" = "project"): ActionDefinition<PageRequest, PresentationOverviewPage> {
  return { capability_id: capabilityId, operation: "query", action: { title, kind: "query", scope, effect: "read", audiences: ["user", "workflow"],
    description: "Read the current summary, first items and entry points, including the progress tree and saved opening text when available. No changes or model calls.", permissions: [...permissions], subject_kinds: [],
    execution: { cost: "none" }, output_type: PRESENTATION_OVERVIEW_OUTPUT_TYPE,
    input_schema: inputSchemaFor<PageRequest>()(PRESENTATION_OVERVIEW_INPUT_SCHEMA), output_schema: PRESENTATION_OVERVIEW_OUTPUT_SCHEMA } };
}

/** A page of the owner’s ordered home subjects. The first page carries its outline, opening text and start actions. */
export type PresentationOverviewPage = Omit<PresentationOverview, "subjects"> & Page<ActionSubject>;

// ---- blocks: figures, charts and pictures ----------------------------------------------------------------------------------------

/** One of a block's own variants (a table's columns): the person picks it, the owner reads by it. */
export interface PresentationBlockChoice { readonly id: string; readonly label: TextRef }

interface PresentationBlockAnswerBase {
  /** When the owner read this. A page that keeps an answer says so with it. */
  readonly as_of: string;
  /** The variants this block has for what was asked, in the owner's order; left out when there is only one. */
  readonly choices?: readonly PresentationBlockChoice[];
  /** Which of `choices` this answer is. */
  readonly choice?: string;
}

/** `null` is a figure the owner does not have. It is never written as 0. */
export interface PresentationBlockValue extends PresentationBlockAnswerBase {
  /** A plain decimal preserves every digit in a standalone figure. Only numeric values can have a max or a previous value. */
  readonly value: number | { readonly decimal: string } | null;
  readonly unit?: TextRef;
  /** What the figure is out of: with it the figure can be drawn as progress. */
  readonly max?: number;
  /** The same figure at an earlier moment, named by the owner ("last week"), and which way is better, if one is. */
  readonly previous?: { readonly value: number; readonly label: TextRef; readonly better?: "up" | "down" };
}

export interface PresentationBlockPoint {
  /** The owner's word, or a `literal` the person wrote. */
  readonly name: TextRef;
  /** `null`: nothing was recorded here. It is said so and never drawn as 0. */
  readonly value: number | null;
  /** The day this figure is of (`YYYY-MM-DD`). Every point has one or none does; with it the points are a line in time. */
  readonly at?: string;
  readonly subject?: ActionSubject;
}
export interface PresentationBlockSeries extends PresentationBlockAnswerBase {
  /** In reading order; for a series in time, earliest first. */
  readonly points: readonly PresentationBlockPoint[];
  readonly unit?: TextRef;
  /** What the points are parts of. Given only when they do not overlap: with it the series can be drawn as shares. */
  readonly total?: number;
  /** A value the points are read against. */
  readonly reference?: { readonly value: number; readonly label: TextRef };
  /** How many more points there are than were given. Their part is still in `total`. */
  readonly rest?: number;
}

export interface PresentationBlockPicture {
  /** A path under this plugin's own GET routes (`/jobs/1/images/2`), read with the viewer's own permissions. Never an address elsewhere. */
  readonly path: string;
  /** What is in the picture, for someone who cannot see it. */
  readonly alt: TextRef;
  readonly subject?: ActionSubject;
}
export interface PresentationBlockMedia extends PresentationBlockAnswerBase {
  readonly items: readonly PresentationBlockPicture[];
  readonly rest?: number;
}

export interface PresentationBlockAnswers { value: PresentationBlockValue; series: PresentationBlockSeries; media: PresentationBlockMedia }
export type PresentationBlockAnswer = PresentationBlockAnswers[PresentationBlockGives];

/** `subject` is given exactly when the declaration has `of`, and the action's own schema then requires it. An object that is gone, or that the caller may not read, is an error of the action. */
export interface PresentationBlockInput { subject?: ActionSubject; choice?: string }
export const PRESENTATION_BLOCK_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, choice: { type: "string", minLength: 1 } } } as const;

/** Asked by a page for a block it holds; not a button of its own. */
export const PRESENTATION_BLOCK_INPUT_TYPE = "molis.presentation.block.request.v1";
export const PRESENTATION_BLOCK_OUTPUT_TYPES = {
  value: "molis.presentation.block.value.v1", series: "molis.presentation.block.series.v1", media: "molis.presentation.block.media.v1",
} as const satisfies Record<PresentationBlockGives, string>;

const NAMED_FIGURE = { type: "object", required: ["value", "label"], properties: { value: { type: "number" }, label: TEXT_REF_SCHEMA } } as const;
export const PRESENTATION_DECIMAL = /^-?(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/u;
const STANDALONE_FIGURE = { type: ["number", "null", "object"], required: ["decimal"], additionalProperties: false, properties: { decimal: { type: "string", pattern: PRESENTATION_DECIMAL.source } } } as const;
const FIGURE_OR_NONE = { type: ["number", "null"] } as const;
const REST = { type: "integer", minimum: 1 } as const;
const BLOCK_BASE = {
  as_of: { type: "string", format: "date-time" }, choice: { type: "string", minLength: 1 },
  choices: { type: "array", minItems: 2, items: { type: "object", required: ["id", "label"], properties: { id: { type: "string", minLength: 1 }, label: TEXT_REF_SCHEMA } } },
} as const;
/** Fixed by the platform: a block's action carries exactly these schemas, by what it gives. */
export const PRESENTATION_BLOCK_OUTPUT_SCHEMAS = {
  value: { type: "object", required: ["as_of", "value"], properties: { ...BLOCK_BASE, value: STANDALONE_FIGURE, unit: TEXT_REF_SCHEMA, max: { type: "number", exclusiveMinimum: 0 },
    previous: { ...NAMED_FIGURE, properties: { ...NAMED_FIGURE.properties, better: { enum: ["up", "down"] } } } } },
  series: { type: "object", required: ["as_of", "points"], properties: { ...BLOCK_BASE, unit: TEXT_REF_SCHEMA, total: { type: "number", minimum: 0 }, reference: NAMED_FIGURE, rest: REST,
    points: { type: "array", items: { type: "object", required: ["name", "value"], properties: { name: TEXT_REF_SCHEMA, value: FIGURE_OR_NONE, at: { type: "string", format: "date" }, subject: ACTION_SUBJECT_SCHEMA } } } } },
  media: { type: "object", required: ["as_of", "items"], properties: { ...BLOCK_BASE, rest: REST,
    items: { type: "array", items: { type: "object", required: ["path", "alt"], properties: { path: { type: "string", pattern: "^/[^\\s?#\\\\]+$" }, alt: TEXT_REF_SCHEMA, subject: ACTION_SUBJECT_SCHEMA } } } } },
} as const;

/** A block about no object takes none, and one that is about an object cannot be asked without it. */
const blockInput = (about: boolean): ActionDefinition<PresentationBlockInput>["action"]["input_schema"] => {
  const { subject, choice } = PRESENTATION_BLOCK_INPUT_SCHEMA.properties;
  return about ? { type: "object", properties: { subject, choice }, required: ["subject"] } : { type: "object", properties: { choice } };
};

/** The read behind one block: free, local and without a model, because a page asks for it each time it opens. */
export function definePresentationBlockAction<const G extends PresentationBlockGives>(capabilityId: string, gives: G, title: string, permissions: readonly string[],
  options: { readonly of?: string } = {}): ActionDefinition<PresentationBlockInput, PresentationBlockAnswers[G]> {
  return { capability_id: capabilityId, operation: "query", action: { title, kind: "query", scope: "project", effect: "read", scheduling: "concurrent", audiences: ["user", "plugin", "agent"],
    description: "Read the current figures or pictures of one display block with the caller's permissions. No changes or model calls.", permissions: [...permissions],
    subject_kinds: options.of ? [options.of] : [], execution: { cost: "none" }, input_type: PRESENTATION_BLOCK_INPUT_TYPE, output_type: PRESENTATION_BLOCK_OUTPUT_TYPES[gives],
    input_schema: blockInput(options.of !== undefined), output_schema: PRESENTATION_BLOCK_OUTPUT_SCHEMAS[gives] } };
}
