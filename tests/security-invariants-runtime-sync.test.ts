import {ActionService} from '@molis-ai/molis-work-kernel';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { SyncContentCodec } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { PersonalSync } from '@molis-ai/molis-work-module-sync-replication';
import { personalSyncFixture } from './fixtures/personal-sync-coordinator.js';
import { syncRoundResponse } from './fixtures/sync-round.js';
import { createHash } from 'node:crypto';
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, PluginRuntime, PluginSupervisor, SqlitePluginPrivateStorage, assertContributionMatchesManifest } from '@molis-ai/molis-work-plugin-runtime';
import { bindRuntimeSyncCollection } from '@molis-ai/molis-work-module-sync-replication';
import type { PluginContribution, PluginExecutor } from '@molis-ai/molis-work-contracts/platform/plugin';
import { createPersonalNotesSample } from '../examples/personal-sync-plugin/plugin.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { MolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host';
import { declaredActivationSync, molisWorkHostProjectReference, runningPluginPlatform, personalRuntimeSyncAuthority, runtimeSyncRegistration } from '@molis-ai/molis-work-app-local-host/testing';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { PERSONAL_SPACE_PROJECT_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { capability, permissionSubjectOf } from '@molis-ai/molis-work-contracts/platform/permissions';
import { pluginSubjectKey } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { createPermissionService, memoryPermissionDatabase } from '@molis-ai/molis-work-service-permissions';
import { homeProbe } from './fixtures/home-runtime.js';
import { ISOLATED_OWNERS } from './fixtures/isolated-host.js';

async function fixture(t: import('node:test').TestContext,maintain?:()=>void,spaceId='personal:alice') {
  const db = new DatabaseSync(':memory:'); db.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL); t.after(() => db.close()); const storage = new SqlitePluginPrivateStorage(db);
  let ownerContent:SyncContentCodec|undefined;
  let account = true, starts = 0;
  const sample = createPersonalNotesSample(), manifest = sample.definition.manifest;
  const executor: PluginExecutor = {
    async start(definition, context) {
      starts++;
      const hosted = { ...context, sync: { spaceId, assertActive() { if (!account) throw new Error('ACCOUNT_REVOKED'); context.requireGrant('storage:private'); } },
        services: { storage: storage.forPlugin(context, definition.manifest), ui: { register() { throw new Error('UI_NOT_DECLARED'); }, unregister() {}, invalidate() {} } } };
      const started = await definition.start(hosted);
      const contribution = declaredActivationSync(definition, hosted, started);
      ownerContent=contribution.sync?.[0]?.content;
      return { contribution:maintain?{...contribution,sync:contribution.sync?.map(binding=>({...binding,replica:{...binding.replica,maintain}}))}:contribution };
    },
    async stop(definition, context) { await definition.stop?.(context); },
  };
  const runtime = new PluginRuntime(undefined, executor,{owners: ISOLATED_OWNERS,actions:{registry:new ActionService()}}), supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: sample.definition, grants: ['storage:private'] }]);
  assert.equal(runtime.list()[0]!.plugin_id, manifest.plugin_uuid);
  t.after(async () => { for (const installed of runtime.list()) if (installed.state === 'running') await runtime.stop(installed.install_id); });
  const authority = { authorize() { if (!account) throw new Error('ACCOUNT_REVOKED'); }, record: (id: string) => runtime.get(id) };
  const bind = () => bindRuntimeSyncCollection(supervisor, manifest.plugin_uuid, 'notes', authority);
  return { sample, manifest, runtime, supervisor, bind, ownerContent:()=>ownerContent!, starts: () => starts, revoke: () => { account = false; } };
}

test('S-136 PCSYNC-25 independent SDK owner binds current identity, sends exact attachment bytes and never echoes remote content', async t => {
  const a = await fixture(t), b = await fixture(t), binding = (await a.bind())!, target = (await b.bind())!;
  assert.equal(binding.plugin_uuid, a.manifest.plugin_uuid); assert.equal(binding.collection.id, 'notes');
  assert.equal(binding.available(), true);
  const bytes = Buffer.from([0, 255, 128, 13, 10]); a.sample.edit('note-1', { text: '完整正文', attachment: bytes.toString('base64') });
  const mutation = binding.replica.next()!, encoded = binding.content!.encode(mutation.key, mutation.value);
  assert.ok(encoded.blobs.some(blob => blob.digest === createHash('sha256').update(bytes).digest('hex')));
  const decoded = await target.content!.decode(mutation.key, encoded.value, async reference => {
    const blob = encoded.blobs.find(row => row.digest === reference.digest); assert.ok(blob); return blob.bytes;
  });
  target.replica.receive({ ...mutation, value: decoded, revision: 1 });
  assert.deepEqual(b.sample.read().notes['note-1'], { text: '完整正文', attachment: bytes.toString('base64') }); assert.equal(target.replica.next(), null);
  binding.replica.acknowledge(mutation.key, mutation.operationId, 1); assert.equal(binding.replica.next(), null);
  const count = a.starts(); a.supervisor.revoke(a.manifest.plugin_uuid);
  assert.equal(binding.available(), false);
  assert.throws(() => binding.replica.next(), { code: 'actions.forbidden' }); assert.equal(await a.bind(), null); assert.equal(a.starts(), count, 'discovery never enables a disabled installation');
  await a.supervisor.enable(a.manifest.plugin_uuid); assert.ok(await a.bind()); assert.throws(() => binding.replica.counts(), { code: 'actions.forbidden' }, 'restart does not revive an old handle');
});

test('S-136 PCSYNC-25 the independent owner can delete an own key that also names an Object prototype property',async t=>{
 const f=await fixture(t),binding=(await f.bind())!;
 assert.throws(()=>f.sample.edit('__proto__',{text:'invalid dictionary key',attachment:null}),{code:'sample_notes.invalid'});assert.deepEqual(f.sample.read(),{notes:{}});
 f.sample.edit('constructor',{text:'own note',attachment:null});const first=binding.replica.next()!;assert.equal(first.key,'constructor');
 binding.replica.acknowledge(first.key,first.operationId,1);f.sample.edit('constructor',null);
 const deletion=binding.replica.next()!;assert.equal(deletion.key,'constructor');assert.equal(deletion.value,null);
 binding.replica.acknowledge(deletion.key,deletion.operationId,2);assert.equal(binding.replica.counts().pending,0);
});

test('S-136 PCSYNC-25 upgrade and retained-data reinstall cannot revive a previous activation binding', async t => {
  const f = await fixture(t), old = (await f.bind())!, install = f.runtime.list()[0]!;
  f.sample.edit('keep', { text: 'saved before upgrade', attachment: null });
  const next = createPersonalNotesSample(), definition = { ...next.definition, manifest: { ...next.definition.manifest, name: '个人同步笔记样例（替换内容）' } };
  const upgraded = await f.supervisor.upgrade(f.manifest.plugin_uuid, definition); assert.equal(upgraded.status, 'running');
  assert.equal(old.available(), false); assert.throws(() => old.replica.next(), { code: 'actions.forbidden' });
  const current = (await f.bind())!; assert.equal(current.available(), true); assert.equal(next.read().notes.keep!.text, 'saved before upgrade');
  const installed = f.runtime.get(install.install_id); await f.runtime.uninstall(install.install_id, { retain_private_data: true });
  assert.equal(current.available(), false); assert.equal(await f.bind(), null, 'discovery does not reinstall an uninstalled plugin');
  f.runtime.install({ definition, deployment: 'local', grants: ['storage:private'] });
  await f.supervisor.restart(f.manifest.plugin_uuid);
  const replacement = (await f.bind())!; assert.ok(replacement); assert.equal(replacement.available(), true);
  assert.notEqual(f.runtime.get(install.install_id).installation_generation, installed.installation_generation);
  assert.throws(() => current.replica.receive({ key: 'keep', base: 0, revision: 1, operationId: 'late-old-instance', value: null }), { code: 'actions.forbidden' });
  assert.equal(next.read().notes.keep!.text, 'saved before upgrade');
});

test('S-136 PCSYNC-06/25 late attachment reads refuse after account cancellation and cannot create target business facts', async t => {
  const f = await fixture(t), binding = (await f.bind())!;
  f.sample.edit('note', { text: 'only source', attachment: Buffer.from('raw content').toString('base64') });
  const operation = binding.replica.next()!, encoded = binding.content!.encode(operation.key, operation.value);
  let resume!: () => void; const waiting = new Promise<void>(resolve => { resume = resolve; });
  const decode = binding.content!.decode(operation.key, encoded.value, async ref => { await waiting; return encoded.blobs.find(blob => blob.digest === ref.digest)!.bytes; });
  f.revoke(); resume(); await assert.rejects(decode, /ACCOUNT_REVOKED/);
  assert.throws(() => binding.replica.receive({ ...operation, revision: 1 }), /ACCOUNT_REVOKED/);
});

test('S-136 PCSYNC-25 undeclared, duplicate and malformed sync implementations fail activation validation', async t => {
  const f = await fixture(t), binding = (await f.bind())!, actions=f.manifest.actions!.map(definition=>({...definition,handle(){throw new Error('UNUSED_ACTION');}})), delivered = { collection_id: 'notes', replica: binding.replica };
  for (const sync of [[{ ...delivered, collection_id: 'foreign' }], [delivered, delivered], [{ collection_id: 'notes', replica: {} }]]) {
    assert.throws(() => assertContributionMatchesManifest(f.manifest, { actions, sync } as PluginContribution), { code: 'plugin.contribution_unredeemed' });
  }
  assert.doesNotThrow(() => assertContributionMatchesManifest(f.manifest, { actions }), 'unimplemented declaration remains explicitly unavailable');
  assert.equal(await bindRuntimeSyncCollection(f.supervisor, f.manifest.plugin_uuid, 'undeclared', { authorize() {}, record: id => f.runtime.get(id) }), null);
});

// Batch 109-3: no Home runtime runs an ordinary plugin, and the personal space is the partition `personal`; the probe runs there, as every
// plugin does in each partition it is in, and the Host gives its instance the personal Home's sync ownership there and nothing on a local Home.
test('S-136 PCSYNC-01/25 real Host injects only immutable personal Home ownership, and revokes old sync context on stop', async () => {
  for (const kind of ['local', 'personal'] as const) {
    const home = mkdtempSync(join(tmpdir(), 'runtime-sync-scope-')), probe = homeProbe('sync-' + kind, '1.0.0', 'project');
    const space = kind === 'personal' ? personalStorageSpace('https://auth.example.test', 'work', 'alice') : undefined;
    ensureStorageSpace(home, space);
    const definition = { ...probe.definition, manifest: { ...probe.definition.manifest, sync: { protocol_version: 1 as const,
      collections: [{ id: 'notes', title: '笔记', schema_version: 1, requires: [] }] } } };
    const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [definition] } });
    try {
      const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
      const personal = await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
      const reference = molisWorkHostProjectReference({ databasePath: personal.database_path, projectId: personal.project_id });
      const platform = await host.withProject(reference, runtime => runningPluginPlatform(runtime.store, personal.project_id, definition.manifest.plugin_uuid), { activatePlugins: true });
      const context = probe.contexts.at(-1)!;
      assert.ok(platform); assert.ok(context);
      if (kind === 'local') assert.equal(context.sync, undefined);
      else {
        assert.equal(context.sync!.spaceId, space!.spaceId); assert.ok(Object.isFrozen(context.sync)); context.sync!.assertActive();
        await platform.runtime.stop(context.install_id); assert.throws(() => context.sync!.assertActive(), { code: 'actions.forbidden' });
      }
    } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
  }
});


test('Runtime maintenance retains the same activation and account fences as replica writes',async t=>{
 let calls=0;const f=await fixture(t,()=>{calls++;}),binding=(await f.bind())!;assert.ok(binding.replica.maintain);binding.replica.maintain();assert.equal(calls,1);f.supervisor.revoke(f.manifest.plugin_uuid);assert.throws(()=>binding.replica.maintain!(),{code:'actions.forbidden'});assert.equal(calls,1);
});

for (const scenario of ['upload','policy-widened','policy-revoked','instance-stopped','account-changed','aborted'] as const) {
  test('T5 plugin upload through host and Runtime guards · '+scenario, async t => {
    const {space,homes}=personalSyncFixture(t);
    const home=homes[0]!;
    const f=await fixture(t,undefined,space.spaceId);
    const binding=await f.bind();
    assert.ok(binding);
    const lease=new AbortController();
    let user='alice';
    const authorize=()=>{
      lease.signal.throwIfAborted();
      if(user!==space.ownerUserId)throw new Error('ACCOUNT_CHANGED');
    };
    const registration=runtimeSyncRegistration(home,space.spaceId,[{projectId:null,binding}],authorize);
    const policy={spaceId:space.spaceId,revision:1,selections:[registration.selection]};
    const guarded=personalRuntimeSyncAuthority({home,spaceId:space.spaceId,authorize,policy:()=>policy,
      withCatalog:withMolisWorkProjectCatalog,hasArtifact:()=>false,hasReference:()=>false}).bind(registration);
    const writes:string[]=[],chunks=new Map<string,Buffer>();
    let published:unknown;
    const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
      authority:{signal:lease.signal,assertCurrent:authorize,accessToken:async()=>'synthetic'},
      registrations:[guarded],async fetch(input,init){
        const url=new URL(String(input)),path=url.pathname;
        if(init?.method==='GET'){
          if(path==='/v1/round')return syncRoundResponse(policy,0);
          if(path==='/v1/quota')return Response.json({usedBytes:0,limitBytes:100000000});
          assert.equal(path,'/v1/changes');
          return Response.json({events:[],more:false});
        }
        writes.push(path);
        if(path==='/v1/blobs/chunk'){
          chunks.set(url.searchParams.get('digest')!,Buffer.from(init!.body as Uint8Array));
          return new Response(null);
        }
        const body=JSON.parse(String(init?.body));
        if(path==='/v1/blobs/reserve')return Response.json({...body,ready:false,parts:[]});
        if(path==='/v1/blobs/complete')return Response.json({});
        assert.equal(path,'/v1/changes');
        published=body.mutation.value;
        return Response.json({accepted:true,revision:1});
      }});
    t.after(()=>client.close());
    f.sample.edit('note',{text:'正文'.repeat(scenario==='upload'?1_000_000:32_000),attachment:null});
    const frozen=guarded.withReplica(r=>r.next())!;
    const legacy=guarded.content!.encode(frozen.key,frozen.value);

    // Observe the actual SDK encoder under the production wrappers. The plugin finishes its
    // projection even in the stale-result cases, so the caller must independently revalidate.
    const codec=f.ownerContent();
    assert.ok(codec.encodeAsync);
    const encode=codec.encodeAsync.bind(codec);
    let replies=0,ownerCompletions=0;
    const asyncCall=t.mock.method(codec,'encodeAsync',async(key:string,value:unknown)=>{
      const pending=encode(key,value);
      if(scenario==='upload'){
        let encoding=true;
        const serve=async()=>{
          for(let i=0;i<3;i++){
            await nextTurn();
            if(encoding && binding.available())replies++;
          }
        };
        const requests=serve();
        const result=await pending;
        encoding=false;
        await requests;
        ownerCompletions++;
        return result;
      }
      if(scenario==='policy-widened'){policy.selections=[...policy.selections,{...registration.selection,collection_id:'other-added-collection'}];policy.revision++;}
      if(scenario==='policy-revoked'){policy.selections=[];policy.revision++;}
      if(scenario==='account-changed')user='bob';
      if(scenario==='aborted')lease.abort(new Error('LEASE_ABORTED'));
      const result=await pending;
      ownerCompletions++;
      if(scenario==='instance-stopped')f.supervisor.revoke(f.manifest.plugin_uuid);
      return result;
    }, {}); // The mock overload for optional methods takes explicit options.
    await client.run();
    assert.equal(asyncCall.mock.callCount(),1,asyncCall.mock.callCount()===0?JSON.stringify(client.status().error ?? 'encoder was not reached'):undefined);
    assert.equal(ownerCompletions,1);
    if(scenario==='upload'||scenario==='policy-widened'){
      if(scenario==='upload')assert.ok(replies>=2,'separate event-loop turns must answer plugin availability during compression');
      assert.equal(client.status().error,null);
      assert.deepEqual(published,legacy.value);
      assert.ok(legacy.blobs.length>0);
      assert.deepEqual(chunks,new Map(legacy.blobs.map(blob=>[blob.digest,Buffer.from(blob.bytes)])));
      assert.equal(binding.replica.counts().pending,0);
    }else{
      assert.deepEqual(writes,[],'no blob reservation, chunk, completion or mutation may leave the host');
      assert.equal(published,undefined);
      if(scenario!=='instance-stopped')assert.equal(binding.replica.next()?.operationId,frozen.operationId);
    }
  });
}

test('P1-26 bindRuntimeSyncCollection checks live UPS for storage:private instead of static PluginInstanceRecord.grants', async t => {
  const db = new DatabaseSync(':memory:'); db.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL); t.after(() => db.close());
  const storage = new SqlitePluginPrivateStorage(db);
  const sample = createPersonalNotesSample(), manifest = sample.definition.manifest;
  const mem = memoryPermissionDatabase();
  t.after(() => mem.close());
  const permissions = createPermissionService({
    database: mem.database,
    host: { enabled: () => true, holdsPermission: () => true, pathFloor: () => undefined },
  });
  const human = { principal: { kind: 'human' as const, entry: 'workbench' as const }, project_id: PERSONAL_SPACE_PROJECT_ID };
  const servicePermits = (record: { readonly plugin_id: string; readonly grants: readonly string[] }, permission: string) => {
    if (!record.grants.includes(permission)) return false;
    const principal = { kind: 'plugin' as const, plugin_uuid: record.plugin_id };
    return permissions.check({
      scope: { kind: 'partition', partitionId: PERSONAL_SPACE_PROJECT_ID },
      subject: permissionSubjectOf(principal),
      caller: { principal, project_id: PERSONAL_SPACE_PROJECT_ID },
      capability: capability.service(permission),
      effect: 'local_write',
    }).verdict === 'allow';
  };
  const executor: PluginExecutor = {
    async start(definition, context) {
      const hosted = {
        ...context,
        sync: { spaceId: 'personal:ups-test', assertActive() { context.requireGrant('storage:private'); } },
        services: { storage: storage.forPlugin(context, definition.manifest), ui: { register() { throw new Error('UI_NOT_DECLARED'); }, unregister() {}, invalidate() {} } },
      };
      const started = await definition.start(hosted);
      return { contribution: declaredActivationSync(definition, hosted, started) };
    },
    async stop(definition, context) { await definition.stop?.(context); },
  };
  const runtime = new PluginRuntime(undefined, executor, { owners: ISOLATED_OWNERS, actions: { registry: new ActionService() }, servicePermits });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: sample.definition, grants: ['storage:private'] }]);
  t.after(async () => { for (const installed of runtime.list()) if (installed.state === 'running') await runtime.stop(installed.install_id); });

  const binding = await bindRuntimeSyncCollection(supervisor, manifest.plugin_uuid, 'notes', { authorize() {}, record: id => runtime.get(id) });
  assert.ok(binding);
  assert.equal(binding.available(), true);
  sample.edit('note-ups', { text: 'before revoke', attachment: null });
  const before = binding.replica.next();
  assert.ok(before);

  // Revoke `service:storage:private` in live UPS while the plugin remains running and static `PluginInstanceRecord.grants` still contains 'storage:private'.
  await permissions.recordGrant(human, {
    scope: { kind: 'partition', partitionId: PERSONAL_SPACE_PROJECT_ID },
    subjectKey: pluginSubjectKey(manifest.plugin_uuid),
    capability: capability.service('storage:private'),
    origin: 'explicit_grant',
    effect: 'deny',
  });
  const staticRecord = runtime.list()[0]!;
  assert.equal(staticRecord.state, 'running');
  assert.equal(staticRecord.grants.includes('storage:private'), true, 'static record.grants still carries storage:private');
  assert.equal(binding.available(), false, 'live UPS deny immediately marks sync binding unavailable');
  assert.throws(() => binding.replica.next(), { code: 'actions.forbidden' }, 'replica.next refused after live UPS deny');
  assert.throws(() => binding.replica.counts(), { code: 'actions.forbidden' }, 'replica.counts refused after live UPS deny');
  assert.throws(() => binding.content!.encode(before.key, before.value), { code: 'actions.forbidden' }, 'content.encode refused after live UPS deny');
});
