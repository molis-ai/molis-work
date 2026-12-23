import { actionErrorBody, syncFailureCode } from '@molis-ai/molis-work-plugin-sdk';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { presentSyncProblems, presentSyncReason, presentSyncStatus } from './personal-catalog-sync.js';
import { withConflictPartition } from './sync-owner-connections.js';
import { hostname } from "node:os";
import type {IncomingMessage,ServerResponse} from 'node:http';
import type { LocalPersonalSync } from './personal-sync.js';
import {readLocalWebBody,sendLocalWebJson,sendLocalWebRefusal,writeLocalJson} from './web-http.js';
import {executeLocalProjectsCopy,listCopyableLocalProjects,previewLocalProjectsCopy,type LocalProjectsCopyContext} from './personal-project-copy.js';
import { localizeActionErrorResponse, readSyncReason, readErrorWord } from "@molis-ai/molis-work-host-base";
import { TEAM_POLICY_DENIED } from "@molis-ai/molis-work-contracts/platform/storage";
import { syncNamespace } from "@molis-ai/molis-work-module-sync-replication";
import { projectCatalogSyncSelection } from "./platform-sync-catalog.js";
import { readCatalogAccess, teamPolicyDenied, teamReadOnlyError } from "./team-spaces.js";

const TEAM_PROJECT_CATALOG_NAMESPACE = syncNamespace(projectCatalogSyncSelection);

// The team protocol uses this code on both the sync and workspace routes.
export function sendTeamReadOnly(response: ServerResponse) {
  const { status, body } = localizeActionErrorResponse(teamReadOnlyError());
  writeLocalJson(response, status, { ...body, code: "TEAM_SYNC_READ_ONLY" });
}

/** The caller has already checked the current space, Origin, control token and mutation key. */
export async function serveSpaceSync(input:{request:IncomingMessage;response:ServerResponse;url:URL;spaceId:string;local:boolean;signedIn?:boolean;team?:boolean;teamHome?:string;readOnly?():boolean;expired?():boolean;service():Promise<LocalPersonalSync|null>;copy?():Promise<LocalProjectsCopyContext|null>|LocalProjectsCopyContext|null}){
  const {request,response,url}=input,query=url.searchParams,namespace=query.get('namespace')??'',key=query.get('key')??'';
  let pluginWords: LocalPersonalSync["pluginWords"] | undefined;
  let requestedNamespace = namespace;
  const plugin = () => pluginWords?.(requestedNamespace) ?? null;
  const team=input.team===true||input.teamHome!==undefined;
  const copyRequest = url.pathname.startsWith('/api/sync/copy/');
  if (copyRequest && (input.local || team)) {
    sendLocalWebRefusal(response, new ActionError("actions.conflict", "Copy requires a personal space", { text_key: "common.error.sync-personal-required" }));
    return;
  }
  try{
    const body=request.method==='POST'||request.method==='PUT'?await readLocalWebBody(request):{};
    if(query.getAll('spaceId').some(spaceId=>spaceId!==input.spaceId)
      ||Object.hasOwn(body,'spaceId')&&body.spaceId!==input.spaceId){
      sendLocalWebRefusal(response, new ActionError("actions.conflict", "Sync space changed", { text_key: "common.error.account-changed" }));return;
    }
    if(input.readOnly?.() && request.method!=='GET') {
      const allowed=request.method==='POST' && (['/api/sync/run','/api/sync/purge-trash','/api/sync/history/purge'].includes(url.pathname)
        || url.pathname==='/api/sync/retry-item' && body.direction==='download');
      if(!allowed){sendTeamReadOnly(response);return;}
    }
    if (copyRequest) {
      const copyCtx = (await input.copy?.()) ?? null;
      if (!copyCtx) {
        sendLocalWebRefusal(response, new ActionError("actions.conflict", "Copy requires a personal space", { text_key: "common.error.sync-personal-required" }));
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
      sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;
    }
    const permanentCleanup=request.method==='POST'&&(url.pathname==='/api/sync/purge-trash'||url.pathname==='/api/sync/history/purge');
    const confirmation=permanentCleanup?body:undefined;
    if(permanentCleanup&&(input.local||confirmation?.confirm!==true)){
      sendLocalWebRefusal(response, new ActionError("actions.conflict", "Sync purge unavailable or unconfirmed", {
        text_key: input.local ? "common.error.sync-purge-disabled" : "common.error.sync-confirm-purge",
      }));return;
    }
    const service=await input.service();
    pluginWords = service?.pluginWords;
    if(!service&&permanentCleanup){sendLocalWebRefusal(response, new ActionError("actions.conflict", "Sync purge unavailable", { text_key: "common.error.sync-purge-disabled" }));return;}
    if(!service){
      // An expired login pauses sync until the same person signs in again; the page says so instead of hiding sync.
      const expired=input.expired?.()===true;
      sendLocalWebJson(response,200,{available:false,...(input.local?{loginRequired:!input.signedIn}:{}),reason:readErrorWord(expired?"common.error.account-session-expired":input.local?"common.error.sync-personal-required":"common.error.sync-unavailable"),...(expired?{expired:true}:{})});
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
          value={available:true,...presentSyncStatus(await service.settingsStatus(), service.pluginWords),copyAvailable:!input.local&&!team,device_label:hostname()};break;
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
        default:sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;
      }
      sendLocalWebJson(response,200,value);return;
    }
    service.invalidateSettings();
    if(request.method==='PUT'&&url.pathname==='/api/sync/device')await service.setDevice(body.automatic);
    else if(request.method==='PUT'&&url.pathname==='/api/sync/policy')await service.save(body);
    else if(request.method==='POST'){
      const ns=String(body.namespace),asset=String(body.key),revision=Number(body.revision);
      requestedNamespace = ns;
      if(input.teamHome&&ns===TEAM_PROJECT_CATALOG_NAMESPACE){
        if(url.pathname==='/api/sync/restore-trash')(await readCatalogAccess(input.teamHome)).require("restoreProject");
        if(url.pathname==='/api/sync/purge-trash')(await readCatalogAccess(input.teamHome)).require("purgeProject");
      }
      switch(url.pathname){
        case '/api/sync/run':await service.run();break;
        case '/api/sync/retry-item':await service.retryItem(ns,asset,body.direction as 'upload'|'download');break;
        case '/api/sync/resolve':
          if(!Number.isSafeInteger(body.revision)||typeof body.state!=='string'||!/^[a-f0-9]{64}$/.test(body.state))throw new ActionError('actions.conflict', 'Missing or invalid conflict review revision', { text_key: 'common.error.sync-conflict-review' });
          await service.resolve(ns,asset,body.choice as 'local'|'remote',revision,body.state);break;
        case '/api/sync/restore-recovery':await service.restoreRecovery(ns,String(body.id),body.choice as 'local'|'remote',revision);break;
        case '/api/sync/restore-trash':await service.restoreTrash(ns,asset,revision,String(body.operationId));break;
        case '/api/sync/purge-trash':await service.purgeTrash(ns,asset,revision,body.confirm===true);break;
        case '/api/sync/history/restore':await service.history.restore(ns,asset,Number(body.sourceRevision),revision,String(body.operationId));break;
        case '/api/sync/history/purge':await service.history.purge(ns,asset,Number(body.sourceRevision),revision,body.confirm===true);break;
        default:sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;
      }
    }else{sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;}
    service.invalidateSettings();
    sendLocalWebJson(response,200,{available:true,...presentSyncStatus(service.status(), service.pluginWords),copyAvailable:!input.local&&!team,device_label:hostname()});
  } catch (error) {
    if (!response.headersSent && !response.destroyed) {
      if (team && error && typeof error === 'object' && 'code' in error && error.code === TEAM_POLICY_DENIED) {
        sendLocalWebRefusal(response, teamPolicyDenied());return;
      }
      const failure = error instanceof ActionError ? error : new ActionError('sync.unavailable', 'Sync service unavailable', { kind:'unavailable', text_key: 'common.error.sync-unavailable' });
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
