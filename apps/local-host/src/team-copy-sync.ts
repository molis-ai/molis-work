import type { SyncRegistration, SyncSelection } from '@molis-ai/molis-work-module-sync-replication';
import { artifactProjectCopyOwnerId, deliverSyncedArtifactOriginal } from '@molis-ai/molis-work-module-artifacts';
import { createSyncConflictState } from '@molis-ai/molis-work-plugin-sdk';
import { createSqliteReplica, namespacedReplicaDatabase } from '@molis-ai/molis-work-storage';
import { existingPartitionPluginHost, readPartitionReachSync } from './partition-plugin-host.js';
import { projectCopyContent } from './personal-copy-content.js';
import { builtinPluginByManifestId } from './plugin-registry.js';
import { teamProjectSyncMap } from './project-sync-catalog.js';
import type { SyncCatalogReader } from './personal-runtime-sync-authority.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import { header, parts, putCopyItem, refused, sha, withCopyStage, type CopyPacket } from './team-copy-stage.js';

export function teamCopyRegistrations(home:string,space:string,check:()=>void,withCatalog:LocalWebCatalogRunner,
  catalog:SyncCatalogReader|undefined, catalogSelection:SyncSelection):SyncRegistration[] {
  const identity=(id:string)=>({plugin_id:'system.team-project-copy',publisher_id:'molis',publisher_signature:'official-team-project-copy-binding',collection_id:id,schema_version:1});
  const visible=(id:string)=>{check();const row=catalog?.(teamProjectSyncMap).get(id);return !!row&&!row.recycled;};
  const stage=<T>(run:Parameters<typeof withCopyStage<T>>[3])=>withCopyStage(home,space,check,run);
  const projectFrom=(key:string,journal:string)=>{
    const xs:unknown=JSON.parse(key);
    if(!Array.isArray(xs)||typeof xs[0]!=='string'||xs[0]==='personal'||xs.length!==(journal===header?1:2)
      ||journal===parts&&!/^[0-9a-f]{64}$/.test(xs[1]))throw refused();
    return xs[0];
  };
  const ready=(packet:CopyPacket)=>{
    if(!visible(packet.project)||packet.space!==space)return false;
    const member=readPartitionReachSync(home,packet.project,'copy-target');
    return packet.entries.every(entry=>{
      if(entry.owner===artifactProjectCopyOwnerId)return true;
      const plugin=builtinPluginByManifestId(entry.owner),record=existingPartitionPluginHost(home)?.copyOwner(entry.owner)?.record();
      if(!plugin || plugin.project_plugin_id!==entry.plugin || plugin.manifest.publisher.publisher_id!==entry.publisher
        ||plugin.manifest.publisher.signature!==entry.signature)throw refused();
      return member?.has(entry.plugin) && !!record && ['installed','running','stopped'].includes(record.state) && record.grants.includes('storage:private');
    });
  };
  const chunk=(id:string,digest:string)=>stage(db=>db.prepare('SELECT value FROM team_copy_items WHERE journal=? AND key=?').get(parts,JSON.stringify([id,digest]))?.value);
  async function hydrate(){
    if(!catalog)return;
    const rows=stage(db=>db.prepare('SELECT key,value FROM team_copy_items WHERE journal=? AND restored=0').all(header));
    for(const row of rows){
      const packet:CopyPacket=JSON.parse(String(row.value));
      if(!ready(packet))continue;
      const complete=stage(db=>packet.originals.every(ref=>ref.chunks.every(id=>
        db.prepare('SELECT 1 FROM team_copy_items WHERE journal=? AND key=?').get(parts,JSON.stringify([packet.project,id])))));
      if(!complete)continue;
      const authorize=()=>{check();if(!visible(packet.project))throw refused();};
      const target=projectCopyContent({sourceHome:home,targetHome:home,targetSpaceId:space,sourceWithCatalog:withCatalog,targetCatalog:catalog,restoreTeamCopy:true});
      const ports=new Map<string,NonNullable<ReturnType<NonNullable<typeof target.extraTarget>>>>();
      try {
        for(const {owner} of packet.entries){
          if(ports.has(owner))continue;
          const port=target.extraTarget!(owner,authorize,packet.project);
          if(!port)throw refused();
          ports.set(owner,port);
        }
        const checkOwners=()=>{authorize();for(const port of ports.values())port.authorize?.();};
        for(const ref of packet.originals){
          async function* bytes(){
            for(const id of ref.chunks){
              checkOwners();
              const data=Buffer.from(JSON.parse(String(chunk(packet.project,id))).data,'hex');
              if(sha(data)!==id)throw refused();
              yield data;
            }
          }
          await deliverSyncedArtifactOriginal(home,packet.project,ref,bytes(),checkOwners);
        }
        for(const entry of packet.entries){
          const port=ports.get(entry.owner)!;
          if(entry.owner!==artifactProjectCopyOwnerId)await port.owner.prepare?.(entry.asset);
          checkOwners();
          port.owner.apply(entry.asset);
        }
        checkOwners();
        stage(db=>db.prepare('UPDATE team_copy_items SET restored=1 WHERE journal=? AND key=?').run(header,row.key!));
      } finally { for(const port of ports.values())port.close(); }
    }
  }
  let restoring:Promise<void>|undefined;
  return [header,parts].map((journal):SyncRegistration=>({
    selection:identity(journal),title:journal===header?'团队项目待启用内容':'团队项目复制原件',group:'platform',
    dependencies:[journal===header?catalogSelection:identity(header)],
    async refresh(){check();},
    async prepare(event){if(!visible(projectFrom(event.key,journal)))throw refused();},
    withReplica(run){return stage(db=>run(createSqliteReplica(namespacedReplicaDatabase(db,journal),{
      authorize:check, conflictState:createSyncConflictState,wholeJournalConflictPages:true,
      belongsToProject:(key,id)=>projectFrom(key,journal)===id,canUpload:key=>visible(projectFrom(key,journal)),
      read(key){const row=db.prepare('SELECT value FROM team_copy_items WHERE journal=? AND key=?').get(journal,key);return row?JSON.parse(String(row.value)):null;},
      apply(key,value){
        const id=projectFrom(key,journal);
        if(!visible(id)||!value||typeof value!=='object'||!('space' in value)||value.space!==space||!('project' in value)||value.project!==id)throw refused();
        putCopyItem(db,journal,key,value,false);
      },
    })));},
    async withMutation(_scope,commit){
      const result=commit();
      restoring??=hydrate().finally(()=>{restoring=undefined;});
      await restoring;
      check();
      return result;
    },
  }));
}
