import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import {accountPeer} from './fixtures/account-peer.js';
import {completeInstallationLogin} from './fixtures/installation-login.js';
import {trialAccountConfig} from '../examples/personal-trial-tools/mock-auth.mjs';
import {accountRefreshFixture,accountProbeCore} from './fixtures/account-refresh.js';
import {pagesManifest} from '@molis-ai/molis-work-plugin-pages';
import {projectPluginRevision} from '@molis-ai/molis-work-test-kit/local-host-http';
import { syncRoundResponse } from './fixtures/sync-round.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMolisWorkWebServer } from '../apps/desktop/launchers/web/server.js';
import { createServer, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { PersonalAuth, personalReturnPath } from '@molis-ai/molis-work-app-local-host/testing';
import { PERSONAL_ACCOUNT_CLIENT_SCRIPT } from '@molis-ai/molis-work-app-workbench/testing';
import { say, textArgs } from '@molis-ai/molis-work-plugin-sdk/ui';
import { PersonalWebSessions } from '@molis-ai/molis-work-app-local-host/testing';
import { createPersonalNativeSession, NATIVE_SESSION_FILE, NATIVE_SESSION_HEADER, changeMcpClientCredential } from '@molis-ai/molis-work-app-local-host/testing';
import { MolisWorkServer, withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';

test('native identity requires an owner-only header capability, never a cookie or desktop hint',()=>{
  const home=mkdtempSync(join(tmpdir(),'molis-native-proof-'));
  try {
    const verify=createPersonalNativeSession(home);
    const token=readFileSync(join(home,NATIVE_SESSION_FILE),'utf8');
    if(process.platform!=='win32')assert.equal(statSync(join(home,NATIVE_SESSION_FILE)).mode&0o777,0o600);
    const request=(headers:Record<string,string|string[]>)=>({headers}) as import("node:http").IncomingMessage;
    assert.equal(verify(request({[NATIVE_SESSION_HEADER]:token})),true);
    assert.equal(createPersonalNativeSession(home)(request({[NATIVE_SESSION_HEADER]:token})),true);
    const badHeaders: Record<string, string | string[]>[] = [{},{'x-molis-work-desktop':'1'},{cookie:'molis-work-native-session='+token},
      {[NATIVE_SESSION_HEADER]:'wrong'},{[NATIVE_SESSION_HEADER]:[token,token]}, {[NATIVE_SESSION_HEADER]:token+', '+token}];
    for(const headers of badHeaders) {
      assert.equal(verify(request(headers)),false);
    }
  } finally { rmSync(home,{recursive:true,force:true}); }
});

test('S-141 native login and restart remain isolated from ordinary browser sessions and UI hints',async()=>{
  const home=mkdtempSync(join(tmpdir(),'molis-native-login-'));
  // A restarted listener has a new transport; do not reuse undici's sockets from the stopped server.
  // Existing connection-revocation assertions remain in account-process-connection.test.ts.
  const request=(input:string,init:RequestInit={})=>globalThis.fetch(input,{...init,headers:{...Object.fromEntries(new Headers(init.headers)),Connection:'close'}});
  let user='native-alice';
  let authUnavailable=false;
  const peer=accountPeer(()=>user,async()=>{if(authUnavailable)throw Error('offline');}),upstream=peer.server;
  const listen=async(server:ReturnType<typeof createServer>,port=0)=>{
    await new Promise<void>(resolve=>server.listen(port,'127.0.0.1',resolve));const addr=server.address();assert.ok(addr&&typeof addr==='object');return 'http://127.0.0.1:'+addr.port;
  };
  const close=async(server:ReturnType<typeof createServer>)=>new Promise<void>(resolve=>server.close(()=>resolve()));
  await listen(upstream);
  const names=['MOLIS_WORK_ACCOUNT_CONFIG'];
  const before=names.map(name=>process.env[name]);process.env.MOLIS_WORK_ACCOUNT_CONFIG='';
  const controlToken='synthetic-native-control-token-0123456789';
  let server=createMolisWorkWebServer({homeDirectory:home,controlToken}), origin=await listen(server), seq=0;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(origin);
  const proof=readFileSync(join(home,NATIVE_SESSION_FILE),'utf8');
  const native=(path:string,post=false,body:unknown={},extra:Record<string,string>={})=>request(origin+path,{method:post?'POST':'GET',headers:{Origin:origin,[NATIVE_SESSION_HEADER]:proof,
    'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'native-test-'+(++seq),...extra},...(post?{body:JSON.stringify(body)}:{})});
  try {
    const spoof=await request(origin+'/api/personal/status?desktop=1',{headers:{'x-molis-work-desktop':'1'}});
    assert.equal((await spoof.json()).identity,null);
    assert.equal(existsSync(join(home,'security','secrets.json')),false);
    const begin=await native('/api/personal/login?returnTo=%2F',true);
    assert.equal(begin.status,200);const started=await begin.json(),attempt=started.loginAttempt;
    const callback=await completeInstallationLogin((path,init)=>native(path,true,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),started.loginUrl,'native-alice@example.test');
    assert.equal(callback.status,200);
    assert.doesNotMatch(callback.headers.get('set-cookie')??'',new RegExp(proof));
    const status=await (await native('/api/personal/status?attempt='+attempt)).json();
    assert.equal(status.identity.userId,'native-alice');assert.equal(status.loginCompleted,true);
    assert.equal(status.space,'account','ASR-02 login selects the installation account Home');
    for(const path of ['/api/personal/status','/api/personal/status?desktop=1']) {
      const response=await request(origin+path,{headers:{'x-molis-work-desktop':'1',cookie:'molis-work-native-session='+proof}});
      assert.equal((await response.json()).identity,null);
    }
    const ordinary=await request(origin+'/api/personal/logout?desktop=1',{method:'POST',headers:{Origin:origin,'content-type':'application/json',
      'x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'spoof-native-logout'},body:'{}'});
    assert.equal(ordinary.status,401);assert.equal((await(await native('/api/personal/status')).json()).identity.userId,'native-alice');
    assert.equal((await native('/api/personal/space',true)).status,400,'space selection must name an allowed kind');
    const attached=await request(origin+'/api/personal/native-attach?ticket='+status.browserSessionTicket,{method:'POST',headers:{Origin:origin,
      'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'native-attach-test'},body:'{}'});
    assert.equal(attached.status,200);
    const webCookie=attached.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await(await request(origin+'/api/personal/status',{headers:{Cookie:webCookie}})).json()).identity.userId,'native-alice');
    assert.equal((await native('/api/personal/space?kind=personal',true)).status,200);
    const scopes=await(await request(origin+'/api/spaces',{headers:{Cookie:webCookie}})).json();
    assert.equal(scopes.current.kind,'personal');assert.equal(scopes.current.ownerUserId,'native-alice');
    await close(server);server=createMolisWorkWebServer({homeDirectory:home,controlToken});origin=await listen(server,Number(new URL(origin).port));
    authUnavailable=true;
    const offline=await(await native('/api/personal/status')).json();
    assert.equal(offline.identity.userId,'native-alice','host shutdown must preserve native login');
    assert.equal(offline.offline,true);
    assert.equal(typeof offline.browserSessionTicket,'string','only the native caller can reattach while Auth is unavailable');
    const staleWeb=await(await request(origin+'/api/personal/status?desktop=1',{headers:{Cookie:webCookie,'x-molis-work-desktop':'1'}})).json();
    assert.equal(staleWeb.identity,null);
    assert.equal(staleWeb.browserSessionTicket,undefined,'old WebView cookie and desktop hint are not native proof');
    authUnavailable=false;
    const prepareNative=async(intent:'switch'|'logout')=>{
      const page='native-main';await native('/api/personal/status?page='+page);
      const start=await native('/api/personal/prepare?action=start&page='+page+'&intent='+intent,true);assert.equal(start.status,200);
      const {id}=await start.json();const ack=await native('/api/personal/prepare?action=ack&page='+page+'&id='+id,true);assert.equal((await ack.json()).ready,true);
      return '&page='+page+'&preparation='+id;
    };
    const staleTicket=offline.browserSessionTicket;
    const prepared=await prepareNative('switch');
    user='native-bob';const switched=await native('/api/personal/switch?returnTo=%2F'+prepared,true);assert.equal(switched.status,200);
    assert.equal((await completeInstallationLogin((path,init)=>native(path,true,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),(await switched.json()).loginUrl,'native-bob@example.test')).status,200);
    const bob=await(await native('/api/personal/status')).json();assert.equal(bob.identity.userId,'native-bob');
    const attachTicket=(ticket:string,id:string)=>request(origin+'/api/personal/native-attach?ticket='+ticket,{method:'POST',headers:{Origin:origin,
      'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':id},body:'{}'});
    const stale=await attachTicket(staleTicket,'stale-alice-ticket');
    assert.equal(stale.status,401,'S-141 an old login generation ticket is refused');
    assert.equal(stale.headers.get('set-cookie'),null,'refusal issues no browser session');
    const fresh=await attachTicket(bob.browserSessionTicket,'fresh-bob-ticket');assert.equal(fresh.status,200);
    assert.equal((await attachTicket(bob.browserSessionTicket,'replayed-bob-ticket')).status,401,'tickets remain single use');
    // RB-P1-06: a stale page preparation is the cohort's own 403 refusal, never flattened into "account service unavailable".
    for(const stalePath of ['/api/personal/prepare?action=ack&page=native-main&id=not-the-current-preparation','/api/personal/logout?page=native-main&preparation=not-the-current-preparation']){
      const refused=await native(stalePath,true);assert.equal(refused.status,403,stalePath);
      const refusal=await refused.json();assert.equal(refusal.code,'actions.forbidden',stalePath);
      assert.equal(refusal.text_key,'workbench.account.account-state-changed-go-back-reload-before-continuing',stalePath);
    }
    const logoutPrepared=await prepareNative('logout');assert.equal((await native('/api/personal/logout?'+logoutPrepared.slice(1),true)).status,200);
    assert.equal((await(await native('/api/personal/status')).json()).identity,null);
    assert.equal(existsSync(join(home,'personal')),false,'login never claims existing local assets');
  } finally {
    await close(server);await close(upstream);
    names.forEach((name,i)=>{if(before[i]===undefined)delete process.env[name];else process.env[name]=before[i];});
    rmSync(home,{recursive:true,force:true});
  }
});

test('ASR-02/10 PCSYNC-02/04/05/06 Host keeps manual runs separate and preserves opted-in sync across explicit logout/login',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const home=mkdtempSync(join(tmpdir(),'sync-host-device-'));
  let syncRequests=0;
  const peer=accountPeer(()=> 'alice'),upstream=peer.server;
  const listen=async(value:ReturnType<typeof createServer>,port=0)=>{
    await new Promise<void>(resolve=>value.listen(port,'127.0.0.1',resolve));const address=value.address();assert.ok(address&&typeof address==='object');return 'http://127.0.0.1:'+address.port;
  };
  const close=async(value:ReturnType<typeof createServer>)=>new Promise<void>(resolve=>value.close(()=>resolve()));
  await listen(upstream);
  const names=['MOLIS_WORK_ACCOUNT_CONFIG','MOLIS_WORK_SYNC_LOCAL'];
  const previous=names.map(name=>process.env[name]);process.env.MOLIS_WORK_ACCOUNT_CONFIG='';process.env.MOLIS_WORK_SYNC_LOCAL='1';
  let spaceId='',historyKey='';const original=fetch;
  const historyCollection=pagesManifest.sync!.collections.find(row=>row.id==='documents')!;
  const historySelection={plugin_uuid:pagesManifest.plugin_uuid,collection_id:historyCollection.id};let syncSelections:typeof historySelection[]=[];const historyWrites:unknown[]=[];
  t.mock.method(globalThis,'fetch',(async(input,init)=>{
    if(new URL(String(input)).origin!=='http://127.0.0.1:8788')return original(input,init);
    syncRequests++;const url=new URL(String(input));
    if(url.pathname==='/v1/round')return syncRoundResponse({spaceId,revision:1,selections:syncSelections},0);
    if(url.pathname==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:0});
    if(url.pathname==='/v1/changes')return Response.json({events:[],more:false});
    if(url.pathname==='/v1/history/keys')return Response.json({items:[{key:historyKey,currentRevision:1,versions:1,retainedAt:1000}],more:false,next:null});
    if(url.pathname==='/v1/history')return Response.json({items:[{revision:2,createdAt:1000,current:false,retained:true,pinned:true,retainedUntil:null,action:'archive'}],more:false,next:null,currentRevision:1});
    if(url.pathname==='/v1/history/version')return Response.json({event:{key:historyKey,revision:2,base:1,operationId:'archive',value:null,attachments:[]},createdAt:1000,currentRevision:1,retained:true,pinned:true,retainedUntil:null});
    if(url.pathname==='/v1/history/restore'||url.pathname==='/v1/history/purge'){historyWrites.push(JSON.parse(String(init?.body)));return Response.json({accepted:true,revision:3});}
    return Response.json({spaceId,revision:1,selections:syncSelections});
  }) as typeof fetch);
  const rootToken='synthetic-device-root-control-0123456789';
  let server=createMolisWorkWebServer({homeDirectory:home,controlToken:rootToken}),origin=await listen(server),cookie='',token=rootToken,sequence=0;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(origin);
  const request=async(path:string,method='GET',body:object={},extra:Record<string,string>={})=>{
    const response=await fetch(origin+path,{method,headers:{Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':token,'x-molis-work-idempotency-key':'device-'+(++sequence),...extra},...(method==='GET'?{}:{body:JSON.stringify(body)}),redirect:'manual'});
    if(response.headers.get('set-cookie')?.startsWith('molis-work-session='))cookie=response.headers.get('set-cookie')!.split(';')[0];
    assert.ok(response.status<400,'unexpected HTTP '+response.status+' for '+path+': '+(response.status>=400?await response.clone().text():''));return response;
  };
  const prepareLogout=async()=>{
    await request('/api/personal/status?page=device');const start=await request('/api/personal/prepare?action=start&page=device&intent=logout','POST');const {id}=await start.json();
    const ack=await request('/api/personal/prepare?action=ack&page=device&id='+id,'POST');assert.equal((await ack.json()).ready,true);return '?page=device&preparation='+id;
  };
  let historyProject: {project_id:string} | undefined;
  const login=async()=>{
    const begun=await request('/api/personal/login','POST');await completeInstallationLogin((path,init)=>request(path,'POST',JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),(await begun.json()).loginUrl,'alice@example.test');
    await request('/api/personal/space?kind=personal','POST');
    const scopes=await(await request('/api/spaces')).json();spaceId=scopes.current.spaceId;
    token=readFileSync(join(home,'spaces',spaceId,'config/web-control-token'),'utf8').trim();
    // Pages is a project Runtime owner on main; opening that project is the person's activation, not sync discovery.
    let project=historyProject;
    if(!project){
      project=historyProject=(await(await request('/api/settings/projects','POST',{display_name:'History fixture',user_confirmed:true})).json()).project as {project_id:string};
      // Pages is not on in a new project (batch 107): the person adds it to the project whose pages are synced.
      const expected_revision=await projectPluginRevision({get:async<Answer>(path:string)=>(await request(path)).json() as Promise<Answer>},project.project_id);
      await request('/api/settings/projects/'+encodeURIComponent(project.project_id)+'/plugins','POST',{plugin_id:builtinPluginUuid('pages'),expected_revision});
    }
    // A wire key names the partition its page is in (batch 107).
    historyKey=JSON.stringify([project.project_id,JSON.stringify([project.project_id,'document','page'])]);
    await request('/projects/'+encodeURIComponent(project.project_id)+'/');
  };
  try{
    await login();const initial=await(await request('/api/sync')).json();
    assert.equal(initial.space_kind, 'personal');
    assert.deepEqual(initial.device,{automatic:null});assert.equal(syncRequests,0);
    const projectsCol=initial.collections.find((c:{selection:{plugin_uuid:string;collection_id:string}})=>c.selection.plugin_uuid==='io.molis.work.module.projects.v1'&&c.selection.collection_id==='projects');
    const artifactsCol=initial.collections.find((c:{selection:{plugin_uuid:string;collection_id:string}})=>c.selection.plugin_uuid==='system.artifacts');
    assert.equal(projectsCol?.group,'platform','Host marks project catalog collection as platform');
    assert.equal(artifactsCol?.group,'platform','Host marks platform artifacts collection as platform');
    const stale=await fetch(origin+'/api/sync/run',{method:'POST',headers:{Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':token,'x-molis-work-idempotency-key':'stale-sync-space','x-molis-sync-space':'another-account-space'},body:'{}'});
    assert.equal(stale.status,409);assert.equal(syncRequests,0,'a stale dialog cannot start another space sync');
    for(const state of [undefined,'', 'not-a-comparison', 'A'.repeat(64)]){
      const refused=await fetch(origin+'/api/sync/resolve',{method:'POST',headers:{Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':token,'x-molis-work-idempotency-key':'uninspected-choice-'+(++sequence),'x-molis-sync-space':spaceId},body:JSON.stringify({namespace:'unknown',key:'asset',choice:'remote',revision:1,state})});
      assert.equal(refused.status,409);assert.match((await refused.json()).error,/请先查看最新的冲突版本/);
    }
    assert.equal(syncRequests,0,'PCSYNC-15/16 no inspected content token means no conflict decision or remote call');
    await request('/api/sync/run','POST');assert.equal(syncRequests,1,'one authenticated idle summary includes policy and quota without separate reads');
    t.mock.timers.tick(60000);assert.equal(syncRequests,1);
    for(const path of ['/history/keys','/history','/history/version']){
      const refused=await fetch(origin+'/api/sync'+path+'?namespace=unknown&key=asset&revision=2',{headers:{Cookie:cookie,Origin:origin,'x-molis-work-control-token':token,'x-molis-sync-space':spaceId}});
      assert.equal(refused.status,409);
    }
    assert.equal(syncRequests,1,'history reads cannot bypass selection or create a remote request');
    syncSelections=[historySelection];await request('/api/sync/run','POST');
    const selectedStatus=await(await request('/api/sync')).json();assert.equal(selectedStatus.error,null,JSON.stringify(selectedStatus));
    const ns=JSON.stringify([historySelection.plugin_uuid,historySelection.collection_id]),query='?'+new URLSearchParams({namespace:ns,key:historyKey,revision:'2'});
    const listed=await(await request('/api/sync/history/keys?'+new URLSearchParams({namespace:ns}))).json();assert.equal(listed.items[0].key,historyKey);
    const version = (await(await request('/api/sync/history'+query)).json()).items[0];
    assert.equal(version.revision,2);
    assert.equal(version.createdAt,1000,'the Host preserves the server timestamp in milliseconds for the settings page');
    const inspected=await(await request('/api/sync/history/version'+query)).json();assert.equal(inspected.value,null);assert.equal(inspected.currentRevision,1);
    const source={namespace:ns,key:historyKey,sourceRevision:2,revision:1};
    await request('/api/sync/history/restore','POST',{...source,operationId:'inspect-then-restore'});
    const beforePurge=syncRequests;
    const purge=(confirm:boolean)=>fetch(origin+'/api/sync/history/purge',{method:'POST',headers:{Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':token,'x-molis-work-idempotency-key':'history-purge-'+confirm,'x-molis-sync-space':spaceId},body:JSON.stringify({...source,confirm})});
    const refusedPurge=await purge(false);
    assert.equal(refusedPurge.status,409);
    const purgeKey='common.error.sync-confirm-purge';
    assert.deepEqual(await refusedPurge.json(),{code:'actions.conflict',text_key:purgeKey,error:say.text({owner:'workbench',key:purgeKey})});
    assert.equal(syncRequests,beforePurge);
    assert.equal((await purge(true)).status,200);
    assert.deepEqual(historyWrites,[{...source,operationId:'inspect-then-restore',policyRevision:1},{...source,confirm:true}],'Host forwards the inspected revisions and only forwards purge after confirmation');
    assert.equal((await (await request('/api/sync/device','PUT',{automatic:true})).json()).space_kind,'personal');
    await request('/api/sync/run','POST');const enabled=syncRequests;assert.ok(enabled>=2);
    await request('/api/personal/logout'+await prepareLogout(),'POST');
    t.mock.timers.tick(60000);assert.equal(syncRequests,enabled,'ASR-10 explicit logout cancels the old timer');
    token=rootToken;await login();
    await request('/api/sync/run','POST');assert.ok(syncRequests>enabled,'re-entering restores the opted-in loop');
    await close(server);server=createMolisWorkWebServer({homeDirectory:home,controlToken:rootToken});origin=await listen(server,Number(new URL(origin).port));cookie='';token=rootToken;
    const before=syncRequests;await login();await request('/api/sync/run','POST');assert.ok(syncRequests>before);
    assert.deepEqual((await(await request('/api/sync')).json()).device,{automatic:true});
    await request('/api/personal/logout'+await prepareLogout(),'POST');const signedOut=syncRequests;t.mock.timers.tick(60000);assert.equal(syncRequests,signedOut);
  }finally{
    await close(server);await close(upstream);
    names.forEach((name,index)=>{if(previous[index]===undefined)delete process.env[name];else process.env[name]=previous[index];});rmSync(home,{recursive:true,force:true});
  }
});

test('web sessions expire, reject duplicate cookies and do not survive restart',()=>{
  let now=1000;const sessions=new PersonalWebSessions(()=>now);
  const config=trialAccountConfig('http://127.0.0.1:8787','http://127.0.0.1:4173');
  const auth=new PersonalAuth(config,{get:()=>null,put:()=>{},delete:()=>{},assertWritable:()=>{}});
  const a=sessions.adopt(auth),b=sessions.adopt(auth);
  const before=sessions.cookie(a,true).split(';')[0];
  assert.equal(sessions.get(before),a);assert.match(sessions.cookie(a,true),/HttpOnly; SameSite=Lax; Secure$/,'the cookie lasts the browser session: the Host\'s idle end is the only one');
  assert.match(sessions.cookie(null,true),/=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/,'signing out still clears it');
  assert.equal(sessions.get(before+'; '+before),null);
  assert.equal(sessions.get(sessions.cookie(b,false).split(';')[0]),b);
  assert.equal(new PersonalWebSessions().get(sessions.cookie(a,false).split(';')[0]),null);
  const current=sessions.cookie(a,false).split(';')[0];now+=8*60*60*1000;
  assert.equal(sessions.get(current),null);assert.equal(a.auth.identity(),null);
});

test("S-account-refresh an account session's timer does not end a session used since it was made, and removes one left idle",t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let now=0;const hours=60*60*1000,sessions=new PersonalWebSessions(()=>now);
  const auth=new PersonalAuth(trialAccountConfig('http://127.0.0.1:8787','http://127.0.0.1:4173'),{get:()=>null,put:()=>{},delete:()=>{},assertWritable:()=>{}});
  t.after(()=>sessions.close());
  const session=sessions.adopt(auth),cookie=sessions.cookie(session,false).split(';')[0];
  // Removing a session clears its pending navigation: that is how this test sees the timer act, without a read that would renew it.
  session.navigation={id:'synthetic-navigation',returnTo:'/',complete:false,expires:Number.MAX_SAFE_INTEGER};
  now=5*hours;sessions.renew(cookie,new IncomingMessage(new Socket()));assert.equal(sessions.get(cookie),session);
  // Its first 8 hours run out: the timer finds the end moved to 13 hours and waits again.
  now=8*hours+1;t.mock.timers.tick(8*hours);
  assert.notEqual(session.navigation,null,'a session used since it was made outlives its first timer');
  // Left idle past its end, the timer removes it.
  now=13*hours+1;t.mock.timers.tick(8*hours);
  assert.equal(session.navigation,null,'a session idle for 8 hours is removed by its timer');
  assert.equal(sessions.get(cookie),null);
});

// S-account-refresh: the Host keeps the request that opened a space and checks it again on its own (sweeps after any account request,
// sync, attachments). Those re-checks read the session and never renew it: only the page's own requests do, so a page closed while the
// Host keeps working still ends 8 idle hours after its last request.
test("S-account-refresh the Host's own re-checks of an old page request do not keep an account session alive",async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);let now=Date.now();t.mock.method(Date,'now',()=>now);const hours=60*60*1000;
 try{
  const {identity}=await f.login('alice');assert.equal(identity.userId,'alice');
  assert.equal((await f.request('/')).status,200,'the page opens its space, which keeps this request to check later');
  // The page's own requests renew it.
  now+=5*hours;assert.equal((await f.status()).identity?.userId,'alice');
  now+=5*hours;assert.equal((await f.status()).identity?.userId,'alice','in use 10 hours after login');
  // Then the page is closed. Another browser's account requests make the Host sweep, which checks the kept request again each time.
  for(let step=0;step<7;step++){now+=hours;assert.equal((await fetch(f.origin+'/api/personal/status',{headers:{Origin:f.origin}})).status,200);}
  now+=hours+60_000;
  assert.equal((await f.status()).identity??null,null,"8 idle hours after the page's last request, however often the Host checked it");
 }finally{await f.close();}
});

// S-account-refresh (the user's choice, 2026-12-02): a page still connected is in use. Its account event stream, let through by the
// guard, keeps the session valid past 8 hours with no other request (only the stream's own heartbeats, which never renew).
test("S-account-refresh a page connected only by its account event stream stays signed in past 8 hours",async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);let now=Date.now();t.mock.method(Date,'now',()=>now);const hours=60*60*1000;
 const stop=new AbortController();
 try{
  await f.login('alice');
  const {pageBinding}=await (await f.request('/api/personal/status?page=connected-page')).json();
  // The page holds its page session as a browser does: the cookie its document was given.
  const document=await fetch(f.origin+'/',{headers:{Cookie:f.cookie}});assert.equal(document.status,200);
  const pageCookie=document.headers.getSetCookie().find(value=>value.startsWith('molis-work-web-'))?.split(';')[0];assert.ok(pageCookie);
  const events=await fetch(f.origin+'/api/personal/events?page=connected-page&binding='+pageBinding,{headers:{Cookie:f.cookie+'; '+pageCookie,Origin:f.origin,Accept:'text/event-stream'},signal:stop.signal});
  assert.equal(events.status,200);assert.match(events.headers.get('content-type')??'',/event-stream/u);
  now+=9*hours;
  assert.equal((await f.status()).identity?.userId,'alice','9 hours with only its event stream open');
 }finally{stop.abort();await f.close();}
});

// Only a page's stream holds the account session: one sent with the account cookie alone, no page session, renews it once and holds
// nothing open.
test("S-account-refresh an account event stream without a page session does not keep the account session alive",async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);let now=Date.now();t.mock.method(Date,'now',()=>now);const hours=60*60*1000;
 const stop=new AbortController();
 try{
  await f.login('alice');
  const {pageBinding}=await (await f.request('/api/personal/status?page=bare-page')).json();
  const events=await fetch(f.origin+'/api/personal/events?page=bare-page&binding='+pageBinding,{headers:{Cookie:f.cookie,Origin:f.origin,Accept:'text/event-stream'},signal:stop.signal});
  assert.equal(events.status,200);
  now+=8*hours+60_000;
  assert.equal((await f.status()).identity??null,null,'8 idle hours: the stream had no page session to hold it');
 }finally{stop.abort();await f.close();}
});

test('account scripts parse and return destinations reject external and auth routes',()=>{
  assert.doesNotThrow(()=>new Function(PERSONAL_ACCOUNT_CLIENT_SCRIPT));
  assert.equal(personalReturnPath('/projects/demo?view=work#task'),'/projects/demo?view=work#task');
  for(const input of ['https://evil.test','//evil.test','/\\evil.test','/account/callback','/api/personal/logout','/projects/../account','/projects/x\n'])assert.equal(personalReturnPath(input),'/');
});

test('ASR-02/03 web login binds the installation account and stale browser cookies never select another account',async()=>{
  const home=mkdtempSync(join(tmpdir(),'molis-personal-flow-'));
  let user='alice';
  const peer=accountPeer(()=>user),upstream=peer.server;
  await new Promise<void>(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const address=upstream.address();assert.ok(address&&typeof address==='object');
  const names=['MOLIS_WORK_ACCOUNT_CONFIG'];
  const old=names.map(name=>process.env[name]);process.env.MOLIS_WORK_ACCOUNT_CONFIG='';
  const controlToken='synthetic-control-token-0123456789abcdef';
  const server=createMolisWorkWebServer({homeDirectory:home,controlToken});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const local=server.address();assert.ok(local&&typeof local==='object');const origin=`http://127.0.0.1:${local.port}`;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(origin);
  let sequence=0, cookie='';
  const browser=async(path:string,init:RequestInit={})=>{
    const response=await fetch(origin+path,{...init,headers:{Cookie:cookie,Origin:origin,'x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'account-request-'+(++sequence),...init.headers}});
    if(response.headers.get('set-cookie')?.startsWith('molis-work-session='))cookie=response.headers.get('set-cookie')!.split(';')[0];
    return response;
  };
  const post=(path:string)=>browser(path,{method:'POST',headers:{Origin:origin,'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'account-flow-'+(++sequence)},body:'{}'});
  const status=async(query='')=>(await browser('/api/personal/status'+query)).json();
  try{
    // unified-account v2 regression 11: an external top-level entry issues no credentials or login; only its same-origin follow-up may do so.
    const external=await fetch(origin+'/',{headers:{'sec-fetch-site':'cross-site','sec-fetch-dest':'document'}});
    assert.equal(external.status,200);assert.equal(external.headers.get('set-cookie'),null);
    const entry=await external.text();assert.match(entry,/location\.replace\(location\.href\)/);assert.doesNotMatch(entry,/molis-work-page-session|molisWorkRequest/);
    const crossWrite=await fetch(origin+'/api/personal/login',{method:'POST',headers:{Origin:'https://outside.invalid','content-type':'application/json','sec-fetch-site':'cross-site'},body:'{}'});
    assert.equal(crossWrite.status,403);assert.equal(crossWrite.headers.get('set-cookie'),null);
    const start=await post('/api/personal/login?returnTo='+encodeURIComponent('/projects/demo?view=work#task'));
    assert.equal(start.status,200);
    const login=await start.json();assert.ok(login.loginAttempt);const preLoginCookie=cookie;
    // WUA-29: reload/reopen resumes the owner's anonymous attempt, never steals a different browser's attempt.
    const resumed=await post('/api/personal/login');assert.equal(resumed.status,200);assert.deepEqual(await resumed.json(),login);
    const foreign=await fetch(origin+'/api/personal/login',{method:'POST',headers:{Origin:origin,'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'foreign-resume'},body:'{}'});
    assert.equal(foreign.status,409);assert.equal(foreign.headers.get('set-cookie'),null,'a refused parallel entry cannot overwrite the pending login cookie');assert.equal((await status()).loginPending,true);
    const nonce=new URL(login.loginUrl).searchParams.get('accountLogin')!;
    const stolen=await fetch(origin+'/api/account/auth/transactions',{method:'POST',headers:{Origin:origin,'content-type':'application/json','x-molis-account-login':nonce,'x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'stolen-login'},body:JSON.stringify({purpose:'LOGIN',method:'EMAIL_PASSWORD'})});
    assert.equal(stolen.status,403,'a page control token without the browser login cookie cannot use the pending login');
    const callback=await completeInstallationLogin(browser,login.loginUrl,'alice@example.test');assert.equal(callback.status,200);assert.match(callback.headers.get('set-cookie')!,/HttpOnly; SameSite=Lax/);assert.notEqual(cookie,preLoginCookie);
    const another=await fetch(origin+'/api/personal/status',{headers:{Cookie:preLoginCookie}});assert.equal((await another.json()).identity,null);
    assert.equal((await(await fetch(origin+'/api/personal/status')).json()).identity,null);
    assert.doesNotMatch(JSON.stringify(await status()),/access_token|refresh_token|synthetic-access|synthetic-refresh/,'account controls never return installation credentials');
    const legacy=await fetch(origin+'/account',{redirect:'manual'});assert.equal(legacy.status,404,'retired /account bookmark redirect removed');
    const prepare=async(intent:'switch'|'logout')=>{
      await status('?page=flow');const start=await post('/api/personal/prepare?action=start&page=flow&intent='+intent);assert.equal(start.status,200);
      const {id}=await start.json();const ack=await post('/api/personal/prepare?action=ack&page=flow&id='+id);assert.equal((await ack.json()).ready,true);return '&page=flow&preparation='+id;
    };
    const switchPrepared=await prepare('switch');
    const switchResponse=await post('/api/personal/switch?returnTo=%2Fprojects%2Fdemo'+switchPrepared);
    const switching=await switchResponse.json();
    const waiting=await status('?pending=1&attempt='+switching.loginAttempt);assert.equal(waiting.identity.userId,'alice');assert.equal(waiting.loginCompleted,undefined);
    user='bob';
    const switched=await completeInstallationLogin(browser,switching.loginUrl,'bob@example.test');
    assert.equal(switched.status,200);
    assert.equal((await status('?pending=1&attempt='+login.loginAttempt)).loginCompleted,undefined);
    const done=await status('?pending=1&attempt='+switching.loginAttempt);assert.equal(done.loginCompleted,true);assert.equal(done.identity.userId,'bob');
    const logoutPrepared=await prepare('logout');const logout=await post('/api/personal/logout?returnTo=%2Fprojects%2Fdemo'+logoutPrepared);
    assert.deepEqual(await logout.json(),{signedOut:true,remoteRevoked:true,redirectTo:'/projects/demo'});
    assert.equal((await status()).identity,null);assert.match(logout.headers.get('set-cookie')!,/molis-work-session=;.*Max-Age=0/);
    const unsafe=await post('/api/personal/local?returnTo=https%3A%2F%2Fevil.test');assert.equal(unsafe.status,404,'ASR-02 retired /api/personal/local route is not served');assert.equal(unsafe.headers.get('location'),null);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));await new Promise<void>(resolve=>upstream.close(()=>resolve()));
    names.forEach((name,i)=>{if(old[i]===undefined)delete process.env[name];else process.env[name]=old[i];});rmSync(home,{recursive:true,force:true});
  }
});

test('AC-T5-03 and AC-T5-04: account page reports missing or invalid config and rejects cross-origin login',async()=>{
  const home=mkdtempSync(join(tmpdir(),'molis-personal-http-'));
  const names=['MOLIS_WORK_ACCOUNT_CONFIG'];
  const old=names.map(name=>process.env[name]);names.forEach(name=>delete process.env[name]);
  const server=createMolisWorkWebServer({homeDirectory:home,controlToken:'synthetic-control-token-0123456789abcdef'});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');const origin=`http://127.0.0.1:${address.port}`;
  try{
    const account=await fetch(`${origin}/account`,{redirect:'manual'});assert.equal(account.status,404);
    const entry=await fetch(origin+'/?accountEntry=1',{redirect:'manual'});
    assert.equal(entry.status,200);
    assert.equal(entry.headers.get('location'),null);
    assert.doesNotMatch(entry.headers.get('set-cookie')??'',/molis-work-session=/);
    const html=await entry.text();
    // LOGIN-03 The first document contains the login client, with no second navigation or session cookie.
    assert.match(html,/<body[^>]*data-account-entry/);
    assert.match(html,/<button[^>]*data-unified-account-link/);
    assert.match(html,/\/api\/personal\/login\?entry=1/);
    assert.doesNotMatch(html,/url\.searchParams\.set\('accountEntry','1'\)/);
    assert.doesNotMatch(html,/<(?:button|a)\b[^>]*\sdata-account-link\b/);
    assert.doesNotMatch(html,/refresh_token|access_token/);
    const expectedStatus={configured:false,identity:null,accountChanged:false,ready:false,switching:false};
    const status=await fetch(`${origin}/api/personal/status`);
    assert.equal(status.status,200);
    const missingStatus=await status.json();
    assert.deepEqual(missingStatus,{
      ...expectedStatus,configReason:'missing_env',
      configHint:say.text({owner:'workbench',key:'common.error.account-config-missing-env'}),
    });
    const login=()=>fetch(origin+'/api/personal/login',{method:'POST',headers:{Origin:origin,'content-type':'application/json',
      'x-molis-work-control-token':'synthetic-control-token-0123456789abcdef','x-molis-work-idempotency-key':crypto.randomUUID()},body:'{}'});
    const missing=await login();
    assert.equal(missing.status,503);
    assert.equal(missing.headers.get('set-cookie'),null);
    assert.deepEqual(await missing.json(),{error:missingStatus.configHint,code:'actions.service_unavailable',text_key:'common.error.account-config-missing-env'});
    for(const malformed of ['{bad-json-test-private-value','[]','{}','null','{"foo":"bar"}']){
      process.env.MOLIS_WORK_ACCOUNT_CONFIG=malformed;
      const invalid=await fetch(`${origin}/api/personal/status`);
      assert.equal(invalid.status,200);
      const invalidStatus=await invalid.json();
      assert.deepEqual(invalidStatus,{
        ...expectedStatus,configReason:'invalid_json',
        configHint:say.text({owner:'workbench',key:'common.error.account-config-invalid-env'}),
      });
      assert.equal(Object.values(invalidStatus).includes(malformed),false);
      const invalidLogin=await login();
      assert.equal(invalidLogin.status,503);
      assert.equal(invalidLogin.headers.get('set-cookie'),null);
      assert.deepEqual(await invalidLogin.json(),{error:invalidStatus.configHint,code:'actions.service_unavailable',text_key:'common.error.account-config-invalid-env'});
    }
    delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    const rejected=await fetch(`${origin}/api/personal/login`,{method:'POST',headers:{Origin:'https://attacker.example','content-type':'application/json'},body:'{}'});
    assert.equal(rejected.status,403);
  }finally{
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    names.forEach((name,i)=>{if(old[i]===undefined)delete process.env[name];else process.env[name]=old[i];});
    rmSync(home,{recursive:true,force:true});
  }
});

test('ASR-02 first launch shows the login entry and refuses an anonymous business workspace',async()=>{
  const home=mkdtempSync(join(tmpdir(),'molis-personal-local-'));
  const names=['MOLIS_WORK_ACCOUNT_CONFIG'];
  const old=names.map(name=>process.env[name]);
  const values=[JSON.stringify({...trialAccountConfig('https://auth.example.test','http://127.0.0.1:4173'),environmentKind:'TEST'})];
  names.forEach((name,i)=>process.env[name]=values[i]);
  const controlToken='synthetic-control-token-0123456789abcdef';
  const server=createMolisWorkWebServer({homeDirectory:home,controlToken});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');const origin=`http://127.0.0.1:${address.port}`;
  try{
    const first=await fetch(origin+'/?desktop=1',{redirect:'manual'});
    assert.notEqual(first.headers.get('location'),'/welcome?desktop=1');
    const welcome=await fetch(origin+'/welcome',{redirect:'manual'});assert.equal(welcome.headers.get('location'),null);
    assert.match(await welcome.text(),/<body[^>]*data-account-entry/,'the retired /welcome is no page of its own: like any other path, it shows the login entry');
    const entry=await fetch(origin+'/',{redirect:'manual'});
    assert.equal(entry.status,200);
    assert.equal(entry.headers.get('location'),null);
    assert.doesNotMatch(entry.headers.get('set-cookie')??'',/molis-work-session=/);
    const html=await entry.text();
    assert.match(html,/<body[^>]*data-account-entry/);
    assert.doesNotMatch(html,/<body[^>]*data-account-registering/);
    assert.doesNotMatch(html,/<(?:button|a)\b[^>]*\sdata-account-link\b/);
    assert.equal(first.status,200);
    assert.match(await first.text(),/<body[^>]*data-account-entry/);
    // Not even with the installation's control token or with the proof of the page that asks for the sign-in: the device's space stays shut.
    const cookie=entry.headers.getSetCookie().map(value=>value.split(';')[0]).join('; '),page=html.match(/name="molis-work-page-session" content="([^"]+)"/)![1]!;
    for(const held of [{'x-molis-work-control-token':controlToken},{Cookie:cookie,'x-molis-work-page-session':page}] as Record<string,string>[]){
      for(const path of ['/api/spaces','/api/account/session','/api/settings/projects','/api/settings/diagnostics','/projects/personal/api/events'])
        assert.equal((await fetch(origin+path,{headers:{Origin:origin,...held}})).status,401,path+' '+Object.keys(held).join());
      const written=await fetch(origin+'/api/settings/projects',{method:'POST',headers:{Origin:origin,'content-type':'application/json','x-molis-work-idempotency-key':crypto.randomUUID(),...held},body:JSON.stringify({display_name:'Nobody signed in',user_confirmed:true})});
      assert.equal(written.status,401);
      assert.equal((await fetch(origin+'/api/sync',{headers:{Origin:origin,...held}})).status,403);
    }
    const bad=await fetch(origin+'/api/personal/local',{method:'POST',headers:{Origin:'https://attacker.example'},body:'{}'});
    assert.equal(bad.status,403);
    for (const port of ['4173','4181']) {
      const config=trialAccountConfig('https://auth.example.test',`http://127.0.0.1:${port}`);
      process.env.MOLIS_WORK_ACCOUNT_CONFIG=JSON.stringify({...config,environmentKind:'TEST'});
      const login=await fetch(origin+'/api/personal/login',{method:'POST',headers:{Origin:origin,'content-type':'application/json',
        'x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':crypto.randomUUID()},body:'{}'});
      assert.equal(login.status,503);
      assert.equal(login.headers.get('set-cookie'),null);
      const error=say.text({owner:'workbench',key:'common.error.account-callback-origin',args:textArgs({port})});
      assert.deepEqual(await login.json(),{error,code:'actions.service_unavailable',text_key:'common.error.account-callback-origin',text_args:{port}});
    }
    const choice=await fetch(origin+'/api/personal/local?desktop=1',{method:'POST',headers:{Origin:origin,'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'test-local-choice-001'},body:'{}'});
    assert.equal(choice.status,404);assert.equal(choice.headers.get('set-cookie'),null);
    const headers={};
    const status=await fetch(origin+'/api/personal/status',{headers});
    assert.deepEqual(await status.json(),{configured:true,identity:null,accountChanged:false,ready:false,switching:false});
    const denied=await fetch(origin+'/api/settings/projects',{headers});assert.equal(denied.status,401,'anonymous installation control never reaches business data');
    const account=await fetch(origin+'/account',{headers,redirect:'manual'});assert.equal(account.status,404);assert.equal(account.headers.get('location'),null);
    assert.equal(existsSync(join(home,'security','secrets.key')),false,'onboarding and local account must not open credentials');
    const next=await fetch(origin+'/',{headers,redirect:'manual'});assert.notEqual(next.headers.get('location'),'/welcome');
    assert.equal(existsSync(join(home,'security','secrets.key')),false,'local use must not create credential material');
    assert.equal(existsSync(join(home,'security','secrets.json')),false,'local use must not access an account store');
  }finally{
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    names.forEach((name,i)=>{if(old[i]===undefined)delete process.env[name];else process.env[name]=old[i];});
    rmSync(home,{recursive:true,force:true});
  }
});

// PTR-01: real authenticated local HTTP boundary refuses permanent cleanup even with confirmation.
test('PTR-01 permanent cloud cleanup is refused before opening the sync service',async()=>{
 const home=mkdtempSync(join(tmpdir(),'molis-trial-purge-refusal-')),controlToken='synthetic-trial-control-token-0123456789';
 const server=createMolisWorkWebServer({homeDirectory:home,controlToken});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address==='object');
 const origin='http://127.0.0.1:'+address.port;
 try{
  for(const [i,path] of ['/api/sync/purge-trash','/api/sync/history/purge'].entries()){
   const response=await fetch(origin+path,{method:'POST',headers:{Origin:origin,'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'trial-refusal-'+i},body:JSON.stringify({namespace:'anything',key:'unique',revision:1,confirm:true})});
   assert.equal(response.status,403);assert.equal((await response.json()).code,'host.request_refused','nobody is signed in');
  }
  assert.equal(existsSync(join(home,'security','secrets.json')),false,'refusal does not open credentials or a sync service');
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(home,{recursive:true,force:true});}
});

for(const replacement of ['native','same-browser'] as const)test(`ASR-03 delayed failed A status never returns B identity or credential after ${replacement} account replacement`,async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);let release!:()=>void,reached!:()=>void,sequence=0;
 const gate=new Promise<void>(resolve=>{release=resolve;}),waiting=new Promise<void>(resolve=>{reached=resolve;});
 const proof=readFileSync(join(f.home,NATIVE_SESSION_FILE),'utf8');
 const native=(path:string,post=false)=>fetch(f.origin+path,{method:post?'POST':'GET',redirect:'manual',headers:{Origin:f.origin,[NATIVE_SESSION_HEADER]:proof,'content-type':'application/json','x-molis-work-control-token':f.rootToken,'x-molis-work-idempotency-key':'status-native-'+(++sequence)},...(post?{body:'{}'}:{})});
 try{
  const alice=await f.login('alice');let state:string;
  if(replacement==='native'){
   const registered=await native('/api/personal/status?page=native-status-owner');assert.equal(registered.status,200);
   const start=await native('/api/personal/prepare?action=start&page=native-status-owner&intent=switch',true);assert.equal(start.status,200);const {id}=await start.json();
   const oldPage=await f.request('/api/personal/prepare?action=ack&page=account-refresh-page&id='+id,'POST');assert.equal(oldPage.status,200);
   const owner=await native('/api/personal/prepare?action=ack&page=native-status-owner&id='+id,true);assert.equal((await owner.json()).ready,true);
   f.setAuthUser('bob');const begin=await native('/api/personal/switch?page=native-status-owner&preparation='+id,true);assert.equal(begin.status,200);state=new URL((await begin.json()).loginUrl).searchParams.get('accountLogin')!;
  }else state=await f.begin('bob');
  f.authWaits.identity=async user=>{if(user==='alice'){reached();await gate;throw new Error('synthetic delayed identity network failure');}};
  const originalCookie=f.cookie,oldStatus=f.request('/api/personal/status');await waiting;
  const complete=await f.complete(state);assert.equal(complete.status,200);
  const current=await(await native('/api/personal/status')).json();assert.equal(current.identity.userId,'bob');assert.equal(current.ready,true);assert.notEqual(current.viewScope,alice.viewScope);
  release();const response=await oldStatus;assert.equal(response.status,200);const refused=await response.json();
  assert.equal(refused.accountChanged,true);assert.equal(refused.identity,null);assert.equal(refused.ready,false);assert.notEqual(refused.viewScope,current.viewScope);
  assert.doesNotMatch(JSON.stringify(refused),/"bob"/,'an old authenticated request cannot receive the current installation identity');
  const stale=await fetch(f.origin+'/api/personal/status',{headers:{Cookie:originalCookie}});assert.equal((await stale.json()).identity,null);
  assert.equal((await(await native('/api/personal/status')).json()).identity.userId,'bob','rejecting A does not revoke the current native account');
 }finally{release();await f.close();}
});

test('PCSYNC-OPT-06 internal forwarded writes and /api/sync/copy/execute immediately notify personal sync', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-notify-internal-'));
  const peer = accountPeer(() => 'alice');
  const upstream = peer.server;
  const listen = async (value: ReturnType<typeof createServer>, port = 0) => {
    await new Promise<void>(resolve => value.listen(port, '127.0.0.1', resolve));
    const address = value.address();
    assert.ok(address && typeof address === 'object');
    return 'http://127.0.0.1:' + address.port;
  };
  const close = async (value: ReturnType<typeof createServer>) => new Promise<void>(resolve => value.close(() => resolve()));
  await listen(upstream);
  const previousAccount = process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  const previousLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = '';
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  let spaceId = '';
  let policyRevision = 0;
  let selections: unknown[] = [];
  let rev = 0;
  const originalFetch = fetch;
  t.mock.method(globalThis, 'fetch', (async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'http://127.0.0.1:8788') return originalFetch(input, init);
    if (url.pathname === '/v1/policy' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { selections: unknown[] };
      policyRevision++;
      selections = body.selections;
      return Response.json({ spaceId, revision: policyRevision, selections });
    }
    if (url.pathname === '/v1/round') {
      return syncRoundResponse({ spaceId, revision: policyRevision, selections: selections as never[] }, rev);
    }
    if (url.pathname === '/v1/quota') {
      return Response.json({ limitBytes: 100000000, usedBytes: 0 });
    }
    if (url.pathname === '/v1/changes' && init?.method === 'POST') {
      rev++;
      return Response.json({ accepted: true, revision: rev });
    }
    if (url.pathname === '/v1/changes') {
      return Response.json({ events: [], more: false });
    }
    return Response.json({ ok: true });
  }) as typeof fetch);

  let server: ReturnType<typeof createMolisWorkWebServer> | undefined;
  let mcpServer: MolisWorkServer | undefined;
  try {
    server = createMolisWorkWebServer({ homeDirectory: home });
    const rootToken = readFileSync(join(home, 'config/web-control-token'), 'utf8').trim();
    const origin = await listen(server);
    process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(origin);
    let cookie = '';
    let token = rootToken;
    let seq = 0;
    const req = async (path: string, method = 'GET', body: object = {}, extra: Record<string, string> = {}) => {
      const response = await fetch(origin + path, {
        method,
        headers: {
          Cookie: cookie,
          Origin: origin,
          'content-type': 'application/json',
          'x-molis-work-control-token': token,
          'x-molis-work-idempotency-key': 'notify-' + (++seq),
          ...extra,
        },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
      });
      if (response.headers.get('set-cookie')?.startsWith('molis-work-session=')) {
        cookie = response.headers.get('set-cookie')!.split(';')[0]!;
      }
      assert.ok(response.status < 400, `HTTP ${response.status} on ${path}: ${response.status >= 400 ? await response.clone().text() : ''}`);
      return response;
    };
    const localProject = await withMolisWorkProjectCatalog({ homeDirectory: home }, c => c.createProject({ display_name: '待复制本地项目', actor_id: 'local-user' }));
    changeMcpClientCredential(home, 'runtime:codex', 'connect');
    const begun = await req('/api/personal/login', 'POST');
    await completeInstallationLogin((path, init) => req(path, 'POST', JSON.parse(String(init?.body)), Object.fromEntries(new Headers(init?.headers))), (await begun.json()).loginUrl, 'alice@example.test');
    await req('/api/personal/space?kind=personal', 'POST');
    const scopes = await (await req('/api/spaces')).json();
    spaceId = scopes.current.spaceId;
    token = readFileSync(join(home, 'spaces', spaceId, 'config/web-control-token'), 'utf8').trim();
    const initial = await (await req('/api/sync')).json();
    const projectSelection = initial.collections.find((c: { selection: { plugin_uuid: string; collection_id: string } }) => c.selection.plugin_uuid === 'io.molis.work.module.projects.v1' && c.selection.collection_id === 'projects')!.selection;
    await req('/api/sync/device', 'PUT', { automatic: false });
    await req('/api/sync/policy', 'PUT', { spaceId, revision: 0, selections: [projectSelection] });
    await req('/api/sync/run', 'POST');
    const settledBeforeCopy = await (await req('/api/sync?view=indicator')).json();
    assert.equal(settledBeforeCopy.progress.pending, 0);

    // 1) POST /api/sync/copy/execute must trigger notifySyncChange so indicator immediately sees the copied project.
    const preview = await (await req('/api/sync/copy/preview', 'POST', { projectIds: [localProject.project_id] })).json();
    await req('/api/sync/copy/execute', 'POST', { projectIds: [localProject.project_id], fingerprint: preview.preview.fingerprint, operationId: 'copy-notify-1' });
    const afterCopy = await (await req('/api/sync?view=indicator')).json();
    assert.ok(afterCopy.progress.pending >= 1, `POST /api/sync/copy/execute must notify sync indicator, got ${JSON.stringify(afterCopy.progress)}`);

    // Drain pending uploads so indicator returns to 0.
    await req('/api/sync/run', 'POST');
    const settledBeforeMcp = await (await req('/api/sync?view=indicator')).json();
    assert.equal(settledBeforeMcp.progress.pending, 0);

    // 2) Internal forwarded write (the gateway's context.* operations) to personal space must also trigger notifySyncChange.
    mcpServer = new MolisWorkServer('runtime', null, {
      homeDirectory: home,
      webBaseUrl: origin,
      runtimeContext: { runtime_id: 'codex', stable_work_context_id: 'notify-session', host_declares_stable: true, workspace: null },
      molisWorkSessionId: null,
      nativeRuntimeSessionId: null,
      hostWorkContextId: 'notify-session',
      panelId: null,
    }, undefined, origin);
    const created = await mcpServer.callTool('molis_work_v1_context_create_and_bind', {
      display_name: 'MCP转发触发同步项目',
      idempotency_key: 'mcp-notify-create',
    });
    assert.equal((JSON.parse(created) as { status: string }).status, 'bound');
    const afterMcp = await (await req('/api/sync?view=indicator')).json();
    assert.ok(afterMcp.progress.pending >= 1, `internal forwarded MCP write must notify sync indicator, got ${JSON.stringify(afterMcp.progress)}`);

    // S-account-refresh: each forwarded write checks the sync's kept page request again (notifySyncChange → active()). With the page
    // closed, those checks never renew its account session: 8 idle hours after the page's last request it has ended.
    let now = Date.now(); t.mock.method(Date, 'now', () => now); const hours = 60 * 60 * 1000;
    now += 5 * hours; assert.equal((await (await req('/api/personal/status')).json()).identity?.userId, 'alice', "the page's own request renews it");
    for (let step = 0; step < 7; step++) {
      now += hours;
      assert.equal((JSON.parse(await mcpServer.callTool('molis_work_v1_context_create_and_bind', { display_name: 'MCP转发触发同步项目', idempotency_key: 'mcp-notify-create' })) as { status: string }).status, 'bound');
    }
    now += hours + 60_000;
    assert.equal((await (await req('/api/personal/status')).json()).identity ?? null, null, "8 idle hours after the page's last request, however many sync checks ran");
  } finally {
    await mcpServer?.close();
    if (server) await close(server);
    await close(upstream);
    if (previousAccount === undefined) delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    else process.env.MOLIS_WORK_ACCOUNT_CONFIG = previousAccount;
    if (previousLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = previousLocal;
    rmSync(home, { recursive: true, force: true });
  }
});

test('P1-3 /api/sync/copy/* gates on account.preparing() and cold-starts surface(selected) without catalog lock conflict', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-copy-cold-prep-'));
  const peer = accountPeer(() => 'alice');
  const upstream = peer.server;
  const listen = async (value: ReturnType<typeof createServer>, port = 0) => {
    await new Promise<void>(resolve => value.listen(port, '127.0.0.1', resolve));
    const address = value.address();
    assert.ok(address && typeof address === 'object');
    return 'http://127.0.0.1:' + address.port;
  };
  const close = async (value: ReturnType<typeof createServer>) => new Promise<void>(resolve => value.close(() => resolve()));
  await listen(upstream);
  const previousAccount = process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  const previousLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = '';
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  let spaceId = '';
  const originalFetch = fetch;
  t.mock.method(globalThis, 'fetch', (async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'http://127.0.0.1:8788') return originalFetch(input, init);
    if (url.pathname === '/v1/round') {
      return syncRoundResponse({ spaceId, revision: 0, selections: [] }, 0);
    }
    if (url.pathname === '/v1/quota') return Response.json({ limitBytes: 100000000, usedBytes: 0 });
    return Response.json({ ok: true });
  }) as typeof fetch);

  let server: ReturnType<typeof createMolisWorkWebServer> | undefined;
  let coldServer: ReturnType<typeof createMolisWorkWebServer> | undefined;
  try {
    server = createMolisWorkWebServer({ homeDirectory: home });
    const rootToken = readFileSync(join(home, 'config/web-control-token'), 'utf8').trim();
    const origin = await listen(server);
    process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(origin);
    let cookie = '';
    let token = rootToken;
    let seq = 0;
    const rawReq = async (base: string, path: string, method = 'GET', body?: object, extra: Record<string, string> = {}) => {
      const response = await fetch(base + path, {
        method,
        headers: {
          Connection: 'close',
          Cookie: cookie,
          Origin: base,
          'content-type': 'application/json',
          'x-molis-work-control-token': token,
          'x-molis-work-idempotency-key': 'copy-gate-' + (++seq),
          ...extra,
        },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
        redirect: 'manual',
      });
      if (response.headers.get('set-cookie')?.startsWith('molis-work-session=')) {
        cookie = response.headers.get('set-cookie')!.split(';')[0]!;
      }
      return response;
    };

    const localProject = await withMolisWorkProjectCatalog({ homeDirectory: home }, c => c.createProject({ display_name: '冷启动复制项目', actor_id: 'local-user' }));
    const proof = readFileSync(join(home, NATIVE_SESSION_FILE), 'utf8');
    const nativeHeaders = { [NATIVE_SESSION_HEADER]: proof, 'x-molis-work-control-token': rootToken };
    const begun = await rawReq(origin, '/api/personal/login', 'POST', {}, nativeHeaders);
    assert.equal(begun.status, 200);
    await completeInstallationLogin((path, init) => rawReq(origin, path, 'POST', JSON.parse(String(init?.body)), { ...nativeHeaders, ...Object.fromEntries(new Headers(init?.headers)) }), (await begun.json()).loginUrl, 'alice@example.test');
    assert.equal((await rawReq(origin, '/api/personal/space?kind=personal', 'POST', {}, nativeHeaders)).status, 200);
    const statusBefore = await (await rawReq(origin, '/api/personal/status', 'GET', undefined, nativeHeaders)).json() as { browserSessionTicket: string };
    const attached = await rawReq(origin, '/api/personal/native-attach?ticket=' + statusBefore.browserSessionTicket, 'POST', {}, nativeHeaders);
    assert.equal(attached.status, 200);
    const scopes = await (await rawReq(origin, '/api/spaces')).json();
    spaceId = scopes.current.spaceId;
    token = readFileSync(join(home, 'spaces', spaceId, 'config/web-control-token'), 'utf8').trim();

    // 1) While account.preparing() is active (two pages registered, switch preparation started without acking page-b),
    //    /api/sync/copy/* MUST be refused with 409 immediately.
    assert.equal((await rawReq(origin, '/api/personal/status?page=prep-page-a', 'GET', undefined, nativeHeaders)).status, 200);
    assert.equal((await rawReq(origin, '/api/personal/status?page=prep-page-b', 'GET')).status, 200);
    const health = async () => await (await rawReq(origin, '/health')).json() as { active_work: number; space_transitioning: boolean };
    const idleWork = (await health()).active_work;
    const startPrep = await rawReq(origin, '/api/personal/prepare?action=start&page=prep-page-a&intent=switch', 'POST', {}, nativeHeaders);
    assert.equal(startPrep.status, 200);
    const { id: prepId } = await startPrep.json() as { id: string };

    for (const [method, path, payload] of [
      ['GET', '/api/sync/copy/projects', undefined],
      ['POST', '/api/sync/copy/preview', { projectIds: [localProject.project_id] }],
      ['POST', '/api/sync/copy/execute', { projectIds: [localProject.project_id], fingerprint: 'a'.repeat(64), operationId: 'blocked-during-prep' }],
    ] as const) {
      const blocked = await rawReq(origin, path, method, payload);
      assert.equal(blocked.status, 409, `${method} ${path} must return 409 while account.preparing() is true`);
    }
    // D-40 B: an account change in progress is active work, so the desktop asks before quitting instead of stopping it.
    const preparing = await health();
    assert.equal(preparing.space_transitioning, true);
    assert.ok(preparing.active_work >= 1, `active_work ${preparing.active_work} must count the account change in progress`);
    // Cancel preparation cleanly before closing server 1.
    assert.equal((await rawReq(origin, `/api/personal/prepare?action=cancel&page=prep-page-a&id=${encodeURIComponent(prepId)}`, 'POST', {}, nativeHeaders)).status, 200);
    assert.equal((await health()).active_work, idleWork, 'the account change no longer counts once it is cancelled');
    const port = Number(new URL(origin).port);
    await close(server);
    server = undefined;

    // 2) Cold start a fresh server on the same port where no personal surface or sync service has been opened yet;
    //    restore native session via /api/personal/status, then issue /api/sync/copy/preview + /api/sync/copy/execute
    //    concurrently with /api/settings/projects.
    coldServer = createMolisWorkWebServer({ homeDirectory: home });
    const coldOrigin = await listen(coldServer, port);
    process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(coldOrigin);
    cookie = '';
    const coldProof = readFileSync(join(home, NATIVE_SESSION_FILE), 'utf8');
    const coldNative = { [NATIVE_SESSION_HEADER]: coldProof };
    token = readFileSync(join(home, 'config/web-control-token'), 'utf8').trim();
    const coldStatus = await rawReq(coldOrigin, '/api/personal/status', 'GET', undefined, coldNative);
    assert.equal(coldStatus.status, 200);
    assert.equal((await coldStatus.json() as { identity?: { userId?: string } }).identity?.userId, 'alice');
    token = readFileSync(join(home, 'spaces', spaceId, 'config/web-control-token'), 'utf8').trim();

    const [previewRes, spacesRes] = await Promise.all([
      rawReq(coldOrigin, '/api/sync/copy/preview', 'POST', { projectIds: [localProject.project_id] }, coldNative),
      rawReq(coldOrigin, '/api/settings/projects', 'GET', undefined, coldNative),
    ]);
    assert.equal(previewRes.status, 200, `cold-start /api/sync/copy/preview must succeed without 409 lock conflict: ${await previewRes.clone().text()}`);
    assert.equal(spacesRes.status, 200);
    const previewBody = await previewRes.json() as { preview: { fingerprint: string } };

    const execRes = await rawReq(coldOrigin, '/api/sync/copy/execute', 'POST', {
      projectIds: [localProject.project_id],
      fingerprint: previewBody.preview.fingerprint,
      operationId: 'cold-start-copy-1',
    }, coldNative);
    assert.equal(execRes.status, 200, `cold-start /api/sync/copy/execute must succeed: ${await execRes.clone().text()}`);
    const execBody = await execRes.json() as { receipt: { state: string } };
    assert.equal(execBody.receipt.state, 'complete');
  } finally {
    if (coldServer) await close(coldServer);
    if (server) await close(server);
    await close(upstream);
    if (previousAccount === undefined) delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    else process.env.MOLIS_WORK_ACCOUNT_CONFIG = previousAccount;
    if (previousLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = previousLocal;
    rmSync(home, { recursive: true, force: true });
  }
});

test('BLIND-10 C-11 S-web-sessions a login that ran out keeps its person\'s space open and says so, pauses its sync, a page without their session never sees it, and only the same person takes it back',async t=>{
  const home=mkdtempSync(join(tmpdir(),'molis-expired-login-'));
  const request=(input:string,init:RequestInit={})=>globalThis.fetch(input,{...init,headers:{...Object.fromEntries(new Headers(init.headers)),Connection:'close'}});
  let who='native-alice';
  const peer=accountPeer(()=>who),upstream=peer.server;
  const listen=async(server:ReturnType<typeof createServer>)=>{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const addr=server.address();assert.ok(addr&&typeof addr==='object');return 'http://127.0.0.1:'+addr.port;
  };
  const close=async(server:ReturnType<typeof createServer>)=>new Promise<void>(resolve=>server.close(()=>resolve()));
  await listen(upstream);
  const names=['MOLIS_WORK_ACCOUNT_CONFIG','MOLIS_WORK_SYNC_LOCAL'],before=names.map(name=>process.env[name]);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG='';process.env.MOLIS_WORK_SYNC_LOCAL='1';
  let syncRequests=0;const original=fetch;
  t.mock.method(globalThis,'fetch',(async(input,init)=>{if(new URL(String(input)).origin!=='http://127.0.0.1:8788')return original(input,init);syncRequests++;return Response.json({});}) as typeof fetch);
  const controlToken='synthetic-native-control-token-0123456789';
  const server=createMolisWorkWebServer({homeDirectory:home,controlToken}),origin=await listen(server);let seq=0;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(origin);
  const proof=readFileSync(join(home,NATIVE_SESSION_FILE),'utf8');
  const native=(path:string,post=false,body:unknown={},extra:Record<string,string>={})=>request(origin+path,{method:post?'POST':'GET',headers:{Origin:origin,[NATIVE_SESSION_HEADER]:proof,
    'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'expired-test-'+(++seq),...extra},...(post?{body:JSON.stringify(body)}:{})});
  try {
    const started=await(await native('/api/personal/login?returnTo=%2F',true)).json();
    assert.equal((await completeInstallationLogin((path,init)=>native(path,true,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),started.loginUrl,'native-alice@example.test')).status,200);
    const signedIn=await(await native('/api/personal/status?attempt='+started.loginAttempt)).json();
    const attached=await request(origin+'/api/personal/native-attach?ticket='+signedIn.browserSessionTicket,{method:'POST',headers:{Origin:origin,
      'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'expired-attach'},body:'{}'});
    let webCookie=attached.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await native('/api/personal/space?kind=personal',true)).status,200);
    const spaceId=(await(await request(origin+'/api/spaces',{headers:{Cookie:webCookie}})).json()).current.spaceId;
    const spaceToken=readFileSync(join(home,'spaces',spaceId,'config/web-control-token'),'utf8').trim();
    const sync=async()=>(await request(origin+'/api/sync',{headers:{Cookie:webCookie,Origin:origin,'x-molis-work-control-token':spaceToken,'x-molis-sync-space':spaceId}})).json();
    assert.equal((await sync()).available,true,'sync is there while the login is current');
    const run=()=>request(origin+'/api/sync/run',{method:'POST',headers:{Cookie:webCookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':spaceToken,
      'x-molis-sync-space':spaceId,'x-molis-work-idempotency-key':'expired-run-'+(++seq)},body:'{}'});
    await run();const reached=syncRequests;assert.ok(reached>0,'a run reaches the sync service while the login is current');
    // The login runs out: this process's clock (the Host's and the in-process Auth peer's) passes its 90-day end.
    t.mock.timers.enable({apis:['Date'],now:Date.now()+91*86400000});
    const expired=await(await native('/api/personal/status')).json();
    assert.equal(expired.identity.userId,'native-alice','the person stays');assert.equal(expired.expired,true,'and the page is told the login expired');
    assert.equal(expired.offline,undefined);assert.equal(expired.accountChanged,undefined);
    // A page's browser session lasts hours, a login weeks: the desktop page attaches a fresh one, as it does on any later start.
    assert.ok(expired.browserSessionTicket,'the expired person\'s own window still gets a page session');
    const reattached=await request(origin+'/api/personal/native-attach?ticket='+expired.browserSessionTicket,{method:'POST',headers:{Origin:origin,
      'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'expired-reattach'},body:'{}'});
    assert.equal(reattached.status,200,await reattached.clone().text());
    webCookie=reattached.headers.get('set-cookie')!.split(';')[0];
    const page=await(await request(origin+'/api/personal/status',{headers:{Cookie:webCookie}})).json();
    assert.equal(page.identity.userId,'native-alice');assert.equal(page.expired,true);
    const scopes=await(await request(origin+'/api/spaces',{headers:{Cookie:webCookie}})).json();
    assert.equal(scopes.current.kind,'personal');assert.equal(scopes.current.ownerUserId,'native-alice','their own page keeps their space');
    const stranger=await request(origin+'/api/personal/status');
    assert.equal((await stranger.json()).identity,null,'a page without their session is not given the person');
    const strangerScopes=await request(origin+'/api/spaces');
    const seen=strangerScopes.status===200?(await strangerScopes.json()).current:null;
    assert.notEqual(seen?.ownerUserId,'native-alice','nor their space');
    const paused=await sync();
    assert.equal(paused.available,false,'sync waits for the same person to sign in again');assert.equal(typeof paused.reason,'string');
    await run();
    assert.equal(syncRequests,reached,'and a run after expiry sends nothing to the sync service');
    assert.equal(paused.expired,true,'the page is told sync waits for signing in again');
    // 重新登录: no page prepares (nothing changes hands).
    const generation=expired.accountGeneration;
    const signIn=async(person:string)=>{
      who=person;const again=await native('/api/personal/login?returnTo=%2F',true);assert.equal(again.status,200,await again.clone().text());
      const {loginUrl,loginAttempt}=await again.json();
      const completed=await completeInstallationLogin((path,init)=>native(path,true,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),loginUrl,person+'@example.test');
      return {completed,loginAttempt};
    };
    const bob=await signIn('native-bob');
    assert.equal(bob.completed.status,403,'another account cannot take the expired login (switching stays with 切换账号)');
    const refusal=await bob.completed.json() as {code?:string;error?:string};
    assert.equal(refusal.code,'account.forbidden');
    assert.match(String(refusal.error),/另一个账号/,'the login window says why, in words');
    const afterBob=await(await native('/api/personal/status')).json();
    assert.equal(afterBob.identity.userId,'native-alice');assert.equal(afterBob.expired,true);assert.equal(afterBob.accountGeneration,generation);
    assert.equal((await(await request(origin+'/api/spaces',{headers:{Cookie:webCookie}})).json()).current.ownerUserId,'native-alice','the space stays Alice\'s');
    assert.equal((await sync()).available,false,'and sync stays paused');
    // Alice takes it back from her own signed-in page: that page keeps its session (no new cookie), so it does not reload.
    who='native-alice';
    const web=(path:string,post=false,body:unknown={},extra:Record<string,string>={})=>request(origin+path,{method:post?'POST':'GET',headers:{Origin:origin,Cookie:webCookie,
      'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'expired-web-'+(++seq),...extra},...(post?{body:JSON.stringify(body)}:{})});
    const again=await web('/api/personal/login?returnTo=%2F',true);assert.equal(again.status,200,await again.clone().text());
    const {loginUrl,loginAttempt}=await again.json();
    const issued:string[]=[];
    const completed=await completeInstallationLogin(async(path,init)=>{const response=await web(path,true,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers)));
      const cookie=response.headers.get('set-cookie');if(cookie)issued.push(cookie);return response;},loginUrl,'native-alice@example.test');
    assert.equal(completed.status,200,await completed.clone().text());
    assert.deepEqual(issued.filter(cookie=>cookie.startsWith(webCookie.split('=')[0]+'=')),[],'the page session is kept: no new cookie, no reload');
    const alice={loginAttempt};
    const renewed=await(await web('/api/personal/status?attempt='+alice.loginAttempt)).json();
    assert.equal(renewed.loginCompleted,true);assert.equal(renewed.identity.userId,'native-alice');assert.equal(renewed.expired,undefined);
    assert.equal(renewed.accountGeneration,generation,'the same person taking the login back changes no generation: open pages stay');
    assert.equal((await sync()).available,true,'sync is back');
    await run();assert.ok(syncRequests>reached,'and runs reach the sync service again');
  } finally {
    await close(server);await close(upstream);
    names.forEach((name,i)=>{if(before[i]===undefined)delete process.env[name];else process.env[name]=before[i];});
    rmSync(home,{recursive:true,force:true});
  }
});

test('BLIND-10 C-11 S-web-sessions a login Auth ended before its time (revoked on another device, account gone) leaves its space: nothing of the person stays open, the data is kept, and signing in again opens it',async t=>{
  const home=mkdtempSync(join(tmpdir(),'molis-revoked-login-'));
  const request=(input:string,init:RequestInit={})=>globalThis.fetch(input,{...init,headers:{...Object.fromEntries(new Headers(init.headers)),Connection:'close'}});
  let refused=false;
  const peer=accountPeer(()=>'native-alice',undefined,()=>refused),upstream=peer.server;
  const listen=async(server:ReturnType<typeof createServer>)=>{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const addr=server.address();assert.ok(addr&&typeof addr==='object');return 'http://127.0.0.1:'+addr.port;
  };
  const close=async(server:ReturnType<typeof createServer>)=>new Promise<void>(resolve=>server.close(()=>resolve()));
  await listen(upstream);
  const names=['MOLIS_WORK_ACCOUNT_CONFIG','MOLIS_WORK_SYNC_LOCAL'],before=names.map(name=>process.env[name]);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG='';process.env.MOLIS_WORK_SYNC_LOCAL='1';
  const original=fetch;
  t.mock.method(globalThis,'fetch',(async(input,init)=>new URL(String(input)).origin==='http://127.0.0.1:8788'?Response.json({}):original(input,init)) as typeof fetch);
  const controlToken='synthetic-native-control-token-0123456789';
  const server=createMolisWorkWebServer({homeDirectory:home,controlToken}),origin=await listen(server);let seq=0;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(origin);
  const proof=readFileSync(join(home,NATIVE_SESSION_FILE),'utf8');
  const native=(path:string,post=false,body:unknown={},extra:Record<string,string>={})=>request(origin+path,{method:post?'POST':'GET',headers:{Origin:origin,[NATIVE_SESSION_HEADER]:proof,
    'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'revoked-test-'+(++seq),...extra},...(post?{body:JSON.stringify(body)}:{})});
  const signIn=async()=>{
    const started=await(await native('/api/personal/login?returnTo=%2F',true)).json();
    assert.equal((await completeInstallationLogin((path,init)=>native(path,true,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),started.loginUrl,'native-alice@example.test')).status,200);
    const signedIn=await(await native('/api/personal/status?attempt='+started.loginAttempt)).json();
    const attached=await request(origin+'/api/personal/native-attach?ticket='+signedIn.browserSessionTicket,{method:'POST',headers:{Origin:origin,
      'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'revoked-attach-'+(++seq)},body:'{}'});
    assert.equal((await native('/api/personal/space?kind=personal',true)).status,200);
    return attached.headers.get('set-cookie')!.split(';')[0];
  };
  try {
    const webCookie=await signIn();
    const before=await(await native('/api/personal/status')).json();
    const spaceId=(await(await request(origin+'/api/spaces',{headers:{Cookie:webCookie}})).json()).current.spaceId;
    // Auth now refuses this login although its own end time is months away: someone ended it.
    refused=true;
    const status=await(await native('/api/personal/status')).json();
    assert.equal(status.identity,null,'nobody is signed in on this computer any more');assert.equal(status.expired,undefined);
    assert.notEqual(status.accountGeneration,before.accountGeneration,'the old login\'s pages leave');
    const page=await(await request(origin+'/api/personal/status',{headers:{Cookie:webCookie}})).json();
    assert.equal(page.identity,null,'the person\'s own page is not given the person either');
    const scopes=await request(origin+'/api/spaces',{headers:{Cookie:webCookie}});
    assert.notEqual(scopes.status===200?(await scopes.json()).current.ownerUserId:null,'native-alice','nor their space');
    assert.ok(existsSync(join(home,'spaces',spaceId)),'the space\'s data stays on this computer');
    refused=false;
    const again=await signIn();
    assert.equal((await(await request(origin+'/api/spaces',{headers:{Cookie:again}})).json()).current.spaceId,spaceId,'signing in again opens the same space');
  } finally {
    await close(server);await close(upstream);
    names.forEach((name,i)=>{if(before[i]===undefined)delete process.env[name];else process.env[name]=before[i];});
    rmSync(home,{recursive:true,force:true});
  }
});

test('D6-01 cold desktop restart with a stored owner serves account entry on `/` and completes native-attach with its page-session proof',async()=>{
  const home=mkdtempSync(join(tmpdir(),'molis-cold-native-attach-'));
  const request=(input:string,init:RequestInit={})=>globalThis.fetch(input,{...init,headers:{...Object.fromEntries(new Headers(init.headers)),Connection:'close'}});
  const peer=accountPeer(()=>'cold-alice'),upstream=peer.server;
  const listen=async(server:ReturnType<typeof createServer>,port=0)=>{
    await new Promise<void>(resolve=>server.listen(port,'127.0.0.1',resolve));const addr=server.address();assert.ok(addr&&typeof addr==='object');return {port:addr.port,origin:'http://127.0.0.1:'+addr.port};
  };
  const close=async(server:ReturnType<typeof createServer>)=>new Promise<void>(resolve=>{server.closeAllConnections?.();server.close(()=>resolve());});
  await listen(upstream);
  const previous=process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  const controlToken='synthetic-cold-control-token-0123456789';
  let server=createMolisWorkWebServer({homeDirectory:home,controlToken});
  const bound=await listen(server);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(bound.origin);
  let seq=0;
  const proof=readFileSync(join(home,NATIVE_SESSION_FILE),'utf8');
  const native=(path:string,post=false,body:unknown={},extra:Record<string,string>={})=>request(bound.origin+path,{method:post?'POST':'GET',headers:{Origin:bound.origin,[NATIVE_SESSION_HEADER]:proof,
    'content-type':'application/json','x-molis-work-control-token':controlToken,'x-molis-work-idempotency-key':'cold-test-'+(++seq),...extra},...(post?{body:JSON.stringify(body)}:{})});
  try {
    // Sign in once so `secrets.json` holds a stored owner, then cold-restart the Host on the same port.
    const started=await(await native('/api/personal/login?entry=1',true)).json();
    assert.equal((await completeInstallationLogin((path,init)=>native(path,true,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),started.loginUrl,'cold-alice@example.test')).status,200);
    await close(server);
    server=createMolisWorkWebServer({homeDirectory:home,controlToken});
    await listen(server,bound.port);

    // D6-01: the native WebView loads `/` without `?desktop=1`. The Host serves `accountEntry` with a login-session proof.
    const entry=await request(bound.origin+'/');
    assert.equal(entry.status,200);
    const html=await entry.text();
    assert.match(html,/<body[^>]*data-account-entry/);
    const pageCookie=(entry.headers.getSetCookie?.()??[]).map(item=>item.split(';')[0]).join('; ');
    const pageToken=html.match(/name="molis-work-page-session" content="([^"]+)"/)?.[1];
    assert.ok(pageCookie&&pageToken,'accountEntry issues a page-session cookie and CSRF proof');

    // The native WebView restores the saved owner via native status, then attaches using only the page proof.
    const restored=await(await native('/api/personal/status')).json();
    assert.equal(restored.identity?.userId,'cold-alice');
    assert.equal(restored.ready,true);
    assert.ok(restored.browserSessionTicket);
    const attached=await request(bound.origin+'/api/personal/native-attach?ticket='+encodeURIComponent(restored.browserSessionTicket),{
      method:'POST',
      headers:{Origin:bound.origin,Cookie:pageCookie,'content-type':'application/json','x-molis-work-page-session':pageToken,'x-molis-work-idempotency-key':'cold-attach-'+(++seq)},
      body:'{}',
    });
    assert.equal(attached.status,200,await attached.clone().text());
    const sessionCookie=attached.headers.get('set-cookie')?.split(';')[0];
    assert.ok(sessionCookie?.startsWith('molis-work-session='));
    const signed=await(await request(bound.origin+'/api/personal/status',{headers:{Cookie:sessionCookie!}})).json();
    assert.equal(signed.identity?.userId,'cold-alice');
  } finally {
    await close(server);await close(upstream);
    if(previous===undefined)delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;else process.env.MOLIS_WORK_ACCOUNT_CONFIG=previous;
    rmSync(home,{recursive:true,force:true});
  }
});
