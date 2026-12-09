import { artifactCopyEntry } from './team-copy-stage.js';
import { cleanTeamCopyValue } from './team-project-copy.js';
import { databaseStamp } from './sync-status-revision.js';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { AggregateCopyContext } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { ProjectCopyAsset, ProjectCopyOwner } from '@molis-ai/molis-work-contracts/services/placement';
import { artifactProjectCopyOwnerId, createArtifactProjectCopyOwner, createArtifactReplication } from '@molis-ai/molis-work-module-artifacts';
import { PROJECT_GUIDANCE_COPY_OWNER, partitionDatabasePath, projectGuidanceCopy } from '@molis-ai/molis-work-module-projects';
import { t as uiText } from '@molis-ai/molis-work-plugin-sdk/ui';
import type { ProjectCopySource } from '@molis-ai/molis-work-service-placement';
import { PROJECT_APPROVAL_RULE_COPY_OWNER, projectApprovalRuleCopy } from '@molis-ai/molis-work-service-permissions';
import { assertSqliteLibraryReady, LocalSqliteStorage, readDatabaseSpace, readStorageSpace, type ReplicaInputValue, type ReplicaOutputValue } from '@molis-ai/molis-work-storage';
import { openPartitionProjectCopyOwner } from './partition-project-copy.js';
import { existingPartitionPluginHost, readPartitionReachSync } from './partition-plugin-host.js';
import { declarePartitionPlugins } from './project-plugins.js';
import { reachEntry, pluginReachable } from './project-action-availability.js';
import type { LocalProjectsCopyContext } from './personal-project-copy.js';
import type { SyncCatalogReader } from './personal-runtime-sync-authority.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';

const denied=()=>new ActionError('actions.forbidden','项目、账号或复制内容的所有者已变化');
const noWrite=()=>{throw denied();};
type CopyPort={owner:ProjectCopyOwner;authorize():void;close():void};
const platformOwners = [
  { id: PROJECT_GUIDANCE_COPY_OWNER, type: 'guidance', titleKey: 'workbench.settings-directory.project-guidance', bind: projectGuidanceCopy },
  { id: PROJECT_APPROVAL_RULE_COPY_OWNER, type: 'rule', titleKey: 'workbench.authorization.project-rules', bind: projectApprovalRuleCopy },
] as const;
const artifactStoreOptions=(file:LocalSqliteStorage)=>({appendEvent:file.appendEvent.bind(file),eventCursor:file.eventCursor.bind(file)});

function combineSourcePorts(ports:ReadonlyMap<string,CopyPort>):ProjectCopyOwner{
  const kinds=[...new Set([...ports.values()].flatMap(({owner})=>owner.kinds))];
  const issued=new Map<string,ProjectCopyOwner>();
  const remember=(owner:ProjectCopyOwner,asset:ProjectCopyAsset)=>{
    if(issued.has(asset.key)&&issued.get(asset.key)!==owner)throw denied();
    issued.set(asset.key,owner);return asset;
  };
  const issuedBy=(asset:ProjectCopyAsset)=>{const owner=issued.get(asset.key);if(!owner)throw denied();return owner;};
  return {kinds,
    snapshot(id){const owner=ports.get(id)?.owner;return owner?.snapshot(id).map(asset=>remember(owner,asset))??[];},
    read(reference){const owner=reference.projectId&&ports.get(reference.projectId)?.owner;if(!owner)return null;
      const asset=owner.read(reference);return asset?remember(owner,asset):null;},
    references:asset=>issuedBy(asset).references(asset),
    attachments:asset=>issuedBy(asset).attachments?.(asset)??[],
    fork:(asset,identity)=>issuedBy(asset).fork(asset,identity),
    apply:noWrite,
  };
}

/** Production copy composition. A request can see only selected local roots and its freshly reserved personal targets. */
export function projectCopyContent(input:{sourceHome:string;targetHome:string;targetSpaceId:string;personalSourceSpaceId?:string;restoreTeamCopy?:boolean;sourceWithCatalog:LocalWebCatalogRunner;targetCatalog:SyncCatalogReader}):Pick<LocalProjectsCopyContext,'extraSources'|'extraTarget'|'missingOwners'>{
  const {targetSpaceId,sourceWithCatalog,targetCatalog}=input;
  const sourceHome=realpathSync(input.sourceHome),targetHome=realpathSync(input.targetHome);
  let sourceTitles=new Map<string,string>();
  const targetReferences = new Map<string,NonNullable<ReturnType<typeof openPartitionProjectCopyOwner>>>();
  const targetKey=(projectId:string,ownerId:string)=>JSON.stringify([projectId,ownerId]);
  // This memo lives for a single copy request. Recheck the committed DB and WAL identity
  // at every authority boundary, including after materializing an attachment.
  const reachCache=new Map<string,{stamp:string;value:ReturnType<typeof readPartitionReachSync>}>();
  const reach=(home:string,id:string,scope:'copy-source'|'copy-target')=>{
    const key=JSON.stringify([home,id,scope]),file=join(home,'projects','catalog.db');
    const stamp=JSON.stringify(databaseStamp(file)),previous=reachCache.get(key);
    if(previous?.stamp===stamp)return previous.value;
    const value=readPartitionReachSync(home,id,scope);
    if(stamp===JSON.stringify(databaseStamp(file)))reachCache.set(key,{stamp,value});
    return value;
  };
  const sourceProject=(id:string)=>{
    const title=sourceTitles.get(id);
    if(title===undefined||!reach(sourceHome,id,'copy-source'))throw denied();
    return {title};
  };
  const targetProject=(id:string)=>targetCatalog(catalog=>{
    if(catalog.recycle.isStagedCopy(id))return {title:catalog.recycle.inspect(id).display_name};
    if(catalog.recycle.isRecycled(id))throw denied();
    return {title:catalog.getProject(id).display_name};
  });
  const database=(home:string,spaceId:string,direction:'source'|'target',projectId:string,check:()=>void)=>{
    check();
    const path=partitionDatabasePath(home,projectId);
    assertSqliteLibraryReady(path);
    const file=new LocalSqliteStorage(path,{fileMustExist:true,readonly:direction==='source',journalMode:'preserve'});
    try{
      if(readDatabaseSpace(file.db)?.spaceId!==spaceId)throw denied();
      check();return file;
    }catch(error){file.close();throw error;}
  };
  const platformPort = (binding: typeof platformOwners[number], home: string, spaceId: string,
    projectId: string, direction: 'source' | 'target', check: () => void): CopyPort => {
    let open = true;
    const authorize = () => {
      if (!open) throw denied();
      check();
      (direction === 'source' ? sourceProject : targetProject)(projectId);
    };
    const file = database(home, spaceId, direction, projectId, authorize);
    const db = { exec: (sql: string) => file.db.exec(sql),
      prepare: (sql: string) => file.db.prepare<ReplicaInputValue[], Record<string, ReplicaOutputValue>>(sql) };
    const contents = binding.bind(db, projectId, spaceId, authorize);
    const kind = binding.id + ':' + binding.type;
    const key = JSON.stringify([projectId, kind, projectId]);
    const asset = () => {
      const value = contents.read();
      authorize();
      return value === null ? null : { key, value };
    };
    const validate = (candidate: ProjectCopyAsset) => {
      authorize();
      if (candidate.key !== key) throw denied();
    };
    return {
      authorize,
      close() { if (open) { open = false; file.close(); } },
      owner: {
        kinds: [kind],
        snapshot(id) {
          if (id !== projectId) throw denied();
          const original = asset();
          return original === null ? [] : [original];
        },
        read(reference) {
          authorize();
          if (reference.kind !== kind || reference.projectId !== projectId || reference.id !== projectId) return null;
          return asset();
        },
        references(candidate) { validate(candidate); return []; },
        fork(candidate, identity) {
          validate(candidate);
          if (direction !== 'source') throw denied();
          const value = contents.fork(candidate.value, identity);
          authorize();
          return { key: JSON.stringify([identity.targetProjectId, kind, identity.targetProjectId]), value };
        },
        apply(candidate) {
          validate(candidate);
          if (direction !== 'target') throw denied();
          contents.apply(candidate.value);
        },
      },
    };
  };
  const artifactScope=(home:string,spaceId:string,direction:'source'|'target',check:()=>void,onlyProject?:string)=>({
    home,spaceId,sourceHome,direction,authorize:check,
    ...(input.personalSourceSpaceId || input.restoreTeamCopy ? {teamFilter:cleanTeamCopyValue} : {}),
    authorizeSource(id:string){check();if(input.restoreTeamCopy){if(id!==onlyProject)throw denied();targetProject(id);}else sourceProject(id);},
    withDatabase<T>(id:string,run:(db:LocalSqliteStorage['db'],options:ReturnType<typeof artifactStoreOptions>)=>T):T{
      if(onlyProject!==undefined&&id!==onlyProject)throw denied();
      (direction==='source'?sourceProject:targetProject)(id);
      const file=database(home,spaceId,direction,id,check);
      try{const result=run(file.db,artifactStoreOptions(file));check();return result;}finally{file.close();}
    },
  });
  const context=(home:string,spaceId:string,direction:'source'|'target',id:string,plugin:string,check:()=>void):AggregateCopyContext=>{
    const member=()=>{
      check();
      const catalog=reach(home,id,direction==='target'?'copy-target':'copy-source');
      const entry=reachEntry(plugin);
      if(!catalog||!entry||!pluginReachable(entry,catalog))throw denied();
    };
    const project=(projectId:string)=>{
      if(projectId!==id)throw denied();
      member();return (direction==='source'?sourceProject:targetProject)(id);
    };
    const hasArtifact=(projectId:string,asset:string,version:number)=>{
      project(projectId);
      const file=database(home,spaceId,'source',projectId,member);
      try{return createArtifactReplication(file.db,{projectId,spaceId,authorize:member,teamCopyTarget:!!(input.personalSourceSpaceId || input.restoreTeamCopy) && direction==='target'},artifactStoreOptions(file)).read(asset)?.versions.some(row=>row.version===version)??false;}
      finally{file.close();}
    };
    return {spaceId,direction,authorize:member,project,canUploadProject:projectId=>{project(projectId);return true;},hasArtifact,
      hasReference(projectId,reference){
        project(projectId);
        if(reference.owner==='artifacts')return reference.version!==undefined&&hasArtifact(projectId,reference.assetId,reference.version);
        return targetReferences.get(targetKey(projectId,reference.owner))?.hasReference(reference.collectionId,reference.assetId,reference.version)??false;
      },
    };
  };
  return {
    missingOwners(content){
      const target=existingPartitionPluginHost(targetHome);
      return [...new Set(content.filter(row=>{
        if(row.ownerId===artifactProjectCopyOwnerId||!reachEntry(row.ownerId))return false;
        const record=target?.copyOwner(row.ownerId)?.record();
        return !record||!['installed','running','stopped'].includes(record.state);
      }).map(row=>row.title))];
    },
    async extraSources(projectIds,check){
      check();
      const space=readStorageSpace(sourceHome);
      if(!space || (input.personalSourceSpaceId ? space.kind!=='personal' || space.spaceId!==input.personalSourceSpaceId : space.kind!=='local'))throw denied();
      sourceTitles=await sourceWithCatalog({homeDirectory:sourceHome},catalog=>new Map(catalog.listPartitions().filter(row=>projectIds.includes(row.project_id)&&!catalog.recycle.isRecycled(row.project_id)).map(row=>[row.project_id,row.display_name])));
      check();
      if(sourceTitles.size!==projectIds.length)throw denied();
      if(!existingPartitionPluginHost(sourceHome))declarePartitionPlugins(sourceHome);
      const platform=existingPartitionPluginHost(sourceHome);
      const opened:CopyPort[]=[];
      const producers=new Map<string,NonNullable<ProjectCopyOwner['artifactVersions']>>();
      const sources:ProjectCopySource[]=[{ownerId:artifactProjectCopyOwnerId,title:'Artifacts',owner:createArtifactProjectCopyOwner({
        ...artifactScope(sourceHome,space.spaceId,'source',check),
        producerVersions(version,projectId){
          check();sourceProject(projectId);
          return producers.get(targetKey(projectId,version.producer_plugin_id));
        },
      })}];
      try{
        for (const binding of platformOwners) {
          if (input.personalSourceSpaceId && binding.id===PROJECT_APPROVAL_RULE_COPY_OWNER) continue;
          const ports = new Map<string, CopyPort>();
          for (const projectId of sourceTitles.keys()) {
            const port = platformPort(binding, sourceHome, space.spaceId, projectId, 'source', check);
            ports.set(projectId, port);
            opened.push(port);
          }
          sources.push({ ownerId: binding.id, title: uiText.text(binding.titleKey), owner: combineSourcePorts(ports) });
        }
        for(const id of platform?.copyPlugins()??[]){
          const registration=platform!.copyOwner(id),entry=reachEntry(id);
          if(!registration||!entry)continue;
          const ports=new Map<string,CopyPort>();
          for(const projectId of sourceTitles.keys()){
            const catalog=reach(sourceHome,projectId,'copy-source');
            if(!catalog||!pluginReachable(entry,catalog))continue;
            const port=openPartitionProjectCopyOwner(sourceHome,projectId,registration,context(sourceHome,space.spaceId,'source',projectId,id,check));
            if(port){
              ports.set(projectId,port);opened.push(port);
              if(port.owner.artifactVersions)producers.set(targetKey(projectId,id),port.owner.artifactVersions);
            }
          }
          if(ports.size)sources.push({ownerId:id,title:registration.definition.manifest.name,owner:combineSourcePorts(ports)});
        }
        const authorize=()=>{
        check();
        for(const projectId of sourceTitles.keys())sourceProject(projectId);
        for(const port of opened)port.authorize();
        check();
      };
      authorize();return {sources,authorize,close(){for(const port of opened.reverse())port.close();}};
      }catch(error){for(const port of opened.reverse())port.close();throw error;}
    },
    extraTarget(ownerId,check,projectId){
      check();if(!projectId)throw denied();
      targetProject(projectId);
      if(ownerId===artifactProjectCopyOwnerId)return {owner:createArtifactProjectCopyOwner(artifactScope(targetHome,targetSpaceId,'target',check,projectId)),
        teamEntry:asset=>artifactCopyEntry(projectId,asset),close(){}};
      const platformOwner = platformOwners.find(binding => binding.id === ownerId);
      if (platformOwner) return platformPort(platformOwner, targetHome, targetSpaceId, projectId, 'target', check);
      const registration=existingPartitionPluginHost(targetHome)?.copyOwner(ownerId);
      const port=registration?openPartitionProjectCopyOwner(targetHome,projectId,registration,context(targetHome,targetSpaceId,'target',projectId,ownerId,check)):null;
      if(!port)return null;
      const key=targetKey(projectId,ownerId);
      targetReferences.set(key,port);
      return {owner:port.owner,authorize:()=>port.authorize(),close(){targetReferences.delete(key);port.close();},
        teamEntry(asset){
          port.authorize();
          const plugin=reachEntry(ownerId);
          if(!plugin || !asset.kind || !port.owner.kinds.includes(asset.kind))throw denied();
          const {publisher_id,signature}=plugin.manifest.publisher;
          return {owner:ownerId,plugin:plugin.project_plugin_id,publisher:publisher_id,signature,asset};
        },
      };
    },
  };
}
