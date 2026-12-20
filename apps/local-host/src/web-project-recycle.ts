import type {IncomingMessage,ServerResponse} from 'node:http';
import {ActionError,LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {ensureStorageSpace} from '@molis-ai/molis-work-storage';
import { webEffectControl } from './authorization-settings-control.js';
import type { MolisWorkLocalHost } from './project-host.js';
import {decodeLocalWebPathPart,readLocalWebBody,sendLocalWebJson,sendLocalWebRefusal} from './web-http.js';
import {ProjectDeletionService,type ProjectDeletionPorts} from './project-deletion-service.js';
import {readUnpublishedCopyProjectIds} from './project-copy-journal.js';
import type {LocalWebCatalogRunner} from './web-project-settings.js';
import {readCatalogAccess} from './team-catalog-access.js';
/** Mounted behind the existing settings Origin/control/mutation gate. Actor and Home come from that boundary. */
export async function handleProjectRecycleHttp(request:IncomingMessage,response:ServerResponse,url:URL,home:string,withCatalog:LocalWebCatalogRunner,ports:ProjectDeletionPorts,assertAccountCurrent?:()=>void,host?:Pick<MolisWorkLocalHost,'lifecycle'>):Promise<boolean>{
 const match=url.pathname.match(/^\/api\/settings\/projects(?:\/([^/]+))?\/recycle$/);if(!match)return false;
 const control=webEffectControl(request,response,host,assertAccountCurrent);
 const check=()=>{
  if(control.signal.aborted||request.aborted||response.destroyed){
   throw new ActionError('actions.forbidden','Project recycle request disconnected', { text_key: 'workbench.web.error.recycle-expired' });
  }
  control.assertCurrent();
 };
 try{
  check();const space=ensureStorageSpace(home);if(request.headers['x-molis-sync-space']&&request.headers['x-molis-sync-space']!==space.spaceId)throw new ActionError('actions.forbidden','Personal space changed', { text_key: 'common.error.account-changed' });if(space.kind==='local')throw new ActionError('actions.forbidden','Recycling requires cloud space', { text_key: 'workbench.web.error.cloud-recycle' });
  const unpublished=space.kind==='personal'?readUnpublishedCopyProjectIds(home,space.spaceId,check):new Set<string>();
  if(request.method==='GET'){
   const access=await readCatalogAccess(home);check();
   const items=await withCatalog({homeDirectory:home},catalog=>{
    const itemFor=(projectId:string)=>{
     const {database_path:_path,...item}=catalog.recycle.inspect(projectId);
     const options=item.recycled&&space.kind==='team'?{plugins:catalog.recycle.hasPortablePlugins(projectId)}:undefined;
     return {...item,canChange:access.allows(item.recycled?'restoreProject':'deleteProject',options)};
    };
    if(match[1]){
     const targetId=decodeLocalWebPathPart(match[1]);
     if(unpublished.has(targetId)||catalog.recycle.isStagedCopy(targetId)){
      throw new ActionError('actions.conflict','Cannot recycle or restore a staged copy', { text_key: 'workbench.web.error.copy-pending' });
     }
     return [itemFor(targetId)];
    }
    const ids=[
     ...catalog.listProjects().filter(p=>p.data_class==='user').map(p=>p.project_id),
     ...catalog.recycle.list().map(p=>p.project_id),
    ].filter(id=>!unpublished.has(id)&&!catalog.recycle.isStagedCopy(id));
    return ids.map(itemFor);
   });check();sendLocalWebJson(response,200,{items});return true;
  }
  if(request.method!=='POST'||!match[1])throw new ActionError('actions.input_invalid','Invalid recycle operation', { text_key: 'common.error.invalid' });
  const targetId=decodeLocalWebPathPart(match[1]);
  if(unpublished.has(targetId))throw new ActionError('actions.conflict','Cannot recycle or restore a staged copy', { text_key: 'workbench.web.error.copy-pending' });
  const body=await readLocalWebBody(request);check();
  if(Object.keys(body).some(key=>!['recycled','operation_id'].includes(key)))throw new ActionError('actions.input_invalid','Invalid recycle arguments', { text_key: 'common.error.invalid' });
  const result=await new ProjectDeletionService(withCatalog,ports).changeRecycled(home,{project_id:targetId,actor_id:LOCAL_PERSON_ACTOR_ID,recycled:body.recycled as boolean,operation_id:body.operation_id as string},check);
  const {database_path:_path,...item}=result;sendLocalWebJson(response,200,item);
 }catch(error){sendLocalWebRefusal(response,error);}
 finally{control.dispose();}
 return true;
}
