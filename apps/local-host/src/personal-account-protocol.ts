import type { IncomingMessage, ServerResponse } from 'node:http';
import { accountErrors } from '@molis-ai/molis-work-service-account';
import type { AccountCallControl, AccountView } from '@molis-ai/molis-work-contracts/services/account';
import { handleAccountHttp, type AccountHostBinding } from './account-host.js';
import { requestHost, sendLocalWebJson } from './web-http.js';
import { readErrorWord } from './ui-error-words.js';
import type { PersonalAuth } from './personal-auth.js';

interface InstallationLogin {
  auth:PersonalAuth;
  nonce:string;
  native:boolean;
  attachOnly:boolean;
  expires:number;
  complete:boolean;
  assertCurrent():void;
  completeLogin(response:ServerResponse, verified:AccountView|undefined, opening:()=>void):Promise<AccountView>;
  fail():void;
  accepts(request:IncomingMessage):boolean;
}
/** Installation login uses the same credential protocol as Home. It has no business-action authority. */
export function createPersonalAccountProtocol(current:()=>InstallationLogin|null) {
  // An attach-only verification retires its candidate before the original tab receives the event.
  let completion: { nonce:string; handle:string; account:AccountView } | undefined;
  const progress = new EventTarget();
  const owns=(request:IncomingMessage,url:URL)=>{
    const login=current();
    if(!login||login.expires<=Date.now()||!login.accepts(request))return false;
    if (url.pathname === '/account/callback') {
      const host = requestHost(request);
      if (!host) return false;
      const callback = new URL(url.pathname + url.search, `http://${host}`);
      return login.auth.authentication.matchesCallback(callback, request.headers.origin);
    }
    return url.pathname.startsWith('/api/account/')&&request.headers['x-molis-account-login']===login.nonce;
  };
  return {owns,entry(url:URL){const login=current();return !!login&&!login.complete&&login.expires>Date.now()&&url.pathname==='/'&&url.searchParams.get('accountLogin')===login.nonce;},async handle(request:IncomingMessage,response:ServerResponse,url:URL):Promise<boolean>{
    const pending=current();
    if(pending&&!pending.complete&&pending.expires<=Date.now()&&pending.accepts(request)&&
      request.headers['x-molis-account-login']===pending.nonce){
      sendLocalWebJson(response,403,{code:'TRANSACTION_EXPIRED',error:readErrorWord('common.error.account-page-expired')});
      return true;
    }
    if(!owns(request,url))throw accountErrors.forbidden('Installation login is not current');
    const login=current()!;
    if(login.complete&&request.method!=='GET')throw accountErrors.forbidden('Installation login is already complete');
    const check=()=>{try{login.auth.assertCurrent();login.assertCurrent();}catch{throw accountErrors.cancelled('Installation login ended');}if(login.expires<=Date.now())throw accountErrors.cancelled('Installation login expired');};
    const run:AccountHostBinding['run']=async(origin,signal,operation)=>{
      check();if(origin!==login.auth.config.productOrigin)throw accountErrors.forbidden('Account product origin mismatch');
      const control:AccountCallControl={signal,assertCurrent:()=>{check();if(signal.aborted)throw accountErrors.cancelled('Installation login cancelled');}};
      try{const result=await operation(login.auth.sessions,control);control.assertCurrent();return result;}catch(error){if(error instanceof Error&&'code' in error&&error.code==='account.forbidden')throw error;control.assertCurrent();throw error;}
    };
    // One local notification per submission, scoped to the verified page and attempt.
    // It carries no identity and never reads the session or contacts Auth.
    if(request.method==='GET'&&url.pathname==='/api/account/auth/login/opening'){
      check();
      const finish=()=>{
        response.off('close',finish);
        clearTimeout(timeout);
        progress.removeEventListener(login.nonce,finish);
        if (!response.destroyed) {
          const attempt=current();
          sendLocalWebJson(response,200,{data:{opening:attempt?.nonce===login.nonce&&attempt.complete}});
        }
      };
      const timeout=setTimeout(finish,Math.min(60000,login.expires-Date.now()));
      response.once('close',finish);
      progress.addEventListener(login.nonce,finish,{once:true});
      if(login.complete)finish();
      return true;
    }
    const binding:AccountHostBinding={home:'installation',configuration:JSON.stringify(login.auth.config),storage:undefined,fetch:undefined,assertAccountCurrent:check,
      session:()=>login.auth.sessions,run,matchesNativeCallback:(callback,origin)=>login.native&&login.auth.authentication.matchesNativeCallback(callback,origin),
      read:(origin,signal)=>run(origin,signal,async(manager,control)=>login.complete?manager.readSession(control):{state:'ANONYMOUS'}),
      manage:async()=>{throw accountErrors.forbidden('Complete installation login before managing the account');},
      authenticate:(origin,signal,operation)=>run(origin,signal,async(_manager,control)=>{
        const owner=login.auth.authentication;
        const adopt=async (verified?:AccountView)=>{
          control.assertCurrent();
          try {
            const account=await login.completeLogin(response,verified,()=>progress.dispatchEvent(new Event(login.nonce)));
            control.assertCurrent();
            return account;
          }catch(error){login.fail();throw error;}
        };
        const auth={...owner,
          callback:(callback:URL,origin:string|undefined,guard:AccountCallControl)=>
            owner.callback(callback,origin,guard,async (verified,handle)=>{
              const account=await adopt(verified);
              completion={nonce:login.nonce,handle,account};
              return account;
            }),
          async get(handle:string,guard:AccountCallControl,wait?:boolean){
            const done=()=>completion?.nonce===login.nonce && completion.handle===handle
              ? {handle,status:"CONSUMED",nextStep:"NONE",expiresAt:new Date(login.expires).toISOString(),account:completion.account} : undefined;
            guard.assertCurrent();
            return done() ?? await owner.get(handle,guard,wait).catch(error=>{
              guard.assertCurrent();
              const view=done();if(view)return view;
              throw error;
            });
          },
        };
        let result:unknown=await operation(auth,control);
        const reply=result as {account?:AccountView};
        if(!login.complete && reply?.account && request.method==='POST')result={account:await adopt(reply.account)};
        return result as Awaited<ReturnType<typeof operation>>;
      }),
    };
    return handleAccountHttp(request,response,url,binding,()=>login.native);
  }};
}
