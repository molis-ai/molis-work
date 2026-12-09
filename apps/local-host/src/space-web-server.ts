import { WebSessions, webBrowserReadAuthenticated, webRequestAuthenticated, webPageToken, webPageScope, withWebSessionRequest, revokeWebSession, renewOnWebSessionUse, webSurfaceSession } from "./web-sessions.js";
import { bindTeamAi } from "./team-ai.js";
import { handleTeamAiHttp } from "./team-ai-http.js";
import { handleTeamMemoryHttp } from "./team-memory-http.js";
import { attachHostPresence } from "./host-endpoint.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { awaitWebServerShutdown } from "./web-server-close.js";
import { WEB_ACCOUNT_COOKIE, type WebAccountSession } from "./personal-web-sessions.js";
import { prepareMemoryHome, preflightMemoryHome } from "./memory/memory-initialization.js";
import { bindPersonalSpaceAuthority } from './personal-space-authority.js';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import type { Duplex } from 'node:stream';
import { ensureStorageSpace, runWithMolisWorkHome, type StorageSpace } from '@molis-ai/molis-work-storage';
import { createPersonalAccountHttp } from './personal-http.js';
import { createPersonalNativeSession } from './personal-native-session.js';
import type { PersonalAccountLease } from './personal-auth.js';
import { accountSpace, listTeamSpaces, nextCachedTeam, prepareReplicaHome, readTeamStatus, replicaHome, TeamAccessRevoked, TeamSeatUnconfirmed } from './team-spaces.js';
import { markTeamRevoked, resumeTeamEvictions } from './team-revocation.js';
import { controlTokenMatches, resolveWebControlToken, sendWebHealth } from './web-control-token.js';
import { shouldNotifySync, authorizeLocalWebRequest, finalizeLocalMutation, parseLocalRequestUrl, refuseForeignRequest, refuseLocalWebRequest, requestHost, sendLocalWebJson, sendLocalWebRefusal, type LocalMutationState } from './web-http.js';
import type { WebServerOptions } from './web-types.js';
import { PLUGIN_INSTALL_PATH } from './plugin-install-gateway.js';
import { ACCOUNT_CONNECT_PATH } from './resident-account-connection.js';
import { MCP_CONTEXT_PATH } from './mcp-context-envelope.js';
import { handleHomeMaintenanceHttp, HOME_MAINTENANCE_PATH } from './home-maintenance-gateway.js';
import { MANAGEMENT_ACTION_PATH } from './management-action-client.js';
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from './action-gateway.js';
import { PluginRealtimeRooms } from './plugin-realtime.js';
import { cloudServiceEndpoint } from './cloud-service-endpoint.js';
import { createPersonalSync } from './personal-sync.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import {serveSpaceSync} from './space-sync-http.js';
import { revokeCachedTeamIm } from './cloud-im-client.js';
import { homeSqlitePath, readStorageSpace } from '@molis-ai/molis-work-storage';
import { checkTeamCopyAccess } from './team-project-copy.js';
import { projectCopyContent } from './personal-copy-content.js';
import { resolveConfiguredHome } from "./product-home.js";
import { acquireUpgradedHomeOwner, closeHostResourceSteps, ensureHomeStorageOwner, retainInitializationCleanup } from './home-storage-lifetime.js';
import { trackHostListener } from './host-endpoints.js';
import { serviceProcessId } from './web-runtime-settings.js';
import { installHostUiText } from './ui-text-provider.js';
import { readErrorWord } from './ui-error-words.js';
import { resolveWebLocale, runWithLocale } from './web-locale.js';

interface Surface {
  home:string; space:StorageSpace; token:string; server:SpaceWebSurface; readOnly():boolean; teamRealtime?: PluginRealtimeRooms;
  releaseAuthority?:()=>void;
  finishBootstrap?:()=>void;
  users:Map<string,()=>boolean>; connections:Map<Duplex,()=>boolean>; responses:Map<ServerResponse,()=>boolean>;
}

function disconnectSurface(entry:Surface,graceful=false){
  for(const response of entry.responses.keys())if(!graceful||response.headersSent&&!response.writableEnded)response.destroy();
  for(const socket of entry.connections.keys())socket.destroy();
}

function refuseTeamWrite(response: ServerResponse) {
  sendLocalWebJson(response,409,{code:'TEAM_SYNC_READ_ONLY',error:readErrorWord('common.error.sync-read-only')});
}

/** The action gateways resolve their operation against the Host's live action availability policy. */
function readOnlyBusinessRequest(method: string|undefined, path: string) {
  if(method==='GET'||method==='HEAD')return true;
  // The legacy UI uses POST for the room lookup. Only the bound project's lookup is a read.
  if (method==='POST' && /^\/projects\/([^/]+)\/api\/cloud-im\/projects\/\1\/room$/u.test(path)) return true;
  const route=path.replace(/^\/projects\/[^/]+(?=\/api\/)/u,'');
  return method==='POST' && (route===ACTION_GATEWAY_PATH || route==='/api/host/plugin-page-actions'
    || route==='/api/host/plugin-pages' || route==='/api/host/plugin-page-check' || route==='/api/host/plugin-page-files' || route==='/api/host/plugin-page-drafts' || route==='/api/host/plugin-realtime'
    || route==='/api/search/query' || route==='/api/search/references' || route==='/api/search/open')
    || method==='DELETE' && /^\/api\/host\/plugin-pages\/[^/]+$/u.test(route);
}

function dispatchPersonalSurface(entry:Surface,request:IncomingMessage,response:ServerResponse,url:URL,valid:()=>boolean,notify:(space:string)=>void){
  entry.responses.set(response,valid);
  response.once('close',()=>entry.responses.delete(response));
  if(!valid()){sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-changed')});return;}
  if(entry.readOnly()&&!readOnlyBusinessRequest(request.method,url.pathname)){refuseTeamWrite(response);return;}
  if(!url.pathname.startsWith('/api/sync')&&['POST','PUT','PATCH','DELETE'].includes(request.method??'')){
    // Sync routes are dispatched before this point. Covers Web API, MCP HTTP, and action mutations.
    response.once('finish',()=>{
      if(shouldNotifySync(response)&&valid())notify(entry.space.spaceId);
    });
  }
  entry.server.emit('request',request,response);
}

type SelectedSpace = { space:StorageSpace; directory:string; session:WebAccountSession|null };

export interface SpaceWebSurface extends http.Server {
  /** Resolves after the runtime and background writers have released their Home. */
  spaceDisposed?:Promise<void>;
  storageOwner?():import('@molis-ai/molis-work-storage').StorageOwner;
  projectSyncLifecycle?:import('./project-deletion-service.js').ProjectDeletionService;
  withSyncCatalog?:LocalWebCatalogRunner;
  readSyncCatalog?:import('./personal-runtime-sync-authority.js').SyncCatalogReader;
  discoverSync?(authorize:()=>void, cold?: Set<string>):Promise<readonly import('@molis-ai/molis-work-module-sync-replication').SyncRegistration[]>;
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
  if (space.kind === 'local') return undefined;
  if (!session || session.space !== 'account') throw new Error('SPACE_CHANGED');
  const lease = session.auth.accountLease();
  lease.assertCurrent();
  if (accountSpace(lease, space.teamId ?? undefined).spaceId !== space.spaceId) throw new Error('SPACE_CHANGED');
  return lease;
}

/** The initial writes, including credentials, must pass the same Home ownership and restore gates as the resident Host. */
function bootstrapSpace<T>(directory:string, expected:StorageSpace|undefined, host:WebServerOptions['localHost'], open:(space:StorageSpace)=>T):T {
  let owner;
  try { owner=host ? ensureHomeStorageOwner(host,directory,preflightMemoryHome) : acquireUpgradedHomeOwner(directory,preflightMemoryHome,expected); }
  catch(error){
    if(host && error instanceof ActionError && error.code==='actions.home_mismatch')throw new ActionError('actions.scope_mismatch','不能把个人规划服务绑定到其他 Home',{cause:error});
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
  let transition:Promise<void>|undefined, transitionError:string|undefined;
  let activeLease:import('./personal-auth.js').PersonalAccountLease|undefined;
  let activeSpaceId:string|undefined;
  let teamChoice: {id: string; owner: AbortSignal; readOnly:boolean; observation:number} | undefined;
  const selectedAccountSpace = (lease: PersonalAccountLease) => accountSpace(lease, teamChoice?.owner === lease.signal ? teamChoice.id : undefined);
  const unmarked = new Map<string,string>();
  let inactiveRecovery:Promise<void>|undefined, recoveryRetry:AbortSignal|undefined;
  let nextTeamCheck=0, lastCachedTeam='', checkActiveNext=true, checkingTeam=false;
  let statusInFlight: {choice:NonNullable<typeof teamChoice>; promise:Promise<void>} | undefined;
  const credentials=new Map<string,{signal:AbortSignal;token:string}>();
  let initializationFailure:import('./home-storage-lifetime.js').HomeInitializationFailure|undefined;
  const account=runWithMolisWorkHome(home,()=>createPersonalAccountHttp(native,{ready:retry=>settleAccount(retry),selectSpace,refreshTeam,loginDelivered:()=>options.webSessions?.revokeScope(rootToken),status:()=>{
    let ready=false;try{activeLease?.assertCurrent();ready=!!activeLease&&!transition&&!transitionError;}catch{ /* Revocation is immediate, before asynchronous cleanup. */ }
    return {ready,switching:!!transition,teamSpace:!!activeLease && teamChoice?.owner===activeLease.signal,...(activeSpaceId&&surfaces.get(activeSpaceId)?{viewScope:webPageScope(surfaces.get(activeSpaceId)!.token)}:{}),...(transitionError?{error:transitionError}:{})};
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
      await inactiveRecovery?.catch(()=>undefined);
      for(const entry of [...surfaces.values()])retire(entry,true);
      for(const entry of [...retiring.values()])entry.retry?.();
    }
    await closeHostResourceSteps(new Set(),[...retiring.entries()].map(([id,entry])=>[id,()=>entry.disposed] as const),disposeCurrent);
    if(initializationFailure){await initializationFailure.close();initializationFailure=undefined;}
  }
  async function settleAccount(retry=false, force=false):Promise<void> {
    if(transition){await transition;return settleAccount(retry,force);}
    if(transitionError&&!retry)throw new Error(transitionError);
    const session=account.current(),lease=session?.auth.accountLease();
    const space=lease?selectedAccountSpace(lease):null;
    try{activeLease?.assertCurrent();if(!force&&activeLease&&space?.spaceId===activeSpaceId&&!transitionError)return;}catch{ /* Close the revoked owner before selecting a successor. */ }
    // A second window can observe revocation before the initiating logout finishes.
    // Its return to the device must join the same cleanup, never retire a newly reopened Home.
    if(!session&&!activeLease&&!retiring.size&&!transitionError&&!initializationFailure)return;
    transition=(async()=>{
      transitionError=undefined;activeLease=undefined;activeSpaceId=undefined;
      for(const entry of syncs.values())entry.service?.close();syncs.clear();
      if(inactiveRecovery)await inactiveRecovery.catch(()=>undefined);
      for(const entry of [...surfaces.values()])retire(entry);
      for(const entry of [...retiring.values()])entry.retry?.();
      await releaseRetired();
      if(stopping)throw new ActionError('actions.unavailable','服务正在关闭。');
      if(!space||!session||!lease)return;
      lease.assertCurrent();
      let entry:Surface;
      try{
        const directory=replicaHome(home,lease,space);
        const personalHome=replicaHome(home,lease,accountSpace(lease));
        if(fs.existsSync(personalHome)) {
          prepareReplicaHome(home,personalHome);
          try { await recoverMarked(lease); recoveryRetry=undefined; }
          catch(error) { recoveryRetry=lease.signal; throw error; }
          lease.assertCurrent();
          if(selectedAccountSpace(lease).spaceId!==space.spaceId)throw new Error('SPACE_CHANGED');
        }
        entry=openSurface({space,directory,session});
      }
      catch(error){if(error instanceof Error&&'close' in error&&typeof error.close==='function')initializationFailure=error as import('./home-storage-lifetime.js').HomeInitializationFailure;throw error;}
      lease.assertCurrent();entry.users.set('current-account',()=>{try{lease.assertCurrent();return !stopping;}catch{return false;}});
      entry.finishBootstrap?.();activeLease=lease;activeSpaceId=space.spaceId;
    })().catch(error=>{transitionError='账号环境尚未就绪，请重试。';throw error;}).finally(()=>{transition=undefined;});
    return transition;
  }
  async function recoverMarked(lease: PersonalAccountLease) {
    const personal=accountSpace(lease), personalHome=replicaHome(home,lease,personal);
    for(const [teamHome,ownerHome] of unmarked) if(ownerHome===personalHome) {
      markTeamRevoked({teamHome,personalHome,userId:lease.userId,assertCurrent:lease.assertCurrent});
      unmarked.delete(teamHome);
    }
    const personalOwner=surfaces.get(personal.spaceId)?.server.storageOwner?.();
    await resumeTeamEvictions({personalHome,personalOwner,userId:lease.userId,assertCurrent:lease.assertCurrent});
  }
  async function handleRevocation(lease: PersonalAccountLease, space: StorageSpace) {
    lease.assertCurrent();
    const teamHome=replicaHome(home,lease,space), personalHome=replicaHome(home,lease,accountSpace(lease));
    if(space.teamId && fs.existsSync(homeSqlitePath(personalHome,'home'))) {
      const personal=accountSpace(lease);
      if(fs.realpathSync(personalHome)!==personalHome || readStorageSpace(personalHome)?.spaceId!==personal.spaceId) throw new Error('SPACE_OWNERSHIP_MISMATCH');
      if (surfaces.has(personal.spaceId)) revokeCachedTeamIm(personalHome,space.teamId);
      else bootstrapSpace(personalHome,personal,undefined,()=>revokeCachedTeamIm(personalHome,space.teamId!));
    }
    if(!fs.existsSync(teamHome))return;
    unmarked.set(teamHome,personalHome);
    const selected=selectedAccountSpace(lease).spaceId===space.spaceId;
    if(selected) {teamChoice=undefined;recoveryRetry=lease.signal;}
    try {
      markTeamRevoked({teamHome,personalHome,userId:lease.userId,assertCurrent:lease.assertCurrent});
      unmarked.delete(teamHome);
    } finally {
      if(selected) {
        const recovery=settleAccount(true,true);
        account.revokeSpacePages();
        await recovery;
      } else if(!transition) {
        await recoverInactive(lease);
      }
    }
  }
  async function recoverInactive(lease:PersonalAccountLease) {
    if(inactiveRecovery)return inactiveRecovery;
    const pending=recoverMarked(lease);
    inactiveRecovery=pending;
    try {await pending;} finally {if(inactiveRecovery===pending)inactiveRecovery=undefined;}
  }
  async function checkOneReplica(lease:PersonalAccountLease) {
    // Resume an interrupted Shelf export even if the team was subsequently re-enabled.
    await recoverInactive(lease).catch(()=>undefined);
    lease.assertCurrent();
    if(stopping || transition || activeLease?.signal!==lease.signal)return;
    const selected=selectedAccountSpace(lease);
    const active=selected.kind==='team';
    if(active && checkActiveNext) {
      checkActiveNext=false;
      await refreshTeam(lease);
      return;
    }
    checkActiveNext=true;
    const candidate=nextCachedTeam(home,lease,lastCachedTeam,active ? selected.spaceId : undefined);
    if(candidate) {
      lastCachedTeam=candidate.id;
      if(candidate.space)await checkedTeamStatus(lease,candidate.space);
    } else if(active)await refreshTeam(lease);
  }
  function observeTeamMode(choice: NonNullable<typeof teamChoice>, spaceId: string, readOnly: boolean) {
    if (choice !== teamChoice || choice.readOnly===readOnly)return;
    choice.readOnly=readOnly;
    surfaces.get(spaceId)?.teamRealtime?.refreshMode();
    if(readOnly) {
      const entry=surfaces.get(spaceId);
      if(entry) {
        for(const socket of entry.connections.keys())socket.destroy();
        for(const response of entry.responses.keys()) {
          const request=response.req, url=parseLocalRequestUrl(request.url);
          if(url && !readOnlyBusinessRequest(request.method,url.pathname))response.destroy();
        }
      }
    }
  }
  async function checkedTeamStatus(lease: PersonalAccountLease, space: StorageSpace) {
    const choice = teamChoice?.owner===lease.signal && teamChoice.id===space.teamId ? teamChoice : undefined;
    const observation = choice ? ++choice.observation : 0;
    const updateMode = (readOnly: boolean) => {
      if(choice && choice===teamChoice && choice.observation===observation)observeTeamMode(choice,space.spaceId,readOnly);
    };
    try {
      const status = await readTeamStatus(lease, space.teamId!);
      updateMode(status.readOnly);
      return status;
    }
    catch (error) {
      if (error instanceof TeamAccessRevoked) await handleRevocation(lease, space);
      else if (error instanceof TeamSeatUnconfirmed) updateMode(true);
      throw error;
    }
  }
  async function refreshTeam(lease: PersonalAccountLease) {
    const choice=teamChoice;
    if(!choice || choice.owner !== lease.signal)return;
    if(statusInFlight?.choice===choice)return statusInFlight.promise;
    const pending=checkedTeamStatus(lease,accountSpace(lease,choice.id)).then(()=>undefined);
    statusInFlight={choice,promise:pending};
    try {await pending;} finally {if(statusInFlight?.promise===pending)statusInFlight=undefined;}
  }
  async function selectSpace(lease: PersonalAccountLease, teamId: string|null, assertPrepared:()=>void) {
    lease.assertCurrent();
    const status=teamId===null ? null : await checkedTeamStatus(lease, accountSpace(lease, teamId));
    assertPrepared();
    teamChoice = status ? {id:status.teamId,owner:lease.signal,readOnly:status.readOnly,observation:0} : undefined;
    try { await settleAccount(true); }
    catch (error) { teamChoice = undefined; await settleAccount(true); throw error; }
  }
  const syncFor=async(selected:ReturnType<typeof selection>,request:IncomingMessage)=>{
    if(selected.space.kind==='local'||!withCatalog)return null;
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
      const service=await createPersonalSync(selected.directory,selected.space,lease,core.withSyncCatalog??withCatalog,()=>{if(!active())throw new Error('SYNC_ACCOUNT_CHANGED');},core.discoverSync,core.projectSyncLifecycle,core.readSyncCatalog,
        selected.space.kind==='team' ? () => handleRevocation(owner,selected.space) : undefined,
        () => {
          const choice=teamChoice;
          if(choice?.owner===owner.signal && choice.id===selected.space.teamId) {
            choice.observation++;
            observeTeamMode(choice,id,true);
          }
        });
      if(!active()){service?.close();return;}
      syncs.set(id,{active,service});
      lease.signal.addEventListener('abort',()=>service?.close(),{once:true});
    })();
    syncStarts.set(id,start);try{await start;}finally{syncStarts.delete(id);}
    return syncs.get(id)?.service??null;
  };

  const selection=(request:IncomingMessage)=>{
    const session=account.context(request);
    const lease=session?.auth.accountLease();
    const space=lease ? selectedAccountSpace(lease) : local;
    const directory=lease ? replicaHome(home,lease,space) : home;
    if(space.kind!=='local' && (options.localHost||options.databasePath))throw new Error('SPACE_FIXTURE_NOT_SUPPORTED');
    return {space,directory,session};
  };
  const surface=async(selected:ReturnType<typeof selection>):Promise<Surface>=>{
    if(selected.space.kind==='local'){
      if(transition||activeLease||retiring.size)await settleAccount();
      if(stopping||transitionError||activeLease||account.current()||retiring.size)throw new Error('SPACE_CHANGED');
      return openSurface(selected);
    }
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
    prepareReplicaHome(home,directory);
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
    const readOnly=()=>space.kind==='team' && (!teamChoice || teamChoice.owner!==initialLease?.signal || teamChoice.id!==space.teamId || teamChoice.readOnly);
    const teamRealtime = initialLease && selected.session && space.kind === 'team' && space.teamId
      ? new PluginRealtimeRooms(() => {
        const auth = selected.session!.auth, endpoint = cloudServiceEndpoint();
        initialLease.assertCurrent();
        if (!endpoint || stopping || auth.expired() || !isAccountReady(space.spaceId)
          || selectedAccountSpace(initialLease).spaceId !== space.spaceId) throw new Error('SPACE_CHANGED');
        return { endpoint, teamId: space.teamId!, lease: { ...initialLease,
          signal: AbortSignal.any([initialLease.signal, auth.cloudSignal()]) } };
      }, readOnly)
      : undefined;
    const core=runWithMolisWorkHome(directory,()=>createCore({...coreOptions,controlToken:token,teamReadOnly:readOnly,teamRealtime,webSessions:options.webSessions,accountRegistration:space.kind!=='local',localWorkbench:space.kind==='local',...(selected.session?{account:{environment:selected.session.auth.config,session:selected.session.auth.sessions}}:{}),mcpCredentialHomeDirectory:home,runtimeIntegrationService:options.runtimeIntegrationService,webServiceManager:options.webServiceManager,installationDiagnostics:options.installationDiagnostics,...(initialLease?{cloudImLease:initialLease,isNativeAccountRequest:request=>!!account.context(request,true),assertAccountCurrent:()=>{if(stopping)throw new ActionError("actions.unavailable","服务正在关闭。");initialLease.assertCurrent();if(selectedAccountSpace(initialLease).spaceId!==space.spaceId)throw new Error('SPACE_CHANGED');}}:{})}));
    core.address=address;
    result={home:directory,space,token,server:core,readOnly,teamRealtime,users:new Map(),connections:new Map(),responses:new Map()};
    if(space.kind!=='local'){
      const current=result;
      let bootstrapping=true;current.finishBootstrap=()=>{bootstrapping=false;};
      const release=bindPersonalSpaceAuthority(directory,space.spaceId,()=>{
        if(stopping||surfaces.get(space.spaceId)!==current)throw new Error('REPLICA_ACCOUNT_MISMATCH');
        if([...current.users.values()].some(valid=>valid()))return;
        if(bootstrapping&&selected.session!.space==='account'){initialLease!.assertCurrent();return;}
        throw new Error('REPLICA_ACCOUNT_MISMATCH');
      });
      const releaseAi = space.kind === 'team' && space.teamId && initialLease ? bindTeamAi(directory, {
        lease: initialLease, teamId: space.teamId, assertCurrent: () => {
          initialLease.assertCurrent();
          if (!webSurfaceSession() || stopping || surfaces.get(space.spaceId) !== current ||
            selectedAccountSpace(initialLease).spaceId !== space.spaceId) throw new ActionError("actions.forbidden", "团队 AI 需要当前发起人的页面授权");
        },
      }) : undefined;
      current.releaseAuthority=()=>{releaseAi?.();release();};
    }
    surfaces.set(space.spaceId,result);
    return result;
  };
  const retire=(entry:Surface,graceful=false)=>{
    credentials.delete(entry.space.spaceId);
    options.webSessions?.revokeScope(entry.token);
    entry.releaseAuthority?.();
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
  const sweepTeams=()=>{
    if(stopping||checkingTeam||transition||Date.now()<nextTeamCheck)return;
    const lease=activeLease??(transitionError?account.current()?.auth.accountLease():undefined);
    if(!lease || transitionError && recoveryRetry!==lease.signal)return;
    nextTeamCheck=Date.now()+30_000;
    checkingTeam=true;
    const check=transitionError?settleAccount(true):checkOneReplica(lease);
    void check.catch(()=>{ /* Inconclusive status and incomplete exports are retried on the next sweep. */ })
      .finally(()=>{checkingTeam=false;});
  };
  const attach=(entry:Surface,request:IncomingMessage)=>{
    const selected=selection(request);
    if(entry.space.kind==='local')return ()=>!stopping && surfaces.get(entry.space.spaceId)===entry &&
      !account.current() && selection(request).space.spaceId===entry.space.spaceId;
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
    if (selected.space.kind === 'local' || !withCatalog || !selected.session) return null;
    if (account.preparing()) throw new ActionError('actions.conflict', '正在处理旧页面的未保存内容，请稍候。');
    const entry = await surface(selected);
    const valid = attach(entry, request);
    if (!valid()) throw new ActionError('actions.forbidden', '账号或空间已切换，请重新预览。');
    if (response.destroyed || response.writableEnded) throw new ActionError('actions.forbidden', '请求已关闭。');
    entry.responses.set(response, valid);
    response.once('close', () => entry.responses.delete(response));
    const identity = selected.session.auth.identity();
    if (!identity) return null;
    const targetSpaceId = selected.space.spaceId;
    const targetWithCatalog = entry.server.withSyncCatalog ?? withCatalog;
    const lease=selected.session.auth.accountLease();
    const teamId=selected.space.teamId;
    const personal=accountSpace(lease);
    const sourceHome=teamId ? replicaHome(home,lease,personal) : home;
    if(teamId && (!entry.server.readSyncCatalog || fs.realpathSync(sourceHome)!==sourceHome)) throw new Error('SPACE_DIRECTORY_UNSAFE');
    const team=teamId ? {id:teamId,sourceSpaceId:personal.spaceId,admit:(bytes:number,plugins:boolean)=>checkTeamCopyAccess(lease,teamId,bytes,plugins)} : undefined;
    if(team) await team.admit(0,false);
    const content=entry.server.readSyncCatalog ? projectCopyContent({sourceHome,personalSourceSpaceId:team?.sourceSpaceId,targetHome:entry.home,targetSpaceId,
      sourceWithCatalog:withCatalog,targetCatalog:entry.server.readSyncCatalog}) : {};
    return {
      sourceHome, team,
      targetHome: entry.home,
      targetSpaceId,
      actorId: identity.userId,
      sourceWithCatalog: withCatalog,
      targetWithCatalog,
      ...content,
      quota:async()=>{const service=await syncFor(selected,request);return await service?.readQuotaObservation()??null;},
      authorize: () => {
        if (team && entry.readOnly()) throw new Error('TEAM_SYNC_READ_ONLY');
        if (response.destroyed || response.writableEnded) throw new ActionError('actions.forbidden', '请求已关闭。');
        if (stopping) throw new ActionError('actions.unavailable', '服务正在关闭。');
        if (account.preparing()) throw new ActionError('actions.conflict', '正在处理旧页面的未保存内容，请稍候。');
        if (!valid() || surfaces.get(targetSpaceId) !== entry) {
          throw new ActionError('actions.forbidden', '账号或空间已切换，请重新预览。');
        }
      },
    };
  };
  const isSpaceTransitioning=()=>Boolean(transition)||account.preparing()||retiring.size>0;
  return {home,native,account,rootToken,tokenFor,mutations,surface,selection,attach,sweep,sweepTeams,syncFor,copyContextFor,resume,notifySyncChange,surfaces,retiring,stop,settleAccount,checkedTeamStatus,releaseRetired,isAccountReady,isSpaceTransitioning,activeSurface:()=>activeSpaceId?surfaces.get(activeSpaceId):undefined,isStopping:()=>stopping};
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
      if(entry.readOnly()) {
        const body=JSON.stringify({code:'TEAM_SYNC_READ_ONLY',error:readErrorWord('common.error.sync-read-only')});
        socket.end('HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nContent-Length: '+Buffer.byteLength(body)+'\r\nConnection: close\r\n\r\n'+body);
        return;
      }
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
  render(token:string,request:IncomingMessage,url:URL,message?:string,methods?:readonly string[]):string;
  renderSameOriginEntry():string;
  asset(request:IncomingMessage,response:ServerResponse,url:URL):boolean|Promise<true>;
}):http.Server {
  installHostUiText();
  let server:http.Server;
  const sessions = new WebSessions(resolveConfiguredHome(options.homeDirectory));
  // The installation login response must survive retirement of the previous business Home.
  const loginSessions = new WebSessions(resolveConfiguredHome(options.homeDirectory) + ":installation-login");
  options = { ...options, webSessions: sessions };
  const {home,native,account,rootToken,tokenFor,mutations,surface,selection,attach,sweep,sweepTeams,syncFor,copyContextFor,resume,notifySyncChange,surfaces,retiring,stop,settleAccount,checkedTeamStatus,releaseRetired,isAccountReady,isSpaceTransitioning,activeSurface,isStopping}=createSpaceContext(options,createCore,withCatalog,()=>server?.address()??null);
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
        const internal=[ACTION_GATEWAY_PATH,HOME_MAINTENANCE_PATH,MCP_CONTEXT_PATH,MANAGEMENT_ACTION_PATH,PLUGIN_INSTALL_PATH,'/api/settings/demo'].includes(url.pathname);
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
        if(url.pathname===ACCOUNT_CONNECT_PATH){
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
        if (url.pathname === HOME_MAINTENANCE_PATH && (!gatewayHome || gatewayHome === actionGatewayHomeId(home))) {
          if (!authorizeLocalWebRequest(request, response, url, rootToken, mutations)) return;
          const pending = handleHomeMaintenanceHttp(request, response, url, home, options.localHost ?? null).then(() => undefined);
          rootMaintenance.add(pending);
          try {
            await pending;
          } finally {
            rootMaintenance.delete(pending);
          }
          return;
        }
        if (internal && gatewayHome && gatewayHome !== actionGatewayHomeId(home)) {
          const entry = [...surfaces.values()].find(item => actionGatewayHomeId(item.home) === gatewayHome);
          const active = () => !!entry && [...entry.users.values()].some(valid => valid());
          if (entry && active() && controlTokenMatches(entry.token, request.headers['x-molis-work-control-token'])) {
            if(entry.readOnly()&&!readOnlyBusinessRequest(request.method,url.pathname)){refuseTeamWrite(response);return;}
            entry.responses.set(response, active);
            response.once('close', () => entry.responses.delete(response));
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method ?? '')) {
              response.once('finish', () => {
                if (shouldNotifySync(response) && active()) {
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
        const idleEntry=selected.space.kind==='local'&&url.pathname==='/'&&url.searchParams.get('accountEntry')==='1'&&!url.searchParams.has('accountLogin');
        const installationEntry=request.method==='GET'&&!!accountEntry&&(idleEntry||account.protocol.entry(url));
        const entryRequest=(url.pathname==='/api/personal/login'&&url.searchParams.get('entry')==='1') ||
          (selected.space.kind==='local'&&url.pathname==='/api/personal/login-cancel');
        const protocolToken=installationProtocol&&request.headers['x-molis-work-page-session']!==undefined?rootToken:token;
        // A directly rendered browser form uses the revocable root page proof. A separate login
        // window keeps its own proof while the old Home retires. Never accept a business scope here.
        const proofScope=installationEntry||entryRequest?rootToken:protocolToken;
        if ((entryRequest||installationProtocol) && request.headers['x-molis-work-page-session']!==undefined) {
          sessions.bind(request,rootToken);
          if(!webRequestAuthenticated(request,rootToken))loginSessions.bind(request,rootToken,response);
        } else (installationEntry||installationProtocol||entryRequest?loginSessions:sessions).bind(request,proofScope,response);
        const accountPath=installationProtocol||url.pathname.startsWith('/api/personal/')||['/account','/welcome'].includes(url.pathname)||(callback&&!unifiedCallback);
        const address=server.address();
        const origin=`http://127.0.0.1:${address&&typeof address==='object'?address.port:4173}`;
        if(accountEntry?.asset(request,response,url))return;
        if(installationEntry&&accountEntry){response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff'});response.end(accountEntry.render(webPageToken(request),request,url,undefined,account.cachedCapabilities()?.methods));return;}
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
            spaceId: selected.space.spaceId,
            local: selected.space.kind === 'local',
            team: selected.space.kind === 'team',
            readOnly: () => surfaces.get(selected.space.spaceId)?.readOnly()===true,
            expired: () => Boolean(selected.session?.auth.expired()),
            service: () => syncFor(selected, request),
            copy: () => copyContextFor(selected, request, response),
          });
          if (request.method === 'POST' && url.pathname === '/api/sync/copy/execute' && response.statusCode === 200 && selected.space.kind !== 'local') {
            const targetSpaceId = selected.space.spaceId;
            if (selected.space.kind==='team') {
              void syncFor(selected, request).then(service=>service?.run()).catch(()=>undefined);
            } else if (!notifySyncChange(targetSpaceId)) {
              void resume(request).then(() => { notifySyncChange(targetSpaceId); });
            }
          }
          return;
        }
        if(accountPath){
          if(!authorizeLocalWebRequest(request,response,url,entryRequest||native(request)||controlTokenMatches(rootToken,request.headers['x-molis-work-control-token'])?rootToken:protocolToken,mutations))return;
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
          // A different browser cannot borrow a signed-in installation or fall through to local files.
          // Only the native bootstrap may reattach a saved desktop owner.
          const documentRequest=request.method==='GET'&&!url.pathname.startsWith('/api/');
          const needsOwner=account.current() || (documentRequest && url.searchParams.get('desktop')==='1' && account.hasStoredOwner());
          if(needsOwner||url.searchParams.has('accountLogin')){
            if(documentRequest&&accountEntry){url.searchParams.delete('accountLogin');response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff'});response.end(accountEntry.render(webPageToken(request),request,url,undefined,account.cachedCapabilities()?.methods));}
            else sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-session-expired')});
            return;
          }
          // The installation protocol above is the sole authority for signing in. Never open a
          // second account session manager or expose local business APIs to an unbound request.
          if(url.pathname.startsWith('/api/account/') || (url.pathname.startsWith('/api/') &&
            !webRequestAuthenticated(request,rootToken) && !webBrowserReadAuthenticated(request,rootToken))){
            sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-session-expired')});return;
          }
        }
        if(account.preparing()){respondAccountPreparation(response,request.method==='GET'&&!url.pathname.startsWith('/api/')&&accountEntry?()=>accountEntry.render(webPageToken(request),request,url,readErrorWord('common.error.account-switching')):undefined);return;}
        if(selected.space.kind!=='local'&&!isAccountReady(selected.space.spaceId))await settleAccount();
        token=tokenFor(selected);
        if (url.pathname === '/api/team-ai' || url.pathname === '/api/team-memory' || url.pathname.startsWith('/api/team-memory/')) {
          const page = webSurfaceSession();
          if (!selected.session || selected.space.kind !== 'team' || !selected.space.teamId || !page || !webRequestAuthenticated(request, token)) {
            refuseLocalWebRequest(response); return;
          }
          if (!authorizeLocalWebRequest(request, response, url, token, mutations)) return;
          const entry = await surface(selected);
          const valid = attach(entry, request);
          const lease = selected.session.auth.accountLease();
          const authority = {lease, teamId: selected.space.teamId, assertCurrent: () => {
            page.throwIfAborted();
            lease.assertCurrent();
            if (isStopping() || !valid()) throw new ActionError('actions.forbidden', '团队空间已切换');
          }};
          authority.assertCurrent();
          if (url.pathname === '/api/team-ai') await handleTeamAiHttp(request, response, authority, home, entry.home, page);
          else await handleTeamMemoryHttp(request, response, url, authority);
          return;
        }
        if(url.pathname==='/api/spaces'){
          if(!authorizeLocalWebRequest(request,response,url,token,mutations))return;
          if(request.method!=='GET'){sendLocalWebJson(response,405,{error:readErrorWord('common.error.method-not-allowed')});return;}
          if (url.searchParams.get('view') !== 'teams' || !selected.session) {
            sendLocalWebJson(response,200,{current:selected.space,spaces:[selected.space]});return;
          }
          if (!webRequestAuthenticated(request,token)) { refuseLocalWebRequest(response); return; }
          const lease=selected.session.auth.accountLease();
          const [status,teams]=await Promise.allSettled([
            selected.space.kind==='team'?checkedTeamStatus(lease,selected.space):Promise.resolve(null),
            listTeamSpaces(selected.session),
          ]);
          if(status.status==='rejected' && status.reason instanceof TeamAccessRevoked) {
            sendLocalWebJson(response,403,{code:status.reason.code,error:readErrorWord('common.error.account-changed')});return;
          }
          lease.assertCurrent();
          if(selection(request).space.spaceId!==selected.space.spaceId)throw new Error('SPACE_CHANGED');
          sendLocalWebJson(response,200,{current:selected.space,teams:teams.status==='fulfilled'?teams.value:[],
            seatUnconfirmed:status.status==='rejected' && status.reason instanceof TeamSeatUnconfirmed,
            status:status.status==='fulfilled'?status.value:null,unavailable:status.status==='rejected'||teams.status==='rejected'});return;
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
  timer=setInterval(()=>{sweep();sweepTeams();},1000);timer.unref();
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
