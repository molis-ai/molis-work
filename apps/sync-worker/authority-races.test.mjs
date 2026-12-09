import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import test from 'node:test';
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { MolisWorkLocalHost, createPersonalSync, discoverRuntimeSyncCollections, molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host';
import { projectPluginActions } from '@molis-ai/molis-work-contracts/modules/projects';
import { PAGES_PLUGIN_ID, pagesManifest, createPagesSyncBindings } from '@molis-ai/molis-work-plugin-pages';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { accountRefreshFixture } from '../../tests/fixtures/account-refresh.ts';
import { openPagesStore, ownerSyncFixture } from '../../tests/fixtures/plugin-sync-stores.ts';
import { prepareSyncTestHome, runtimePersonalSync } from '../../tests/fixtures/runtime-personal-sync.ts';
import { cloudFixture } from './testing.mjs';

const authOrigin='https://auth.example.test';
const syncOrigin='https://sync.example.test';
const space=personalStorageSpace(authOrigin,'work','alice');
const textBody=text=>({type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]});
const imageBody=()=>({type:'doc',content:[{type:'image',attrs:{src:'data:image/png;base64,'+randomBytes(810*1024).toString('base64')}}]});

async function fixture(t) {
  const cloud=await cloudFixture(t),release=Promise.withResolvers(),requestStarted=Promise.withResolvers();
  const previous=process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN=syncOrigin;
  let peer,client;
  const hosts=new Map();
  const account=await accountRefreshFixture(t,(home,options)=>{
    prepareSyncTestHome(home);
    const host=new MolisWorkLocalHost({...options,homeDirectory:home,completeText:null});
    const access=host.ensureWebCatalog(home,openMolisWorkProjectCatalog);
    const withCatalog=host.configurePersonalPlanning(home,access.withCatalog);
    hosts.set(realpathSync(home),{host,withCatalog,readCatalog:access.read,lease:options.cloudImLease});
    const core=createServer((_request,response)=>response.end());
    const disposed=Promise.withResolvers();
    core.once('close',()=>host.close().then(disposed.resolve,disposed.reject));
    core.spaceDisposed=disposed.promise;
    return core;
  });
  t.after(async()=>{
    release.resolve();
    try{client?.close();await peer?.close();await account.close();}
    finally{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previous;}
  });
  const localFetch=globalThis.fetch,tokenOwners=new Map();
  let hold;
  t.mock.method(globalThis,'fetch',async (input, init) => {
    const url=new URL(String(input));
    if(url.origin!==syncOrigin)return localFetch(input,init);
    const headers=new Headers(init?.headers),token=headers.get('Authorization');
    if(!tokenOwners.has(token)){
      if(token==='Bearer alice')tokenOwners.set(token,'alice');
      else {
        const caller=await localFetch(authOrigin+'/api/v1/users/me',{headers});
        assert.equal(caller.ok,true);
        tokenOwners.set(token,(await caller.json()).data.user.userId);
      }
    }
    headers.set('Authorization','Bearer '+tokenOwners.get(token));
    if(!hold?.(url,init))return cloud.transport(url,{...init,headers});
    hold=undefined;
    const result=await cloud.transport(url,{...init,headers});
    requestStarted.resolve({signal:init.signal,response:result.clone(),body:init.body});
    await release.promise; // Deliver a valid, late response even when this transport ignored the client's signal.
    return result;
  });
  assert.equal((await account.login('alice')).identity.userId,'alice');
  const home=realpathSync(join(account.home,'spaces',space.spaceId));
  const {host,withCatalog,readCatalog,lease}=hosts.get(home);
  assert.ok(lease);
  const project=await withCatalog({homeDirectory:home},async catalog=>{
    const project=await catalog.createProject({display_name:'Races',actor_id:'alice'});
    await catalog.addProjectPlugin({project_id:project.project_id,plugin_id:'pages',actor_id:'alice'});
    return project;
  });
  const pid=project.project_id,reference=molisWorkHostProjectReference({projectId:pid,databasePath:project.database_path});
  await host.withProject(reference,()=>{},{activatePlugins:true});
  const bareAccount=process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  // The account fixture configures credentials, not a packaged managed Sync endpoint. Use the
  // ordinary local-test endpoint branch for construction, then restore the installation's Auth settings.
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  const opening=createPersonalSync(home,space,lease,withCatalog,lease.assertCurrent,
    authorize=>discoverRuntimeSyncCollections(home,space.spaceId,host,withCatalog,authorize),undefined,readCatalog);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=bareAccount;
  client=await opening;
  assert.ok(client);
  await client.run();
  const status=await client.settingsStatus();
  const selection=status.collections.find(row=>row.selection.plugin_id===PAGES_PLUGIN_ID)?.selection;
  assert.ok(selection);
  const ns=syncNamespace(selection);
  const policy=await client.save({...status.policy,selections:[selection]});
  const run=()=>client.run();
  const enableAutomatic=async()=>{
    await client.setDevice(true);
    assert.equal(client.status().device.automatic,true);
  };
  const chooseCloud=()=>{
    const [conflict]=client.status().collections.find(row=>syncNamespace(row.selection)===ns).conflicts;
    assert.ok(conflict);
    const view=client.inspectConflict(ns,conflict.key);
    return client.resolve(ns,conflict.key,'remote',view.revision,view.state);
  };
  const edit=(at,write)=>{
    const store=openPagesStore(at,pid);
    try{return write(store);}finally{store.close();}
  };
  const snapshot=()=>{
    const store=ownerSyncFixture(home,pagesManifest,createPagesSyncBindings,pid);
    try {
      const journal=store.replica({spaceId:space.spaceId,authorize(){},project:()=>({id:pid,title:'Races'}),canUploadProject:()=>true});
      return {pages:store.sql.all('SELECT * FROM pages ORDER BY id'), cursor:journal.cursor(), counts:journal.counts()};
    } finally {store.close();}
  };
  const second=async()=>{
    const other=join(account.home,'peer');ensureStorageSpace(other,space);prepareSyncTestHome(other);
    await withMolisWorkProjectCatalog({homeDirectory:other},async catalog=>{
      await catalog.ensureSyncedProject({project_id:pid,display_name:project.display_name,actor_id:'alice'},()=>{});
      await catalog.addProjectPlugin({project_id:pid,plugin_id:'pages',actor_id:'alice'});
    });
    const configured=process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    try{peer=await runtimePersonalSync(other,space,()=>{},{accessToken:async()=>'alice',authOrigin});}
    finally{process.env.MOLIS_WORK_ACCOUNT_CONFIG=configured;}
    return {home:other,run:async()=>{await peer.sync.run();assert.equal(peer.sync.status().error,null);}};
  };
  const stop=async kind=>{
    if(kind==='logout'){
      const response=await account.logout();assert.equal(response.status,200,await response.clone().text());return;
    }
    if(kind==='switch'){
      assert.equal((await account.login('bob')).identity.userId,'bob');return;
    }
    if(kind==='disable')return client.setDevice(false);
    if(kind==='deselect')return client.save({...policy,selections:[]});
    const expected_revision=await withCatalog({homeDirectory:home},catalog=>catalog.projectPluginMembershipWithRevision(pid).revision);
    const current=await host.localPersonContext(reference);
    await host.actionClient(reference).invoke(current,projectPluginActions.set,{plugin_id:'pages',expected_revision,enabled:false});
    const catalogSelection=await withCatalog({homeDirectory:home},catalog=>catalog.listProjectPlugins(pid));
    assert.equal(catalogSelection.includes('pages'),false);
  };
  return {home,ns,run,enableAutomatic,chooseCloud,edit,snapshot,second,stop,release,waitForRequest:requestStarted.promise,
    holdRequest:matcher=>{hold=matcher;}};
}

for(const stage of ['upload','batch receipt','conflict download','conflict resolution'])for(const stop of ['logout','switch','disable','deselect','plugin stop']) {
  test(`X-01 ${stage} cannot write after ${stop}`,{timeout:40000},async t=>{
    const f=await fixture(t);
    let match,run=f.run;
    if(stage==='upload'){
      f.edit(f.home,store=>store.create({title:'Keep local original',body:imageBody()}));
      match=(url,init)=>url.pathname==='/v1/blobs/chunk'&&init.method==='PUT';
    } else if(stage==='batch receipt'){
      f.edit(f.home,store=>{
        store.create({title:'Keep first draft',body:textBody('Local draft first')});
        store.create({title:'Keep second draft',body:textBody('Local draft second')});
      });
      match=(url,init)=>url.pathname==='/v1/changes'&&init.method==='POST';
    } else {
      const peer=await f.second();
      const page=f.edit(peer.home,store=>store.create({title:'Common version',body:textBody('Common')}));
      await peer.run();await f.run();
      f.edit(f.home,store=>store.update(page.id,{title:'Keep the local edit'}));
      f.edit(peer.home,store=>store.update(page.id,{title:'Remote version with image',body:imageBody()}));
      await peer.run();
      if(stage==='conflict resolution'){
        await f.run();
        match=(url,init)=>url.pathname==='/v1/history/archive'&&init.method==='POST';
        run=f.chooseCloud;
      }else match=(url,init)=>url.pathname==='/v1/blobs/chunk'&&init.method==='GET';
    }
    if(stop==='disable'&&stage==='conflict resolution'){await f.enableAutomatic();await f.run();}
    const before=f.snapshot();
    f.holdRequest(match);
    // A genuine 'on → off' transition. The automatic run itself reaches the blocked transfer.
    if(stop==='disable'&&stage!=='conflict resolution')await f.enableAutomatic();
    const running=run().then(()=>null,error=>error);
    const held=await Promise.race([f.waitForRequest,running.then(()=>{throw new Error('Sync finished without reaching the intended network stage');})]);
    assert.equal(held.response.ok,true,await held.response.clone().text());
    assert.equal(held.signal.aborted,false,'the interruption must come from the requested user action');
    if(stage==='batch receipt')assert.deepEqual(JSON.parse(held.body).changes.map(change=>change.namespace),[f.ns,f.ns]);
    try {
      await f.stop(stop);
      assert.equal(held.signal.aborted,true,`${stop} must cancel the active request immediately`);
    } finally {f.release.resolve();}
    const completion=await running;
    if(stage==='conflict resolution')assert.ok(completion instanceof Error,'the interrupted choice is reported as refused');
    else assert.equal(completion,null,'the cancelled sync round settles without an uncaught rejection');
    const after=f.snapshot();
    assert.deepEqual(after.pages,before.pages,'the original business rows and embedded bytes survive');
    assert.equal(after.cursor,before.cursor,'the late result cannot advance the owner cursor');
    assert.equal(after.counts.pending,before.counts.pending,'no stale receipt settles an owner mutation');
    assert.equal(after.counts.conflicts,before.counts.conflicts,'no stale response records a conflict');
  });
}
