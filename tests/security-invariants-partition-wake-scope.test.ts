import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
import { discoverRuntimeSyncCollections, existingPartitionPluginHost, molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host/testing';
import { TODO_ACTION_PERMISSIONS, todoActions, todoManifest } from '@molis-ai/molis-work-plugin-todo';
import { person } from './fixtures/home-runtime.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';

const todo = todoManifest.plugin_uuid;
const selections = todoManifest.sync!.collections.map(collection => ({ plugin_uuid: todo, collection_id: collection.id }));
const reference = (project: { project_id: string; database_path: string }) => molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });

test('S-partition-wake-scope discovery and a received change reach a sleeping partition without opening it or starting its plugin', { timeout: 90_000 }, async t => {
  // A5: the project enables Todo by its manifest UUID on both devices.
  const { owner, space, source, target } = await syncOwnerPair(t, [todo], 2);
  const asleep = target.project(1), partitions = existingPartitionPluginHost(target.home)!;
  await target.host.closeProject(reference(asleep));
  await partitions.assembly.stopPlugin(todo, asleep.project_id);
  const sleeping = async (why: string) => {
    assert.equal(partitions.platform(todo, asleep.project_id), undefined, `${why}: the plugin did not start there`);
    assert.equal(await target.host.synchronization.withExistingProject(reference(asleep), () => true), null, `${why}: the partition was not opened`);
  };

  const rows = await discoverRuntimeSyncCollections(target.home, space.spaceId, target.host, target.withCatalog, () => {});
  assert.ok(rows.some(row => row.selection.plugin_uuid === todo), 'the sleeping partition still takes part');
  await sleeping('discovery');

  const client = (side: typeof source, index: number) => bindActionClient(side.actions(index), () => ({
    ...person(TODO_ACTION_PERMISSIONS, side.project(index).project_id), actor_id: owner,
  }));
  await client(source, 1).invoke(todoActions.create, { title: 'Arrives while asleep' });
  await client(source, 0).invoke(todoActions.create, { title: 'Arrives while awake' });
  await source.sync.save({ ...source.sync.policy(), selections });
  await source.sync.run(); assert.equal(source.sync.status().error, null);
  await target.sync.run(); assert.equal(target.sync.status().error, null);
  await sleeping('receiving');

  const titles = async (index: number) => (await client(target, index).invoke(todoActions.list, { view: 'all' })).items.map(item => item.title);
  assert.deepEqual(await titles(0), ['Arrives while awake']);
  assert.deepEqual(await titles(1), ['Arrives while asleep'], 'the change waited in the sleeping library, read once the person opens it');
});
