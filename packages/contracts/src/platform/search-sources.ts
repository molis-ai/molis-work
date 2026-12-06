import { ActionError } from "./action-errors.js";
import type { ActionAudience, ActionDefinition, ActionHandlerBinding, ActionCallContext } from "./actions.js";
import type { PluginRefreshPolicy } from "./refresh.js";
import { bindActionHandler, inputSchemaFor } from "./action-input.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "./action-subjects.js";

/**
 * How a plugin hands its searchable objects to the system search (specs/archive/system-search §5.1).
 * The plugin keeps its own store and rules; search only calls these declared actions with the caller's authority.
 */
export const SEARCH_ENTRIES_INPUT_TYPE = "molis.search.entries.window.v1";
export const SEARCH_ENTRIES_OUTPUT_TYPE = "molis.search.entries.page.v1";
export const SEARCH_ENTRIES_PAGE_LIMIT = 500;

/** Where the person opens an object: the Workbench plugin surface and the object's id inside it. */
export interface SearchOpenTarget { surface: string; id: string }
/** Static declaration read from the directory: which object kinds a source lists, and where each opens. */
export interface SearchSourceKind {
  kind: string; title: string; surface: string;
  /** The icon an object of this kind shows wherever the shell draws one (the SDK's `PLUGIN_ICON_NAMES`); none is a plain file (M8). */
  glyph?: string;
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

export const SEARCH_SURFACE_SCHEMA = { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+)*$" } as const;
const id = { type: "string", minLength: 1 };
const text = (maxLength: number) => ({ type: "string", maxLength });
const nullableText = { type: ["string", "null"] } as const;
export const SEARCH_OPEN_TARGET_SCHEMA = { type: "object", properties: { surface: SEARCH_SURFACE_SCHEMA, id }, required: ["surface", "id"] };
const open = { anyOf: [{ type: "null" }, SEARCH_OPEN_TARGET_SCHEMA] };
export const SEARCH_ENTRIES_INPUT_SCHEMA = { type: "object", properties: { cursor: nullableText, limit: { type: "integer", minimum: 1, maximum: SEARCH_ENTRIES_PAGE_LIMIT } },
  required: ["cursor", "limit"] } as const;
export const SEARCH_ENTRY_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, revision: { ...id, maxLength: 200 }, title: text(1000), summary: text(4000),
  updated_at: nullableText, content: { enum: ["context", "summary"] }, open }, required: ["subject", "revision", "title", "summary", "updated_at", "content", "open"] };
export const SEARCH_ENTRIES_OUTPUT_SCHEMA = { type: "object", properties: { entries: { type: "array", maxItems: SEARCH_ENTRIES_PAGE_LIMIT, items: SEARCH_ENTRY_SCHEMA },
  next_cursor: nullableText, collection_revision: { ...id, maxLength: 200 } }, required: ["entries", "next_cursor"] };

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
export function defineSearchEntriesAction(capabilityId: string, version: number, kinds: readonly SearchSourceKind[], title: string, permissions: readonly string[],
  scope: "home" | "project" = "project", audiences: readonly ActionAudience[] = SEARCH_SOURCE_AUDIENCES): ActionDefinition<SearchEntriesInput, SearchEntriesPage> {
  return { capability_id: capabilityId, version: version, operation: "query", action: { ...metadata(kinds, `列出可搜索的${/^[A-Za-z]/.test(title) ? " " : ""}${title}`, permissions, scope, audiences),
    description: `按版本分页列出${title}的全部可搜索条目，供系统搜索建立与更新索引；不修改数据。`,
    input_type: SEARCH_ENTRIES_INPUT_TYPE, output_type: SEARCH_ENTRIES_OUTPUT_TYPE, input_schema: inputSchemaFor<SearchEntriesInput>()(SEARCH_ENTRIES_INPUT_SCHEMA), output_schema: SEARCH_ENTRIES_OUTPUT_SCHEMA } };
}

export function isSearchEntriesSource(action: { input_type?: string; output_type?: string }): boolean {
  return action.input_type === SEARCH_ENTRIES_INPUT_TYPE && action.output_type === SEARCH_ENTRIES_OUTPUT_TYPE;
}

/** Text a plain-text index may hold: control characters removed, whitespace folded, cut to `max` UTF-16 units; a cut between the two halves of a character drops the lone half. */
export function searchText(value: unknown, max = 4000): string {
  const raw = typeof value === "string" ? value : value == null ? "" : String(value);
  // eslint-disable-next-line no-control-regex
  const cut = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max);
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

/**
 * Page a complete, current list of entries. Order is stable (kind, then id), the cursor is the last key given, and the
 * collection revision covers every entry's identity and revision, so a create, change or removal always changes it.
 */
export function searchEntriesPage(entries: readonly SearchEntry[], input: SearchEntriesInput): SearchEntriesPage & { collection_revision: string } {
  const key = (entry: SearchEntry) => `${entry.subject.kind}\u0000${entry.subject.id}`;
  const sorted = [...entries].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  for (let index = 1; index < sorted.length; index += 1) {
    if (key(sorted[index - 1]!) === key(sorted[index]!)) throw new ActionError("search.entry_duplicate", "搜索条目身份重复");
  }
  const collection_revision = searchRevisionOf(sorted.map(entry => `${key(entry)}\u0000${entry.revision}`));
  const start = input.cursor === null ? 0 : sorted.findIndex(entry => key(entry) > input.cursor!);
  const from = start < 0 ? sorted.length : start;
  const page = sorted.slice(from, from + input.limit);
  const last = page.at(-1);
  return { entries: page, next_cursor: from + page.length < sorted.length && last ? key(last) : null, collection_revision };
}

/** Bind a source's handler: the plugin supplies its current entries, the helper pages them. */
export function bindSearchEntriesHandler(definition: ActionDefinition<SearchEntriesInput, SearchEntriesPage>,
  list: (caller: ActionCallContext) => readonly SearchEntry[] | Promise<readonly SearchEntry[]>,
  availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => searchEntriesPage(await list(caller), input), availability ? { availability } : undefined);
}
