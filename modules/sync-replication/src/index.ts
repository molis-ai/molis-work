import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import {withSyncMutation,type SyncMutationScope} from './mutation-scope.js';
import { withSyncCycleDatabase,withSyncDatabase } from './database.js';
import type { SpaceSyncPolicy, SyncQuotaStatus } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import type { TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import type { SyncEvent, SyncMutation, SyncReplicaAdapter, SyncContentCodec, SyncBlobReference, SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { SqliteReplica } from '@molis-ai/molis-work-sync-journal';
export {partitionedReplica} from './partitioned-replica.js';
export {blobReference} from './blob-transfer.js';
import {readOwnerConflictPage} from './partitioned-replica.js';
export {SYNC_HOME_STORE,SYNC_HOME_TABLES,SYNC_STORE_BASELINE} from './database.js';
export {hasProtectedSyncPayloads} from './local-protection.js';
import {pinSyncProtection} from './local-protection.js';

export type SyncSelection = SpaceSyncPolicy['selections'][number];
export {syncNamespace} from './namespace.js';
import {syncNamespace} from './namespace.js';
export type SyncRestoreTier = 'catalog' | 'version-store' | 'reference-owner' | 'default';
export interface SyncRegistration {
  selection:SyncSelection; title:string;
  /** Host-declared collection group used by settings UI without prefix guessing. */
  group?:'platform'|'plugin';
  /** Declarative restore ordering tier (`catalog` -> `version-store` -> `reference-owner` -> `default`). Defaults to `reference-owner` when `hasReference` is provided, else `default`. */
  restoreTier?:SyncRestoreTier;
  /** Passive current owner reference check; separate from cloud selection. */
  hasReference?(projectId:string,assetId:string,version?:number):boolean;
  /** Synchronous lifecycle projection only; false is unavailable, never a successful empty replica. */
  available?():boolean;
  /** Trusted exact identities from the same declaration; never inferred from network payloads. */
  dependencies?:readonly SyncSelection[];
  content?:SyncContentCodec;
  /** Owner-declared local navigation, never inferred from remote content. */
  locate?(key:string):string|null;
  /** Trusted local-only protection, fixed by the owner's current baseline and composition. */
  protection?:SyncLocalProtection;
  refresh():Promise<void>;
  /** Trusted derived exports prepared before freezing upload values. Failed keys remain queued independently. */
  prepareUploads?():Promise<readonly {key:string;error:unknown}[]>;
  withReplica<T>(run:(replica:SyncReplicaAdapter)=>T):T;
  prepare(event:SyncEvent,options?:{retry?:boolean}):Promise<void>;
  /** Hold owner lifecycle admission across asynchronous waits; invoke commit exactly once under that reservation. */
  withMutation?<T>(scope:SyncMutationScope,commit:()=>T):Promise<T>;
  /** Trusted opt-in for inline team collections whose local owner can reconcile a refused upload. */
  reconcileRejectedUpload?(key:string,operationId:string,current:SyncEvent|null,check:()=>void):Promise<boolean>;
  /** Conflict-held operations are eligible only for cloud policy inspection, never for ordinary uploads. */
  nextConflictedUpload?(excludeKeys:readonly string[]):SyncMutation|null;
  /**
   * Optional owner hook for a tombstone event carrying a verified server-side purge timestamp (`server_purged_at`).
   * Invoked after collection layers settle (or when checking previously-recycled keys against server heads).
   * Returns true if a local finalization committed (as opposed to an idempotent replay or no-op skip).
   */
  finalizePurged?(event:SyncEvent,serverPurgedAt:number,check:()=>void):Promise<boolean>;
  /**
   * Locally retained (recycled) keys waiting for verified server purge proof. Consulted only when `/v1/round`
   * reports purged tombstones in this namespace, keeping settled idle rounds at one request.
   */
  pendingPurgeKeys?():Promise<readonly string[]>;
}
export interface SyncAuthority {
  signal:AbortSignal;
  assertCurrent():void;
  /** On a 401, rotate only if the rejected credential is still current. */
  accessToken(rejectedToken?:string):Promise<string>;
  /** Provided by the trusted Host only for its authenticated team replica. */
  team?: {
    id:string;
    readOnly?():void;
    revoke(reason:TeamRevocationCode):void|Promise<void>;
  };
}

export { parseSpaceSyncPolicy } from "./policy.js";
import { buildSpaceSyncPolicyWire, parseSpaceSyncPolicy, preserveSpaceSyncPolicy } from "./policy.js";
import { syncDevicePreference } from './device.js';
import { syncFailureCode } from '@molis-ai/molis-work-sync-journal';
import { syncError, syncProblem, type SyncProblem } from './sync-errors.js';
import { validateSyncEndpoint } from './endpoint.js';
import { parseSyncQuota, isSyncQuotaError } from './quota.js';
import {blobTransfer,blobReference,type BlobChannel} from './blob-transfer.js';
import {readSyncFailures,syncItemFailures,itemFailureKey,isPermanentItemFailure,isTemporaryOwnerFailure} from './item-failures.js';
import {assertSyncDependencies,unavailableSyncSelections} from './selection-dependencies.js';
import {syncRegistrations,assertSyncRegistration} from './registrations.js';
import {retainConflict} from './conflict-retention.js';
import {decodeContent} from './decode-content.js';
import {cloudHistory} from './cloud-history.js';
import {parseSyncRound} from './round.js';
export {parseSyncRound} from './round.js';
import {conflictPage, syncProgress} from './progress.js';
import {syncScheduler} from './scheduler.js';
import {isTransportBackoff,syncTransportBackoff} from './transport-backoff.js';
import {RejectedChangeBatch,TeamPolicyDenied,syncTransport} from './transport.js';
import {parseCurrentChange,parseCurrentChangeWithPurge,parseServerPurgedAt} from './current-change.js';
export { resolveSyncEndpoint } from './endpoint.js';

type ChangePage = {events:SyncEvent[];more:boolean};
type WriteReceipt = {
  accepted:boolean;
  revision:number;
  followup?:{after:number;page:ChangePage;quota:SyncQuotaStatus};
};

const batchPrefix = '{"changes":[';
const batchSuffix = ']}';
const maxBatchBytes = 2 * 1024 * 1024;
type PreparedChange = Pick<SyncMutation,'key'|'operationId'|'base'> & {body:string; attached:boolean};

function inspectWire(replica:SyncReplicaAdapter & Partial<Pick<SqliteReplica,'inspectReceive'>>,
  wire:SyncEvent,retry:boolean,codec?:SyncContentCodec){
  try{return replica.inspectReceive?.(wire,{retry});}
  catch(error){
    // The JSON codec can wrap the owner's entire value. A replica that validates its business envelope cannot
    // inspect that wire representation. Check the key before fetching, then inspect and commit the decoded value
    // through normal receive. Returning "decode" also prevents the attachment-receipt shortcut in this case.
    if (codec && replica.authorizeKey && wire.value && typeof wire.value === 'object' && 'sync_content' in wire.value
      && wire.value.sync_content === 1 && error && typeof error === 'object' && 'code' in error && error.code === 'actions.input_invalid') {
      replica.authorizeKey(wire.key);
      return 'decode';
    }
    // After a lost POST receipt the owner compares its frozen value with the event.
    // A codec can change that representation. The decoded receive repeats the exact comparison.
    if(codec && error && typeof error==='object' && 'code' in error
      && error.code==='sync_journal.sync_invalid' && itemFailureKey(error)===wire.key)return undefined;
    throw error;
  }
}

export class PersonalSync {
  private running:Promise<void>|null=null;
  private hintLifetime?:AbortSignal;
  private opChain:Promise<void>=Promise.resolve();
  private controller=new AbortController();
  private error:SyncProblem[]|null=null;
  private lastSuccess:string|null=null;
  private quota:SyncQuotaStatus|null=null;
  private lastProgress:ReturnType<typeof syncProgress>|null=null;
  private indicatorDirty=false;
  private localChangePending=false;
  private transfers=new Set<{kind:'cycle'|'conflict';done:number;total:number}>();
  private closed=false;
  private changingDevice=false;
  private cycleAbort:AbortController|null=null;
  private backoff=syncTransportBackoff();
  private transport=syncTransport({
    endpoint:()=>this.options.endpoint,fetch:()=>this.options.fetch??fetch,abort:()=>this.controller.signal,
    cycleAbort:()=>this.cycleAbort?.signal,
    onBackoff:()=>{this.cycleAbort?.abort();},
    authority:()=>this.options.authority,assert:()=>this.assert(),
    backoff:this.backoff,onWrite:()=>{
      this.writes++;
      this.pendingWrites++;
      return ()=>{this.pendingWrites--;};
    },
  });
  private request=this.transport.request;
  private scheduler=syncScheduler(()=>void this.run(),()=>!!this.running,()=>this.backoff.delay(),()=>this.options.authority.signal.aborted);
  private writes=0;
  private pendingWrites=0;
  private settledPurged=new Map<string,{readonly count:number;readonly pendingStamp:string}>();
  private deferredPurges=new Map<string,Map<string,{event:SyncEvent;serverPurgedAt:number}>>();
  private device:ReturnType<typeof syncDevicePreference>;
  private registry:ReturnType<typeof syncRegistrations>;
  readonly history:ReturnType<typeof cloudHistory>;
  /** `onTransfer`: bytes of a cycle or a conflict moved, or a transfer began or ended; the indicator's status changed with them. */
  constructor(private options:{home:string;spaceId:string;endpoint:string;localOrigin?:string;authority:SyncAuthority;registrations:SyncRegistration[];discover?:()=>Promise<readonly SyncRegistration[]>;follows?:(selection:SyncSelection)=>SyncSelection|null;fetch?:typeof fetch;onTransfer?:()=>void;subscribeChanges?(signal:AbortSignal,wake:()=>void):void}) {
    validateSyncEndpoint(options.endpoint, options.localOrigin);
    this.db(()=>{});
    this.device=syncDevicePreference(options.home,options.spaceId);
    this.device.read();
    this.registry=syncRegistrations(options.registrations,options.discover,()=>this.assert());
    this.history=cloudHistory({home:options.home,run:()=>this.run(),scope:namespace=>{
      const registration=this.selected(namespace),policyRevision=this.policy().revision,signal=this.controller.signal;
      const check=()=>{if(signal.aborted||this.policy().revision!==policyRevision)throw syncError('scope','sync.state_changed');assertSyncRegistration(registration,()=>this.assert());this.selected(namespace);};
      return {registration,policyRevision,channel:this.createBlobChannel(check)};
    }});
  }
  private async exclusive<T>(work:()=>Promise<T>):Promise<T>{
    const prev=this.opChain;
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    this.opChain=prev.then(()=>gate,()=>gate);
    await prev;
    try{
      return await work();
    }finally{
      release();
    }
  }
  private createBlobChannel(check:()=>void,onProgress?:BlobChannel['onProgress']):BlobChannel{
    return {
      assert:check,
      ...(onProgress?{onProgress}:{}),
      json:<T>(route:string,body?:unknown,signal?:AbortSignal)=>this.request<T>(route,body,body===undefined?'GET':'POST',check,undefined,signal),
      binary:(route,body,signal)=>this.transport.binary(route,body===undefined?undefined:Buffer.from(body.buffer,body.byteOffset,body.byteLength),check,signal),
    };
  }
  private db<T>(run:(db:import('node:sqlite').DatabaseSync)=>T):T {
    return withSyncDatabase(this.options.home,run);
  }
  private trackTransfer(kind:'cycle'|'conflict') {
    const progress={kind,done:0,total:0},told=()=>{try{this.options.onTransfer?.();}catch{/* telling never fails a transfer */}};
    this.transfers.add(progress);told();
    const onProgress:NonNullable<BlobChannel['onProgress']>=delta=>{
      progress.total+=delta.total;
      progress.done=Math.min(progress.total,progress.done+delta.done);
      told();
    };
    return {onProgress,finish:()=>{if(this.transfers.delete(progress))told();}};
  }
  private get transferBytes(){
    const total={done:0,total:0};
    const conflicts=[...this.transfers].filter(progress=>progress.kind==='conflict');
    for(const progress of conflicts.length?conflicts:this.transfers){
      total.done+=progress.done;
      total.total+=progress.total;
    }
    return total.total>0?total:null;
  }
  private get isRunning(){return !!this.running||this.transfers.size>0;}
  private assert(){this.options.authority.assertCurrent();if(this.closed||this.controller.signal.aborted)throw syncError('scope','sync.stopped');}
  policy():SpaceSyncPolicy {
    this.assert();
    return this.db(db=>this.readPolicy(db));
  }
  private readRawPolicy(db:import('node:sqlite').DatabaseSync):unknown {
    const json=db.prepare('SELECT json FROM sync_policy WHERE id=1').get()?.json;
    return json?JSON.parse(String(json)):undefined;
  }
  private readPolicy(db:import('node:sqlite').DatabaseSync):SpaceSyncPolicy {
    const raw=this.readRawPolicy(db);
    return raw!==undefined?parseSpaceSyncPolicy(raw,this.options.spaceId):{spaceId:this.options.spaceId,revision:0,selections:[]};
  }
  /**
   * Collections the person never chooses one by one: each follows another choice (`follows`). Where that choice is on, every one this
   * device has is on too, a plugin added later included; where it is off none is. The server sends only what the stored policy selects,
   * so they are written into it, and one only another device has is kept.
   */
  private withFollowers(policy:SpaceSyncPolicy):SpaceSyncPolicy {
    const follows=this.options.follows;if(!follows)return policy;
    const chosen=new Set(policy.selections.filter(s=>!follows(s)).map(syncNamespace));
    const on=(s:SyncSelection)=>{const target=follows(s);return !target||chosen.has(syncNamespace(target));};
    const kept=policy.selections.filter(on),have=new Set(kept.map(syncNamespace));
    const added=this.registry.current().map(r=>r.selection).filter(s=>follows(s)&&on(s)&&!have.has(syncNamespace(s)));
    return added.length||kept.length!==policy.selections.length?{...policy,selections:[...kept,...added]}:policy;
  }
  /** What the person is told about: a follower this device has no plugin for is not something missing here. */
  private shown(policy:SpaceSyncPolicy,available:ReadonlySet<string>):SpaceSyncPolicy {
    return {...policy,selections:policy.selections.filter(s=>available.has(syncNamespace(s))||!this.options.follows?.(s))};
  }
  private async storePolicy(parsed:SpaceSyncPolicy,input:unknown,previousRaw:unknown):Promise<SpaceSyncPolicy> {
    const saved=preserveSpaceSyncPolicy(await this.request('/v1/policy',buildSpaceSyncPolicyWire(parsed,input,previousRaw),'PUT'),this.options.spaceId);
    return this.cache(saved.policy,saved.wire);
  }
  private cache(policy:SpaceSyncPolicy,wire?:Record<string,unknown>):SpaceSyncPolicy {
    this.assert();
    const saved = this.db(db => db.prepare('INSERT INTO sync_policy VALUES (1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json WHERE json<>excluded.json').run(JSON.stringify(wire ?? policy)));
    if (saved.changes) {
      this.lastSuccess = null;
      this.indicatorDirty = true;
    }
    return policy;
  }
  async save(policy:unknown){
    const result=await this.exclusive(async()=>{
      this.assert();
      await this.registry.refresh();
      const input=parseSpaceSyncPolicy(policy,this.options.spaceId);
      const known=new Map(this.registry.current().map(r=>[syncNamespace(r.selection),r.selection]));
      const previousRaw=this.db(db=>this.readRawPolicy(db));
      const old=new Map((previousRaw!==undefined?parseSpaceSyncPolicy(previousRaw,this.options.spaceId):{spaceId:this.options.spaceId,revision:0,selections:[]}).selections.map(s=>[syncNamespace(s),s]));
      if(input.selections.some(s=>!known.has(syncNamespace(s))&&!old.has(syncNamespace(s))))throw syncError('unsupported','sync.format_unsupported');
      // Host-declared properties (cascade_children) come from the registration, never from the editor's input;
      // unknown fields from previous server policy or caller input are preserved verbatim (P1-09 / Decision 105).
      const given=new Set(input.selections.map(syncNamespace)),follows=this.options.follows;
      const parsed=this.withFollowers({...input,selections:[...input.selections.map(s=>known.get(syncNamespace(s))??old.get(syncNamespace(s))!),
        ...[...old].filter(([namespace,s])=>follows?.(s)&&!given.has(namespace)).map(([,s])=>s)]});
      for(const registration of this.registry.current())if(parsed.selections.some(s=>syncNamespace(s)===syncNamespace(registration.selection)))assertSyncDependencies(registration,this.registry.current(),parsed);
      return this.storePolicy(parsed,policy,previousRaw);
    });
    if(this.device.read().automatic===true)await this.run();
    return result;
  }
  async refreshCatalog(){await this.registry.refresh();this.assert();}
  start(){
    this.assert();
    if(this.device.read().automatic!==true||this.changingDevice)return;
    this.scheduler.start();
    if(this.options.subscribeChanges&&(!this.hintLifetime||this.hintLifetime.aborted)){
      const signal=AbortSignal.any([this.options.authority.signal,this.controller.signal]);
      this.hintLifetime=signal;
      this.options.subscribeChanges(signal,()=>{if(!signal.aborted)this.scheduler.notifyLocalChange(250);});
    }
  }
  notifyLocalChange(){
    try{this.assert();}catch{return;}
    this.localChangePending=true;
    this.indicatorDirty=true;
    this.scheduler.notifyLocalChange();
  }
  close(){this.closed=true;this.scheduler.stop();this.controller.abort();}
  async setDevice(automatic:unknown){
    this.assert();
    if(typeof automatic!=='boolean')throw syncError('invalid','sync.automatic_choice_required');
    if(this.changingDevice)throw syncError('busy','sync.settings_busy');
    this.changingDevice=true;
    this.scheduler.stop();
    this.controller.abort();
    try{
      await this.exclusive(async()=>{
        this.options.authority.assertCurrent();
        if(this.closed)throw syncError('scope','sync.stopped');
        this.controller=new AbortController();
        this.device.write(automatic);
      });
    }finally{
      this.changingDevice=false;
      // The saved preference still governs scheduling if the replacement failed.
      if(!this.controller.signal.aborted && !this.options.authority.signal.aborted)this.start();
    }
  }
  run():Promise<void>{
    if(this.running)return this.running;
    this.scheduler.running();
    let self!:Promise<void>;
    self=this.exclusive(async()=>{
      const signal=AbortSignal.any([this.options.authority.signal,this.controller.signal]);
      try{
        const {active, errors}=await withSyncCycleDatabase(this.options.home,signal,async()=>{
          try{return await this.cycle();}
          finally{
            // Keep status discovery off the resident indicator's polling path.
            if(!signal.aborted)try{this.status();}catch{this.lastProgress=null;}
          }
        });
        if (errors.length) {
          this.scheduler.completed(true);
          this.error=errors;
          return;
        }
        this.backoff.succeeded();
        this.scheduler.completed(active);
        this.error=null;this.lastSuccess=new Date().toISOString();
      }catch(error){
        this.scheduler.completed(true);
        if (!this.controller.signal.aborted) this.error=[syncProblem(error,'sync.unavailable')];
      }finally{
        if(this.running===self)this.running=null;
      }
    }).finally(()=>{
      if(this.running===self)this.running=null;
      this.scheduler.resume();
    });
    this.running=self;
    return self;
  }
  private async cycle(){
    await this.registry.refresh();
    const startedWrites=this.writes,team=this.options.authority.team;
    const round=async()=>parseSyncRound(await this.request('/v1/round'),this.options.spaceId,team!==undefined);
    let summary=await round(),policy=this.cache(summary.policy,summary.rawPolicy);
    // A plugin added since the choice was saved: its follower is written first, then this round covers it.
    const followed=team||summary.readOnly?policy:this.withFollowers(policy);
    if(followed!==policy){await this.storePolicy(followed,followed,summary.rawPolicy);summary=await round();policy=this.cache(summary.policy,summary.rawPolicy);}
    const quota=this.quota=summary.quota;
    let quotaAtWrite=startedWrites;
    let quotaFull=quota.usedBytes>=quota.limitBytes;
    let pulled=false,received=this.localChangePending;
    this.localChangePending=false;
    const registrations=this.registry.current();
    const problems=unavailableSyncSelections(registrations,this.shown(policy,new Set(registrations.map(r=>syncNamespace(r.selection)))));
    const budget={remaining:32};
    const selectedRegistrations=registrations.filter(r=>summary.heads.has(syncNamespace(r.selection)));
    const layers=partitionSyncLayers(selectedRegistrations);
    const purgedCandidates=new Map<string,Map<string,{event:SyncEvent;serverPurgedAt:number}>>();
    const recordPurgedCandidate=(namespace:string,event:SyncEvent,serverPurgedAt:number)=>{
      let items=purgedCandidates.get(namespace);
      if(!items){items=new Map();purgedCandidates.set(namespace,items);}
      const prior=items.get(event.key);
      if(!prior||event.revision>=prior.event.revision)items.set(event.key,{event,serverPurgedAt});
    };
    const {onProgress,finish}=this.trackTransfer('cycle');
    const syncOne=async(registration:SyncRegistration)=>{
      const namespace=syncNamespace(registration.selection);
      const check=()=>assertSyncRegistration(registration,()=>this.assert());
      const blobs=blobTransfer(this.options.home,this.createBlobChannel(check,onProgress),budget);
      const itemFailures=syncItemFailures(this.options.home,check,registration.protection);
      try {
      assertSyncDependencies(registration,this.registry.current(),policy);
      pinSyncProtection(this.options.home,namespace,check,registration.protection);
      await registration.refresh();check();
      const transientKeys=new Set<string>();
      await withSyncMutation(registration,{kind:'retry-waiting'},check,r=>r.retryWaiting?.());
      // Some partition facades expose only receive(). A confirmed attachment write can still
      // identify its exact echo in this cycle, including a later page, without retaining the bytes.
      const attachmentReceipts=new Map<number,{key:string;operationId:string}>();
      const incoming=async(wire:SyncEvent&{attachments?:SyncBlobReference[];server_purged_at?:unknown},retry=false)=>{
        check();
        const serverPurgedAt=parseServerPurgedAt(wire);
        const pureEvent:SyncEvent={operationId:wire.operationId,key:wire.key,base:wire.base,revision:wire.revision,value:wire.value};
        const receipt=attachmentReceipts.get(wire.revision);
        const consume=(replica:SyncReplicaAdapter,commit:boolean)=>{
          const disposition=inspectWire(replica,pureEvent,retry,registration.content);
          if(disposition==='ignore'||disposition==='cursor'){
            if(commit)replica.receive(pureEvent,{retry});
            return true;
          }
          return disposition===undefined && !!receipt && receipt.operationId===wire.operationId && receipt.key===wire.key;
        };
        let consumed=registration.withReplica(r=>consume(r,!registration.withMutation));
        if(consumed&&registration.withMutation){
          consumed=await withSyncMutation(registration,{kind:'receive',event:pureEvent,retry},check,r=>consume(r,true));
        }
        if(consumed){
          check();
          if(serverPurgedAt!==undefined&&registration.finalizePurged){
            recordPurgedCandidate(namespace,pureEvent,serverPurgedAt);
          }
          itemFailures.acknowledge(namespace,pureEvent);
          attachmentReceipts.delete(wire.revision);
          if(retry)blobs.release(namespace,wire.attachments??[]);
          return;
        }
        const event=await decodeContent(registration,wire,reference=>blobs.download(namespace,reference,registration.protection));check();await registration.prepare(event,{retry});await registration.refresh();check();
        await withSyncMutation(registration,{kind:'receive',event,retry},check,r=>r.receive(event,{retry}));check();
        if(serverPurgedAt!==undefined&&registration.finalizePurged){
          recordPurgedCandidate(namespace,event,serverPurgedAt);
        }
        itemFailures.acknowledge(namespace,event);blobs.forget(namespace,event.operationId);blobs.release(namespace,wire.attachments??[]);received=true;
      };
      await replayDeferred(namespace,itemFailures,wire=>incoming(wire,true),check,received);
      const preparation=summary.readOnly?[]:await registration.prepareUploads?.()??[];check();for(const failed of preparation){transientKeys.add(failed.key);problems.push(syncProblem(failed.error,'sync.export_unavailable',registration.title,namespace));}
      let drained=false,awaited=false;
      let prefetched:WriteReceipt['followup'];
      let pulls=40,pushes=summary.readOnly?0:40,first=true,more=false;
      let singleWrites=false;
      const {reconcileRejectedUpload,nextConflictedUpload}=registration;
      const reconcileDenied=team&&!registration.content&&reconcileRejectedUpload&& (async(key:string,operationId:string)=>{
        try{
          const params=new URLSearchParams({namespace,key});
          const response=await this.request(`/v1/changes?${params}`,undefined,'GET',check);
          const current=parseCurrentChange(response,this.options.spaceId,namespace,key);
          if(await reconcileRejectedUpload(key,operationId,current,check))received=true;
          check();
        }catch(error){
          check();
          if(isTransportBackoff(error))throw error;
          transientKeys.add(key);
          problems.push(syncProblem(error,'sync.asset_unavailable',registration.title,namespace));
        }
      });
      const handleUploadError=(key:string,error:unknown)=>{
        check();
        if(isTransportBackoff(error))throw error;
        if(isSyncQuotaError(error)){quotaFull=true;return;}
        if(isPermanentItemFailure(error)){itemFailures.save(namespace,key,'upload',error);return;}
        if(itemFailureKey(error)!==key && !isTemporaryOwnerFailure(error))throw error;
        transientKeys.add(key);
        problems.push(syncProblem(error,'sync.asset_unavailable',registration.title,namespace));
      };
      while(pulls>0||pushes>0){
        const after=Math.max(registration.withReplica(r=>r.cursor()),itemFailures.cursor(namespace));
        if(first&&summary.heads.get(namespace)!<after)throw syncError('conflict','sync.remote_rollback');
        const pull=pulls>0&&(!first||summary.heads.get(namespace)!>after);
        first=false;
        let result:ChangePage={events:[],more};
        if(pull){
          result=prefetched?.after===after ? prefetched.page : await this.request<ChangePage>(
            `/v1/changes?namespace=${encodeURIComponent(namespace)}&after=${after}`,undefined,'GET',check);
        }
        prefetched=undefined;
        if(pull)pulls--;
        more=result.more;
        if(typeof result.more!=='boolean'||!Array.isArray(result.events)||result.events.length>20)throw new ActionError('sync.invalid_batch', 'Invalid sync change batch', { kind: 'internal', text_key: 'common.error.internal' });
        pulled ||= result.events.length>0;
        let previous=after;
        for(const wire of result.events as (SyncEvent&{attachments?:SyncBlobReference[]})[]){
          if(!Number.isSafeInteger(wire.revision)||wire.revision<=previous||typeof wire.key!=='string'||!wire.key||wire.key.length>500)throw new ActionError('sync.invalid_cursor', 'Invalid key or revision in sync change batch', { kind: 'internal', text_key: 'common.error.internal' });
          try{
            await incoming(wire);
          }catch(error){check();if(isTransportBackoff(error))throw error;itemFailures.save(namespace,wire.key,'download',error,wire,!isPermanentItemFailure(error)||isSyncQuotaError(error));
            awaited||=syncFailureCode(error,'')==='sync.dependency_pending';}
          previous=wire.revision;
        }
        // What an item waited for may have come after it: look once more now instead of at its next retry.
        if(awaited&&!more){awaited=false;await replayDeferred(namespace,itemFailures,wire=>incoming(wire,true),check,true);}
        if(pull&&more&&!result.events.length)throw new ActionError('sync.empty_page', 'Sync service returned an empty nonfinal page', { kind: 'internal', text_key: 'common.error.internal' });
        if(pushes===0){
          if(!more||pulls===0){drained=summary.readOnly===true&&!more;break;}
          continue;
        }
        await registration.refresh();check();await withSyncMutation(registration,{kind:'retry-waiting'},check,r=>r.retryWaiting?.());
        const batch:PreparedChange[]=[];
        const exclude=new Set([...itemFailures.keys(namespace),...transientKeys]);
        let bytes=batchPrefix.length+batchSuffix.length;
        let exhausted=false;
        while(pushes>0 && batch.length<(singleWrites?1:20)){
          let next:SyncMutation|null;
          try {
            next=registration.withReplica(r=>r.next({deletionsOnly:quotaFull,excludeKeys:[...exclude]}));
          } catch(error) {
            const key=itemFailureKey(error);
            if(!key)throw error;
            handleUploadError(key,error);
            pushes--;
            exclude.add(key);
            continue;
          }
          if(!next){exhausted=true;break;}
          // Some owner adapters expose only their first unsettled mutation.
          if(exclude.has(next.key)){
            exhausted=batch.length===0 || registration.withReplica(r=>r.counts().pending)<=batch.length;
            break;
          }
          const {key,base,operationId}=next;
          exclude.add(key);
          try {
            const encoded=registration.content && next.value!==null
              ? await (registration.content.encodeAsync?.(key,next.value) ?? registration.content.encode(key,next.value)) : {value:next.value,blobs:[]};
            check();
            const attachments=encoded.blobs.map(blobReference);
            const body=JSON.stringify({namespace,policyRevision:policy.revision,mutation:{...next,value:encoded.value},attachments});
            const size=Buffer.byteLength(body)+(batch.length?1:0);
            if(bytes+size>maxBatchBytes){
              if(batch.length)break; // next() keeps this operation frozen for the next batch.
              throw syncError('limit','sync.batch_too_large');
            }
            await blobs.uploadAll(namespace,operationId,encoded.blobs);
            batch.push({key,base,operationId,body,attached:attachments.length>0});
            bytes+=size;
          } catch(error) {
            handleUploadError(key,error);
          }
          pushes--;
        }
        if(!batch.length){
          if(!exhausted && pushes>0)continue;
          if(more&&pulls>0)continue;
          drained=exhausted&&!more;
          break;
        }
        const firstChange=batch[0]!;
        const grouped=batch.length>1 || Buffer.byteLength(firstChange.body)>530_000;
        const body=grouped ? batchPrefix+batch.map(item=>item.body).join(',')+batchSuffix : firstChange.body;
        const returnAfter=!grouped && pulls>0 && (exhausted||pushes===0) ? previous : undefined;
        const beforeWrite=this.writes,overlaps=this.pendingWrites>0;
        let receipts:WriteReceipt[];
        try {
          if(grouped){
            const response=await this.transport.postChanges<{receipts:WriteReceipt[]}>(body,batch.length>1,check);
            receipts=response.receipts;
          }else{
            receipts=[await this.transport.postChanges<WriteReceipt>(body,false,check,returnAfter)];
          }
        } catch(error) {
          for(const item of batch)blobs.forget(namespace,item.operationId);
          if(error instanceof RejectedChangeBatch && batch.length>1){
            // The server rolled back the whole transaction. Diagnose one frozen item at a time.
            singleWrites=true;
            pushes+=batch.length;
            continue;
          }
          if(batch.length!==1)throw error;
          if(error instanceof TeamPolicyDenied&&reconcileDenied){
            await reconcileDenied(firstChange.key,firstChange.operationId);
            continue;
          }
          handleUploadError(firstChange.key,error);
          continue;
        }
        if(!Array.isArray(receipts)||receipts.length!==batch.length||batch.some((item,i)=>{
          const receipt=receipts[i];
          return receipt?.accepted!==true||!Number.isSafeInteger(receipt.revision)||receipt.revision<=item.base;
        }))throw syncError('invalid','sync.receipt_revision_invalid');
        for(const [i,item] of batch.entries()){
          const revision=receipts[i]!.revision;
          check();
          registration.withReplica(r=>r.acknowledge(item.key,item.operationId,revision));
          blobs.forget(namespace,item.operationId);
          if(item.attached)attachmentReceipts.set(revision,{key:item.key,operationId:item.operationId});
        }
        const followup=receipts[0]?.followup;
        if(returnAfter!==undefined && followup?.after===returnAfter){
          prefetched=followup;
          if(!overlaps && this.writes===beforeWrite+1){
            this.quota=parseSyncQuota(followup.quota);
            quotaAtWrite=this.writes;
          }
        }
        // Receipts settle frozen prefixes, but every remote event is still consumed in log order.
      }
      if(reconcileDenied&&nextConflictedUpload){
        const checked=new Set([...transientKeys,...itemFailures.keys(namespace)]);
        while(pushes>0){
          check();
          const mutation=nextConflictedUpload([...checked]);
          if(!mutation)break;
          checked.add(mutation.key);pushes--;
          try{
            const result=await this.transport.checkChangePolicy({namespace,policyRevision:policy.revision,mutation,attachments:[]},check);
            if(result.allowed!==true)throw syncError('invalid','sync.response_invalid');
          }catch(error){
            check();
            if(isTransportBackoff(error))throw error;
            if(error instanceof TeamPolicyDenied)await reconcileDenied(mutation.key,mutation.operationId);
            else if(!(error instanceof ActionError&&error.details?.status===409&&error.details?.server_code==='SYNC_CONFLICT'))
              problems.push(syncProblem(error,'sync.asset_unavailable',registration.title,namespace));
          }
        }
      }
      check();registration.withReplica(r=>r.maintain?.());check();
      if(!drained)problems.push({collection:registration.title,namespace,code:'sync.round_incomplete'});
      if(quotaFull&&!summary.readOnly&&registration.withReplica(r=>r.counts().pending)>0)problems.push({collection:registration.title,namespace,code:'sync.quota_full'});
      const failed=itemFailures.summary(namespace);
      if(failed.count)problems.push({collection:registration.title,namespace,code:'sync.items_need_attention',details:failed});
      } catch(error) {
        this.assert(); // Revocation aborts the whole cycle; an owner format error does not block unrelated collections.
        if(isTransportBackoff(error))throw error;
        problems.push(syncProblem(error,'sync.unavailable',registration.title,namespace));
      }
    };
    const cycleAbort = new AbortController();
    this.cycleAbort = cycleAbort;
    try {
      for (const layer of layers) {
        await runBounded(layer, 3, syncOne, () => cycleAbort.abort());
      }
      for (const registration of selectedRegistrations) {
        if (!registration.finalizePurged) continue;
        const namespace = syncNamespace(registration.selection);
        const check = () => assertSyncRegistration(registration, () => this.assert());
        try {
          check();
          const candidates = new Map<string, { event: SyncEvent; serverPurgedAt: number }>();
          const deferred = this.deferredPurges.get(namespace);
          if (deferred) {
            for (const [key, item] of deferred) candidates.set(key, item);
          }
          const pulledPurges = purgedCandidates.get(namespace);
          if (pulledPurges) {
            for (const [key, item] of pulledPurges) {
              const existing = candidates.get(key);
              if (!existing || item.event.revision >= existing.event.revision) candidates.set(key, item);
            }
          }
          const serverPurgedCount = summary.purgedCounts.get(namespace) ?? 0;
          let lookupFailed = false;
          let pendingStamp = '[]';
          if (serverPurgedCount > 0 && registration.pendingPurgeKeys) {
            const keys = [...await registration.pendingPurgeKeys()].sort((a, b) => a.localeCompare(b));
            check();
            pendingStamp = JSON.stringify(keys);
            const settled = this.settledPurged.get(namespace);
            if (!settled || settled.count !== serverPurgedCount || settled.pendingStamp !== pendingStamp) {
              for (const key of keys) {
                if (candidates.has(key)) continue;
                check();
                try {
                  const params = new URLSearchParams({ namespace, key });
                  const response = await this.request(`/v1/changes?${params}`, undefined, 'GET', check);
                  const current = parseCurrentChangeWithPurge(response, this.options.spaceId, namespace, key);
                  check();
                  if (current && current.event.value === null && current.serverPurgedAt !== undefined) {
                    candidates.set(key, { event: current.event, serverPurgedAt: current.serverPurgedAt });
                  }
                } catch (error) {
                  check();
                  if (isTransportBackoff(error)) throw error;
                  lookupFailed = true;
                  problems.push(syncProblem(error, 'sync.asset_unavailable', registration.title, namespace));
                }
              }
            }
          }
          let finalizedFailed = false;
          const nextDeferred = new Map<string, { event: SyncEvent; serverPurgedAt: number }>();
          for (const key of [...candidates.keys()].sort((a, b) => a.localeCompare(b))) {
            const item = candidates.get(key)!;
            check();
            try {
              if (await registration.finalizePurged(item.event, item.serverPurgedAt, check)) {
                pulled = true;
              }
              check();
            } catch (error) {
              check();
              if (isTransportBackoff(error)) throw error;
              finalizedFailed = true;
              if (!isPermanentItemFailure(error)) nextDeferred.set(key, item);
              problems.push(syncProblem(error, 'sync.asset_unavailable', registration.title, namespace));
            }
          }
          if (nextDeferred.size) this.deferredPurges.set(namespace, nextDeferred);
          else this.deferredPurges.delete(namespace);
          if (!lookupFailed && !finalizedFailed && serverPurgedCount > 0) {
            this.settledPurged.set(namespace, { count: serverPurgedCount, pendingStamp });
          }
        } catch (error) {
          this.assert();
          if (isTransportBackoff(error)) throw error;
          problems.push(syncProblem(error, 'sync.unavailable', registration.title, namespace));
        }
      }
    } finally {
      if (this.cycleAbort === cycleAbort) {
        this.cycleAbort = null;
      }
      finish();
    }
    if(this.writes!==quotaAtWrite)this.quota=parseSyncQuota(await this.request('/v1/quota'));
    return {errors:problems,active:pulled||this.writes!==startedWrites};
  }
  status(){
    this.assert();
    const registrations=this.registry.current();
    const available=new Set(registrations.map(r=>syncNamespace(r.selection)));
    const {policy,selected,failuresByNamespace}=this.db(db=>{
      const policy=this.readPolicy(db);
      const selected=new Set(policy.selections.map(syncNamespace));
      const namespaces=[...selected].filter(namespace=>available.has(namespace));
      return {policy,selected,failuresByNamespace:readSyncFailures(db,namespaces)};
    });
    const followed=(selection:SyncSelection)=>{const follows=this.options.follows?.(selection);return follows?{follows}:{};};
    const collections = registrations.map(r => {
      const namespace = syncNamespace(r.selection);
      const group = r.group ?? 'plugin';
      return selected.has(namespace)
        ? { selection: r.selection, title: r.title, group, ...followed(r.selection), ...r.withReplica(a => ({
          pending: a.counts().pending, ...(readOwnerConflictPage(a) ?? conflictPage(a.conflicts())),
        })), failures: failuresByNamespace.get(namespace)??[] }
        : { selection: r.selection, title: r.title, group, ...followed(r.selection), pending: 0, ...conflictPage([]), failures: [] };
    });
    const running=this.isRunning,progress=syncProgress({policy:this.shown(policy,available),collections,running,error:this.error,lastSuccess:this.lastSuccess});
    this.lastProgress=progress;
    this.indicatorDirty=false;
    return {policy,device:this.device.read(),quota:this.quota,running,error:this.error,lastSuccess:this.lastSuccess,collections,progress,transfer:this.transferBytes,unavailable:policy.selections.filter(s=>!available.has(syncNamespace(s))&&!this.options.follows?.(s))};
  }
  indicatorStatus(){
    this.assert();
    const running=this.isRunning;
    const snapshot=(this.indicatorDirty&&!running)?this.status().progress:(this.lastProgress??this.status().progress);
    const progress={...snapshot,complete:!running&&!this.error&&!!this.lastSuccess&&snapshot.selected>0
      &&!snapshot.pending&&!snapshot.conflicts&&!snapshot.waiting&&!snapshot.failures&&!snapshot.unavailable};
    return {running,error:this.error,lastSuccess:this.lastSuccess,progress,transfer:this.transferBytes};
  }
  async retryItem(namespace:string,key:string,direction:'upload'|'download'){
    await this.exclusive(async()=>{
      this.assert();
      await this.registry.refresh();
      this.assert();
      const policy=this.policy();
      const registration=this.registry.current().find(r=>syncNamespace(r.selection)===namespace);
      if(!registration||!policy.selections.some(s=>syncNamespace(s)===namespace)||!['upload','download'].includes(direction))throw syncError('scope','sync.collection_disabled');
      assertSyncDependencies(registration,this.registry.current(),policy);
      const check=()=>assertSyncRegistration(registration,()=>this.assert()),failures=syncItemFailures(this.options.home,check,registration.protection);
      pinSyncProtection(this.options.home,namespace,check,registration.protection);
      if(direction==='download'){
        const wire=failures.event(namespace,key);if(!wire)throw syncError('invalid','sync.retry_item_missing');
        const serverPurgedAt=parseServerPurgedAt(wire as SyncEvent&{server_purged_at?:unknown});
        const attachments=(wire as SyncEvent&{attachments?:SyncBlobReference[]}).attachments??[];
        const {onProgress,finish}=this.trackTransfer('conflict');
        const transfer=blobTransfer(this.options.home,this.createBlobChannel(check,onProgress));
        try{
          const event=await decodeContent(registration,wire,ref=>transfer.download(namespace,ref,registration.protection));
          check();
          await registration.prepare(event,{retry:true});
          await registration.refresh();
          check();
          await withSyncMutation(registration,{kind:'receive',event,retry:true},check,r=>r.receive(event,{retry:true}));
          check();
          if(serverPurgedAt!==undefined&&registration.finalizePurged){
            await registration.finalizePurged(event,serverPurgedAt,check);
            check();
          }
          // Keep verified parts until the owner accepts the item, as in the regular receive path.
          try{transfer.release(namespace,attachments);}catch{/* best-effort cleanup after commit */}
        }finally{finish();}
      }
      failures.clear(namespace,key,direction);
      this.settledPurged.clear();
    });
    await this.run();
  }
  async resolve(namespace:string,key:string,choice:'local'|'remote',revision?:number,state?:string){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace),policyRevision=this.policy().revision,signal=this.controller.signal;
      // An operation the person started before a stop or policy change says its original was kept, before the generic stop.
      const check=()=>{if(signal.aborted||this.policy().revision!==policyRevision)throw syncError('scope','sync.state_changed');assertSyncRegistration(registration,()=>this.assert());this.selected(namespace);};
      await registration.refresh();check();
      const {onProgress,finish}=this.trackTransfer('conflict');
      try{
        const channel=this.createBlobChannel(check,onProgress);
        const inspection=await retainConflict({home:this.options.home,namespace,key,choice,revision,state,policyRevision,registration,channel});
        if(choice==='remote')await registration.content?.prepare?.(key,inspection.remote);
        check();
        await withSyncMutation(registration,{kind:'resolve',key,choice,revision:inspection.revision,state:inspection.state},check,r=>r.resolve(key,choice,inspection.revision,inspection.state));
        this.settledPurged.clear();
      }finally{
        finish();
      }
    });
    await this.run();
  }
  private selected(namespace:string){this.assert();const registration=this.registry.current().find(r=>syncNamespace(r.selection)===namespace);if(!registration||!this.policy().selections.some(s=>syncNamespace(s)===namespace))throw syncError('scope','sync.collection_disabled');return registration;}
  listConflicts(namespace: string, after?: import('./progress.js').ConflictCursor) {
    return this.selected(namespace).withReplica(replica => readOwnerConflictPage(replica, after) ?? conflictPage(replica.conflicts(), after));
  }
  inspectConflict(namespace:string,key:string){const registration=this.selected(namespace),view=registration.withReplica(r=>r.inspectConflict?.(key)??null);return view?{...view,location:registration.locate?.(key)??registration.withReplica(r=>r.locate?.(key)??null)}:null;}
  recoveries(namespace:string){return this.selected(namespace).withReplica(r=>r.recoveries?.()??[]);}
  inspectRecovery(namespace:string,id:string){const registration=this.selected(namespace),view=registration.withReplica(r=>r.inspectRecovery?.(id)??null);return view?{...view,location:registration.locate?.(view.key)??registration.withReplica(r=>r.locate?.(view.key)??null)}:null;}
  async restoreRecovery(namespace:string,id:string,choice:'local'|'remote',revision:number){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace),policyRevision=this.policy().revision;
      const check=()=>{assertSyncRegistration(registration,()=>this.assert());this.selected(namespace);if(this.policy().revision!==policyRevision)throw syncError('scope','sync.state_changed');};
      await registration.refresh();check();
      const inspection=registration.withReplica(r=>r.inspectRecovery?.(id)??null);
      if(!inspection||inspection.revision!==revision)throw syncError('conflict','sync.history_changed');
      await registration.content?.prepare?.(inspection.key,choice==='local'?inspection.local:inspection.remote);check();
      await withSyncMutation(registration,{kind:'restore-recovery',id,choice,revision},check,r=>{if(!r.restoreRecovery)throw syncError('unsupported','sync.restore_unsupported');r.restoreRecovery(id,choice,revision);});
      this.settledPurged.clear();
    });
    await this.run();
  }

  async trash(before?:number){this.assert();return this.request<{items: {namespace: string; key: string; revision: number; deletedAt: number; expiresAt: number}[]; more: boolean; next: number | null}>('/v1/trash'+(before===undefined?'':'?before='+encodeURIComponent(String(before))));}
  quotaBreakdown=()=>this.request('/v1/quota/breakdown');
  async restoreTrash(namespace:string,key:string,revision:number,operationId:string){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace);
      await this.request('/v1/trash/restore',{namespace,key,revision,operationId,policyRevision:this.policy().revision},'POST',()=>assertSyncRegistration(registration,()=>this.assert()));
    });
    await this.run();
  }
  async purgeTrash(namespace:string,key:string,revision:number,confirm:boolean){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace);
      await this.request('/v1/trash/purge',{namespace,key,revision,confirm},'POST',()=>assertSyncRegistration(registration,()=>this.assert()));
      this.settledPurged.clear();
    });
    await this.run();
  }
}

async function replayDeferred(namespace:string,failures:ReturnType<typeof syncItemFailures>,receive:(event:SyncEvent)=>Promise<void>,assert:()=>void,dependencyChanged:boolean){
  for(const wire of failures.deferred(namespace,dependencyChanged)){
    assert();try{await receive(wire);}catch(error){assert();if(isTransportBackoff(error))throw error;failures.save(namespace,wire.key,'download',error,wire,!isPermanentItemFailure(error)||isSyncQuotaError(error));}
  }
}

const RESTORE_TIER_RANK: Record<SyncRestoreTier, number> = {
  catalog: 0,
  'version-store': 1,
  'reference-owner': 2,
  default: 3,
};

const restoreTierOf = (registration: SyncRegistration): SyncRestoreTier =>
  registration.restoreTier ?? (typeof registration.hasReference === 'function' ? 'reference-owner' : 'default');

/** Group selected registrations into topological layers by declared `restoreTier` and explicit `dependencies` so independent collections sync in parallel. */
function partitionSyncLayers(registrations:readonly SyncRegistration[]):SyncRegistration[][]{
  if(registrations.length<=1)return registrations.length?[[...registrations]]:[];
  const byNs=new Map(registrations.map(r=>[syncNamespace(r.selection),r]));
  const tierRank=new Map(registrations.map(r=>[syncNamespace(r.selection),RESTORE_TIER_RANK[restoreTierOf(r)]]));
  const deps=new Map<string,Set<string>>();
  for(const r of registrations){
    const ns=syncNamespace(r.selection);
    const rank=tierRank.get(ns)!;
    const set=new Set<string>();
    for(const dep of r.dependencies??[]){const d=syncNamespace(dep);if(d!==ns&&byNs.has(d))set.add(d);}
    for(const [otherNs,otherRank] of tierRank)if(otherNs!==ns&&otherRank<rank)set.add(otherNs);
    deps.set(ns,set);
  }
  const layers:SyncRegistration[][]=[];
  const done=new Set<string>();
  const remaining=new Set(byNs.keys());
  while(remaining.size){
    const ready=[...remaining].filter(ns=>[...deps.get(ns)!].every(d=>done.has(d)));
    if(!ready.length){
      layers.push([...remaining].map(ns=>byNs.get(ns)!));
      break;
    }
    layers.push(ready.map(ns=>byNs.get(ns)!));
    for(const ns of ready){
      done.add(ns);
      remaining.delete(ns);
    }
  }
  return layers;
}

async function runBounded<T>(items:readonly T[],concurrency:number,work:(item:T)=>Promise<void>,onBackoff?:()=>void){
  if(items.length<=1){
    if(items[0])await work(items[0]);
    return;
  }
  let index=0;
  let failure:unknown=null;
  let failed=false;
  const worker=async()=>{
    while(!failed&&index<items.length){
      const item=items[index++]!;
      try{
        await work(item);
      }catch(error){
        if(!failed){
          failed=true;
          failure=error;
          if(isTransportBackoff(error))onBackoff?.();
        }
        return;
      }
    }
  };
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},worker));
  if(failed)throw failure;
}

// The sync engine's replica sections, aggregates, copies and runtime binding, moved here from packages/storage and plugin-runtime (110-2 ⑥).
export { installReplicaTrigger, replicaTriggerDefinitions, shareReplicaTriggerDefinitions } from './replica-triggers.js';
export { borrowedReplicaDatabase } from './borrowed-replica.js';
export { initializeAggregateReplication, createAggregateReplica, type AggregateDefinition, type AggregateRecords, type AggregateReplicaContext, type PortableRow } from './aggregate-replica.js';
export { createProjectReplicaSection, installProjectReplicaJournal, receiveProjectReplicaRows, validateProjectReplicaRows, withProjectReplicaExtras, type ProjectReplicaExtras } from './project-replica.js';
export { PROJECT_SECTIONS_INLINE_ENCODING, createProjectContentReplicaFactory, emptyProjectReplicaRows, receiveProjectSections, validateProjectContentReplication, withProjectSectionsExtras, type ProjectSectionsExtras } from './project-replica-content.js';
export { createProjectReplicaJournal, validateProjectReplicaJournal } from './project-replica-journal.js';
export { mapReplicaSequences } from './replica-sequences.js';
export { createAggregateCopy, type AggregateCopyContext } from './aggregate-copy.js';
export { compileSyncTrackingSql, syncTrackingSeedSql } from './sync-tracking.js';
export { compileAggregateTrackingSql, aggregateTrackingSeedSql } from './aggregate-tracking.js';
export { createCollectionCopy } from './collection-copy.js';
export { createPluginSyncService, assertPluginSyncDeclarations, type PluginSyncServicePort } from './plugin-sync-service.js';
export { validateSyncSections } from './sync-sections-validation.js';
export { bindRuntimeSyncCollection, type RuntimeSyncCollection, type RuntimeSyncAuthority } from './sync-binding.js';
