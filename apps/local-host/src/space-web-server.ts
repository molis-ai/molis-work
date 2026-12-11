import { WebSessions, webRequestAuthenticated, webPageToken, webPageScope, withWebSessionRequest, revokeWebSession, renewOnWebSessionUse } from "./web-sessions.js";
import { attachHostPresence } from "./host-endpoint.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { awaitWebServerShutdown } from "./web-server-close.js";
import { WEB_ACCOUNT_COOKIE, type WebAccountSession } from "./personal-web-sessions.js";
import { prepareMemoryHome, preflightMemoryHome } from "./memory/memory-initialization.js";
import { bindPersonalSpaceAuthority } from './personal-space-authority.js';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import type { Duplex } from 'node:stream';
import { ensureStorageSpace, personalStorageSpace, resetSecretStoreCache, runWithMolisWorkHome, type StorageSpace } from '@molis-ai/molis-work-storage';
import { createPersonalAccountHttp } from './personal-http.js';
import { createPersonalNativeSession } from './personal-native-session.js';
import { personalCloudConfig } from './personal-auth.js';
import { controlTokenMatches, resolveWebControlToken, sendWebHealth } from './web-control-token.js';
import { authorizeLocalWebRequest, finalizeLocalMutation, parseLocalRequestUrl, refuseForeignRequest, refuseLocalWebRequest, requestHost, sendLocalWebJson, sendLocalWebRefusal, type LocalMutationState } from './web-http.js';
import type { WebServerOptions } from './web-types.js';
import { serveHomeSnapshot } from './home-maintenance-gateway.js';
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from './action-gateway.js';
import { actionGatewayOperation, readActionGatewayBody } from './action-gateway-http.js';
import { createPersonalSync } from './personal-sync.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import {serveSpaceSync} from './space-sync-http.js';
import { ACCOUNT_SPACES_DIRECTORY, resolveConfiguredHome } from "./product-home.js";
import { acquireHomeOwner, closeHostResourceSteps, ensureHomeStorageOwner, retainInitializationCleanup } from './home-storage-lifetime.js';
import { trackHostListener } from './host-endpoints.js';
import { serviceProcessId } from './web-runtime-settings.js';
import { installHostUiText } from './ui-text-provider.js';
import { readErrorWord } from './ui-error-words.js';
import { resolveWebLocale, runWithLocale } from './web-locale.js';

interface Surface {
  home:string; space:StorageSpace; token:string; server:SpaceWebSurface;
  releaseAuthority?:()=>void;
  finishBootstrap?:()=>void;
  users:Map<string,()=>boolean>; connections:Map<Duplex,()=>boolean>; responses:Map<ServerResponse,()=>boolean>;
}

function disconnectSurface(entry:Surface,graceful=false){
  for(const response of entry.responses.keys())if(!graceful||response.headersSent&&!response.writableEnded)response.destroy();
  for(const socket of entry.connections.keys())socket.destroy();
}

function dispatchPersonalSurface(entry:Surface,request:IncomingMessage,response:ServerResponse,url:URL,valid:()=>boolean,notify:(space:string)=>void){
  entry.responses.set(response,valid);
  response.once('close',()=>entry.responses.delete(response));
  if(!valid()){sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-changed')});return;}
  if(!url.pathname.startsWith('/api/sync')&&['POST','PUT','PATCH','DELETE'].includes(request.method??'')){
    // Sync routes are dispatched before this point. Covers Web API, MCP HTTP, and action mutations.
    response.once('finish',()=>{
      if(response.statusCode>=200&&response.statusCode<300&&valid())notify(entry.space.spaceId);
    });
  }
  entry.server.emit('request',request,response);
}

type SelectedSpace = { space:StorageSpace; directory:string; session:WebAccountSession|null };

export interface SpaceWebSurface extends http.Server {
  /** Resolves after the runtime and background writers have released their Home. */
  spaceDisposed?:Promise<void>;
  projectSyncLifecycle?:import('./project-deletion-service.js').ProjectDeletionService;
  withSyncCatalog?:LocalWebCatalogRunner;
  readSyncCatalog?:import('./personal-runtime-sync-authority.js').SyncCatalogReader;
  discoverSync?(authorize:()=>void):Promise<readonly import('@molis-ai/molis-work-module-sync-replication').SyncRegistration[]>;
  matchesNativeAccountCallback?(url:URL,origin?:string):boolean;
  activeWorkCount?():number;
}

/** A system browser has no WebView cookie. Only a pending native attempt on the live Home can complete here. */
function dispatchNativeAccountCallback(request:IncomingMessage,response:ServerResponse,url:URL,entry:Surface,valid:()=>boolean):boolean {
  const host=requestHost(request);
  if(request.method!=='GET'||!host||!valid()||request.headers['x-molis-work-control-token']!==undefined
    ||request.headers.cookie?.split(';').some(part=>part.trim().startsWith(WEB_ACCOUNT_COOKIE+'=')))return false;
  let callbackUrl: URL;
  try { callbackUrl = new URL(url.pathname + url.search, `http://${host}`); } catch { return false; }
  if(!entry.server.matchesNativeAccountCallback?.(callbackUrl,request.headers.origin))return false;
  entry.responses.set(response,valid);
  response.once('close',()=>entry.responses.delete(response));
  entry.server.emit('request',request,response);
  return true;
}

/** A delayed surface open must not borrow a newer account's lease for an older selected directory. */
function personalSurfaceLease(space: StorageSpace, session: WebAccountSession | null) {
  if (space.kind !== 'personal') return undefined;
  if (!session || session.space !== 'account') throw new Error('SPACE_CHANGED');
  const lease = session.auth.accountLease();
  lease.assertCurrent();
  if (personalStorageSpace(lease.authOrigin, lease.applicationId, lease.userId).spaceId !== space.spaceId) throw new Error('SPACE_CHANGED');
  return lease;
}

/** The initial writes, including credentials, must pass the same Home ownership and restore gates as the resident Host. */
function bootstrapSpace<T>(directory:string, expected:StorageSpace|undefined, host:WebServerOptions['localHost'], open:(space:StorageSpace)=>T):T {
  let owner;
  try { owner=host ? ensureHomeStorageOwner(host,directory,preflightMemoryHome) : acquireHomeOwner(directory,preflightMemoryHome,expected); }
  catch(error){
    if(host && error instanceof ActionError && error.code==='actions.home_mismatch')throw new ActionError('actions.scope_mismatch','cannot bind the personal space service to another Home',{cause:error,text_key:'common.error.forbidden'});
    throw error;
  }
  try {
    preflightMemoryHome(directory);
    const space=ensureStorageSpace(directory,expected);
    prepareMemoryHome(directory,owner);
    return open(space);
  } finally { if(!host)owner.release(); }
}

function createSpaceContext(options:WebServerOptions,createCore:(options:WebServerOptions)=>SpaceWebSurface,withCatalog:LocalWebCatalogRunner|undefined,address:()=>ReturnType<http.Server["address"]>){
  const home=resolveConfiguredHome(options.homeDirectory);
  const {local,native,rootToken}=bootstrapSpace(home,undefined,options.localHost,local=>({local,native:createPersonalNativeSession(home),rootToken:resolveWebControlToken({...options,homeDirectory:home})}));
  let transition:Promise<void>|undefined, transitionError=false;
  let activeLease:import('./personal-auth.js').PersonalAccountLease|undefined;
  let activeSpaceId:string|undefined;
  const credentials=new Map<string,{signal:AbortSignal;token:string}>();
  let initializationFailure:import('./home-storage-lifetime.js').HomeInitializationFailure|undefined;
  const account=runWithMolisWorkHome(home,()=>createPersonalAccountHttp(native,{ready:retry=>settleAccount(retry),loginDelivered:()=>options.webSessions?.revokeScope(rootToken),status:()=>{
    let ready=false;try{activeLease?.assertCurrent();ready=!!activeLease&&!transition&&!transitionError;}catch{ /* Revocation is immediate, before asynchronous cleanup. */ }
    return {ready,switching:!!transition,...(activeSpaceId&&surfaces.get(activeSpaceId)?{viewScope:webPageScope(surfaces.get(activeSpaceId)!.token)}:{}),...(transitionError?{error:readErrorWord('common.error.account-not-ready')}:{})};
  }}));
  const mutations=new Map<string,LocalMutationState>();
  const surfaces=new Map<string,Surface>();
  const retiring=new Map<string,{home:string;disposed:Promise<void>;token:string;retry?:()=>void}>();
  let stopping=false;
  const syncs=new Map<string,{active:()=>boolean;service:Awaited<ReturnType<typeof createPersonalSync>>}>();
  const syncStarts=new Map<string,Promise<void>>();
  function isAccountReady(id:string):boolean{
    try{activeLease?.assertCurrent();return !!activeLease&&activeSpaceId===id&&!transition&&!transitionError;}catch{return false;}
  }
  async function releaseRetired(disposeCurrent=false):Promise<void>{
    if(disposeCurrent){
      for(const entry of [...surfaces.values()])retire(entry,true);
      for(const entry of [...retiring.values()])entry.retry?.();
    }
    await closeHostResourceSteps(new Set(),[...retiring.entries()].map(([id,entry])=>[id,()=>entry.disposed] as const),disposeCurrent);
    if(initializationFailure){await initializationFailure.close();initializationFailure=undefined;}
  }
  async function settleAccount(retry=false):Promise<void> {
    if(transition){await transition;return settleAccount(retry);}
    if(transitionError&&!retry)throw new Error('ACCOUNT_NOT_READY');
    const session=account.current(),identity=session?.auth.identity();
    const space=identity?personalStorageSpace(personalCloudConfig()!.authOrigin,identity.applicationId,identity.userId):null;
    try{activeLease?.assertCurrent();if(activeLease&&space?.spaceId===activeSpaceId&&!transitionError)return;}catch{ /* Close the revoked owner before selecting a successor. */ }
    const lease=session?.auth.accountLease();
    transition=(async()=>{
      transitionError=false;activeLease=undefined;activeSpaceId=undefined;
      for(const entry of syncs.values())entry.service?.close();syncs.clear();
      for(const entry of [...surfaces.values()])retire(entry);
      for(const entry of [...retiring.values()])entry.retry?.();
      await releaseRetired();
      if(stopping)throw new ActionError('actions.unavailable','the service is stopping',{text_key:'common.error.service-stopping'});
      if(!space||!session||!lease)return;
      lease.assertCurrent();
      let entry:Surface;
      try{entry=openSurface({space,directory:path.join(home,ACCOUNT_SPACES_DIRECTORY,space.spaceId),session});}
      catch(error){if(error instanceof Error&&'close' in error&&typeof error.close==='function')initializationFailure=error as import('./home-storage-lifetime.js').HomeInitializationFailure;throw error;}
      lease.assertCurrent();entry.users.set('current-account',()=>{try{lease.assertCurrent();return !stopping;}catch{return false;}});
      entry.finishBootstrap?.();activeLease=lease;activeSpaceId=space.spaceId;
    })().catch(error=>{transitionError=true;throw error;}).finally(()=>{transition=undefined;});
    return transition;
  }
  const syncFor=async(selected:ReturnType<typeof selection>,request:IncomingMessage)=>{
    if(selected.space.kind!=='personal'||!withCatalog)return null;
    const id=selected.space.spaceId;
    if(syncStarts.has(id))await syncStarts.get(id);
    const old=syncs.get(id);if(old?.active())return old.service;
    old?.service?.close();syncs.delete(id);
    // An expired login keeps its local space open but syncs nothing until the same person signs in again (BLIND-10).
    const auth=selected.session!.auth;
    if(auth.expired())return null;
    const owner=auth.accountLease(),lease={...owner,signal:AbortSignal.any([owner.signal,auth.cloudSignal()])};
    const active=()=>{try{lease.assertCurrent();return !stopping&&!lease.signal.aborted&&selection(request).space.spaceId===id;}catch{return false;}};
    const start=(async()=>{
      const entry=await surface(selected);attach(entry,request);const core=entry.server;
      const service=await createPersonalSync(selected.directory,selected.space,lease,core.withSyncCatalog??withCatalog,()=>{if(!active())throw new Error('SYNC_ACCOUNT_CHANGED');},core.discoverSync,core.projectSyncLifecycle,core.readSyncCatalog);
      if(!active()){service?.close();return;}
      syncs.set(id,{active,service});
      lease.signal.addEventListener('abort',()=>service?.close(),{once:true});
    })();
    syncStarts.set(id,start);try{await start;}finally{syncStarts.delete(id);}
    return syncs.get(id)?.service??null;
  };

  const selection=(request:IncomingMessage)=>{
    const session=account.context(request);
    const identity=session?.auth.identity();
    const space=identity
      ? personalStorageSpace(personalCloudConfig()!.authOrigin,identity.applicationId,identity.userId):local;
    const directory=space.kind==='local'?home:path.join(home,ACCOUNT_SPACES_DIRECTORY,space.spaceId);
    if(space.kind==='personal' && (options.localHost||options.databasePath))throw new Error('SPACE_FIXTURE_NOT_SUPPORTED');
    return {space,directory,session};
  };
  const surface=async(selected:ReturnType<typeof selection>):Promise<Surface>=>{
    if(selected.space.kind==='local')throw new ActionError('actions.forbidden','sign in to the current account first',{text_key:'common.error.account-session-expired'});
    await settleAccount();
    if(activeSpaceId!==selected.space.spaceId)throw new Error('SPACE_CHANGED');
    personalSurfaceLease(selected.space,selected.session);
    return openSurface(selected);
  };
  const tokenFor=(selected:ReturnType<typeof selection>)=>{
    const {directory,space}=selected;
    if(space.kind==='local')return rootToken;
    const lease=personalSurfaceLease(space,selected.session)!;
    // Account management remains available while its old business surface releases the Home.
    const known=surfaces.get(space.spaceId)??retiring.get(space.spaceId);
    if(known)return known.token;
    const issued=credentials.get(space.spaceId);if(issued?.signal===lease.signal)return issued.token;
    const spaces=path.join(home,ACCOUNT_SPACES_DIRECTORY);fs.mkdirSync(spaces,{recursive:true,mode:0o700});
    if(fs.realpathSync(spaces)!==path.join(fs.realpathSync(home),ACCOUNT_SPACES_DIRECTORY))throw new Error('SPACE_DIRECTORY_UNSAFE');
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    if(fs.realpathSync(directory)!==path.join(fs.realpathSync(spaces),space.spaceId))throw new Error('SPACE_DIRECTORY_UNSAFE');
    const token=bootstrapSpace(directory,space,undefined,()=>resolveWebControlToken({homeDirectory:directory,renew:true}));
    credentials.set(space.spaceId,{signal:lease.signal,token});return token;
  };
  const openSurface=(selected:ReturnType<typeof selection>):Surface=>{
    if(stopping)throw new Error('SPACE_CLOSED');
    let result=surfaces.get(selected.space.spaceId);
    if(result)return result;
    const {directory,space}=selected;
    const initialLease=personalSurfaceLease(space,selected.session);
    const coreOptions=space.kind==='local'?{...options,homeDirectory:directory}:{homeDirectory:directory};
    const token=tokenFor(selected);
    const core=runWithMolisWorkHome(directory,()=>createCore({...coreOptions,controlToken:token,webSessions:options.webSessions,accountRegistration:true,...(selected.session?{account:{environment:selected.session.auth.config,session:selected.session.auth.sessions}}:{}),mcpCredentialHomeDirectory:home,runtimeIntegrationService:options.runtimeIntegrationService,webServiceManager:options.webServiceManager,installationDiagnostics:options.installationDiagnostics,...(initialLease?{cloudImLease:initialLease,isNativeAccountRequest:request=>!!account.context(request,true),assertAccountCurrent:()=>{if(stopping)throw new ActionError("actions.unavailable","the service is stopping",{text_key:"common.error.service-stopping"});initialLease.assertCurrent();}}:{})}));
    core.address=address;
    result={home:directory,space,token,server:core,users:new Map(),connections:new Map(),responses:new Map()};
    if(space.kind==='personal'){
      const current=result;
      let bootstrapping=true;current.finishBootstrap=()=>{bootstrapping=false;};
      current.releaseAuthority=bindPersonalSpaceAuthority(directory,space.spaceId,()=>{
        if(stopping||surfaces.get(space.spaceId)!==current)throw new Error('REPLICA_ACCOUNT_MISMATCH');
        if([...current.users.values()].some(valid=>valid()))return;
        if(bootstrapping&&selected.session!.space==='account'){initialLease!.assertCurrent();return;}
        throw new Error('REPLICA_ACCOUNT_MISMATCH');
      });
    }
    surfaces.set(space.spaceId,result);
    return result;
  };
  const retire=(entry:Surface,graceful=false)=>{
    options.webSessions?.revokeScope(entry.token);
    entry.releaseAuthority?.();
    resetSecretStoreCache();
    surfaces.delete(entry.space.spaceId);
    disconnectSurface(entry,graceful);
    const disposed=closeSpaceSurface(entry.server);
    const retirement:{home:string;disposed:Promise<void>;token:string;retry?:()=>void}={home:entry.home,disposed,token:entry.token};
    retiring.set(entry.space.spaceId,retirement);
    void disposed.then(()=>{if(retiring.get(entry.space.spaceId)===retirement)retiring.delete(entry.space.spaceId);},()=>{retirement.retry=()=>retire(entry);});
  };
  const sweep=()=>{if(stopping)return; // Shutdown owns transport-first cleanup; account-switch sweeps must not close the Host early.
    for(const [id,entry] of syncs)if(!entry.active()){entry.service?.close();syncs.delete(id);}
    for(const entry of surfaces.values()){
      for(const [response,active] of entry.responses)if(!active())response.destroy();
      for(const [socket,active] of entry.connections)if(!active())socket.destroy();
      if(entry.space.kind==='local')continue;
      for(const [id,active] of entry.users)if(!active())entry.users.delete(id);
      if(!entry.users.size)retire(entry);
    }
  };
  const attach=(entry:Surface,request:IncomingMessage)=>{
    const selected=selection(request);
    if(entry.space.kind==='local')return ()=>selection(request).space.spaceId===entry.space.spaceId;
    if(selected.space.spaceId!==entry.space.spaceId)throw new Error('SPACE_CHANGED');
    const session=selected.session!;
    const lease=session.auth.accountLease();
    const valid=()=>{
      try {lease.assertCurrent();return selection(request).space.spaceId===entry.space.spaceId;}catch{return false;}
    };
    if(!entry.users.has(session.id)){
      entry.users.set(session.id,valid);
      lease.signal.addEventListener('abort',sweep,{once:true});
    }
    entry.finishBootstrap?.();
    return valid;
  };
  const stop=()=>{
    stopping=true;account.close();
    for(const entry of syncs.values())entry.service?.close();
    for(const entry of [...surfaces.values()]){
      entry.releaseAuthority?.();
      disconnectSurface(entry,true);
    }
  };
  const resume=async(request:IncomingMessage)=>{
    try{(await syncFor(selection(request),request))?.start();}
    catch{ /* Sync settings report the failure; unavailable sync must not prevent local work. */ }
  };
  const notifySyncChange=(spaceId:string):boolean=>{
    const sync=syncs.get(spaceId);
    if(!sync?.active())return false;
    sync.service?.notifyLocalChange();
    return true;
  };
  const copyContextFor = async (selected: SelectedSpace, request: IncomingMessage, response: ServerResponse) => {
    if (selected.space.kind !== 'personal' || !withCatalog || !selected.session) return null;
    if (account.preparing()) throw new ActionError('actions.conflict', 'the old page is still saving its unsaved content', { text_key: 'common.error.account-switching' });
    const entry = await surface(selected);
    const valid = attach(entry, request);
    if (!valid()) throw new ActionError('actions.forbidden', 'the account or space changed; preview again', { text_key: 'common.error.account-changed' });
    if (response.destroyed || response.writableEnded) throw new ActionError('actions.forbidden', 'the request was closed', { text_key: 'common.error.cancelled' });
    entry.responses.set(response, valid);
    response.once('close', () => entry.responses.delete(response));
    const identity = selected.session.auth.identity();
    if (!identity) return null;
    const targetSpaceId = selected.space.spaceId;
    const targetWithCatalog = entry.server.withSyncCatalog ?? withCatalog;
    return {
      sourceHome: home,
      targetHome: entry.home,
      targetSpaceId,
      actorId: identity.userId,
      sourceWithCatalog: withCatalog,
      targetWithCatalog,
      authorize: () => {
        if (stopping) throw new ActionError('actions.unavailable', 'the service is stopping', { text_key: 'common.error.service-stopping' });
        if (account.preparing()) throw new ActionError('actions.conflict', 'the old page is still saving its unsaved content', { text_key: 'common.error.account-switching' });
        if (!valid() || surfaces.get(targetSpaceId) !== entry) {
          throw new ActionError('actions.forbidden', 'the account or space changed; preview again', { text_key: 'common.error.account-changed' });
        }
      },
    };
  };
  const isSpaceTransitioning=()=>Boolean(transition)||account.preparing()||retiring.size>0;
  return {home,native,account,rootToken,tokenFor,mutations,surface,selection,attach,sweep,syncFor,copyContextFor,resume,notifySyncChange,surfaces,retiring,stop,settleAccount,releaseRetired,isAccountReady,isSpaceTransitioning,activeSurface:()=>activeSpaceId?surfaces.get(activeSpaceId):undefined,isStopping:()=>stopping};
}

async function closeSpaceSurface(core: SpaceWebSurface):Promise<void> {
  await new Promise<void>((resolve,reject)=>core.close(error=>{
    if(error && (error as NodeJS.ErrnoException).code!=='ERR_SERVER_NOT_RUNNING')reject(error);else resolve();
  }));
  await core.spaceDisposed;
}

function bindSpaceSockets(server:http.Server,sessions:WebSessions,{surface,selection,attach,account}:Pick<ReturnType<typeof createSpaceContext>,'surface'|'selection'|'attach'|'account'>):void {
  server.on('upgrade',(request,socket,head)=>{
    void (async()=>{try{
      if(!requestHost(request)){
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();return;
      }
      const entry=await surface(selection(request));
      sessions.bind(request, entry.token);
      // The socket's own guard (webSocketAuthority) holds the account session open with the page session, never this entry.
      renewOnWebSessionUse(request,connection=>account.renew(request,connection));
      const valid=attach(entry,request);
      if(!valid())throw new Error('SPACE_CHANGED');
      entry.connections.set(socket,valid);socket.once('close',()=>entry.connections.delete(socket));
      entry.server.emit('upgrade',request,socket,head);
    }catch{socket.destroy();}})();
  });
}

const ACCOUNT_PAGE_CSP = "default-src 'self'; img-src 'self' data: blob: https://*.googleusercontent.com https://avatars.githubusercontent.com; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";

function respondAccountPreparation(response:ServerResponse,render?:()=>string):void {
  if(!render){sendLocalWebJson(response,409,{error:readErrorWord('common.error.account-switching')});return;}
  response.writeHead(409,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff','referrer-policy':'no-referrer',Refresh:'1'});
  response.end(render());
}

/** One public listener. Each scope owns its Host, databases, caches and timers.
 * Child servers are in-process dispatchers: no extra port and no browser-selected Home.
 */
export function createSpaceWebServer(options:WebServerOptions,createCore:(options:WebServerOptions)=>SpaceWebSurface,withCatalog?:LocalWebCatalogRunner,accountEntry?:{
  render(token:string,request:IncomingMessage,url:URL,message?:string):string;
  renderSameOriginEntry():string;
  asset(request:IncomingMessage,response:ServerResponse,url:URL):boolean|Promise<true>;
}):http.Server {
  installHostUiText();
  let server:http.Server;
  const sessions = new WebSessions(resolveConfiguredHome(options.homeDirectory));
  // The installation login response must survive retirement of the previous business Home.
  const loginSessions = new WebSessions(resolveConfiguredHome(options.homeDirectory) + ":installation-login");
  options = { ...options, webSessions: sessions };
  const {home,native,account,rootToken,tokenFor,mutations,surface,selection,attach,sweep,syncFor,copyContextFor,resume,notifySyncChange,surfaces,retiring,stop,settleAccount,releaseRetired,isAccountReady,isSpaceTransitioning,activeSurface,isStopping}=createSpaceContext(options,createCore,withCatalog,()=>server?.address()??null);
  const rootMaintenance=new Set<Promise<void>>();
  let timer:ReturnType<typeof setInterval>|undefined, shutdown:(()=>Promise<void>)|undefined;
  try {
    server=trackHostListener(http.createServer((request,response)=>{
    const requestLocale=resolveWebLocale(request.headers.cookie,request.headers['accept-language']);
    void withWebSessionRequest(request, () => runWithLocale(requestLocale, () => runWithMolisWorkHome(home,async()=>{
      try {
        if(isStopping()){sendLocalWebJson(response,503,{error:readErrorWord('common.error.service-stopping')});return;}
        const url=parseLocalRequestUrl(request.url);
        if(refuseForeignRequest(request,response))return;
        if (!url) {
          sendLocalWebJson(response, 400, { code: 'host.request_path_invalid', error: readErrorWord('common.error.invalid') });
          return;
        }
        // External top-level links first enter this origin without any session or account action.
        // The resulting same-origin navigation can then obtain the normal cookie-bound page proof.
        if(accountEntry&&url.pathname==='/'&&request.method==='GET'&&request.headers['sec-fetch-site']==='cross-site'&&request.headers['sec-fetch-dest']==='document'&&request.headers.origin===undefined){
          response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff','referrer-policy':'no-referrer'});
          response.end(accountEntry.renderSameOriginEntry());return;
        }
        // CLI/MCP have no browser cookies. Only an already-open, authenticated
        // personal Host can be reached with its exact Home id and private token.
        const gatewayHome=request.headers['x-molis-work-home-id'];
        const internal=url.pathname===ACTION_GATEWAY_PATH;
        if(url.pathname==='/health'){
          const entry=[...surfaces.values()].find(item=>actionGatewayHomeId(item.home)===gatewayHome&&isAccountReady(item.space.spaceId));
          const scoped=gatewayHome&&gatewayHome!==actionGatewayHomeId(home);
          const knownScoped=scoped
            ? ([...surfaces.values()].find(item=>actionGatewayHomeId(item.home)===gatewayHome)
              ?? [...retiring.values()].find(item=>actionGatewayHomeId(item.home)===gatewayHome))
            : undefined;
          // A space switch or an account change in progress counts as work: quitting then asks first (D-40 B).
          let rootInFlight=0;
          for(const state of mutations.values())if(state==='in_flight')rootInFlight+=1;
          const activeWork=[...surfaces.values()].reduce((sum,item)=>sum+(item.server.activeWorkCount?.()??0),0)+Math.max(rootInFlight,rootMaintenance.size)+Math.max(retiring.size,isSpaceTransitioning()?1:0);
          sendWebHealth(response,scoped&&!entry?503:200,{status:scoped&&!entry?'starting':'ok',process_id:process.pid,service_process_id:serviceProcessId(),desktop_tui:true,active_work:activeWork,space_transitioning:isSpaceTransitioning(),account_required:!entry},entry?.token??knownScoped?.token??rootToken,url.searchParams.get('challenge'));return;
        }
        // The gateway addressed to the installation itself (no Home id, or the root Home's): only the installation's own two operations,
        // attaching a new process to the current account and snapshotting the installation Home. Any other operation has no Host here.
        // The operation is named in a header, so each one's own checks run before anything of the body is read.
        const rootGateway=url.pathname===ACTION_GATEWAY_PATH&&(!gatewayHome||gatewayHome===actionGatewayHomeId(home));
        const gatewayOperation=rootGateway?actionGatewayOperation(request):null;
        if(rootGateway&&gatewayOperation==='account.connect'){
          if(!native(request)){refuseLocalWebRequest(response);return;}
          if(!authorizeLocalWebRequest(request,response,url,rootToken,mutations))return;
          if(request.method!=='POST'){sendLocalWebJson(response,405,{error:readErrorWord('common.error.method-not-allowed')});return;}
          if(account.preparing()){sendLocalWebJson(response,409,{error:readErrorWord('common.error.account-busy')});return;}
          // This native attachment is an explicit retry; ordinary business traffic never retries a failed handoff.
          try{await account.restore();await settleAccount(true);}catch(error){sendLocalWebRefusal(response,error);return;}
          const session=account.current();
          if(!session){sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-session-expired')});return;}
          const selected=selection(request),entry=surfaces.get(selected.space.spaceId);
          if(!entry||!isAccountReady(entry.space.spaceId)){sendLocalWebJson(response,503,{error:readErrorWord('common.error.account-not-ready')});return;}
          sendLocalWebJson(response,200,{homeDirectory:entry.home,controlToken:entry.token});return;
        }
        if(internal&&account.preparing()){sendLocalWebJson(response,409,{error:readErrorWord('common.error.account-switching')});return;}
        if(rootGateway){
          if(!authorizeLocalWebRequest(request,response,url,rootToken,mutations))return;
          if(request.method!=='POST'){sendLocalWebJson(response,405,{error:readErrorWord('common.error.method-not-allowed')});return;}
          if(gatewayOperation!=='home.snapshot'){refuseLocalWebRequest(response);return;}
          const pending=serveHomeSnapshot(request,response,()=>readActionGatewayBody(request,'home.snapshot'),home,options.localHost??null);
          rootMaintenance.add(pending);
          try{await pending;}finally{rootMaintenance.delete(pending);}
          return;
        }
        if (internal && gatewayHome && gatewayHome !== actionGatewayHomeId(home)) {
          const entry = [...surfaces.values()].find(item => actionGatewayHomeId(item.home) === gatewayHome);
          const active = () => !!entry && [...entry.users.values()].some(valid => valid());
          if (entry && active() && controlTokenMatches(entry.token, request.headers['x-molis-work-control-token'])) {
            entry.responses.set(response, active);
            response.once('close', () => entry.responses.delete(response));
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method ?? '')) {
              response.once('finish', () => {
                if (response.statusCode >= 200 && response.statusCode < 300 && active()) {
                  notifySyncChange(entry.space.spaceId);
                }
              });
            }
            entry.server.emit('request', request, response);
            return;
          }
          // A valid root credential may reach its own gate, which reports the Home mismatch.
          // An unknown/retired space credential still gets only the opaque control refusal.
          refuseLocalWebRequest(response);
          return;
        }
        const selected=selection(request);
        renewOnWebSessionUse(request,connection=>account.renew(request,connection));
        let token=selected.space.kind==='local'?rootToken:tokenFor(selected);
        const callback=url.pathname==='/account/callback';
        // Protocol markers only route the request; the selected Home verifies the pending attempt.
        const unifiedCallback=callback&&(url.searchParams.has('transactionId')||url.searchParams.has('result'));
        const installationProtocol=account.protocol.owns(request,url)||(url.pathname.startsWith('/api/account/')&&request.headers['x-molis-account-login']!==undefined);
        const installationEntry=request.method==='GET'&&!!accountEntry&&account.protocol.entry(url);
        const protocolToken=installationProtocol&&request.headers['x-molis-work-page-session']!==undefined?rootToken:token;
        (installationEntry||installationProtocol?loginSessions:sessions).bind(request,installationEntry?rootToken:protocolToken,response);
        const accountPath=installationProtocol||url.pathname.startsWith('/api/personal/')||url.pathname==='/account'||(callback&&!unifiedCallback);
        const address=server.address();
        const origin=loopbackOrigin(address&&typeof address==='object'?address.port:DEFAULT_HOST_PORT);
        if(accountEntry?.asset(request,response,url))return;
        if(installationEntry&&accountEntry){response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff'});response.end(accountEntry.render(webPageToken(request),request,url));return;}
        if (url.pathname.startsWith('/api/sync')) {
          const expectedSpace = request.headers['x-molis-sync-space'];
          if (expectedSpace && expectedSpace !== selected.space.spaceId) {
            sendLocalWebJson(response, 409, { error: readErrorWord('common.error.account-changed') });
            return;
          }
          if (!webRequestAuthenticated(request, token)) {
            sendLocalWebJson(response, 403, { error: readErrorWord('common.error.account-changed') });
            return;
          }
          if (!authorizeLocalWebRequest(request, response, url, token, mutations)) return;
          if (url.pathname.startsWith('/api/sync/copy/') && account.preparing()) {
            respondAccountPreparation(response);
            return;
          }
          await serveSpaceSync({
            request,
            response,
            url,
            local: selected.space.kind === 'local',
            expired: () => Boolean(selected.session?.auth.expired()),
            service: () => syncFor(selected, request),
            copy: () => copyContextFor(selected, request, response),
          });
          if (request.method === 'POST' && url.pathname === '/api/sync/copy/execute' && response.statusCode === 200 && selected.space.kind === 'personal') {
            const targetSpaceId = selected.space.spaceId;
            if (!notifySyncChange(targetSpaceId)) {
              void resume(request).then(() => { notifySyncChange(targetSpaceId); });
            }
          }
          return;
        }
        if(accountPath){
          if(!authorizeLocalWebRequest(request,response,url,native(request)||controlTokenMatches(rootToken,request.headers['x-molis-work-control-token'])?rootToken:protocolToken,mutations))return;
          if(!await (installationProtocol?account.protocol.handle(request,response,url):account(request,response,url,origin,webPageToken(request),'')))sendLocalWebJson(response,404,{error:readErrorWord('common.error.endpoint-not-found')});
          if (url.pathname === '/api/personal/logout' && response.statusCode === 200) revokeWebSession(request);
          sweep();await resume(request);return;
        }
        if(selected.space.kind==='local'){
          if(unifiedCallback){
            const entry=activeSurface();
            if(entry&&!account.preparing()&&dispatchNativeAccountCallback(request,response,url,entry,()=>isAccountReady(entry.space.spaceId)))return;
            refuseLocalWebRequest(response);return;
          }
          if(request.method==='GET'&&!url.pathname.startsWith('/api/')&&accountEntry){url.searchParams.delete('accountLogin');response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff'});response.end(accountEntry.render(webPageToken(request),request,url));}
          else sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-session-expired')});
          return;
        }
        if(account.preparing()){respondAccountPreparation(response,request.method==='GET'&&!url.pathname.startsWith('/api/')&&accountEntry?()=>accountEntry.render(webPageToken(request),request,url,readErrorWord('common.error.account-switching')):undefined);return;}
        if(!isAccountReady(selected.space.spaceId))await settleAccount();
        token=tokenFor(selected);
        if(url.pathname==='/api/spaces'){
          if(!authorizeLocalWebRequest(request,response,url,token,mutations))return;
          if(request.method!=='GET'){sendLocalWebJson(response,405,{error:readErrorWord('common.error.method-not-allowed')});return;}
          const identity=selected.session?.auth.identity();
          const personal=identity?personalStorageSpace(personalCloudConfig()!.authOrigin,identity.applicationId,identity.userId):null;
          sendLocalWebJson(response,200,{current:selected.space,spaces:personal?[personal]:[]});return;
        }
        // A stale page cannot use another scope's control token, including on GET APIs.
        const supplied=request.headers['x-molis-work-control-token'];
        if(supplied&&!controlTokenMatches(token,supplied)){
          // Preserve the existing forbidden-mutation contract. Stale reads get
          // an explicit conflict instead of loading another space into the UI.
          if (['GET','HEAD'].includes(request.method??'')) sendLocalWebJson(response,409,{code:'space.changed',error:readErrorWord('common.error.account-changed')});
          else refuseLocalWebRequest(response);
          return;
        }
        // Dispatch an open Home without yielding, so the core's synchronous
        // request guards run before the HTTP parser continues with the body.
        const entry=surfaces.get(selected.space.spaceId)??await surface(selected),valid=attach(entry,request);
        dispatchPersonalSurface(entry,request,response,url,valid,notifySyncChange);
        // Do not yield before the core's synchronous HTTP guards (including malformed mutation bodies).
        void resume(request);
      }catch(error){
        if(!response.headersSent&&error instanceof ActionError){sendLocalWebRefusal(response,error);return;}
        if(!response.headersSent){
          const fallbackUrl = parseLocalRequestUrl(request.url);
          if(request.method==='GET'&&fallbackUrl&&!fallbackUrl.pathname.startsWith('/api/')&&accountEntry){response.writeHead(503,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff'});response.end(accountEntry.render(webPageToken(request),request,fallbackUrl,readErrorWord('common.error.account-not-ready')));}
          else sendLocalWebJson(response,503,{code:'space.unavailable',error:readErrorWord('common.error.account-not-ready')});
        }
        else response.destroy();
      }finally{
        finalizeLocalMutation(response,mutations);
      }
    })));
  }));
  bindSpaceSockets(server,sessions,{surface,selection,attach,account});
  attachHostPresence(server,home);
  timer=setInterval(sweep,1000);timer.unref();
  shutdown=awaitWebServerShutdown(server,()=>{clearInterval(timer);sessions.close();loginSessions.close();stop();},
    async () => {
      await Promise.allSettled([...rootMaintenance]);
      await releaseRetired(true);
      await account.drained();
    });
  return server;
  } catch(error){
    throw retainInitializationCleanup(error,async()=>{
      clearInterval(timer);stop();
      if(shutdown)await shutdown();else if(server)await closeSpaceSurface(server);

    },'web_initialization_cleanup_failed');
  }
}
