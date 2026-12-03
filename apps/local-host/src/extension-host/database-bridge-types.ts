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
  /** The checks after it, and `BEGIN`: the open transaction on the plugin's own connection. */
  readonly begin: () => ExtensionHostDatabaseSession;
}

/** One open transaction. Every member is refused once it committed or rolled back. */
export interface ExtensionHostDatabaseSession {
  readonly get: (sql: string, parameters?: readonly unknown[]) => Row | null;
  readonly all: (sql: string, parameters?: readonly unknown[]) => Row[];
  readonly run: (sql: string, parameters?: readonly unknown[]) => { changes: number | bigint };
  readonly journal?: unknown;
  readonly decision: () => unknown;
  /** Opens a savepoint; the name is the Host's. */
  readonly savepoint_open: () => string;
  /** The body returned: keep its writes or undo them, then release the point. */
  readonly savepoint_close: (point: string, keep: boolean) => void;
  /** The body threw: undo its writes and release the point. */
  readonly savepoint_abandon: (point: string) => void;
  readonly commit: () => void;
  readonly rollback: () => void;
}
