import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION, appearanceSelectionActions } from '@molis-ai/molis-work-contracts/platform/ui';
import { PARTITION_ENABLEMENT_SYNC_KIND } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, publishingActions } from '@molis-ai/molis-work-contracts/services/placement';
import { artifactSyncSelection, molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host/testing';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from '@molis-ai/molis-work-plugin-pages';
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
type Wire = ReturnType<Awaited<ReturnType<typeof syncOwnerPair>>['sent']>;

function assertNothingOfThisMachine(wire: Wire, token: string, paths: readonly string[]) {
  for (const request of wire) {
    const outbound = `${request.url}\n${request.body}`;
    assert.ok(!outbound.includes(token), `${request.url}: the access token stays in the header`);
    for (const path of paths) assert.ok(!outbound.includes(path), `${request.url}: ${path} stays on this machine`);
  }
}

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
  assertNothingOfThisMachine(wire, token, [source.home, source.project(0).database_path, source.project(1).database_path, tmpdir()]);
});

// What publishing adds to a round (batch 111): the personal space's record of where a version went, the project's reference, and the fixed
// version with its bytes as an attachment.
test('G5 S-sync-outbound-no-secrets a published version, its record and its reference carry no access token or path of this machine', { timeout: 90_000 }, async t => {
  const token = `canary-token-${process.pid}-${Date.now()}`;
  const { source, sent } = await syncOwnerPair(t, [PAGES_PLUGIN_ID], 1, { accessToken: async () => token });
  const personal = await source.withCatalog({ homeDirectory: source.home }, async catalog => {
    const space = await catalog.ensurePersonalSpace();
    await catalog.addProjectPlugin({ project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: PAGES_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
    return molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
  });
  await source.openProjects();
  const me = await source.host.localPersonContext(personal);
  const permissions = [...new Set([...me.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, ...PAGES_ACTION_PERMISSIONS])];
  const { document } = await bindActionClient(source.host.actionClient(personal), () => ({ ...me, project_id: PERSONAL_SPACE_PROJECT_ID, permissions }))
    .invoke(pagesActions.create, { title: 'Plan', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Published words' }] }] } });
  const { publication, targets } = await bindActionClient(source.host.homeActionClient(), () => ({ ...me, project_id: null, permissions }))
    .invoke(publishingActions.publish, { subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, to_partition_ids: [source.project().project_id] });
  assert.deepEqual(targets.map(target => target.error_code), [null]);
  await source.sync.save({ ...source.sync.policy(), selections: [artifactSyncSelection] });
  await source.sync.run(); assert.equal(source.sync.status().error, null);

  const wire = sent(), uploaded = wire.map(request => request.body).join('\n');
  for (const carried of [publication.version.asset_uuid, targets[0]!.reference_id!, 'Published words']) {
    assert.ok(uploaded.includes(carried), `the round uploaded ${carried}`);
  }
  // The personal space's record of where the version went is in the round under its own key, beside the project's reference.
  const keys = wire.filter(request => new URL(request.url).pathname === '/v1/changes' && request.body).flatMap(request => {
    const body = JSON.parse(request.body) as { mutation?: { key: string }; changes?: { mutation: { key: string } }[] };
    return (body.changes ?? [body]).map(change => JSON.parse(change.mutation!.key) as string[]);
  });
  assert.ok(keys.some(([partition, journal, role, id]) => partition === PERSONAL_SPACE_PROJECT_ID && journal === 'publishing' && role === 'target'
    && id!.startsWith(`${source.project().project_id} `)), 'the round uploaded the personal space\'s publish record');
  assert.ok(wire.some(request => request.headers.includes(token)), 'the token is live: it signs the requests');
  assertNothingOfThisMachine(wire, token, [source.home, personal.storage_key, source.project().database_path, tmpdir()]);
});
