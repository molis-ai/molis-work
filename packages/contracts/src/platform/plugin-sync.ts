export type { SyncSectionTable, SyncSectionDeclaration, SyncSectionDefinition, SyncSectionsDeclaration, SyncSectionsDefinition } from "./plugin-data-specs.js";

/** Portable business collections, not SQL tables or executable plugin packages. */
export interface PluginSyncCollection {
  readonly id: string;
  readonly title: string;
  /** Read-only projection of an authorized, decoded version. Grants no storage or retention rights. */
  readonly history_preview?: "document" | "slides";
  readonly schema_version: number;
  /** Required collections in this same plugin; cross-owner record refs stay in the payload. */
  readonly requires: readonly string[];
  /** The Host reads the declared rows from a verified partition library or its installation’s private document. */
  readonly adapter?: {
    readonly projection: "declared" | "owner";
    /** A remote change (including deletion) meeting an unsent edit is kept for the person's decision. */
    readonly conflict: "keep-both";
    /** Omitted when both the live instance and a closed member partition can serve this collection. */
    readonly availability?: "active" | "passive";
    readonly local_copy?: true;
    readonly location?: { readonly surface: string; readonly project: boolean; readonly record?: number; readonly item?: true };
  };
  /** Fixed document in this owner's declared files. The path grants no file access. */
  readonly owner_document?: string;
  /** A dictionary in this installation's atomic private KV. Both names are owner catalog data. */
  readonly private_document?: { readonly storage_key: string; readonly records: string };
  readonly tracking?: readonly SyncTrackedTable[];
  readonly sections?: import("./plugin-data-specs.js").SyncSectionsDeclaration;
  readonly aggregates?: readonly SyncAggregateDeclaration[];
  /**
   * Where a person's approved decision leaves its result in this collection's sections (44B). The platform reads these rows itself,
   * freezes their digest on the decision record when the decision is applied, and checks synced rows against it; no plugin code runs.
   */
  readonly approval_outcomes?: readonly SyncApprovalOutcomeDeclaration[];
  /**
   * Which of this plugin's things its rows are, so that the Assistant, where it waits for one, hears of a change another device made as of one made here (S-partition-wake-scope).
   * The platform compares the rows itself; no plugin code runs and nothing in them is kept. Left out, nobody hears of what comes in.
   */
  readonly subjects?: readonly SyncSubjectDeclaration[];
}

/** One kind of thing in a collection's tables. */
export interface SyncSubjectDeclaration {
  /** The kind it goes by wherever it is named (`search_source.kinds`, `result_subject`). */
  readonly kind: string;
  /** One row for each of them, and the column that holds its id. */
  readonly table: string;
  readonly id: string;
  /** The columns one of which holds what a record's key ends with, where that is not its id. `all`: one record is all of them together. */
  readonly record?: readonly string[] | "all";
  /** The column with the word for where it stands, or that column of the row that names it in another table, and the column with its version, as its commands give them (`result_subject.state`, `.revision`). */
  readonly state?: string | { readonly table: string; readonly of: string; readonly column: string };
  readonly revision?: string;
  /** A row that is kept though the thing was deleted: the column that says so, by being set, by one of these words (`is`) or by what its JSON has at `at` (a JSON Pointer). */
  readonly gone?: { readonly column: string; readonly is?: readonly string[]; readonly at?: string };
  /** What else of it changes it: the rows that name it in that column. */
  readonly parts?: readonly { readonly table: string; readonly of: string }[];
}

/**
 * One kind of reviewed subject and the table its applied result is in. Every row of one decision names the same subject; the digest is
 * the platform's over those rows' declared columns, without the section's sequence fields.
 */
export interface SyncApprovalOutcomeDeclaration {
  /** The reviewed subject's kind (`review.target.subject.kind`). */
  readonly subject_kind: string;
  /** The business section and table of this collection that hold the applied rows. No partition column is required: a partition's own
   * main database holds one project (`project_root`), and a table that does carry `project_id` is read with it bound. */
  readonly section: string;
  readonly table: string;
  /** The column holding the platform's decision id. */
  readonly decision_column: string;
  /** The column holding the subject's id. */
  readonly subject_column: string;
  /** Where subjects of this kind live: while one is there, a later snapshot keeps every decision applied to it. */
  readonly subjects: { readonly section: string; readonly table: string; readonly column: string };
}

export interface PluginSyncDeclaration {
  readonly protocol_version: 1;
  readonly collections: readonly PluginSyncCollection[];
}

export interface PluginSyncIdentity {
  readonly plugin_uuid: string;
}

/** Delivered by an active installation; identity and authorization come from the Host, not the payload. */
// An owner exports only saved business fields. No sync wire record, links, history or credentials.
export type SavedWorkProduct = { kind: 'document' | 'note' | 'task' | 'table' | 'slides' | 'plugin'; title: string; content: string };
export interface PluginSyncBinding {
  readonly workProduct?: (value: unknown) => SavedWorkProduct | null;
  /** Passive existence only, inside this owner and current project; grants no sync selection or content access. */
  readonly hasReference?: (projectId: string, assetId: string, version?: number) => boolean;
  /** Freeze derived owner exports before upload; failed business keys remain independently queued. */
  readonly prepareUploads?: () => Promise<readonly {key:string;error:unknown}[]>;
  readonly collection_id: string;
  readonly replica: import('./sync-transport.js').SyncReplicaAdapter;
  readonly content?: import('./sync-transport.js').SyncContentCodec;
  readonly copy?: (direction: 'source' | 'target') => import('../services/placement.js').ProjectCopyOwner;
  readonly locate?: (key: string) => string | null;
}

/** Only a trusted personal Home activation provides this context. It grants no network access. */
export interface PluginSyncContext {
  readonly spaceId: string;
  /** Fixed owner documents admitted by the Host registry, keyed by collection identity. */
  readonly documents?: Readonly<Record<string, import("./plugin-data-specs.js").SyncDocumentStorage>>;
  assertActive(): void;
}

export type SyncFailureReason = "invalid" | "unsupported" | "scope" | "conflict" | "dependencies" | "busy" | "limit" | "unavailable";

export type SyncPortableRow = Record<string, string | number | null>;
export interface SyncAggregateRecords { record: SyncPortableRow; children: Record<string, SyncPortableRow[]> }
/** Declarative business projection. The platform checks every table and column against this installation's library declaration. */
export interface SyncAggregateDefinition {
  kind: string;
  table: string;
  columns: readonly string[];
  children: readonly { table: string; parent: string; columns: readonly string[]; orderBy: string; identityColumns?: readonly string[] }[];
  versionColumn?: string;
  timestampVersionColumn?: string;
  busyColumn?: string;
  validate(value: SyncAggregateRecords): void;
  dependencies?(value: SyncAggregateRecords, context: import('./plugin-data-specs.js').AggregateReplicaContext, projectId: string, database?: PluginSyncBusinessReader): void;
  copy?: {
    kind: string;
    references?(value: SyncAggregateRecords, projectId: string): readonly import('../services/placement.js').ProjectCopyReference[];
    rebase?(value: SyncAggregateRecords, identity: import('../services/placement.js').ProjectCopyIdentity): void;
  };
}
export type SyncAggregateDeclaration = Omit<SyncAggregateDefinition, 'validate' | 'dependencies' | 'copy'>;

/** Installed-library synchronization. It exposes neither physical connections nor platform metadata. */
export interface PluginSyncLibrary extends PluginSyncClient {
  sections(collectionId: string, definition: import("./plugin-data-specs.js").SyncSectionsDefinition): PluginSyncBinding;
  collectionCopy(collectionId: string, definition: PluginSyncCollectionDefinition, direction: 'source' | 'target'): import('../services/placement.js').ProjectCopyOwner;
  collection(collectionId: string, definition: PluginSyncCollectionDefinition): import("./sync-transport.js").SyncReplicaAdapter;
  aggregate(collectionId: string, definitions: readonly SyncAggregateDefinition[]): import('./sync-transport.js').SyncReplicaAdapter;
  copy(collectionId: string, definitions: readonly SyncAggregateDefinition[], direction: 'source' | 'target'): import('../services/placement.js').ProjectCopyOwner;
}

export interface PluginSyncClient {
  /** Retain a preimage in the same authorized transaction as the local removal. */
  retain(collectionId: string, transaction: import('./plugin-data-specs.js').PluginDatabaseTransaction, key: string, value: unknown): void;
}

/** Domain checks, portable business rows and derived data. The Host owns the journal, conflict handling and transport. */
export interface PluginSyncProjection {
  readonly workProduct?: PluginSyncBinding["workProduct"];
  readonly document?: { authorizeKey(key: string): void; validateValue(value: unknown): void };
  readonly records?: PluginSyncCollectionDefinition;
  readonly aggregates?: readonly SyncAggregateDefinition[];
  readonly sections?: import("./plugin-data-specs.js").SyncSectionsDefinition;
  readonly content?: import("./sync-transport.js").SyncContentCodec;
  readonly hasReference?: PluginSyncBinding["hasReference"];
  readonly prepareUploads?: PluginSyncBinding["prepareUploads"];
  readonly afterApply?: () => void;
  readonly afterRetry?: () => void;
  /** Hold referenced owner bytes before applying them. True requests a replay from the same verified bytes after the hold. */
  readonly holdContent?: (value: unknown) => Promise<boolean>;
}

export interface PluginSyncProjectionContext {
  readonly projectId: string;
  readonly spaceId: string;
  authorize(): void;
  readonly database?: Pick<import('./plugin-data-specs.js').PluginDatabase, 'get'>;
  readonly files?: import('./plugin.js').PluginHostServices['ownerFiles'];
  readonly due?: import('./plugin.js').PluginHostServices['due'];
  /** Only the running installation can prepare saved history. Passive projections get no activation services. */
  readonly active?: Pick<import('./plugin.js').PluginHostServices, 'database' | 'savedHistory'>;
}
export type PluginSyncProjector = (collectionId: string, context: PluginSyncProjectionContext) => PluginSyncProjection;

export type SyncKeyPart = { readonly column: string } | { readonly literal: string | number | null } | { readonly scope: "projectId" }
  /** The first of these columns that is not null. */
  | { readonly first: readonly string[] };
export interface SyncTrackedTable {
  /** Mark only while an owner row in one of these same-partition relations exists. */
  readonly existsAny?: readonly {readonly table:string;readonly match:readonly {readonly column:string;readonly rowColumn:string}[]}[];
  /** UPDATE marks only when one branch changed and all of its NEW-row conditions hold. */
  readonly updateAny?: readonly {readonly changed: readonly string[]; readonly where?: readonly {readonly column: string; readonly op: "in" | "not-null"; readonly values?: readonly string[]}[]}[];
  readonly table: string;
  readonly key: readonly SyncKeyPart[];
  readonly lookup?: { readonly table: string; readonly match: readonly {column: string; rowColumn: string}[] };
  readonly where?: readonly {column: string; op: 'eq' | 'gt'; value: string | number | null | {readonly actorId: true}}[];
  readonly revision?: { readonly table: string; readonly key: readonly {column: string; rowColumn: string}[]; readonly column: string; readonly rowColumn: string };
}
/** Borrowed owner-only SQL surface; writes only during the platform's receiving transaction, never a connection or schema API. */
export interface PluginSyncBusinessReader {
  prepare(sql: string): {
    get(...parameters: import('./plugin-data-specs.js').PluginSqlValue[]): import('./plugin-data-specs.js').PluginSqlRow | undefined;
    all(...parameters: import('./plugin-data-specs.js').PluginSqlValue[]): import('./plugin-data-specs.js').PluginSqlRow[];
  };
}
export interface PluginSyncBusinessDatabase extends PluginSyncBusinessReader {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: import('./plugin-data-specs.js').PluginSqlValue[]): import('./plugin-data-specs.js').PluginSqlRow | undefined;
    all(...parameters: import('./plugin-data-specs.js').PluginSqlValue[]): import('./plugin-data-specs.js').PluginSqlRow[];
    run(...parameters: import('./plugin-data-specs.js').PluginSqlValue[]): unknown;
  };
}
export type PluginSyncOwnerContext = import('./plugin-data-specs.js').AggregateReplicaContext & { readonly actorId: string };
export interface PluginSyncCollectionOwner {
  authorizeKey(key:string,value?:unknown):void;
  read(key: string): unknown | null;
  apply(key: string, value: unknown | null): void;
  /**
   * Another device's copy as this version reads it, checked: a fresh value with the fields this version names and, kept as they came,
   * the ones it does not (decision 105), so a held conflict keeps them and choosing it applies them again.
   */
  readReceived?(key: string, value: unknown): unknown;
  /** Extract unknown portable fields from an accepted incoming copy so the Host persists them in `replica_extras`. */
  extractExtras?(key: string, value: unknown): Record<string, unknown> | undefined;
  /** Reattach previously kept unknown fields onto this device's `read(key)` value; declared fields win. */
  mergeExtras?(key: string, value: unknown, extras: Record<string, unknown>): unknown;
  canUpload?(key: string): boolean;
  belongsToProject?(key: string, projectId: string, retained: () => readonly import('./sync-transport.js').SyncMutation[]): boolean;
  locate?(key: string): string | null;
}
export interface PluginSyncCollectionDefinition {
  readonly workProduct?: PluginSyncBinding['workProduct'];
  /** All visibility and pending predicates depend only on this library and live Host permissions. */
  readonly statusScope?: 'library';
  /** Changes to any further owner-controlled visibility or pending predicate, beyond those two inputs.
   * A retained callback must remain safe to call without opening its business database. */
  statusRevision?(): string | null;
  readonly copy?: PluginSyncCollectionCopy;
  readonly tracking: readonly SyncTrackedTable[];
  create(database: PluginSyncBusinessDatabase, context: PluginSyncOwnerContext): PluginSyncCollectionOwner;
}

export interface PluginSyncCollectionCopy {
  readonly kind: string;
  keys(database: PluginSyncBusinessReader, projectId: string): readonly string[];
  key(reference: import('../services/placement.js').ProjectCopyReference): string;
  validate(asset: import('../services/placement.js').ProjectCopyAsset, context: import('./plugin-data-specs.js').AggregateReplicaContext): void;
  references(asset: import('../services/placement.js').ProjectCopyAsset): readonly import('../services/placement.js').ProjectCopyReference[];
  fork(asset: import('../services/placement.js').ProjectCopyAsset, identity: import('../services/placement.js').ProjectCopyIdentity): import('../services/placement.js').ProjectCopyAsset;
  equivalent(left: unknown, right: unknown): boolean;
}

/** All replicas use the same retry policy. The owner keeps its own code prefix and presentation. */
export const SYNC_ERROR_KINDS = {
  sync_invalid: "invalid", sync_unsupported: "invalid", sync_scope: "forbidden", sync_conflict: "conflict",
  sync_dependencies: "conflict", sync_busy: "conflict", sync_limit: "too_large", sync_unavailable: "unavailable",
} as const satisfies Record<`sync_${SyncFailureReason}`, string>;
export const syncWaitsForDependencies = (reason: SyncFailureReason): boolean => reason === "dependencies";
