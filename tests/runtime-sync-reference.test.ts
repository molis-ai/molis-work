import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { PluginRuntime, PluginSupervisor } from '@molis-ai/molis-work-plugin-runtime';
import { bindRuntimeSyncCollection } from '@molis-ai/molis-work-module-sync-replication';
import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginDefinition } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { existingPartitionPluginHost, molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host';
import { todoManifest } from '@molis-ai/molis-work-plugin-todo';
import { goalsActions } from '@molis-ai/molis-work-plugin-goals';
import { pagesActions } from '@molis-ai/molis-work-plugin-pages';
import { LINGGUANG_ACTION_PERMISSIONS, lingguangActions, lingguangManifest } from '@molis-ai/molis-work-plugin-lingguang';
import { SEARCH_READ_PERMISSION, searchActions } from '@molis-ai/molis-work-contracts/services/search';
import { person } from './fixtures/home-runtime.js';
import { approvalSelections } from './fixtures/personal-goals-sync.js';
import { pagesSyncSelection } from './fixtures/personal-sync-coordinator.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import { ownersOf } from './fixtures/isolated-host.js';

test('passive owner reference checks see current facts and lose access with the installation or account',async t=>{
 let account=true;const ids=new Set(['original']),project='project';
 const unused=()=>{throw new Error('CONTENT_NOT_REQUESTED');};
 const replica:SyncReplicaAdapter={next:unused,receive:unused,acknowledge:unused,cursor:unused,counts:unused,conflicts:unused,resolve:unused};
 const definition:PluginDefinition={manifest:{plugin_uuid:'c4971744-ce8f-4ef0-bfd8-2219f143b020',name:'References',kind:'app',publisher:{publisher_id:'example'},entrypoints:[{deployment:'local',entrypoint:'./index.js'}],permissions:[{permission:'storage:private',reason:'Own data'}],capabilities:{provides:[]},artifacts:{produces:[],consumes:[]},ui:{contributions:[]},sync:{protocol_version:1,collections:[{id:'items',title:'Items',schema_version:1,requires:[]}]}},
  async start(){return {kind:'app',sync:[{collection_id:'items',replica,hasReference(projectId,id,version){return projectId===project&&version===undefined&&ids.has(id);}}]};}};
 const runtime=new PluginRuntime(undefined,undefined,{owners:ownersOf([definition]),actions:{registry:new ActionService()}}),supervisor=new PluginSupervisor(runtime);
 await supervisor.start([{definition,grants:['storage:private']}]);
 t.after(async()=>{for(const record of runtime.list())if(record.state==='running')await runtime.stop(record.install_id);});
 const initialDigest='a'.repeat(64);let approvedDigest=initialDigest;
 const binding=await bindRuntimeSyncCollection(supervisor,definition.manifest.plugin_uuid,'items',{authorize(){if(!account)throw new Error('ACCOUNT_CHANGED');},record:id=>({...runtime.get(id),package_digest:approvedDigest})});assert.ok(binding?.hasReference,JSON.stringify(supervisor.states()));
 assert.equal(binding.hasReference(project,'original'),true);assert.equal(binding.hasReference('foreign','original'),false);
 assert.equal(binding.hasReference(project,'new'),false);ids.add('new');assert.equal(binding.hasReference(project,'new'),true,'same-round restored facts are visible without a stale snapshot');
 assert.throws(()=>binding.hasReference!(project,'original',-1), { code: "actions.input_invalid" });
 account=false;assert.throws(()=>binding.hasReference!(project,'original'),/ACCOUNT_CHANGED/);account=true;
 // UUID-03. Replacing only the entry bytes invalidates the old handle even if the Manifest and display version are unchanged.
 approvedDigest='b'.repeat(64);
 assert.equal(binding.available(),false);
 assert.throws(()=>binding.hasReference!(project,'original'),{code:'actions.forbidden'});
 approvedDigest=initialDigest;
 supervisor.revoke(definition.manifest.plugin_uuid);assert.throws(()=>binding.hasReference!(project,'original'),{code:'actions.forbidden'});
});

test('a fresh Pages replica receives documents with Goals references on its first round', { timeout: 90_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, ['goals', 'pages'].map(builtinPluginUuid));
  const client = (side: typeof source) => bindActionClient(side.actions(), () => ({
    ...person(['goals:read', 'goals:write', 'pages:read', 'pages:write'], side.project().project_id), actor_id: owner,
  }));
  const goal_id = 'first-sync-goal';
  await client(source).invoke(goalsActions.create, { goal_id, title: 'First sync goal', idempotency_key: goal_id });
  const { document } = await client(source).invoke(pagesActions.create, { goal_id, title: 'Linked page' });

  await source.sync.run();
  await source.sync.save({ ...source.sync.policy(), selections: [pagesSyncSelection, ...approvalSelections] });
  await source.sync.run();
  assert.equal(source.sync.status().error, null);
  await target.sync.run();
  assert.equal(target.sync.status().error, null);
  for (const { sync } of [source, target]) {
    for (const row of sync.status().collections.filter(row => row.selection.collection_id === pagesSyncSelection.collection_id || row.selection.collection_id === 'project_goals')) {
      assert.deepEqual(row.failures, [], row.selection.collection_id);
      assert.deepEqual(row.conflicts, [], row.selection.collection_id);
      assert.equal(row.pending, 0, row.selection.collection_id);
    }
  }

  const restored = await client(target).invoke(pagesActions.get, { id: document.id });
  assert.equal(restored.document.goal_id, goal_id);
});

test('BCDR-01 rows synced into an installation that lists into search reach the next search on the receiving Home', { timeout: 90_000 }, async t => {
  // Lingguang declares its search refresh, so search trusts a listing until told: the sync round has to tell it.
  const { owner, source, target } = await syncOwnerPair(t, ['lingguang'].map(builtinPluginUuid));
  const client = (side: typeof source) => bindActionClient(side.actions(), () => ({
    ...person([...LINGGUANG_ACTION_PERMISSIONS, SEARCH_READ_PERMISSION], side.project().project_id), actor_id: owner,
  }));
  const titles = async (query: string) => (await client(target).invoke(searchActions.query, { query, scope: 'project' })).hits.map(hit => hit.title);
  const round = async () => {
    await source.sync.run(); assert.equal(source.sync.status().error, null);
    await target.sync.run(); assert.equal(target.sync.status().error, null);
  };
  const { spark } = await client(source).invoke(lingguangActions.create, { title: 'Harbor survey', body: 'Tides and moorings' });
  await source.sync.run();
  await source.sync.save({ ...source.sync.policy(), selections: lingguangManifest.sync!.collections.map(collection => ({ plugin_uuid: lingguangManifest.plugin_uuid,
    collection_id: collection.id })) });
  await round();
  assert.deepEqual(await titles('Harbor'), ['Harbor survey']);

  await client(source).invoke(lingguangActions.update, { id: spark.id, title: 'Lighthouse survey' });
  await round();
  assert.deepEqual(await titles('Lighthouse'), ['Lighthouse survey'], 'a synced rename is found under its new title');
  assert.deepEqual(await titles('Harbor'), [], 'and no longer under its old one');

  await client(source).invoke(lingguangActions.discard, { ids: [spark.id] });
  await round();
  assert.deepEqual(await titles('Lighthouse'), [], 'a synced discard leaves search');
});

test('B2R-07 a sleeping member partition can read and retry its declared collection without starting the app', { timeout: 90_000 }, async t => {
  const { target } = await syncOwnerPair(t, [builtinPluginUuid('todo')]);
  const project = target.project(), host = existingPartitionPluginHost(target.home)!;
  await target.host.closeProject(molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path }));
  await host.assembly.stopPlugin(todoManifest.plugin_uuid, project.project_id);
  const owner = host.syncOwner(todoManifest.plugin_uuid)!;
  let passiveReads = 0;
  host.declare([{ preparePartitionSync: owner.preparePartitionSync, definition: {
    ...owner.definition, syncProjection(id, context) {
      if (context.projectId === project.project_id) passiveReads++;
      return owner.definition.syncProjection!(id, context);
    },
  } }]);
  const registration = await target.bind(todoManifest.plugin_uuid);
  registration.withReplica(replica => {
    replica.retryWaiting?.();
    assert.deepEqual(replica.recoveries?.(), []);
  });
  assert.ok(passiveReads > 0, "the closed partition used its own projection");
  assert.equal(host.platform(todoManifest.plugin_uuid, project.project_id), undefined);
});
