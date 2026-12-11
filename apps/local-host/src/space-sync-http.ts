import { withConflictPartition } from './sync-partition-pages.js';
import { hostname } from "node:os";
import type {IncomingMessage,ServerResponse} from 'node:http';
import type { LocalPersonalSync } from './personal-sync-settings-status.js';
import {readLocalWebBody,sendLocalWebJson} from './web-http.js';
import {executeLocalProjectsCopy,listCopyableLocalProjects,previewLocalProjectsCopy,type LocalProjectsCopyContext} from './personal-project-copy.js';
import { localizeWebErrorMessage, readErrorWord } from "./ui-error-words.js";
import { TEAM_POLICY_DENIED } from "@molis-ai/molis-work-contracts/platform/storage";
import { TEAM_PROJECT_CATALOG_NAMESPACE } from "./personal-catalog-sync.js";
import { readCatalogAccess } from "./team-catalog-access.js";

/** The caller has already checked the current space, Origin, control token and mutation key. */
export async function serveSpaceSync(input:{request:IncomingMessage;response:ServerResponse;url:URL;spaceId:string;local:boolean;team?:boolean;teamHome?:string;readOnly?():boolean;expired?():boolean;service():Promise<LocalPersonalSync|null>;copy?():Promise<LocalProjectsCopyContext|null>|LocalProjectsCopyContext|null}){
  const {request,response,url}=input,query=url.searchParams,namespace=query.get('namespace')??'',key=query.get('key')??'';
  const team=input.team===true||input.teamHome!==undefined;
  const copyRequest = url.pathname.startsWith('/api/sync/copy/');
  if (copyRequest && (input.local || team)) {
    sendLocalWebJson(response, 409, { error: readErrorWord("common.error.sync-personal-required") });
    return;
  }
  try{
    const body=request.method==='POST'||request.method==='PUT'?await readLocalWebBody(request):{};
    if(query.getAll('spaceId').some(spaceId=>spaceId!==input.spaceId)
      ||Object.hasOwn(body,'spaceId')&&body.spaceId!==input.spaceId){
      sendLocalWebJson(response,409,{error:readErrorWord('common.error.account-changed')});return;
    }
    if(input.readOnly?.() && request.method!=='GET') {
      const allowed=request.method==='POST' && (['/api/sync/run','/api/sync/wake','/api/sync/purge-trash','/api/sync/history/purge'].includes(url.pathname)
        || url.pathname==='/api/sync/retry-item' && body.direction==='download');
      if(!allowed){sendLocalWebJson(response,409,{code:'TEAM_SYNC_READ_ONLY',error:readErrorWord('common.error.sync-read-only')});return;}
    }
    if (copyRequest) {
      const copyCtx = (await input.copy?.()) ?? null;
      if (!copyCtx) {
        sendLocalWebJson(response, 409, { error: readErrorWord("common.error.sync-personal-required") });
        return;
      }
      if(request.method==='GET'&&url.pathname==='/api/sync/copy/projects'){
        sendLocalWebJson(response,200,{projects:await listCopyableLocalProjects(copyCtx.sourceHome,copyCtx.sourceWithCatalog,copyCtx.authorize)});return;
      }
      if(request.method==='POST'&&url.pathname==='/api/sync/copy/preview'){
        const ids=Array.isArray(body.projectIds)?body.projectIds.filter((v):v is string=>typeof v==='string'):[];
        sendLocalWebJson(response,200,await previewLocalProjectsCopy(copyCtx,ids));return;
      }
      if(request.method==='POST'&&url.pathname==='/api/sync/copy/execute'){
        const ids=Array.isArray(body.projectIds)?body.projectIds.filter((v):v is string=>typeof v==='string'):[];
        sendLocalWebJson(response,200,await executeLocalProjectsCopy(copyCtx,{projectIds:ids,fingerprint:String(body.fingerprint??''),operationId:String(body.operationId??'')}));return;
      }
      sendLocalWebJson(response,404,{error:readErrorWord("common.error.endpoint-not-found")});return;
    }
    const permanentCleanup=request.method==='POST'&&(url.pathname==='/api/sync/purge-trash'||url.pathname==='/api/sync/history/purge');
    if(permanentCleanup&&(input.local||body.confirm!==true)){
      sendLocalWebJson(response,409,{error:readErrorWord(input.local?"common.error.sync-purge-disabled":"common.error.sync-confirm-purge")});return;
    }
    const service=await input.service();
    if(!service&&permanentCleanup){sendLocalWebJson(response,409,{error:readErrorWord("common.error.sync-purge-disabled")});return;}
    if(!service){
      // An expired login pauses sync until the same person signs in again; the page says so instead of hiding sync.
      const expired=!input.local&&input.expired?.()===true;
      sendLocalWebJson(response,200,{available:false,...(input.local?{loginRequired:true}:{}),reason:readErrorWord(input.local?"common.error.sync-personal-required":expired?"common.error.account-session-expired":"common.error.sync-unavailable"),...(expired?{expired:true}:{})});
      return;
    }
    if(request.method==='GET'){
      let value:unknown;
      switch(url.pathname){
        case '/api/sync':
          if(query.get('view')==='indicator'){value={available:true,...service.indicatorStatus()};break;}
          if(query.get('view')==='consent')await service.refreshConsentPolicy();
          value={available:true,...await service.settingsStatus(),device_label:hostname(),copyAvailable:!input.local&&!team};break;
        case '/api/sync/conflicts': {
          const after = query.get('after');
          value = withConflictPartition(query.get('partition'), () => service.listConflicts(namespace, after === null ? undefined : { key: after, waiting: query.get('waiting') === 'true', snapshot: query.get('snapshot') ?? '' }));
          break;
        }
        case '/api/sync/conflict':value=service.inspectConflict(namespace,key);break;
        case '/api/sync/recoveries':value={items:service.recoveries(namespace)};break;
        case '/api/sync/recovery':value=service.inspectRecovery(namespace,query.get('id')??'');break;
        case '/api/sync/trash': {
          const trash=await service.trash(query.has('before')?Number(query.get('before')):undefined);
          if(!input.teamHome){value=trash;break;}
          const access=await readCatalogAccess(input.teamHome);
          value={...trash,items:trash.items.map(item=>item.namespace!==TEAM_PROJECT_CATALOG_NAMESPACE?item:{
            ...item,canRestore:access.allows("restoreProject"),canPurge:access.allows("purgeProject"),
          })};
          break;
        }
        case '/api/sync/quota':value=await service.quotaBreakdown();break;
        case '/api/sync/history/keys':value=await service.history.keys(namespace,query.get('after')??undefined);break;
        case '/api/sync/history':value=await service.history.versions(namespace,key,query.has('before')?Number(query.get('before')):undefined);break;
        case '/api/sync/history/version':value=await service.history.inspect(namespace,key,Number(query.get('revision')));break;
        default:sendLocalWebJson(response,404,{error:readErrorWord("common.error.endpoint-not-found")});return;
      }
      sendLocalWebJson(response,200,value);return;
    }
    if(request.method==='POST'&&url.pathname==='/api/sync/wake'){
      const {reason}=body;
      if(reason!=='online'&&reason!=='resume'&&reason!=='focus'){
        sendLocalWebJson(response,400,{error:readErrorWord("common.error.sync-unavailable")});return;
      }
      sendLocalWebJson(response,200,{available:true,started:service.wake(reason)});return;
    }
    service.invalidateSettings();
    if(request.method==='PUT'&&url.pathname==='/api/sync/device')await service.setDevice(body.automatic);
    else if(request.method==='PUT'&&url.pathname==='/api/sync/policy')await service.save(body);
    else if(request.method==='POST'){
      const ns=String(body.namespace),asset=String(body.key),revision=Number(body.revision);
      if(input.teamHome&&ns===TEAM_PROJECT_CATALOG_NAMESPACE){
        if(url.pathname==='/api/sync/restore-trash')(await readCatalogAccess(input.teamHome)).require("restoreProject");
        if(url.pathname==='/api/sync/purge-trash')(await readCatalogAccess(input.teamHome)).require("purgeProject");
      }
      switch(url.pathname){
        case '/api/sync/run':await service.run();break;
        case '/api/sync/retry-item':await service.retryItem(ns,asset,body.direction as 'upload'|'download');break;
        case '/api/sync/resolve':
          if(!Number.isSafeInteger(body.revision)||typeof body.state!=='string'||!/^[a-f0-9]{64}$/.test(body.state))throw new Error(readErrorWord("common.error.sync-conflict-review"));
          await service.resolve(ns,asset,body.choice as 'local'|'remote',revision,body.state);break;
        case '/api/sync/restore-recovery':await service.restoreRecovery(ns,String(body.id),body.choice as 'local'|'remote',revision);break;
        case '/api/sync/restore-trash':await service.restoreTrash(ns,asset,revision,String(body.operationId));break;
        case '/api/sync/purge-trash':await service.purgeTrash(ns,asset,revision,body.confirm===true);break;
        case '/api/sync/history/restore':await service.history.restore(ns,asset,Number(body.sourceRevision),revision,String(body.operationId));break;
        case '/api/sync/history/purge':await service.history.purge(ns,asset,Number(body.sourceRevision),revision,body.confirm===true);break;
        default:sendLocalWebJson(response,404,{error:readErrorWord("common.error.endpoint-not-found")});return;
      }
    }else{sendLocalWebJson(response,404,{error:readErrorWord("common.error.endpoint-not-found")});return;}
    service.invalidateSettings();
    sendLocalWebJson(response,200,{available:true,...service.status(),device_label:hostname(),copyAvailable:!input.local&&!team});
  } catch (error) {
    if (!response.headersSent && !response.destroyed) {
      if (team && ((error instanceof Error && error.message === TEAM_POLICY_DENIED)
        || (error && typeof error === 'object' && 'code' in error && error.code === TEAM_POLICY_DENIED))) {
        sendLocalWebJson(response,403,{code:TEAM_POLICY_DENIED,error:readErrorWord("common.error.team-policy-denied")});return;
      }
      sendLocalWebJson(response, 409, { error: localizeWebErrorMessage(error, "common.error.sync-unavailable") });
    }
  }
}
