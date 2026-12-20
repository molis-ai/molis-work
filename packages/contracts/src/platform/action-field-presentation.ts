import type { OwnedTextRef, TextArgs } from "./ui-text.js";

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
  markdown: "Body", folder_id: "Folder", project_id: "Project", starred: "Starred",
} as const satisfies Record<CommonActionField, string>;

/** The stable `common.action-field.*` key for a common schema field name, or `undefined` when it is not a common field. */
export function actionFieldLabelKey(key: string): string | undefined {
  return isCommonActionField(key) ? COMMON_ACTION_FIELD_KEYS[key] : undefined;
}

export function actionFieldLabelSource(key: string, declared?: { title?: string; description?: string }, readText?: ActionFieldTextReader): { label: string; defaultKey?: CommonActionField } {
  if (declared?.title) return { label: declared.title };
  if (isCommonActionField(key)) {
    return { label: readText?.(COMMON_ACTION_FIELD_KEYS[key]) || COMMON_FIELD_LABELS[key], defaultKey: key };
  }
  return { label: declared?.description && declared.description.length <= 24 ? declared.description : key };
}

export function actionFieldLabel(key: string, declared?: { title?: string; description?: string }, readText?: ActionFieldTextReader): string {
  return actionFieldLabelSource(key, declared, readText).label;
}

/** Text keys shared by the declarations and readers of annotated choices. A schema cannot name arbitrary words. */
export const ACTION_FIELD_CHOICE_KEYS = {
  "none": "workbench.assistant-choice.once",
  "daily": "workbench.assistant-choice.daily",
  "weekly": "workbench.assistant-choice.weekly",
  "quiet": "workbench.assistant-choice.quiet",
  "pause": "workbench.assistant-choice.pause",
  "failed": "workbench.assistant-choice.failed",
  "needs-decision": "workbench.assistant-choice.needs-decision",
  "completed": "workbench.assistant-choice.completed",
  "result": "workbench.assistant-choice.result",
  "material": "workbench.assistant-choice.material",
  "reminder": "workbench.assistant-choice.reminder",
  "connection": "workbench.assistant-choice.connection",
  "plugin": "workbench.assistant-choice.plugin",
} as const;
export type ActionFieldChoiceKey = (typeof ACTION_FIELD_CHOICE_KEYS)[keyof typeof ACTION_FIELD_CHOICE_KEYS];
const choiceKeys = Object.values(ACTION_FIELD_CHOICE_KEYS);

interface ParsedChoiceEntry {
  readonly value: string;
  readonly title?: string;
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
      const { const: value, title, $comment } = item as { const: string; title?: unknown; $comment?: unknown };
      const key: ActionFieldChoiceKey | undefined = typeof $comment === "string" ? choiceKeys.find(word => $comment === "i18n:" + word) : undefined;
      return { value, ...(typeof title === "string" ? { title } : {}), ...(key ? { key } : {}) };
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

/**
 * Structured choices carry const, title and an optional text key. A plain enum keeps its values. Descriptions are prose.
 */
export function actionFieldOptions(declared?: unknown, readText?: ActionFieldTextReader): Array<{ value: string; label: string }> | null {
  const entries = parseChoiceEntries(declared);
  if (!entries) return null;
  return entries.map(entry => {
    const key: ActionFieldChoiceKey | undefined = entry.key;
    const translated = key ? readText?.(key) : undefined;
    return { value: entry.value, label: translated || entry.title || entry.value };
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
export function actionFieldValue(key: string, value: unknown, declared?: unknown, readText?: ActionFieldTextReader): string {
  if (typeof value === "string" && actionFieldInput(declared) === "datetime") return localMoment(value) ?? value;
  if (typeof value === "string") return actionFieldOptions(declared, readText)?.find(option => option.value === value)?.label ?? value;
  if (typeof value === "number" && /_time$/.test(key) && Number.isInteger(value) && value >= 0 && value < 1440) {
    return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }
  if (value && typeof value === "object" && (value as { type?: unknown }).type === "doc") {
    const inline = (node: unknown): string => !node || typeof node !== "object" ? "" : typeof (node as { text?: unknown }).text === "string" ? (node as { text: string }).text
      : (node as { type?: unknown }).type === "hard_break" ? "\n"
      : Array.isArray((node as { content?: unknown }).content) ? ((node as { content: unknown[] }).content).map(inline).join("") : "";
    return ((value as { content?: unknown[] }).content ?? []).map(inline).join("\n");
  }
  if (Array.isArray(value) && value.every(item => typeof item === "string")) {
    const options = actionFieldOptions(actionFieldItemsSchema(declared), readText);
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
