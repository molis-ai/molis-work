type SQLInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
type SQLOutputValue = null | number | bigint | string | Uint8Array<ArrayBuffer>;
import type {SyncReplicaAdapter,SyncContentCodec} from './sync-transport.js';
export interface ReplicaDatabase {
  exec(sql:string):unknown;
  prepare(sql:string):{get(...params:SQLInputValue[]):Record<string,SQLOutputValue>|undefined;all(...params:SQLInputValue[]):Record<string,SQLOutputValue>[];run(...params:SQLInputValue[]):unknown};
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
