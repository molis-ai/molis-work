import assert from 'node:assert/strict';
import test from 'node:test';
import {IncomingMessage} from 'node:http';
import {Socket} from 'node:net';
import {EventEmitter} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalAuth,PersonalWebSessions,personalCloudConfig} from '@molis-ai/molis-work-app-local-host/testing';
import {createTrialAuthPeer,trialAccountConfig} from '../examples/personal-trial-tools/mock-auth.mjs';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {PersonalSync} from '@molis-ai/molis-work-module-sync-replication';
import {syncRefusal} from './fixtures/sync-refusal.js';
const config=trialAccountConfig('http://127.0.0.1:8787','http://127.0.0.1:4173');
const control={assertCurrent(){}};
function fixture(){const values=new Map<string,string>();const store={assertWritable:()=>{},get:(k:string)=>values.get(k)??null,put:(k:string,v:string)=>{values.set(k,v);},delete:(k:string)=>{values.delete(k);}};let user='alice';const waits:{token?:()=>Promise<void>;identity?:()=>Promise<void>}={};const peer=createTrialAuthPeer({configuration:()=>config,user:()=>user,waits});const auth=new PersonalAuth(config,store,peer.fetch);return {auth,values,store,peer,waits,setUser:(v:string)=>{user=v;}};}
async function login(auth:PersonalAuth,email='alice@example.test'){
 await auth.begin(config.productOrigin+'/account/callback');
 const tx=await auth.authentication.create({purpose:'LOGIN',method:'EMAIL_PASSWORD'},control);
 await auth.authentication.submit(tx.handle,{step:'PASSWORD_LOGIN',email,password:'synthetic-fixture-password'},control);
 const result=await auth.authentication.submit(tx.handle,{step:'COMPLETE'},control);await auth.adoptLogin(false);auth.finishLogin();return result;
}
test('LOGIN-01 rejects a verified view for another user or login session before persistence',async()=>{
 const {auth,values}=fixture();
 await auth.begin(config.productOrigin+'/account/callback');
 const tx=await auth.authentication.create({purpose:'LOGIN',method:'EMAIL_PASSWORD'},control);
 await auth.authentication.submit(tx.handle,{step:'PASSWORD_LOGIN',email:'alice@example.test',password:'synthetic-fixture-password'},control);
 const {account}=await auth.authentication.submit(tx.handle,{step:'COMPLETE'},control) as {account?: import("@molis-ai/molis-work-contracts/services/account").AccountView};
 assert.ok(account?.state==='AUTHENTICATED');
 const before=[...values];
 await assert.rejects(auth.adoptLogin(false,{...account,user:{...account.user,userId:'someone-else'}}),{code:'account.forbidden'});
 await assert.rejects(auth.adoptLogin(false,{...account,session:{...account.session,loginSessionId:'different-session'}}),{code:'account.forbidden'});
 assert.deepEqual([...values],before);
 assert.equal(auth.identity(),null);
 auth.cancelLogin();
});
test('V2U-04 installation requires the complete Auth v1 environment, with one registered client',()=>{
 assert.deepEqual(personalCloudConfig({MOLIS_WORK_ACCOUNT_CONFIG:JSON.stringify(config)}),config);
 assert.equal(personalCloudConfig({MOLIS_WORK_AUTH_ORIGIN:config.authOrigin,MOLIS_WORK_AUTH_CLIENT_ID:config.clientId}),null);
 assert.throws(()=>personalCloudConfig({MOLIS_WORK_ACCOUNT_CONFIG:'{}'}), { code: "account.invalid_configuration" });
});

test('Auth v1 never restores or probes an installation record in the retired namespace', async t => {
  const f = fixture();
  await login(f.auth);
  f.auth.suspend();
  const [[current, record]] = [...f.values];
  assert.match(current, /^molis\.installation\.account:/);
  const retired = current.replace('account:', 'account.v2:');
  f.values.delete(current);
  f.values.set(retired, record);
  const reads: string[] = [];
  const restarted = new PersonalAuth(config, {
    ...f.store,
    get(key: string) { reads.push(key); return f.store.get(key); },
  }, async () => assert.fail('a retired credential must never reach Auth'));
  t.after(() => restarted.suspend());
  assert.equal(await restarted.currentIdentity(), null);
  assert.ok(reads.length && reads.every(key => key === current));
  assert.equal(f.values.get(retired), record);
});

test('T3 production account lease shares one refresh across sync 401s and stops on a second rejection', async t=>{
  const f=fixture();
  t.after(()=>f.auth.suspend());
  await login(f.auth);
  const lease=f.auth.accountLease();
  const oldBearer='Bearer '+await lease.accessToken();
  let rotations=0;
  // Login is complete. Further token exchanges at the Auth peer are refreshes.
  f.waits.token=async()=>{rotations++;};
  const home=mkdtempSync(join(tmpdir(),'sync-lease-401-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace(lease.authOrigin,lease.applicationId,lease.userId);
  ensureStorageSpace(home,space);
  const page={items:[],more:false,next:null};
  const firstWave=Promise.withResolvers<void>();
  const attempts=new Map<number,(string|null)[]>();
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:lease,registrations:[],
    async fetch(input,init){
      const url=new URL(String(input));
      assert.equal(url.pathname,'/v1/trash');
      const before=Number(url.searchParams.get('before'));
      const bearer=new Headers(init?.headers).get('Authorization');
      const sent=attempts.get(before)??[];
      attempts.set(before,sent);
      sent.push(bearer);
      assert.ok(sent.length<=2,'one original request and at most one retry per page');
      if(attempts.size===2)firstWave.resolve();
      await firstWave.promise;
      return bearer===oldBearer || before===2
        ? Response.json({error:'expired'},{status:401}) : Response.json(page);
    }});
  t.after(()=>client.close());
  const [recovered]=await Promise.all([
    client.trash(1),
    assert.rejects(client.trash(2),syncRefusal('account.login_required')),
  ]);
  assert.deepEqual(recovered,page);
  assert.equal(rotations,1);
  const newBearer='Bearer '+await lease.accessToken();
  assert.ok(newBearer!==oldBearer);
  for(const before of [1,2]){
    const sent=attempts.get(before)!;
    assert.equal(sent.length,2);
    assert.ok(sent[0]===oldBearer && sent[1]===newBearer,'both retries use the single rotated token');
  }
});
test('V2U-04 validated identity selects the Home; credentials stay in the secret store and restore through V2',async()=>{
 const f=fixture();assert.equal(f.auth.identity(),null);await login(f.auth);assert.equal(f.auth.identity()?.userId,'alice');
 assert.doesNotMatch(JSON.stringify(f.auth.identity()),/accessToken|refreshToken/);assert.equal(f.values.size,1);
 const restarted=new PersonalAuth(config,f.store,f.peer.fetch);assert.equal(restarted.identity(),null);assert.equal((await restarted.currentIdentity())?.userId,'alice');
 await f.auth.logout();assert.equal(f.auth.identity(),null);assert.doesNotMatch([...f.values.values()].join(''),/accessToken|refreshToken/);f.auth.suspend();restarted.suspend();
});
test('V2U-04 malformed persisted state never becomes an installation identity',async()=>{
 const f=fixture();await login(f.auth);for(const key of f.values.keys())f.values.set(key,JSON.stringify({user:{userId:'attacker',displayName:'Forged'}}));
 const restarted=new PersonalAuth(config,f.store,f.peer.fetch);await assert.rejects(restarted.currentIdentity(), { code: "account.unavailable" });assert.equal(restarted.identity(),null);f.auth.suspend();restarted.suspend();
});
test('V2U-07 suspension and cancellation fence delayed token adoption and preserve saved login on normal stop',async()=>{
 const f=fixture();let reached!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>{reached=r;}),gate=new Promise<void>(r=>{release=r;});f.waits.token=async()=>{reached();await gate;};
 const pending=login(f.auth);await waiting;f.auth.cancelLogin();release();await assert.rejects(pending, { code: "account.invalid_request" });assert.equal(f.auth.identity(),null);
 f.waits.token=undefined;await login(f.auth);const lease=f.auth.accountLease(),saved=[...f.values];f.auth.suspend();assert.throws(()=>lease.assertCurrent(), { message: "REPLICA_ACCOUNT_MISMATCH" });assert.deepEqual([...f.values],saved);
});
test('V2U-04 current-account leases and browser cookies cannot cross an account switch',async()=>{
 const f=fixture();await login(f.auth);const lease=f.auth.accountLease(),web=new PersonalWebSessions(),old=web.adopt(f.auth),cookie=web.cookie(old,false);
 await f.auth.logout();assert.equal(lease.signal.aborted,true);assert.throws(()=>lease.assertCurrent(), { message: "REPLICA_ACCOUNT_MISMATCH" });f.setUser('bob');await login(f.auth,'bob@example.test');assert.equal(web.get(cookie),null);assert.equal(f.auth.identity()?.userId,'bob');web.close();f.auth.suspend();
});
test('V2U-04 entry nonce is local, canceled before reuse, and never a remote code/token',async()=>{
 const f=fixture();const url=new URL(await f.auth.begin(config.productOrigin+'/account/callback'));assert.equal(url.origin,config.productOrigin);assert.equal(url.pathname,'/');assert.equal(url.searchParams.get('accountLogin'),f.auth.callbackState());assert.throws(()=>f.auth.cancel('forged'), { message: "INVALID_LOGIN_CALLBACK" });f.auth.cancelLogin();assert.equal(f.auth.loginPending(),false);f.auth.suspend();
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
 assert.equal(lease.signal.aborted,true);assert.throws(()=>lease.assertCurrent(), { message: "REPLICA_ACCOUNT_MISMATCH" });assert.equal(web.get(cookie),null);assert.equal(f.auth.identity()?.userId,'alice');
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

// BLIND-10: a login can run out (this computer's clock passes its own end time) or be ended earlier by Auth (every read and refresh
// answers 401 SESSION_EXPIRED from now on: revoked on another device, account disabled, signed out everywhere). `resume` signs in fresh.
function expiring(){
 const f=fixture();let revoked=false,offset=0;const sent:string[]=[];
 const now=()=>Date.now()+offset;
 const http:typeof fetch=async(input,init)=>{const path=new URL(String(input)).pathname;sent.push(path);
  if(revoked&&(path==='/api/v1/users/me'||path==='/api/v1/auth/token'))return Response.json({error:{code:'SESSION_EXPIRED'},requestId:'request_expired0'},{status:401});
  return f.peer.fetch(input,init);};
 // The peer issues sessions on the real clock: a later sign-in moves this computer's clock back to it.
 return {...f,auth:new PersonalAuth(config,f.store,http,now),http,now,sent,end:()=>{offset=91*86400000;},revoke:()=>{revoked=true;},resume:()=>{offset=0;revoked=false;}};
}
async function loginAs(auth:PersonalAuth,email:string,attachOnly:boolean){
 await auth.begin(config.productOrigin+'/account/callback');
 const tx=await auth.authentication.create({purpose:'LOGIN',method:'EMAIL_PASSWORD'},control);
 await auth.authentication.submit(tx.handle,{step:'PASSWORD_LOGIN',email,password:'synthetic-fixture-password'},control);
 await auth.authentication.submit(tx.handle,{step:'COMPLETE'},control);
 try{await auth.adoptLogin(attachOnly);}finally{auth.finishLogin();}
}
test('BLIND-10 C-11 a login that ran out keeps its person: same identity, generation and lease; only cloud work stops, and a restart still knows them',async()=>{
 const f=expiring();
 try{
  await login(f.auth);const lease=f.auth.accountLease(),generation=f.auth.accountGeneration(),cloud=f.auth.cloudSignal();
  f.end();
  assert.equal((await f.auth.currentIdentity())?.userId,'alice');assert.equal(f.auth.expired(),true);
  assert.equal(f.auth.accountGeneration(),generation,'the space is not switched');
  assert.equal(lease.signal.aborted,false);lease.assertCurrent();
  assert.equal(cloud.aborted,true,'cloud work (sync) is told to stop');
  const sent=f.sent.length;
  await assert.rejects(lease.accessToken(),{code:'account.login_required'});assert.equal(f.sent.length,sent,'no token request after expiry');
  const restarted=new PersonalAuth(config,f.store,f.http,f.now);
  try{assert.equal((await restarted.currentIdentity())?.userId,'alice');assert.equal(restarted.expired(),true);assert.equal(restarted.cloudSignal().aborted,true,'cloud work stays stopped after a restart');}
  finally{restarted.suspend();}
 }finally{f.auth.suspend();}
});
test('BLIND-10 C-11 a login Auth ended before its time (revoked, account gone) leaves this computer: identity, lease and space go; the same person signing in again comes back',async()=>{
 const f=expiring();
 try{
  await login(f.auth);const lease=f.auth.accountLease(),generation=f.auth.accountGeneration();
  const space=personalStorageSpace(lease.authOrigin,lease.applicationId,lease.userId).spaceId;
  f.revoke();
  assert.equal(await f.auth.currentIdentity(),null,'nobody is signed in on this computer any more');
  assert.equal(f.auth.expired(),false);assert.notEqual(f.auth.accountGeneration(),generation,'pages of the old login leave');
  assert.equal(lease.signal.aborted,true);assert.throws(()=>lease.assertCurrent(), { message: "REPLICA_ACCOUNT_MISMATCH" });
  const restarted=new PersonalAuth(config,f.store,f.http,f.now);
  try{assert.equal(await restarted.currentIdentity(),null,'a restart does not bring the person back');}finally{restarted.suspend();}
  f.resume();await login(f.auth);
  const back=f.auth.accountLease();
  assert.equal(personalStorageSpace(back.authOrigin,back.applicationId,back.userId).spaceId,space,'signing in again opens the same space: its data was kept');
 }finally{f.auth.suspend();}
});
test('BLIND-10 C-11 after expiry another account cannot take this computer from a browser check; the same person renews in place',async()=>{
 const f=expiring();
 try{
  await login(f.auth);const lease=f.auth.accountLease(),generation=f.auth.accountGeneration();
  f.end();await f.auth.currentIdentity();f.resume();
  f.setUser('bob');
  await assert.rejects(loginAs(f.auth,'bob@example.test',true),{code:'account.forbidden'});
  assert.equal(f.auth.identity()?.userId,'alice');assert.equal(f.auth.expired(),true);assert.equal(f.auth.accountGeneration(),generation);lease.assertCurrent();
  f.setUser('alice');
  await loginAs(f.auth,'alice@example.test',true);
  assert.equal(f.auth.expired(),false,'the same person signing in from the browser takes the login back');
  assert.equal(f.auth.accountGeneration(),generation,'their pages keep going: no reload');lease.assertCurrent();
  assert.equal(f.auth.cloudSignal().aborted,false);
  assert.ok((await lease.accessToken()).length>0,'the kept lease reaches the new login');
  const renewed=f.auth.accountLease();
  assert.equal(personalStorageSpace(renewed.authOrigin,renewed.applicationId,renewed.userId).spaceId,personalStorageSpace(lease.authOrigin,lease.applicationId,lease.userId).spaceId,
   '"the same person" is the same personal space: issuer, application and user, the key the Host opens the space by');
 }finally{f.auth.suspend();}
});
test('BLIND-10 C-11 after expiry a full sign-in by another account switches as before: the old lease ends',async()=>{
 const f=expiring();
 try{
  await login(f.auth);const lease=f.auth.accountLease(),generation=f.auth.accountGeneration();
  f.end();await f.auth.currentIdentity();f.resume();
  f.setUser('bob');await loginAs(f.auth,'bob@example.test',false);
  assert.equal(f.auth.identity()?.userId,'bob');assert.equal(f.auth.expired(),false);
  assert.notEqual(f.auth.accountGeneration(),generation);assert.equal(lease.signal.aborted,true);assert.throws(()=>lease.assertCurrent(), { message: "REPLICA_ACCOUNT_MISMATCH" });
 }finally{f.auth.suspend();}
});
