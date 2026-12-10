import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
import { TODO_ACTION_PERMISSIONS, todoActions, todoManifest } from '@molis-ai/molis-work-plugin-todo';
import { person } from './fixtures/home-runtime.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';

const todo = todoManifest.plugin_uuid;
const selections = todoManifest.sync!.collections.map(collection => ({ plugin_uuid: todo, collection_id: collection.id }));

// G5 (decision 88 ⑬): canaries this machine knows and the cloud must never see. What the person typed may leave as written
// (decision 91), so the scan looks only for values the system itself holds: the sign-in token and this machine's paths.
test('G5 S-sync-outbound-no-secrets a sync round never puts the access token or a path of this machine into what it sends', { timeout: 90_000 }, async t => {
  const token = `canary-token-${process.pid}-${Date.now()}`;
  const { owner, source, sent } = await syncOwnerPair(t, ['todo'], 2, { accessToken: async () => token });
  const client = (index: number) => bindActionClient(source.actions(index), () => ({
    ...person(TODO_ACTION_PERMISSIONS, source.project(index).project_id), actor_id: owner,
  }));
  await client(0).invoke(todoActions.create, { title: 'First' });
  await client(1).invoke(todoActions.create, { title: 'Second' });
  await source.sync.save({ ...source.sync.policy(), selections });
  await source.sync.run(); assert.equal(source.sync.status().error, null);

  const wire = sent();
  const uploads = wire.filter(request => new URL(request.url).pathname === '/v1/changes' && request.body);
  assert.ok(uploads.length > 0, 'the round uploaded changes');
  assert.ok(wire.some(request => request.headers.includes(token)), 'the token is live: it signs the requests');
  const paths = [source.home, source.project(0).database_path, source.project(1).database_path, tmpdir()];
  for (const request of wire) {
    const outbound = `${request.url}\n${request.body}`;
    assert.ok(!outbound.includes(token), `${request.url}: the access token stays in the header`);
    for (const path of paths) assert.ok(!outbound.includes(path), `${request.url}: ${path} stays on this machine`);
  }
});
