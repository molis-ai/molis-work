import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
import { APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION, appearanceSelectionActions } from '@molis-ai/molis-work-contracts/platform/ui';
import { PARTITION_ENABLEMENT_SYNC_KIND } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { createAppearanceOwner } from '@molis-ai/molis-work-service-appearance';
import { TODO_ACTION_PERMISSIONS, todoActions, todoManifest } from '@molis-ai/molis-work-plugin-todo';
import { person } from './fixtures/home-runtime.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';

const todo = todoManifest.plugin_uuid;
const selections = todoManifest.sync!.collections.map(collection => ({ plugin_uuid: todo, collection_id: collection.id }));
// One of each platform kind rides the same round: the partition catalog, each partition's plugin choices, and a Home-level
// personal configuration document (appearance).
const platformCollections = ['projects', PARTITION_ENABLEMENT_SYNC_KIND, 'appearance'];
const noop = () => {};

// G5 is a regression test with canaries, not a runtime scan: it drives real rounds and checks what reached the wire.
// G5 (decision 88 ⑬): canaries this machine knows and the cloud must never see. What the person typed may leave as written
// (decision 91), so the scan looks only for values the system itself holds: the sign-in token and this machine's paths.
test('G5 S-sync-outbound-no-secrets a sync round never puts the access token or a path of this machine into what it sends', { timeout: 90_000 }, async t => {
  const token = `canary-token-${process.pid}-${Date.now()}`;
  // A5 keys the two projects' enablement records by Todo's manifest UUID.
  const { owner, source, sent } = await syncOwnerPair(t, [todo], 2, { accessToken: async () => token });
  const client = (index: number) => bindActionClient(source.actions(index), () => ({
    ...person(TODO_ACTION_PERMISSIONS, source.project(index).project_id), actor_id: owner,
  }));
  await client(0).invoke(todoActions.create, { title: 'First' });
  await client(1).invoke(todoActions.create, { title: 'Second' });
  const appearance = createAppearanceOwner(source.home, { locale: { defaultLocale: 'en', isSupported: (value): value is 'en' => value === 'en',
    readFailed: noop, writeFailed: noop, writeSucceeded: noop }, listenerFailed: noop });
  const dispatcher = new ActionService();
  const unregister = dispatcher.registerProvider(appearance.provider());
  t.after(() => { unregister(); appearance.close(); });
  await bindActionClient(dispatcher, () => ({ actor_id: owner, audience: 'user' as const, principal: { kind: 'human' as const, entry: 'workbench' as const },
    project_id: null, permissions: [APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION] })).invoke(appearanceSelectionActions.apply, {
    choice: { kind: 'selection', selection: { skin: { id: 'soft-workbench', revision: 1 }, font: { policy: 'pinned', scheme: { id: 'system-sans', revision: 1 } }, mono: null } } });
  const platform = platformCollections.map(id => {
    const found = source.sync.status().collections.filter(row => row.group === 'platform' && row.selection.collection_id === id);
    assert.equal(found.length, 1, `platform collection ${id}`);
    return found[0]!.selection;
  });
  await source.sync.save({ ...source.sync.policy(), selections: [...selections, ...platform] });
  await source.sync.run(); assert.equal(source.sync.status().error, null);

  const wire = sent();
  const uploads = wire.filter(request => new URL(request.url).pathname === '/v1/changes' && request.body);
  assert.ok(uploads.length > 0, 'the round uploaded changes');
  const namespaces = new Set(uploads.flatMap(request => {
    const body = JSON.parse(request.body) as { namespace?: string; changes?: { namespace: string }[] };
    return (body.changes ?? [body]).map(change => (JSON.parse(change.namespace!) as string[])[1]);
  }));
  for (const id of [...platformCollections, 'todo_items']) assert.ok(namespaces.has(id), `the round uploaded ${id}`);
  assert.ok(wire.some(request => request.headers.includes(token)), 'the token is live: it signs the requests');
  const paths = [source.home, source.project(0).database_path, source.project(1).database_path, tmpdir()];
  for (const request of wire) {
    const outbound = `${request.url}\n${request.body}`;
    assert.ok(!outbound.includes(token), `${request.url}: the access token stays in the header`);
    for (const path of paths) assert.ok(!outbound.includes(path), `${request.url}: ${path} stays on this machine`);
  }
});
