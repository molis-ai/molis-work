import { WEB_PAGE_SESSION_HEADER, webPageToken, type WebSessionConnection } from './web-sessions.js';
import { createPersonalAccountProtocol } from './personal-account-protocol.js';
import { createPersonalPageHttp, personalSignInRequired } from './personal-page-http.js';
import { AccountRefreshPages } from './account-refresh-pages.js';
import { TeamAccessRevoked } from './team-spaces.js';
import { describeAccountConfigState } from './active-release-profile.js';
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID, randomBytes } from "node:crypto";
import { fileAccountSecrets, personalCloudConfig, PersonalAuth, type PersonalAccountLease } from "./personal-auth.js";
import { sendLocalWebJson, writeLocalJson, respondLocalWebRefusal, sendLocalWebRefusal } from "./web-http.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readErrorWord, type CommonErrorKey } from "./ui-error-words.js";
import { PersonalWebSessions, type AccountNavigation, type WebAccountSession, WEB_ACCOUNT_COOKIE } from './personal-web-sessions.js';

/** Only real local work surfaces can be resumed; never redirect to a caller's origin. */
export function personalReturnPath(raw:string|null):string {
  const fallback='/';
  if(!raw || raw.length>4096 || !raw.startsWith('/') || raw.startsWith('//') || /[\\\r\n]/.test(raw))return fallback;
  const path = raw.split(/[?#]/u, 1)[0];
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.startsWith('//') || decoded.includes('\\') || decoded.includes('%')) return fallback;
  } catch { return fallback; }
  const url=new URL(raw,'http://local.invalid');
  if(url.origin!=='http://local.invalid' || !(/^\/$|^\/projects(?:\/|$)|^\/settings(?:\/|$)|^\/onboarding$/.test(url.pathname)))return fallback;
  return url.pathname+url.search+url.hash;
}

interface NativeTicket {auth:PersonalAuth;lease:PersonalAccountLease;expires:number}

/** Configuration and credential access stay with the account HTTP owner; callers cache the successful Auth. */
function loadPersonalAuth():{auth:PersonalAuth|null;errorKey:CommonErrorKey|''} {
  let config;
  try{config=personalCloudConfig();}
  catch{return {auth:null,errorKey:'common.error.account-config-incomplete'};}
  try{return {auth:config?new PersonalAuth(config,fileAccountSecrets()):null,errorKey:''};}
  catch{return {auth:null,errorKey:'common.error.account-credential-store'};}
}

/** Ticket use is single shot, including a refused attempt; it never borrows a later account lease. */
function consumeNativeTicket(tickets:Map<string,NativeTicket>,auth:PersonalAuth|null,key:string):PersonalAuth|null {
  const ticket=tickets.get(key);tickets.delete(key);
  try{ticket?.lease.assertCurrent();}catch{return null;}
  return ticket&&ticket.expires>=Date.now()&&ticket.auth===auth&&auth?.identity()?auth:null;
}
function issueNativeTicket(tickets:Map<string,NativeTicket>,service:PersonalAuth):string|undefined {
  for(const [key,value] of tickets)if(value.expires<Date.now())tickets.delete(key);
  if(tickets.size>=32)return undefined;
  const ticket=randomBytes(32).toString('base64url');tickets.set(ticket,{auth:service,lease:service.accountLease(),expires:Date.now()+30000});return ticket;
}

/** Native WebView attachment owns the existing cached web session and its one-shot tickets, never Auth identity. */
function createNativeWebAttachment(webSessions:PersonalWebSessions) {
  let current:WebAccountSession|null=null;
  const tickets=new Map<string,NativeTicket>();
  const session=(service:PersonalAuth)=>{
    if(!current||!webSessions.get(webSessions.cookie(current,false)))current=webSessions.adopt(service);
    return current;
  };
  return {
    session,
    owns(candidate:WebAccountSession|null){return candidate!==null&&candidate===current;},
    issue:(service:PersonalAuth)=>issueNativeTicket(tickets,service),
    clear(){tickets.clear();},
    handle(request:IncomingMessage,response:ServerResponse,url:URL,origin:string,auth:PersonalAuth|null):boolean {
      if(request.method!=='POST'||url.pathname!=='/api/personal/native-attach')return false;
      const service=consumeNativeTicket(tickets,auth,url.searchParams.get('ticket')??'');
      if(!service){personalSignInRequired(response);return true;}
      response.setHeader('Set-Cookie',webSessions.cookie(session(service),origin.startsWith('https:')));
      sendLocalWebJson(response,200,{attached:true});return true;
    },
  };
}

/** A browser status request retains its original lease even if its shared session object is rotated during an await. */
function browserStatusFence(desktop:boolean,session:WebAccountSession|null,response:ServerResponse,configured:boolean) {
  const authenticated=!desktop&&!!session?.authenticated,lease=session?.lease,expires=session?.expires??0;
  return ()=>{
    if(!authenticated)return true;
    try{if(lease&&expires>Date.now()){lease.assertCurrent();return true;}}catch{ /* The request's original browser lease was revoked. */ }
    sendLocalWebJson(response,200,{configured,identity:null,accountChanged:true,ready:false,switching:false});return false;
  };
}

function respondAnonymousPersonalStatus(response: ServerResponse, cookie: string | undefined, accountGeneration: number | undefined): void {
  const configState = describeAccountConfigState();
  sendLocalWebJson(response, 200, {
    configured: configState.configured, identity: null,
    accountChanged: cookie?.split(";").some(part => part.trim().startsWith(WEB_ACCOUNT_COOKIE + "=")) ?? false,
    accountGeneration, ready: false, switching: false,
    ...(!configState.configured ? {
      configReason: configState.reason,
      configHint: configState.reason === "missing_env"
        ? readErrorWord("common.error.account-config-missing-env")
        : readErrorWord("common.error.account-config-invalid-env"),
    } : {}),
  });
}

interface PersonalAccountEnvironment {
  ready(retry?:boolean):Promise<void>;
  loginDelivered?():void;
  status():{ready:boolean;switching:boolean;error?:string;viewScope?:string;teamSpace?:boolean};
  refreshTeam?(lease: ReturnType<PersonalAuth['accountLease']>): Promise<void>;
  selectSpace?(lease: ReturnType<PersonalAuth['accountLease']>, teamId: string | null, assertPrepared: () => void): Promise<void>;
}

async function respondPersonalStatus({desktop,session,response,service,setupErrorKey,url,refreshPages,environment,nativeAttachment,navigation}:{
  desktop:boolean;session:WebAccountSession|null;response:ServerResponse;service:PersonalAuth|null;setupErrorKey:CommonErrorKey|'';url:URL;
  refreshPages:AccountRefreshPages;environment?:PersonalAccountEnvironment;nativeAttachment:ReturnType<typeof createNativeWebAttachment>;
  navigation:AccountNavigation|null;
}):Promise<void> {
  const statusCurrent=browserStatusFence(desktop,session,response,!!service);
  if(desktop && setupErrorKey){sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "Account setup failed", { text_key: setupErrorKey }));return;}
  let generation=service?.accountGeneration();const restoring=desktop&&!service?.identity();
  let offline=false;
  let identity:ReturnType<PersonalAuth['identity']>=null;
  try {
    identity=!desktop&&!session?.authenticated?null:await service?.currentIdentity()??null;
    offline=!!identity&&!!service?.offlineCached();if(restoring)generation=service?.accountGeneration();
  }catch{
    offline=true;
    identity=desktop||session?.authenticated?service?.identity()??null:null;
  }
  if(!statusCurrent())return;
  const lease=identity&&service?service.accountLease():null;
  const page=url.searchParams.get('page');
  const pageBinding=lease&&page?refreshPages.register(page,lease):undefined;
  if(lease)try{await environment?.ready();await environment?.refreshTeam?.(lease);}catch{ /* The environment status retains the cleanup or initialization failure. */ }
  if(!statusCurrent())return;
  if(lease&&(lease.signal.aborted||generation!==service?.accountGeneration())){
    sendLocalWebJson(response,200,{configured:!!service,identity:null,accountChanged:true,ready:false,switching:false});return;
  }
  const status:ReturnType<PersonalAccountEnvironment['status']>=lease?(environment?.status()??{ready:true,switching:false}):{ready:false,switching:false};
  // The native lease already proves this local account. A failed upstream check must not strand its WebView with a stale cookie.
  const nativeSession=desktop&&lease&&service&&status.ready?nativeAttachment.session(service):null;
  const browserSessionTicket=nativeSession&&service?nativeAttachment.issue(service):undefined;
  const completed=!offline&&status.ready&&!!navigation?.complete&&navigation.expires>Date.now()&&url.searchParams.get('attempt')===navigation.id;
  sendLocalWebJson(response,200,{
    configured:!!service,identity,...(offline?{offline:true}:{}),...(identity&&service?.expired()?{expired:true}:{}),
    ...(pageBinding?{pageBinding}:{}),accountGeneration:service?.accountGeneration(),loginPending:service?.loginPending()??false,
    preparation:lease?refreshPages.snapshot(lease):null,...status,
    space:(nativeSession??session)?.space??'local',
    ...(browserSessionTicket?{browserSessionTicket}:{}),
    ...(completed?{loginCompleted:true,returnTo:navigation!.returnTo}:{}),
  });
}

/** Anonymous entry owns Cookie creation; a refused competitor cannot overwrite the pending owner. */
async function openAnonymousSession(load:()=>PersonalAuth|null,sessions:PersonalWebSessions,pending:()=>AccountNavigation|null,response:ServerResponse,origin:string,current:()=>boolean):Promise<WebAccountSession|null> {
  try {
    const shared=load();if(!shared)throw new Error('LOGIN_REQUIRED');
    const navigation=pending();
    const occupied=()=>shared.loginPending()||!!pending()&&!pending()!.complete&&pending()!.expires>Date.now();
    // Admission retains the original page/attempt across upstream identity reads.
    if(occupied()){sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account operation already in progress", { text_key: "common.error.account-busy" }));return null;}
    await shared.currentIdentity();
    if(!current()){sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Account page no longer current", { text_key: "common.error.account-page-expired" }));return null;}
    if(occupied()||navigation!==pending()){
      sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account operation already in progress", { text_key: "common.error.account-busy" }));return null;
    }
    const session=sessions.adopt(shared,false);
    response.setHeader('Set-Cookie',sessions.cookie(session,origin.startsWith('https:')));return session;
  } catch {sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "Account service unavailable", { text_key: "common.error.account-service-unavailable" }));return null;}
}

/** Construct lazily in the server's Home scope; no credentials/configuration means no network. */
export function createPersonalAccountHttp(isNativeRequest: (request:IncomingMessage)=>boolean = ()=>false, environment?:PersonalAccountEnvironment) {
  let auth:PersonalAuth|null=null;
  let setupErrorKey:CommonErrorKey|''='';
  const webSessions=new PersonalWebSessions();
  const refreshPages=new AccountRefreshPages(30_000,()=>auth?.cancelLogin());
  const pageHttp=createPersonalPageHttp(refreshPages);
  let desktopNavigation:AccountNavigation|null=null;
  let pendingNavigation:AccountNavigation|null=null;
  let pendingNative=false,pendingAttachOnly=false;
  let loginNonce:string|null=null;
  let pendingBrowser:WebAccountSession|null=null;
  const nativeAttachment=createNativeWebAttachment(webSessions);
  function getAuth():PersonalAuth|null {
    if(auth)return auth;
    const loaded=loadPersonalAuth();setupErrorKey=loaded.errorKey;return auth=loaded.auth;
  }
  const protocol=createPersonalAccountProtocol(()=>{
    const service=auth,navigation=pendingNavigation,nonce=loginNonce;
    if(!service||!navigation||!nonce)return null;
    return {auth:service,nonce,native:pendingNative,attachOnly:pendingAttachOnly,expires:navigation.expires,complete:navigation.complete,
      accepts(request:IncomingMessage){return pendingNative||webSessions.get(request.headers.cookie)===pendingBrowser;},
      assertCurrent(){if(auth!==service||pendingNavigation!==navigation||loginNonce!==nonce||(!navigation.complete&&!service.loginPending()))throw new Error('LOGIN_CANCELLED');},
      fail() {
        if (!navigation.complete && pendingNavigation === navigation) {
          service.cancelLogin();
          pendingNavigation = null;
          pendingBrowser = null;
          loginNonce = null;
        }
      },
      async completeLogin(response:ServerResponse){
        // adoptLogin verified the candidate AUTHENTICATED view and persisted it. A later confirmation read can
        // fail for network reasons that must not turn this committed login back into "not signed in"; the next
        // status request recovers the identity and the page navigation continues.
        const generation=service.accountGeneration(),expired=service.expired();
        await service.adoptLogin(pendingAttachOnly);
        navigation.complete=true;
        // The same person took their expired login back from their own signed-in page: same person, same pages, so that page keeps
        // its session and nothing reloads (BLIND-10). Every other completion gets a fresh page session.
        const renewedInPlace=expired&&!service.expired()&&service.accountGeneration()===generation&&!!pendingBrowser?.authenticated;
        if(!pendingNative&&!renewedInPlace){
          const session=webSessions.adopt(service);session.navigation=navigation;
          if(pendingBrowser)webSessions.remove(pendingBrowser);
          pendingBrowser=session;
          response.setHeader('Set-Cookie',webSessions.cookie(session,service.config.productOrigin.startsWith('https:')));
        }
        // Anonymous auto-entry must not replace this attempt while its final account read or response is still pending.
        let deliveredOnce=false;
        const delivered=()=>{if(!deliveredOnce&&pendingNavigation===navigation){deliveredOnce=true;environment?.loginDelivered?.();service.finishLogin();}};
        response.once('finish',delivered);response.once('close',delivered);
        await environment?.ready(true);
      },
    };
  });
  async function handle(request:IncomingMessage,response:ServerResponse,url:URL,origin:string,_controlToken:string,_desktopScript:string):Promise<boolean> {
    const desktop=isNativeRequest(request);
    const home=personalReturnPath(url.searchParams.get('returnTo'));
    if(request.method==='GET' && url.pathname==='/')return false;
    // The personal route owns only these names; the installation callback is handled by the account protocol.
    const personalRoutes=['/api/personal/status','/api/personal/login','/api/personal/switch','/api/personal/logout','/api/personal/space','/api/personal/native-attach','/api/personal/login-cancel','/api/personal/prepare','/api/personal/events'];
    if(!personalRoutes.includes(url.pathname))return false;
    response.setHeader('Cache-Control','no-store');response.setHeader('Referrer-Policy','no-referrer');
    response.setHeader('X-Content-Type-Options','nosniff');response.setHeader('X-Frame-Options','DENY');
    if(nativeAttachment.handle(request,response,url,origin,auth))return true;
    let session=desktop?null:webSessions.get(request.headers.cookie);
    if(request.method==='GET' && url.pathname==='/api/personal/status' && !desktop && !session){
      respondAnonymousPersonalStatus(response, request.headers.cookie, auth?.accountGeneration());return true;
    }
    let config;try{config=personalCloudConfig();}catch{ /* Session cleanup is best effort; no authenticated response is returned. */ }
    const configured=!!config;
    const startingLogin=request.method==='POST' && ['/api/personal/login','/api/personal/switch'].includes(url.pathname);
    if(startingLogin && (!config || config.productOrigin!==origin)){
      // Refuse before opening credentials or allocating an anonymous session. The callback stays pinned.
      sendLocalWebRefusal(response, config
        ? new ActionError("actions.service_unavailable", "Login callback origin mismatch", { text_key: "common.error.account-callback-origin", text_args: { port: new URL(config.productOrigin).port || "80" } })
        : new ActionError("actions.service_unavailable", "Account configuration unavailable", { text_key: config === null ? "common.error.account-config-missing-env" : "common.error.account-config-invalid-env" }));
      return true;
    }
    const setSessionCookie=()=>response.setHeader('Set-Cookie',webSessions.cookie(session,origin.startsWith('https:')));
    if(!desktop && !session && startingLogin){
      session=await openAnonymousSession(getAuth,webSessions,()=>pendingNavigation,response,origin,()=>request.headers[WEB_PAGE_SESSION_HEADER]===undefined||webPageToken(request)===request.headers[WEB_PAGE_SESSION_HEADER]);
      if(!session)return true;
    }
    const service=desktop?getAuth():session?.auth??null;
    let navigation=desktop?desktopNavigation:session?.navigation??null;
    try{
      if(request.method==='GET' && url.pathname==='/api/personal/status') {
        await respondPersonalStatus({desktop,session,response,service,setupErrorKey,url,refreshPages,environment,nativeAttachment,navigation});
        return true;
      }
      if(request.method==='GET'&&url.pathname==='/api/personal/events')return pageHttp(request,response,url,service,desktop||!!session?.authenticated);
      if (!service) {
        const key = desktop && setupErrorKey ? setupErrorKey : "common.error.account-session-expired";
        if (configured) personalSignInRequired(response, key);
        else sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "Account service not configured", { text_key: key }));
        return true;
      }
      if(!desktop&&!session?.authenticated&&!['/api/personal/login','/api/personal/switch','/api/personal/login-cancel'].includes(url.pathname)){
        personalSignInRequired(response);return true;
      }
      if(request.method==='POST'&&url.pathname==='/api/personal/login-cancel'){
        if(!navigation||navigation.complete||navigation.id!==url.searchParams.get('attempt')||navigation!==pendingNavigation&&(pendingNavigation!==null||service.loginPending())){sendLocalWebRefusal(response, new ActionError("actions.conflict", "Login attempt no longer current", { text_key: "common.error.account-page-expired" }));return true;}
        service.cancelLogin();
        pendingNavigation = null;
        pendingBrowser = null;
        loginNonce = null;
        if(service.identity()&&(desktop||session?.authenticated)){const lease=service.accountLease(),preparation=refreshPages.snapshot(lease);if(preparation)refreshPages.cancel(preparation.ownerPageId,lease,preparation.id);}
        sendLocalWebJson(response,200,{cancelled:true});return true;
      }
      if(pageHttp(request,response,url,service,desktop||!!session?.authenticated))return true;
      if(request.method==='POST' && url.pathname==='/api/personal/space') {
        const kind=url.searchParams.get('kind');
        if(kind!=='personal'&&kind!=='team'){sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Local space unavailable on this installation", { text_key: "common.error.account-local-only-disabled" }));return true;}
        if(!service.identity()||!desktop&&!session?.authenticated){personalSignInRequired(response);return true;}
        if(kind==='team'||environment?.status().teamSpace||url.searchParams.has('preparation')){
          const teamIds=url.searchParams.getAll('teamId'),teamId=teamIds[0];
          if(!environment?.selectSpace||kind==='team'&&(teamIds.length!==1||!/^[a-z0-9][a-z0-9._:-]{0,159}$/iu.test(teamId!))){
            sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid account request", { text_key: "common.error.invalid" }));return true;
          }
          const page=url.searchParams.get('page')??'',preparation=url.searchParams.get('preparation')??'',lease=service.accountLease();
          refreshPages.requirePrepared(page,lease,preparation,'switch');
          try {
            await environment.selectSpace(lease,kind==='team'?teamId!:null,()=>{
              lease.assertCurrent();
              if(refreshPages.snapshot(lease)?.id!==preparation)throw new Error('SPACE_SWITCH_CANCELLED');
            });
          } catch (error) {
            if(!lease.signal.aborted&&refreshPages.snapshot(lease)?.id===preparation)refreshPages.cancel(page,lease,preparation);
            if(error instanceof TeamAccessRevoked){
              respondLocalWebRefusal({ respond: (_, body) => writeLocalJson(response, 403, { ...body, code: error.code }) },
                new ActionError("actions.forbidden", "Team access revoked", { text_key: "common.error.account-changed" }));return true;
            }
            throw error;
          }
          refreshPages.revokeSpace(lease);
        } else await environment?.ready(true);
        const current=desktop?nativeAttachment.session(service):session!;current.space='account';
        sendLocalWebJson(response,200,{redirectTo:'/'});return true;
      }
      if(startingLogin) {
        // Reopening an anonymous entry resumes only its own installation attempt; it never replaces a different browser's login.
        if(url.pathname==='/api/personal/login'&&service.loginPending()&&navigation===pendingNavigation&&navigation&&!navigation.complete&&navigation.expires>Date.now()&&loginNonce&&pendingNative===desktop&&(desktop?!service.identity():session===pendingBrowser&&!session?.authenticated)){
          const resume=new URL('/',origin);resume.searchParams.set('accountLogin',loginNonce);
          sendLocalWebJson(response,200,{loginUrl:resume.href,loginAttempt:navigation.id});return true;
        }
        if(service.loginPending()||(!desktop&&!session?.authenticated&&!!service.identity()&&refreshPages.snapshot(service.accountLease()))){sendLocalWebRefusal(response, new ActionError("actions.conflict", "Account operation already in progress", { text_key: "common.error.account-busy" }));return true;}
        // Signing in again after the login expired only takes the same person's login back (BLIND-10): nothing changes hands, so no
        // page prepares, and another account is refused at the callback. Changing who is signed in stays with 切换账号.
        const renew=url.pathname==='/api/personal/login'&&(desktop||!!session?.authenticated)&&service.expired();
        if(!renew&&service.identity()&&(desktop||session?.authenticated))refreshPages.requirePrepared(url.searchParams.get('page')??'',service.accountLease(),url.searchParams.get('preparation')??'', 'switch');
        const attempt={id:randomUUID(),returnTo:home,complete:false,expires:Date.now()+600000};
        pendingNavigation=attempt;navigation=attempt;if(session)session.navigation=attempt;else desktopNavigation=attempt;
        // A candidate has no Home authority until verification and the installation handoff both succeed.
        pendingNative=desktop;pendingAttachOnly=renew||!desktop&&!session?.authenticated&&!!service.identity();
        pendingBrowser=session;
        const loginUrl=await service.begin(`${origin}/account/callback`,desktop,url.pathname==='/api/personal/switch');
        loginNonce=service.callbackState();
        sendLocalWebJson(response,200,{loginUrl,loginAttempt:attempt.id});return true;
      }
      if(request.method==='POST' && url.pathname==='/api/personal/logout') {
        refreshPages.requirePrepared(url.searchParams.get('page')??'',service.accountLease(),url.searchParams.get('preparation')??'','logout');
        navigation=null;if(desktop)desktopNavigation=null;
        const scope=url.searchParams.get('scope')??'CURRENT_LOGIN';
        if(scope!=='CURRENT_LOGIN'&&scope!=='ALL_MOLIS_PRODUCTS'){sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid account request", { text_key: "common.error.invalid" }));return true;}
        const remoteRevoked=await service.logout(scope);
        nativeAttachment.clear();pendingNavigation=null;pendingBrowser=null;loginNonce=null;desktopNavigation=null;await environment?.ready(true);
        if(session){webSessions.remove(session);session=null;setSessionCookie();}
        sendLocalWebJson(response,200,{signedOut:true,remoteRevoked,redirectTo:home});return true;
      }
      writeLocalJson(response, 405, { error: "Method not allowed" });
    }catch(error){
      const failedLogin=(['/api/personal/login','/api/personal/switch'].includes(url.pathname))&&navigation!==null&&navigation===pendingNavigation;
      if(failedLogin){
        service?.cancelLogin();
        pendingNavigation=null;
        pendingBrowser=null;
        loginNonce=null;
        if(desktop&&desktopNavigation===navigation)desktopNavigation=null;
        else if(session&&session.navigation===navigation)session.navigation=null;
      }
      if(failedLogin&&service?.identity()&&(desktop||session?.authenticated)){
        const lease=service.accountLease(),preparation=refreshPages.snapshot(lease);if(preparation)refreshPages.cancel(preparation.ownerPageId,lease,preparation.id);
      }
      // A refusal keeps its own status, code and words (an expired page preparation is 403 `actions.forbidden`, RB-P1-06); only a failure
      // with no code of its own reads as the account service being unavailable. Words are localized at this exit, never the raw message.
      sendLocalWebRefusal(response, error instanceof ActionError ? error
        : new ActionError("actions.service_unavailable", "Account service unavailable", { text_key: "common.error.account-service-unavailable" }));
    }
    return true;
  }
  return Object.assign(handle, {
    protocol,
    async drained(){await auth?.drained();},
    async restore(){await getAuth()?.currentIdentity();},
    revokeSpacePages:(lease: ReturnType<PersonalAuth['accountLease']>)=>refreshPages.revokeSpace(lease),
    preparing(){const service=getAuth();return !!service?.identity()&&!!refreshPages.snapshot(service.accountLease());},
    current(){const service=getAuth();return service?.identity()?nativeAttachment.session(service):null;},
    /** The page's own request that the common HTTP guard let through is use of its account session (S-account-refresh). */
    renew(request:IncomingMessage,connection?:WebSessionConnection){if(!isNativeRequest(request))webSessions.renew(request.headers.cookie,request,connection);},
    context(request:IncomingMessage,nativeOnly=false){
      const current=isNativeRequest(request)?(auth?nativeAttachment.session(auth):null):webSessions.get(request.headers.cookie);
      return current?.authenticated&&current.auth.identity()&&(!nativeOnly||nativeAttachment.owns(current))?current:null;
    },
    close(){pageHttp.close();refreshPages.close();webSessions.close();auth?.suspend();desktopNavigation=null;nativeAttachment.clear();},
  });
}
