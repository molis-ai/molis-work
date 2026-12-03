import assert from 'node:assert/strict';
import test from 'node:test';
import {IncomingMessage} from 'node:http';
import {Socket} from 'node:net';
import {EventEmitter} from 'node:events';
import {PersonalAuth,PersonalWebSessions,personalCloudConfig} from '@molis-ai/molis-work-app-local-host';
import {createTrialAuthPeer,trialAccountConfig} from '../examples/personal-trial-tools/mock-auth.mjs';
const config=trialAccountConfig('http://127.0.0.1:8787','http://127.0.0.1:4173');
const control={assertCurrent(){}};
function fixture(){const values=new Map<string,string>();const store={assertWritable:()=>{},get:(k:string)=>values.get(k)??null,put:(k:string,v:string)=>{values.set(k,v);},delete:(k:string)=>{values.delete(k);}};let user='alice';const waits:{token?:()=>Promise<void>;identity?:()=>Promise<void>}={};const peer=createTrialAuthPeer({configuration:()=>config,user:()=>user,waits});const auth=new PersonalAuth(config,store,peer.fetch);return {auth,values,store,peer,waits,setUser:(v:string)=>{user=v;}};}
async function login(auth:PersonalAuth,email='alice@example.test'){
 await auth.begin(config.productOrigin+'/account/callback');
 const tx=await auth.authentication.create({purpose:'LOGIN',method:'EMAIL_PASSWORD'},control);
 await auth.authentication.submit(tx.handle,{step:'PASSWORD_LOGIN',email,password:'synthetic-fixture-password'},control);
 const result=await auth.authentication.submit(tx.handle,{step:'COMPLETE'},control);await auth.adoptLogin(false);auth.finishLogin();return result;
}
test('V2U-04 installation requires the complete V2 environment, with one registered client',()=>{
 assert.deepEqual(personalCloudConfig({MOLIS_WORK_ACCOUNT_CONFIG:JSON.stringify(config)}),config);
 assert.equal(personalCloudConfig({MOLIS_WORK_AUTH_ORIGIN:config.authOrigin,MOLIS_WORK_AUTH_CLIENT_ID:config.clientId}),null);
 assert.throws(()=>personalCloudConfig({MOLIS_WORK_ACCOUNT_CONFIG:'{}'}));
});
test('V2U-04 validated identity selects the Home; credentials stay in the secret store and restore through V2',async()=>{
 const f=fixture();assert.equal(f.auth.identity(),null);await login(f.auth);assert.equal(f.auth.identity()?.userId,'alice');
 assert.doesNotMatch(JSON.stringify(f.auth.identity()),/accessToken|refreshToken/);assert.equal(f.values.size,1);
 const restarted=new PersonalAuth(config,f.store,f.peer.fetch);assert.equal(restarted.identity(),null);assert.equal((await restarted.currentIdentity())?.userId,'alice');
 await f.auth.logout();assert.equal(f.auth.identity(),null);assert.doesNotMatch([...f.values.values()].join(''),/accessToken|refreshToken/);f.auth.suspend();restarted.suspend();
});
test('V2U-04 malformed persisted state never becomes an installation identity',async()=>{
 const f=fixture();await login(f.auth);for(const key of f.values.keys())f.values.set(key,JSON.stringify({user:{userId:'attacker',displayName:'Forged'}}));
 const restarted=new PersonalAuth(config,f.store,f.peer.fetch);await assert.rejects(restarted.currentIdentity());assert.equal(restarted.identity(),null);f.auth.suspend();restarted.suspend();
});
test('V2U-07 suspension and cancellation fence delayed token adoption and preserve saved login on normal stop',async()=>{
 const f=fixture();let reached!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>{reached=r;}),gate=new Promise<void>(r=>{release=r;});f.waits.token=async()=>{reached();await gate;};
 const pending=login(f.auth);await waiting;f.auth.cancelLogin();release();await assert.rejects(pending);assert.equal(f.auth.identity(),null);
 f.waits.token=undefined;await login(f.auth);const lease=f.auth.accountLease(),saved=[...f.values];f.auth.suspend();assert.throws(()=>lease.assertCurrent());assert.deepEqual([...f.values],saved);
});
test('V2U-04 current-account leases and browser cookies cannot cross an account switch',async()=>{
 const f=fixture();await login(f.auth);const lease=f.auth.accountLease(),web=new PersonalWebSessions(),old=web.adopt(f.auth),cookie=web.cookie(old,false);
 await f.auth.logout();assert.equal(lease.signal.aborted,true);assert.throws(()=>lease.assertCurrent());f.setUser('bob');await login(f.auth,'bob@example.test');assert.equal(web.get(cookie),null);assert.equal(f.auth.identity()?.userId,'bob');web.close();f.auth.suspend();
});
test('V2U-04 entry nonce is local, canceled before reuse, and never a remote code/token',async()=>{
 const f=fixture();const url=new URL(await f.auth.begin(config.productOrigin+'/account/callback'));assert.equal(url.origin,config.productOrigin);assert.equal(url.pathname,'/');assert.equal(url.searchParams.get('accountLogin'),f.auth.callbackState());assert.throws(()=>f.auth.cancel('forged'));f.auth.cancelLogin();assert.equal(f.auth.loginPending(),false);f.auth.suspend();
});

// S-account-refresh (the user's choice, 2026-12-02): an account page session lasts as long as it is used. Each request that finds it
// current (same account generation, a lease still current) moves its end to now + 8 hours; idle for 8 hours it ends. Renewing never
// stands in for the lease: a lease that is no longer current refuses the session at once, however recently it was used.
test('S-account-refresh an account page session in use outlives 8 hours, ends 8 idle hours later, and a lease no longer current refuses it however recently it was used',async()=>{
 const f=fixture();await login(f.auth);let now=0;const web=new PersonalWebSessions(()=>now),hours=60*60*1000;
 const request=(site?:string)=>{const sent=new IncomingMessage(new Socket());if(site)sent.headers['sec-fetch-site']=site;return sent;};
 const use=(cookie:string,site?:string)=>{web.renew(cookie,request(site));return web.get(cookie);};
 try{
  const used=web.adopt(f.auth),cookie=web.cookie(used,false).split(';')[0];
  for(let step=1;step<=5;step++){now+=5*hours;assert.equal(use(cookie,step%2?'same-origin':undefined),used,`in use after ${step*5} hours`);}
  // Only the page's own request is use: a read by the Host itself, or a request another site or another local port sends with the cookie, finds the session and does not move its end.
  now+=5*hours;for(let read=0;read<3;read++)assert.equal(web.get(cookie),used);assert.equal(use(cookie,'cross-site'),used);assert.equal(use(cookie,'same-site'),used);
  now+=3*hours;assert.equal(use(cookie),null,'idle for 8 hours, however often others sent its cookie');
  const kept=web.adopt(f.auth),keptCookie=web.cookie(kept,false).split(';')[0];
  now+=hours;assert.equal(use(keptCookie),kept);
  // Signing in again replaces the lease (WUA-30): the session in use is refused at once, and using it again does not bring it back.
  await login(f.auth);
  assert.equal(use(keptCookie),null,'a lease no longer current refuses the session one hour into use');
  now+=hours;assert.equal(use(keptCookie),null,'and it stays refused');
  // The same after a logout.
  const last=web.adopt(f.auth),lastCookie=web.cookie(last,false).split(';')[0];now+=hours;assert.equal(use(lastCookie),last);
  await f.auth.logout();assert.equal(use(lastCookie),null,'logged out while in use');
 }finally{web.close();f.auth.suspend();}
});

// S-account-refresh (the user's choice, 2026-12-02): a page still connected is in use. A connection the guard let through (an event
// stream, a WebSocket) keeps the account session from expiring while open, with no other request; its 8 idle hours start when the
// last one closes. A lease no longer current refuses the session at once, its connection open or not.
test('S-account-refresh an account session held by an open page connection does not expire, ends 8 hours after it closes, and a lease no longer current still refuses it',async()=>{
 const f=fixture();await login(f.auth);let now=0;const web=new PersonalWebSessions(()=>now),hours=60*60*1000;
 const connection=()=>{const events=new EventEmitter();return {once:(event:'close',listener:()=>void)=>events.once(event,listener),close:()=>events.emit('close')};};
 try{
  const held=web.adopt(f.auth),cookie=web.cookie(held,false).split(';')[0];
  const stream=connection();web.renew(cookie,new IncomingMessage(new Socket()),stream);
  for(let step=1;step<=4;step++){now+=6*hours;assert.equal(web.get(cookie),held,`connected ${step*6} hours with no other request`);}
  stream.close();
  now+=8*hours-1;assert.equal(web.get(cookie),held,'8 hours have not yet passed since the connection closed');
  now+=2;assert.equal(web.get(cookie),null,'8 hours after its last connection closed');
  // Another site's request holds nothing open.
  const other=web.adopt(f.auth),otherCookie=web.cookie(other,false).split(';')[0];
  const request=new IncomingMessage(new Socket());request.headers['sec-fetch-site']='cross-site';web.renew(otherCookie,request,connection());
  now+=8*hours+1;assert.equal(web.get(otherCookie),null,"another site's connection did not hold it");
  // Signing in again replaces the lease: the session is refused at once although its connection is still open.
  const leased=web.adopt(f.auth),leasedCookie=web.cookie(leased,false).split(';')[0],open=connection();
  web.renew(leasedCookie,new IncomingMessage(new Socket()),open);
  await login(f.auth);
  assert.equal(web.get(leasedCookie),null,'a lease no longer current refuses it with its connection open');
  open.close();assert.equal(web.get(leasedCookie),null,'and the connection closing does not bring it back');
 }finally{web.close();f.auth.suspend();}
});

test('WUA-30 signing in to the same user replaces the login lease and refuses old browser cookies',async()=>{
 const f=fixture(),web=new PersonalWebSessions();
 try{await login(f.auth);const lease=f.auth.accountLease(),cookie=web.cookie(web.adopt(f.auth),false);await login(f.auth);
 assert.equal(lease.signal.aborted,true);assert.throws(()=>lease.assertCurrent());assert.equal(web.get(cookie),null);assert.equal(f.auth.identity()?.userId,'alice');
 }finally{web.close();f.auth.suspend();}
});

test('V2U-04 a committed installation login survives a failed confirmation read',async()=>{
 const f=fixture();await login(f.auth);const committed=f.auth.identity();assert.equal(committed?.userId,'alice');
 f.waits.identity=async()=>{throw new Error('identity read failed');};
 const read=await f.auth.currentIdentity();
 assert.equal(read?.userId,'alice','a failed confirmation read falls back to the committed login instead of erasing it');
 assert.equal(f.auth.identity()?.userId,'alice');
 assert.equal(f.auth.offlineCached(),true,'the failed read only marks the identity as offline-cached');
 f.auth.suspend();
});
