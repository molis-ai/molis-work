import { isRecord } from "./json.js";
import { isUuid } from "./uuid.js";
import type { OwnedTextRef, TextArgs, TextRef } from "./ui-surface-types.js";
import { inputSchemaFor, ACTION_REFERENCE_SCHEMA, ACTION_SUBJECT_SCHEMA, type ActionSubject, actionDotPathValue } from "./action-types-meta.js";
import type { ActionDefinition, ActionReference, ActionView, ExactActionReference, RetainedActionAuthority } from "./actions.js";
import type { SurfacePlace } from "../services/contextual.js";
import { NEXT_CURSOR_SCHEMA, OMITTED_SCHEMA, PAGE_REQUEST_PROPERTIES, type PageRequest } from "./refresh.js";

export type { ActionSubject, EntityRef } from "./action-types-meta.js";

// ── action-field-presentation.ts ──

/**
 * Optional localized text reader for common action field labels, lists and booleans.
 * Keeps contracts free of SDK/runtime dependencies; callers with an active UI locale pass a reader (e.g. `t.text`).
 */
export type ActionFieldTextReader = (key: string, args?: TextArgs) => string | undefined;

/** Stable `common.action-field.*` keys for common input field names. */
export const COMMON_ACTION_FIELD_KEYS = {
  title: "common.action-field.title", name: "common.action-field.name", text: "common.action-field.content", body: "common.action-field.body",
  content: "common.action-field.content", notes: "common.action-field.notes", note: "common.action-field.notes", description: "common.action-field.description",
  summary: "common.action-field.summary", kind: "common.action-field.type", type: "common.action-field.type", status: "common.action-field.status",
  priority: "common.action-field.priority", category_id: "common.action-field.category", tags: "common.action-field.tags", url: "common.action-field.url",
  date: "common.action-field.date", start_date: "common.action-field.start-date", end_date: "common.action-field.end-date", due_date: "common.action-field.due-date",
  start_time: "common.action-field.start-time", end_time: "common.action-field.end-time", time_zone: "common.action-field.time-zone",
  starts_at: "common.action-field.starts-at", ends_at: "common.action-field.ends-at", remind_at: "common.action-field.remind-at",
  expected_revision: "common.action-field.expected-version", expected_version: "common.action-field.expected-version", id: "common.action-field.object",
  item: "common.action-field.content", markdown: "common.action-field.body", folder_id: "common.action-field.folder",
  project_id: "common.action-field.project", starred: "common.action-field.starred",
  request_id: "common.action-field.request", completed: "common.action-field.done",
  // The names services share for what an account sends or changes.
  account: "common.action-field.account", to: "common.action-field.to", cc: "common.action-field.cc", subject: "common.action-field.subject",
  message: "common.action-field.message", comment: "common.action-field.comment", file: "common.action-field.file", path: "common.action-field.path",
  start: "common.action-field.start-time", end: "common.action-field.end-time", location: "common.action-field.place", channel: "common.action-field.channel",
  channel_id: "common.action-field.channel", owner: "common.action-field.owner", repository: "common.action-field.repository", number: "common.action-field.number",
  state: "common.action-field.status", topic: "common.action-field.topic", duration: "common.action-field.duration", agenda: "common.action-field.agenda",
  assignees: "common.action-field.assignees", version: "common.action-field.version", parent: "common.action-field.parent", task_id: "common.action-field.task",
  page_id: "common.action-field.page", message_id: "common.action-field.message", team_id: "common.action-field.team", fields: "common.action-field.fields",
  properties: "common.action-field.properties", table: "common.action-field.table", records: "common.action-field.records", in_reply_to: "common.action-field.reply-to",
  thread_id: "common.action-field.thread", threadId: "common.action-field.thread",
} as const;

type CommonActionField = keyof typeof COMMON_ACTION_FIELD_KEYS;
const isCommonActionField = (key: string): key is CommonActionField => Object.hasOwn(COMMON_ACTION_FIELD_KEYS, key);

/**
 * How a person reads an input field that its schema did not title: the common names in plain words. A capability's own
 * `title` always wins; this only covers the fields most business actions share.
 */
const COMMON_FIELD_LABELS = {
  title: "Title", name: "Name", text: "Content", body: "Body", content: "Content", notes: "Notes", note: "Notes", description: "Description", summary: "Summary",
  kind: "Type", type: "Type", status: "Status", priority: "Priority", category_id: "Category", tags: "Tags", url: "Link",
  date: "Date", start_date: "Start date", end_date: "End date", due_date: "Due date", start_time: "Start time", end_time: "End time", time_zone: "Time zone",
  starts_at: "Start time", ends_at: "End time", remind_at: "Reminder time", expected_revision: "Base version", expected_version: "Base version", id: "Item", item: "Content",
  markdown: "Body", folder_id: "Folder", project_id: "Project", starred: "Starred", request_id: "Request number", completed: "Done",
  account: "Account", to: "To", cc: "Cc", subject: "Subject", message: "Message", comment: "Comment",
  file: "File", path: "Location", start: "Start time", end: "End time", location: "Place", channel: "Channel",
  channel_id: "Channel", owner: "Owner", repository: "Repository", number: "Number", state: "Status", topic: "Topic",
  duration: "Duration", agenda: "Agenda", assignees: "Assignees", version: "Version", parent: "Where it goes", task_id: "Task",
  page_id: "Page", message_id: "Message", team_id: "Team", fields: "What changes", properties: "Properties", table: "Table",
  records: "Records", in_reply_to: "In reply to", thread_id: "Conversation", threadId: "Conversation",
} as const satisfies Record<CommonActionField, string>;

/** What a schema says of one input field for a person. `title_text` is a word of the declaring plugin's own dictionary; `title` stands in where it cannot be read. */
export interface ActionFieldWords { readonly title?: string; readonly title_text?: TextRef; readonly description?: string }

export function actionFieldLabelSource(key: string, declared?: ActionFieldWords, readText?: ActionFieldTextReader): { label: string; title_text?: TextRef; defaultKey?: CommonActionField } {
  if (declared?.title || declared?.title_text) return { label: declared.title ?? key, ...(declared.title_text ? { title_text: declared.title_text } : {}) };
  if (isCommonActionField(key)) {
    return { label: readText?.(COMMON_ACTION_FIELD_KEYS[key]) || COMMON_FIELD_LABELS[key], defaultKey: key };
  }
  return { label: declared?.description && declared.description.length <= 24 ? declared.description : key };
}

/** `readTitle` reads the declaring plugin's own words in the person's language. */
export function actionFieldLabel(key: string, declared?: ActionFieldWords, readText?: ActionFieldTextReader, readTitle?: (title: TextRef) => string | undefined): string {
  const { label, title_text } = actionFieldLabelSource(key, declared, readText);
  return title_text && readTitle?.(title_text) || label;
}

/** Text keys shared by the declarations and readers of annotated choices. A schema cannot name arbitrary words. */
export const ACTION_FIELD_CHOICE_KEYS = {
  "none": "workbench.assistant-choice.once",
  "daily": "workbench.assistant-choice.daily",
  "weekly": "workbench.assistant-choice.weekly",
  "places": "workbench.notification.quiet-places",
  "pause": "workbench.notification.quiet-pause",
  "hours": "workbench.notification.quiet-hours",
  "confirm": "workbench.notification.kind-confirm",
  "done": "workbench.notification.kind-done",
  "stuck": "workbench.notification.kind-stuck",
  "upkeep": "workbench.notification.kind-upkeep",
  "directory-read": "workbench.notification.kind-directory-read",
  "related": "workbench.notification.kind-related",
  "message": "workbench.notification.kind-message",
  "reminder": "workbench.notification.kind-reminder",
} as const;
export type ActionFieldChoiceKey = (typeof ACTION_FIELD_CHOICE_KEYS)[keyof typeof ACTION_FIELD_CHOICE_KEYS];
const choiceKeys = Object.values(ACTION_FIELD_CHOICE_KEYS);

interface ParsedChoiceEntry {
  readonly value: string;
  readonly title?: string;
  /** The declaring plugin's own word for it. */
  readonly title_text?: TextRef;
  readonly key?: ActionFieldChoiceKey;
}

function parseChoiceEntries(declared?: unknown): ParsedChoiceEntry[] | null {
  if (!declared || typeof declared !== "object") return null;
  const schema = declared as { enum?: unknown; oneOf?: unknown; anyOf?: unknown };
  const isNull = (item: unknown) => Boolean(item) && typeof item === "object" && (item as { type?: unknown }).type === "null";
  const listedAll = [schema.oneOf, schema.anyOf].find(Array.isArray) as unknown[] | undefined;
  // A nullable field wraps its choices with a null branch: read the choices inside.
  const listed = listedAll?.filter(item => !isNull(item));
  if (listed?.length === 1 && listed[0] && typeof listed[0] === "object" && (listed[0] as { const?: unknown }).const === undefined) return parseChoiceEntries(listed[0]);
  if (listed?.length && listed.every(item => item && typeof item === "object" && typeof (item as { const?: unknown }).const === "string")) {
    return listed.map(item => {
      // The explicit i18n annotation names a label. Other schema comments have no effect on presentation.
      const { const: value, title, title_text, $comment } = item as { const: string; title?: unknown; title_text?: TextRef; $comment?: unknown };
      const key: ActionFieldChoiceKey | undefined = typeof $comment === "string" ? choiceKeys.find(word => $comment === "i18n:" + word) : undefined;
      return { value, ...(typeof title === "string" ? { title } : {}), ...(title_text ? { title_text } : {}), ...(key ? { key } : {}) };
    });
  }
  if (!Array.isArray(schema.enum) || !schema.enum.length || !schema.enum.every(item => typeof item === "string")) return null;
  return (schema.enum as string[]).map(value => ({ value }));
}

/** Unwraps an array field's `items` schema through a nullable `oneOf`/`anyOf` wrapper. */
export function actionFieldItemsSchema(declared?: unknown): unknown {
  if (!declared || typeof declared !== "object") return undefined;
  const schema = declared as { items?: unknown; oneOf?: unknown; anyOf?: unknown };
  if (schema.items !== undefined) return schema.items;
  const listed = ([schema.oneOf, schema.anyOf].find(Array.isArray) as unknown[] | undefined)
    ?.filter(item => !(item && typeof item === "object" && (item as { type?: unknown }).type === "null"));
  return listed?.length === 1 ? actionFieldItemsSchema(listed[0]) : undefined;
}

/**
 * The allowlisted platform text key (`$comment: "i18n:..."`) for one declared choice value on a `oneOf`/`anyOf` field
 * (through nullable wrappers), or `undefined` when the field has no annotated choice for that value.
 * Only keys in `ACTION_FIELD_CHOICE_KEYS` are resolved; a schema cannot name arbitrary words.
 */
export function actionFieldChoiceKey(value: string, declared?: unknown): ActionFieldChoiceKey | undefined {
  return parseChoiceEntries(declared)?.find(entry => entry.value === value)?.key;
}

/**
 * The allowlisted platform `OwnedTextRef` (bound under `"workbench"`) for one declared `oneOf`/`anyOf` choice carrying
 * `$comment: "i18n:..."`, or `undefined` when the value has no allowlisted platform choice key.
 */
export function actionFieldChoiceTextRef(value: string, declared?: unknown): OwnedTextRef | undefined {
  const key = actionFieldChoiceKey(value, declared);
  return key ? { owner: "workbench", key } : undefined;
}

/** What a declaration says of one declared choice value for a person: its title, and `title_text`, a word of the declaring plugin. */
export function actionFieldChoiceWords(value: string, declared?: unknown): { readonly title?: string; readonly title_text?: TextRef } | undefined {
  const entry = parseChoiceEntries(declared)?.find(choice => choice.value === value);
  return entry && { ...(entry.title ? { title: entry.title } : {}), ...(entry.title_text ? { title_text: entry.title_text } : {}) };
}

/** What a field says of one of its own fields, also where the object is nullable or one of several forms. */
export function actionFieldChild<T extends object>(declared: T | undefined, child: string): T | undefined {
  if (!declared) return undefined;
  const { properties, anyOf, oneOf } = declared as { properties?: Record<string, T>; anyOf?: readonly T[]; oneOf?: readonly T[] };
  if (properties && Object.hasOwn(properties, child)) return properties[child];
  for (const form of [...anyOf ?? [], ...oneOf ?? []]) {
    const found = actionFieldChild(form, child);
    if (found) return found;
  }
  return undefined;
}

/**
 * Structured choices carry const, title and an optional text key, or `title_text`, a word of the declaring plugin that `readTitle` reads. A plain
 * enum keeps its values. Descriptions are prose.
 */
export function actionFieldOptions(declared?: unknown, readText?: ActionFieldTextReader, readTitle?: (title: TextRef) => string | undefined): Array<{ value: string; label: string }> | null {
  const entries = parseChoiceEntries(declared);
  if (!entries) return null;
  return entries.map(entry => {
    const key: ActionFieldChoiceKey | undefined = entry.key;
    const translated = key ? readText?.(key) : undefined;
    return { value: entry.value, label: translated || entry.title_text && readTitle?.(entry.title_text) || entry.title || entry.value };
  });
}

/**
 * How a person fills a field that is a calendar day or a moment, from its JSON Schema `format` ("date", "date-time"),
 * through a nullable wrapper: picked rather than typed. Null for any other field.
 */
export function actionFieldInput(declared?: unknown): "date" | "datetime" | null {
  if (!declared || typeof declared !== "object") return null;
  const schema = declared as { format?: unknown; oneOf?: unknown; anyOf?: unknown };
  if (schema.format === "date") return "date";
  if (schema.format === "date-time") return "datetime";
  const listed = ([schema.oneOf, schema.anyOf].find(Array.isArray) as unknown[] | undefined)
    ?.filter(item => !(item && typeof item === "object" && (item as { type?: unknown }).type === "null"));
  return listed?.length === 1 ? actionFieldInput(listed[0]) : null;
}

/** A moment as a person reads it, in this machine's local time. */
const localMoment = (value: string): string | null => {
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return null;
  const two = (part: number) => String(part).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
};

/** A field's value as a person reads it: a declared choice by its label, a moment in local time, rich text as its text, minutes-of-day as a time, the rest as it is. */
export function actionFieldValue(key: string, value: unknown, declared?: unknown, readText?: ActionFieldTextReader, readTitle?: (title: TextRef) => string | undefined): string {
  if (typeof value === "string" && actionFieldInput(declared) === "datetime") return localMoment(value) ?? value;
  if (typeof value === "string") return actionFieldOptions(declared, readText, readTitle)?.find(option => option.value === value)?.label ?? value;
  if (typeof value === "number" && /_time$/.test(key) && Number.isInteger(value) && value >= 0 && value < 1440) {
    return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }
  if (value && typeof value === "object" && (value as { type?: unknown }).type === "doc") {
    const inline = (node: unknown): string => !node || typeof node !== "object" ? "" : typeof (node as { text?: unknown }).text === "string" ? (node as { text: string }).text
      : (node as { type?: unknown }).type === "hard_break" ? "\n"
      : Array.isArray((node as { content?: unknown }).content) ? joined((node as { content: unknown[] }).content) : "";
    // Blocks inside a block (a list's items, a table's cells) each keep a line of their own.
    const joined = (nodes: readonly unknown[]): string => nodes.map(inline).join(nodes.some(node => Array.isArray((node as { content?: unknown } | null)?.content)) ? "\n" : "");
    return ((value as { content?: unknown[] }).content ?? []).map(inline).join("\n");
  }
  if (Array.isArray(value) && value.every(item => typeof item === "string")) {
    const options = actionFieldOptions(actionFieldItemsSchema(declared), readText, readTitle);
    const labels = new Map(options?.map(option => [option.value, option.label]));
    const items = value.map(item => labels.get(item) ?? item);
    // A caller without a UI reader only has the runtime’s locale.
    return readText?.("common.generated.formatted", { value: { kind: "list", items } })
      ?? new Intl.ListFormat(undefined, { style: "narrow" }).format(items);
  }
  return typeof value === "boolean"
    ? (readText?.(value ? "common.generated.yes" : "common.generated.no") || (value ? "Yes" : "No"))
    : typeof value === "number" ? String(value) : JSON.stringify(value, null, 2);
}

// ── action-fragments.ts ──

/**
 * Fragment offers (specs/archive/contextual-interaction §5.1): the subject-offers pattern applied to part of an object — a word,
 * a range, one or several blocks, or several objects the person selected. A provider declares its finite choices
 * statically (so a judgment can only pick among declared keys) and prepares each one's complete input on request.
 * Preparing never writes; the chosen action runs only when the person clicks it.
 */
export const FRAGMENT_OFFERS_INPUT_TYPE = "molis.fragment-offers.input.v1";
export const FRAGMENT_OFFERS_OUTPUT_TYPE = "molis.fragment-offers.output.v1";

/**
 * Declared in `subject_kinds` by a fragment offers query whose choices fit a fragment of any object (search it, note
 * it down): platform-wide providers declare it instead of listing every kind. It is never an object's kind.
 */
export const FRAGMENT_ANY_OBJECT = "molis.any-object";

/**
 * How much of an object the person has in hand. `object` is the whole object (整篇): a choice declared for it is also
 * offered, grouped apart, while the person has only part of that object in hand (specs/archive/contextual-interaction §6.4.1).
 */
export const FRAGMENT_GRANULARITIES = ["word", "range", "block", "blocks", "objects", "object"] as const;
export type FragmentGranularity = (typeof FRAGMENT_GRANULARITIES)[number];

/** What a selected part is, as its surface knows it. */
export const FRAGMENT_ROLES = ["heading", "paragraph", "list", "task", "table", "quote", "code", "object"] as const;
export type FragmentRole = (typeof FRAGMENT_ROLES)[number];

/**
 * The person's likely purpose. A provider declares the intent of each choice; the judgment ranks intents but never
 * invents one. The UI resolves group headings from these IDs.
 */
export const FRAGMENT_INTENTS = [
  { id: "understand" },
  { id: "question" },
  { id: "expand" },
  { id: "organize" },
  { id: "relate" },
  { id: "rewrite" },
  { id: "combine" },
  { id: "capture" },
  { id: "advance" },
] as const;
export type FragmentIntent = (typeof FRAGMENT_INTENTS)[number]["id"];

/**
 * What choosing the offer does to the page, so the surface can show the right preview before anything changes:
 * - `result`: produces something to read (an answer, a comparison); nothing on the page changes;
 * - `replace`: proposes new text for the selected range; applied only after the person accepts the preview;
 * - `insert_after`: proposes text placed after the selection; same acceptance;
 * - `record`: creates or links a record elsewhere (another plugin's record, a relation, a note); its parameters are shown first.
 */
export type FragmentApply = "result" | "replace" | "insert_after" | "record";

export interface FragmentTarget {
  readonly kind: "text_range" | "block" | "object";
  readonly role?: FragmentRole;
  /** For `object` targets (several objects selected): which object this part is. */
  readonly ref?: { readonly kind: string; readonly id: string; readonly version?: string | number; readonly title?: string };
  /** The text of this part, whole as the person selected it (decision 91). */
  readonly text: string;
}

/**
 * A file handed over whole. Its name is the object's title; the words of a text file are the target's text, all of them. An entry that takes
 * the name alone (`name_only`) gets neither words nor bytes, and may get a folder, whose type is `inode/directory`.
 */
export interface FragmentFile {
  readonly media_type: string;
  /** The bytes of a file that is not text; its target's text is then empty. */
  readonly bytes_base64?: string;
}

export interface FragmentOffersInput {
  readonly fragment: {
    /** What the fragment is in. `kind: "project"`: the person wrote it on the space's own page, so it is not shown or kept as a source. */
    readonly object: { readonly kind: string; readonly id: string; readonly version?: string | number; readonly title?: string };
    readonly granularity: FragmentGranularity;
    readonly targets: readonly FragmentTarget[];
    readonly heading_path?: readonly string[];
    /** What the object belongs to, when the surface knows it: another object, any plugin's (`SurfaceFocus.belongs_to`). */
    readonly belongs_to?: { readonly plugin_id: string; readonly kind: string; readonly id: string; readonly title: string };
    /** Only for an entry that accepts `file`: the object is a file (`granularity: "object"`), and this is what is in it. */
    readonly file?: FragmentFile;
  };
  readonly request_id: string;
}

export interface FragmentActionOffer {
  readonly offer_id: string;
  readonly title: string;
  readonly action: ActionReference;
  /** The complete input for `action`, prepared from the fragment. */
  readonly input: unknown;
  /** For an offer that writes (`record`): what it will do, in the person's words, shown before they confirm. */
  readonly summary?: string;
  /** For a file, made at once with nothing to confirm first: what could not be carried over from it, said when it is done. */
  readonly notice?: string;
  /** Top-level input fields the person may change before confirming. */
  readonly editable?: readonly string[];
  /** Values the fragment could not supply; the person answers these before it can run. */
  readonly missing?: readonly { readonly field: string; readonly question: string }[];
}

/** A declared choice. The target belongs to the same provider; `granularities` narrows where it applies. */
export interface FragmentOfferChoice {
  readonly offer_id: string;
  readonly title: string;
  /** The toolbar resolves these like an intake start. The judgment retains the authored hint. */
  readonly title_text?: TextRef;
  readonly hint_text?: TextRef;
  readonly intent: FragmentIntent;
  readonly apply: FragmentApply;
  /** One plain sentence a judgment reads to tell this choice from the others. */
  readonly hint: string;
  readonly action: Pick<ActionReference, "capability_id">;
  readonly granularities?: readonly FragmentGranularity[];
  readonly roles?: readonly FragmentRole[];
  /** Offered only when the object belongs to an object of one of these kinds (`belongs_to.kind`); omitted, whatever it belongs to. */
  readonly belongs_to?: readonly string[];
  /** Offered only while the thing in hand is in one of these places (left, right panel, Assistant panel); omitted, anywhere. */
  readonly places?: readonly SurfacePlace[];
}

const fragmentId = { type: "string", minLength: 1 } as const;
const text = { type: "string" } as const;
const OBJECT_REF_SCHEMA = { type: "object", properties: { kind: fragmentId, id: fragmentId, version: { type: ["string", "integer"] }, title: { type: "string" } }, required: ["kind", "id"] } as const;
const TARGET_SCHEMA = {
  type: "object",
  properties: { kind: { enum: ["text_range", "block", "object"] }, role: { enum: [...FRAGMENT_ROLES] }, text,
    ref: OBJECT_REF_SCHEMA },
  required: ["kind", "text"],
} as const;
export const FRAGMENT_OFFERS_INPUT_SCHEMA = {
  type: "object",
  properties: {
    fragment: {
      type: "object",
      properties: {
        object: OBJECT_REF_SCHEMA,
        granularity: { enum: [...FRAGMENT_GRANULARITIES] },
        targets: { type: "array", minItems: 1, items: TARGET_SCHEMA },
        heading_path: { type: "array", items: { type: "string" } },
        belongs_to: { type: "object", properties: { plugin_id: fragmentId, kind: fragmentId, id: fragmentId, title: { type: "string" } },
          required: ["plugin_id", "kind", "id", "title"] },
        file: { type: "object", properties: { media_type: fragmentId, bytes_base64: text }, required: ["media_type"] },
      },
      required: ["object", "granularity", "targets"],
    },
    request_id: fragmentId,
  },
  required: ["fragment", "request_id"],
} as const;
export const FRAGMENT_OFFERS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    offers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          offer_id: fragmentId, title: fragmentId,
          action: ACTION_REFERENCE_SCHEMA,
          input: {},
          summary: { type: "string" },
          notice: { type: "string" },
          editable: { type: "array", items: fragmentId },
          missing: { type: "array", items: { type: "object", properties: { field: fragmentId, question: { type: "string", minLength: 1 } }, required: ["field", "question"] } },
        },
        required: ["offer_id", "title", "action", "input"],
      },
    },
  },
  required: ["offers"],
};

export function defineFragmentOffersAction(capabilityId: string, kinds: string[], title: string, permissions: string[],
  choices: readonly FragmentOfferChoice[], scope: "project" | "home" = "project"): ActionDefinition<FragmentOffersInput, { offers: FragmentActionOffer[] }> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "Prepare complete arguments for the provider's actual actions from the selected fragment. Do not execute those actions.", kind: "query", effect: "read", scope, scheduling: "concurrent",
    permissions, audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: kinds, fragment_offer_choices: choices,
    input_type: FRAGMENT_OFFERS_INPUT_TYPE, output_type: FRAGMENT_OFFERS_OUTPUT_TYPE, input_schema: inputSchemaFor<FragmentOffersInput>()(FRAGMENT_OFFERS_INPUT_SCHEMA), output_schema: FRAGMENT_OFFERS_OUTPUT_SCHEMA } };
}

// ── action-subjects.ts ──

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
  /** What it is attached to could not all be read, so `attached_to` may miss some. */
  attached_unread?: true;
  /** Where the person opens it: the workbench surface and item. Absent when the object has no page of its own. */
  open?: { surface: string; id: string };
  /** Its own page at the outside service it is of, for the person. */
  url?: string;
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
export const SUBJECT_CONTEXT_INPUT_SCHEMA = { type: "object", properties: { subject_id: id, ...PAGE_REQUEST_PROPERTIES }, required: ["subject_id"] } as const;
const required = { subject: ACTION_SUBJECT_SCHEMA, revision: id, title: { type: "string" }, content: { type: "string" },
  truncated: { type: "boolean" }, next_cursor: NEXT_CURSOR_SCHEMA };
const properties = { ...required, attached_to: { type: "array", items: ACTION_SUBJECT_SCHEMA }, attached_unread: { const: true }, omitted: OMITTED_SCHEMA };
const open = { type: "object", properties: { surface: { ...id, pattern: "^[a-zA-Z0-9_.-]+$" }, id }, required: ["surface", "id"] };
const belongsTo = { type: ["string", "null"], maxLength: 120 }, url = { type: "string", pattern: "^https://", maxLength: 2_000 };
export const SUBJECT_CONTEXT_OUTPUT_SCHEMA = { type: "object", properties: { ...properties, open, url, project_id: belongsTo }, required: Object.keys(required) };
/**
 * A reader of one object kind's context. `scope` is where its objects live: a project's (the default), or the
 * person's own Home (a calendar, personal notes), so personal work can read them back too. An object attached to nothing can omit `attached_to`.
 */
export function defineSubjectContextAction(capabilityId: string, kind: string, title: string, permissions: string[], scope: "project" | "home" = "project"): ActionDefinition<SubjectContextRequest, ActionSubjectContext> {
  return { capability_id: capabilityId, operation: "query", action: { title: `Read ${title} text and links`, description: "Read the requested subject’s current text, revision and actual links for explicit citation.",
    kind: "query", effect: "read", scope, scheduling: "concurrent", audiences: ["user", "agent", "workflow", "mcp", "plugin"], permissions, subject_kinds: [kind],
    input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE, input_schema: inputSchemaFor<SubjectContextRequest>()(SUBJECT_CONTEXT_INPUT_SCHEMA), output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA } };
}
/** A complete subject read. A provider offering pages uses the SDK's subjectContextPage. */
export function subjectContext(input: Omit<ActionSubjectContext, "truncated" | "next_cursor"> & { truncated?: boolean }): ActionSubjectContext {
  const { attached_to: attached, ...rest } = input;
  return { ...rest, next_cursor: null, truncated: input.truncated === true, ...(attached?.length ? { attached_to: uniqueSubjects(attached) } : {}) };
}

/** A thing of an outside service, as the service's own plugin names it to its subject readers: the connected account it is read with, and its name in the service (S-97). */
export const serviceSubjectId = (account: string, name: string): string => `${account}:${name}`;
export function parseServiceSubjectId(id: string): { readonly account: string; readonly name: string } | undefined {
  const account = id.slice(0, 36), name = id.slice(37);
  return isUuid(account) && id[36] === ":" && name ? { account, name } : undefined;
}

/** Stable key for one action subject. Keep kind and id separate even when either contains delimiters. */
export function actionSubjectKey(subject: ActionSubject): string {
  return JSON.stringify([subject.kind, subject.id]);
}

/** Each object once, in the order first named. */
function uniqueSubjects(subjects: readonly ActionSubject[]): ActionSubject[] {
  const seen = new Set<string>();
  return subjects.filter(subject => { const key = actionSubjectKey(subject); if (seen.has(key)) return false; seen.add(key); return true; })
    .map(({ kind, id }) => ({ kind, id }));
}

/** One result kind among all those involved in the call. Never infer it from their order. */
export function actionResultKind(action: Pick<ActionDefinition["action"], "subject_kinds" | "result_subject">): string | undefined {
  const { subject_kinds: kinds, result_subject: result } = action;
  if (result === false) return undefined;
  if (result?.kind !== undefined) return kinds.includes(result.kind) ? result.kind : undefined;
  return kinds.length === 1 ? kinds[0] : undefined;
}

/**
 * The object a completed command created or changed, and its new revision, when the action says or shows it.
 * Only an action that is neither a query nor a navigation and identifies one result kind has one. Declared, `result_subject` names where the id (and revision) are in
 * the output. Undeclared, the rule is: the output itself when it has a string `id`, else its only top-level field that is an object
 * with a string `id`; the revision is that object's `version`, else its `revision`. When the output shows no such object, the input
 * decides, with no revision: the place a declared `input_subject` names, else a string `id`. Nothing checks that this reads the right object, so
 * an action that writes should declare `result_subject` (docs/platform/PLUGIN-DEVELOPMENT.md).
 */
export function actionResultSubject(action: Pick<ActionDefinition["action"], "kind" | "subject_kinds" | "input_subject" | "result_subject">, input: unknown, output: unknown):
  { subject: ActionSubject; revision: string | null } | null {
  const kind = actionResultKind(action);
  if (action.kind === "query" || action.kind === "navigation" || !kind) return null;
  const at = actionDotPathValue;
  const token = (value: unknown): string | null => typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" && value ? value : null;
  if (action.result_subject) {
    const id = at(output, action.result_subject.id);
    return typeof id === "string" && id ? { subject: { kind, id }, revision: action.result_subject.revision ? token(at(output, action.result_subject.revision)) : null } : null;
  }
  // Undeclared: the output itself, or its one nested record, when it carries an id and a version or revision.
  const record = (value: unknown) => isRecord(value) && typeof value.id === "string" ? value : null;
  const nested = output && typeof output === "object" ? Object.values(output as Record<string, unknown>).map(record).filter(Boolean) : [];
  const found = record(output) ?? (nested.length === 1 ? nested[0]! : null);
  if (found) return { subject: { kind, id: String(found.id) }, revision: token(found.version ?? found.revision) };
  const named = action.input_subject ? at(input, action.input_subject.id) : record(input)?.id;
  return typeof named === "string" && named ? { subject: { kind, id: named }, revision: null } : null;
}

/**
 * Where the object a declared `result_subject` names stands now, in its owner's word, and whether it is there only since this call. Left out where the
 * action does not say.
 */
export function actionResultStanding(action: Pick<ActionDefinition["action"], "subject_kinds" | "result_subject" | "intake">, output: unknown): { readonly state?: string; readonly made?: true } {
  const declared = action.result_subject;
  if (!declared) return {};
  const state = declared.state && actionDotPathValue(output, declared.state), made = typeof declared.made === "object" ? actionDotPathValue(output, declared.made.unless) !== true : declared.made || action.intake !== undefined && action.intake.item_kind === actionResultKind(action);
  return { ...(typeof state === "string" && state ? { state } : {}), ...(made ? { made } : {}) };
}

/**
 * The object a call's input names, by what the action declares (`input_subject`, else `id`). It says what was asked for, whether or not the call
 * ran. An action about several kinds of object, or none, names nothing here, and neither does a creation.
 */
export function actionInputSubject(action: Pick<ActionDefinition["action"], "subject_kinds" | "input_subject" | "result_subject">, input: unknown): ActionSubject | null {
  // Among several involved kinds, only an explicit input path can name the same object as the declared result.
  if (!action.input_subject && (action.subject_kinds.length !== 1 || action.result_subject === false)) return null;
  const kind = action.subject_kinds.length === 1 ? action.subject_kinds[0] : actionResultKind(action);
  const id = actionDotPathValue(input, action.input_subject?.id ?? "id");
  return kind && typeof id === "string" && id ? { kind, id } : null;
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
  if (!isRecord(input) || !expectedId) return undefined;
  const at = actionDotPathValue;
  const rev = (value: unknown): string | number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value ? value : undefined;
  if (action.input_subject) {
    if (at(input, action.input_subject.id) !== expectedId) return undefined;
    return action.input_subject.expected_revision ? rev(at(input, action.input_subject.expected_revision)) : undefined;
  }
  if (input.id !== expectedId) return undefined;
  return rev(input.expected_revision ?? input.expected_version);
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
