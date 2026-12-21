import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { PROJECTS_CONTRACT_ID } from '@molis-ai/molis-work-contracts/modules/projects';
import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import type { SyncEvent, SyncMutation } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { PersonalSync, syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { createSyncConflictState } from '@molis-ai/molis-work-plugin-sdk';
import { createLazyFileSecretStore, createLocalPayloadProtection, ensureStorageSpace } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, hasReplicaBodies, initializeReplica, queueReplicaChange, replicaSchemaSql } from '@molis-ai/molis-work-sync-journal';

function catalogFixture(t:TestContext,subscribeChanges?:ConstructorParameters<typeof PersonalSync>[0]['subscribeChanges']){
  const home=mkdtempSync(join(tmpdir(),'team-current-catalog-'));
  const spaceId=ensureStorageSpace(home).spaceId;
  const db=new DatabaseSync(':memory:');
  const lease=new AbortController();
  const authorize=()=>lease.signal.throwIfAborted();
  const write=(key:string,value:unknown)=>db.prepare('INSERT OR REPLACE INTO projects VALUES (?,?)').run(key,JSON.stringify(value));
  const read=(key:string)=>JSON.parse(String(db.prepare('SELECT value FROM projects WHERE key=?').get(key)?.value??'null')) as unknown;
  db.exec(replicaSchemaSql());initializeReplica(db);
  db.exec('CREATE TABLE projects (key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const selection:SyncRegistration['selection']={plugin_uuid:PROJECTS_CONTRACT_ID,collection_id:'projects',cascade_children:true};
  const namespace=syncNamespace(selection);
  const protection=createLocalPayloadProtection({secrets:createLazyFileSecretStore(home),scope:JSON.stringify([spaceId,namespace]),
    keyRef:'system:test:team-catalog',authorize,hasProtectedData:()=>hasReplicaBodies(db)});
  const replica=createSqliteReplica(db,{authorize,protection,conflictState:createSyncConflictState,read,apply:write});
  const registration:SyncRegistration={selection,title:'Projects',protection,async refresh(){},async prepare(){},withReplica:run=>run(replica),
    nextConflictedUpload:exclude=>replica.nextConflictedUpload(exclude),async reconcileRejectedUpload(key,operationId,event,check){
      check();return replica.reconcileRejectedUpload(key,operationId,event);
    }};
  const quota={usedBytes:0,limitBytes:10000};
  const policy={spaceId,revision:1,selections:[selection]};
  const earlier={key:'a',operationId:'owner:1',base:0,revision:1,value:{title:'Original'}};
  replica.receive(earlier);
  const remote={...earlier,operationId:'owner:2',base:1,revision:2,value:{title:'Updated by owner'}};
  const events:SyncEvent[]=[earlier,remote];
  const clientMocks={
    checks:[] as SyncMutation[],uploads:[] as SyncMutation[],
    check:()=>Response.json({error:'TEAM_POLICY_DENIED'},{status:403}),
    pointRead:()=>Promise.resolve(Response.json({spaceId,namespace,key:remote.key,event:{...remote,attachments:[]}})),
  };
  const service=new PersonalSync({home,spaceId,endpoint:'https://sync.example.test',registrations:[registration],subscribeChanges,
    authority:{signal:lease.signal,assertCurrent:authorize,accessToken:async()=>'member',team:{id:'engineering',revoke:()=>lease.abort()}},
    async fetch(input,init){
      const url=new URL(String(input));
      assert.equal(new Headers(init?.headers).get(TEAM_ID_HEADER),'engineering');
      assert.equal(new Headers(init?.headers).get('authorization'),'Bearer member');
      if(url.pathname==='/v1/round')return Response.json({format:1,policy,quota,readOnly:false,heads:[{namespace,revision:events.length}]});
      if(url.pathname==='/v1/quota')return Response.json(quota);
      if(url.pathname==='/v1/changes/check'){
        const {mutation,...scope}=JSON.parse(String(init?.body));
        assert.deepEqual(scope,{namespace,policyRevision:1,attachments:[]});
        clientMocks.checks.push(mutation);
        return clientMocks.check();
      }
      assert.equal(url.pathname,'/v1/changes');
      if(init?.method==='POST'){
        const body=JSON.parse(String(init.body));
        const receipts=(body.changes??[body]).map(({mutation}:{mutation:SyncMutation})=>{
          clientMocks.uploads.push(mutation);
          const revision=events.length+1;
          events.push({...mutation,revision});
          return {accepted:true,revision};
        });
        return Response.json(body.changes?{receipts}:receipts[0]);
      }
      assert.equal(url.searchParams.get('namespace'),namespace);
      if(url.searchParams.has('key')){
        assert.equal(url.searchParams.get('key'),remote.key);
        return clientMocks.pointRead();
      }
      return Response.json({events:events.slice(Number(url.searchParams.get('after'))),more:false});
    },
  });
  t.after(()=>{service.close();db.close();rmSync(home,{recursive:true,force:true});});
  return {db,lease,namespace,read,remote,replica,service,spaceId,clientMocks,
    edit(key:string,value:unknown){write(key,value);queueReplicaChange(db,key);}};
}

test('T2-03 only a refused conflict with a matching two-field scoped head restores catalog facts',async t=>{
  const f=catalogFixture(t);
  const local={title:'Member local metadata'};
  f.edit('a',local);
  f.edit('b',{title:'Unrelated queued edit'});
  const allow=f.clientMocks.check,validHead=f.clientMocks.pointRead;
  f.clientMocks.check=()=>Response.json({allowed:true});
  await f.service.run();
  assert.equal(f.replica.counts().conflicts,1);
  assert.deepEqual(f.read('a'),local);
  assert.deepEqual(f.clientMocks.uploads.map(item=>item.key),['b']);
  assert.deepEqual(JSON.parse(f.namespace),[PROJECTS_CONTRACT_ID,'projects']);

  f.clientMocks.check=()=>Response.json({error:'SYNC_CONFLICT'},{status:409});
  await f.service.run();
  assert.equal(f.replica.counts().pending,1);
  assert.deepEqual(f.read('a'),local);
  f.clientMocks.check=allow;
  f.clientMocks.pointRead=async()=>Response.json({spaceId:'other-account',namespace:f.namespace,key:'a',event:null});
  await f.service.run();
  assert.equal(f.replica.counts().conflicts,1);
  assert.deepEqual(f.read('a'),local);

  f.clientMocks.pointRead=validHead;
  await f.service.run();
  assert.deepEqual(f.replica.counts(),{pending:0,conflicts:0});
  assert.deepEqual(f.read('a'),f.remote.value);
  assert.deepEqual(f.read('b'),{title:'Unrelated queued edit'});
  const [recovery]=f.replica.recoveries!();
  assert.deepEqual(f.replica.inspectRecovery!(recovery!.id)?.local,local);
  assert.deepEqual(f.replica.inspectRecovery!(recovery!.id)?.remote,f.remote.value);
  const row=f.db.prepare('SELECT local_json,remote_json FROM replica_resolutions').get()!;
  assert.match(String(row.local_json),/^sealed-sync:1:/);
  assert.match(String(row.remote_json),/^sealed-sync:1:/);
  assert.deepEqual(f.clientMocks.uploads.map(item=>item.key),['b']);
  assert.ok(f.clientMocks.checks.every(item=>item.operationId===f.clientMocks.checks[0]?.operationId));
});

test('C-09 C-11 a revoked team lease cannot apply a late current-head response or expose recovery',async t=>{
  const f=catalogFixture(t);
  f.edit('a',null);
  const started=Promise.withResolvers<void>();
  const release=Promise.withResolvers<void>();
  const validHead=f.clientMocks.pointRead;
  f.clientMocks.pointRead=async()=>{started.resolve();await release.promise;return validHead();};
  const running=f.service.run();
  await started.promise;
  f.lease.abort();
  release.resolve();
  await running;
  assert.equal(f.read('a'),null);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM (SELECT key FROM replica_changes UNION SELECT key FROM replica_outbox)').get()?.n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM replica_conflicts').get()?.n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM replica_resolutions').get()?.n,0);
  assert.throws(()=>f.replica.counts(),{name:'AbortError'});
  assert.throws(()=>f.replica.recoveries!(),{name:'AbortError'});
});

test('T2-04 a team hint wakes an opted-in device and its subscription stops with the device',async t=>{
  const subscriptions:{signal:AbortSignal;wake:()=>void}[]=[];
  const f=catalogFixture(t,(signal,wake)=>subscriptions.push({signal,wake}));
  await f.service.run();
  assert.equal(subscriptions.length,0);
  t.mock.timers.enable({apis:['setTimeout','Date']});
  await f.service.setDevice(true);
  await f.service.run();
  f.service.start();
  assert.equal(subscriptions.length,1);
  const {signal,wake}=subscriptions[0]!;
  wake();
  t.mock.timers.tick(249);
  assert.equal(f.service.status().running,false);
  t.mock.timers.tick(1);
  assert.equal(f.service.status().running,true);
  await f.service.run();
  await f.service.setDevice(false);
  assert.ok(signal.aborted);
  wake();
  t.mock.timers.tick(1500);
  assert.equal(f.service.status().running,false);
});
