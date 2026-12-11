import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TEAM_ID_HEADER, type TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import { createPersonalSync, ProjectDeletionService } from '@molis-ai/molis-work-app-local-host';
import type { SyncEvent, SyncMutation } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { ensureStorageSpace, openBaselineHomeSqlite, personalConfigJournal, personalStorageSpace, teamStorageSpace } from '@molis-ai/molis-work-storage';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { bindTeamCatalogAuthority } from '../apps/local-host/dist/team-catalog-access.js';
import { prepareSyncTestHome } from './fixtures/runtime-personal-sync.js';

test('T2 personal configuration writes in a tenant Home never enqueue a private preference', t => {
  const root = mkdtempSync(join(tmpdir(), 'team-queues-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const issuer = 'https://auth.example';
  const journal = personalConfigJournal('person_settings', 'preferences', r => r+'.id');
  const baseline = {version: 1, schema: 'CREATE TABLE preferences(id TEXT PRIMARY KEY);' + journal.schema, upgrades: []};
  for (const space of [teamStorageSpace(issuer, 'work', 'a'), personalStorageSpace(issuer, 'work', 'alice')]) {
    const home = join(root, space.spaceId);
    ensureStorageSpace(home, space);
    const db = openBaselineHomeSqlite(home, 'owner', baseline);
    try {
      db.prepare('INSERT INTO preferences VALUES (?)').run('color');
      assert.equal(db.prepare('SELECT count(*) AS n FROM preferences').get()?.n, 1);
      assert.equal(db.prepare('SELECT count(*) AS n FROM person_settings_replica_changes').get()?.n, space.kind === 'team' ? 0 : 1);
    } finally { db.close(); }
  }
});

test('T2 team catalog retains a local edit during downgrade and fences the owner on revoked seat', async t => {
  const home = mkdtempSync(join(tmpdir(), 'team-catalog-'));
  const before = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  const issuer = 'https://auth.example';
  const team = teamStorageSpace(issuer, 'work', 'engineering');
  ensureStorageSpace(home, team);
  prepareSyncTestHome(home);
  const catalog = await openMolisWorkProjectCatalog({homeDirectory: home});
  let revoked: TeamRevocationCode | undefined;
  const lease = {userId: 'alice', authOrigin: issuer, applicationId: 'work', signal: new AbortController().signal,
    assertCurrent() {}, accessToken: async () => 'test-bearer'};
  let observedReadOnly = false;
  const service = await createPersonalSync(home, team, lease, async (_, op) => op(catalog), () => {},
    async () => { throw new Error('private plugin discovery reached from team'); }, undefined, op => op(catalog),
    code => { revoked = code; }, () => { observedReadOnly = true; });
  t.after(() => {
    service?.close(); catalog.close(); rmSync(home, {recursive: true, force: true});
    if (before === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL; else process.env.MOLIS_WORK_SYNC_LOCAL = before;
  });
  assert.ok(service);
  const project = await catalog.createProject({display_name: 'Design', actor_id: 'alice'});
  const selections = service.status().collections.map(c => c.selection);
  assert.deepEqual(selections.map(s => s.collection_id).sort(), ['guidance', 'projects']);
  const projects = selections.find(s => s.collection_id === 'projects')!;
  const policy = {spaceId: team.spaceId, revision: 1, selections: [projects]};
  let readOnly = true, seat = true, seatKnown = true;
  const uploaded: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get(TEAM_ID_HEADER), 'engineering');
    if (!seatKnown) return Response.json({error: 'TEAM_SEAT_UNCONFIRMED'}, {status: 503});
    if (!seat) return Response.json({error: 'TEAM_SEAT_REVOKED'}, {status: 403});
    const path = new URL(String(input)).pathname;
    if (path === '/v1/round') return Response.json({format: 1, policy, readOnly, quota: {usedBytes: 0, limitBytes: 1000000},
      heads: [{namespace: syncNamespace(projects), revision: 0}]});
    if (path === '/v1/changes' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      const rows = body.changes ?? [body];
      for (const row of rows) uploaded.push(row.mutation.value);
      return Response.json(body.changes ? {receipts: rows.map(() => ({accepted: true, revision: 1}))} : {accepted: true, revision: 1});
    }
    if (path === '/v1/quota') return Response.json({usedBytes: 100, limitBytes: 1000000});
    throw new Error('unexpected test request '+path);
  });
  await service.run();
  assert.equal(service.status().error, null);
  assert.equal(service.status().collections.find(c => c.selection.collection_id === 'projects')!.pending, 1);
  assert.deepEqual(uploaded, []);
  observedReadOnly = false;
  seatKnown = false;
  await service.run();
  assert.ok(observedReadOnly);
  assert.equal(revoked, undefined);
  assert.equal(service.status().collections.find(c => c.selection.collection_id === 'projects')!.pending, 1);
  seatKnown = true;
  readOnly = false;
  await service.run();
  assert.equal(uploaded.length, 1);
  assert.equal((uploaded[0] as {project: {id: string}}).project.id, project.project_id);
  seat = false;
  await service.run();
  assert.equal(revoked, 'TEAM_SEAT_REVOKED');
  assert.throws(() => service.status(), /TEAM_SEAT_REVOKED/);
});

test('T2-03 denied directory writes roll back only after a verified cloud head read', async t => {
  const home = mkdtempSync(join(tmpdir(), 'team-catalog-refused-'));
  const previous = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = previous;
    rmSync(home, {recursive:true, force:true});
  });
  const issuer = 'https://auth.example';
  const team = teamStorageSpace(issuer, 'work', 'engineering');
  ensureStorageSpace(home, team);
  prepareSyncTestHome(home);
  const catalog = await openMolisWorkProjectCatalog({homeDirectory:home});
  t.after(() => catalog.close());
  const withCatalog: ConstructorParameters<typeof ProjectDeletionService>[0] = async (_, op) => op(catalog);
  const lifecycle = new ProjectDeletionService(withCatalog, {isPanelAlive:()=>false,isProjectBusy:()=>false,async releaseProject(){}});
  const lease = {userId:'alice',authOrigin:issuer,applicationId:'work',signal:new AbortController().signal,
    assertCurrent(){},accessToken:async()=>'test-bearer'};
  const service = await createPersonalSync(home,team,lease,withCatalog,()=>{},undefined,lifecycle,op=>op(catalog),()=>{});
  assert.ok(service);
  t.after(() => service.close());
  const victim = await catalog.createProject({display_name:'Shared project',actor_id:'alice'});
  const healthy = await catalog.createProject({display_name:'Another project',actor_id:'alice'});
  const projects = service.status().collections.find(row=>row.selection.collection_id==='projects')!.selection;
  const namespace = syncNamespace(projects);
  const policy = {spaceId:team.spaceId,revision:1,selections:[projects]};
  const quota = {usedBytes:0,limitBytes:1_000_000};
  const events: SyncEvent[] = [];
  const deniedBatches: number[] = [];
  const conflictChecks: SyncMutation[] = [];
  let badHead = true;
  let differentHead = false;
  let conflictPolicy: 'allowed'|'unknown'|'denied' = 'allowed';
  const current = (key:string) => events.findLast(event=>event.key===key);
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url = new URL(String(input));
    if(url.pathname==='/v1/round')return Response.json({format:1,policy,quota,readOnly:false,heads:[{namespace,revision:events.length}]});
    if(url.pathname==='/v1/quota')return Response.json(quota);
    if(url.pathname==='/v1/trash/heads')return Response.json({spaceId:team.spaceId,namespace,policyRevision:1,items:[]});
    if(url.pathname==='/v1/changes/check'){
      const body=JSON.parse(String(init?.body));
      assert.equal(body.namespace,namespace);
      assert.equal(body.policyRevision,policy.revision);
      assert.deepEqual(body.attachments,[]);
      conflictChecks.push(body.mutation);
      if(conflictPolicy==='allowed')return Response.json({allowed:true});
      if(conflictPolicy==='unknown')return Response.json({error:'SYNC_CONFLICT'},{status:409});
      return Response.json({error:'TEAM_POLICY_DENIED'},{status:403});
    }
    assert.equal(url.pathname,'/v1/changes');
    if(init?.method==='POST'){
      const body=JSON.parse(String(init.body));
      const operations:SyncMutation[]=(body.changes??[body]).map((item:{mutation:SyncMutation})=>item.mutation);
      if(operations.some(item=>item.key===victim.project_id&&item.value===null)){
        deniedBatches.push(operations.length);
        return Response.json({error:'TEAM_POLICY_DENIED'},{status:403});
      }
      const receipts=operations.map(item=>{
        assert.equal(item.base,current(item.key)?.revision??0);
        const revision=events.length+1;
        events.push({...item,revision});
        return {accepted:true,revision};
      });
      return Response.json(body.changes?{receipts}:receipts[0]);
    }
    const key=url.searchParams.get('key');
    if(key!==null){
      assert.equal(key,victim.project_id);
      const scope={spaceId:team.spaceId,namespace,key};
      const head=current(key)!;
      const value=head.value as {project:{title:string}};
      return Response.json(badHead?scope:{...scope,event:{...head,attachments:[],
        value:differentHead?{...value,project:{...value.project,title:'Mismatched content for the same revision'}}:value}});
    }
    return Response.json({events:events.slice(Number(url.searchParams.get('after'))),more:false});
  });
  await service.run();
  assert.equal(service.status().error,null);
  const bytesBefore = current(victim.project_id);
  let mayDelete = true;
  t.after(bindTeamCatalogAuthority(home, {
    assertCurrent: lease.assertCurrent,
    readStatus: async () => ({
      teamId: 'engineering', role: mayDelete ? 'ADMIN' : 'MEMBER', active: true, seatAssigned: true,
      syncEnabled: true, readOnly: false, limitBytes: quota.limitBytes, usedBytes: 0, planCode: null, creditBalance: null,
      abilities: {deleteProject: mayDelete, restoreProject: false, purgeProject: false, manageProjectPlugins: false},
    }),
  }));
  const archived = await lifecycle.changeRecycled(home,{project_id:victim.project_id,actor_id:'alice',operation_id:'stale-local-recycle',
    expected_state:catalog.recycle.inspect(victim.project_id).state,recycled:true,confirmed:true},()=>{});
  assert.equal(archived.recycled,true);
  mayDelete = false;
  catalog.renameProject(healthy.project_id,'Unrelated edit','alice','Another project');
  await service.run();
  assert.ok(service.status().error);
  assert.equal(catalog.recycle.inspect(victim.project_id).recycled,true);
  assert.deepEqual(deniedBatches,[2,1]);
  assert.equal(catalog.getProject(healthy.project_id).display_name,'Unrelated edit');
  assert.equal((current(healthy.project_id)?.value as {project:{title:string}}).project.title,'Unrelated edit');
  assert.equal(service.status().collections.find(row=>row.selection.collection_id==='projects')?.pending,1);

  badHead=false;
  await service.run();
  assert.equal(service.status().error,null);
  assert.equal(catalog.recycle.inspect(victim.project_id).recycled,false);
  assert.equal(catalog.getProject(victim.project_id).display_name,'Shared project');
  assert.equal(current(victim.project_id),bytesBefore);
  assert.equal(service.status().collections.find(row=>row.selection.collection_id==='projects')?.pending,0);
  await service.run();
  assert.deepEqual(deniedBatches,[2,1,1]);

  await t.test('a newer cloud revision first holds the local recycle as a conflict, then exact policy denial restores it', async () => {
    mayDelete = true;
    const earlier=current(victim.project_id)!;
    const original=earlier.value as {project:{title:string}};
    await lifecycle.changeRecycled(home,{project_id:victim.project_id,actor_id:'alice',operation_id:'offline-local-recycle',
      expected_state:catalog.recycle.inspect(victim.project_id).state,recycled:true,confirmed:true},()=>{});
    events.push({...earlier,value:{...original,project:{...original.project,title:'Owner renamed while offline'}},
      revision:events.length+1,base:earlier.revision,operationId:'cloud-owner-rename'});
    const count=()=>service.status().collections.find(row=>row.selection.collection_id==='projects')!;
    for(const outcome of ['allowed','unknown'] as const){
      conflictPolicy=outcome;
      await service.run();
      assert.equal(catalog.recycle.inspect(victim.project_id).recycled,true);
      assert.equal(count().decisionCount,1);
      assert.equal(count().pending,1);
    }
    mayDelete = false;
    conflictPolicy='denied';
    differentHead=true;
    await service.run();
    assert.ok(service.status().error);
    assert.equal(catalog.recycle.inspect(victim.project_id).recycled,true);
    assert.equal(count().decisionCount,1);
    assert.equal(count().pending,1);
    differentHead=false;
    await service.run();
    assert.equal(service.status().error,null);
    assert.equal(catalog.recycle.inspect(victim.project_id).recycled,false);
    assert.equal(catalog.getProject(victim.project_id).display_name,'Owner renamed while offline');
    assert.equal(count().decisionCount,0);
    assert.equal(count().pending,0);
    assert.deepEqual(deniedBatches,[2,1,1],'held operations never reach the ordinary write endpoint');
    assert.equal(conflictChecks.length,4);
    const checked=conflictChecks[0]!;
    assert.equal(checked.key,victim.project_id);
    assert.equal(checked.base,earlier.revision);
    assert.equal(checked.value,null);
    assert.deepEqual(conflictChecks,[checked,checked,checked,checked]);
  });
});
