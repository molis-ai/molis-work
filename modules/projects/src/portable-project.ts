import {applySyncedProjectRecycle} from './sync-recycle.js';
import {applyTeamPartitionMembers,teamPartitionMembers} from './partition-enablement.js';
import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { isPluginUuid } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import type { ProjectsSqliteDatabase } from './sqlite.js';

const errors=defineErrorCodes('catalog',{sync_project_invalid:'invalid',sync_project_scope:'forbidden',sync_project_lifecycle:'conflict'});
export interface PortableProject {
  format:1;
  spaceId:string;
  project:{id:string;title:string;created_at:string;updated_at:string};
}
interface PortableTeamProject extends PortableProject {plugins:string[]}
export interface ProjectReplicationOptions {spaceId:string;authorize():void;excludedProjectIds:readonly string[];authorizeLifecycle?(key:string,recycled:boolean):void;team?:boolean}
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const date=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/u.test(v);

export function validateProjectSyncKey(key:string,options:ProjectReplicationOptions):void {
  options.authorize();if(!id(key)||options.excludedProjectIds.includes(key))throw errors.sync_project_scope('Project is outside the replication scope', { key: 'common.error.forbidden' });
}

/** Validation is pure: it never creates a project, reads paths, installs plugins or grants access. */
export function validatePortableProject(key:string,value:unknown,options:ProjectReplicationOptions):PortableProject|PortableTeamProject {
  options.authorize();
  if(!id(key)||options.excludedProjectIds.includes(key))throw errors.sync_project_scope('Project is outside the replication scope', { key: 'common.error.forbidden' });
  if(value===null)throw errors.sync_project_lifecycle('Project deletion requires lifecycle authorization', { key: 'common.error.conflict' });
  if(!record(value)||!exact(value,options.team?['format','spaceId','project','plugins']:['format','spaceId','project'])||value.format!==1||value.spaceId!==options.spaceId
    ||!record(value.project)||!exact(value.project,['id','title','created_at','updated_at'])||value.project.id!==key
    ||typeof value.project.title!=='string'||!value.project.title.trim()
    ||!date(value.project.created_at)||!date(value.project.updated_at))throw errors.sync_project_invalid('Invalid replicated project record', { key: 'common.error.invalid' });
  const project:PortableProject={format:1,spaceId:options.spaceId,project:{id:key,title:value.project.title,created_at:value.project.created_at,updated_at:value.project.updated_at}};
  if(!options.team)return project;
  const plugins=value.plugins;
  if(!Array.isArray(plugins)||!plugins.every(isPluginUuid)||plugins.some((plugin,i)=>i>0&&plugins[i-1]>=plugin))
    throw errors.sync_project_invalid('Invalid replicated project plugin list', { key: 'common.error.invalid' });
  return {...project,plugins:[...plugins]};
}

/** Projects owns the portable projection; Storage supplies only its ordinary journal/transaction machinery. */
export function projectReplicationOwner(db:ProjectsSqliteDatabase,options:ProjectReplicationOptions){
  options.authorize();
  for(const sql of ['SELECT project_id,display_name,created_at,updated_at,data_class FROM projects LIMIT 0'])db.prepare(sql).all();
  return {authorize:options.authorize,
    ...(options.team?{authorizeKey(key:string,value?:unknown){
      validateProjectSyncKey(key,options);
      if(value!=null)validatePortableProject(key,value,options);
    }}:{}),
    readTeamMembership(key:string):readonly string[] {validateProjectSyncKey(key,options);return teamPartitionMembers(db,key);},
    belongsToProject(key:string,projectId:string){options.authorize();return key===projectId;},
    canUpload(key:string){options.authorize();const p=db.prepare('SELECT data_class FROM projects WHERE project_id=?').get(key) as {data_class:string}|undefined;return !options.excludedProjectIds.includes(key)&&(!p||p.data_class==='user');},
    read(key:string):PortableProject|null {
      options.authorize();const p=db.prepare('SELECT project_id,display_name,created_at,updated_at,data_class FROM projects WHERE project_id=?').get(key) as {project_id:string;display_name:string;created_at:string;updated_at:string;data_class:string}|undefined;
      if(!p||db.prepare("SELECT 1 FROM project_recycle WHERE project_id=? AND recycled=1").get(key))return null;
      if(p.data_class!=='user'||options.excludedProjectIds.includes(key))throw errors.sync_project_scope('Project is outside the replication scope', { key: 'common.error.forbidden' });
      return validatePortableProject(key,{format:1,spaceId:options.spaceId,project:{id:p.project_id,title:p.display_name,created_at:p.created_at,updated_at:p.updated_at},
        ...(options.team?{plugins:teamPartitionMembers(db,key)}:{})},options);
    },
    apply(key:string,value:unknown){
      if(value===null){
        if(!id(key)||options.excludedProjectIds.includes(key))throw errors.sync_project_scope('Project is outside the replication scope', { key: 'common.error.forbidden' });
        if(!options.authorizeLifecycle)throw errors.sync_project_lifecycle('Project deletion requires lifecycle authorization', { key: 'common.error.conflict' });
        options.authorizeLifecycle(key,true);applySyncedProjectRecycle(db,key,true,options.authorize);return;
      }
      const v=validatePortableProject(key,value,options);
      const p=db.prepare('SELECT data_class FROM projects WHERE project_id=?').get(key) as {data_class:string}|undefined;
      if(!p||p.data_class!=='user')throw errors.sync_project_scope('Project was not prepared for replication', { key: 'common.error.forbidden' });
      if(db.prepare('SELECT 1 FROM project_recycle WHERE project_id=? AND recycled=1').get(key)){
        if(!options.authorizeLifecycle)throw errors.sync_project_scope('Project restoration requires lifecycle authorization', { key: 'common.error.forbidden' });
        options.authorizeLifecycle(key,false);applySyncedProjectRecycle(db,key,false,options.authorize);
      }
      options.authorize();
      db.prepare('UPDATE projects SET display_name=?,created_at=?,updated_at=? WHERE project_id=?').run(v.project.title,v.project.created_at,v.project.updated_at,key);
      // Only the tenant's clear catalog projection may change its project members. The personal V4 collection stays independent.
      if('plugins' in v)applyTeamPartitionMembers(db,key,v.plugins,v.project.updated_at,options.authorize);
    },
  };
}

/**
 * What the person turned on in a partition (`partition_enablement`, on this or another of their devices) against what runs here. A
 * plugin chosen elsewhere but not installed here shows as needing installation and not active, and takes effect once installed (V4).
 */
export function projectPluginRequirements(db:ProjectsSqliteDatabase,projectId:string,installed:(id:string)=>boolean){
  const active=new Set((db.prepare('SELECT plugin_id FROM partition_plugins WHERE partition_id=? AND disabled_at IS NULL').all(projectId) as {plugin_id:string}[]).map(p=>p.plugin_id));
  return (db.prepare('SELECT plugin_id FROM partition_enablement WHERE partition_id=? AND enabled=1 ORDER BY plugin_id').all(projectId) as {plugin_id:string}[])
    .map(p=>{const here=installed(p.plugin_id);return {plugin_id:p.plugin_id,installed:here,active:here&&active.has(p.plugin_id)};});
}

/** Trusted SQL expressions only; no payload enters trigger SQL. All marks share the owner's business transaction. */
export function installProjectReplicationJournal(db:ProjectsSqliteDatabase,mark:(key:string,condition:string)=>string,team=false){
  const membership=team?",'project.plugin_added','project.plugin_removed'":'';
  db.exec(`CREATE TRIGGER projects_sync_events AFTER INSERT ON project_events BEGIN ${mark('NEW.project_id',`NEW.type IN ('project.created','project.renamed','project.recycled','project.restored'${membership}) AND EXISTS(SELECT 1 FROM projects WHERE project_id=NEW.project_id AND data_class='user')`)} END;`);
  db.exec(`CREATE TRIGGER projects_sync_delete AFTER DELETE ON projects BEGIN ${mark('OLD.project_id',"OLD.data_class='user'")} END;`);
}
