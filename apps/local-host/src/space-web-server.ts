import { WebSessions, webBrowserReadAuthenticated, webRequestAuthenticated, webPageToken, webPageScope, withWebSessionRequest, revokeWebSession, renewOnWebSessionUse, webSurfaceSession } from "./web-sessions.js";
import { attachHostPresence } from "./host-endpoint.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { awaitWebServerShutdown } from "./web-server-close.js";
import { WEB_ACCOUNT_COOKIE, type WebAccountSession } from "./personal-web-sessions.js";
import { prepareMemoryHome, preflightMemoryHome } from "./memory/memory-initialization.js";
import { bindPersonalSpaceAuthority } from './personal-space-authority.js';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import fs from 'node:fs';
import { ensureStorageSpace, resetSecretStoreCache, runWithMolisWorkHome, type StorageSpace, type StorageOwner } from '@molis-ai/molis-work-storage';
import { createPersonalAccountHttp, type SpaceTarget } from './personal-http.js';
import { createPersonalNativeSession } from './personal-native-session.js';
import type { PersonalAccountLease } from './personal-auth.js';
import { accountReplicaHome, accountSpace, listTeamSpaces, nextCachedTeam, prepareAccountReplicaHome, readTeamStatus, TeamAccessRevoked, TeamSeatUnconfirmed } from './team-spaces.js';
import { markTeamRevoked, resumeTeamEvictions } from './team-revocation.js';
import { cloudServiceEndpoint } from './cloud-service-endpoint.js';
import { PluginRealtimeRooms } from './plugin-realtime.js';
import { bindTeamAi } from './team-ai.js';
import { bindManagedAccount } from './managed-models.js';
import { bindTeamCatalogAuthority } from './team-catalog-access.js';
import { handleTeamAiHttp } from './team-ai-http.js';
import { handleTeamMemoryHttp } from './team-memory-http.js';
import { controlTokenMatches, resolveWebControlToken, sendWebHealth } from './web-control-token.js';
import { shouldNotifySync, authorizeLocalWebRequest, finalizeLocalMutation, parseLocalRequestUrl, refuseForeignRequest, refuseLocalWebRequest, requestHost, sendLocalWebJson, sendLocalWebRefusal, type LocalMutationState } from './web-http.js';
import type { WebServerOptions } from './web-types.js';
import { serveHomeSnapshot } from './home-maintenance-gateway.js';
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from './action-gateway.js';
import { actionGatewayOperation, readActionGatewayBody } from './action-gateway-http.js';
import { createPersonalSync } from './personal-sync.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import {serveSpaceSync} from './space-sync-http.js';
import { resolveConfiguredHome } from "./product-home.js";
import { acquireHomeOwner, closeHostResourceSteps, ensureHomeStorageOwner, retainInitializationCleanup } from './home-storage-lifetime.js';
import { trackHostListener } from './host-endpoints.js';
import { serviceProcessId } from './web-runtime-settings.js';
import { installHostUiText } from './ui-text-provider.js';
import { readErrorWord } from './ui-error-words.js';
import { resolveWebLocale, runWithLocale } from './web-locale.js';

interface Surface {
  home:string; space:StorageSpace; token:string; server:SpaceWebSurface;
  readOnly():boolean;
  owner?: AbortSignal;
  teamRealtime?: PluginRealtimeRooms;
  releaseAuthority?:()=>void;
  finishBootstrap?:()=>void;
  users:Map<string,()=>boolean>; connections:Map<Duplex,()=>boolean>; responses:Map<ServerResponse,()=>boolean>;
}

function disconnectSurface(entry:Surface,graceful=false){
  for(const response of entry.responses.keys())if(!graceful||response.headersSent&&!response.writableEnded)response.destroy();
  for(const socket of entry.connections.keys())socket.destroy();
}

function disconnectTeamWriters(entry: Surface) {
  for (const socket of entry.connections.keys()) socket.destroy();
  for (const response of entry.responses.keys()) {
    if (!['GET', 'HEAD'].includes(response.req.method ?? '')) response.destroy();
  }
}

function refuseTeamWrite(entry: Surface, request: IncomingMessage, response: ServerResponse, url: URL): boolean {
  if (!entry.readOnly() || ['GET', 'HEAD'].includes(request.method ?? '')) return false;
  const route = url.pathname.replace(/^\/projects\/[^/]+(?=\/api\/)/u,'');
  if (request.method === 'POST') {
    // Both catalog commands confirm the current entitlement before writing.
    if (route === '/api/settings/projects' || /^\/api\/settings\/projects\/[^/]+\/rename$/u.test(route)) return false;
    // The unified action gateway checks the actual operation before invoking an effect.
    if (route === ACTION_GATEWAY_PATH && ['discover', 'discoverOne', 'invoke'].includes(actionGatewayOperation(request) ?? '')) return false;
    if (['/api/host/plugin-page-actions','/api/host/plugin-pages','/api/host/plugin-page-check','/api/host/plugin-page-files',
      '/api/host/plugin-page-drafts','/api/host/plugin-realtime','/api/search/query','/api/search/references','/api/search/open',
      '/api/assistant/composer-draft'].includes(route)) return false;
    if (/^\/projects\/([^/]+)\/api\/cloud-im\/projects\/\1\/room$/u.test(url.pathname)) return false;
  }
  if (request.method === 'DELETE' && /^\/api\/host\/plugin-pages\/[^/]+$/u.test(route)) return false;
  sendLocalWebJson(response,409,{code:'TEAM_SYNC_READ_ONLY',error:readErrorWord('common.error.sync-read-only')});
  return true;
}

function dispatchPersonalSurface(entry:Surface,request:IncomingMessage,response:ServerResponse,url:URL,valid:()=>boolean,notify:(space:string)=>void){
  entry.responses.set(response,valid);
  response.once('close',()=>entry.responses.delete(response));
  if(!valid()){sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-changed')});return;}
  if(refuseTeamWrite(entry,request,response,url))return;
  if(!url.pathname.startsWith('/api/sync')&&['POST','PUT','PATCH','DELETE'].includes(request.method??'')){
    // Sync routes are dispatched before this point. Covers Web API, MCP HTTP, and action mutations.
    response.once('finish',()=>{
      if(response.statusCode>=200&&response.statusCode<300&&valid())notify(entry.space.spaceId);
    });
  }
  entry.server.emit('request',request,response);
}

type SelectedSpace = { space:StorageSpace; directory:string; session:WebAccountSession|null; lease:PersonalAccountLease|undefined };

export interface SpaceWebSurface extends http.Server {
  /** Resolves after the runtime and background writers have released their Home. */
  spaceDisposed?:Promise<void>;
  storageOwner?():StorageOwner;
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

const spaceChangedError = (message = 'SPACE_CHANGED') =>
  new ActionError('space.changed', message, { kind: 'conflict', text_key: 'common.error.account-changed' });

/** A delayed surface open must not borrow a newer account's lease for an older selected directory. */
function accountSurfaceLease(home: string, {space,directory,session,lease}: SelectedSpace) {
  if (space.kind === 'local' && !session && !lease && directory===home) return undefined;
  if (!lease || !session || session.space !== 'account' || session.auth.accountLease().signal!==lease.signal)
    throw spaceChangedError();
  lease.assertCurrent();
  if(space.kind==='local') {
    if(directory!==home)throw new Error('SPACE_CHANGED');
    return lease;
  }
  if (accountSpace(lease, space.teamId ?? undefined).spaceId !== space.spaceId || accountReplicaHome(home,lease,space)!==directory)
    throw spaceChangedError();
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
  let activeLease:PersonalAccountLease|undefined;
  let activeSpaceId:string|undefined;
  let spaceRevision=0;
  let teamChoice: { owner: AbortSignal; id: string; status: TeamSpaceStatus | null; check?: Promise<void> } | undefined;
  let nextTeamCheck = 0, lastCachedTeam = "", checkActiveNext = true, checkingTeams = false;
  let inactiveRecovery: Promise<void> | undefined;
  const unmarked = new Map<string, string>();
  const selectedAccountSpace = (lease: PersonalAccountLease):StorageSpace => account.localSelected(lease) ? local : accountSpace(lease, teamChoice?.owner===lease.signal ? teamChoice.id : undefined);
  const credentials=new Map<string,{signal:AbortSignal;token:string}>();
  let initializationFailure:import('./home-storage-lifetime.js').HomeInitializationFailure|undefined;
  const account:ReturnType<typeof createPersonalAccountHttp>=runWithMolisWorkHome(home,()=>createPersonalAccountHttp(native,{ready:retry=>settleAccount(retry),selectSpace,refreshTeam,loginDelivered:()=>options.webSessions?.revokeScope(rootToken),status:()=>{
    let ready=false;try{activeLease?.assertCurrent();ready=!!activeLease&&!transition&&!transitionError;}catch{ /* Revocation is immediate, before asynchronous cleanup. */ }
    const owner=account.current();
    return {ready,switching:!!transition,localSpace:!!owner&&account.localSelected(owner.auth.accountLease()),teamSpace:!!activeLease&&teamChoice?.owner===activeLease.signal,
      ...(activeSpaceId&&surfaces.get(activeSpaceId)?{viewScope:webPageScope(surfaces.get(activeSpaceId)!.token)}:{}),...(transitionError?{error:readErrorWord('common.error.account-not-ready')}:{})};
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
      if(inactiveRecovery)await inactiveRecovery.catch(()=>undefined);
      for(const entry of [...surfaces.values()])retire(entry,true);
      for(const entry of [...retiring.values()])entry.retry?.();
    }
    await closeHostResourceSteps(new Set(),[...retiring.entries()].map(([id,entry])=>[id,()=>entry.disposed] as const),disposeCurrent);
    if(initializationFailure){await initializationFailure.close();initializationFailure=undefined;}
  }
  async function settleAccount(retry=false, prepared?:Surface):Promise<void> {
    if(transition){await transition;return settleAccount(retry);}
    if(transitionError&&!retry)throw new Error('ACCOUNT_NOT_READY');
    const session=account.current(),lease=session?.auth.accountLease();
    if(teamChoice?.owner!==lease?.signal)teamChoice=undefined;
    const space=lease?selectedAccountSpace(lease):null;
    try{activeLease?.assertCurrent();if(activeLease&&space?.spaceId===activeSpaceId&&!transitionError)return;}catch{ /* Close the revoked owner before selecting a successor. */ }
    // A second window can observe revocation before the initiating logout finishes.
    // Its return to the device must join the same cleanup, never retire a newly reopened Home.
    if(!session&&!activeLease&&!retiring.size&&!transitionError&&!initializationFailure)return;
    transition=(async()=>{
      spaceRevision++;transitionError=false;activeLease=undefined;activeSpaceId=undefined;
      for(const entry of syncs.values())entry.service?.close();syncs.clear();
      if(inactiveRecovery)await inactiveRecovery.catch(()=>undefined);
      for(const entry of [...surfaces.values()])if(entry!==prepared)retire(entry);
      for(const entry of [...retiring.values()])entry.retry?.();
      await releaseRetired();
      if(stopping)throw new ActionError('actions.unavailable','the service is stopping',{text_key:'common.error.service-stopping'});
      if(!space||!session||!lease)return;
      lease.assertCurrent();
      let entry:Surface;
      try{
        if(!prepared&&space.kind!=='local')await recoverMarked(lease);
        lease.assertCurrent();
        if(selectedAccountSpace(lease).spaceId!==space.spaceId)throw spaceChangedError();
        entry=prepared??openSurface({space,directory:space.kind==='local'?home:accountReplicaHome(home,lease,space),session,lease});
      }
      catch(error){if(error instanceof Error&&'close' in error&&typeof error.close==='function')initializationFailure=error as import('./home-storage-lifetime.js').HomeInitializationFailure;throw error;}
      lease.assertCurrent();entry.users.set('current-account',()=>{try{lease.assertCurrent();return !stopping&&selectedAccountSpace(lease).spaceId===space.spaceId;}catch{return false;}});
      entry.finishBootstrap?.();activeLease=lease;activeSpaceId=space.spaceId;
    })().catch(error=>{transitionError=true;throw error;}).finally(()=>{transition=undefined;});
    return transition;
  }
  async function selectSpace(lease: PersonalAccountLease, target: SpaceTarget, assertPrepared: () => void) {
    const teamId = target.kind==='team' ? target.teamId : null;
    let status: TeamSpaceStatus | null = null;
    if(teamId!==null) {
      try{status=await readTeamStatus(lease,teamId);}
      catch(error){
        if(error instanceof TeamAccessRevoked)await handleRevocation(lease,accountSpace(lease,teamId));
        throw error;
      }
    }
    if(target.kind!=='local'){
      if(initializationFailure){await initializationFailure.close();initializationFailure=undefined;}
      await recoverInactive(lease);
    }
    assertPrepared();
    const session=account.current();
    if(!session || transition || activeLease?.signal!==lease.signal)throw new Error('SPACE_CHANGED');
    const previous=teamChoice, wasLocal=account.localSelected(lease);
    const space=target.kind==='local'?local:accountSpace(lease,teamId??undefined);
    if(activeSpaceId===space.spaceId)return;
    // Open the target before retiring this lease's current Home. Until open succeeds no
    // page proof is revoked, so a failed open can resume the existing drafts and Host.
    const directory=space.kind==='local'?home:accountReplicaHome(home,lease,space);
    let prepared:Surface;
    account.selectLocal(lease,target.kind==='local');
    teamChoice=status?{owner:lease.signal,id:status.teamId,status}:undefined;
    try {
      prepared=openSurface({space,directory,session,lease});
    } catch(error) {
      account.selectLocal(lease,wasLocal);
      teamChoice=previous;
      credentials.delete(space.spaceId);
      if(error instanceof Error&&'close' in error&&typeof error.close==='function'){
        initializationFailure=error as import('./home-storage-lifetime.js').HomeInitializationFailure;
        await initializationFailure.close();
        initializationFailure=undefined;
      }
      throw error;
    }
    nextTeamCheck=Date.now()+30_000;
    prepared.users.set('current-account',()=>!lease.signal.aborted && selectedAccountSpace(lease).spaceId===space.spaceId);
    await settleAccount(true,prepared);
    lease.assertCurrent();
  }
  async function refreshTeam(lease: PersonalAccountLease, afterPending = false): Promise<void> {
    const choice = teamChoice;
    if (!choice || choice.owner !== lease.signal) return;
    if (choice.check) {
      if (!afterPending) return choice.check;
      // A response requested before a room reported withdrawal may still show the old grants.
      await choice.check.catch(()=>undefined);
      if (teamChoice !== choice || lease.signal.aborted) return;
      return refreshTeam(lease);
    }
    const refresh = async () => {
      try {
        const status = await readTeamStatus(lease, choice.id);
        if (teamChoice !== choice) return;
        const entry = surfaces.get(selectedAccountSpace(lease).spaceId);
        const wasReadOnly = choice.status?.readOnly !== false;
        choice.status = status;
        if (entry && status.readOnly !== wasReadOnly) {
          entry.teamRealtime?.refreshMode();
          if(status.readOnly)disconnectTeamWriters(entry);
        }
      } catch (error) {
        if (teamChoice !== choice || lease.signal.aborted) return;
        if (error instanceof TeamAccessRevoked) {
          await handleRevocation(lease,accountSpace(lease,choice.id));
          return;
        }
        if (error instanceof TeamSeatUnconfirmed) {
          const entry = surfaces.get(selectedAccountSpace(lease).spaceId);
          choice.status = null;
          if (entry) { entry.teamRealtime?.refreshMode();disconnectTeamWriters(entry); }
        }
        throw error;
      }
    };
    choice.check = refresh().finally(() => { choice.check = undefined; });
    return choice.check;
  }
  async function recoverMarked(lease: PersonalAccountLease) {
    const personal = accountSpace(lease), personalHome = accountReplicaHome(home,lease,personal);
    if(!fs.existsSync(personalHome))return;
    prepareAccountReplicaHome(home,personalHome);
    const recovery = {personalHome,userId:lease.userId,assertCurrent:lease.assertCurrent};
    for(const [teamHome, ownerHome] of unmarked) {
      if(ownerHome!==personalHome)continue;
      markTeamRevoked({...recovery,teamHome});
      unmarked.delete(teamHome);
    }
    const personalOwner = surfaces.get(personal.spaceId)?.server.storageOwner?.();
    await resumeTeamEvictions({...recovery,personalOwner});
  }
  async function recoverInactive(lease: PersonalAccountLease) {
    if(inactiveRecovery)return inactiveRecovery;
    const pending = recoverMarked(lease);
    inactiveRecovery = pending;
    try { await pending; } finally { if(inactiveRecovery===pending)inactiveRecovery=undefined; }
  }
  async function handleRevocation(lease: PersonalAccountLease, space: StorageSpace) {
    lease.assertCurrent();
    const teamHome = accountReplicaHome(home,lease,space), personalHome = accountReplicaHome(home,lease,accountSpace(lease));
    const selected = selectedAccountSpace(lease).spaceId===space.spaceId;
    if(selected)teamChoice=undefined;
    try {
      if(fs.existsSync(teamHome)){
        unmarked.set(teamHome,personalHome);
        markTeamRevoked({teamHome,personalHome,userId:lease.userId,assertCurrent:lease.assertCurrent});
        unmarked.delete(teamHome);
      }
    } finally {
      if(selected) {
        account.revokeSpacePages(lease);
        await settleAccount(true);
      } else if(!transition)await recoverInactive(lease);
    }
  }
  async function checkTeamReplicas(lease: PersonalAccountLease) {
    await recoverInactive(lease);
    lease.assertCurrent();
    if(stopping||transition||activeLease?.signal!==lease.signal)return;
    const selected = selectedAccountSpace(lease);
    if(selected.kind==='team'&&checkActiveNext) {
      checkActiveNext=false;
      await refreshTeam(lease);
      return;
    }
    checkActiveNext=true;
    const candidate=nextCachedTeam(home,lease,lastCachedTeam,selected.kind==='team'?selected.spaceId:undefined);
    if(candidate) {
      lastCachedTeam=candidate.id;
      if(candidate.space?.teamId) {
        try { await readTeamStatus(lease,candidate.space.teamId); }
        catch(error) { if(error instanceof TeamAccessRevoked)await handleRevocation(lease,candidate.space); }
      }
    } else if(selected.kind==='team')await refreshTeam(lease);
  }
  const syncFor=async(selected:ReturnType<typeof selection>,request:IncomingMessage)=>{
    if(selected.space.kind==='local'||!withCatalog)return null;
    const id=selected.space.spaceId;
    if(syncStarts.has(id))await syncStarts.get(id);
    if(!selected.current())throw new Error('SYNC_ACCOUNT_CHANGED');
    const old=syncs.get(id);if(old?.active())return old.service;
    old?.service?.close();syncs.delete(id);
    // An expired login keeps its local space open but syncs nothing until the same person signs in again (BLIND-10).
    const auth=selected.session!.auth;
    if(auth.expired())return null;
    const owner=accountSurfaceLease(home,selected)!,lease={...owner,signal:AbortSignal.any([owner.signal,auth.cloudSignal()])};
    const active=()=>{try{lease.assertCurrent();return !lease.signal.aborted&&selected.current();}catch{return false;}};
    const start=(async()=>{
      const entry=await surface(selected);attach(entry,request);const core=entry.server;
      const check=()=>{if(!active())throw new Error('SYNC_ACCOUNT_CHANGED');};
      const service=await createPersonalSync(selected.directory,selected.space,lease,core.withSyncCatalog??withCatalog,check,core.discoverSync,core.projectSyncLifecycle,core.readSyncCatalog,
        selected.space.kind==='team' ? {
          revoke:()=>handleRevocation(owner,selected.space),
          readOnly:()=>{
            const choice=teamChoice;
            if(choice?.owner!==owner.signal||choice.id!==selected.space.teamId||!choice.status)return;
            choice.status={...choice.status,readOnly:true};
            entry.teamRealtime?.refreshMode();
            disconnectTeamWriters(entry);
          },
        } : undefined);
      if(!active()){service?.close();return;}
      syncs.set(id,{active,service});
      lease.signal.addEventListener('abort',()=>service?.close(),{once:true});
    })();
    syncStarts.set(id,start);try{await start;}finally{syncStarts.delete(id);}
    return active()?syncs.get(id)?.service??null:null;
  };

  const selection=(request:IncomingMessage)=>{
    const session=account.context(request);
    const lease=session?.auth.accountLease();
    const space=lease?selectedAccountSpace(lease):local;
    const directory=lease&&space.kind!=='local'?accountReplicaHome(home,lease,space):home;
    if(space.kind!=='local' && (options.localHost||options.databasePath))throw new Error('SPACE_FIXTURE_NOT_SUPPORTED');
    // Space IDs are stable across a round trip. A request from the previous visit
    // must never borrow the next visit's sync service or account connection.
    const revision=spaceRevision;
    const current=()=>!stopping&&revision===spaceRevision&&account.context(request)===session&&
      (lease?!lease.signal.aborted&&selectedAccountSpace(lease).spaceId===space.spaceId:!account.current());
    return {space,directory,session,lease,current};
  };
  const surface=async(selected:SelectedSpace):Promise<Surface>=>{
    if(!selected.session){
      if(transition||activeLease||retiring.size)await settleAccount();
      if(stopping||transitionError||activeLease||account.current()||retiring.size)throw new Error('SPACE_CHANGED');
      return openSurface(selected);
    }
    await settleAccount();
    if(activeSpaceId!==selected.space.spaceId||activeLease?.signal!==selected.lease?.signal)throw spaceChangedError();
    accountSurfaceLease(home,selected);
    return openSurface(selected);
  };
  const tokenFor=(selected:SelectedSpace)=>{
    const {directory,space}=selected;
    if(space.kind==='local')return rootToken;
    const lease=accountSurfaceLease(home,selected)!;
    // Account management remains available while its old business surface releases the Home.
    const known=surfaces.get(space.spaceId)??retiring.get(space.spaceId);
    if(known)return known.token;
    const issued=credentials.get(space.spaceId);if(issued?.signal===lease.signal)return issued.token;
    prepareAccountReplicaHome(home,directory);
    const token=bootstrapSpace(directory,space,undefined,()=>resolveWebControlToken({homeDirectory:directory,renew:true}));
    credentials.set(space.spaceId,{signal:lease.signal,token});return token;
  };
  const openSurface=(selected:SelectedSpace):Surface=>{
    if(stopping)throw new Error('SPACE_CLOSED');
    const initialLease=accountSurfaceLease(home,selected);
    let result=surfaces.get(selected.space.spaceId);
    if(result)return result;
    const {directory,space}=selected;
    const retired = new AbortController();
    const readOnly = () => space.kind==='team' && (teamChoice?.owner!==initialLease?.signal || teamChoice?.id!==space.teamId || teamChoice.status?.readOnly!==false);
    const assertAccountCurrent = () => {
      if(stopping)throw new ActionError("actions.unavailable","the service is stopping",{text_key:"common.error.service-stopping"});
      initialLease?.assertCurrent();
      if(retired.signal.aborted)throw spaceChangedError();
      if(initialLease&&selectedAccountSpace(initialLease).spaceId!==space.spaceId)throw spaceChangedError();
    };
    const surfaceLease=initialLease?{...initialLease,assertCurrent:assertAccountCurrent,signal:AbortSignal.any([initialLease.signal,retired.signal])}:undefined;
    // The signed-in account lease serves local, personal and team managed inference spaces alike.
    const releaseManaged=surfaceLease?bindManagedAccount(directory,{lease:surfaceLease,assertCurrent:assertAccountCurrent}):undefined;
    const auth=selected.session?.auth, teamId=space.kind==='team'?space.teamId:null;
    const onTeamRevoked=teamId&&initialLease ? () => {
      try { assertAccountCurrent(); } catch { return; }
      void handleRevocation(initialLease,space).catch(()=>{ /* The durable fence is retried on account recovery. */ });
    } : undefined;
    const teamRealtime=teamId&&initialLease&&surfaceLease&&auth?new PluginRealtimeRooms(()=>{
      const endpoint=cloudServiceEndpoint()?.endpoint;
      assertAccountCurrent();
      if(!endpoint||auth.expired()||!isAccountReady(space.spaceId))throw spaceChangedError();
      return {endpoint,teamId,lease:{...surfaceLease,signal:AbortSignal.any([surfaceLease.signal,auth.cloudSignal()])}};
    },readOnly,undefined,()=>{
      try { assertAccountCurrent(); } catch { return; }
      // A room can report a revocation while an older status read is in flight.
      // Recheck in order. Even immediate re-admission cannot revive this surface.
      void refreshTeam(initialLease,true).then(onTeamRevoked,onTeamRevoked);
    }):undefined;
    const coreOptions=space.kind==='local'?{...options,homeDirectory:directory}:{homeDirectory:directory};
    const token=tokenFor(selected);
    const core=runWithMolisWorkHome(directory,()=>createCore({...coreOptions,controlToken:token,webSessions:options.webSessions,accountRegistration:!!initialLease,localWorkbench:space.kind==='local',teamReadOnly:readOnly,teamRealtime,onTeamRevoked,...(auth?{account:{environment:auth.config,session:auth.sessions}}:{}),mcpCredentialHomeDirectory:home,runtimeIntegrationService:options.runtimeIntegrationService,webServiceManager:options.webServiceManager,installationDiagnostics:options.installationDiagnostics,...(surfaceLease&&space.kind!=='local'?{cloudImLease:surfaceLease}:{}),...(surfaceLease?{isNativeAccountRequest:request=>!!account.context(request,true),assertAccountCurrent}:{})}));
    core.address=address;
    result={home:directory,space,token,server:core,readOnly,owner:initialLease?.signal,teamRealtime,users:new Map(),connections:new Map(),responses:new Map()};
    if(space.kind==='local')result.releaseAuthority=()=>{retired.abort();releaseManaged?.();};
    else {
      const current=result;
      let bootstrapping=true;current.finishBootstrap=()=>{bootstrapping=false;};
      const release = bindPersonalSpaceAuthority(directory,space.spaceId,()=>{
        assertAccountCurrent();
        if(stopping||surfaces.get(space.spaceId)!==current)throw spaceChangedError('REPLICA_ACCOUNT_MISMATCH');
        if([...current.users.values()].some(valid=>valid()))return;
        if(bootstrapping&&selected.session!.space==='account'){initialLease!.assertCurrent();return;}
        throw spaceChangedError('REPLICA_ACCOUNT_MISMATCH');
      });
      const releaseAi=teamId&&surfaceLease?bindTeamAi(directory,home,{
        lease:surfaceLease,teamId,assertCurrent:()=>{
          assertAccountCurrent();
          const page=webSurfaceSession();
          if(!page)throw new ActionError('actions.forbidden','Team AI requires a current page',{text_key:'common.error.forbidden'});
          if(page.aborted)throw spaceChangedError();
        },
      }):undefined;
      const releaseCatalog=teamId&&surfaceLease?bindTeamCatalogAuthority(directory,{
        readStatus:()=>readTeamStatus(surfaceLease,teamId),assertCurrent:assertAccountCurrent,
      }):undefined;
      current.releaseAuthority=()=>{retired.abort();releaseCatalog?.();releaseAi?.();releaseManaged?.();release();};
    }
    surfaces.set(space.spaceId,result);
    return result;
  };
  const retire=(entry:Surface,graceful=false)=>{
    credentials.delete(entry.space.spaceId);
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
    if (!transition && !checkingTeams && activeLease && Date.now()>=nextTeamCheck) {
      nextTeamCheck = Date.now() + 30_000;
      checkingTeams=true;
      void checkTeamReplicas(activeLease).catch(()=>undefined).finally(()=>{checkingTeams=false;});
    }
  };
  const attach=(entry:Surface,request:IncomingMessage)=>{
    const selected=selection(request);
    if(entry.space.kind==='local'&&!selected.session)return ()=>!stopping && surfaces.get(entry.space.spaceId)===entry &&
      !account.current() && selection(request).space.spaceId===entry.space.spaceId;
    if(selected.space.spaceId!==entry.space.spaceId)throw spaceChangedError();
    const session=selected.session!;
    const lease=session.auth.accountLease();
    const valid=()=>{
      try {
        lease.assertCurrent();
        const current=selection(request);
        return !stopping&&current.session===session&&surfaces.get(entry.space.spaceId)===entry&&current.space.spaceId===entry.space.spaceId;
      }catch{return false;}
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
  const copyContextFor = async (selected: ReturnType<typeof selection>, request: IncomingMessage, response: ServerResponse) => {
    if (selected.space.kind !== 'personal' || !withCatalog || !selected.session) return null;
    if (account.preparing()) throw new ActionError('actions.conflict', 'the old page is still saving its unsaved content', { text_key: 'common.error.account-switching' });
    const entry = await surface(selected);
    const valid = attach(entry, request);
    if (!selected.current() || !valid()) throw new ActionError('actions.forbidden', 'the account or space changed; preview again', { text_key: 'common.error.account-changed' });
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
  return {home,local,native,account,rootToken,tokenFor,mutations,surface,selection,attach,sweep,syncFor,copyContextFor,resume,notifySyncChange,surfaces,retiring,stop,settleAccount,releaseRetired,isAccountReady,isSpaceTransitioning,activeSurface:()=>activeSpaceId?surfaces.get(activeSpaceId):undefined,isStopping:()=>stopping,
    async teamSpaces(selected: ReturnType<typeof selection>) {
      const lease = accountSurfaceLease(home,selected)!;
      const [teams, status] = await Promise.allSettled([
        listTeamSpaces(selected.session!),
        selected.space.kind==='team' ? refreshTeam(lease) : Promise.resolve(),
      ]);
      lease.assertCurrent();
      if (selectedAccountSpace(lease).spaceId!==selected.space.spaceId) throw spaceChangedError();
      return {current:selected.space,teams:teams.status==='fulfilled'?teams.value:[],status:teamChoice?.owner===lease.signal?teamChoice.status:null,
        unavailable:teams.status==='rejected'||status.status==='rejected',
        seatUnconfirmed:status.status==='rejected'&&status.reason instanceof TeamSeatUnconfirmed};
    }};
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
      if(!valid()||entry.readOnly())throw spaceChangedError();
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
  const {home,local,native,account,rootToken,tokenFor,mutations,surface,selection,attach,sweep,syncFor,copyContextFor,resume,notifySyncChange,surfaces,retiring,stop,settleAccount,releaseRetired,isAccountReady,isSpaceTransitioning,activeSurface,isStopping,teamSpaces}=createSpaceContext(options,createCore,withCatalog,()=>server?.address()??null);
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
            if(refuseTeamWrite(entry,request,response,url))return;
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
        // Anonymous and signed-in device pages share a directory. Logout revokes the
        // lease before remote cleanup finishes. Drain that Host before issuing a fresh
        // anonymous page proof or taking the synchronous open-Home dispatch path.
        if(surfaces.get(local.spaceId)?.owner?.aborted && !account.current())await settleAccount();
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
        const accountPath=installationProtocol||url.pathname.startsWith('/api/personal/')||url.pathname==='/account'||(callback&&!unifiedCallback);
        const address=server.address();
        const origin=loopbackOrigin(address&&typeof address==='object'?address.port:DEFAULT_HOST_PORT);
        if(accountEntry?.asset(request,response,url))return;
        if(installationEntry&&accountEntry){response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-frame-options':'DENY','content-security-policy':ACCOUNT_PAGE_CSP,'x-content-type-options':'nosniff'});response.end(accountEntry.render(webPageToken(request),request,url,undefined,account.cachedCapabilities()?.methods));return;}
        if (url.pathname.startsWith('/api/sync')) {
          if(!selected.session&&account.current()){
            sendLocalWebJson(response,401,{error:readErrorWord('common.error.account-session-expired')});return;
          }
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
            signedIn: !!selected.session,
            team: selected.space.kind === 'team',
            teamHome: selected.space.kind === 'team' ? selected.directory : undefined,
            readOnly: () => surfaces.get(selected.space.spaceId)?.readOnly()===true,
            expired: () => Boolean(selected.session?.auth.expired()),
            service: () => {
              if(!selected.current())throw new ActionError('actions.forbidden','The selected space changed',{text_key:'common.error.account-changed'});
              return syncFor(selected, request);
            },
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
          if(!authorizeLocalWebRequest(request,response,url,entryRequest||native(request)||controlTokenMatches(rootToken,request.headers['x-molis-work-control-token'])?rootToken:protocolToken,mutations))return;
          if(!await (installationProtocol?account.protocol.handle(request,response,url):account(request,response,url,origin,webPageToken(request),'')))sendLocalWebJson(response,404,{error:readErrorWord('common.error.endpoint-not-found')});
          if (url.pathname === '/api/personal/logout' && response.statusCode === 200) revokeWebSession(request);
          sweep();await resume(request);return;
        }
        if(!selected.session){
          if(unifiedCallback){
            const entry=activeSurface();
            if(entry&&!account.preparing()&&dispatchNativeAccountCallback(request,response,url,entry,()=>isAccountReady(entry.space.spaceId)))return;
            refuseLocalWebRequest(response);return;
          }
          // A different browser cannot borrow a signed-in installation or fall through to local files.
          // D6-01: the native desktop opens `/` without `?desktop=1`, so any unattached document
          // request on a Home with a stored owner enters `accountEntry` where only the native
          // bootstrap may reattach that saved owner.
          const documentRequest=request.method==='GET'&&!url.pathname.startsWith('/api/');
          const needsOwner=account.current() || (documentRequest && account.hasStoredOwner());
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
        if(selected.session&&!isAccountReady(selected.space.spaceId)){
          await settleAccount();
          if(!isAccountReady(selected.space.spaceId)||account.context(request)!==selected.session)throw new Error('SPACE_CHANGED');
        }
        token=tokenFor(selected);
        if(url.pathname==='/api/team-ai'||url.pathname==='/api/team-memory'||url.pathname.startsWith('/api/team-memory/')){
          const page=webSurfaceSession();
          if(!selected.session||selected.space.kind!=='team'||!selected.space.teamId||!page||!webRequestAuthenticated(request,token)){
            refuseLocalWebRequest(response);return;
          }
          if(!authorizeLocalWebRequest(request,response,url,token,mutations))return;
          const entry=await surface(selected),valid=attach(entry,request);
          const lease=selected.session.auth.accountLease();
          const authority={lease,teamId:selected.space.teamId,assertCurrent:()=>{
            if(page.aborted)throw spaceChangedError();lease.assertCurrent();
            if(isStopping()||!valid())throw new ActionError('actions.forbidden','The team space changed',{text_key:'common.error.account-changed'});
          }};
          authority.assertCurrent();
          if(url.pathname==='/api/team-ai')await handleTeamAiHttp(request,response,authority,home,entry.home,page);
          else await handleTeamMemoryHttp(request,response,url,{...authority,home:entry.home});
          return;
        }
        if(url.pathname==='/api/spaces'){
          if(!authorizeLocalWebRequest(request,response,url,token,mutations))return;
          if(request.method!=='GET'){sendLocalWebJson(response,405,{error:readErrorWord('common.error.method-not-allowed')});return;}
          if(url.searchParams.get('view')==='teams'){
            if(!selected.session||!webRequestAuthenticated(request,token)){refuseLocalWebRequest(response);return;}
            sendLocalWebJson(response,200,await teamSpaces(selected));return;
          }
          const personal=selected.session?accountSpace(selected.session.auth.accountLease()):null;
          sendLocalWebJson(response,200,{current:selected.space,spaces:personal?[local,personal]:[selected.space]});return;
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
