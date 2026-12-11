import {withSyncMutation,type SyncMutationScope} from './mutation-scope.js';
import { withSyncCycleDatabase,withSyncDatabase } from './database.js';
import type { SpaceSyncPolicy, SyncQuotaStatus } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import type { SyncEvent, SyncMutation, SyncReplicaAdapter, SyncContentCodec, SyncBlobReference, SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type {SqliteReplica} from '@molis-ai/molis-work-storage';
export {partitionedReplica} from './partitioned-replica.js';
import {readOwnerConflictPage} from './partitioned-replica.js';
export {SYNC_HOME_STORE,SYNC_STORE_BASELINE} from './database.js';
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
  /** Stops requests already in flight when a participating owner is removed. */
  transportSignal?:AbortSignal;
  /** A known partition can be dormant even when another partition runs the same collection. */
  downloadHold?(key: string): { kind: 'recycled' } | { kind: 'inactive'; pluginName: string } | undefined;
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
  /** Local journal check only. Never grants upload or general-purpose replica access. */
  hasLocalProjectChanges?(projectId:string):boolean;
  /** An owner may recheck recycled keys even after the delete event was consumed. */
  reconcilePurges?(read:(keys:readonly string[])=>Promise<readonly {key:string;revision:number;server_purged_at:number}[]>,check:()=>void):Promise<void>;
  /** Opt-in reconciliation for a frozen team write rejected by cloud policy. */
  reconcileRejectedUpload?(key:string,operationId:string,current:SyncEvent|null,check:()=>void):Promise<boolean>;
  /** Conflict-held inline team operations may be sent only to the read-only policy check. */
  nextConflictedUpload?(excludeKeys:readonly string[]):SyncMutation|null;
  /** Hold owner lifecycle admission across asynchronous waits; invoke commit exactly once under that reservation. */
  withMutation?<T>(scope:SyncMutationScope,commit:()=>T):Promise<T>;
}
export interface SyncAuthority {
  /** Bound by the host after tenant selection. Revocation fences the replica synchronously. */
  readonly team?: { id: string; readOnly?(): void; revoke(code: import('@molis-ai/molis-work-contracts/platform/storage').TeamRevocationCode): Promise<void> | void };
  signal:AbortSignal;
  assertCurrent():void;
  /** On a 401, rotate only if the rejected credential is still current. */
  accessToken(rejectedToken?:string):Promise<string>;
}

export { parseSpaceSyncPolicy } from "./policy.js";
import { parseSpaceSyncPolicy } from "./policy.js";
import { syncDevicePreference } from './device.js';
import { isSyncItemTooLarge,syncError,syncItemTooLarge,SYNC_ITEM_LIMIT_BYTES } from './sync-errors.js';
import { validateSyncEndpoint } from './endpoint.js';
import { parseSyncQuota, syncResponseMessage, isSyncQuotaError } from './quota.js';
import {blobTransfer,blobReference,isBlobBudgetExhausted,runBlobBatches,type BlobChannel} from './blob-transfer.js';
import {readSyncFailures,syncItemFailures,itemFailureKey,isPermanentItemFailure,isTemporaryOwnerFailure} from './item-failures.js';
import {assertSyncDependencies,missingSyncSelections} from './selection-dependencies.js';
import {syncRegistrations,assertSyncRegistration} from './registrations.js';
import {retainConflict} from './conflict-retention.js';
import {decodeContent} from './decode-content.js';
import {cloudHistory} from './cloud-history.js';
import {parseSyncRound} from './round.js';
import {conflictPage, syncProgress} from './progress.js';
import {syncScheduler,waitForSyncContinuation} from './scheduler.js';
import {isTransportBackoff,syncTransportBackoff} from './transport-backoff.js';
import {RejectedChangeBatch,TeamPolicyDenied,syncTransport} from './transport.js';
import {parseCurrentChange} from './current-change.js';
export { resolveSyncEndpoint } from './endpoint.js';

type ChangePage = {events:SyncEvent[];more:boolean};
type WriteFollowup = {after:number;page:ChangePage;quota:SyncQuotaStatus};
type WriteReceipt = {accepted:boolean;revision:number};

const batchPrefix = '{"changes":[';
const batchSuffix = ']}';
const maxBatchBytes = 2 * 1024 * 1024;
type PreparedChange = Pick<SyncMutation,'key'|'operationId'|'base'> & {body:string; attached:boolean; valueBytes:number};

function inspectWire(replica:SyncReplicaAdapter & Partial<Pick<SqliteReplica,'inspectReceive'>>,
  wire:SyncEvent,retry:boolean,codec?:SyncContentCodec){
  try{return replica.inspectReceive?.(wire,{retry});}
  catch(error){
    // After a lost POST receipt the owner compares its frozen value with the event.
    // A codec can change that representation. The decoded receive repeats the exact comparison.
    if(codec && error && typeof error==='object' && 'code' in error
      && error.code==='storage.sync_invalid' && itemFailureKey(error)===wire.key)return undefined;
    throw error;
  }
}

export class PersonalSync {
  private running:Promise<void>|null=null;
  private continuing=false;
  private continuationStalled=false;
  private opChain:Promise<void>=Promise.resolve();
  private operationActive=false;
  private controller=new AbortController();
  private error:string|null=null;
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
  private hintLifetime?: AbortController;
  private scheduler=syncScheduler(()=>void this.run('automatic'),()=>!!this.running,()=>this.backoff.delay(),()=>this.options.authority.signal.aborted);
  private writes=0;
  private pendingWrites=0;
  private device:ReturnType<typeof syncDevicePreference>;
  private registry:ReturnType<typeof syncRegistrations>;
  readonly history:ReturnType<typeof cloudHistory>;
  constructor(private options:{subscribeChanges?(signal:AbortSignal, wake:()=>void):void;home:string;spaceId:string;endpoint:string;authority:SyncAuthority;registrations:SyncRegistration[];discover?:()=>Promise<readonly SyncRegistration[]>;inactive?:Parameters<typeof missingSyncSelections>[2];fetch?:typeof fetch}) {
    validateSyncEndpoint(options.endpoint);
    this.db(()=>{});
    this.device=syncDevicePreference(options.home,options.spaceId);
    this.device.read();
    this.registry=syncRegistrations(options.registrations,options.discover,()=>this.assert());
    this.history=cloudHistory({home:options.home,run:()=>this.run(),inspect:work=>this.exclusive(work),scope:namespace=>{
      const registration=this.selected(namespace),policyRevision=this.policy().revision,signal=this.controller.signal;
      const check=()=>{if(signal.aborted||this.policy().revision!==policyRevision)throw syncError('scope','同步状态已变化，原件已保留');assertSyncRegistration(registration,()=>this.assert());this.selected(namespace);};
      return {registration,policyRevision,channel:this.createBlobChannel(check,undefined,registration.transportSignal)};
    }});
  }
  private async exclusive<T>(work:()=>Promise<T>):Promise<T>{
    const prev=this.opChain;
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    this.opChain=prev.then(()=>gate,()=>gate);
    await prev;
    this.operationActive=true;
    try{
      return await work();
    }finally{
      this.operationActive=false;
      release();
    }
  }
  private createBlobChannel(check:()=>void,onProgress?:BlobChannel['onProgress'],ownerSignal?:AbortSignal):BlobChannel{
    const signal=AbortSignal.any([this.options.authority.signal,this.controller.signal,...(ownerSignal?[ownerSignal]:[])]);
    const requestSignal=(part:AbortSignal|undefined)=>part&&ownerSignal?AbortSignal.any([part,ownerSignal]):part??ownerSignal;
    return {
      assert:check,
      waitForContinuation:()=>waitForSyncContinuation(signal,()=>this.backoff.delay()),
      ...(onProgress?{onProgress}:{}),
      json:<T>(route:string,body?:unknown,signal?:AbortSignal)=>this.request<T>(route,body,body===undefined?'GET':'POST',check,undefined,requestSignal(signal)),
      binary:(route,body,signal,target)=>this.transport.binary(route,body===undefined?undefined:Buffer.from(body.buffer,body.byteOffset,body.byteLength),check,requestSignal(signal),target),
    };
  }
  private db<T>(run:(db:import('node:sqlite').DatabaseSync)=>T):T {
    return withSyncDatabase(this.options.home,run);
  }
  protected transferChanged() {}
  protected get syncViewRevision(){
    // An automatic round may finish while a stop is waiting to replace its controller.
    if(this.closed||this.controller.signal.aborted||this.options.authority.signal.aborted)return undefined;
    const {complete:_,...counts}=this.lastProgress??{complete:false};
    return JSON.stringify([this.error,this.policy().revision,counts,this.quota,this.lastSuccess!==null]);
  }
  wake(_reason:'focus'|'online'|'resume') {
    this.assert();
    return !this.changingDevice && !this.isRunning && this.device.read().automatic===true && this.scheduler.wake();
  }
  private trackTransfer(kind:'cycle'|'conflict',dedupeAttachments=kind==='cycle') {
    const progress={kind,done:0,total:0};
    this.transfers.add(progress);
    const attachments=new Map<string,Set<number>>();
    let freshParts=0;
    const onProgress:NonNullable<BlobChannel['onProgress']>=delta=>{
      if(dedupeAttachments&&delta.attachment){
        let seen=attachments.get(delta.attachment);
        if(!seen){
          seen=new Set();
          attachments.set(delta.attachment,seen);
          progress.total+=delta.total;
        }
        if(delta.part===undefined||seen.has(delta.part))return;
        seen.add(delta.part);
        if(delta.fresh)freshParts++;
      }else progress.total+=delta.total;
      progress.done=Math.min(progress.total,progress.done+delta.done);
      this.transferChanged();
    };
    return {onProgress,freshParts:()=>freshParts,finish:()=>{this.transfers.delete(progress);if(kind==='conflict')this.transferChanged();}};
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
  private assert(){this.options.authority.assertCurrent();if(this.closed||this.controller.signal.aborted)throw syncError('scope','同步已停止');}
  policy():SpaceSyncPolicy {
    this.assert();
    return this.db(db=>this.readPolicy(db));
  }
  private readPolicy(db:import('node:sqlite').DatabaseSync):SpaceSyncPolicy {
    const json=db.prepare('SELECT json FROM sync_policy WHERE id=1').get()?.json;
    return json?parseSpaceSyncPolicy(JSON.parse(String(json)),this.options.spaceId):{spaceId:this.options.spaceId,revision:0,selections:[]};
  }
  private cache(policy:SpaceSyncPolicy):SpaceSyncPolicy {
    this.assert();
    this.db(db=>db.prepare('INSERT INTO sync_policy VALUES (1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json WHERE json<>excluded.json').run(JSON.stringify(policy)));return policy;
  }
  async save(policy:unknown){
    this.assert();
    const parsed=parseSpaceSyncPolicy(policy,this.options.spaceId);
    // A deselection must stop the old transfer before waiting on its gate.
    // Keep the old signal aborted until it releases the gate, so a transport
    // that still delivers a receipt cannot acknowledge or apply it.
    const current=this.policy();
    const selected=new Set(parsed.selections.map(syncNamespace));
    const interrupt=(this.operationActive||this.running) && parsed.revision===current.revision
      && current.selections.some(row=>!selected.has(syncNamespace(row))) ? this.controller : null;
    interrupt?.abort();
    const result=await this.exclusive(async()=>{
      if(interrupt===this.controller&&!this.closed&&!this.changingDevice)this.controller=new AbortController();
      this.assert();
      await this.registry.refresh();
      const known=new Set(this.registry.current().map(r=>syncNamespace(r.selection)));
      const old=new Set(this.policy().selections.map(syncNamespace));
      if(parsed.selections.some(s=>!known.has(syncNamespace(s))&&!old.has(syncNamespace(s))))throw new Error('此同步格式尚未接入');
      for(const registration of this.registry.current())if(parsed.selections.some(s=>syncNamespace(s)===syncNamespace(registration.selection)))assertSyncDependencies(registration,this.registry.current(),parsed);
      return this.cache(parseSpaceSyncPolicy(await this.request('/v1/policy',parsed,'PUT'),this.options.spaceId));
    });
    if(this.device.read().automatic===true)await this.run();
    return result;
  }
  async refreshConsentPolicy(){
    await this.exclusive(async()=>{
      this.assert();
      if(this.device.read().automatic!==null)return;
      this.cache(parseSpaceSyncPolicy(await this.request('/v1/policy'),this.options.spaceId));
    });
  }
  async refreshCatalog(){await this.registry.refresh();this.assert();}
  start(){
    this.assert();
    if(this.device.read().automatic!==true || this.changingDevice)return;
    this.scheduler.start();
    if(this.options.subscribeChanges && !this.hintLifetime){
      this.hintLifetime=new AbortController();
      const signal=AbortSignal.any([this.options.authority.signal,this.hintLifetime.signal]);
      this.options.subscribeChanges(signal,()=>{if(!signal.aborted)this.scheduler.notifyChange();});
    }
  }
  notifyLocalChange(){
    try{this.assert();}catch{return;}
    this.localChangePending=true;
    this.indicatorDirty=true;
    this.scheduler.notifyChange();
  }
  close(){this.hintLifetime?.abort();this.closed=true;this.scheduler.stop();this.controller.abort();}
  async setDevice(automatic:unknown){
    this.assert();
    if(typeof automatic!=='boolean')throw syncError('invalid','请选择是否自动同步');
    if(this.changingDevice)throw syncError('busy','同步设置正在保存，请稍后重试');
    this.changingDevice=true;
    this.hintLifetime?.abort();this.hintLifetime=undefined;
    this.scheduler.stop();
    this.controller.abort();
    try{
      await this.running;
      await this.exclusive(async()=>{
        this.options.authority.assertCurrent();
        if(this.closed)throw syncError('scope','同步已停止');
        this.device.write(automatic);
        this.controller=new AbortController();
        this.error=null;
        this.continuationStalled=false;
      });
    }finally{this.changingDevice=false;}
    if(automatic)this.start();
  }
  run(mode:'manual'|'automatic'='manual'):Promise<void>{
    if(this.running)return this.running;
    this.scheduler.running();
    if(this.continuationStalled){
      this.continuationStalled=false;
      this.error=null;
    }
    const signal=AbortSignal.any([this.options.authority.signal,this.controller.signal]);
    const transfer=this.trackTransfer('cycle');
    const confirmedUploads=new Set<string>();
    const checkedConflicts=new Map<string,Set<string>>();
    this.running=(async()=>{
      let stalled=0,active=false;
      try{
        for(;;){
          const result=await this.exclusive(()=>withSyncCycleDatabase(this.options.home,signal,async()=>{
            try{return await this.cycle(transfer,confirmedUploads,checkedConflicts,mode==='manual');}
            finally{
              // Keep status discovery off the resident indicator's polling path.
              if(!signal.aborted)try{this.status();}catch{this.lastProgress=null;}
            }
          }));
          signal.throwIfAborted();
          if(!result.error)this.backoff.succeeded();
          active ||= result.active;
          if(result.active||result.progressed)this.transferChanged();
          stalled=result.progressed?0:stalled+1;
          this.error=result.error;
          if(!result.hasMoreWork){
            if(!this.error)this.lastSuccess=this.lastProgress?.inactive ? null : new Date().toISOString();
            break;
          }
          if(stalled>=2){
            this.continuationStalled=true;
            throw syncError('unavailable','Sync continuation stalled');
          }
          this.continuing=true;
          this.transferChanged();
          await waitForSyncContinuation(signal,()=>this.backoff.delay());
        }
        this.scheduler.completed(active||!!this.error);
      }catch(error){
        if(!signal.aborted){
          this.scheduler.completed(true);
          this.error=error instanceof Error?error.message:'同步失败';
        }
      }
    })().finally(()=>{
      this.continuing=false;
      transfer.finish();
      this.running=null;
      this.scheduler.resume();
    });
    return this.running;
  }
  private async cycle(transfer:ReturnType<PersonalSync['trackTransfer']>,confirmedUploads:Set<string>,checkedConflicts:Map<string,Set<string>>,refreshQuota:boolean){
    await this.registry.refresh();
    const registrations=this.registry.current();
    const locallySelected=new Set(this.policy().selections.map(syncNamespace));
    const hasPendingUploads=registrations.some(registration=>{
      if(!locallySelected.has(syncNamespace(registration.selection)))return false;
      try{return registration.withReplica(replica=>replica.counts().pending)>0;}
      catch{return true; /* An unreadable queue cannot confirm that the round is idle. */}
    });
    const startedWrites=this.writes;
    const round=await this.transport.round(refreshQuota||this.quota===null||hasPendingUploads,!hasPendingUploads);
    const summary=parseSyncRound(round.value,this.options.spaceId,round.includeQuota, !!this.options.authority.team);
    if (summary.readOnly) this.options.authority.team?.readOnly?.();
    const policy=this.cache(summary.policy),quota=summary.quota;
    if(quota)this.quota=quota;
    let quotaAtWrite=startedWrites;
    let quotaFull=quota!==null&&quota.usedBytes>=quota.limitBytes;
    let pulled=false,received=this.localChangePending;
    this.localChangePending=false;
    const errors: string[] = [];
    const budget={remaining:32};
    const startingParts=transfer.freshParts();
    let hasMoreWork=false,progressed=false;
    const selected = (rows: SyncRegistration[]) => rows.filter(r => summary.heads.has(syncNamespace(r.selection)));
    let selectedRegistrations = selected(registrations);
    let catalogChanged = false;
    const syncOne=async(registration:SyncRegistration)=>{
      const namespace=syncNamespace(registration.selection);
      const check=()=>assertSyncRegistration(registration,()=>this.assert());
      // A cached cloud confirmation can be reinserted after a record receipt. A repeated
      // namespace/operation/digest is still the same cloud work, even after owner rediscovery.
      const confirm=(operation:string,digest?:string)=>{
        const identity=JSON.stringify([namespace,operation,digest]);
        if(confirmedUploads.has(identity))return;
        confirmedUploads.add(identity);
        progressed=true;
      };
      const blobs=blobTransfer(this.options.home,{
        ...this.createBlobChannel(check,transfer.onProgress,registration.transportSignal),
        onUploadConfirmed:confirm,
      },budget);
      const failures=syncItemFailures(this.options.home,check,registration.protection);
      try {
      assertSyncDependencies(registration,this.registry.current(),policy);
      pinSyncProtection(this.options.home,namespace,check,registration.protection);
      await registration.refresh();check();
      const transientKeys=new Set<string>();
      await withSyncMutation(registration,{kind:'retry-waiting'},check,r=>r.retryWaiting?.());
      // Some partition facades expose only receive(). A confirmed attachment write can still
      // identify its exact echo without retaining bytes. Only use the shortcut with the owner
      // and policy of this batch. The next batch may have rebound the same namespace.
      const attachmentReceipts=new Map<number,{key:string;operationId:string}>();
      const incoming=async(wire:SyncEvent&{attachments?:SyncBlobReference[]},retry=false)=>{
        check();
        if (registration.downloadHold?.(wire.key)) {
          // Persist the wire event before moving the shared stream forward. No owner or blob is opened.
          failures.save(namespace, wire.key, 'download', undefined, wire, 'held');
          return;
        }
        const receipt=attachmentReceipts.get(wire.revision);
        const consume=(replica:SyncReplicaAdapter,commit:boolean)=>{
          const disposition=inspectWire(replica,wire,retry,registration.content);
          if(disposition==='ignore'||disposition==='cursor'){
            if(commit)replica.receive(wire,{retry});
            return true;
          }
          return disposition===undefined && !!receipt && receipt.operationId===wire.operationId && receipt.key===wire.key;
        };
        let consumed=registration.withReplica(r=>consume(r,!registration.withMutation));
        if(consumed&&registration.withMutation){
          consumed=await withSyncMutation(registration,{kind:'receive',event:wire,retry},check,r=>consume(r,true));
        }
        if(consumed){
          check();
          failures.acknowledge(namespace,wire);
          attachmentReceipts.delete(wire.revision);
          if(retry)blobs.release(namespace,wire.attachments??[]);
          return;
        }
        const {event,install}=await decodeContent(registration,wire,blobs.reader(namespace,registration.protection,wire.operationId));
        check();await registration.prepare(event,{retry});await registration.refresh();check();
        await install(check);check();
        await withSyncMutation(registration,{kind:'receive',event,retry},check,r=>r.receive(event,{retry}));check();failures.acknowledge(namespace,event);blobs.forget(namespace,event.operationId);blobs.release(namespace,wire.attachments??[]);received=true;
        if (registration.restoreTier === 'catalog') catalogChanged = true;
      };
      const moreDeferred = await replayDeferred(namespace,failures,async wire=>{
        await incoming(wire,true);
        progressed=true;
      },check,received,registration.downloadHold);
      hasMoreWork ||= moreDeferred;
      const preparation=summary.readOnly ? [] : await registration.prepareUploads?.()??[];check();for(const failed of preparation){transientKeys.add(failed.key);errors.push(registration.title+': '+(failed.error instanceof Error?failed.error.message:'内容导出暂不可用'));}
      let drained=false;
      let prefetched:WriteFollowup|undefined;
      let pulls=40,pushes=40,first=true,more=false;
      let singleWrites=false,uploadsPaused=false;
      const {reconcileRejectedUpload,nextConflictedUpload}=registration;
      const reconcileDenied=reconcileRejectedUpload&& (async(key:string,operationId:string)=>{
        try{
          const params=new URLSearchParams({namespace,key});
          const response=await this.request(`/v1/changes?${params}`,undefined,'GET',check,undefined,registration.transportSignal);
          const current=parseCurrentChange(response,this.options.spaceId,namespace,key);
          if(await reconcileRejectedUpload(key,operationId,current,check)){
            received=true;
            if(registration.restoreTier==='catalog')catalogChanged=true;
          }
          check();
          failures.forgetAttempt(namespace,key,operationId);
          progressed=true;
        }catch(error){
          check();
          if(isTransportBackoff(error))throw error;
          transientKeys.add(key);
          errors.push(registration.title+': '+(error instanceof Error?error.message:'暂时无法核对云端内容'));
        }
      });
      const handleUploadError=(key:string,error:unknown,operationId?:string)=>{
        check();
        if(isTransportBackoff(error))throw error;
        if(isSyncQuotaError(error)){quotaFull=true;return;}
        if(isPermanentItemFailure(error)){
          const recovery=isSyncItemTooLarge(error)&&operationId&&!failures.attempted(namespace,key,operationId)?operationId:undefined;
          if(failures.save(namespace,key,'upload',error,undefined,false,recovery))progressed=true;
          return;
        }
        if(itemFailureKey(error)!==key && !isTemporaryOwnerFailure(error))throw error;
        transientKeys.add(key);
        errors.push(registration.title+': '+(error instanceof Error?error.message:'同步资产暂时不可用'));
      };
      while(pulls>0||pushes>0){
        const after=Math.max(registration.withReplica(r=>r.cursor()),failures.cursor(namespace));
        if(first&&summary.heads.get(namespace)!<after)throw syncError('conflict','云端同步版本已回退，请先核对服务恢复状态；本机原件和队列已保留');
        const pull=pulls>0&&(!first||summary.heads.get(namespace)!>after);
        first=false;
        let result:ChangePage={events:[],more};
        if(pull){
          result=prefetched?.after===after ? prefetched.page : await this.request<ChangePage>(
            `/v1/changes?namespace=${encodeURIComponent(namespace)}&after=${after}`,undefined,'GET',check,undefined,registration.transportSignal);
        }
        prefetched=undefined;
        if(pull)pulls--;
        more=result.more;
        if(typeof result.more!=='boolean'||!Array.isArray(result.events)||result.events.length>20)throw new Error('SYNC_INVALID_BATCH');
        pulled ||= result.events.length>0;
        let previous=after;
        for(const wire of result.events as (SyncEvent&{attachments?:SyncBlobReference[]})[]){
          if(!Number.isSafeInteger(wire.revision)||wire.revision<=previous||typeof wire.key!=='string'||!wire.key||wire.key.length>500)throw new Error('SYNC_INVALID_CURSOR');
          try{
            await incoming(wire);
          }catch(error){
            check();
            if(isTransportBackoff(error)||isBlobBudgetExhausted(error))throw error;
            failures.save(namespace,wire.key,'download',error,wire,!isPermanentItemFailure(error)||isSyncQuotaError(error));
          }
          progressed=true;
          previous=wire.revision;
        }
        if(pull&&more&&!result.events.length)throw new Error('SYNC_EMPTY_PAGE');
        if(pushes===0||uploadsPaused){
          if(!more||pulls===0)break;
          continue;
        }
        await registration.refresh();check();await withSyncMutation(registration,{kind:'retry-waiting'},check,r=>r.retryWaiting?.());
        if(summary.readOnly || quota===null){
          if(more&&pulls>0)continue;
          drained=!more;
          break;
        }
        const batch:PreparedChange[]=[];
        const exclude=new Set([...failures.keys(namespace),...transientKeys]);
        let bytes=batchPrefix.length+batchSuffix.length;
        let exhausted=false,uploadPaused=false;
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
            const valueBytes=Buffer.byteLength(JSON.stringify(encoded.value)??'null');
            if(valueBytes>SYNC_ITEM_LIMIT_BYTES)throw syncItemTooLarge(valueBytes);
            const attachments=encoded.blobs.map(blobReference);
            const body=JSON.stringify({namespace,policyRevision:policy.revision,mutation:{...next,value:encoded.value},attachments});
            const size=Buffer.byteLength(body)+(batch.length?1:0);
            if(bytes+size>maxBatchBytes){
              if(batch.length)break; // next() keeps this operation frozen for the next batch.
              throw syncError('limit','同步内容超过批量提交上限');
            }
            await blobs.uploadAll(namespace,operationId,encoded.blobs);
            batch.push({key,base,operationId,body,attached:attachments.length>0,valueBytes});
            bytes+=size;
          } catch(error) {
            check();
            if(isBlobBudgetExhausted(error)){
              // Commit the already prepared prefix; resume the blocked attachment from its receipts.
              uploadPaused=true;
              hasMoreWork=true;
              break;
            }
            handleUploadError(key,error,operationId);
          }
          pushes--;
        }
        if(!batch.length){
          if(uploadPaused)break;
          if(!exhausted && pushes>0)continue;
          if(more&&pulls>0)continue;
          drained=exhausted&&!more;
          break;
        }
        const firstChange=batch[0]!;
        const grouped=batch.length>1 || Buffer.byteLength(firstChange.body)>530_000;
        const body=grouped ? batchPrefix+batch.map(item=>item.body).join(',')+batchSuffix : firstChange.body;
        const returnAfter=pulls>0 && (grouped||exhausted||pushes===0||uploadPaused) ? previous : undefined;
        const firstAttempts=batch.filter(item=>failures.recordAttempt(namespace,item.key,item.operationId));
        const beforeWrite=this.writes,overlaps=this.pendingWrites>0;
        let receipts:WriteReceipt[],followup:WriteFollowup|undefined;
        try {
          if(grouped){
            const response=await this.transport.postChanges<{receipts:WriteReceipt[];followup?:WriteFollowup}>(body,batch.length>1,check,returnAfter,registration.transportSignal);
            receipts=response.receipts;
            followup=response.followup;
          }else{
            const response=await this.transport.postChanges<WriteReceipt&{followup?:WriteFollowup}>(body,false,check,returnAfter,registration.transportSignal);
            receipts=[response];
            followup=response.followup;
          }
        } catch(error) {
          for(const item of batch)blobs.forget(namespace,item.operationId);
          // The Worker checks ITEM_TOO_LARGE before committing any batch member. Older attempts
          // remain pinned because their result may have been lost.
          if(isSyncItemTooLarge(error)||(error instanceof RejectedChangeBatch&&error.status===413&&error.responseCode==='ITEM_TOO_LARGE')){
            for(const item of firstAttempts)failures.forgetAttempt(namespace,item.key,item.operationId);
          }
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
          handleUploadError(firstChange.key,isSyncItemTooLarge(error)?syncItemTooLarge(firstChange.valueBytes):error,firstChange.operationId);
          continue;
        }
        if(!Array.isArray(receipts)||receipts.length!==batch.length||batch.some((item,i)=>{
          const receipt=receipts[i];
          return receipt?.accepted!==true||!Number.isSafeInteger(receipt.revision)||receipt.revision<=item.base;
        }))throw syncError('invalid','同步回执版本无效');
        for(const [i,item] of batch.entries()){
          const revision=receipts[i]!.revision;
          check();
          registration.withReplica(r=>r.acknowledge(item.key,item.operationId,revision));
          confirm(item.operationId);
          failures.forgetAttempt(namespace,item.key,item.operationId);
          blobs.forget(namespace,item.operationId);
          if(item.attached)attachmentReceipts.set(revision,{key:item.key,operationId:item.operationId});
        }
        if(returnAfter!==undefined && followup?.after===returnAfter){
          prefetched=followup;
          if(!overlaps && this.writes===beforeWrite+1){
            this.quota=parseSyncQuota(followup.quota);
            quotaAtWrite=this.writes;
          }
        }
        // Receipts settle frozen prefixes, but every remote event is still consumed in log order.
        uploadsPaused ||= uploadPaused;
      }
      if(!summary.readOnly&&this.options.authority.team&&reconcileDenied&&nextConflictedUpload){
        const checked=checkedConflicts.get(namespace)??new Set<string>();
        checkedConflicts.set(namespace,checked);
        while(pushes>0){
          check();
          const mutation=nextConflictedUpload([...checked,...transientKeys,...failures.keys(namespace)]);
          if(!mutation)break;
          checked.add(mutation.key);pushes--;
          try{
            const result=await this.transport.checkChangePolicy({namespace,policyRevision:policy.revision,mutation,attachments:[]},check,registration.transportSignal);
            if(result.allowed!==true)throw syncError('invalid','云端权限检查结果无效，原件已保留');
            progressed=true;
          }catch(error){
            check();
            if(isTransportBackoff(error))throw error;
            if(error instanceof TeamPolicyDenied)await reconcileDenied(mutation.key,mutation.operationId);
            else if(error instanceof RejectedChangeBatch&&error.status===409&&error.responseCode==='SYNC_CONFLICT')progressed=true;
            else errors.push(registration.title+': '+(error instanceof Error?error.message:'暂时无法核对云端权限'));
          }
          if(pushes===0)hasMoreWork=true;
        }
      }
      check();registration.withReplica(r=>r.maintain?.());check();
      hasMoreWork ||= !drained;
      if(!summary.readOnly&&quotaFull&&registration.withReplica(r=>r.counts().pending)>0)errors.push(registration.title+': '+syncResponseMessage('SYNC_QUOTA_EXCEEDED'));
      const failed=failures.deferredSummary(namespace);
      if(failed.count)errors.push(registration.title+': '+failed.count+' 项需要处理 · '+failed.reasons.join('；'));
      } catch(error) {
        this.assert(); // Revocation aborts the whole cycle; an owner format error does not block unrelated collections.
        if(isTransportBackoff(error))throw error;
        if(isBlobBudgetExhausted(error))hasMoreWork=true;
        else errors.push(registration.title+': '+(error instanceof Error?error.message:'同步失败'));
      }
    };
    const cycleAbort = new AbortController();
    this.cycleAbort = cycleAbort;
    try {
      let layers = partitionSyncLayers(selectedRegistrations);
      const runLayer = (layer: SyncRegistration[]) => runBounded(layer, 3, syncOne, () => cycleAbort.abort());
      // Project restore/recycle can change the entire set of authorized owners. Rebuild
      // the remaining layers before they touch an instance from the old catalog.
      if (layers[0]?.every(row => row.restoreTier === 'catalog')) {
        await runLayer(layers.shift()!);
        if (catalogChanged && this.options.discover) {
          await this.registry.refresh();
          selectedRegistrations = selected(this.registry.current());
          layers = partitionSyncLayers(selectedRegistrations.filter(row => row.restoreTier !== 'catalog'));
        }
      }
      const { unavailable } = missingSyncSelections(selectedRegistrations, policy, this.options.inactive);
      if (unavailable.length) errors.push(`${unavailable.length} 个已选同步集合不可用，请检查插件或格式版本`);
      for (const layer of layers) await runLayer(layer);
    } finally {
      if (this.cycleAbort === cycleAbort) {
        this.cycleAbort = null;
      }
    }
    if(!hasMoreWork&&!errors.length)for(const registration of selectedRegistrations){
      if(!registration.reconcilePurges)continue;
      const namespace=syncNamespace(registration.selection);
      const check=()=>{
        assertSyncRegistration(registration,()=>this.assert());
        if(this.selected(namespace)!==registration||this.policy().revision!==policy.revision)throw syncError('scope','同步范围已变化');
      };
      try{
        check();
        await registration.reconcilePurges(async keys=>{
          check();
          const params=new URLSearchParams({namespace,keys:JSON.stringify(keys),policyRevision:String(policy.revision)});
          const proof=await this.request<{spaceId:string;namespace:string;policyRevision:number;items:{key:string;revision:number;server_purged_at:number}[]}>('/v1/trash/heads?'+params,undefined,'GET',check,undefined,registration.transportSignal);
          check();
          if(proof.spaceId!==this.options.spaceId||proof.namespace!==namespace||proof.policyRevision!==policy.revision
            ||!Array.isArray(proof.items)||new Set(proof.items.map(i=>i.key)).size!==proof.items.length
            ||proof.items.some(i=>!keys.includes(i.key)||!Number.isSafeInteger(i.revision)||i.revision<=0
              ||!Number.isSafeInteger(i.server_purged_at)||i.server_purged_at<=0))throw syncError('invalid','云端清理凭据无效，已保留本机项目');
          return proof.items;
        },check);
      }catch(error){
        this.assert();
        if(isTransportBackoff(error))throw error;
        errors.push(registration.title+': '+(error instanceof Error?error.message:'暂时无法核对回收项目'));
      }
    }
    if(this.writes!==quotaAtWrite)this.quota=parseSyncQuota(await this.request('/v1/quota'));
    return {
      active:pulled||this.writes!==startedWrites,
      hasMoreWork,
      progressed:progressed||transfer.freshParts()>startingParts,
      error:errors.length?errors.join('\n'):null,
    };
  }

  status(){
    this.assert();
    const registrations=this.registry.current();
    const available=new Set(registrations.map(r=>syncNamespace(r.selection)));
    const {policy,selected,failures}=this.db(db=>{
      const policy=this.readPolicy(db);
      const selected=new Set(policy.selections.map(syncNamespace));
      const namespaces=[...selected].filter(namespace=>available.has(namespace));
      return {policy,selected,failures:readSyncFailures(db,namespaces)};
    });
    const {inactive, unavailable} = missingSyncSelections(registrations, policy, this.options.inactive);
    const collections = registrations.map(r => {
      const namespace = syncNamespace(r.selection);
      let waitingPlugin: string | null = null, replayPending = 0;
      const visibleFailures = (failures.get(namespace) ?? []).filter(item => {
        if (!item.held) return true;
        const hold = r.downloadHold?.(item.key);
        if (!hold) replayPending++;
        else if (hold.kind === 'inactive') waitingPlugin = hold.pluginName;
        return false;
      });
      const collection = { inactivePlugin: null as string | null, waitingPlugin, selection: r.selection, title: r.title, group: r.group ?? 'plugin', dependencies: r.dependencies ?? [] };
      return selected.has(namespace)
        ? { ...collection, ...r.withReplica(a => ({
          pending: a.counts().pending, ...(readOwnerConflictPage(a) ?? conflictPage(a.conflicts())),
        })), failures: visibleFailures, replayPending }
        : { ...collection, pending: 0, ...conflictPage([]), failures: [], replayPending: 0 };
    });
    for (const row of inactive) collections.push({
      selection: row.selection, title: row.title, group: 'plugin', dependencies: row.dependencies ?? [],
      inactivePlugin: row.pluginName, waitingPlugin: null, replayPending: 0, pending: 0, ...conflictPage([]), failures: [],
    });
    const running=this.isRunning,progress=syncProgress({policy,collections,running,error:this.error,lastSuccess:this.lastSuccess});
    this.lastProgress=progress;
    this.indicatorDirty=false;
    return {policy,device:this.device.read(),quota:this.quota,running,continuing:this.continuing,continuationStalled:this.continuationStalled,error:this.error,lastSuccess:this.lastSuccess,collections,progress,transfer:this.transferBytes,unavailable};
  }
  indicatorStatus(){
    this.assert();
    const running=this.isRunning;
    const snapshot=(this.indicatorDirty&&!running)?this.status().progress:(this.lastProgress??this.status().progress);
    const progress={...snapshot,complete:!running&&!this.error&&!!this.lastSuccess&&snapshot.selected>0
      &&!snapshot.pending&&!snapshot.conflicts&&!snapshot.waiting&&!snapshot.failures&&!snapshot.unavailable&&!snapshot.inactive};
    return {running,continuing:this.continuing,continuationStalled:this.continuationStalled,error:this.error,lastSuccess:this.lastSuccess,progress,transfer:this.transferBytes};
  }
  async retryItem(namespace:string,key:string,direction:'upload'|'download'){
    await this.exclusive(async()=>{
      this.assert();
      await this.registry.refresh();
      this.assert();
      const policy=this.policy();
      const registration=this.registry.current().find(r=>syncNamespace(r.selection)===namespace);
      if(!registration||!policy.selections.some(s=>syncNamespace(s)===namespace)||!['upload','download'].includes(direction))throw syncError('scope','此同步集合已关闭或不存在');
      assertSyncDependencies(registration,this.registry.current(),policy);
      const check=()=>assertSyncRegistration(registration,()=>this.assert()),failures=syncItemFailures(this.options.home,check,registration.protection);
      pinSyncProtection(this.options.home,namespace,check,registration.protection);
      if(direction==='download'){
        const wire=failures.event(namespace,key);if(!wire)throw syncError('invalid','待重试资产不存在');
        const attachments=(wire as SyncEvent&{attachments?:SyncBlobReference[]}).attachments??[];
        const {onProgress,finish}=this.trackTransfer('conflict',true);
        const channel=this.createBlobChannel(check,onProgress,registration.transportSignal);
        try{
          const {event,install}=await runBlobBatches(this.options.home,channel,transfer=>
            decodeContent(registration,wire,transfer.reader(namespace,registration.protection,wire.operationId)));
          check();await registration.prepare(event,{retry:true});await registration.refresh();check();
          await install(check);check();
          await withSyncMutation(registration,{kind:'receive',event,retry:true},check,r=>r.receive(event,{retry:true}));check();
          try{blobTransfer(this.options.home,channel).release(namespace,attachments);}
          catch{check();/* A cache cleanup failure does not undo committed owner data. */}
        }finally{finish();}
      }else{
        const operation=failures.recoverableUpload(namespace,key);
        if(operation&&!failures.attempted(namespace,key,operation)){
          check();
          registration.withReplica(replica=>replica.discardUnsubmitted?.(key,operation));
          check();
        }
      }
      failures.clear(namespace,key,direction);
    });
    await this.run();
  }
  async resolve(namespace:string,key:string,choice:'local'|'remote',revision?:number,state?:string){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace),policyRevision=this.policy().revision,signal=this.controller.signal;
      // An operation the person started before a stop or policy change says its original was kept, before the generic stop.
      const check=()=>{if(signal.aborted||this.policy().revision!==policyRevision)throw syncError('scope','同步状态已变化，原件已保留');assertSyncRegistration(registration,()=>this.assert());this.selected(namespace);};
      await registration.refresh();check();
      const {onProgress,finish}=this.trackTransfer('conflict');
      try{
        const channel=this.createBlobChannel(check,onProgress,registration.transportSignal);
        const inspection=await retainConflict({home:this.options.home,namespace,key,choice,revision,state,policyRevision,registration,channel});
        if(choice==='remote')await registration.content?.prepare?.(key,inspection.remote);
        check();
        await withSyncMutation(registration,{kind:'resolve',key,choice,revision:inspection.revision,state:inspection.state},check,r=>r.resolve(key,choice,inspection.revision,inspection.state));
      }finally{
        finish();
      }
    });
    await this.run();
  }
  private selected(namespace:string){this.assert();const registration=this.registry.current().find(r=>syncNamespace(r.selection)===namespace);if(!registration||!this.policy().selections.some(s=>syncNamespace(s)===namespace))throw syncError('scope','此同步集合已关闭或不存在');return registration;}
  listConflicts(namespace: string, after?: import('./progress.js').ConflictCursor) {
    return this.selected(namespace).withReplica(replica => readOwnerConflictPage(replica, after) ?? conflictPage(replica.conflicts(), after));
  }
  inspectConflict(namespace:string,key:string){const registration=this.selected(namespace),view=registration.withReplica(r=>r.inspectConflict?.(key)??null);return view?{...view,location:registration.locate?.(key)??registration.withReplica(r=>r.locate?.(key)??null)}:null;}
  recoveries(namespace:string){return this.selected(namespace).withReplica(r=>r.recoveries?.()??[]);}
  inspectRecovery(namespace:string,id:string){const registration=this.selected(namespace),view=registration.withReplica(r=>r.inspectRecovery?.(id)??null);return view?{...view,location:registration.locate?.(view.key)??registration.withReplica(r=>r.locate?.(view.key)??null)}:null;}
  async restoreRecovery(namespace:string,id:string,choice:'local'|'remote',revision:number){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace),policyRevision=this.policy().revision;
      const check=()=>{assertSyncRegistration(registration,()=>this.assert());this.selected(namespace);if(this.policy().revision!==policyRevision)throw syncError('scope','同步状态已变化，原件已保留');};
      await registration.refresh();check();
      const inspection=registration.withReplica(r=>r.inspectRecovery?.(id)??null);
      if(!inspection||inspection.revision!==revision)throw syncError('conflict','保留版本已变化，请重新查看');
      await registration.content?.prepare?.(inspection.key,choice==='local'?inspection.local:inspection.remote);check();
      await withSyncMutation(registration,{kind:'restore-recovery',id,choice,revision},check,r=>{if(!r.restoreRecovery)throw syncError('unsupported','此集合未提供版本恢复');r.restoreRecovery(id,choice,revision);});
    });
    await this.run();
  }

  async trash(before?: number) {
    const revision = this.policy().revision, signal = this.controller.signal;
    const check = () => {
      this.assert();
      if (signal.aborted || this.policy().revision !== revision) throw syncError('scope', '同步状态已变化，原件已保留');
    };
    const page = await this.request<{ items: { namespace: string; key: string; revision: number; title?: string; titleRevision?: number | null }[] }>(
      '/v1/trash' + (before === undefined ? '' : '?before=' + encodeURIComponent(String(before))), undefined, 'GET', check);
    check();
    const selected = new Set(this.policy().selections.map(syncNamespace));
    for (const item of page.items) {
      const { titleRevision } = item;
      delete item.title;
      delete item.titleRevision;
      if (!selected.has(item.namespace)) continue;
      try {
        const title = await this.history.trashTitle(item.namespace, item.key, item.revision, titleRevision);
        if (title) item.title = title;
      } catch {
        check();
      }
    }
    const available = new Map(this.registry.current().map(row => [syncNamespace(row.selection), row]));
    for (const item of page.items) {
      if (!item.title) continue;
      const registration = available.get(item.namespace);
      if (!registration) { delete item.title; continue; }
      try { registration.withReplica(owner => owner.authorizeKey?.(item.key)); }
      catch { delete item.title; }
    }
    check();
    return page;
  }
  async readQuotaObservation(){
    const observed=await this.transport.quotaObservation();
    this.assert();
    return observed===null?null:parseSyncQuota(observed);
  }
  async quotaBreakdown(){
    const [breakdown,observed]=await Promise.all([
      this.request<{usedBytes:number;currentBytes:number;trashBytes:number;historyBytes:number;reservedAttachmentBytes:number}>('/v1/quota/breakdown'),
      this.readQuotaObservation(),
    ]);
    this.assert();
    return {...breakdown,quota:observed};
  }
  async restoreTrash(namespace:string,key:string,revision:number,operationId:string){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace);
      await this.request('/v1/trash/restore',{namespace,key,revision,operationId,policyRevision:this.policy().revision},'POST',()=>assertSyncRegistration(registration,()=>this.assert()),undefined,registration.transportSignal);
    });
    await this.run();
  }
  async purgeTrash(namespace:string,key:string,revision:number,confirm:boolean){
    await this.exclusive(async()=>{
      const registration=this.selected(namespace);
      await this.request('/v1/trash/purge',{namespace,key,revision,confirm},'POST',()=>assertSyncRegistration(registration,()=>this.assert()),undefined,registration.transportSignal);
    });
    await this.run();
  }
}

async function replayDeferred(namespace:string,failures:ReturnType<typeof syncItemFailures>,receive:(event:SyncEvent)=>Promise<void>,assert:()=>void,dependencyChanged:boolean,hold?:SyncRegistration['downloadHold']){
  const page = failures.deferred(namespace,dependencyChanged,hold);
  for(const wire of page.events){
    assert();try{await receive(wire);}catch(error){assert();if(isTransportBackoff(error)||isBlobBudgetExhausted(error))throw error;failures.save(namespace,wire.key,'download',error,wire,!isPermanentItemFailure(error)||isSyncQuotaError(error));}
  }
  return page.more;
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
