import { objectSchema as object, arraySchema as array, nullableSchema as nullable, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
export const pageRequest = { cursor: nullable(text), page_size: { type: "integer", minimum: 1 } } as const;
export const pageFields = <T>(item: T) => ({ items: array(item), next_cursor: nullable(text) });
export const id = { type: "string", minLength: 1, maxLength: 200 } as const;
export const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } as const;
export const boolean = { type: "boolean" } as const;
/** A row's revision: 1 when created, one more with every write. The uncategorized category is 0 until its colour is first changed. */
export const revision = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
export const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const minute = nullable({ type: "integer", minimum: 0, maximum: 1439 });
const reminder = nullable({ type: "integer", minimum: 0, maximum: 10_080 });
const title = { type: "string", minLength: 1, pattern: "\\S" } as const;
const kind = { enum: ["task", "event"] } as const;
const weekdays = { type: "array", items: { type: "integer", minimum: 1, maximum: 7 }, uniqueItems: true, minItems: 1 } as const;
export const scope = { enum: ["onlyThis", "thisAndFuture", "all"], description: "Use onlyThis for the occurrence on original_date, thisAndFuture for that occurrence and later ones, or all for the entire series." } as const;

const occurrenceFields = { title: text, kind, category_id: id, notes: text, start_date: date, end_date: date, start_time: minute, end_time: minute, reminder_minutes: reminder } as const;
const entryFields = { id, ...occurrenceFields, time_zone: text, revision, created_at: text, updated_at: text } as const;
export const category = object({ id, name: text, color: text, sort_index: revision, revision, other_name: nullable(text) });
/** Lines another writer put in that the person had not seen: the line they start on in the body (from 0), and what they are. */
const marks = array(object({ start: revision, text }));
export const item = object({ ...entryFields, completed_at: nullable(text) });
export const series = object({ ...entryFields, weekdays, until: nullable(date),
  exceptions: { type: "object", additionalProperties: object({ deleted: { const: true }, patch: object(occurrenceFields, []) }, []) },
  completions: { type: "object", additionalProperties: text } });
export const occurrence = object({ ...entryFields, completed_at: nullable(text), series_id: nullable(id), original_date: nullable(date) });
export const note = object({ id, title: text, body: text, day: nullable(date), revision, created_at: text, updated_at: text, other_title: nullable(text), body_marks: marks });
export const noteSummary = object({ id, name: text, title: text, day: nullable(date), revision, updated_at: text, excerpt: text });
/** Rows taken back by `jelly.restore`, as the command that removed or moved them returned them. */
const rowGroups = { categories: array(category), items: array(item), series: array(series), notes: array(note) };
export const rows = object(rowGroups, []);
export const restoreInput = object({ ...rowGroups, modified: array(object({ kind: { enum: ["item", "series"] }, id, digest: { type: "string", pattern: "^[0-9a-f]{64}$" } })) }, []);

/** A new entry. Times are both given or both left out (all day); the time zone defaults to the Home's. */
/** An entry's own id: `@` is left out, since an occurrence of a series is named `<series id>@<date>`. */
const entryId = { ...id, pattern: "^[^@]+$" } as const;
export const itemInput = object({ id: entryId, title, kind, category_id: id, notes: text, start_date: date, end_date: date, start_time: minute, end_time: minute, reminder_minutes: reminder, time_zone: text, completed: boolean }, ["title", "start_date"]);
/** What one day's entry may change, for a one-off entry and for an occurrence of a series alike (`pickOccurrence` reads these). */
const occurrencePatch = { title, kind, category_id: id, notes: text, start_date: date, end_date: date, start_time: minute, end_time: minute, reminder_minutes: reminder } as const;
export const itemPatch = object({ ...occurrencePatch, time_zone: text, completed: boolean }, []);
export const seriesInput = object({ id: entryId, title, kind, category_id: id, notes: text, start_date: date, end_date: date, start_time: minute, end_time: minute, reminder_minutes: reminder, time_zone: text, weekdays, until: nullable(date) }, ["title", "start_date", "weekdays"]);
export const seriesPatch = object({ ...occurrencePatch, weekdays, until: nullable(date), completed: boolean }, []);
export type JellySeriesPatch = InferActionInput<typeof seriesPatch>;

export const notesInput = object({ day: nullable(date), query: text, ...pageRequest }, []);
export type JellyNotesRequest = InferActionInput<typeof notesInput>;
