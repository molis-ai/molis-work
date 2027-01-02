import { syncRoundResponse } from './fixtures/sync-round.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalSync,resolveSyncEndpoint} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import { openCogniaStore, openCogniaSyncStore } from "./fixtures/plugin-sync-stores.js";
import m_cognia_sync_assert from 'node:assert/strict';
import m_cognia_sync_test from 'node:test';
import { mkdirSync, mkdtempSync as m_cognia_sync_mkdtempSync, rmSync as m_cognia_sync_rmSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir as m_cognia_sync_tmpdir } from 'node:os';
import { dirname, join as m_cognia_sync_join } from 'node:path';
import { partitionLibraryFile } from './fixtures/plugin-home-stores.js';
import { cogniaManifest, cogniaSyncProjection } from '@molis-ai/molis-work-plugin-cognia';
import { createSyncJsonContent } from '@molis-ai/molis-work-plugin-sdk';
import { bindDatabaseSpace, ensureStorageSpace as m_cognia_sync_ensureStorageSpace, personalStorageSpace as m_cognia_sync_personalStorageSpace } from '@molis-ai/molis-work-storage';
import { COGNIA_PLUGIN_ID } from "@molis-ai/molis-work-plugin-cognia";
import m_source_sync_assert from 'node:assert/strict';
import m_source_sync_test from 'node:test';
import { partitionPluginSyncFixture } from './fixtures/project-plugin-sync.js';
import { feedManifest, createFeedPlugin } from '@molis-ai/molis-work-plugin-feed';
import { personalStorageSpace as m_source_sync_personalStorageSpace } from '@molis-ai/molis-work-storage';
import { SourcesModule, sourceContentReplicationDefinition, sourceDeletedAt } from '@molis-ai/molis-work-plugin-feed/store';
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { pluginSyncNamespace } from '@molis-ai/molis-work-app-local-host/testing';
import { replicaTransaction, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { createProjectReplicaSection } from '@molis-ai/molis-work-module-sync-replication';
import type { ProjectReplicaDefinition } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { SourceRecord } from '@molis-ai/molis-work-plugin-feed/contract';
import m_context_history_replication_assert from 'node:assert/strict';
import m_context_history_replication_test from 'node:test';
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { createContextLedger, createContextLedgerSchema, createContextHistoryReplication } from '@molis-ai/molis-work-module-context-ledger';
import type { ObjectRef, ContextEdge } from '@molis-ai/molis-work-contracts/modules/context-ledger';

test('PCSYNC-26 all 26 idle collections use one authenticated summary request, never 26 empty pulls',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-idle-summary-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selections=Array.from({length:26},(_,n)=>({plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'records'+n}));
  const policy={spaceId:space.spaceId,revision:1,selections},paths:string[]=[];let tokenReads=0;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>{tokenReads++;return 'synthetic-only';}},registrations:selections.map(selection=>({selection,title:selection.collection_id,async refresh(){},async prepare(){throw new Error('no changed owner');},withReplica:run=>run({cursor:()=>0,next:()=>null,acknowledge(){throw new Error('no upload');},receive(){throw new Error('no event');},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})})),fetch:async(input,init)=>{
    const path=new URL(String(input)).pathname;paths.push(path);assert.equal(path,'/v1/round');assert.equal(init?.redirect,'error');assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer synthetic-only');return syncRoundResponse(policy,0);
  }});t.after(()=>client.close());
  for(let round=1;round<=2;round++){await client.run();assert.equal(client.status().error,null);assert.equal(paths.length,round);assert.equal(tokenReads,round,'each summary still authenticates');}
  assert.equal(client.status().collections.length,26);assert.deepEqual(paths,['/v1/round','/v1/round']);
  assert.deepEqual(client.status().progress,{selected:26,pending:0,conflicts:0,waiting:0,failures:0,unavailable:0,complete:true});
});

test('PCSYNC-27 aggregate progress counts each unavailable selected identity rather than one diagnostic message',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-missing-progress-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selections=Array.from({length:3},(_,n)=>({plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'missing'+n}));
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',registrations:[],authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},fetch:async()=>syncRoundResponse({spaceId:space.spaceId,revision:1,selections},0)});t.after(()=>client.close());
  await client.run();assert.deepEqual(client.status().progress,{selected:3,pending:0,conflicts:0,waiting:0,failures:0,unavailable:3,complete:false});assert.equal(client.status().lastSuccess,null);
});

test('S-125 PCSYNC-01/26 malformed round hints never become an empty success or authorize a policy cache write',async _t=>{
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  const selection={plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'notes'};
  const wire=await syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},1).json();
  // P1-09 (Postel / native-01 / data-11): unknown extra fields and newer integer formats are tolerated; missing/malformed required fields & foreign scopes still refuse.
  const bad=[{}, {...wire,format:'bad'}, {...wire,format:0}, {...wire,heads:[]}, {...wire,heads:[...wire.heads,...wire.heads]},
    {...wire,heads:[{namespace:'another-account',revision:1}]}, {...wire,heads:[{...wire.heads[0],revision:-1}]},
    {...wire,heads:[{...wire.heads[0],revision:2**53}]},
    {...wire,heads:[{...wire.heads[0],purgedCount:-1}]},
    {...wire,heads:[{...wire.heads[0],purgedCount:1.5}]},
    {...wire,heads:[{...wire.heads[0],purgedCount:'1'}]},
    {...wire,heads:[{...wire.heads[0],purgedCount:2**53}]},
    {...wire,policy:{...wire.policy,spaceId:'another-account'}},
    // BLIND-11: any non-negative safe-integer capacity is the server's to set; malformed capacities still refuse.
    {...wire,quota:{limitBytes:-1,usedBytes:0}}, {...wire,quota:{limitBytes:'100000000',usedBytes:0}}, {...wire,quota:{limitBytes:2**53,usedBytes:0}}];
  for(const summary of bad){
    const home=mkdtempSync(join(tmpdir(),'sync-invalid-summary-'));ensureStorageSpace(home,space);let prepares=0,requests=0;
    const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},registrations:[{selection,title:'Notes',async refresh(){},async prepare(){prepares++;},withReplica:run=>run({cursor:()=>0,next:()=>null,acknowledge(){throw new Error('no upload');},receive(){throw new Error('no owner write');},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})}],fetch:async()=>{requests++;return Response.json(summary);}});
    try{await client.run();assert.notEqual(client.status().error,null);assert.equal(client.policy().revision,0);assert.equal(prepares,0);assert.equal(requests,1);}finally{client.close();rmSync(home,{recursive:true,force:true});}
  }
  const tolerantHome=mkdtempSync(join(tmpdir(),'sync-postel-summary-'));ensureStorageSpace(tolerantHome,space);
  const tolerantClient=new PersonalSync({home:tolerantHome,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},registrations:[{selection,title:'Notes',async refresh(){},async prepare(){},withReplica:run=>run({cursor:()=>1,next:()=>null,acknowledge(){},receive(){},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})}],fetch:async()=>Response.json({...wire,format:2,serverExtra:true,heads:[{...wire.heads[0],extra:true}]})});
  try{await tolerantClient.run();assert.equal(tolerantClient.status().error,null);assert.equal(tolerantClient.policy().revision,1);}finally{tolerantClient.close();rmSync(tolerantHome,{recursive:true,force:true});}
});

test('PCSYNC-26 a server rewind is refused rather than skipping history and uploading against a reset database',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-server-rewind-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'notes'};let ownerReads=0,received=0,requests=0;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},registrations:[{selection,title:'Notes',async refresh(){},async prepare(){received++;},withReplica:run=>run({cursor:()=>2,next:()=>{ownerReads++;return {operationId:'unsent',key:'note',base:2,value:'unique local edit'};},acknowledge(){throw new Error('must not settle queue');},receive(){received++;},counts:()=>({pending:1,conflicts:0}),conflicts:()=>[],resolve(){}})}],fetch:async()=>{requests++;return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},1);}});
  t.after(()=>client.close());await client.run();assert.equal(client.status().error?.[0]?.code,'sync.remote_rollback');assert.equal(client.status().lastSuccess,null);
  assert.equal(client.status().collections[0].pending,1);assert.equal(ownerReads,0);assert.equal(received,0);assert.equal(requests,1);
});

for(const direction of ['upload','download'] as const)test('PCSYNC-13/27 bounded '+direction+' work does not claim completion and resumes without a manual-mode timer',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-bounded-round-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'notes'};
  const policy={spaceId:space.spaceId,revision:1,selections:[selection]};
  let cursor=0,uploaded=0,received=0,requests=0;
  const events=Array.from({length:1000},(_,n)=>({key:'record'+n,operationId:'remote'+n,base:0,value:'preserve '+n,revision:n+1}));
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},registrations:[{selection,title:'Notes',async refresh(){},async prepare(){},withReplica:run=>run({cursor:()=>cursor,next:()=>direction==='upload'&&uploaded<41?{key:'local'+uploaded,operationId:'operation'+uploaded,base:0,value:'original '+uploaded}:null,acknowledge(key,operation,revision){assert.equal(key,'local'+uploaded);assert.equal(operation,'operation'+uploaded);assert.equal(revision,uploaded+1);uploaded++;},receive(event){assert.ok(event.revision>cursor);cursor=event.revision;received++;},counts:()=>({pending:direction==='upload'?41-uploaded:0,conflicts:0}),conflicts:()=>[],resolve(){}})}],fetch:async(input,init)=>{
    requests++;const url=new URL(String(input));
    if(url.pathname==='/v1/round')return syncRoundResponse(policy,direction==='upload'?uploaded:1000);
    if(url.pathname==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:uploaded});
    if(init?.method==='POST')return Response.json({accepted:true,revision:uploaded+1});
    const after=Number(url.searchParams.get('after')),end=direction==='upload'?uploaded:1000;
    return Response.json({events:events.slice(after,Math.min(after+20,end)),more:end>after+20});
  }});t.after(()=>client.close());
  await client.run();assert.equal(client.status().error?.[0]?.code,'sync.round_incomplete');assert.equal(client.status().lastSuccess,null);assert.equal(client.status().progress.complete,false);
  assert.equal(client.status().device.automatic,null);assert.equal(cursor,direction==='upload'?40:800);
  assert.equal(uploaded,direction==='upload'?40:0);assert.equal(received,direction==='upload'?40:800);
  const before=requests;await client.run();assert.equal(client.status().error,null);assert.ok(client.status().lastSuccess);assert.equal(client.status().progress.complete,true);
  assert.equal(client.status().collections[0].pending,0);assert.equal(cursor,direction==='upload'?41:1000);
  assert.ok(requests>before);assert.equal(client.status().device.automatic,null);
});

test('PCSYNC-26 write follow-up consumes intervening remote events before its own receipt without another read',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-write-page-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  ensureStorageSpace(home,space);
  const selection={plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'notes'};
  const local={operationId:'mine',key:'my-note',base:0,value:'new'};
  const received:string[]=[],calls:string[]=[];
  let settled=false;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},
    registrations:[{selection,title:'Notes',async refresh(){},async prepare(){},withReplica:run=>run({
      cursor:()=>received.length,next:()=>settled?null:local,acknowledge(){settled=true;},
      receive(event){received.push(event.operationId);},counts:()=>({pending:Number(!settled),conflicts:0}),conflicts:()=>[],resolve(){},
    })}],fetch:async(input,init)=>{
      const path=new URL(String(input)).pathname;
      calls.push(path);
      if(path==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},0);
      assert.equal(init?.method,'POST');
      assert.equal(new Headers(init.headers).get('x-molis-sync-after'),'0');
      return Response.json({accepted:true,revision:2,followup:{after:0,
        page:{events:[{...local,key:'other',operationId:'peer',revision:1},{...local,revision:2}],more:false},
        quota:{limitBytes:100000000,usedBytes:6}}});
    }});
  t.after(()=>client.close());
  await client.run();
  assert.equal(client.status().error,null);
  assert.equal(client.status().quota?.usedBytes,6);
  assert.deepEqual(calls,['/v1/round','/v1/changes']);
  assert.deepEqual(received,['peer','mine']);
});

test('PCSYNC-OPT-07 incoming backlog cannot consume the upload budget',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-mixed-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'notes'};
  const policy={spaceId:space.spaceId,revision:1,selections:[selection]};
  const events=Array.from({length:1000},(_,i)=>({key:'remote-'+i,operationId:'remote-'+i,base:0,value:i,revision:i+1}));
  let cursor=0,uploaded=0,firstUploadAt=0;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},
    registrations:[{selection,title:'Notes',async refresh(){},async prepare(){},
      withReplica:run=>run({cursor:()=>cursor,next:()=>uploaded<20?{key:'local-'+uploaded,operationId:'local-'+uploaded,base:0,value:uploaded}:null,
        acknowledge(){if(uploaded++===0)firstUploadAt=cursor;},receive(event){cursor=event.revision;},
        counts:()=>({pending:20-uploaded,conflicts:0}),conflicts:()=>[],resolve(){}})}],
    fetch:async(input,init)=>{
      const url=new URL(String(input));
      if(url.pathname==='/v1/round')return syncRoundResponse(policy,events.length);
      if(url.pathname==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:0});
      if(init?.method==='POST'){
        const mutation=JSON.parse(String(init.body)).mutation;
        const revision=events.length+1;events.push({...mutation,revision});
        return Response.json({accepted:true,revision});
      }
      const after=Number(url.searchParams.get('after'));
      return Response.json({events:events.slice(after,after+20),more:events.length>after+20});
    }});
  t.after(()=>client.close());
  await client.run();
  assert.equal(uploaded,20);
  assert.equal(firstUploadAt,20,'an independent write is made while older downloads are still pending');
  assert.equal(cursor,800,'the independent download budget still holds');
  await client.run();
  assert.equal(cursor,1020);
  assert.equal(client.status().progress.complete,true);
});

for(const code of ['SYNC_READ_ONLY','SYNC_INVALID_WRITE_MODE'])test('PCSYNC-26/27 '+code+' is not quarantined as a corrupt original or acknowledged upload',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-maintenance-client-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec',collection_id:'notes'};let uploads=0;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic'},registrations:[{selection,title:'Notes',async refresh(){},async prepare(){throw new Error('no incoming writes');},withReplica:run=>run({cursor:()=>0,next:()=>({key:'unique',operationId:'frozen',base:0,value:'sole local original'}),acknowledge(){throw new Error('maintenance cannot acknowledge an upload');},receive(){throw new Error('no incoming writes');},counts:()=>({pending:1,conflicts:0}),conflicts:()=>[],resolve(){}})}],fetch:async(input,init)=>{
    const path=new URL(String(input)).pathname;
    if(path==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},0);
    if(path==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:0});
    assert.equal(path,'/v1/changes');assert.equal(init?.method,'POST');uploads++;return Response.json({error:code},{status:503,headers:{'Retry-After':'60'}});
  }});t.after(()=>client.close());await client.run();
  const status=client.status();assert.equal(status.error?.[0]?.code,code==='SYNC_READ_ONLY'?'sync.maintenance':'sync.service_config_invalid');assert.equal(status.collections[0]!.pending,1);
  assert.equal(uploads,1);assert.equal(status.lastSuccess,null);assert.equal(status.progress.complete,false);assert.equal(status.progress.pending,1);assert.deepEqual(status.collections[0].failures,[]);assert.equal(status.device.automatic,null);
});

test('S-125 PCSYNC-01 trusted cloud origin is explicit, HTTPS and canonical; local opt-in cannot leak into cloud config',()=>{
  assert.equal(resolveSyncEndpoint({local:false}),null);
  assert.equal(new URL(resolveSyncEndpoint({local:true})!).hostname,'127.0.0.1');
  const configured = 'http://127.0.0.1:45217';
  assert.equal(resolveSyncEndpoint({local:true,origin:configured}),configured);
  for (const origin of ['http://localhost:45217','http://127.0.0.2:45217','http://[::1]:45217',configured+'/path',configured+'?next=example.test']) {
    assert.throws(()=>resolveSyncEndpoint({local:true,origin}), { code: "sync_replication.sync_invalid" });
  }
  assert.equal(resolveSyncEndpoint({local:false,origin:'https://sync.example.test'}),'https://sync.example.test');
  for(const origin of ['http://sync.example.test','https://user:password@sync.example.test','https://sync.example.test/path','https://sync.example.test?x=1','https://sync.example.test/#x','https://127.0.0.1','https://localhost','http://127.0.0.1:8788','https://sync.example.test/']){
    assert.throws(()=>resolveSyncEndpoint({local:false,origin}), { code: "sync_replication.sync_invalid" });
  }
  assert.throws(()=>resolveSyncEndpoint({local:true,origin:'https://sync.example.test'}), { code: "sync_replication.sync_invalid" });
});

for (const destination of [{endpoint:'https://sync.example.test'}, {endpoint:'http://127.0.0.1:45217',localOrigin:'http://127.0.0.1:45217'}])
test('S-125 PCSYNC-01 coordinator sends only to its configured '+new URL(destination.endpoint).protocol+' origin and forbids redirect following',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-cloud-endpoint-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const destinations:{url:string;redirect?:RequestRedirect;authorization:string|null}[]=[];
  const service=new PersonalSync({home,spaceId:space.spaceId,...destination,registrations:[],authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic-only'},fetch:async(input,init)=>{
    destinations.push({url:String(input),redirect:init?.redirect,authorization:new Headers(init?.headers).get('Authorization')});
    throw new TypeError('redirect refused');
  }});t.after(()=>service.close());
  await service.run();assert.equal(service.status().error?.[0]?.code,'sync.offline');
  assert.deepEqual(destinations,[{url:destination.endpoint+'/v1/round',redirect:'error',authorization:'Bearer synthetic-only'}]);
});

for(const usedBytes of [0,100000000])test('PCSYNC-10 coordinator pauses positive uploads without dropping queue after quota admission '+usedBytes,async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-cloud-quota-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'58428a6b-851a-40e2-93d3-8aae2772b3fd',collection_id:'records'};
  const mutation={operationId:'synthetic-operation',key:'record',base:0,value:{text:'keep me'}};let uploads=0;
  const service=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic-only'},registrations:[{selection,title:'Content',refresh:async()=>{},prepare:async()=>{},withReplica:run=>run({next:options=>options?.deletionsOnly?null:mutation,cursor:()=>0,receive(){throw new Error('no incoming events expected');},acknowledge(){throw new Error('quota-rejected upload has no receipt');},counts:()=>({pending:1,conflicts:0}),conflicts:()=>[],resolve(){throw new Error('no conflict');}})}],fetch:async(input,init)=>{
    const route=new URL(String(input)).pathname;
    if(route==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},0,usedBytes);
    if(route==='/v1/policy')return Response.json({spaceId:space.spaceId,revision:1,selections:[selection]});
    if(route==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes});
    if(init?.method==='POST'){uploads++;return Response.json({error:'SYNC_QUOTA_EXCEEDED'},{status:413});}
    return Response.json({events:[],more:false});
  }});t.after(()=>service.close());
  await service.run();assert.equal(service.status().error?.[0]?.code,'sync.quota_full');assert.equal(service.status().collections[0].pending,1);
  assert.equal(uploads,usedBytes===0?1:0,'full accounts avoid positive body transfer; stale preflight is rejected atomically by the server');
});

test('PCSYNC-10 one item above the cloud single-item bound is parked with a readable reason while the rest of the queue syncs',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-item-too-large-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'58428a6b-851a-40e2-93d3-8aae2772b3fd',collection_id:'records'};
  const queue=new Map([['big',{operationId:'op-big',key:'big',base:0,value:{text:'large'}}],['small',{operationId:'op-small',key:'small',base:0,value:{text:'fits'}}]]);
  const acknowledged:string[]=[];let revision=0;
  const service=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic-only'},registrations:[{selection,title:'Content',refresh:async()=>{},prepare:async()=>{},withReplica:run=>run({
    next:options=>options?.deletionsOnly?null:[...queue.values()].find(item=>!options?.excludeKeys?.includes(item.key))??null,cursor:()=>0,
    receive(){throw new Error('no incoming events expected');},acknowledge(key:string){acknowledged.push(key);queue.delete(key);},
    counts:()=>({pending:queue.size,conflicts:0}),conflicts:()=>[],resolve(){throw new Error('no conflict');}})}],fetch:async(input,init)=>{
    const route=new URL(String(input)).pathname;
    if(route==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},0);
    if(route==='/v1/policy')return Response.json({spaceId:space.spaceId,revision:1,selections:[selection]});
    if(route==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:0});
    if(init?.method==='POST'){
      const body=String(init.body);
      if(body.includes('op-big'))return Response.json({error:'ITEM_TOO_LARGE'},{status:413});
      const receipt={accepted:true,revision:++revision};
      return body.trimStart().startsWith('{"changes"')?Response.json({receipts:[receipt]}):Response.json(receipt);
    }
    return Response.json({events:[],more:false});
  }});t.after(()=>service.close());
  await service.run();
  assert.deepEqual(acknowledged,['small'],'the item that fits still syncs');
  const [collection]=service.status().collections;
  assert.equal(collection.pending,1,'the oversized item stays local');
  assert.deepEqual(collection.failures.map(failure=>[failure.key,failure.direction]),[['big','upload']]);
  assert.doesNotMatch(JSON.stringify(service.status()),/ITEM_TOO_LARGE/,'the person sees a reason, not the raw server code');
});

for (const outcome of ['accepted', 'still unauthorized', 'refresh failed'] as const) {
  test('T3 a 401 rechecks one credential and bounds replay when ' + outcome, async t => {
    const home = mkdtempSync(join(tmpdir(), 'sync-401-'));
    t.after(() => rmSync(home, {recursive: true, force: true}));
    const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
    ensureStorageSpace(home, space);
    const policy = {spaceId: space.spaceId, revision: 0, selections: []};
    const tokens: (string | undefined)[] = [];
    const requests: {url: string; method?: string; body: unknown; authorization: string | null}[] = [];
    const client = new PersonalSync({home, spaceId: space.spaceId, endpoint: 'https://sync.example.test',
      registrations: [], authority: {signal: new AbortController().signal, assertCurrent() {},
        async accessToken(rejected?: string) {
          tokens.push(rejected);
          if (rejected && outcome === 'refresh failed') throw new Error('rotation failed');
          return rejected ? 'new' : 'old';
        }},
      async fetch(url, init) {
        requests.push({url: String(url), method: init?.method, body: init?.body, authorization: new Headers(init?.headers).get('Authorization')});
        return requests.length === 2 && outcome === 'accepted'
          ? Response.json(policy) : Response.json({error: 'expired'}, {status: 401});
      }});
    t.after(() => client.close());
    if (outcome === 'accepted') assert.deepEqual(await client.save(policy), policy);
    else await assert.rejects(client.save(policy), outcome === 'refresh failed' ? /rotation failed/ : {code:'account.login_required'});
    assert.deepEqual(tokens, [undefined, 'old']);
    const request = {url: 'https://sync.example.test/v1/policy', method: 'PUT', body: JSON.stringify(policy)};
    assert.deepEqual(requests, [
      {...request, authorization: 'Bearer old'},
      ...(outcome === 'refresh failed' ? [] : [{...request, authorization: 'Bearer new'}]),
    ]);
  });
}

test('T3 simultaneous binary 401s share recovery and replay the same chunk once', async () => {
  const {syncTransport, syncTransportBackoff} = await import('@molis-ai/molis-work-module-sync-replication/testing');
  const signal = new AbortController().signal;
  const recovering = Promise.withResolvers<void>();
  let refreshes = 0;
  const authority = {signal, assertCurrent() {}, async accessToken(rejected?:string) {
    if (!rejected) return 'old';
    assert.equal(rejected, 'old');
    refreshes++;
    await recovering.promise;
    return 'new';
  }};
  const attempts: string[] = [];
  const body = Buffer.from('chunk');
  const transport = syncTransport({authority:() => authority, abort:() => signal, endpoint:() => 'https://sync.example.test',
    assert() {}, backoff:syncTransportBackoff(), onWrite:() => () => {},
    fetch:() => async (url, init) => {
      assert.equal(String(url), 'https://sync.example.test/chunk');
      assert.equal(init?.method, 'PUT');
      assert.equal(init?.body, body);
      const header = new Headers(init?.headers).get('Authorization')!;
      attempts.push(header);
      return header === 'Bearer new' ? new Response('ok') : new Response('', {status:401});
    }});
  const pending = Promise.all([transport.binary('/chunk', body, () => {}), transport.binary('/chunk', body, () => {})]);
  await new Promise(resolve => setImmediate(resolve));
  recovering.resolve();
  assert.deepEqual((await pending).map(bytes => Buffer.from(bytes).toString()), ['ok','ok']);
  assert.equal(refreshes, 1);
  assert.deepEqual(attempts, ['Bearer old','Bearer old','Bearer new','Bearer new']);
});


// --- Consolidated from tests/security-invariants-cognia-sync.test.ts ---
{
m_cognia_sync_test('S-129 PCSYNC-01/11/22 knowledge refuses a local scanner path, corrupt original bytes and missing fixed citation',t=>{
 const root=m_cognia_sync_mkdtempSync(m_cognia_sync_join(m_cognia_sync_tmpdir(),'cognia-sync-boundary-'));t.after(()=>m_cognia_sync_rmSync(root,{recursive:true,force:true}));const space=m_cognia_sync_personalStorageSpace('https://auth.example.test','work','alice');
 const homes=['a','b'].map(n=>m_cognia_sync_join(root,n));homes.forEach(h=>m_cognia_sync_ensureStorageSpace(h,space));
 const owner=openCogniaStore(homes[0]),target=openCogniaStore(homes[1]);t.after(()=>{owner.close();target.close();});
 const m=owner.createMaterial({title:'Safe',body:'Unique original'}),source=openCogniaSyncStore(homes[0]),destination=openCogniaSyncStore(homes[1]);t.after(()=>{source.close();destination.close();});
 const context={spaceId:space.spaceId,authorize(){},canUploadProject:(id:string)=>id==='personal',project:(id:string)=>({title:id}),hasArtifact:()=>false};
 const a=source.replica(context),b=destination.replica(context),next=a.next()!;const original=structuredClone(next.value) as {spaceId:string;graph:{sources:{locator:string}[];versions:{data:string}[];materials:{body:string}[];drafts:unknown[]}};
 m_cognia_sync_assert.equal(a.hasProjectChanges!('personal'),true,'pending knowledge rows belong to their own partition');
 m_cognia_sync_assert.equal(a.hasProjectChanges!('unrelated-project'),false,'unrelated projects see no pending knowledge rows');
 const bads=[()=>{const v=structuredClone(original);v.spaceId='foreign';return v;},()=>{const v=structuredClone(original);v.graph.sources[0]!.locator='local:/private';return v;},()=>{const v=structuredClone(original);v.graph.versions[0]!.data=Buffer.from('changed').toString('base64');return v;},()=>{const v=structuredClone(original);v.graph.materials[0]!.body='not matching fixed version';return v;},()=>{const v=structuredClone(original);v.graph.drafts=[{draft:{id:'d',title:'Bad',body:'[S1]',domain_id:null,mode:'query',saved_id:null,created_at:'2026-10-18T00:00:00Z',references:[{label:'S1',material_id:'missing',revision:1}]},archived:0}];return v;}];
 let revision=0;for(const make of bads){b.receive({...next,operationId:'bad:'+revision,revision:++revision,value:make()});m_cognia_sync_assert.equal(b.conflicts().length,1);m_cognia_sync_assert.throws(()=>b.resolve(next.key,'remote',revision), { code: "cognia.invalid" });m_cognia_sync_assert.deepEqual(target.materials(),[]);m_cognia_sync_assert.equal(owner.read(m.id).body,'Unique original');}
 b.receive({...next,operationId:'good',revision:++revision});b.resolve(next.key,'remote',revision);m_cognia_sync_assert.equal(target.read(m.id).body,'Unique original');m_cognia_sync_assert.equal(b.next(),null,'applying content has no new work or replication echo');
});
m_cognia_sync_test('S-129 PCSYNC-12 N41-PERSONAL-01 Cognia refuses a foreign storage space (C-11) with bytes unchanged and opens idempotently across schema/version',t=>{
 const currentSql=cogniaManifest.databases!.partition!.schema;
 // C-11: foreign-space DB is refused before any DDL or WAL mutation touches disk.
 {
  const home=m_cognia_sync_mkdtempSync(m_cognia_sync_join(m_cognia_sync_tmpdir(),'cognia-foreign-space-'));t.after(()=>m_cognia_sync_rmSync(home,{recursive:true,force:true}));
  m_cognia_sync_ensureStorageSpace(home,m_cognia_sync_personalStorageSpace('https://auth.example.test','work','alice'));
  const foreign=m_cognia_sync_personalStorageSpace('https://auth.example.test','work','bob');
  const file=partitionLibraryFile(home,'personal', COGNIA_PLUGIN_ID);mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);db.exec(currentSql);bindDatabaseSpace(db,foreign);db.exec('PRAGMA user_version = 1');
  db.prepare("INSERT INTO cognia_sources VALUES('keep','original content')").run();db.close();
  const before=readFileSync(file);
  m_cognia_sync_assert.throws(()=>openCogniaSyncStore(home),/SPACE_OWNERSHIP_MISMATCH/u);
  m_cognia_sync_assert.deepEqual(readFileSync(file),before);
 }
 // SLIM-05 (Decision 70): same-space DB opens idempotently preserving rows and recreating dropped tables.
 for(const [version,schema] of [[1,currentSql+'; DROP TABLE cognia_drafts;'],[2,currentSql]] as const){
  const home=m_cognia_sync_mkdtempSync(m_cognia_sync_join(m_cognia_sync_tmpdir(),'cognia-idempotent-schema-'));t.after(()=>m_cognia_sync_rmSync(home,{recursive:true,force:true}));
  const space=m_cognia_sync_ensureStorageSpace(home,m_cognia_sync_personalStorageSpace('https://auth.example.test','work','alice'));
  const file=partitionLibraryFile(home,'personal', COGNIA_PLUGIN_ID);mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);db.exec(schema);bindDatabaseSpace(db,space);db.exec(`PRAGMA user_version = ${version}`);
  db.prepare("INSERT INTO cognia_sources VALUES('keep','original content')").run();db.close();
  const opened=openCogniaSyncStore(home);
  try{
   const check=new DatabaseSync(file,{readOnly:true});
   try{
    m_cognia_sync_assert.equal(check.prepare("SELECT count(*) AS n FROM cognia_sources WHERE id='keep'").get()!.n,1);
    m_cognia_sync_assert.ok(check.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cognia_drafts'").get());
   }finally{check.close();}
  }finally{opened.close();}
 }
});
m_cognia_sync_test('S-129 PCSYNC-14 malformed knowledge projections are permanent owner refusals before any byte read',async()=>{
 const spaceId='test-personal',key=JSON.stringify(['cognia','knowledge']);
 const codec=createSyncJsonContent({spaceId,authorize(){},...cogniaSyncProjection});
 for(const value of [null,[],{graph:null}])m_cognia_sync_assert.throws(()=>codec.encode(key,value),{code:'cognia.invalid',kind:'invalid'});
 const malformed={graph:{versions:[null]},padding:'x'.repeat(70000)},transport=createSyncJsonContent({spaceId,authorize(){}}).encode(key,malformed);let reads=0;
 await m_cognia_sync_assert.rejects(codec.decode(key,transport.value,async ref=>{reads++;const block=transport.blobs.find(row=>row.digest===ref.digest);m_cognia_sync_assert.ok(block,'owner cannot request a raw version after seeing a null entry');return block.bytes;}),{code:'cognia.invalid',kind:'invalid'});
 m_cognia_sync_assert.equal(reads,transport.blobs.length,'only declared JSON blocks are read; malformed original bytes are never requested');
});
m_cognia_sync_test('PR-42 / P0-32: Cognia project partition attributes pending rows, blocks recycled upload, and rejects unauthorized project access',t=>{
 const root=m_cognia_sync_mkdtempSync(m_cognia_sync_join(m_cognia_sync_tmpdir(),'cognia-pr42-'));t.after(()=>m_cognia_sync_rmSync(root,{recursive:true,force:true}));
 const space=m_cognia_sync_personalStorageSpace('https://auth.example.test','work','alice');
 const home=m_cognia_sync_join(root,'a');m_cognia_sync_ensureStorageSpace(home,space);
 const store=openCogniaStore(home,'project-cognia');t.after(()=>store.close());
 store.createMaterial({title:'Project Note',body:'Scoped body'});
 const replica=store.replica({spaceId:space.spaceId,authorize(){},canUploadProject:id=>id==='project-cognia',project:id=>({title:id}),hasArtifact:()=>false});
 m_cognia_sync_assert.equal(replica.hasProjectChanges!('project-cognia'),true);
 m_cognia_sync_assert.equal(replica.hasProjectChanges!('other-project'),false);
 const recycled=store.replica({spaceId:space.spaceId,authorize(){},canUploadProject:()=>false,project:id=>({title:id}),hasArtifact:()=>false});
 m_cognia_sync_assert.equal(recycled.next(),null,'recycled partition must not upload queued Cognia graph');
 m_cognia_sync_assert.equal(recycled.hasProjectChanges!('project-cognia'),true);
 const denied=store.replica({spaceId:space.spaceId,authorize(){},canUploadProject:()=>true,project:()=>{throw new Error('PROJECT_FORBIDDEN');},hasArtifact:()=>false});
 m_cognia_sync_assert.throws(()=>denied.authorizeKey!(JSON.stringify(['cognia','knowledge'])),/PROJECT_FORBIDDEN/);
});
}


// --- Consolidated from tests/security-invariants-source-sync.test.ts ---
{
const source=(label:string):SourceRecord=>({project_id:'project',source_id:'source',kind:'github',definition_id:'github.notifications',sync_kind:'github',name:label,description:label+' description',status:'active',enabled:true,origin:'molis_work',config:{connection_id:label+'-connection',repository:'owner/repository'},schedule:{mode:'interval',enabled:true,interval_minutes:30,next_pull_at:'2026-10-19T00:00:00.000Z'},connection_ref:label+'-reference',account_label:label,last_sync_at:'2026-10-18T00:00:00.000Z',last_outcome:'saved',last_error_code:null,imported_at:'2026-10-18T00:00:00.000Z',updated_at:'2026-10-18T00:00:00.000Z'});
// Feed's tables name no partition since batch 109-1 (its library holds one project); the platform reads them under the library's bound
// `sync_context` (`apps/local-host/src/plugin-sync-database.ts`), and so does this section.
const LIBRARY_PROJECT_SQL=`(SELECT project_id FROM ${pluginSyncNamespace(feedManifest,'source_descriptions')}_context WHERE id=1)`;
const underRoot=(definition:ProjectReplicaDefinition):ProjectReplicaDefinition=>({...definition,tables:definition.tables.map(table=>({...table,where:`? = ${LIBRARY_PROJECT_SQL}`}))});
function fixture(){
 const library=partitionPluginSyncFixture({space:m_source_sync_personalStorageSpace('https://auth.example','work','user'),projectId:'project',definition:createFeedPlugin(),collectionId:'source_descriptions'}),db=library.db;
 const port:ReplicaDatabase={exec:sql=>db.exec(sql),prepare:sql=>db.prepare(sql) as unknown as ReturnType<ReplicaDatabase['prepare']>};
 const owner=new SourcesModule({...fromProjectConnection(db),transaction:<T>(op:()=>T)=>replicaTransaction(port,op)});
 return {...library,owner,port,section:createProjectReplicaSection(port,underRoot(sourceContentReplicationDefinition()),'project')};
}
m_source_sync_test('S-131 PCSYNC-01/22 Sources portable description excludes connection state and preserves target-only setup',t=>{
 const a=fixture(),b=fixture(),fresh=fixture();t.after(()=>[a,b,fresh].forEach(f=>f.close()));
 a.owner.commands.save(source('source-device'));b.owner.commands.save(source('target-device'));
 const wire=a.section.read();m_source_sync_assert.doesNotMatch(JSON.stringify(wire),/source-device-connection|source-device-reference|next_pull_at|repository/);
 m_source_sync_assert.equal(wire.feed_sources![0]!.enabled,0);m_source_sync_assert.equal(wire.feed_sources![0]!.credential_ref,null);
 const incoming=b.section.validate(wire);replicaTransaction(b.port,()=>{b.section.write(incoming);});
 const target=b.owner.query.get('project','source');m_source_sync_assert.equal(target.name,'source-device');m_source_sync_assert.equal(target.connection_ref,'target-device-reference');m_source_sync_assert.equal(target.config.connection_id,'target-device-connection');m_source_sync_assert.equal(target.enabled,true);m_source_sync_assert.ok(Date.parse(target.updated_at)>Date.parse(source('target-device').updated_at));
 const newRows=fresh.section.validate(wire);replicaTransaction(fresh.port,()=>{fresh.section.write(newRows);});const newSource=fresh.owner.query.get('project','source');m_source_sync_assert.equal(newSource.enabled,false);m_source_sync_assert.equal(newSource.status,'paused');m_source_sync_assert.equal(newSource.connection_ref,null);m_source_sync_assert.deepEqual(newSource.config,{});m_source_sync_assert.deepEqual(newSource.schedule,{mode:'manual'});
 // Connection state is refused by Feed's own check on its columns; a field Feed has no column for is kept apart and sent back as it came (PCSYNC-22 below).
 for(const change of [(r:typeof wire)=>{r.feed_sources![0]!.config_json='{"connection_id":"not-permitted"}';},(r:typeof wire)=>{r.feed_sources![0]!.credential_ref='not-permitted';}]){const bad=structuredClone(wire);change(bad);m_source_sync_assert.throws(()=>b.section.validate(bad), { code: "feed.source_replica_invalid" });m_source_sync_assert.equal(b.owner.query.get('project','source').connection_ref,'target-device-reference');}
});
m_source_sync_test('S-131 PCSYNC-22 Sources keeps fields it has no column for apart from its rows and sends them back as they came; this device\'s setup is never sent; another project is refused',t=>{
 const a=fixture(),b=fixture(),c=fixture(),d=fixture();t.after(()=>[a,b,c,d].forEach(f=>f.close()));
 a.owner.commands.save(source('source-device'));for(const f of [b,c,d])f.owner.commands.save(source('target-device'));
 const mutation=a.replica.next()!,injected=/injected/;
 const rows=(f:typeof b)=>JSON.stringify(f.db.prepare('SELECT * FROM feed_sources').all());
 type Wire={project:{id:string};facts:Record<string,{feed_sources:Record<string,unknown>[]}>};
 const foreign=structuredClone(mutation.value) as Wire;foreign.project.id='other';
 c.replica.receive({...mutation,value:foreign,revision:1});m_source_sync_assert.throws(()=>c.replica.resolve(mutation.key,'remote'), { code: "host.replica_scope_mismatch" });
 m_source_sync_assert.equal(c.owner.query.get('project','source').name,'target-device','a description of another project never lands');
 // Decision 105 keeps what this version does not know, but a row naming another project is refused even where the column is not declared.
 const otherRow=structuredClone(mutation.value) as Wire;Object.values(otherRow.facts)[0]!.feed_sources[0]!.project_id='other';
 d.replica.receive({...mutation,value:otherRow,revision:1});m_source_sync_assert.throws(()=>d.replica.resolve(mutation.key,'remote'),/replica_scope_mismatch/);
 m_source_sync_assert.equal(d.owner.query.get('project','source').name,'target-device');
 // A newer device's row may carry fields this version has no column for, here named like connection state.
 const value=structuredClone(mutation.value) as Wire;
 Object.assign(Object.values(value.facts)[0]!.feed_sources[0]!,{connection_ref:'injected-reference',connection_id:'injected-connection',token:'injected-token'});
 b.replica.receive({...mutation,value,revision:1});
 m_source_sync_assert.equal(b.replica.conflicts().length,1,'the target has its own unsent setup');
 b.replica.resolve(mutation.key,'remote');
 const stored=b.owner.query.get('project','source');m_source_sync_assert.equal(stored.name,'source-device');
 m_source_sync_assert.equal(stored.connection_ref,'target-device-reference');m_source_sync_assert.equal(stored.config.connection_id,'target-device-connection');
 m_source_sync_assert.doesNotMatch(rows(b),injected,'what it has no column for never becomes a column');
 // The next copy this device sends carries them back as they came, and still none of its own connection state.
 b.owner.commands.save({...source('edited-device'),name:'source-device edited'});
 const sent=JSON.stringify(b.replica.next()!.value);
 for(const field of ['"connection_ref":"injected-reference"','"connection_id":"injected-connection"','"token":"injected-token"'])m_source_sync_assert.ok(sent.includes(field),field);
 m_source_sync_assert.doesNotMatch(sent,/target-device-reference|target-device-connection|edited-device-reference|edited-device-connection/,'this device\'s setup is never sent');
});
m_source_sync_test('S-131 PCSYNC-14/17 Sources restores retirement without reviving pulls and rollback retains target setup',t=>{
 const a=fixture(),b=fixture();t.after(()=>[a,b].forEach(f=>f.close()));a.owner.commands.save(source('source-device'));b.owner.commands.save(source('target-device'));
 const original=b.owner.query.get('project','source'),wire=a.section.read(),valid=b.section.validate(wire);valid.feed_sources![0]!.name=null;
 m_source_sync_assert.throws(()=>replicaTransaction(b.port,()=>{b.section.write(valid);}), { code: "ERR_SQLITE_ERROR", errcode: 1299 });m_source_sync_assert.deepEqual(b.owner.query.get('project','source'),original);
 const at='2026-10-18T01:00:00.000Z';a.owner.commands.retire('project','source','retain_history',at);const retired=b.section.validate(a.section.read());replicaTransaction(b.port,()=>{b.section.write(retired);});
 const value=b.owner.query.get('project','source');m_source_sync_assert.equal(sourceDeletedAt(value),at);m_source_sync_assert.equal(value.enabled,false);m_source_sync_assert.deepEqual(value.schedule,{mode:'manual'});m_source_sync_assert.equal(value.connection_ref,null);m_source_sync_assert.equal(b.owner.events.list('project').length,2);
});
// BL-feed-source-readd-replica: deleted on one device and added again there, the source lands on the other the way its own delete and
// re-add would (source-service revive): back, paused, with what deleting turned off still off and its own setup kept. The history decision
// decides the rest: deleted with its history, the last pull is forgotten; with its history kept, it stays.
m_source_sync_test('S-131 PCSYNC-14 a source deleted and added again on one device comes back on the other the way a local re-add would',t=>{
 for(const decision of ['retain_history','delete_local_history'] as const){
  const a=fixture(),b=fixture();t.after(()=>[a,b].forEach(f=>f.close()));
  a.owner.commands.save(source('source-device'));b.owner.commands.save(source('target-device'));
  const send=()=>{const rows=b.section.validate(a.section.read());replicaTransaction(b.port,()=>{b.section.write(rows);});};
  send();
  a.owner.commands.retire('project','source',decision,'2026-10-18T01:00:00.000Z');send();
  m_source_sync_assert.ok(sourceDeletedAt(b.owner.query.get('project','source')),decision);
  a.owner.commands.save({...source('source-device'),updated_at:'2026-10-18T02:00:00.000Z'});send();
  const back=b.owner.query.get('project','source'),target=source('target-device'),kept=decision==='retain_history';
  m_source_sync_assert.equal(sourceDeletedAt(back),null,`${decision}: the deletion mark is cleared`);
  m_source_sync_assert.equal(back.enabled,false,decision);m_source_sync_assert.equal(back.status,'paused',decision);
  m_source_sync_assert.deepEqual(back.schedule,{mode:'manual'},`${decision}: what deleting turned off stays off`);m_source_sync_assert.equal(back.connection_ref,null,decision);
  m_source_sync_assert.deepEqual(back.config,target.config,`${decision}: this device's own setup is kept`);
  m_source_sync_assert.equal(back.last_sync_at,kept?target.last_sync_at:null,decision);m_source_sync_assert.equal(back.last_outcome,kept?target.last_outcome:null,decision);
 }
});
}


// --- Consolidated from tests/security-invariants-context-history-replication.test.ts ---
{
const scope={kind:'personal',id:'private-work-context'} as const;
const source=(id='session'):ObjectRef=>({module:'private-work-context',id,version:null,scope});
// PEQ-04: a Goal is a plugin's object like any other (`plugins`, named by its owner and kind), not a module of the platform's.
const target=(id:string):ObjectRef=>({module:'plugins',plugin_id:'1bb0edb2-133e-4ec8-a8aa-f6461b1ba891',object_type:'goal',id,project_id:'project',version:null,scope});
const relations={'work.goal':{targetModule:'plugins',targetType:'goal'}} as const;
function fixture(){
  const db=openTestSqlite(':memory:');createContextLedgerSchema(db);const ledger=createContextLedger(db,{authorize:()=>true});
  const ports=(authorize=()=>{})=>createContextHistoryReplication(db,{scope,sourceModule:'private-work-context',relations,authorize});
  const put=(key:string,id:string,from=source())=>ledger.commands.put({actor_id:'person',scope},{key,type:'work.goal',source:from,target:target(id),cause:'work.goal_associated',recorded_at:'2026-10-18T00:00:00.000Z'});
  return {db,ledger,ports,put};
}

m_context_history_replication_test('S-111 PCSYNC-23 the reference owner restores complete typed history without replaying normal binding commands',()=>{
  const a=fixture(),b=fixture();try{
    a.put('first','one');a.ledger.commands.remove({actor_id:'person',scope},'first','removed','2026-10-18T00:01:00.000Z');a.put('second','two');
    const original=a.ports().read(source());m_context_history_replication_assert.equal(original.length,3);
    b.ports().replace(source(),original);m_context_history_replication_assert.deepEqual(b.ports().read(source()),original);
    m_context_history_replication_assert.equal(b.ledger.query.get({actor_id:'person',scope},'second')!.target.id,'two');
    m_context_history_replication_assert.equal(b.ledger.query.get({actor_id:'person',scope},'first'),null);
    b.put('local','three');b.ports().replace(source(),original);
    m_context_history_replication_assert.deepEqual(b.ports().read(source()),original,'a selected remote branch replaces only this source, without rebasing its historical revisions');
  }finally{a.db.close();b.db.close();}
});

m_context_history_replication_test('S-111 PCSYNC-01 foreign scope, broken history and undeclared machine-local relations are refused unchanged; extra fields are tolerated',()=>{
  const f=fixture();try{
    f.put('existing','kept');const before=f.ports().read(source());
    const changes=[(e:ContextEdge)=>{e.source.scope={kind:'personal',id:'other'};},
      (e:ContextEdge)=>{e.target.scope={kind:'team_project' as never,id:scope.id};},
      (e:ContextEdge)=>{e.type='work.workspace';},(e:ContextEdge)=>{e.revision=2;},
      (e:ContextEdge)=>{e.source=source('another');}];
    for(const change of changes){const edge=structuredClone(before[0]!);change(edge);m_context_history_replication_assert.throws(()=>f.ports().replace(source(),[edge]), { code: "context_ledger.invalid_reference" });m_context_history_replication_assert.deepEqual(f.ports().read(source()),before);}
    m_context_history_replication_assert.throws(()=>f.ports().replace({...source(),scope:{kind:'personal',id:'other'}},[]), { code: "context_ledger.invalid_reference" });
    m_context_history_replication_assert.deepEqual(f.ports().read(source()),before);
    // M-P1-03 / Decision 105: unknown future fields on a valid edge do not reject sync.
    const extended=structuredClone(before[0]!);Object.assign(extended,{future_note:'kept-or-ignored'});
    f.ports().replace(source(),[extended]);
    m_context_history_replication_assert.deepEqual(f.ports().read(source()),before);
  }finally{f.db.close();}
});

m_context_history_replication_test('S-111 PCSYNC-01 a replicated edge key cannot capture another source or another relation',()=>{
  const f=fixture(),other=fixture();try{
    f.put('shared','original',source('other'));other.put('shared','incoming');
    const rows=other.ports().read(source());m_context_history_replication_assert.throws(()=>f.ports().replace(source(),rows),{code:'context_ledger.key_conflict'});
    m_context_history_replication_assert.equal(f.ledger.query.get({actor_id:'person',scope},'shared')!.source.id,'other');
    m_context_history_replication_assert.deepEqual(f.ports().read(source()),[]);
  }finally{f.db.close();other.db.close();}
});

m_context_history_replication_test('S-111 PCSYNC-06 revocation inside a history replacement rolls back every reference and preserves the prior branch',()=>{
  const f=fixture(),other=fixture();try{
    f.put('old','kept');other.put('new','incoming');const before=f.ports().read(source());let active=true;
    f.db.function('revoke_test_authority',()=>{active=false;return 1;});
    f.db.exec('CREATE TRIGGER revoke_on_new_reference AFTER INSERT ON context_edges BEGIN SELECT revoke_test_authority(); END;');
    const port=f.ports(()=>{if(!active)throw new Error('REVOKED');});
    m_context_history_replication_assert.throws(()=>port.replace(source(),other.ports().read(source())),/REVOKED/);active=true;
    m_context_history_replication_assert.deepEqual(f.ports().read(source()),before);
  }finally{f.db.close();other.db.close();}
});
}
