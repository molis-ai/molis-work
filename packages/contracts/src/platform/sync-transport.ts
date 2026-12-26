/** Opaque, owner-validated item replication. Versions are server-issued, not timestamps. */
export interface SyncMutation {
  operationId: string;
  key: string;
  base: number;
  value: unknown | null;
}
export interface SyncEvent extends SyncMutation {
  revision: number;
  /** Server-authoritative unix epoch (ms) when a tombstone head was permanently purged (>30d expiry or explicit trash purge). */
  server_purged_at?: number;
}
/** Trusted comparison primitive supplied by composition; no dependency on a particular storage implementation. */
export type SyncConflictState = (event: SyncEvent, local: unknown, localRevision: number) => string;
/** Physical per-object limit of blob_store. */
export const SYNC_BLOB_CHUNK_BYTES = 4 * 1024 * 1024;
export const SYNC_BLOB_MAX_PARTS = 24;
export const SYNC_BLOB_MAX_BYTES = SYNC_BLOB_MAX_PARTS * SYNC_BLOB_CHUNK_BYTES;
/** Private, account-scoped content. Digest is SHA-256 of the exact bytes, never a local path. */
export interface SyncBlobReference { digest:string; size:number }
export interface SyncBlobSource extends SyncBlobReference { bytes:Uint8Array }
/** Owner-defined projection only; the common transport never inspects plugin payload fields. */
export interface SyncContentCodec {
  /** Materialize immutable owner assets before applying an already decoded retained value. SQL remains synchronous. */
  prepare?(key:string,value:unknown):Promise<void>;
  encode(key:string,value:unknown):{value:unknown;blobs:SyncBlobSource[]};
  /** Asynchronous projection for compression. Synchronous owners can keep implementing encode alone. */
  encodeAsync?(key:string,value:unknown):Promise<{value:unknown;blobs:SyncBlobSource[]}>;
  decode(key:string,value:unknown,read:(reference:SyncBlobReference)=>Promise<Uint8Array>):Promise<unknown>;
}
export interface SyncConflictInspection {key:string;revision:number;state:string;reason:string;local:unknown;remote:unknown;
  /** `local` may be shown and kept here but never leaves this device (C-02): resolving must not preserve a copy of it elsewhere. */
  local_unsendable?:true}
export interface SyncRecoveryRecord {id:string;key:string;choice:string;revision:number}
export interface SyncRecoveryInspection extends SyncRecoveryRecord {local:unknown;remote:unknown}
export interface SyncConflictPosition { key: string; waiting: boolean }
/** A partition prefix is only a wire-key encoding. It never selects the owner's authority. */
export interface SyncConflictQuery {
  after?: SyncConflictPosition;
  partition?: string | null;
  /** Additional invalidation supplied by the enclosing Runtime. Never a grant. */
  permissionRevision?: string;
}
export interface SyncConflictWindow {
  conflicts: { key: string; reason: string; waiting?: boolean }[];
  decisionCount: number;
  waitingCount: number;
  snapshot: string;
}
export interface SyncReplicaAdapter {
  /** Cheap local token for all status data, including pending, per-value grants and protection.
   * Recheck current authority on every call. Change the token before changed facts are observable.
   * Return null when any dependency cannot be versioned. Never include credentials. */
  statusRevision?(): string | null;
  /** Up to 101 currently visible rows, ordered by waiting and then UTF-16 wire key. */
  conflictWindow?(query: SyncConflictQuery): SyncConflictWindow;
  /** Pure owner key/scope check; no snapshot, external files or mutation. Runtime content requires this port. */
  authorizeKey?(key:string,value?:unknown):void;
  /** Under a full account, keep positive uploads queued but allow independent tombstones. */
  next(options?:{deletionsOnly?:boolean;excludeKeys?:readonly string[]}): SyncMutation | null;
  /** A verified server receipt settles only its frozen prefix; it never advances the download cursor. */
  acknowledge(key:string,operationId:string,revision:number):void;
  /** Explicit retry may revisit an older collection cursor, never a newer head of this same asset. */
  receive(event: SyncEvent,options?:{retry?:boolean}): void;
  cursor(): number;
  /** Bounded owner cleanup only; retain unique originals and all current/recovery references, never execute tasks. */
  maintain?():void;
  counts(): { pending: number; conflicts: number };
  /** Owner-scoped observation of pending writes, frozen uploads and retained conflicts, including deleted records.
   * Absence is unsupported, never evidence that a project is settled. Does not acknowledge or authorize deletion. */
  hasProjectChanges?(projectId:string):boolean;
  /** Owner-declared local navigation only; never a path or authority received from the wire. */
  locate?(key:string):string|null;
  conflicts(): { key: string; reason: string; waiting?: boolean }[];
  /** The number of the last change of `key` its latest attempt to be sent covered, or of its last change when no copy was frozen; 0 when none waits. */
  uploadMark?(key: string): number;
  /** For an upload the service refused: true when this device changed `key` again after `mark`. The refused copy is let go, so what is there now is sent. */
  renewUpload?(key: string, mark: number): boolean;
  /** Retry unapplied records whose owner reported missing dependencies, without overwriting local edits. */
  retryWaiting?(): void;
  /** User confirmations must pass the inspected state; trusted owner reconciliation may omit it. */
  resolve(key: string, choice: 'local' | 'remote', expectedRevision?:number, expectedState?:string): void;
  inspectConflict?(key:string):SyncConflictInspection|null;
  recoveries?():SyncRecoveryRecord[];
  inspectRecovery?(id:string):SyncRecoveryInspection|null;
  restoreRecovery?(id:string,choice:'local'|'remote',expectedRevision:number):void;
}

/** Local-only authenticated protection supplied by trusted composition. Keys never enter transport or owner payloads. */
export interface SyncLocalProtection {
  /** Verify live read access and identify the current key generation without disclosing key material. */
  accessRevision?(): string;
  seal(plaintext: Uint8Array, binding: string): Uint8Array;
  open(sealed: Uint8Array, binding: string): Uint8Array;
}

/** Trusted owner declarations for a project-consistent replication unit. Never supplied over the wire. */
export type ProjectReplicaRow = Record<string, string | number | null>;
export type ProjectReplicaRows = Record<string, ProjectReplicaRow[]>;
export interface ProjectReplicaTable {
  name: string;
  columns: readonly string[];
  keys: readonly string[];
  /** Owner-defined selection. Parameters are always the trusted project identity. */
  where?: string;
  projectColumn?: string;
  projectExpression?: string;
  journalCondition?: string;
  /** Only owner-declared portable columns wake UPDATE journaling; local execution caches need not enqueue uploads. */
  journalColumns?: readonly string[];
  /** Trusted UPDATE-only predicate; $old/$new refer to the owner row. Other operations retain their own condition. */
  journalUpdateCondition?: string;
  keepRoot?: boolean;
  /** Units of one record (`per_record`): see `SyncSectionTable.record` and `parent`. */
  record?: readonly string[];
  parent?: { table: string; column: string; key: string };
}
export interface ProjectReplicaDefinition {
  id: string;
  /** Exact aggregate identity chosen by the owner/composition root, not by wire data. */
  assetKind: string;
  tables: readonly ProjectReplicaTable[];
  journalTypes: readonly string[];
  receiptOperations: readonly string[];
  /** Local sequence fields, including fields nested in owner JSON, are encoded as stable event anchors. */
  sequenceFields: readonly string[];
  validate(rows: ProjectReplicaRows, projectId: string): void;
  /** Owner-selected projection, e.g. redact local connection state before export. */
  project?(rows: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  /** Owner checks fresh target facts inside the transaction, including tombstones, before any rows are removed. */
  beforeClear?(local: ProjectReplicaRows, projectId: string): void;
  /** Merge trusted target-only state before replacement. Local rows never enter the wire representation. */
  restore?(rows: ProjectReplicaRows, local: ProjectReplicaRows, projectId: string): ProjectReplicaRows;
  /**
   * Joins another device's copy of one record with a change of this device's that was not sent yet, losing nothing of either, or null
   * where both cannot stand: the person then chooses. Pure and the same on both devices, so that the two end alike. With one declared,
   * only a real clash becomes a conflict; without one, every concurrent change of the same record does.
   */
  merge?(local: ProjectReplicaRows, incoming: ProjectReplicaRows, projectId: string): ProjectReplicaRows | null;
  /**
   * Exact content-addressed evidence references chosen by this owner, not arbitrary JSON discovery. On receive it reads the copy as
   * it came, before `validate` (decision 105): every declared table is there, but a row may lack a column another version did not
   * send, and such a cell keeps this device's value on apply. Read only cells that are present; the platform checks each reference's form.
   */
  contentRefs?(rows: ProjectReplicaRows, projectId: string): readonly string[];
}
export interface ProjectReplicaSection {
  read(): ProjectReplicaRows;
  /**
   * Fills what a received copy lacks (decision 105) from `current`, this device's rows as it would send them (default `read()`): a
   * declared table the copy lacks keeps these rows; a declared column a row lacks keeps this device's value for that key, else the
   * column's DEFAULT, else null (a NOT NULL column with no default then refuses the write and the copy is held as a conflict).
   */
  fillFrom(rows: ProjectReplicaRows, current?: ProjectReplicaRows): ProjectReplicaRows;
  validate(value: unknown): ProjectReplicaRows;
  /**
   * Brings this partition's rows to `rows` in place: rows it lacks are deleted, changed rows updated, new rows inserted, unchanged
   * rows left alone (so no cascade reaches what the copy keeps). Every table empty removes the section (a deletion; a kept root stays).
   * `beforeClear` and `restore` run first, on this device's rows as they stood.
   */
  write(rows: ProjectReplicaRows): void;
  installJournal(mark: (keyExpression: string) => string): void;
}
