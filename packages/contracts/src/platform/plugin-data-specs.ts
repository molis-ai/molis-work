import { type InferActionInput, inputSchemaFor } from "./action-types-meta.js";
import type { ActionDefinition } from "./actions.js";
import type { TextRef } from "./ui-surface-types.js";
import type { ProjectApprovalRules, ProjectTrustedDecision } from "../services/project-approvals.js";
import type { Page, PageRequest, PluginRefreshPolicy } from "./refresh.js";
import type { StateRingState } from "./ui-core-types.js";
import type { SyncReplicaAdapter, SyncContentCodec, ProjectReplicaRows } from "./sync-transport.js";

// ── plugin-data-sections.ts ──

/** The platform's own part that takes what an installed plugin keeps out to a file (Audit #7, PEQ-09; batch 114-4). */
export const PLUGIN_DATA_PROVIDER_ID = "system.plugin-data";
export const PLUGIN_DATA_EXPORT_PERMISSION = "plugin-data:export";
export const PLUGIN_DATA_EXPORT_FORMAT = "molis-work-plugin-data" as const;
export const PLUGIN_DATA_EXPORT_VERSION = 1;

/** Read-only snapshot of one file inside a plugin's declared `owner_files` tree. */
export interface PluginDataFileSnapshot {
  readonly path: string;
  readonly byte_length: number;
  readonly content_base64?: string;
}

/** Portable read-only snapshot of one plugin data section, in a work-asset bundle. */
export interface PluginDataSectionSnapshot {
  readonly plugin_id: string;
  readonly section_id: string;
  readonly schema_version: number;
  readonly title?: string;
  readonly items: readonly unknown[];
  readonly files?: readonly PluginDataFileSnapshot[];
}

/** One of the person's spaces in which an installed plugin keeps something, and how much. */
export interface PluginDataPlace {
  readonly project_id: string;
  readonly name: string;
  readonly recycled?: true;
  readonly rows: number;
  readonly files: number;
  readonly bytes: number;
  /** Rows of an earlier version's tables, all of which came along to the one that is used: they are in the export only when asked for. */
  readonly earlier?: number;
  /** Not all of it could be counted, so not all of it can be read either. */
  readonly unread?: true;
  /** What is there is not known to be the plugin's own in this Home (a link, a second name, another Home's file): none of it was read, and it cannot be exported. */
  readonly refused?: true;
}
export interface PluginDataPlaces {
  readonly plugin_id: string;
  readonly places: readonly PluginDataPlace[];
  /** Spaces it keeps something in that the person cannot open here now; nothing else is told of them, and none can be exported. */
  readonly unopened?: number;
}

/** What of a space is not in the file, or not whole: a table, one file, or the library itself. */
export interface PluginDataUnread { readonly place: string; readonly kind: "library" | "table" | "values" | "file"; readonly name?: string; /** So many rows were read before it broke off. */ readonly read?: number }

/** What was written, and where it is: on the Shelf, or, too large for that, to be fetched once from the page that asked. */
export interface PluginDataExported {
  readonly filename: string;
  readonly size_bytes: number;
  readonly places: number;
  readonly rows: number;
  readonly files: number;
  readonly unread: readonly PluginDataUnread[];
  readonly left_out: number;
  readonly shelf_item_id?: string;
  readonly file_id?: string;
}

const text = { type: "string" } as const, count = { type: "integer", minimum: 0 } as const;
const exportInput = {
  type: "object", required: ["plugin_id", "spaces"],
  properties: {
    plugin_id: { type: "string", minLength: 1, maxLength: 200 },
    spaces: { type: "array", minItems: 1, maxItems: 10_000, items: { type: "string", minLength: 1, maxLength: 200 } },
    earlier: { type: "boolean" },
  },
} as const;
const placesInput = { type: "object", required: ["plugin_id"], properties: { plugin_id: { type: "string", minLength: 1, maxLength: 200 } } } as const;

/** What an installed plugin keeps, taken out by the person and by nobody for them (S-plugin-data). It names their other spaces, so no record of the work keeps it. */
export const pluginDataActions = {
  places: {
    capability_id: "plugins.data.places", operation: "query",
    action: {
      kind: "query", effect: "read", scope: "home", audiences: ["user"], person_only: true, permissions: [PLUGIN_DATA_EXPORT_PERMISSION], subject_kinds: [],
      title: "List where a plugin keeps data", description: "List the person's spaces in which an installed plugin keeps something, and how much is there. None of the plugin's code runs.",
      input_schema: placesInput,
      output_schema: {
        type: "object", required: ["plugin_id", "places"],
        properties: {
          plugin_id: text, unopened: count,
          places: { type: "array", items: { type: "object", required: ["project_id", "name", "rows", "files", "bytes"],
            properties: { project_id: text, name: text, recycled: { const: true }, rows: count, files: count, bytes: count, earlier: count, unread: { const: true }, refused: { const: true } } } },
        },
      },
    },
  } as ActionDefinition<InferActionInput<typeof placesInput>, PluginDataPlaces>,
  export: {
    capability_id: "plugins.data.export", operation: "command",
    action: {
      kind: "operation", effect: "local_write", scope: "home", audiences: ["user"], person_only: true, permissions: [PLUGIN_DATA_EXPORT_PERMISSION], subject_kinds: [],
      title: "Export a plugin's data", description: "Write what an installed plugin keeps in the chosen spaces to one file, and put it on the person's Shelf. None of the plugin's code runs, and nothing of its data changes.",
      input_schema: exportInput,
      output_schema: {
        type: "object", required: ["filename", "size_bytes", "places", "rows", "files", "unread", "left_out"],
        properties: {
          filename: text, size_bytes: count, places: count, rows: count, files: count, left_out: count, shelf_item_id: text, file_id: text,
          unread: { type: "array", items: { type: "object", required: ["place", "kind"], properties: { place: text, kind: { enum: ["library", "table", "values", "file"] }, name: text, read: count } } },
        },
      },
    },
  } as ActionDefinition<InferActionInput<typeof exportInput>, PluginDataExported>,
} as const;

// ── plugin-database.ts ──

/**
 * SQL over a plugin's own tables, in the Home or in a partition (`services.database`). The Host owns the connections and checks
 * every call: reads only through a read-only connection, writes only inside `transaction`.
 */
export type PluginSqlValue = string | number | bigint | Uint8Array | null;
export type PluginSqlRow = Record<string, PluginSqlValue>;

export interface PluginDatabaseReader {
  get(sql: string, parameters?: readonly PluginSqlValue[]): PluginSqlRow | null;
  all(sql: string, parameters?: readonly PluginSqlValue[]): PluginSqlRow[];
}

/** What was done for a caller's request, by the plugin's own name for what was asked (`create`, `copy`) and the id the caller chose for it. */
export interface PluginRequestReader {
  /** What `once` kept for this key; null where nothing was done under it. */
  done<T>(operation: string, key: string): { readonly value: T } | null;
  /** Those of `keys` that something was done under, asked at once: each `done` of an installed plugin is a round trip to the Host. */
  doneOf(operation: string, keys: readonly string[]): readonly string[];
}

/** One statement with its values, handed over to be run later. */
export interface PluginSqlStatement {
  readonly sql: string;
  readonly parameters?: readonly PluginSqlValue[];
}

/** A request whose work is statements and nothing else, so that nothing of the plugin's has to run between them. It keeps no answer. */
export interface PluginStatementRequest extends Pick<PluginRequest, "operation" | "key" | "input"> {
  /** `INSERT`, `UPDATE` or `DELETE`, in this order. */
  readonly statements: readonly PluginSqlStatement[];
  /** A read after them that has to find a row; where it finds none, the request was not done. */
  readonly finds?: PluginSqlStatement;
}

/** `again`: it was done before, and nothing ran. `error`: why it was not done; nothing of it is left. */
export type PluginStatementOutcome = { readonly again: boolean } | { readonly error: unknown };

/** A request that is done once, whoever repeats it. */
export interface PluginRequest {
  readonly operation: string;
  readonly key: string;
  /** What was asked for, as JSON and without the key. It is not kept, only told apart from another; null where the key alone says what is asked. */
  readonly input: unknown;
  /** What the plugin says where the key is used for something else, when it can say more than the platform does. */
  readonly reused?: () => Error;
}

/**
 * The platform's one record of requests that were done, in the plugin's own library: a retry, a second press and a delivery sent twice find what the
 * first one made. A plugin keeps no table of them.
 */
export interface PluginRequestWriter extends PluginRequestReader {
  /**
   * The first time a key comes, runs `make` and keeps what it answers (JSON: what is needed to find what was made, such as its id) in this very
   * transaction, so both are there or neither is. The next time it is given back (`again`) and `make` does not run. The same key with another `input`
   * is refused (`actions.request_reused`): it is neither done nor answered with what somebody else asked for.
   */
  once<T>(request: PluginRequest, make: () => T): { readonly value: T; readonly again: boolean };
  /**
   * `once` for many requests whose work is statements alone, in their order and in one round trip of an installed plugin. Each is done by itself: one
   * that fails is undone alone, is not recorded and is answered with its error, and the next one runs. What ends the transaction ends the call.
   */
  onceEach(requests: readonly PluginStatementRequest[]): readonly PluginStatementOutcome[];
}

/**
 * The handle through which the scheduler joins the plugin's current write transaction. The platform checks the exact library,
 * activation and live transaction; a retained or copied handle cannot start another write.
 */
export interface PluginDatabaseTransaction extends PluginDatabaseReader {
  readonly journal?: PluginJournalWriter;
  /** Proof joined to this transaction by the platform, available while applying the original reviewed command. */
  readonly decision?: ProjectTrustedDecision;
  readonly requests: PluginRequestWriter;
  run(sql: string, parameters?: readonly PluginSqlValue[]): { changes: number | bigint };
  /**
   * Runs `body` (synchronously) so that what it writes can be undone without ending the transaction: when `body` says `keep: false`,
   * or throws, its writes are rolled back to the point it began, and the rest of the transaction goes on. A nested call undoes only
   * its own writes. The platform makes and names the point; a plugin names none and sends no SQL for it. An async `body` is rolled
   * back and refused, a retained handle is refused once the transaction is over, and every step asks the grants and the original
   * caller again, as a statement does. What the writes registered to happen after the commit (a join of the scheduler, a notification)
   * is dropped with them.
   */
  savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T;
}

export interface PluginDatabase extends PluginDatabaseReader {
  /** This plugin's own domain journal (`events` and `idempotency_records`), when it holds `journal:project` (S-63). */
  readonly journal?: PluginJournalReader;
  readonly requests: PluginRequestReader;
  /** Project-wide and original-publisher rules relevant to this activation's objects. */
  readonly approvalRules?: { read(history?: boolean): ProjectApprovalRules };
  /** The original publisher's decisions in this partition's library. */
  readonly approvalHistory?: {
    read(id: string): ProjectTrustedDecision | null;
  };
  /**
   * Runs `write` as one synchronous transaction; an async body is refused and rolled back. The platform rechecks the action or page
   * request this runs for before it begins, before every statement and before it commits, so a plugin passes nothing for that.
   */
  transaction<T>(write: (transaction: PluginDatabaseTransaction) => T, options?: PluginWriteOptions): Promise<T>;
}

export interface PluginWriteOptions {
  /**
   * Awaited after the platform's own recheck and before the transaction begins: for authority the platform cannot see from where the write
   * runs. An event or a start its own, and a write
   * several calls share the check of the one it is for.
   */
  readonly before?: () => Promise<void>;
}

/**
 * The permission under which a plugin reaches its own domain journal (`services.database.journal`, S-63): its event log and
 * the idempotency records of its actions. The two tables belong to the storage package, not to a plugin's own declaration,
 * so the statement-checked client above refuses them; this is the port that does not.
 */
export const PROJECT_JOURNAL_PERMISSION = "journal:project";

export interface PluginJournalEvent {
  readonly seq: number;
  readonly event_id: string;
  readonly actor_id: string;
  readonly type: string;
  readonly object_type: string;
  readonly object_id: string;
  readonly reason: string;
  readonly payload: unknown;
  readonly at: string;
}

/**
 * An event to append. The project is the library's, never the plugin's to name; `actorId` must be the original caller's (see
 * `PluginJournalWriter`). `type` and `objectType` are the plugin's own bare names: the platform stores them under the plugin's id
 * and gives them back bare, and nothing the plugin passes can name another owner's part of the log.
 */
export interface PluginJournalAppend {
  readonly eventId: string;
  readonly actorId: string;
  readonly type: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly reason: string;
  readonly payload: unknown;
  readonly at: string;
}

export interface PluginIdempotencyRecord {
  readonly request_hash: string;
  readonly outcome: unknown;
}

export interface PluginIdempotencyPut {
  readonly actorId: string;
  /** The plugin's own bare operation name: stored under the plugin's id, so two owners using the same name never meet in one record. */
  readonly operation: string;
  readonly key: string;
  readonly requestHash: string;
  readonly outcome: unknown;
  readonly at: string;
}

/**
 * What a read of the journal shows: this plugin's own events in the project, newest first, and where its log ends. The journal is
 * shared by every owner of the project, but an owner reads and counts only what it wrote; whoever needs another owner's events asks
 * that owner's action.
 */
export interface PluginJournalReader {
  eventCursor(objectType?: string): number;
  readEventsDescending(): PluginJournalEvent[];
  /**
   * The idempotency record this plugin stored under `operation` and `key` for `actorId`, or null. The actor is the call's (see
   * `PluginJournalWriter`): a record is readable by whoever it was kept for, in a query as well as in a write.
   */
  getIdempotency(actorId: string, operation: string, key: string): PluginIdempotencyRecord | null;
}

/**
 * The journal inside a write transaction, which is the only place it is written: an event or an idempotency record lands in
 * the same SQLite transaction as the plugin's own rows, or not at all. Every call asks the grants (`PROJECT_JOURNAL_PERMISSION`) and
 * the original caller again, like a statement does, so a call cancelled or revoked before it writes nothing here either (S-63).
 * The actor of an event or a record is the actor of the call the plugin runs in (its `actor_id` or `audit_actor_id`); outside every
 * call, the one the Host runs the project's plugins as. Any other actor is refused.
 */
export interface PluginJournalWriter extends PluginJournalReader {
  appendEvent(input: PluginJournalAppend): number;
  putIdempotency(input: PluginIdempotencyPut): void;
}

/**
 * A plugin's own tables: the version recorded for them and the statements that create them. The library holding them is named by the
 * plugin's UUID (`pluginLibraryPath`), never by the plugin. Never chosen by an action argument or an installed script. Declared in the
 * Manifest (`databases.partition` for a library in each partition).
 *
 * `schema` is the current idempotent baseline (`CREATE TABLE IF NOT EXISTS`, C-12). There is no platform upgrade engine or
 * same-UUID schema-change refusal (Decision 88 / Ruling 28 D11): plugins add any new columns/tables themselves when opened,
 * and breaking replacements may optionally ship as a new plugin with a new UUID (`supersedes`).
 */
export interface PluginDatabaseDeclaration {
  readonly version: number;
  readonly schema: string;
  readonly read_permission: string;
  readonly write_permission: string;
}

/** From which table of the plugin's to which other one its rows go, and the column of each that holds a row's id. An id is unique, never null, and the same in both. */
export interface RowMove {
  readonly from: string;
  readonly key: string;
  readonly to: string;
  readonly to_key: string;
}

/** A plugin's own library in each partition (`databases.partition`). */
export interface PartitionPluginDatabaseDeclaration extends PluginDatabaseDeclaration {
  /**
   * The tables whose rows this version or an earlier one copied to another table (`moveRows` of the SDK), every step since the first version. By it
   * the platform counts what was copied, instead of taking the plugin's word for it. Omitted, no rows go from one table to another.
   */
  readonly moved?: readonly RowMove[];
  /**
   * What a project's deletion confirmation says goes with this library, and where its step runs among the others. The platform removes
   * the whole file; omitted, the confirmation names the plugin.
   */
  readonly deletion?: PluginPartitionDeletionDeclaration;
}

/** The line a project's deletion confirmation shows for a partition library, and where its step runs among the others. */
export interface PluginPartitionDeletionDeclaration {
  /** A fixed label in this plugin's default language file, or the author's original single line. */
  readonly label: string | TextRef;
  /** Where this owner's step runs among the others, ascending; omitted, it runs after every numbered one. */
  readonly order?: number;
}

/**
 * The plugin's own tables: a library of the plugin's own in every partition it is enabled in (`databases.partition`),
 * `<partition root>/libraries/<plugin_uuid>.db` (S-partition-isolation).
 */
export interface PluginManifestDatabases {
  /**
   * A library of the plugin's own in every partition it is enabled in, the personal space as well as each project
   * (specs/unified-partition-plugins §5, U2): `<partition root>/libraries/<plugin_uuid>.db`, given to the (plugin, partition) instance as
   * `services.database`. Each instance reaches only its own partition's file (S-partition-isolation), which the Host derives from the call's
   * trusted partition, never from an input; deleting a partition deletes the file.
   */
  readonly partition?: PartitionPluginDatabaseDeclaration;
}

/**
 * An entry of the Home that holds an owner's data (docs/system/HOME-DATA.md), declared beside the code that opens it and listed
 * by the Host in one registry, which `uninstall --purge-user-data` removes in full. This is a trusted platform port.
 * Installed plugins declare `databases.partition` in the Manifest for their own partition only.
 */
export interface HomeStoreDeclaration {
  /** Trusted owner replication factory; never supplied by a plugin Manifest or a network payload. */
  readonly replication?: (home: string, ownerId: string) => {close():void;replica(context:import('./plugin-data-specs.js').AggregateReplicaContext):import('./sync-transport.js').SyncReplicaAdapter};
  /** Relative to the Home, `/` between segments: `notes`, `operation-details.json`, `config/onboarding.json`. */
  readonly path: string;
  /**
   * The SQLite library this store is, at its owner's one baseline: `file` in the store's directory (default `<path>.db`).
   */
  readonly library?: { readonly baseline: HomeStoreBaseline; readonly file?: string };
}

/**
 * A library's baseline: its informational `version` (kept in `PRAGMA user_version` for new files; pre-1.0.0 opens do not refuse
 * on `user_version` or run platform migrations, Decision 70 / Decision 88 D11 / REL-4) and its complete current statements
 * applied idempotently (`CREATE TABLE IF NOT EXISTS`, `packages/storage/src/sqlite-baseline.ts`).
 */
export interface HomeStoreBaseline {
  readonly version: number;
  readonly schema: string;
}

// ── plugin-overview.ts ──

/**
 * The platform's overview table (specs/unified-partition-plugins §6.1, U4/V11, batch 106): a table of a format the platform fixes, which a
 * plugin keeps in its own partition library and updates in the same transaction as the business write it sums up (the SDK's
 * `overviewRows`). The platform reads it on a read-only connection, never by running the plugin, stamps each row with the partition and
 * installation it read it from, and keeps the result in the Home's rebuildable overview index (`horizontal/search`). Its reminder column
 * feeds the due registry (`horizontal/scheduler`), so a reminder synced from another device rings too.
 */
export const OVERVIEW_KINDS = ["task", "event", "notification", "brief", "background_task"] as const;
export type OverviewKind = (typeof OVERVIEW_KINDS)[number];

/** The table's name in a partition library; one table holds every kind the plugin declares. */
export const OVERVIEW_TABLE = "molis_overview_rows";

export const OVERVIEW_TASK_STATUSES = ["open", "done", "cancelled"] as const;
export type OverviewTaskStatus = (typeof OVERVIEW_TASK_STATUSES)[number];
export const OVERVIEW_NOTIFICATION_LEVELS = ["info", "warning", "urgent"] as const;
export type OverviewNotificationLevel = (typeof OVERVIEW_NOTIFICATION_LEVELS)[number];

const OVERVIEW_COLUMNS_SQL = `kind TEXT NOT NULL CHECK (kind IN ('task', 'event', 'notification', 'brief', 'background_task')),
  row_id TEXT NOT NULL CHECK (length(row_id) > 0),
  title TEXT NOT NULL CHECK (length(title) > 0),
  status TEXT CHECK (status IS NULL OR status IN ('open', 'done', 'cancelled')),
  due_at TEXT,
  remind_at TEXT,
  priority INTEGER CHECK (priority IS NULL OR priority BETWEEN 0 AND 3),
  tags_json TEXT,
  starts_at TEXT,
  ends_at TEXT,
  all_day INTEGER CHECK (all_day IS NULL OR all_day IN (0, 1)),
  time_zone TEXT,
  level TEXT CHECK (level IS NULL OR level IN ('info', 'warning', 'urgent')),
  source TEXT,
  occurred_at TEXT,
  summary TEXT,
  state TEXT,
  waiting INTEGER CHECK (waiting IS NULL OR waiting IN (0, 1)),
  started_at TEXT,
  reports_to TEXT CHECK (reports_to IS NULL OR reports_to = 'assistant'),
  open_surface TEXT,
  open_id TEXT,
  updated_at TEXT NOT NULL`;

/**
 * The table, written into the plugin's own partition library schema as it is. Its columns are the kinds' fields; a column a kind does
 * not use stays null. Times are ISO-8601 instants.
 */
export const OVERVIEW_TABLE_SQL = `CREATE TABLE ${OVERVIEW_TABLE} (
  ${OVERVIEW_COLUMNS_SQL},
  PRIMARY KEY (kind, row_id)
);
CREATE INDEX ${OVERVIEW_TABLE}_remind ON ${OVERVIEW_TABLE}(remind_at) WHERE remind_at IS NOT NULL;`;

interface OverviewRowBase {
  /** The plugin's own id for the row, stable across writes: the object's id, or the object's id and the occurrence for an event. */
  readonly row_id: string;
  readonly title: string;
  readonly updated_at: string;
}
/** A to-do: title, state, due, reminder, priority (0 none to 3 high) and tags. */
export interface OverviewTaskRow extends OverviewRowBase {
  readonly status: OverviewTaskStatus;
  readonly due_at?: string | null;
  readonly remind_at?: string | null;
  readonly priority?: 0 | 1 | 2 | 3 | null;
  readonly tags?: readonly string[];
}
/** One occurrence of a calendar entry: start, end, whether it is all day, its time zone and its reminder. */
export interface OverviewEventRow extends OverviewRowBase {
  readonly starts_at: string;
  readonly ends_at?: string | null;
  readonly all_day?: boolean;
  readonly time_zone?: string | null;
  readonly remind_at?: string | null;
}
/** A notice: title, level, where it came from and when. */
export interface OverviewNotificationRow extends OverviewRowBase {
  readonly level: OverviewNotificationLevel;
  readonly source?: string | null;
  readonly occurred_at: string;
}
/** A brief: title and summary. */
export interface OverviewBriefRow extends OverviewRowBase {
  readonly summary?: string | null;
}
/** Where the person opens a row's object: the owner's surface and the object's id there. */
export interface OverviewOpen { readonly surface: string; readonly id: string }
/**
 * Work under way or waiting on the person (a background task, specs/work-line §6), as the overview keeps it: the state ring's value, whether
 * it waits on the person, and where it opens. Its step-by-step words, commands and questions are read in its partition when it is opened.
 */
export interface OverviewBackgroundTaskRow extends OverviewRowBase {
  readonly state: StateRingState;
  readonly waiting: boolean;
  readonly started_at?: string | null;
  /** It reports to the personal assistant once it is seen to end (`BackgroundTask.reports_to`). */
  readonly reports_to?: "assistant" | null;
  readonly open?: OverviewOpen | null;
}
export interface OverviewRowByKind {
  task: OverviewTaskRow;
  event: OverviewEventRow;
  notification: OverviewNotificationRow;
  brief: OverviewBriefRow;
  background_task: OverviewBackgroundTaskRow;
}

/** The overview kinds this plugin keeps, with optional refresh settings and a one-line label for its slice. */
export interface PluginOverviewProjectionDeclaration {
  readonly kinds: readonly OverviewKind[];
  readonly refresh?: PluginRefreshPolicy;
  /** A retained partition library needs its owner to roll the window after enablement. Receives OVERVIEW_REFRESH_ENTRY_KEY through onDue. */
  readonly rolling_window?: true;
  /** How many days of recurring events the owner projects ahead. Omit for no platform-defined horizon. */
  readonly event_window_days?: number;
  /** Optional static one-line label shown in the overview (checked with the same TextRef rules as other Manifest directory titles). */
  readonly title_text?: TextRef;
}

/** The fields a row of the overview index may show beyond its identity; a reader granted fewer gets only those (`overview-readers`). */
export const OVERVIEW_SUMMARY_FIELDS = ["title", "status", "due_at", "remind_at", "priority", "tags", "starts_at", "ends_at", "all_day", "time_zone",
  "level", "source", "occurred_at", "summary", "state", "waiting", "started_at", "reports_to", "open", "updated_at"] as const;
export type OverviewSummaryField = (typeof OVERVIEW_SUMMARY_FIELDS)[number];

/** A row of the Home's overview index: the partition and installation are the platform's stamp, never the plugin's own word. */
export interface OverviewIndexRow {
  readonly partition_id: string;
  readonly install_id: string;
  readonly plugin_id: string;
  readonly kind: OverviewKind;
  readonly row_id: string;
  readonly fields: Partial<Record<OverviewSummaryField, string | number | boolean | readonly string[] | OverviewOpen | null>>;
}

/** The rows one installation writes in a transaction: the same three changes as the SDK's `overviewRows`, each checked against its kind's format. */
export interface PluginOverviewRows {
  upsert<K extends OverviewKind>(kind: K, row: OverviewRowByKind[K]): void;
  remove(kind: OverviewKind, rowId: string): void;
  /** Removes every row of a kind whose id starts with `prefix` (a recurring event's occurrences, a run's past times). */
  removePrefix(kind: OverviewKind, prefix: string): void;
}

/** The platform's provider of the overview read (`overview.read@1`): the Host's own, not a plugin's. */
export const OVERVIEW_PROVIDER_ID = "system.overview";
export interface OverviewReadRequest extends PageRequest { readonly kinds?: readonly OverviewKind[] }

/** What `overview.read@1` answers: the rows the caller may see now, each with only the fields it may see. */
export interface OverviewReadResult extends Page<OverviewIndexRow> {
  /** The names of the spaces the rows are in. */
  readonly spaces?: readonly { readonly partition_id: string; readonly title: string }[];
  /** Some authorized sources could not be refreshed. Stale rows from those sources are omitted. */
  readonly incomplete?: boolean;
  /** Granted sources are still being refreshed. Only current rows are included. */
  readonly updating?: boolean;
}

/**
 * `overview.read@1` (specs/unified-partition-plugins §6.1, `overview-readers`, batch 108/113): the partitions' overview index, read as its caller
 * may read it now. The person on this machine reads every partition; the personal assistant only the spaces enabled under Personal Space's
 * "Space Settings" cross-space switch (`space:cross` + `space:use:<id|all>` in `UnifiedPermissionService`, permanent by default, immediate `C-09`
 * revocation), checked before the read and again before the answer is handed over. A project Agent, an MCP client, a workflow, a plugin or a
 * delegated call is refused. Reading it opens no dormant partition and runs no plugin.
 */
export const overviewReadAction = {
  capability_id: "overview.read", operation: "query",
  action: {
    kind: "query", effect: "read", scope: "home", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
    title: "Read a cross-project overview",
    description: "Read summaries of to-dos, calendar, notifications, briefs and background tasks across projects and personal space. The person can see all. Their assistant sees only spaces the person enabled and selected in personal space settings. Never include originals or attachments.",
    input_schema: inputSchemaFor<OverviewReadRequest>()({
      type: "object",
      properties: {
        kinds: { type: "array", uniqueItems: true, items: { type: "string", enum: [...OVERVIEW_KINDS] } },
        cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 },
      },
    }),
    output_schema: {
      type: "object", required: ["items", "next_cursor"],
      properties: {
        updating: { type: "boolean" }, incomplete: { type: "boolean" },
        spaces: { type: "array", items: { type: "object", required: ["partition_id", "title"], properties: { partition_id: { type: "string" }, title: { type: "string" } } } },
        next_cursor: { type: ["string", "null"] },
        items: { type: "array", items: {
          type: "object", required: ["partition_id", "install_id", "plugin_id", "kind", "row_id", "fields"],
          properties: {
            partition_id: { type: "string" }, install_id: { type: "string" }, plugin_id: { type: "string" },
            kind: { type: "string", enum: [...OVERVIEW_KINDS] }, row_id: { type: "string" }, fields: { type: "object" },
          },
        } },
      },
    },
  },
} as import("./actions.js").ActionDefinition<OverviewReadRequest, OverviewReadResult>;

// ── plugin-sync-registration.ts ──

type SQLInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
type SQLOutputValue = null | number | bigint | string | Uint8Array<ArrayBuffer>;
export interface ReplicaDatabase {
  exec(sql:string):unknown;
  prepare(sql:string):{get(...params:SQLInputValue[]):Record<string,SQLOutputValue>|undefined;all(...params:SQLInputValue[]):Record<string,SQLOutputValue>[];run(...params:SQLInputValue[]):unknown};
  readonly isTransaction?: boolean;
  readonly inTransaction?: boolean;
  readonly isOpen?: boolean;
  readonly open?: boolean | (() => void);
}
export interface AggregateReplicaContext {
  /** Current project membership, grants and policy generation. Null disables conflict index reuse. */
  permissionRevision?(): string | null;
  spaceId: string;
  conflictState?: import('./sync-transport.js').SyncConflictState;
  authorize(): void;
  canUploadProject(projectId: string): boolean;
  project(projectId: string): { title: string };
  hasReference?(projectId:string,reference:{owner:string;collectionId?:string;assetId:string;version?:number}):boolean;
  hasArtifact(projectId: string, id: string, version: number): boolean;
}
export interface AggregateCopyContext extends AggregateReplicaContext {direction:'source'|'target'}
export interface SyncDocumentStorage {
  /** Changes on replacement, in-place writes and removal. Reads must still check the live scope. */
  revision?(): string;
  /** Host-bound owner_files only. Every operation rechecks the active scope and corresponding grant. */
  readonly files?: {
    stat(path:string):{kind:'file'|'directory';size:number;modifiedAt:number}|null;
    read(path:string):Uint8Array|null;
    list(path:string):readonly {name:string;kind:'file'|'directory'|'unsafe'}[];
    create(path:string,bytes:Uint8Array):void;
    removeFile(path:string):void;
  };
  read(): string | null;
  compareAndSet(expected: string | null, value: string): boolean;
  /** Optional file-owner capabilities. Checked replacement and read lock must share the same cross-process mutex. */
  compareAndSetChecked?(expected:string|null,value:string,validate:()=>void):boolean;
  withReadLock?<R>(read:(current:string|null)=>R):R;
}
/** Business codec of a platform-owned Home document. The manifest names the top-level owner file and permissions; registration grants no sync or execution authority. Partition collections use the runtime or passive adapter. */
export interface HostSyncDocument {
  readonly content?: (context: {spaceId: string; authorize(): void}) => SyncContentCodec;
  open(root: string, context: {spaceId: string; storage: SyncDocumentStorage; authorize(): void}): SyncReplicaAdapter;
}

// ── plugin-sync-sections.ts ──

/** A relation is data, never a caller-provided SQL predicate. Both tables belong to this installation. */
export interface SyncSectionTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly keys: readonly string[];
  readonly keepRoot?: boolean;
  readonly projectColumn?: string;
  readonly parent?: { readonly table: string; readonly column: string; readonly key: string; readonly projectColumn?: string };
  /** In a `per_record` collection: the columns naming the record a row belongs to, the first that is not null. A table with a `parent` has its parent row's. */
  readonly record?: readonly string[];
}
export interface SyncSectionDeclaration {
  readonly id: string;
  readonly tables: readonly SyncSectionTable[];
  readonly journalTypes: readonly string[];
  readonly receiptOperations: readonly string[];
  readonly sequenceFields: readonly string[];
}
export interface SyncSectionDefinition extends SyncSectionDeclaration {
  validate(rows: ProjectReplicaRows, projectId: string): void;
  project?(rows: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  beforeClear?(local: ProjectReplicaRows, projectId: string): void;
  restore?(rows: ProjectReplicaRows, local: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  /** Only in a `per_record` collection (see `ProjectReplicaDefinition.merge`). */
  merge?(local: ProjectReplicaRows, incoming: ProjectReplicaRows, projectId: string): ProjectReplicaRows | null;
  /** Read on the copy as it came, before `validate`: a row may lack a column (see `ProjectReplicaDefinition.contentRefs`). */
  contentRefs?(rows: ProjectReplicaRows, projectId: string): readonly string[];
}
export interface SyncSectionsDeclaration {
  readonly kind: string;
  readonly business: readonly SyncSectionDeclaration[];
  /** Narrow platform projections, admitted only with their corresponding service permissions. */
  readonly platform: readonly 'relation-edges'[];
  readonly journal: boolean;
  /**
   * One copy per record instead of one for the whole project, so two devices that change different records never meet, and what one
   * record grows to is not the project's. Its tables are the partition's own (no project column), each with a `record` or a `parent`
   * that has one, and it carries no journal and no platform part: those belong to the project.
   */
  readonly per_record?: true;
  /** Owner bootstrap events remain in snapshots but do not create an upload by themselves. */
  readonly journalIgnoredTypes?: readonly string[];
}
export interface SyncSectionsDefinition extends Omit<SyncSectionsDeclaration, 'business'> {
  readonly business: readonly SyncSectionDefinition[];
  validate?(facts: Readonly<Record<string, ProjectReplicaRows>>): void;
}
