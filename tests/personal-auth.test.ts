import assert from 'node:assert/strict';
import test from 'node:test';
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

// BLIND-10: an Auth that refuses this login from now on (its access and refresh answer 401), and a login that can stop at the browser check.
function expiring(){
 const f=fixture();let ended=false;const sent:string[]=[];
 const http:typeof fetch=async(input,init)=>{const path=new URL(String(input)).pathname;sent.push(path);
  if(ended&&(path==='/api/v2/users/me'||path==='/api/v2/auth/token'))return Response.json({error:{code:'SESSION_EXPIRED'},requestId:'request_expired0'},{status:401});
  return f.peer.fetch(input,init);};
 return {...f,auth:new PersonalAuth(config,f.store,http),http,sent,end:()=>{ended=true;},resume:()=>{ended=false;}};
}
async function loginAs(auth:PersonalAuth,email:string,attachOnly:boolean){
 await auth.begin(config.productOrigin+'/account/callback');
 const tx=await auth.authentication.create({purpose:'LOGIN',method:'EMAIL_PASSWORD'},control);
 await auth.authentication.submit(tx.handle,{step:'PASSWORD_LOGIN',email,password:'synthetic-fixture-password'},control);
 await auth.authentication.submit(tx.handle,{step:'COMPLETE'},control);
 try{await auth.adoptLogin(attachOnly);}finally{auth.finishLogin();}
}
test('BLIND-10 C-11 an expired login keeps its person: same identity, generation and lease; only cloud work stops, and a restart still knows them',async()=>{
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
  const restarted=new PersonalAuth(config,f.store,f.http);
  try{assert.equal((await restarted.currentIdentity())?.userId,'alice');assert.equal(restarted.expired(),true);assert.equal(restarted.cloudSignal().aborted,true,'cloud work stays stopped after a restart');}
  finally{restarted.suspend();}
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
 }finally{f.auth.suspend();}
});
test('BLIND-10 C-11 after expiry a full sign-in by another account switches as before: the old lease ends',async()=>{
 const f=expiring();
 try{
  await login(f.auth);const lease=f.auth.accountLease(),generation=f.auth.accountGeneration();
  f.end();await f.auth.currentIdentity();f.resume();
  f.setUser('bob');await loginAs(f.auth,'bob@example.test',false);
  assert.equal(f.auth.identity()?.userId,'bob');assert.equal(f.auth.expired(),false);
  assert.notEqual(f.auth.accountGeneration(),generation);assert.equal(lease.signal.aborted,true);assert.throws(()=>lease.assertCurrent());
 }finally{f.auth.suspend();}
});
