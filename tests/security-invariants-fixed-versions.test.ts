import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { artifactSyncSelection, existingPartitionPluginHost, molisWorkHostProjectReference, openAssetBlob, openPartitionPluginDatabase, partitionPluginScope,
  pluginInstallRecords, pluginSyncDatabaseDeclaration } from '@molis-ai/molis-work-app-local-host';
import { carryKeptVersions } from '../apps/local-host/dist/placement-actions.js';
import { pluginFixedVersionsFor } from '../apps/local-host/dist/plugin-fixed-versions.js';
import { capability } from '@molis-ai/molis-work-contracts/platform/permissions';
import type { PluginFixedVersion } from '@molis-ai/molis-work-contracts/platform/plugin-fixed-versions';
import { artifactsActions } from '@molis-ai/molis-work-module-artifacts';
import { runInPluginAction } from '@molis-ai/molis-work-plugin-runtime';
import { pagesActions, pagesManifest, PAGES_PLUGIN_ID, PAGES_SUBJECT_KIND } from '@molis-ai/molis-work-plugin-pages';
import { ASSET_BLOBS_HOME_TABLES, FIXED_VERSIONS_SCHEMA_SQL, FIXED_VERSIONS_TABLE, fixedVersionRows, openAssetBlobStore, withHomeTransaction } from '@molis-ai/molis-work-storage';
import { person } from './fixtures/home-runtime.js';
import { typedActionClient } from './fixtures/typed-actions.js';
import { openPartitionLibraryDatabase } from './fixtures/plugin-home-stores.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import { syncRefusal } from './fixtures/sync-refusal.js';

test('S-fixed-versions FXV-01 a plugin cannot claim the fixed-version collection, track its rows or declare the table as business data', () => {
  const database = pagesManifest.databases!.partition!, documents = pagesManifest.sync!.collections[0]!;
  const compile = (collection: typeof documents) => pluginSyncDatabaseDeclaration({
    ...pagesManifest, sync: { protocol_version: 1, collections: [collection] },
  }, database);
  assert.throws(() => compile({ ...documents, id: '@fixed_versions' }), { code: 'actions.forbidden' });
  assert.throws(() => compile({ ...documents, tracking: [{ table: FIXED_VERSIONS_TABLE, key: [{ column: 'version_uuid' }] }] }),
    syncRefusal('sync.tracking_outside_plugin'));
  const forged = { ...database, schema: database.schema + FIXED_VERSIONS_SCHEMA_SQL };
  assert.throws(() => pluginSyncDatabaseDeclaration({ ...pagesManifest, databases: { partition: forged } }, forged),
    { code: 'actions.forbidden' });
});

const selection = { plugin_uuid: PAGES_PLUGIN_ID, collection_id: '@fixed_versions' };
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Device = Awaited<ReturnType<typeof syncOwnerPair>>['source'];
const file = (device: Device, id: string) => join(device.home, 'blobs', id.slice(0, 2), id);

function versions(device: Device, project = 0) {
  const db = openPartitionLibraryDatabase(device.home, device.project(project).project_id, PAGES_PLUGIN_ID);
  try { return fixedVersionRows(db).list(PAGES_SUBJECT_KIND, 'page-1'); }
  finally { db.close(); }
}

// Use the production library boundary and Host services in an isolated Pages action without starting the document adapter.
async function inPages<T>(device: Device, run: (library: ReturnType<typeof openPartitionPluginDatabase>,
  fixed: NonNullable<ReturnType<typeof pluginFixedVersionsFor>>) => Promise<T>) {
  const { home } = device, partitionId = device.project().project_id;
  const record = pluginInstallRecords(existingPartitionPluginHost(home)!.installDb()).get(PAGES_PLUGIN_ID);
  assert.ok(record);
  const scope = partitionPluginScope(home, partitionId, PAGES_PLUGIN_ID, record.install_id);
  const requireGrant = (permission: string) => assert.ok(record.grants.includes(permission), permission);
  const library = openPartitionPluginDatabase(scope, home, pagesManifest, requireGrant, record);
  try {
    const fixed = pluginFixedVersionsFor({ homeDirectory: home, partitionId, manifest: pagesManifest,
      context: { ...record, project_id: partitionId, provider_id: PAGES_PLUGIN_ID, requireGrant },
      connections: library.fixedVersions!, database: library.client, permissions: () => device.host.permissions?.service,
      assertActive() {}, record: () => ({ ...record, state: 'running' }) })!;
    const caller = { ...person(pagesActions.promote.action.permissions, partitionId), async beforeEffect() {} };
    return await runInPluginAction({ ...record, caller, definition: pagesActions.promote }, () => run(library, fixed));
  } finally { library.close(); }
}

async function pin(device: Device, title: string, text = '') {
  const type = pagesManifest.artifacts!.produces[0]!;
  return inPages(device, async (_library, fixed) => {
    const result = await fixed.fix({
      object_kind: PAGES_SUBJECT_KIND, object_id: 'page-1', title, source_revision: '1',
      artifact_type_id: type.artifact_type_id, schema_version: type.schema_version,
      content: { json: { title, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } } },
    });
    assert.equal(result.created, true);
    return result.version;
  });
}

async function devices(t: TestContext, projects = 2) {
  const pair = await syncOwnerPair(t, [PAGES_PLUGIN_ID], projects);
  const { source, target } = pair;
  await source.sync.save({ ...source.sync.policy(), selections: [artifactSyncSelection] });
  const run = async (device: Device) => {
    await device.sync.run();
    const status = device.sync.status();
    assert.equal(status.error, null);
    assert.deepEqual(status.unavailable, []);
    const collection = status.collections.find(row => row.selection.collection_id === selection.collection_id
      && row.selection.plugin_uuid === PAGES_PLUGIN_ID);
    assert.ok(collection);
    assert.deepEqual(collection.failures, []);
    assert.deepEqual(collection.conflicts, []);
    assert.equal(collection.pending, 0);
  };
  return { source, target, run, sent: pair.sent, partition: source.project().project_id };
}

test('S-fixed-versions FXV-02 a live plugin can read its version through the service but cannot read or overwrite it through SQL', async t => {
  const { source } = await devices(t);
  const version = await pin(source, 'Protected');
  await inPages(source, async ({ client }, fixed) => {
    const denied = { code: 'ERR_SQLITE_ERROR', errcode: 23 };
    assert.equal(client.get('SELECT count(*) AS total FROM pages')?.total, 0);
    assert.throws(() => client.get('SELECT * FROM molis_fixed_versions'), denied);
    assert.throws(() => client.get('SELECT * FROM molis_fixed_version_copy_receipts'), denied);
    await assert.rejects(client.transaction(async () => {}, tx =>
      tx.run('UPDATE molis_fixed_versions SET ordinal = 99 WHERE version_uuid = ?', [version.version_uuid])), denied);
    await assert.rejects(client.transaction(async () => {}, tx =>
      tx.run('DELETE FROM molis_fixed_version_copy_receipts')), denied);
    assert.deepEqual(fixed.get(version.version_uuid), version);
  });
});

test('what the library could not list is refused before anything is kept', async t => {
  const { source } = await devices(t);
  const type = pagesManifest.artifacts!.produces[0]!;
  const base = { object_kind: PAGES_SUBJECT_KIND, object_id: 'page-1', title: 'Refused', artifact_type_id: type.artifact_type_id, schema_version: type.schema_version };
  const bytes = (content: Uint8Array, media_type: string) => ({ ...base, content: { bytes: content, media_type } });
  await inPages(source, async (_library, fixed) => {
    const some = new TextEncoder().encode('text');
    for (const input of [bytes(some, 'text/plain; charset=utf-8'), bytes(some, ''), bytes(new Uint8Array(), 'text/plain'),
      { ...base, source_revision: 'r'.repeat(201), content: { json: {} } }, { ...base, object_id: ' ', content: { json: {} } }]) {
      await assert.rejects(fixed.fix(input), (error: { code?: string }) => /^artifacts\.artifact\.(input|content)_invalid$/u.test(error.code ?? ''));
    }
    assert.deepEqual(fixed.list(PAGES_SUBJECT_KIND, 'page-1'), []);
  });
  assert.equal(existsSync(join(source.home, 'blobs')), false);
});

test('a pin travels by digest, opens on the other device and rebuilds the local library by UUID', async t => {
  const { source, target, run, sent, partition } = await devices(t);
  const text = 'Large attachment. '.repeat(20000);
  const version = await pin(source, 'An offline draft', text);
  await run(source);
  const change = sent().find(row => row.url.endsWith('/v1/changes') && row.body);
  assert.ok(change);
  assert.ok(!change.body.includes(text));
  const { mutation, attachments } = JSON.parse(change.body);
  assert.equal(mutation.key, JSON.stringify([partition, version.version_uuid]));
  assert.deepEqual(attachments, [{ digest: version.sha256, size: version.size }]);
  assert.deepEqual(mutation.value.value, { owner: PAGES_PLUGIN_ID, record: version });
  await run(target);
  const store = openAssetBlobStore(target.home), record = store.record(version.version_uuid);
  assert.ok(record?.local);
  assert.deepEqual([record.owner, record.partition_id, record.object_id, record.sha256],
    [PAGES_PLUGIN_ID, partition, version.object_id, version.sha256]);
  const access = { homeDirectory: target.home, permissions: () => target.host.permissions?.service };
  const bytes = await openAssetBlob(access, person([], partition), version.version_uuid).bytes();
  assert.equal(digest(bytes), version.sha256);
  assert.deepEqual(JSON.parse(Buffer.from(bytes).toString()), { title: version.title,
    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } });
  const other = { ...person([], target.project(1).project_id), principal: { kind: 'assistant' as const } };
  assert.throws(() => openAssetBlob(access, other, version.version_uuid), { code: 'actions.forbidden' });
  const grants = await target.host.permissions!.service.listGrants(person([]), { capabilityPrefix: capability.assetRead(version.version_uuid) });
  assert.deepEqual(grants.items, []);
  const db = openPartitionLibraryDatabase(target.home, partition, PAGES_PLUGIN_ID);
  try { assert.equal(db.prepare('SELECT 1 FROM context_edges WHERE json_extract(target_json, \'$.id\') = ?').get(version.version_uuid), undefined); }
  finally { db.close(); }

  const download = await target.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const inode = statSync(file(target, version.version_uuid)).ino;
  const value = await download.content!.decode(mutation.key, mutation.value, async () => bytes);
  download.withReplica(replica => {
    replica.receive({ ...mutation, value, revision: replica.cursor() }, { retry: true });
    assert.deepEqual(replica.counts(), { pending: 0, conflicts: 0 });
    assert.equal(replica.next(), null);
  });
  assert.equal(statSync(file(target, version.version_uuid)).ino, inode, 'replay leaves the existing file in place');
  assert.deepEqual(store.record(version.version_uuid), record);
  const caller = person(['artifacts:read'], partition);
  const reference = { version_uuid: version.version_uuid };
  assert.deepEqual(versions(target), [version]);
  // A cold read must rebuild the index without a live owner or the sending device's project database.
  await target.host.closeProject(target.project().database_path);
  const client = typedActionClient(target.host.actionClient(molisWorkHostProjectReference({
    projectId: partition, databasePath: target.project().database_path,
  }), false));
  const result = await client.invoke(caller, artifactsActions.read, { reference });
  assert.equal(result.selected?.content_ref, version.version_uuid);
  const index = await client.invoke(caller, artifactsActions.browser, {});
  assert.deepEqual(index.versions.map(row => row.version_uuid), [version.version_uuid]);
});

test('offline pins converge by time then UUID, and only changed ordinals produce corrections', async t => {
  const { source, target, run, sent, partition } = await devices(t);
  const a = await pin(source, 'Fixed on A'), b = await pin(target, 'Fixed on B');
  assert.deepEqual([a.ordinal, b.ordinal], [1, 1]);
  // Give the already-uploaded pin the later clock, so receiving its row must publish a correction for that UUID.
  const earlier = '2026-11-01T10:00:00.000Z', later = '2026-11-01T11:00:00.000Z';
  const setClock = (device: Device, version: PluginFixedVersion, at: string) => {
    const db = openPartitionLibraryDatabase(device.home, partition, PAGES_PLUGIN_ID);
    try { db.prepare('UPDATE molis_fixed_versions SET fixed_at=? WHERE version_uuid=?').run(at, version.version_uuid); }
    finally { db.close(); }
    return { ...version, fixed_at: at };
  };
  const first = setClock(target, b, earlier), second = setClock(source, a, later);
  await run(source);
  await run(target);
  await run(source);
  await run(target);
  const writes = () => sent().filter(row => row.url.endsWith('/v1/changes') && row.body)
    .flatMap(row => { const data = JSON.parse(row.body); return data.changes ?? [data]; });
  const expected = [{ ...second, ordinal: 2 }, first];
  for (const side of [source, target]) assert.deepEqual(versions(side), expected);
  const corrections = writes().filter(row => row.mutation.key === JSON.stringify([partition, a.version_uuid]));
  assert.equal(corrections[0].mutation.value.value.record.ordinal, 1);
  assert.ok(corrections.length > 1);
  for (const correction of corrections.slice(1)) assert.deepEqual(correction.mutation.value.value.record, expected[0]);
  for (const row of corrections) assert.deepEqual(row.attachments, [{ digest: a.sha256, size: a.size }]);

  const c = await pin(source, 'Same tick A'), d = await pin(target, 'Same tick B');
  assert.deepEqual([c.ordinal, d.ordinal], [3, 3]);
  const tie = '2026-11-02T10:00:00.000Z';
  const [third, fourth] = [setClock(source, c, tie), setClock(target, d, tie)].sort((x, y) => x.version_uuid < y.version_uuid ? -1 : 1);
  await run(target);
  await run(source);
  await run(target);
  await run(source);
  for (const side of [source, target]) assert.deepEqual(versions(side), [{ ...fourth, ordinal: 4 }, third, ...expected]);
  const count = writes().length;
  await run(source);
  await run(target);
  assert.equal(writes().length, count, 'settled replicas do not echo renumbering');
});

test('S-fixed-versions FXV-05 a withdrawal is retained with its bytes and a stale correction cannot reopen it', async t => {
  const { source, target, run, partition } = await devices(t);
  const version = await pin(source, 'Withdrawn');
  await run(source);
  await run(target);
  const withdrawn_at = '2026-12-12T01:00:00.000Z';
  const db = openPartitionLibraryDatabase(source.home, partition, PAGES_PLUGIN_ID);
  try { db.prepare('UPDATE molis_fixed_versions SET withdrawn_at=? WHERE version_uuid=?').run(withdrawn_at, version.version_uuid); }
  finally { db.close(); }
  await run(source);
  await run(target);
  assert.deepEqual(versions(target), [{ ...version, withdrawn_at }]);
  assert.equal(openAssetBlobStore(target.home).record(version.version_uuid)?.sha256, version.sha256);
  const download = await target.bind(PAGES_PLUGIN_ID, selection.collection_id);
  download.withReplica(replica => {
    const base = replica.cursor();
    replica.receive({ key: JSON.stringify([partition, version.version_uuid]), operationId: 'old-copy', base, revision: base + 1,
      value: { sync_runtime: 1, spaceId: source.sync.policy().spaceId, projectId: partition, value: { owner: PAGES_PLUGIN_ID, record: version } } });
    assert.deepEqual(replica.conflicts(), []);
  });
  assert.deepEqual(versions(target), [{ ...version, withdrawn_at }]);
});

test('S-fixed-versions FXV-03 receiving refuses foreign scope, grants, references and corrupt attachments before keeping anything', async t => {
  const { source, target, partition } = await devices(t);
  const version = await pin(source, 'Restricted');
  const upload = await source.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const download = await target.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const mutation = upload.withReplica(replica => replica.next())!;
  const encoded = await upload.content!.encodeAsync!(mutation.key, mutation.value);
  assert.deepEqual(upload.content!.encode(mutation.key, mutation.value), encoded);
  const wire = encoded.value as { projectId: string; value: { owner: string; record: PluginFixedVersion } };
  const sibling = target.project(1).project_id;
  let reads = 0;
  const reject = async (value: unknown, refusal: ReturnType<typeof syncRefusal> | { code: string }) => {
    await assert.rejects(download.content!.decode(mutation.key, value, async () => { reads++; return encoded.blobs[0]!.bytes; }), refusal);
    assert.throws(() => download.withReplica(replica => replica.receive({ ...mutation, value, revision: 1 })), refusal);
  };
  await reject({ ...wire, projectId: sibling }, { code: 'actions.input_invalid' });
  await reject({ ...wire, spaceId: 'another-person' }, { code: 'actions.input_invalid' });
  await reject({ ...wire, value: { ...wire.value, owner: '00000000-0000-4000-8000-000000000001' } },
    syncRefusal('storage.replica_identity_scope_mismatch'));
  for (const patch of [{ version_uuid: randomUUID() }, { artifact_type_id: randomUUID() }]) {
    await reject({ ...wire, value: { ...wire.value, record: { ...version, ...patch } } }, syncRefusal('storage.replica_identity_scope_mismatch'));
  }
  for (const extra of [{ plugin_uuid: 'other' }, { owner: 'other' }, { partition_id: sibling },
    { grant: { capability: capability.assetRead(version.version_uuid) } }, { reference: { version_uuid: version.version_uuid } }]) {
    await reject({ ...wire, value: { ...wire.value, record: { ...version, ...extra } } }, syncRefusal('sync.asset_version_invalid'));
  }
  assert.equal(reads, 0, 'scope and record checks precede the download');
  const bad = Buffer.from(encoded.blobs[0]!.bytes);
  bad[0] = bad[0]! ^ 1;
  await assert.rejects(download.content!.decode(mutation.key, wire, async ref => {
    assert.deepEqual(ref, { digest: version.sha256, size: version.size });
    return bad;
  }), syncRefusal('sync.attachment_checksum_failed'));
  assert.equal(openAssetBlobStore(target.home).record(version.version_uuid), null);
  assert.equal(existsSync(file(target, version.version_uuid)), false);
  assert.deepEqual(versions(target), []);
  assert.equal(download.withReplica(replica => replica.cursor()), 0);
  assert.equal(wire.projectId, partition);
});

test('S-fixed-versions FXV-04 removing the plugin during download refuses the late bytes and leaves the library empty', async t => {
  const { source, target, partition } = await devices(t);
  const version = await pin(source, 'No longer shared');
  const upload = await source.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const download = await target.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const mutation = upload.withReplica(replica => replica.next())!;
  const encoded = await upload.content!.encodeAsync!(mutation.key, mutation.value);
  let reads = 0;
  await assert.rejects(download.content!.decode(mutation.key, encoded.value, async () => {
    reads++;
    await target.withCatalog({ homeDirectory: target.home }, catalog =>
      catalog.removeProjectPlugin({ project_id: partition, plugin_id: PAGES_PLUGIN_ID, actor_id: 'alice' }));
    return encoded.blobs[0]!.bytes;
  }), { code: 'actions.plugin_unavailable' });
  assert.equal(reads, 1);
  assert.equal(openAssetBlobStore(target.home).record(version.version_uuid), null);
  assert.equal(existsSync(file(target, version.version_uuid)), false);
  assert.deepEqual(versions(target), []);
});

test('fixed versions follow the one choice 成果及固定版本, with nothing of their own to choose', async t => {
  const { source, target, run } = await devices(t);
  const chosen = (device: Device) => device.sync.policy().selections.map(row => row.collection_id).sort();
  assert.deepEqual(chosen(source), ['@fixed_versions', 'publications', artifactSyncSelection.collection_id].sort(), 'where versions were published follows too');
  await run(target);
  assert.deepEqual(chosen(target), chosen(source));
  const row = source.sync.status().collections.find(item => item.selection.collection_id === selection.collection_id);
  assert.deepEqual(row && 'follows' in row ? row.follows : null, artifactSyncSelection);

  // Settings sends back only the rows it shows; a follower this device has no plugin for is kept, and not reported as missing here.
  const elsewhere = { plugin_uuid: randomUUID(), collection_id: '@fixed_versions', schema_version: 1 };
  await source.sync.save({ ...source.sync.policy(), selections: [artifactSyncSelection] });
  assert.deepEqual(chosen(source), chosen(target));
  const policy = source.sync.policy();
  await fetch('http://127.0.0.1:8788/v1/policy', { method: 'PUT', body: JSON.stringify({ ...policy, selections: [...policy.selections, elsewhere] }) });
  await run(source);
  assert.equal(source.sync.policy().selections.length, 4);
  await source.sync.save({ ...source.sync.policy(), selections: [artifactSyncSelection] });
  assert.equal(source.sync.policy().selections.length, 4);

  // One added after the choice was saved joins on the next run.
  const before = source.sync.policy();
  await fetch('http://127.0.0.1:8788/v1/policy', { method: 'PUT', body: JSON.stringify({ ...before, selections: [artifactSyncSelection] }) });
  await run(source);
  assert.deepEqual(chosen(source), chosen(target).filter((id, index, all) => all.indexOf(id) === index));

  await source.sync.save({ ...source.sync.policy(), selections: [] });
  assert.deepEqual(chosen(source), []);
});

async function moved(t: TestContext) {
  const pair = await devices(t), { source, target, run } = pair;
  const [from, to] = [0, 1].map(index => source.project(index).project_id) as [string, string];
  const version = await pin(source, 'Moves along', 'Body. '.repeat(50));
  await run(source);
  await run(target);
  assert.deepEqual(versions(target), [version]);
  carryKeptVersions(source.home, { kind: PAGES_SUBJECT_KIND, id: 'page-1' }, PAGES_PLUGIN_ID, from, to);
  assert.deepEqual([versions(source), versions(source, 1)], [[], [version]]);
  const at = () => {
    const record = openAssetBlobStore(target.home).record(version.version_uuid);
    return { from: versions(target), to: versions(target, 1), bytes: record?.local ? record.partition_id : null };
  };
  return { ...pair, from, to, version, at };
}

test('a version that moved with its object leaves the old project and arrives in the new one without a second download', async t => {
  const { source, target, run, sent, to, version, at } = await moved(t);
  const downloads = () => sent().filter(row => row.url.includes(version.sha256)).length, before = downloads();
  assert.ok(before > 0);
  await run(source);
  await run(target);
  assert.deepEqual(at(), { from: [], to: [version], bytes: to });
  assert.equal(downloads() - before, 0);
  const count = sent().filter(row => row.url.endsWith('/v1/changes') && row.body).length;
  await run(source);
  await run(target);
  assert.equal(sent().filter(row => row.url.endsWith('/v1/changes') && row.body).length, count, 'a settled move is not sent again');
});

/** What one device has ready to send for a moved version: its arrival where it is now and its departure from where it was. */
function outgoing(registration: Awaited<ReturnType<Device['bind']>>, version: PluginFixedVersion, from: string, to: string) {
  const [arrival, departure] = [to, from].map(partition => JSON.stringify([partition, version.version_uuid])) as [string, string];
  const changes = registration.withReplica(replica => { const first = replica.next()!; return [first, replica.next({ excludeKeys: [first.key] })!]; });
  assert.deepEqual(changes.map(row => row.key).sort(), [arrival, departure].sort());
  assert.equal(changes.find(row => row.key === departure)!.value, null);
  return { arrival, departure, value: changes.find(row => row.key === arrival)!.value };
}

test('S-fixed-versions FXV-06 an arrival takes no bytes from a project that still holds the version, and loses none when that project leaves it, is gone or no longer runs the plugin', async t => {
  const { source, target, from, to, version, at } = await moved(t);
  const upload = await source.bind(PAGES_PLUGIN_ID, selection.collection_id), download = await target.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const { arrival, departure, value: sent } = outgoing(upload, version, from, to);
  const encoded = await upload.content!.encodeAsync!(arrival, sent);
  const decode = (read: () => Promise<Uint8Array>) => download.content!.decode(arrival, encoded.value, read);
  const kept = () => Promise.reject(new Error('the bytes are already on this device'));
  // Before the old project hears of the move it still holds the version: the arrival waits and its bytes stay where they are.
  await assert.rejects(decode(kept), syncRefusal('sync.dependency_pending'));
  assert.deepEqual(at(), { from: [version], to: [], bytes: from });
  const revision = download.withReplica(replica => replica.cursor());
  await target.withCatalog({ homeDirectory: target.home }, catalog => catalog.removeProjectPlugin({ project_id: from, plugin_id: PAGES_PLUGIN_ID, actor_id: 'alice' }));
  // The plugin is off there now, so that project will not hear of it: nothing waits for it.
  const value = await decode(kept);
  download.withReplica(replica => {
    replica.receive({ key: arrival, value, operationId: 'arrives', base: 0, revision: revision + 1 });
    assert.deepEqual(replica.conflicts(), []);
  });
  assert.deepEqual(at(), { from: [version], to: [version], bytes: to });
  // The project it left is deleted: it takes what is counted as its own, which this no longer is.
  withHomeTransaction(target.home, ASSET_BLOBS_HOME_TABLES, db => ASSET_BLOBS_HOME_TABLES.forgetProject!.forget(db, from, target.home));
  assert.deepEqual(at().bytes, to);
  assert.ok(departure);
});

test('a project deleted while an arrival waits for it costs a download, not the version', async t => {
  const { source, target, from, to, version, at } = await moved(t);
  const upload = await source.bind(PAGES_PLUGIN_ID, selection.collection_id), download = await target.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const { arrival, value: sent } = outgoing(upload, version, from, to);
  const encoded = await upload.content!.encodeAsync!(arrival, sent);
  await assert.rejects(download.content!.decode(arrival, encoded.value, async () => assert.fail('not yet')), syncRefusal('sync.dependency_pending'));
  withHomeTransaction(target.home, ASSET_BLOBS_HOME_TABLES, db => ASSET_BLOBS_HOME_TABLES.forgetProject!.forget(db, from, target.home));
  let reads = 0;
  const value = await download.content!.decode(arrival, encoded.value, async () => { reads++; return encoded.blobs[0]!.bytes; });
  download.withReplica(replica => replica.receive({ key: arrival, value, operationId: 'arrives', base: 0, revision: replica.cursor() + 1 }));
  assert.equal(reads, 1);
  assert.deepEqual([at().to, at().bytes], [[version], to]);
});

test('an older change that arrives after the version moved away does not bring it back, and the departure is still sent', async t => {
  const { source, from, to, version } = await moved(t);
  const registration = await source.bind(PAGES_PLUGIN_ID, selection.collection_id);
  const departure = JSON.stringify([from, version.version_uuid]);
  const stale = { sync_runtime: 1, spaceId: source.sync.policy().spaceId, projectId: from, value: { owner: PAGES_PLUGIN_ID, record: { ...version, ordinal: 2 } } };
  const value = await registration.content!.decode(departure, stale, async () => assert.fail('the bytes are here'));
  registration.withReplica(replica => {
    replica.receive({ key: departure, value, operationId: 'other-device', base: 1, revision: replica.cursor() + 1 });
    assert.deepEqual(replica.conflicts(), []);
  });
  assert.deepEqual([versions(source), versions(source, 1)], [[], [version]]);
  assert.equal(openAssetBlobStore(source.home).record(version.version_uuid)?.partition_id, to);
  assert.equal(outgoing(registration, version, from, to).departure, departure);
});

test('one document moved to two projects on two devices: neither project loses a version it lists', async t => {
  const { source, target, run } = await devices(t, 3);
  const [from, left, right] = [0, 1, 2].map(index => source.project(index).project_id) as [string, string, string];
  const version = await pin(source, 'Moved twice');
  await run(source);
  await run(target);
  const object = { kind: PAGES_SUBJECT_KIND, id: 'page-1' };
  carryKeptVersions(source.home, object, PAGES_PLUGIN_ID, from, left);
  carryKeptVersions(target.home, object, PAGES_PLUGIN_ID, from, right);
  for (const device of [source, target, source, target]) await device.sync.run();
  for (const [device, project, partition] of [[source, 1, left], [target, 2, right]] as const) {
    assert.deepEqual(versions(device, project), [version]);
    assert.deepEqual(versions(device), []);
    const record = openAssetBlobStore(device.home).record(version.version_uuid);
    assert.deepEqual([record?.partition_id, record?.local], [partition, true]);
  }
});

test('versions pinned apart from the ones that follow later are numbered once both are there', async t => {
  const { source } = await devices(t);
  const [from, to] = [0, 1].map(index => source.project(index).project_id) as [string, string];
  const early = await pin(source, 'Early');
  const db = openPartitionLibraryDatabase(source.home, to, PAGES_PLUGIN_ID);
  const late = { ...early, version_uuid: randomUUID(), title: 'Late', fixed_at: new Date(Date.parse(early.fixed_at) + 1000).toISOString() };
  try { fixedVersionRows(db).insert(late); } finally { db.close(); }
  carryKeptVersions(source.home, { kind: PAGES_SUBJECT_KIND, id: 'page-1' }, PAGES_PLUGIN_ID, from, to);
  assert.deepEqual(versions(source, 1), [{ ...late, ordinal: 2 }, early]);
});
