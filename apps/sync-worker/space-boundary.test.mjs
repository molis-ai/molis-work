import {setTimeout as wait} from 'node:timers/promises';
import {ChromeHarness} from '@molis-ai/molis-work-test-kit/browser';
import {requiredHeadlessTestBrowser} from '../../tests/fixtures/dedicated-headless-browser.ts';
import {createStaticPersonalSync} from '../../tests/fixtures/static-personal-sync.ts';
import {cloudFixture} from './testing.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {ensureStorageSpace,homeSqlitePath,personalStorageSpace,readDatabaseSpace} from '@molis-ai/molis-work-storage';
import {createDesktopWebHost,withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {createHostPermissions,createPersonalCatalogRegistration} from '@molis-ai/molis-work-app-local-host';
import {openTestSqlite} from '@molis-ai/molis-work-test-kit/sqlite';
import {createTrialAuthPeer,trialAccountConfig} from '../../examples/personal-trial-tools/mock-auth.mjs';
import {completeInstallationLogin} from '../../tests/fixtures/installation-login.ts';
import {person} from '../../tests/fixtures/home-runtime.ts';

const routes={
  PUT:['/device','/policy'],
  POST:['/copy/preview','/copy/execute','/wake','/run','/retry-item','/resolve','/restore-recovery','/restore-trash','/purge-trash','/history/restore','/history/purge'],
  GET:['','/copy/projects','/conflicts','/conflict','/recoveries','/recovery','/trash','/quota','/history/keys','/history','/history/version'],
};
async function listen(server){
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const bound=server.address();assert.ok(bound&&typeof bound==='object');
  return 'http://127.0.0.1:'+bound.port;
}

function databaseRows(file,names){
  if(!existsSync(file))return null;
  const db=openTestSqlite(file,{readonly:true,fileMustExist:true});
  try{
    const tables=Object.fromEntries(names.map(name=>{
      assert.match(name,/^[a-z_]+$/);
      const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      return [name,exists?db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all():[]];
    }));
    return {space:readDatabaseSpace(db),tables};
  }finally{db.close();}
}

const facts=home=>({
  authority:databaseRows(homeSqlitePath(home,'home'),['permission_grants']),
  catalog:databaseRows(join(home,'projects','catalog.db'),[
    'workspaces','workspace_project_memberships','project_catalog_replica_changes','project_catalog_replica_outbox',
  ]),
});

test('X-03 C-11 a switched account cannot see or mutate another Home’s physical grant, directory and sync records',async t=>{
  const {home,authOrigin,current,login,request,post,prepare,resetToken}=await desktop(t);
  assert.equal((await current()).kind,'local');
  const alice=personalStorageSpace(authOrigin,'work','alice');
  const aliceHome=join(home,'spaces',alice.spaceId);
  ensureStorageSpace(aliceHome,alice);
  const folder=join(home,'alice-private-directory');
  mkdirSync(folder);const canonical_path=realpathSync(folder);
  // Seed through the real owners before the signed-in Web Host takes its exclusive Home lease.
  const {id,linked}=await withMolisWorkProjectCatalog({homeDirectory:aliceHome},async catalog=>{
    const {project_id}=await catalog.createProject({display_name:'Alice private project',actor_id:LOCAL_PERSON_ACTOR_ID});
    await catalog.commit(()=>catalog.addWorkspaceProject({canonical_path,project_id,actor_id:LOCAL_PERSON_ACTOR_ID,user_confirmed:true}));
    return {id:project_id,linked:catalog.listWorkspaceDirectory(project_id).find(row=>row.canonical_path===canonical_path)};
  });
  assert.ok(linked);
  const service=createHostPermissions(aliceHome,{partition:()=>[],home:()=>undefined});
  try{
    await service.service.setDirectoryAccess(person([],id),id,linked.workspace_id,'read-write');
    await service.service.setProjectTrustTier(person([],id),id,'workspace-auto');
  }finally{service.close();}
  const registration=createPersonalCatalogRegistration(aliceHome,alice.spaceId,'alice',()=>{},withMolisWorkProjectCatalog,'molis');
  await registration.refresh();
  assert.equal(registration.withReplica(replica=>replica.next()).key,id,'the real replica froze the pending owner change');
  const aFacts=facts(aliceHome);
  assert.deepEqual(aFacts.authority.space,alice);assert.deepEqual(aFacts.catalog.space,alice);
  assert.ok(aFacts.authority.tables.permission_grants.some(row=>row.capability==='dir:write:'+linked.workspace_id&&row.effect==='allow'));
  assert.ok(aFacts.authority.tables.permission_grants.some(row=>row.capability==='trust:workspace-auto'&&row.effect==='allow'));
  assert.ok(aFacts.catalog.tables.workspaces.some(row=>row.canonical_path===canonical_path));
  assert.ok(aFacts.catalog.tables.workspace_project_memberships.some(row=>row.project_id===id));
  assert.ok(aFacts.catalog.tables.project_catalog_replica_changes.some(row=>row.key===id));
  assert.ok(aFacts.catalog.tables.project_catalog_replica_outbox.some(row=>row.key===id));
  const assertSeparate=other=>{
    const serialized=JSON.stringify(other);
    for(const held of [id,linked.workspace_id,canonical_path,'Alice private project'])assert.ok(!serialized.includes(held));
  };

  assert.deepEqual(await login('alice'),alice);
  const listing=await request('/api/settings/projects');
  assert.equal(listing.status,200);
  assert.match(await listing.text(),/Alice private project/);
  const bob=await login('bob'),bobHome=join(home,'spaces',bob.spaceId);
  assert.notEqual(bob.spaceId,alice.spaceId);
  assert.equal((await request('/api/sync?spaceId='+encodeURIComponent(bob.spaceId))).status,200);
  const baseline=facts(bobHome);
  assertSeparate(baseline);
  const denied=async(path,init,location)=>{
    const response=await request('/api/sync'+path,init);
    assert.equal(response.status,409,location+' '+(init.method??'GET')+' '+path);
    const body=await response.json();assert.deepEqual(Object.keys(body),['error']);
    assertSeparate(body);
  };
  for(const [method,paths] of Object.entries(routes))for(const path of paths){
    await denied(path,{method,headers:{'x-molis-sync-space':alice.spaceId},...(method==='GET'?{}:{body:'{}'})},'header only');
    if(method==='GET'){
      await denied(path+'?spaceId='+encodeURIComponent(alice.spaceId),{},'query only');
    }else{
      await denied(path,{method,body:JSON.stringify({spaceId:alice.spaceId,projectIds:[id],key:id,automatic:true,
        selections:[],revision:0,reason:'resume',confirm:true})},'body only');
    }
  }
  assert.deepEqual(facts(aliceHome),aFacts,'the retired account’s physical rows remain intact');
  assert.deepEqual(facts(bobHome),baseline,'the current account’s rows are untouched too');

  assert.equal((await login('alice')).spaceId,alice.spaceId);
  assert.deepEqual(facts(aliceHome),aFacts,'the same account can still see its own queued work');
  const prepared=await prepare('logout');
  assert.equal((await post('/api/personal/logout?'+prepared)).status,200);resetToken();
  assert.equal((await current()).kind,'local');
  const localFacts=facts(home);assertSeparate(localFacts);
  await denied('/run',{method:'POST',body:JSON.stringify({spaceId:alice.spaceId})},'signed out body only');
  assert.deepEqual(facts(home),localFacts);
  assert.deepEqual(facts(aliceHome),aFacts);
});

const syncOrigin='https://sync.example.test';
async function localCloud(t,origin,authOrigin,transport){
  const cloud=await cloudFixture(t,{authOrigin});
  const owners=new Map(),requests=[];
  let onReply;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    if(url.origin!==syncOrigin){
      assert.ok(url.origin===origin||url.origin===authOrigin,'only fixture listeners may receive HTTP');
      return transport(input,init);
    }
    const headers=new Headers(init?.headers),token=headers.get('authorization');
    if(token==='Bearer alice')owners.set(token,'alice');
    if(!owners.has(token)){
      const identity=await transport(authOrigin+'/api/v1/users/me',{headers:{authorization:token}});
      assert.equal(identity.status,200);
      owners.set(token,(await identity.json()).data.user.userId);
    }
    const owner=owners.get(token);
    headers.set('authorization','Bearer '+owner);
    const call={owner,device:token==='Bearer alice'?'peer':'desktop',path:url.pathname,method:init.method,time:performance.now(),signal:init.signal};
    requests.push(call);
    const response=await cloud.transport(url,{...init,headers});
    if(onReply)await onReply(call,response);
    return response;
  });

  return {cloud,requests,intercept(fn){onReply=fn;}};
}

async function desktop(t,withCloud=false){
  const home=mkdtempSync(join(tmpdir(),'sync-account-scope-'));
  let user='alice';
  const authOrigin='https://auth.example.test';
  const names=['MOLIS_WORK_SYNC_ORIGIN','MOLIS_WORK_ACCOUNT_CONFIG','MOLIS_WORK_SECRET_BACKEND'];
  const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  process.env.MOLIS_WORK_ACCOUNT_CONFIG='';process.env.MOLIS_WORK_SECRET_BACKEND='file';
  const streams=[],browsers=[];
  if(withCloud)process.env.MOLIS_WORK_SYNC_ORIGIN=syncOrigin;
  const rootToken='synthetic-sync-space-contract-control-token';
  const createWeb=createDesktopWebHost({ptyClientFilePath:()=>join(home,'unused-pty-client.js')});
  const server=createWeb({homeDirectory:home,controlToken:rootToken});
  t.after(async()=>{
    try{
      for(const browser of browsers)await browser.close();
      for(const feed of streams)await feed.close();
      for(const listener of [server])await new Promise(resolve=>listener.close(resolve));
    }finally{
      for(const name of names){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}
      rmSync(home,{recursive:true,force:true});
    }
  });
  const writes=[];
  server.prependListener('request',req=>{
    if(req.method==='POST'||req.method==='PUT')writes.push({path:req.url.split('?')[0],time:performance.now()});
  });
  const origin=await listen(server);
  const config={...trialAccountConfig(authOrigin,origin,'work','web-test'),environmentKind:'TEST'};
  const peer=createTrialAuthPeer({configuration:()=>config,user:()=>user});
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=JSON.stringify(config);
  const local=globalThis.fetch;
  const transport=(input,init)=>{
    const url=new URL(String(input));
    if(url.origin===authOrigin)return peer.fetch(input,init);
    assert.equal(url.origin,origin);
    return local(input,init);
  };
  if(!withCloud)t.mock.method(globalThis,'fetch',transport);
  const {cloud,requests,intercept}=withCloud?await localCloud(t,origin,authOrigin,transport):{};
  let token=rootToken,cookie='',counter=0;
  const request=async(path,init={})=>{
    const response=await fetch(origin+path,{...init,headers:{Cookie:cookie,Origin:origin,'content-type':'application/json',
      'x-molis-work-control-token':token,'x-molis-work-idempotency-key':'sync-scope-'+(++counter),...init.headers}});
    const next=response.headers.get('set-cookie');
    if(next?.startsWith('molis-work-session='))cookie=next.split(';')[0];
    return response;
  };
  const post=(path,body={})=>request(path,{method:'POST',body:JSON.stringify(body)});
  const current=async()=>{
    const response=await request('/api/spaces');assert.equal(response.status,200);return (await response.json()).current;
  };
  const prepare=async intent=>{
    const state=await (await request('/api/personal/status?page=sync-scope')).json();
    if(!state.identity)return '';
    const start=await post('/api/personal/prepare?action=start&page=sync-scope&intent='+intent);
    assert.equal(start.status,200);const {id}=await start.json();
    const ack=await post('/api/personal/prepare?action=ack&page=sync-scope&id='+id);
    assert.equal((await ack.json()).ready,true);
    return 'page=sync-scope&preparation='+id;
  };
  const login=async name=>{
    const prepared=await prepare('switch');user=name;
    const begun=await post('/api/personal/'+(prepared?'switch':'login')+'?returnTo=%2F'+(prepared?'&'+prepared:''));
    assert.equal(begun.status,200);
    assert.equal((await completeInstallationLogin(request,(await begun.json()).loginUrl,name+'@example.test')).status,200);
    const state=await (await request('/api/personal/status')).json();
    const space=personalStorageSpace(authOrigin,state.identity.applicationId,state.identity.userId);
    token=readFileSync(join(home,'spaces',space.spaceId,'config','web-control-token'),'utf8').trim();
    assert.deepEqual(await current(),space);
    return space;
  };

  const json=async(path,body,method=body===undefined?'GET':'POST')=>{
    const response=await request(path,{method,body:body===undefined?undefined:JSON.stringify(body)});
    const value=await response.json();
    assert.ok(response.ok,path+' '+response.status+' '+(value.error??''));
    return value;
  };
  const status=()=>json('/api/sync');
  const projects=()=>json('/api/settings/projects');
  const create=async name=>(await json('/api/settings/projects',{display_name:name,user_confirmed:true})).project;
  const select=async()=>{
    await json('/api/sync/run',{});
    const state=await status();
    assert.equal(state.available,true,state.reason);
    const selection=state.collections.find(row=>row.selection.plugin_id==='io.molis.work.module.projects.v1').selection;
    await json('/api/sync/policy',{...state.policy,selections:[selection]},'PUT');
    return selection;
  };
  const stream=async()=>{
    const controller=new AbortController();
    const result=await request('/api/events',{headers:{accept:'text/event-stream'},signal:controller.signal});
    assert.equal(result.status,200);
    assert.match(result.headers.get('content-type'),/^text\/event-stream/);
    const feed={data:'',closed:false};
    const reader=result.body.pipeThrough(new TextDecoderStream()).getReader();
    feed.done=(async()=>{
      try{
        for(;;){
          const part=await reader.read();
          if(part.done)return;
          feed.data+=part.value;
        }
      }catch(error){
        if(!controller.signal.aborted&&error.message!=='terminated')throw error;
      }finally{feed.closed=true;}
    })();
    feed.close=async()=>{controller.abort();await feed.done;};
    streams.push(feed);return feed;
  };
  return {writes,browsers,login,request,home,origin,authOrigin,cloud,requests,select,status,projects,create,json,stream,
    current,prepare,post,resetToken(){token=rootToken;},intercept,cookie:()=>cookie};
}


async function until(read,ms=10000){
  const deadline=performance.now()+ms;
  do{const result=await read();if(result)return result;await wait(15);}while(performance.now()<deadline);
  assert.fail('Expected '+read.toString().slice(0,130));
}

for(const logout of [false,true])test('SYNC-T09 retire cache and SSE before a held acknowledgement on '+(logout?'logout and login':'account switch'),{timeout:90000},async t=>{
  const f=await desktop(t,true),alice=await f.login('alice');
  const home=space=>join(f.home,'spaces',space.spaceId);
  const sync=space=>databaseRows(homeSqlitePath(home(space),'sync'),['sync_policy','sync_partition_cursors','sync_write_attempts']);
  const outbox=space=>databaseRows(join(home(space),'projects','catalog.db'),['project_catalog_replica_outbox']).tables.project_catalog_replica_outbox;
  const stream=await f.stream();
  await f.select();
  const a=await f.create('Alice queued private project');
  const warm=await f.status();
  assert.equal(warm.policy.spaceId,alice.spaceId);
  assert.equal(warm.policy.selections.length,1);
  assert.deepEqual(await f.status(),warm);
  await until(()=>stream.data.includes('sync.status'));
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  t.after(()=>release.resolve());
  f.intercept(async(call,response)=>{
    if(call.owner==='alice'&&call.path==='/v1/changes'&&call.method==='POST'&&response.ok&&call.signal){
      held.resolve(call);await release.promise;
    }
  });
  const pending=f.json('/api/sync/run',{}).catch(error=>error);
  try{
    await until(()=>f.requests.some(r=>r.owner==='alice'&&r.path.includes('/changes')));
    const call=await held.promise;
    const frozen=outbox(alice),before=sync(alice);
    assert.ok(frozen.some(row=>row.key===a.project_id));
    if(logout){
      const prepared=await f.prepare('logout');
      assert.equal((await f.post('/api/personal/logout?'+prepared)).status,200);
      f.resetToken();
      assert.equal((await f.current()).kind,'local');
      await until(()=>stream.closed);
    }
    const bob=await f.login('bob');
    assert.ok(call.signal.aborted);
    await until(()=>stream.closed);
    const last=stream.data,live=await f.stream();
    const b=await f.create('Bob active project');
    await f.json('/api/sync/run',{});
    await until(()=>live.data.includes('sync.status'));
    const fresh=await f.status();
    assert.equal(fresh.policy.spaceId,bob.spaceId);
    assert.deepEqual(fresh.policy.selections,[]);
    assert.equal(sync(bob).space.spaceId,bob.spaceId);
    assert.equal(before.space.spaceId,alice.spaceId);
    const isolated=sync(bob);
    const projects=await f.projects();
    assert.ok(JSON.stringify(projects).includes(b.project_id));
    release.resolve();await pending;
    assert.deepEqual(outbox(alice),frozen);
    assert.deepEqual(sync(alice),before);
    assert.deepEqual(sync(bob),isolated);
    assert.equal(stream.data,last);
    assert.ok(!live.closed);
    for(const marker of [a.project_id,alice.spaceId,'Alice queued private project']){
      assert.ok(!JSON.stringify([live.data,projects,isolated,outbox(bob),fresh,await f.status()]).includes(marker));
    }
    assert.equal((await f.request('/api/sync',{headers:{'x-molis-sync-space':alice.spaceId}})).status,409);
    f.intercept(undefined);
    await f.login('alice');
    await until(()=>live.closed);
    assert.deepEqual(outbox(alice),frozen);
    assert.ok(JSON.stringify(await f.projects()).includes(a.project_id));
    await f.json('/api/sync/run',{});
    assert.deepEqual(outbox(alice),[]);
  }finally{release.resolve();}
});

async function observePage(f,url,profile,expected){
  const browser=await ChromeHarness.start(join(f.home,profile),{executable:requiredHeadlessTestBrowser()});
  f.browsers.push(browser);
  const page=await browser.page();
  const cookie=f.cookie();
  assert.ok(cookie.startsWith('molis-work-session='));
  await page.command('Page.enable');
  await page.command('Network.enable');
  await page.command('Network.setCookie',{name:'molis-work-session',value:cookie.slice(cookie.indexOf('=')+1),url:f.origin,path:'/',httpOnly:true});
  await page.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=fetch.bind(window);
    window.syncReads=[];
    window.fetch=async(input,init)=>{
      const url=new URL(input instanceof Request?input.url:String(input),location.href);
      const res=await original(input,init);
      if(url.pathname==='/api/sync'||url.pathname==='/api/sync/wake'){
        const body=await res.clone().json();
        window.syncReads.push({url:url.pathname+url.search,enabled:url.searchParams.get('view')==='indicator'?body.available&&body.progress?.selected>0:body.device?.automatic,started:body.started,status:res.status});
      }
      return res;
    };
  })()`});
  await page.command('Page.navigate',{url:f.origin+url});
  await wait(1100);
  await page.evaluate(`window.syncEvents=[];window.molisWorkSubscribeShellEvents({frame(frame){window.syncEvents.push(frame.kind)}})`);
  await page.wait('window.syncReads?.some(row=>row.url==='+JSON.stringify(expected)+'&&row.enabled)');
  assert.equal(await page.evaluate('document.hidden'),false);
  return page;
}

test('SYNC-T08 foreground pages receive sync events and wake the 120s idle tier into a readable remote project',{timeout:330000},async t=>{
  const f=await desktop(t,true),space=await f.login('alice');
  await f.select();
  const initial=await f.create('Foreground workbench');
  await f.json('/api/sync/run',{});
  await f.json('/api/sync/device',{automatic:true},'PUT');
  await until(async()=>!(await f.status()).running);
  const settings=await observePage(f,'/settings/sync','settings-chrome','/api/sync');
  const workbench=await observePage(f,'/projects/'+initial.project_id,'workbench-chrome','/api/sync?view=indicator');
  const pages=[settings,workbench];
  const rounds=()=>f.requests.filter(r=>r.path==='/v1/round'&&r.device==='desktop');
  const reads=page=>page.evaluate('window.syncReads');
  // Let the startup consent checks and deferred workbench writes finish before measuring a new write.
  await wait(6000);
  await until(async()=>!(await f.status()).running);
  for(const page of pages)await page.evaluate('window.syncReads.length=window.syncEvents.length=0');
  const baseline=rounds().length;
  const beforeWrite=performance.now();
  const local=await f.create('SSE local project');
  const writeAt=performance.now();
  await until(()=>rounds().length>baseline);
  const delay=rounds()[baseline].time-writeAt;
  t.diagnostic('Local write to automatic round: '+Math.round(delay)+'ms; request duration '+Math.round(writeAt-beforeWrite)+'ms');
  // First-change coalescing is measured from the mutation, which precedes the response.
  assert.ok(rounds()[baseline].time - beforeWrite >= 250, 'one full coalescing interval');
  assert.ok(delay >= 0 && delay <= 1500, 'automatic push within 1.5 s of the local receipt');
  await until(async()=>!(await f.status()).running);
  for(const page of pages){
    await until(async()=>page.evaluate("window.syncEvents.includes('sync.status')"));
    const expected=page===settings?'/api/sync':'/api/sync?view=indicator';
    await until(async()=>(await reads(page)).some(r=>r.url===expected&&r.enabled&&r.status===200));
    await page.evaluate('window.syncReads.length=0');
  }
  const peerHome=join(f.home,'peer');
  ensureStorageSpace(peerHome,space);
  const check=()=>{};
  const peer=await createStaticPersonalSync(peerHome,space,{userId:'alice',applicationId:'work',authOrigin:f.authOrigin,
    signal:new AbortController().signal,assertCurrent:check,accessToken:async()=>'alice'},withMolisWorkProjectCatalog,check);
  try{
    await peer.run();
    assert.equal((await f.status()).error,null);
    assert.equal(peer.status().error,null);
    const catalog=task=>peer.withCatalog({homeDirectory:peerHome},task);
    assert.ok((await catalog(c=>c.listProjects())).some(row=>row.project_id===local.project_id));
    // Observe the 120 s interval itself. A background POST with no new offer must not restart it.
    await until(()=>rounds().length>=baseline+5,270000);
    const checks=f.writes.filter(r=>r.time>writeAt&&r.path.endsWith('/automation/recommendations/offer'));
    t.diagnostic('Background offer checks during idle: '+checks.length);
    await until(async()=>!(await f.status()).running);
    const batch=rounds().slice(baseline,baseline+5);
    const gaps=batch.slice(1).map((r,i)=>Math.round(r.time-batch[i].time));
    t.diagnostic('Automatic intervals through the 120s tier (ms): '+gaps);
    for(const [i,min] of [15000,30000,60000,120000].entries())assert.ok(gaps[i]>=min-100);
    assert.equal(rounds().length,baseline+5);
    const remote=await catalog(c=>c.createProject({display_name:'Unique peer wake',actor_id:'alice'}));
    await peer.run();
    assert.equal(peer.status().error,null);
    const visible=async()=>JSON.stringify(await f.projects()).includes(remote.project_id);
    assert.equal(await visible(),false);
    const count=rounds().length;
    const start=performance.now();
    await settings.evaluate("window.dispatchEvent(new Event('online'))");
    await until(visible,3000);
    const elapsed=performance.now()-start;
    t.diagnostic('Online to round '+Math.round(rounds()[count].time-start)+'ms, project readable after '+Math.round(elapsed)+'ms');
    assert.ok(elapsed<=1000);
    await workbench.evaluate("for(let i=0;i<8;i++)window.dispatchEvent(new Event('focus'))");
    await wait(600);
    assert.equal(rounds().length,count+1);
    const wakes=(await Promise.all(pages.map(reads))).flat().filter(r=>r.url==='/api/sync/wake');
    assert.equal(wakes.filter(r=>r.started).length,1);
    assert.ok(wakes.some(r=>r.started===false));
  }finally{await peer.close();}
});
