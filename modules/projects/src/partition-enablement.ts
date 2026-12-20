import { randomUUID } from 'node:crypto';
import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { isPluginUuid } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { splitFields } from '@molis-ai/molis-work-plugin-sdk';
import { readReplicaExtras, writeReplicaExtras, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import type { PartitionEnablementEntry } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import type { ProjectsSqliteDatabase } from './sqlite.js';

/**
 * The partition enablement list (V4, S-sync-enablement-own-choice): the person's own choice of which plugins are on in each partition,
 * personal space included, synced as its own kind. Only a record of this kind, from the person's own account space, turns a plugin on
 * or off on another device; business data never does. A plugin not installed here keeps its record and takes effect once installed.
 */
const errors=defineErrorCodes('catalog',{sync_enablement_invalid:'invalid',sync_enablement_scope:'forbidden',sync_enablement_waiting:'unavailable'});
export interface PortablePartitionEnablement { format:1; spaceId:string; entry:PartitionEnablementEntry }
export interface PartitionEnablementOptions {
  spaceId:string;
  authorize():void;
  /** The person this device acts for; recorded as who enabled a plugin a synced record turned on. */
  actorId:string;
  extrasDb?:ReplicaDatabase;
}
interface PartitionEnablementExtras { readonly top?: Record<string, unknown>; readonly entry?: Record<string, unknown> }
const nonEmpty = (v: Record<string, unknown>): Record<string, unknown> | undefined => Object.keys(v).length > 0 ? v : undefined;
const date=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/u.test(v);

export const partitionEnablementKey=(partitionId:string,pluginId:string)=>JSON.stringify([partitionId,pluginId]);

/** `[partition_id, plugin_uuid]`, exactly as `partitionEnablementKey` writes it; anything else is refused. */
export function parsePartitionEnablementKey(key:string,options:Pick<PartitionEnablementOptions,'authorize'>):{partition_id:string;plugin_uuid:string} {
  options.authorize();let parsed:unknown;
  try{parsed=JSON.parse(key);}catch{throw errors.sync_enablement_scope('Invalid partition enablement key', { key: 'common.error.forbidden' });}
  if(!Array.isArray(parsed)||parsed.length!==2||!id(parsed[0])||!isPluginUuid(parsed[1])||partitionEnablementKey(parsed[0],parsed[1])!==key)
    throw errors.sync_enablement_scope('Invalid partition enablement key', { key: 'common.error.forbidden' });
  return {partition_id:parsed[0],plugin_uuid:parsed[1]};
}

function splitPortablePartitionEnablement(key:string,value:unknown,options:PartitionEnablementOptions):{value:PortablePartitionEnablement;extras:PartitionEnablementExtras|undefined} {
  const {partition_id,plugin_uuid}=parsePartitionEnablementKey(key,options);
  const invalidRecord=()=>errors.sync_enablement_invalid('Invalid partition enablement record', { key: 'common.error.invalid' });
  const topKeys=['format','spaceId','entry'] as const;
  const top=splitFields(value,topKeys,()=>{throw invalidRecord();});
  if(topKeys.some(k=>!Object.hasOwn(top.fields,k))||top.fields.format!==1||top.fields.spaceId!==options.spaceId)throw invalidRecord();
  const entryKeys=['partition_id','plugin_uuid','enabled','changed_at'] as const;
  const entry=splitFields(top.fields.entry,entryKeys,()=>{throw invalidRecord();});
  if(entryKeys.some(k=>!Object.hasOwn(entry.fields,k))||entry.fields.partition_id!==partition_id
    ||entry.fields.plugin_uuid!==plugin_uuid||typeof entry.fields.enabled!=='boolean'||!date(entry.fields.changed_at))throw invalidRecord();
  const topRest=nonEmpty(top.rest),entryRest=nonEmpty(entry.rest);
  const extras:PartitionEnablementExtras|undefined=topRest||entryRest?{...(topRest?{top:topRest}:{}),...(entryRest?{entry:entryRest}:{})}:undefined;
  return {value:{format:1,spaceId:options.spaceId,entry:{partition_id,plugin_uuid,enabled:entry.fields.enabled,changed_at:entry.fields.changed_at}},extras};
}

/** Pure: never creates a partition, installs a package or grants anything. */
export function validatePortablePartitionEnablement(key:string,value:unknown,options:PartitionEnablementOptions):PortablePartitionEnablement {
  return splitPortablePartitionEnablement(key,value,options).value;
}

/**
 * Whether the partition a record names is here; a record for one not here yet waits (the catalog creates partitions, never this kind).
 * One recycled here still takes it: it runs nothing until restored, and then the person's latest choice is already in place.
 */
export function assertPartitionEnablementReady(db:ProjectsSqliteDatabase,partitionId:string):void {
  if (!db.prepare('SELECT 1 FROM projects WHERE project_id=?').get(partitionId)) {
    throw errors.sync_enablement_waiting('Partition enablement is waiting for the project catalog', { key: 'workbench.sync-error.enablement-waiting' }, { sync_waiting: true });
  }
}

export function recordPartitionEnablement(db:ProjectsSqliteDatabase,partitionId:string,pluginId:string,enabled:boolean,at:string):void {
  db.prepare(`INSERT INTO partition_enablement (partition_id, plugin_id, enabled, changed_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (partition_id, plugin_id) DO UPDATE SET enabled = excluded.enabled, changed_at = excluded.changed_at WHERE enabled <> excluded.enabled`)
    .run(partitionId,pluginId,enabled?1:0,at);
}

/** Team catalog wire projection of the existing V4 choices. Local pause flags stay in partition_plugins. */
export function teamPartitionMembers(db:ProjectsSqliteDatabase,partitionId:string):string[] {
  return (db.prepare('SELECT plugin_id FROM partition_enablement WHERE partition_id=? AND enabled=1 ORDER BY plugin_id').all(partitionId) as {plugin_id:string}[])
    .map(row=>row.plugin_id);
}

/** Called inside the catalog receive transaction with a previously validated and authorized team DTO. */
export function applyTeamPartitionMembers(db:ProjectsSqliteDatabase,partitionId:string,plugins:readonly string[],at:string,authorize:()=>void):void {
  authorize();
  const desired=new Set(plugins);
  const previous=(db.prepare('SELECT plugin_id FROM partition_plugins WHERE partition_id=?').all(partitionId) as {plugin_id:string}[]).map(row=>row.plugin_id);
  const known=new Set([...previous,...teamPartitionMembers(db,partitionId)]);
  const remove=db.prepare('DELETE FROM partition_plugins WHERE partition_id=? AND plugin_id=?');
  const add=db.prepare('INSERT INTO partition_plugins (partition_id,plugin_id,enabled_at,enabled_by) VALUES (?,?,?,?) ON CONFLICT DO NOTHING');
  const event=db.prepare('INSERT INTO project_events (event_id,project_id,type,actor_id,payload_json,created_at) VALUES (?,?,?,?,?,?)');
  for(const pluginId of new Set([...known,...desired])){
    const enabled=desired.has(pluginId);
    recordPartitionEnablement(db,partitionId,pluginId,enabled,at);
    const changed=enabled?add.run(partitionId,pluginId,at,'team-sync').changes:remove.run(partitionId,pluginId).changes;
    if(Number(changed)>0){
      event.run('project-event-'+randomUUID(),partitionId,enabled?'project.plugin_added':'project.plugin_removed','team-sync',JSON.stringify({plugin_id:pluginId}),at);
    }
  }
  authorize();
}

/** Live here: neither a staged copy not yet published nor recycled. Only then does the catalog send it, so only then its records go up. */
function partitionLive(db:ProjectsSqliteDatabase,partitionId:string):boolean {
  return Boolean(db.prepare("SELECT 1 FROM projects p WHERE p.project_id=? AND NOT EXISTS(SELECT 1 FROM project_recycle r WHERE r.project_id=p.project_id AND r.recycled=1)").get(partitionId));
}

/** Projects owns the enablement projection; Storage supplies only its ordinary journal and transaction. */
export function partitionEnablementOwner(db:ProjectsSqliteDatabase,options:PartitionEnablementOptions){
  options.authorize();
  for(const sql of ['SELECT partition_id,plugin_id,enabled,changed_at FROM partition_enablement LIMIT 0','SELECT partition_id,plugin_id,disabled_at FROM partition_plugins LIMIT 0'])db.prepare(sql).all();
  return {authorize:options.authorize,
    belongsToProject(key:string,projectId:string){return parsePartitionEnablementKey(key,options).partition_id===projectId;},
    // A staged or recycled partition's records stay pending here and go up once it is live, after the catalog record that makes it elsewhere.
    canUpload(key:string){return partitionLive(db,parsePartitionEnablementKey(key,options).partition_id);},
    read(key:string):PortablePartitionEnablement|null {
      const {partition_id,plugin_uuid}=parsePartitionEnablementKey(key,options);
      const row=db.prepare('SELECT enabled,changed_at FROM partition_enablement WHERE partition_id=? AND plugin_id=?').get(partition_id,plugin_uuid) as {enabled:number;changed_at:string}|undefined;
      if(!row)return null;
      const base=validatePortablePartitionEnablement(key,{format:1,spaceId:options.spaceId,entry:{partition_id,plugin_uuid,enabled:row.enabled===1,changed_at:row.changed_at}},options);
      const extras=options.extrasDb?readReplicaExtras(options.extrasDb,key) as PartitionEnablementExtras|undefined:undefined;
      return extras?{...extras.top,...base,entry:{...extras.entry,...base.entry}}:base;
    },
    apply(key:string,value:unknown){
      const {partition_id,plugin_uuid}=parsePartitionEnablementKey(key,options);
      // A record goes only with its partition (the server's purge of a partition's keys, or the partition's own deletion here).
      if(value===null){
        db.prepare('DELETE FROM partition_enablement WHERE partition_id=? AND plugin_id=?').run(partition_id,plugin_uuid);
        if(options.extrasDb)writeReplicaExtras(options.extrasDb,key,undefined);return;
      }
      const {value:{entry},extras}=splitPortablePartitionEnablement(key,value,options);
      assertPartitionEnablementReady(db, partition_id);
      options.authorize();
      db.prepare(`INSERT INTO partition_enablement (partition_id, plugin_id, enabled, changed_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (partition_id, plugin_id) DO UPDATE SET enabled = excluded.enabled, changed_at = excluded.changed_at`).run(partition_id,plugin_uuid,entry.enabled?1:0,entry.changed_at);
      if(entry.enabled){
        // A package not installed here is a member that starts nothing until it is installed (V4: 「需要安装」, then it takes effect).
        db.prepare('INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(partition_id,plugin_uuid,entry.changed_at,options.actorId);
        db.prepare('UPDATE partition_plugins SET disabled_at = NULL, disabled_by = NULL WHERE partition_id = ? AND plugin_id = ?').run(partition_id,plugin_uuid);
      }else{
        // Off elsewhere is 「停用」 here: reversible, and the plugin's data in this partition stays where it is.
        // Home-scoped packages run in every partition without an explicit `partition_plugins` row until switched off,
        // so upsert the disabled row rather than updating only pre-existing rows.
        db.prepare(`INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by, disabled_at, disabled_by)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (partition_id, plugin_id) DO UPDATE SET disabled_at = excluded.disabled_at, disabled_by = excluded.disabled_by
          WHERE partition_plugins.disabled_at IS NULL`).run(partition_id,plugin_uuid,entry.changed_at,options.actorId,entry.changed_at,options.actorId);
      }
      if(options.extrasDb)writeReplicaExtras(options.extrasDb,key,extras as Record<string,unknown>|undefined);
    },
  };
}

/** Trusted SQL only; no payload enters trigger SQL. The mark shares the enable/disable statement's transaction. */
export function installPartitionEnablementJournal(db:ProjectsSqliteDatabase,mark:(key:string)=>string){
  for(const event of ['INSERT','UPDATE'])
    db.exec(`CREATE TRIGGER partition_enablement_sync_${event.toLowerCase()} AFTER ${event} ON partition_enablement BEGIN ${mark('json_array(NEW.partition_id,NEW.plugin_id)')} END;`);
}
