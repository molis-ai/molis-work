type SQLInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
type SQLOutputValue = null | number | bigint | string | Uint8Array<ArrayBuffer>;
import type {SyncReplicaAdapter,SyncContentCodec} from './sync-transport.js';
/** Pure validation only: discovering content owners must not open an execution runtime. */
export interface ProjectSyncServices {
  validateSavedHistory(json:string):{sessionId:string};
}
/** The Host binds identity and authority; plugins cannot select another project's history reader. */
export interface ProjectSyncUploadContext extends ProjectSyncServices {
  readonly projectId:string;
  authorize():void;
  readSavedHistory(runtimeSessionId:string):Promise<string>;
}
/** A module owner reference, or a plugin-owned definition and optional upload preparation. */
export type ProjectSyncContentOwner = string | {
  create(services:ProjectSyncServices):import('./sync-transport.js').ProjectReplicaDefinition;
  prepareUpload?(db:ReplicaDatabase,context:ProjectSyncUploadContext):Promise<void>;
};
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
/**
 * Trusted owner bindings. Declaring one never grants synchronization or execution authority. A `home-document` binding's `path` is one of the
 * plugin's declared top-level files (`owner_files`), relative to its own folder `<Home>/plugin-files/<plugin_uuid>/`; `open` receives that folder.
 */
export type BuiltinSyncBinding = ({ readonly content?: (context: {spaceId:string;authorize():void})=>SyncContentCodec; readonly scope:'home'|'home-with-projects'|'projects'; readonly keyPrefix?: string; open(home:string,ownerId:string):{close():void;replica(context:AggregateReplicaContext):SyncReplicaAdapter} }
  | {readonly content?: (context:{spaceId:string;authorize():void})=>SyncContentCodec;readonly scope:'home-store';readonly path:string;readonly owner:string}
  | {readonly content?: (context:{spaceId:string;authorize():void})=>SyncContentCodec;readonly scope:'project-fixed-versions';readonly store:'library'|'process'}
  | {readonly content?: (context:{spaceId:string;authorize():void})=>SyncContentCodec;readonly scope:'home-document';readonly path:string;
    /** Visible conflict metadata and pending counts depend only on this document and the live Host scope. */
    readonly statusScope?: 'document';
    open(root:string,context:{spaceId:string;storage:SyncDocumentStorage;authorize():void}):SyncReplicaAdapter}
  | {readonly content?: (context: {spaceId:string;authorize():void})=>SyncContentCodec;readonly scope:'project-database';readonly kind:string;install?(db:ReplicaDatabase,projectId:string):void;create(db:ReplicaDatabase,context:{spaceId:string;projectId:string;title:string;authorize():void}):SyncReplicaAdapter}
  | {readonly content?: (context: {spaceId:string;authorize():void})=>SyncContentCodec;readonly scope:'project-sections';readonly kind:string;readonly namespace:string;readonly owners:readonly ProjectSyncContentOwner[]}
  | {readonly content?: (context: {spaceId:string;authorize():void})=>SyncContentCodec;readonly scope:'project-library';readonly kind:string;open(home:string,projectId:string):{close():void;replica(context:{spaceId:string;projectId:string;title:string;authorize():void}):SyncReplicaAdapter}}) & {readonly copy?:(home:string,context:AggregateCopyContext)=>{owner:import('../services/placement.js').ProjectCopyOwner;close():void}|null;readonly locate?:(key:string)=>string|null};
