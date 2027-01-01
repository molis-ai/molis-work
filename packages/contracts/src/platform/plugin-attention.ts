import type { AttentionCategory, AttentionEntryRecord, AttentionOwnedEntry, AttentionReason, AttentionStatus, AttentionSubjectType } from "../modules/attention-resumption.js";
import type { ContextEdge, ContextEdgeInput, ContextEdgeQuery } from "../modules/context-ledger.js";
import type { PluginDatabaseTransaction } from "./plugin-data-specs.js";
import { isPluginUuid } from "./plugin-identity.js";
import type { PluginSyncCollection } from "./plugin-sync.js";
import type { Page, PageRequest } from "./refresh.js";

/**
 * The project's Attention (the Inbox's entries: a reference to a subject and why it needs the person) and its Context Ledger
 * (the reference edges between objects) as services of the platform (PG-087, PG-094 S9-0b).
 *
 * An Attention entry is its owner's: the owner plugin writes it in its own library (`ATTENTION_TABLE_SQL`, through the SDK's
 * `attentionEntries(tx)`), in the same transaction as the business write it is about. What the person did with it (done, dismissed,
 * reopened) is the platform's: `services.attention.setStatus` records it apart from the owner's row, and a read merges the two by revision.
 */
export const PLUGIN_ATTENTION_READ_PERMISSION = "attention:read";
export const PLUGIN_ATTENTION_WRITE_PERMISSION = "attention:write";
export const PLUGIN_CONTEXT_LEDGER_READ_PERMISSION = "context-ledger:read";
export const PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION = "context-ledger:write";

/** The owner's entries table, in the owner's own library. Its format is the platform's; it names neither project nor owner. */
export const ATTENTION_ENTRIES_TABLE = "molis_attention_entries";
/** The id of the platform's sync collection for an owner's entries; only `ATTENTION_SYNC_COLLECTION` may use it. */
export const ATTENTION_SYNC_COLLECTION_ID = "molis_attention_entries";

/** The owner table's columns, in order: the SDK writes them, the platform reads and syncs the same ones. */
export const ATTENTION_ENTRY_COLUMNS = [
  "entry_id", "subject_type", "subject_id", "reason", "status", "detail_json", "revision", "incarnation", "created_at", "updated_at", "completed_at",
] as const;

/** The owner's entries table; a plugin that declares `attention.subjects` puts it in its library schema, as it does `OVERVIEW_TABLE_SQL`. */
export const ATTENTION_TABLE_SQL = `CREATE TABLE ${ATTENTION_ENTRIES_TABLE} (
  entry_id TEXT PRIMARY KEY CHECK (length(entry_id) BETWEEN 1 AND 500),
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'dismissed')),
  detail_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL CHECK (revision >= 1),
  incarnation TEXT NOT NULL CHECK (length(incarnation) BETWEEN 1 AND 500),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (subject_type, subject_id, reason)
);
CREATE INDEX ${ATTENTION_ENTRIES_TABLE}_status ON ${ATTENTION_ENTRIES_TABLE}(status, entry_id);`;

/**
 * The collection that carries the owner's entries between devices. An owner with its own library lists it as is in `sync.collections`;
 * the platform provides its binding (format, tracking and checks are the platform's), so the owner writes no sync code for it.
 */
export const ATTENTION_SYNC_COLLECTION: PluginSyncCollection = {
  id: ATTENTION_SYNC_COLLECTION_ID, title: "Attention", schema_version: 1, requires: [],
  // R8 platform catalog. The owner names this shared attention projection and its conflict rule.
  adapter: { projection: "owner", conflict: "keep-both" },
  tracking: [{ table: ATTENTION_ENTRIES_TABLE, key: [{ scope: "projectId" }, { literal: "attention" }, { column: "entry_id" }] }],
};

/**
 * Which kinds of subject a plugin's own objects are, for Attention (`attention` in the Manifest), in the plugin's own words. Only a
 * plugin that declares a type may write entries of it, with one of the reasons it declared for it; different plugins may declare the
 * same type, and each one's entries stay its own.
 */
export interface PluginAttentionDeclaration {
  readonly subjects: readonly PluginAttentionSubjectDeclaration[];
  /**
   * Which of `subjects` are the person's Inbox. A kind left out stays the plugin's own (read through `services.attention`);
   * declaring a kind never shows another plugin's entries.
   */
  readonly waiting?: readonly AttentionSubjectType[];
  /** Which kinds of the person's own content these entries tell of, so reads with `reads_without` leave them out. */
  readonly tells_of?: readonly string[];
}

/** One type of subject: the object kind its entries refer to (the kind the owner's actions use for it), and why one may need the person. */
export interface PluginAttentionSubjectDeclaration {
  readonly type: AttentionSubjectType;
  readonly object_kind: string;
  readonly reasons: readonly PluginAttentionReasonDeclaration[];
}

/** A reason, and what it asks of the person when it asks one thing: a waiting list puts decisions first, then acceptance, then failures. */
export interface PluginAttentionReasonDeclaration {
  readonly id: AttentionReason;
  readonly attention?: AttentionCategory;
}

/** One row of the owner's table, as the owner wrote it. */
export type PluginAttentionOwnedEntry = AttentionOwnedEntry;

/** One entry: its owner and its id, which is unique only within the owner's library. */
export interface PluginAttentionEntryReference {
  readonly owner_plugin_uuid: string;
  readonly entry_id: string;
}

/**
 * The one string that names an entry across owners, for a list that holds several owners' entries (the Inbox): its pages, routes,
 * subjects and links. It is `<owner plugin UUID>:<entry id>`. The owner in it only says where to look; who may read or handle the entry
 * still comes from the call, never from the key. Build it only here and read it only with `attentionEntryOfKey`.
 */
export function attentionEntryKey(entry: PluginAttentionEntryReference): string {
  return `${entry.owner_plugin_uuid}:${entry.entry_id}`;
}

/**
 * The entry a key names, or `undefined` for anything that is not a key. It splits at the first ':' only, since an owner's entry id may
 * hold ':' itself; what precedes it must be spelled as a plugin's UUID. A bare entry id is not a key.
 */
export function attentionEntryOfKey(key: string): PluginAttentionEntryReference | undefined {
  const at = key.indexOf(":");
  if (at < 0) return undefined;
  const owner = key.slice(0, at), entryId = key.slice(at + 1);
  return isPluginUuid(owner) && entryId ? { owner_plugin_uuid: owner, entry_id: entryId } : undefined;
}

/** A subject of one owner. */
export interface PluginAttentionSubjectReference {
  readonly owner_plugin_uuid: string;
  readonly subject_type: AttentionSubjectType;
  readonly subject_id: string;
}

/** What the person did with an entry: the platform records it, from the call's own actor and clock, never from what the owner wrote. */
export interface AttentionHandling {
  readonly status: AttentionStatus;
  /** The entry's revision the person acted on. A later revision of the owner's is a new state, shown again. */
  readonly seen_revision: number;
  readonly by: string;
  readonly at: string;
}

/**
 * An entry as a read gives it: the owner's row, with the project and owner the platform read it from, and the status in effect.
 * `status` (and `completed_at`) is the person's handling while the entry's revision is not past `handling.seen_revision`, and the
 * owner's own otherwise; `owner_status` is what the owner wrote.
 */
export interface PluginAttentionEntryRecord extends AttentionEntryRecord {
  /** The canonical object kind declared by this attention provider. */
  readonly object_kind?: string;
  /** What its reason asks of the person, as its owner declared it (`reasons[].attention`); absent when the reason asks no one thing. */
  readonly asks?: AttentionCategory;
  readonly owner_status: AttentionStatus;
  readonly handling: AttentionHandling | null;
}

/** A page of entries read owner by owner; an owner whose library could not be read this time is in `unavailable`. */
export interface AttentionPage<T> extends Page<T> {
  readonly unavailable?: readonly string[];
}

/** An entry for the owner to add; its project and owner are where it is written. The plugin vouches for the subject's existence. */
export interface PluginAttentionEntryInput {
  readonly subject_type: AttentionSubjectType;
  readonly subject_id: string;
  readonly reason: AttentionReason;
  readonly detail?: Record<string, unknown>;
  readonly entry_id?: string;
  readonly at?: string;
}

/**
 * The owner's writes of its own entries, inside its own write transaction. A status the owner sets always makes a new revision, so it
 * takes effect over the person's earlier handling (an item that came back is shown again).
 */
export interface PluginAttentionEntriesWriter<Entry extends PluginAttentionOwnedEntry = PluginAttentionOwnedEntry> {
  create(input: PluginAttentionEntryInput): { entry: Entry; created: boolean };
  setStatus(entryId: string, status: AttentionStatus): Entry;
  deleteSubject(subjectType: AttentionSubjectType, subjectId: string): number;
}

/**
 * `services.attention`. Reads need `attention:read` and show the entries of every running installation that declares
 * `attention.subjects` and holds `attention:write`, each read from its owner, a page at a time. `setStatus` is the person's handling:
 * it needs `attention:write` and a writable concurrent call, runs after `beforeEffect`, and joins no plugin transaction.
 */
export interface PluginAttentionClient {
  list(page?: PageRequest): AttentionPage<PluginAttentionEntryRecord>;
  get(entry: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  /** The person's Inbox: the kinds each owner declared in `attention.waiting`. With `active`, only what is open or in progress, not what was handled. */
  listWaiting(page?: PageRequest & { readonly active?: boolean }): AttentionPage<PluginAttentionEntryRecord>;
  /** One entry of the Inbox, by owner and id; an entry of a kind its owner did not declare waiting is not found. */
  getWaiting(entry: PluginAttentionEntryReference): PluginAttentionEntryRecord;
  findActiveForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord | null;
  findForSubject(subject: PluginAttentionSubjectReference): PluginAttentionEntryRecord[];
  /**
   * Records the person's handling of an entry, as of the revision they saw, and returns the entry with the status now in effect: when
   * the owner has written a later revision meanwhile, that is the one in effect, and the result shows it.
   */
  setStatus(entry: PluginAttentionEntryReference, status: AttentionStatus, seenRevision: number): Promise<PluginAttentionEntryRecord>;
}

export interface PluginContextLedgerWriter {
  put(input: ContextEdgeInput): ContextEdge;
  remove(key: string, cause: string, recordedAt?: string): ContextEdge | null;
}

/**
 * The edges of this project's ledger; the person the call runs for is the actor of a write and the scope is always this project. The
 * keys are the plugin's own: it passes and reads back bare keys, the platform stores them under the plugin's id, `get`/`history` reach
 * only that plugin's edges and `list` shows only those (S-68).
 */
export interface PluginContextLedgerClient {
  get(key: string): ContextEdge | null;
  list(query?: ContextEdgeQuery): ContextEdge[];
  history(key: string): ContextEdge[];
  join<T>(transaction: PluginDatabaseTransaction, write: (writer: PluginContextLedgerWriter) => T): T;
}
