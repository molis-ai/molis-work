import { inputSchemaFor } from "../platform/action-types-meta.js";
import { PERSONAL_SPACE_PROJECT_ID, type PartitionLabel } from "../platform/partition-scope.js";
import type { Page, PageRequest } from "../platform/refresh.js";
import { type ActionDefinition, type ActionSubject, ACTION_SUBJECT_SCHEMA, SEARCH_OPEN_TARGET_SCHEMA, type SearchOpenTarget } from "../platform/actions.js";
import { FRAGMENT_ANY_OBJECT, defineFragmentOffersAction, type FragmentActionOffer, type FragmentOfferChoice, type FragmentOffersInput } from "../platform/action-presentation.js";

/** P10. Rank only the supplied texts and return the original zero-based positions of all full-text matches. */
export type RankTextCandidates = (query: string, candidates: readonly string[]) => number[];

export const SEARCH_PROVIDER_ID = "system.search";
export const SEARCH_READ_PERMISSION = "search:read";
export const SEARCH_MANAGE_PERMISSION = "search:manage";
export const SEARCH_PERMISSIONS = [SEARCH_READ_PERMISSION, SEARCH_MANAGE_PERMISSION] as const;

/**
 * `project` searches the caller's partition. `personal` covers accessible personal-space and Home-level sources.
 * `all` combines these scopes. A plugin stays in its own partition. Only the local person acting directly can use
 * `everywhere`, which also reaches the other currently open projects without waking closed ones (C-11).
 */
export type SearchScope = "project" | "personal" | "all" | "everywhere";
export interface SearchQueryRequest {
  query: string;
  scope?: SearchScope;
  kinds?: string[];
  plugins?: string[];
  cursor?: string | null;
  limit?: number;
}
export type SearchHitField = "title" | "summary" | "content";
export interface SearchHit {
  /** Opaque and stable for one object of one source; pass it back to `search.open`. */
  hit_id: string;
  subject: ActionSubject;
  /**
   * The partition the object lives in: `"personal"` for the personal space, a project id otherwise. null only for Home-level content of
   * the platform's own Home modules (such as Shelf), which belongs to no partition (batch 110: never "null = personal").
   */
  project_id: string | null;
  /** Home-level content has no partition label. */
  partition_label: PartitionLabel | null;
  plugin_id: string;
  plugin_title: string;
  source: { capability_id: string; provider_id: string };
  title: string;
  snippet: string;
  /** [start, end) offsets of matched text inside `snippet`. */
  highlights: Array<[number, number]>;
  revision: string;
  updated_at: string | null;
  open: SearchOpenTarget | null;
  /** First match inside the original field, for placing the reader at the hit. */
  locator: { field: SearchHitField; offset: number; length: number; text: string };
}
/** Partition label of a search source (batch 110): each result names the space it is in. */
export type SearchSourceScope = "project" | "personal" | "home";
export type SearchSourceState = "ready" | "indexing" | "stale" | "failed" | "unavailable" | "disabled";
export interface SearchSourceStatus {
  plugin_id: string;
  title: string;
  /** Where the source's content lives: a project, the personal space, or the Home itself (Home-level platform modules such as Shelf). */
  scope: SearchSourceScope;
  state: SearchSourceState;
  reason: string | null;
  indexed_at: string | null;
  entries: number;
}
/** complete: every source is current; partial: results are valid but some source failed, is stale or still indexing; indexing: nothing indexed yet. */
export type SearchQueryStatus = "complete" | "partial" | "indexing" | "empty_scope";
/** One other project of this Home in an `everywhere` answer; `searched: false` when it is not open, so nothing of it was searched. */
export interface SearchProjectReach {
  project_id: string;
  title: string;
  searched: boolean;
}
export interface SearchQueryResponse {
  status: SearchQueryStatus;
  hits: SearchHit[];
  next_cursor: string | null;
  sources: SearchSourceStatus[];
  /** `everywhere` only: the other projects, by name (the personal space is not one of them). */
  projects?: SearchProjectReach[];
}
export interface SearchOpenRequest { hit_id: string }
export type SearchOpenResponse =
  | { state: "ok"; hit_id: string; subject: ActionSubject; open: SearchOpenTarget | null; title: string; revision: string }
  | { state: "missing"; hit_id: string; reason: string }
  | { state: "unavailable"; hit_id: string; reason: string };
export interface SearchStatusResponse { sources: SearchSourceStatus[] }
/**
 * Objects a person may pick to answer a question that asks for one (specs/ai-interaction-experience H3): found in the caller's
 * project by kind, and each read again just now through its owner's reader with the caller's authority. A candidate is never
 * offered by a model, and the Host reads a picked one again before the answer goes on (the same read, `confirmReferences`).
 */
export interface SearchReferencesRequest {
  /** The kinds the question allows. */
  kinds: string[];
  query: string;
  limit?: number;
}
export interface SearchReferenceCandidate {
  kind: string;
  id: string;
  /** The title its owner gives it now. */
  label: string;
  revision: string;
  plugin_title: string;
  snippet: string;
}
export interface SearchReferencesResponse {
  /** As for `search.query`: `partial` or `indexing` say some objects may not be found yet. */
  status: SearchQueryStatus;
  candidates: SearchReferenceCandidate[];
}

export interface SearchRebuildRequest { scope?: SearchScope }
export interface SearchRebuildResponse { cleared: number; sources: SearchSourceStatus[] }

const text = { type: "string" };
const nullableText = { type: ["string", "null"] } as const;
const token = { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-zA-Z0-9_.:-]+$" } as const;
const scope = { enum: ["project", "personal", "all", "everywhere"] } as const;
const sourceStatus = { type: "object", properties: { plugin_id: text, title: text, scope: { enum: ["project", "personal", "home"] },
  state: { enum: ["ready", "indexing", "stale", "failed", "unavailable", "disabled"] }, reason: nullableText, indexed_at: nullableText, entries: { type: "integer", minimum: 0 } },
  required: ["plugin_id", "title", "scope", "state", "reason", "indexed_at", "entries"] };
const hit = { type: "object", properties: { hit_id: { type: "string", minLength: 1 }, subject: ACTION_SUBJECT_SCHEMA, project_id: nullableText,
  partition_label: { anyOf: [{ type: "null" },
    { type: "object", properties: { kind: { const: "personal" }, partition_id: { const: PERSONAL_SPACE_PROJECT_ID } }, required: ["kind", "partition_id"] },
    { type: "object", properties: { kind: { const: "project" }, partition_id: text, title: text }, required: ["kind", "partition_id", "title"] }] }, plugin_id: text, plugin_title: text,
  source: { type: "object", properties: { capability_id: text, provider_id: text }, required: ["capability_id", "provider_id"] },
  title: text, snippet: text, highlights: { type: "array", items: { type: "array", items: { type: "integer", minimum: 0 }, minItems: 2, maxItems: 2 } },
  revision: text, updated_at: nullableText, open: { anyOf: [{ type: "null" }, SEARCH_OPEN_TARGET_SCHEMA] },
  locator: { type: "object", properties: { field: { enum: ["title", "summary", "content"] }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 0 }, text },
    required: ["field", "offset", "length", "text"] } },
  required: ["hit_id", "subject", "project_id", "partition_label", "plugin_id", "plugin_title", "source", "title", "snippet", "highlights", "revision", "updated_at", "open", "locator"] };
const sources = { type: "array", items: sourceStatus };

const metadata = {
  kind: "query" as const, effect: "read" as const, scope: "home" as const, scheduling: "concurrent" as const, subject_kinds: [] as string[],
  audiences: ["user", "agent", "workflow", "mcp", "plugin"] as ("user" | "agent" | "workflow" | "mcp" | "plugin")[],
};

/**
 * What search offers for a word selected anywhere (specs/archive/contextual-interaction §10 P2): where else it appears. The
 * workbench shows the result in its own search palette, so nothing is written and the person opens what they choose.
 */
export const SEARCH_FRAGMENT_CHOICES: readonly FragmentOfferChoice[] = [
  { offer_id: "find", title: "Find in project", intent: "understand", apply: "result",
    hint: "Find other occurrences of the selected word in this project and personal materials.",
    title_text: { key: "workbench.contextual.find.title" }, hint_text: { key: "workbench.contextual.find.hint" },
    action: { capability_id: "search.query" }, granularities: ["word"] },
];

/** `search.query` input for a selected word; pure. */
export function prepareSearchFragmentOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const word = input.fragment.granularity === "word" ? (input.fragment.targets[0]?.text ?? "").trim() : "";
  if (!word) return [];
  return [{ offer_id: "find", title: "Search this project", action: { capability_id: "search.query", provider_id: SEARCH_PROVIDER_ID }, input: { query: word } }];
}

/** Registered once by the Host as `system.search`; every entry reaches them through the shared directory. */
export const searchActions = {
  fragmentOffers: defineFragmentOffersAction("search.fragment.offers", [FRAGMENT_ANY_OBJECT], "Find actions for a selection", [SEARCH_READ_PERMISSION], SEARCH_FRAGMENT_CHOICES, "home"),
  query: { capability_id: "search.query", operation: "query", action: { ...metadata, permissions: [SEARCH_READ_PERMISSION],
    title: "Search content", description: "Search actual content from connected plugins within the project and personal scope. Return references, owning plugins, summaries and opening locations only for sources the caller can currently read.",
    result_items: { list: "hits", id: "hit_id", title: "title" }, reads_project: true,
    input_schema: inputSchemaFor<SearchQueryRequest>()({ type: "object", properties: { query: { type: "string", minLength: 1, pattern: "\\S" }, scope,
      kinds: { type: "array", items: token }, plugins: { type: "array", items: token }, cursor: nullableText,
      limit: { type: "integer", minimum: 1 } }, required: ["query"] }),
    output_schema: { type: "object", properties: { status: { enum: ["complete", "partial", "indexing", "empty_scope"] }, hits: { type: "array", items: hit }, next_cursor: nullableText, sources,
      projects: { type: "array", items: { type: "object", properties: { project_id: text, title: text, searched: { type: "boolean" } }, required: ["project_id", "title", "searched"] } } },
      required: ["status", "hits", "next_cursor", "sources"] } } } as ActionDefinition<SearchQueryRequest, SearchQueryResponse>,
  open: { capability_id: "search.open", operation: "query", action: { ...metadata, permissions: [SEARCH_READ_PERMISSION],
    title: "Open a search result", description: "Ask the original provider to check that a search result still exists and remains readable. Return its current destination. Report deleted objects and remove them from the index. Do not change business data.",
    input_schema: inputSchemaFor<SearchOpenRequest>()({ type: "object", properties: { hit_id: { type: "string", minLength: 1, maxLength: 2000 } }, required: ["hit_id"] }),
    output_schema: { anyOf: [
      { type: "object", properties: { state: { const: "ok" }, hit_id: text, subject: ACTION_SUBJECT_SCHEMA, open: { anyOf: [{ type: "null" }, SEARCH_OPEN_TARGET_SCHEMA] }, title: text, revision: text },
        required: ["state", "hit_id", "subject", "open", "title", "revision"] },
      { type: "object", properties: { state: { enum: ["missing", "unavailable"] }, hit_id: text, reason: text }, required: ["state", "hit_id", "reason"] },
    ] } } } as ActionDefinition<SearchOpenRequest, SearchOpenResponse>,
  references: { capability_id: "search.references", operation: "query", action: { ...metadata, permissions: [SEARCH_READ_PERMISSION],
    audiences: ["user", "plugin"] as ("user" | "plugin")[],
    title: "Find referenceable objects", description: "Find readable objects by type in the current project for the person to choose when answering a question. Recheck each object with its owning plugin. Read only.",
    input_schema: inputSchemaFor<SearchReferencesRequest>()({ type: "object", properties: { kinds: { type: "array", minItems: 1, uniqueItems: true, items: token },
      query: { type: "string", minLength: 1, pattern: "\\S" }, limit: { type: "integer", minimum: 1 } }, required: ["kinds", "query"] }),
    output_schema: { type: "object", properties: { status: { enum: ["complete", "partial", "indexing", "empty_scope"] }, candidates: { type: "array", items: { type: "object",
      properties: { kind: text, id: text, label: text, revision: text, plugin_title: text, snippet: text }, required: ["kind", "id", "label", "revision", "plugin_title", "snippet"] } } },
      required: ["status", "candidates"] } } } as ActionDefinition<SearchReferencesRequest, SearchReferencesResponse>,
  status: { capability_id: "search.status", operation: "query", action: { ...metadata, permissions: [SEARCH_READ_PERMISSION],
    title: "View indexing status", description: "Inspect each plugin's indexing state in the current scope, including ready, initial indexing, read failure or disabled.",
    input_schema: inputSchemaFor<{ scope?: SearchScope }>()({ type: "object", properties: { scope } }),
    output_schema: { type: "object", properties: { sources }, required: ["sources"] } } } as ActionDefinition<{ scope?: SearchScope }, SearchStatusResponse>,
  rebuild: { capability_id: "search.rebuild", operation: "command", action: { ...metadata, kind: "operation" as const, effect: "local_write" as const, audiences: ["user"] as ("user")[],
    permissions: [SEARCH_MANAGE_PERMISSION], title: "Rebuild the search index", description: "Delete the index for the current scope and rebuild it from plugin sources. Do not change business data.",
    input_schema: inputSchemaFor<SearchRebuildRequest>()({ type: "object", properties: { scope } }),
    output_schema: { type: "object", properties: { cleared: { type: "integer", minimum: 0 }, sources }, required: ["cleared", "sources"] } } } as ActionDefinition<SearchRebuildRequest, SearchRebuildResponse>,
};

/* ---- Technical index port: implemented by packages/storage, used only by horizontal/search. No business meaning. ---- */

export interface SearchIndexSourceRecord {
  source_key: string;
  project_id: string | null;
  provider_id: string;
  capability_id: string;
  plugin_id: string;
  title: string;
  /** Collection revision of the last complete pass; null before the first one finishes. */
  collection_revision: string | null;
  state: "ready" | "indexing" | "failed";
  error: string | null;
  synced_at: number | null;
  checked_at: number | null;
}
/** The owner’s indexable text and the authority needed to search it. */
export interface SearchIndexDocument {
  source_key: string;
  kind: string;
  object_id: string;
  project_id: string | null;
  revision: string;
  title: string;
  summary: string;
  content: string;
  updated_at: string | null;
  open: SearchOpenTarget | null;
  /** `context`: content came from the subject reader, so a caller must be able to read that kind to see it. */
  content_policy: "context" | "summary";
  /** A reader failed for this revision. Keep the summary searchable and retry the context. */
  context_pending?: true;
  /** The owner supplied only a partial original without a usable continuation. */
  content_truncated?: true;
}
/** D0030: paged catalog metadata; original text is read separately for one selected subject. */
export type SearchIndexMetadata = Omit<SearchIndexDocument, "content"> & { content_chars: number; has_content: boolean };
export interface SearchIndexCatalogPage { entries: SearchIndexMetadata[]; next_cursor: string | null }
export interface SearchIndexMatch {
  source_key: string;
  kind: string;
  object_id: string;
  project_id: string | null;
  revision: string;
  title: string;
  updated_at: string | null;
  open: SearchOpenTarget | null;
  score: number;
  snippet: string;
  highlights: Array<[number, number]>;
  locator: { field: SearchHitField; offset: number; length: number; text: string };
}
/** Each source the caller may see, and the kinds whose reader-provided content it may see. */
export interface SearchIndexQuery {
  /** Bound by the caller-facing search service. */
  reader?: string;
  selection?: readonly unknown[];
  query: string;
  sources: readonly { source_key: string; readable_kinds: readonly string[] }[];
  kinds?: readonly string[];
  cursor?: string | null;
  limit: number;
  /** Those the caller is not told of (`reads_without`): passed over as a page is filled, so that they take nobody's place in it. */
  without?(document: { readonly kind: string; readonly object_id: string; readonly project_id: string | null }): boolean;
}
export interface SearchIndexPort {
  sources(filter?: { project_id?: string | null; provider_id?: string }): SearchIndexSourceRecord[];
  source(sourceKey: string): SearchIndexSourceRecord | null;
  saveSource(record: SearchIndexSourceRecord): void;
  /** Removes the source and every document it indexed. */
  removeSource(sourceKey: string): number;
  removeProject(projectId: string): number;
  /** `${kind}\u0000${object_id}` → revision, for one source, null while context is pending. */
  revisions(sourceKey: string): Map<string, string | null>;
  count(sourceKey: string): number;
  upsert(documents: readonly SearchIndexDocument[]): void;
  remove(sourceKey: string, keys: readonly { kind: string; object_id: string }[]): void;
  document(sourceKey: string, kind: string, objectId: string): SearchIndexDocument | null;
  /** Stable keyset pages, at most 200 entries, without any document body. */
  catalog(projectId: string, cursor?: string, reader?: string): SearchIndexCatalogPage;
  search(query: SearchIndexQuery): { matches: SearchIndexMatch[]; next_cursor: string | null };
  /**
   * One project's documents that hold some of the words of a question (CJK adjacent pairs and words), best first: the loose
   * ranking project knowledge fills a search and orders its catalog with (specs/project-knowledge §6.4). Not the system search,
   * and it knows no caller: the knowledge service hands in its own visibility rule as `only`, and a document it refuses is passed
   * over as the answer is filled, so that it takes nobody's place in `limit`. With `snippets`, the best ones carry the indexed text
   * around where most of the terms meet (empty for a summary-only document, and past the first few); without, `snippet` is empty.
   */
  related(projectId: string, query: string, limit: number, options?: { only?(document: { readonly kind: string; readonly object_id: string }): boolean; snippets?: boolean }): Array<{ kind: string; object_id: string; snippet: string }>;
  clear(): number;
  close(): void;
}

/** Stable key of one source registration in one scope. */
export function searchSourceKey(input: { project_id: string | null; provider_id: string; capability_id: string }): string {
  return JSON.stringify([input.project_id ?? "", input.provider_id, input.capability_id]);
}

/**
 * One plugin library the overview index reads (specs/unified-partition-plugins §6.1, batch 106): the partition and installation are the
 * platform's stamp, `path` comes from the partition layout (`partitionPluginScope(...).libraryPath`), never from the plugin.
 */
export interface OverviewIndexLibrary {
  readonly partition_id: string;
  readonly install_id: string;
  readonly plugin_id: string;
  readonly path: string;
  readonly kinds: readonly import("../platform/plugin-data-specs.js").OverviewKind[];
  /**
   * Where the rows are: the plugin's own partition library (`molis_overview_rows`, the default), or the platform's own "waiting on you"
   * projection (`attention`), which its owner module projects into `notification` rows; the index never reads that table itself.
   */
  readonly table?: "library" | "attention";
}
/** A row of a plugin's overview table as stored: the platform's columns (`OVERVIEW_TABLE_SQL`), nothing else. */
export type OverviewTableRow = Readonly<Record<string, string | number | null>>;
/** A row of the overview index as kept: the stamp, and the summary fields read from the table. */
export interface OverviewIndexStoredRow {
  readonly partition_id: string;
  readonly install_id: string;
  readonly plugin_id: string;
  readonly kind: import("../platform/plugin-data-specs.js").OverviewKind;
  readonly row_id: string;
  readonly fields: Readonly<Record<string, unknown>>;
}
/**
 * The overview index's storage, beside the search index in the Home's rebuildable `search/search.db` (packages/storage). A cache: a
 * missing or outdated index is rebuilt empty, and every library is then read again.
 */
export interface OverviewIndexPort {
  /** Whether the index knows this library, and whether it has to be read again. */
  state(partitionId: string, installId: string): { readonly dirty: boolean } | null;
  track(library: OverviewIndexLibrary): void;
  markDirty(partitionId: string, installId?: string): void;
  /** Each continuation reads the owner's next keyset page under the owner's partition confinement checks. */
  readLibrary(library: OverviewIndexLibrary): Generator<Page<OverviewTableRow>, boolean> | null;
  /** Writes a hidden generation a page at a time. Publish after all pages and their reminders succeeded. */
  stage(library: OverviewIndexLibrary): OverviewIndexStage;
  removeInstall(installId: string, partitionId?: string): void;
  removePartition(partitionId: string): void;
  rows(query: PageRequest & { readonly reader?: string; readonly partitions: readonly string[]; readonly kinds: readonly string[];
    readonly ownerRow?: { readonly install_id: string; readonly row_id: string } }): Page<OverviewIndexStoredRow>;
  close(): void;
}

export interface OverviewReminder { readonly entry_key: string; readonly due_at: string }
export interface OverviewIndexStage {
  clear(): Generator<void>;
  write(rows: readonly { row: OverviewIndexStoredRow; sortAt: string | null }[]): void;
  reminder(entryKey: string): string | null;
  reminders(): Generator<readonly OverviewReminder[]>;
  publish(): void;
  discardPrevious(): Generator<void>;
}
