import { actionErrorBody, syncFailureCode } from '@molis-ai/molis-work-plugin-sdk';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { presentSyncProblems, presentSyncReason, presentSyncStatus } from './personal-sync-words.js';
import { withConflictPartition } from './sync-partition-pages.js';
import { hostname } from "node:os";
import type {IncomingMessage,ServerResponse} from 'node:http';
import type { LocalPersonalSync } from './personal-sync-settings-status.js';
import {readLocalWebBody,sendLocalWebJson,writeLocalJson} from './web-http.js';
import {executeLocalProjectsCopy,listCopyableLocalProjects,previewLocalProjectsCopy,type LocalProjectsCopyContext} from './personal-project-copy.js';
import { localizeActionErrorResponse, readSyncReason, readErrorWord } from "./ui-error-words.js";

/** The caller has already checked the current space, Origin, control token and mutation key. */
export async function serveSpaceSync(input:{request:IncomingMessage;response:ServerResponse;url:URL;local:boolean;expired?():boolean;service():Promise<LocalPersonalSync|null>;copy?():Promise<LocalProjectsCopyContext|null>|LocalProjectsCopyContext|null}){
  const {request,response,url}=input,query=url.searchParams,namespace=query.get('namespace')??'',key=query.get('key')??'';
  let pluginWords: LocalPersonalSync["pluginWords"] | undefined;
  let requestedNamespace = namespace;
  const plugin = () => pluginWords?.(requestedNamespace) ?? null;
  try{
    if (url.pathname.startsWith('/api/sync/copy/')) {
      if (input.local) {
        sendLocalWebJson(response, 409, { error: readErrorWord("common.error.sync-personal-required") });
        return;
      }
      const copyCtx = (await input.copy?.()) ?? null;
      if (!copyCtx) {
        sendLocalWebJson(response, 409, { error: readErrorWord("common.error.sync-personal-required") });
        return;
      }
      if(request.method==='GET'&&url.pathname==='/api/sync/copy/projects'){
        sendLocalWebJson(response,200,{projects:await listCopyableLocalProjects(copyCtx.sourceHome,copyCtx.sourceWithCatalog,copyCtx.authorize)});return;
      }
      if(request.method==='POST'&&url.pathname==='/api/sync/copy/preview'){
        const body=await readLocalWebBody(request);
        const ids=Array.isArray(body.projectIds)?body.projectIds.filter((v):v is string=>typeof v==='string'):[];
        sendLocalWebJson(response,200,await previewLocalProjectsCopy(copyCtx,ids));return;
      }
      if(request.method==='POST'&&url.pathname==='/api/sync/copy/execute'){
        const body=await readLocalWebBody(request);
        const ids=Array.isArray(body.projectIds)?body.projectIds.filter((v):v is string=>typeof v==='string'):[];
        sendLocalWebJson(response,200,await executeLocalProjectsCopy(copyCtx,{projectIds:ids,fingerprint:String(body.fingerprint??''),operationId:String(body.operationId??'')}));return;
      }
      sendLocalWebJson(response,404,{error:readErrorWord("common.error.endpoint-not-found")});return;
    }
    const permanentCleanup=request.method==='POST'&&(url.pathname==='/api/sync/purge-trash'||url.pathname==='/api/sync/history/purge');
    const confirmation=permanentCleanup?await readLocalWebBody(request):undefined;
    if(permanentCleanup&&(input.local||confirmation?.confirm!==true)){
      sendLocalWebJson(response,409,{error:readErrorWord(input.local?"common.error.sync-purge-disabled":"common.error.sync-confirm-purge")});return;
    }
    const service=await input.service();
    pluginWords = service?.pluginWords;
    if(!service&&permanentCleanup){sendLocalWebJson(response,409,{error:readErrorWord("common.error.sync-purge-disabled")});return;}
    if(!service){
      // An expired login pauses sync until the same person signs in again; the page says so instead of hiding sync.
      const expired=!input.local&&input.expired?.()===true;
      sendLocalWebJson(response,200,{available:false,reason:readErrorWord(input.local?"common.error.sync-personal-required":expired?"common.error.account-session-expired":"common.error.sync-unavailable"),...(expired?{expired:true}:{})});
      return;
    }
    if(request.method==='GET'){
      let value:unknown;
      switch(url.pathname){
        case '/api/sync':
          if(query.get('view')==='indicator'){
            const status = service.indicatorStatus();
            value = {available:true,...status,...presentSyncProblems(status.error, service.pluginWords)};break;
          }
          value={available:true,...presentSyncStatus(await service.settingsStatus(), service.pluginWords),device_label:hostname()};break;
        case '/api/sync/conflicts': {
          const after = query.get('after');
          const page = withConflictPartition(query.get('partition'), () => service.listConflicts(namespace, after === null ? undefined : { key: after, waiting: query.get('waiting') === 'true', snapshot: query.get('snapshot') ?? '' }));
          value = {...page, conflicts: page.conflicts.map(item => presentSyncReason(item, plugin))};
          break;
        }
        case '/api/sync/conflict': {
          const conflict = service.inspectConflict(namespace,key);
          value = conflict && presentSyncReason(conflict, plugin);break;
        }
        case '/api/sync/recoveries':value={items:service.recoveries(namespace)};break;
        case '/api/sync/recovery':value=service.inspectRecovery(namespace,query.get('id')??'');break;
        case '/api/sync/trash':value=await service.trash(query.has('before')?Number(query.get('before')):undefined);break;
        case '/api/sync/quota':value=await service.quotaBreakdown();break;
        case '/api/sync/history/keys':value=await service.history.keys(namespace,query.get('after')??undefined);break;
        case '/api/sync/history':value=await service.history.versions(namespace,key,query.has('before')?Number(query.get('before')):undefined);break;
        case '/api/sync/history/version':value=await service.history.inspect(namespace,key,Number(query.get('revision')));break;
        default:sendLocalWebJson(response,404,{error:readErrorWord("common.error.endpoint-not-found")});return;
      }
      sendLocalWebJson(response,200,value);return;
    }
    service.invalidateSettings();
    const body=confirmation??await readLocalWebBody(request);
    if(request.method==='PUT'&&url.pathname==='/api/sync/device')await service.setDevice(body.automatic);
    else if(request.method==='PUT'&&url.pathname==='/api/sync/policy')await service.save(body);
    else if(request.method==='POST'){
      const ns=String(body.namespace),asset=String(body.key),revision=Number(body.revision);
      requestedNamespace = ns;
      switch(url.pathname){
        case '/api/sync/run':await service.run();break;
        case '/api/sync/retry-item':await service.retryItem(ns,asset,body.direction as 'upload'|'download');break;
        case '/api/sync/resolve':
          if(!Number.isSafeInteger(body.revision)||typeof body.state!=='string'||!/^[a-f0-9]{64}$/.test(body.state))throw new ActionError('actions.conflict','actions.conflict',{text_key:'common.error.sync-conflict-review'});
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
    sendLocalWebJson(response,200,{available:true,...presentSyncStatus(service.status(), service.pluginWords),device_label:hostname()});
  } catch (error) {
    if (!response.headersSent && !response.destroyed) {
      const failure = error instanceof ActionError ? error : new ActionError('sync.unavailable', 'sync.unavailable', {kind:'unavailable'});
      const reason = syncFailureCode(failure, 'sync.unavailable');
      const details = failure.details;
      // Copy and the Host’s conflict-review prompt have their own presentation.
      const hostRefusal = url.pathname.startsWith('/api/sync/copy/') || failure.text_key === 'common.error.sync-conflict-review';
      const body = hostRefusal && !details?.reason
        ? localizeActionErrorResponse(failure).body
        : {...actionErrorBody(failure), error: readSyncReason(reason, {
          plugin, waiting: details?.sync_waiting === true,
          collection_id: typeof details?.collection_id === 'string' ? details.collection_id : undefined,
        })};
      writeLocalJson(response, 409, body);
    }
  }
}
