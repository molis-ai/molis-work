/**
 * The shape the plugin's database crosses in (`host-adapters.ts` makes it, `worker-adapters.ts` reads it). Types only: bundled into the
 * worker.
 */
type Row = Record<string, unknown>;

export interface ExtensionHostDatabaseBridge {
  /** Reads outside a transaction, and the database's other plain members (journal reads, approval rules and history). */
  readonly get: (sql: string, parameters?: readonly unknown[]) => Row | null;
  readonly all: (sql: string, parameters?: readonly unknown[]) => Row[];
  readonly [member: string]: unknown;
  /** The checks before the plugin's own wait (`beforeEffect`). */
  readonly prepare: () => void;
  /** The checks after it and the whole transaction, in one Host turn: the Host calls `body` back and commits when it returns. */
  readonly write: (body: (transaction: ExtensionHostTransaction) => void) => void;
  /** Atomic project-row transaction for pinned artifact publishing (`withArtifactRootStore`), when declared on the plugin's library. */
  readonly writeProjectRow?: (id: string, body: (row: ExtensionHostProjectRowTransaction) => void) => Promise<void>;
}

/** One open transaction, as the plugin's body is handed it. Every member is refused once it committed or rolled back. */
export interface ExtensionHostTransaction {
  /** Opaque Host-issued token identifying this live transaction handle for `joinPluginTransaction` (`contextLedger.join`, `sync.retain`). */
  readonly token: string;
  readonly get: (sql: string, parameters?: readonly unknown[]) => Row | null;
  readonly all: (sql: string, parameters?: readonly unknown[]) => Row[];
  readonly run: (sql: string, parameters?: readonly unknown[]) => { changes: number | bigint };
  readonly journal?: unknown;
  readonly decision: () => unknown;
  /** A savepoint around `body`, which the Host calls back: it says whether to keep its writes. */
  readonly savepoint: (body: () => boolean) => void;
}

/** One open pinned-row transaction (`transactionProjectRow`), as the plugin's body is handed it. */
export interface ExtensionHostProjectRowTransaction {
  /** Opaque Host-issued token identifying this live row handle for `artifacts.join(row, write)`. */
  readonly token: string;
  readonly read: () => Row | null;
  readonly compareAndSet: (expectedVersion: number, changes: Readonly<Row>) => boolean;
}
