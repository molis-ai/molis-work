import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import {syncError} from './sync-errors.js';
import {withSyncDatabase} from './database.js';
import type {SyncReplicaAdapter} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { readReplicaConflictPage, replicaConflictPage, visibleConflicts, type ReplicaConflictCursor, type ReplicaConflictPage } from '@molis-ai/molis-work-sync-journal';

const readPartitionedConflictPage = new WeakMap<SyncReplicaAdapter, (after?: ReplicaConflictCursor) => ReplicaConflictPage | undefined>();

export function readOwnerConflictPage(replica: SyncReplicaAdapter, after?: ReplicaConflictCursor): ReplicaConflictPage {
  return readPartitionedConflictPage.get(replica)?.(after) ?? readReplicaConflictPage(replica, after) ?? replicaConflictPage(visibleConflicts(replica), after);
}

/** Business data and its receipt commit in the partition first. A crash before the shared
 * cursor commits safely replays that receipt; never advance the cursor before owner data. */
export function partitionedReplica(options:{home:string;namespace:string;authorize():void;partitions():string[];projectPartitions?():string[];projectAbsent?(projectId:string):boolean;partition(key:string):string;projectPartition?(projectId:string):string;withPartition<T>(id:string,run:(adapter:SyncReplicaAdapter)=>T,passive?:boolean):T;singlePartitionConflictPages?:boolean}):SyncReplicaAdapter {
  const db=<T>(run:(db:import('node:sqlite').DatabaseSync)=>T):T=>{
    options.authorize();return withSyncDatabase(options.home,run);
  };
  const cursor=()=>db(d=>Number(d.prepare('SELECT cursor FROM sync_partition_cursors WHERE namespace=?').get(options.namespace)?.cursor??0));
  const adapter: SyncReplicaAdapter = {
    cursor,
    maintain(){for(const id of options.partitions()){options.authorize();options.withPartition(id,p=>p.maintain?.());options.authorize();}},
    locate(key){options.authorize();return options.withPartition(options.partition(key),p=>p.locate?.(key)??null,true);},
    hasProjectChanges(projectId){
      options.authorize();
      if(!options.projectPartition)throw syncError('unsupported','sync.partition_check_unsupported');
      const id=options.projectPartition(projectId);
      if(options.projectAbsent?.(projectId)===true){options.authorize();return false;}
      if(!(options.projectPartitions?.()??options.partitions()).includes(id))throw syncError('unavailable','sync.partition_unavailable');
      const counts=options.withPartition(id,p=>p.counts(),true);options.authorize();
      return counts.pending>0||counts.conflicts>0;
    },
    acknowledge(key,operationId,revision){options.authorize();options.withPartition(options.partition(key),p=>p.acknowledge(key,operationId,revision));},
    next(filter){for(const id of options.partitions()){options.authorize();const value=options.withPartition(id,p=>p.next(filter));if(value)return value;}return null;},
    receive(event,filter){
      options.authorize();if(event.revision<=cursor()&&!filter?.retry)return;
      options.withPartition(options.partition(event.key),p=>p.receive(event,filter));
      db(d=>d.prepare('INSERT INTO sync_partition_cursors VALUES (?,?) ON CONFLICT(namespace) DO UPDATE SET cursor=MAX(cursor,excluded.cursor)').run(options.namespace,event.revision));
    },
    counts(){return options.partitions().reduce((sum,id)=>{options.authorize();const c=options.withPartition(id,p=>p.counts(),true);return {pending:sum.pending+c.pending,conflicts:sum.conflicts+c.conflicts};},{pending:0,conflicts:0});},
    conflicts(){return options.partitions().flatMap(id=>{options.authorize();return options.withPartition(id,p=>p.conflicts());});},
    retryWaiting(){for(const id of options.partitions()){options.authorize();options.withPartition(id,p=>p.retryWaiting?.());}},
    uploadMark(key){options.authorize();return options.withPartition(options.partition(key),p=>p.uploadMark?.(key)??0);},
    renewUpload(key,mark){options.authorize();return options.withPartition(options.partition(key),p=>p.renewUpload?.(key,mark)??false);},
    resolve(key,choice,revision,state){options.authorize();options.withPartition(options.partition(key),p=>p.resolve(key,choice,revision,state));},
    inspectConflict(key){options.authorize();return options.withPartition(options.partition(key),p=>p.inspectConflict?.(key)??null);},
    recoveries(){return options.partitions().flatMap(id=>{options.authorize();return options.withPartition(id,p=>(p.recoveries?.()??[]).map(row=>({...row,id:JSON.stringify([id,row.id])})));});},
    inspectRecovery(id){options.authorize();const [partition,local]=recoveryId(id);return options.withPartition(partition,p=>{const row=p.inspectRecovery?.(local);return row?{...row,id}:null;});},
    restoreRecovery(id,choice,revision){options.authorize();const [partition,local]=recoveryId(id);options.withPartition(partition,p=>{if(!p.restoreRecovery)throw new ActionError('sync.restore_unsupported', 'Replica does not support version recovery', { kind: 'internal', text_key: 'workbench.sync-error.restore-unsupported' });p.restoreRecovery(local,choice,revision);});},
  };
  if (options.singlePartitionConflictPages) readPartitionedConflictPage.set(adapter, after => {
    options.authorize();
    const partitions = options.partitions();
    if (partitions.length !== 1) return undefined;
    const result = options.withPartition(partitions[0]!, replica => readReplicaConflictPage(replica, after));
    options.authorize();
    return result;
  });
  return adapter;
}
function recoveryId(id:string):[string,string]{const value:unknown=JSON.parse(id);if(!Array.isArray(value)||value.length!==2||value.some(part=>typeof part!=='string'||!part||part.length>500))throw new ActionError('sync.recovery_id_invalid', 'Invalid partitioned recovery ID', { kind: 'internal', text_key: 'common.error.internal' });return value as [string,string];}
