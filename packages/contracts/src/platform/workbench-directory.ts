import { objectSchema as closed } from "./shared-helpers.js";
import type { ActionDefinition, ActionSchema } from "./actions.js";
import { inputSchemaFor } from "./action-types-meta.js";
import { TEXT_REF_SCHEMA, type TextRef } from "./ui-surface-types.js";

/**
 * What a plugin lists in the workbench's one directory while a page of it is in front (decision 104). The plugin answers with rows
 * and the platform draws them, so every plugin's list reads the same. Found by the action's types, like a search source: a plugin
 * that declares this query has a directory, one that does not leaves no empty group.
 */
export const DIRECTORY_LIST_INPUT_TYPE = "molis.directory.list.query.v1";
export const DIRECTORY_LIST_OUTPUT_TYPE = "molis.directory.list.v1";

/** `limit` is how many rows the directory has room for; what is left out is counted in `more`, never dropped in silence. */
export interface DirectoryListInput {
  limit: number;
  /** Rows already shown on the full page, after matching. Used by the SDK title directory. */
  offset?: number;
  /** Only this group's terms. Missing values select each filter's first choice. */
  search?: string;
  /** The object being read from this result, if opening it can itself change its membership. */
  opened?: string;
  filters?: { id: string; value: string }[];
}

/** The group's terms when someone asks for its complete page. No preview limit or retained item. */
export type DirectoryPageQuery = Pick<DirectoryListInput, "search" | "filters">;

/** Optional, declarative group controls. A click only opens the declaring plugin's view or its existing intake. */
export interface DirectoryTools<Label = TextRef> {
  /** View to open with this group’s search and filters when the person selects its name or remaining count. */
  page?: string;
  search?: Label;
  filters?: { id: string; label: Label; choices: { value: string; label: Label }[] }[];
  add?: { label: Label; target: "view" | "intake"; id: string; panel?: string };
}
export interface DirectoryListRow {
  /** The object's id in the plugin's own page, as `host.openItem` takes it; for a `collection`, the view id `host.openView` takes. */
  id: string;
  title: string;
  /** Still readable, but no longer counted as a match (e.g. just marked read). */
  retained?: boolean;
  /** The object's kind, when `id` is also the id its owner knows it by: what the platform does with an object (publishing it) is then offered on the row. */
  kind?: string;
  /** The declaring plugin's own item view, passed to `host.openItem` when the same id can name objects in different views. */
  view?: string;
  /** A row opens an object. `collection` opens the plugin's page on one of its collections (a folder, a source). */
  opens?: "collection";
  /** Something is going on in it: it waits for the person, or work is under way. A row at rest has none. */
  state?: "waiting" | "running";
}
export interface DirectoryListSection {
  /** A name the person gave (a folder, a source). */
  title?: string;
  /** Words of the plugin's own, from its language files. */
  title_text?: TextRef;
  rows: DirectoryListRow[];
}
export interface DirectoryList {
  sections: DirectoryListSection[];
  more: number;
  /** Some sources could not be read. The rows are usable, but the total and completeness are unknown. */
  partial?: boolean;
  tools?: DirectoryTools;
}

const text = { type: "string", minLength: 1 } as const;
export const DIRECTORY_LIST_INPUT_SCHEMA = closed({
  limit: { type: "integer", minimum: 1 }, offset: { type: "integer", minimum: 0 }, search: { type: "string" }, opened: text,
  filters: { type: "array", items: closed({ id: text, value: text }, ["id", "value"]) },
}, ["limit"]);
inputSchemaFor<DirectoryListInput>()(DIRECTORY_LIST_INPUT_SCHEMA);
export const DIRECTORY_LIST_OUTPUT_SCHEMA: ActionSchema = closed({
  sections: { type: "array", items: closed({ title: text, title_text: TEXT_REF_SCHEMA,
    rows: { type: "array", items: closed({ id: text, title: { type: "string" }, retained: { type: "boolean" }, kind: text,
      view: { ...text, maxLength: 100, pattern: "^[a-zA-Z0-9_-]+$" }, opens: { enum: ["collection"] }, state: { enum: ["waiting", "running"] } }, ["id", "title"]) } }, ["rows"]) },
  more: { type: "integer", minimum: 0 }, partial: { type: "boolean" },
  tools: closed({
    page: text, search: TEXT_REF_SCHEMA,
    filters: { type: "array", items: closed({
      id: text, label: TEXT_REF_SCHEMA,
      choices: { type: "array", minItems: 1, items: closed({ value: text, label: TEXT_REF_SCHEMA }, ["value", "label"]) },
    }, ["id", "label", "choices"]) },
    add: closed({ label: TEXT_REF_SCHEMA, target: { enum: ["view", "intake"] }, id: text, panel: text }, ["label", "target", "id"]),
  }, []),
}, ["sections", "more"]);

/** A plugin's directory. Only the person asks for it; it grants nothing and opens nothing by itself. Its words are the platform's, the same for every plugin. */
export function defineDirectoryListAction(capabilityId: string, permissions: readonly string[], scope: "home" | "project" = "project"): ActionDefinition<DirectoryListInput, DirectoryList> {
  return { capability_id: capabilityId, operation: "query", action: { title: "List directory rows", title_text: { key: "common.directory-list.title" },
    description: "List what the workbench directory shows for this plugin, in the plugin's own order. Read only.", description_text: { key: "common.directory-list.description" },
    kind: "query", effect: "read", scope, scheduling: "concurrent", audiences: ["user"], permissions: [...permissions], subject_kinds: [],
    input_type: DIRECTORY_LIST_INPUT_TYPE, output_type: DIRECTORY_LIST_OUTPUT_TYPE, input_schema: DIRECTORY_LIST_INPUT_SCHEMA, output_schema: DIRECTORY_LIST_OUTPUT_SCHEMA } };
}

export function isDirectoryListSource(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === DIRECTORY_LIST_INPUT_TYPE && action.output_type === DIRECTORY_LIST_OUTPUT_TYPE;
}
