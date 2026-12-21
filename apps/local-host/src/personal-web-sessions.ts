import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { type PersonalAuth, type PersonalAccountLease } from './personal-auth.js';
import { connectionClosed, pageOwnRequest, type WebSessionConnection } from '@molis-ai/molis-work-host-base';

export interface AccountNavigation { id:string;returnTo:string;complete:boolean;expires:number }
export interface WebAccountSession { id:string;auth:PersonalAuth;expires:number;navigation:AccountNavigation|null;space:'local'|'account'; generation:number; authenticated:boolean; lease?:PersonalAccountLease;
  /** Open page connections (an event stream, a WebSocket) the guard let through: while one is open the session does not expire. */
  live:number }
export const WEB_ACCOUNT_COOKIE='molis-work-session';
/** How long an account page session lives without being used: each request that finds it current moves its end to now + TTL (the user's choice, 2026-12-02). */
const TTL=8*60*60*1000;

/** Local web-host sessions. No OS credential access, no tokens in cookies or on disk.
 * Process restart intentionally signs web clients out. Not a distributed cloud store.
 */
export class PersonalWebSessions {
  private sessions=new Map<string,WebAccountSession>();
  private expiryTimers=new Map<WebAccountSession,NodeJS.Timeout>();
  constructor(private now=()=>Date.now()){}
  private sweep():void {
    for(const session of this.sessions.values())if(session.live===0&&session.expires<=this.now())this.remove(session);
  }
  /** Reads the cookie's session and never renews it: the Host's own and repeated checks (sync, attachments, sweeps) are not use. */
  get(cookie:string|undefined):WebAccountSession|null {
    this.sweep();
    const values=cookie?.split(';').map(part=>part.trim()).filter(part=>part.startsWith(WEB_ACCOUNT_COOKIE+'='))??[];
    if(values.length!==1)return null;
    const session=this.sessions.get(values[0].slice(WEB_ACCOUNT_COOKIE.length+1));
    if(!session)return null;
    if(session.generation!==session.auth.accountGeneration()){this.remove(session);return null;}
    try{session.lease?.assertCurrent();}
    catch{this.remove(session);return null;}
    return session;
  }
  /** Use moves the session's end to now + TTL. Called once per request, after the common HTTP guard let it through, and only for
   * the page's own request (see pageOwnRequest). Only a session that passes every check of `get` is renewed: one of another account
   * generation or with a lease no longer current is removed, and renewing never stands in for the lease's own refresh with Auth. */
  renew(cookie:string|undefined,use:IncomingMessage,connection?:WebSessionConnection):void {
    if(!pageOwnRequest(use))return;
    const session=this.get(cookie);
    if(!session)return;
    session.expires=this.now()+TTL;
    // A page still connected is in use: its 8 idle hours start when its last connection closes (the user's choice, 2026-12-02).
    // A removed session (logout, switch, a lease no longer current) is not brought back by its connections closing.
    if(!connection||connectionClosed(connection))return;
    session.live++;
    connection.once('close',()=>{
      session.live--;
      if(session.live===0&&this.sessions.get(session.id)===session)session.expires=Math.max(session.expires,this.now()+TTL);
    });
  }
  /** The timer is only a sweep: when it fires it reads the session's end, which use may have moved, and waits again or removes it. */
  private expireAt(session:WebAccountSession,delay:number):void {
    const timer=setTimeout(()=>{
      if(this.sessions.get(session.id)!==session)return;
      const left=session.expires-this.now();
      if(session.live>0)this.expireAt(session,TTL);else if(left>0)this.expireAt(session,left);else this.remove(session);
    },delay);
    timer.unref();this.expiryTimers.set(session,timer);
  }
  adopt(auth:PersonalAuth,authenticated=true):WebAccountSession {
    this.sweep();
    if(this.sessions.size>=256)throw new Error('WEB_SESSION_CAPACITY');
    const session:WebAccountSession={id:randomBytes(32).toString('base64url'),auth,expires:this.now()+TTL,navigation:null,space:authenticated&&auth.identity()?'account':'local',authenticated,generation:auth.accountGeneration(),live:0,...(authenticated&&auth.identity()?{lease:auth.accountLease()}:{})};
    this.sessions.set(session.id,session);
    this.expireAt(session,TTL);
    return session;
  }
  remove(session:WebAccountSession):void { clearTimeout(this.expiryTimers.get(session));this.expiryTimers.delete(session);this.sessions.delete(session.id);session.navigation=null; }
  close():void { for(const session of this.sessions.values())this.remove(session); }
  cookie(session:WebAccountSession|null,secure:boolean):string {
    // A session's cookie lasts the browser's session: the Host's idle end is the only one. Signing out still clears it (Max-Age=0).
    return `${WEB_ACCOUNT_COOKIE}=${session?.id??''}; Path=/; HttpOnly; SameSite=Lax${session?'':'; Max-Age=0'}${secure?'; Secure':''}`;
  }
}
