import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { MolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host';
import { bindPersonalSpaceAuthority, createPersonalSync, discoverRuntimeSyncCollections, molisWorkHostProjectReference, runningPluginPlatform } from '@molis-ai/molis-work-app-local-host/testing';
import { PERSONAL_SPACE_PROJECT_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { createPersonalNotesSample } from '../../examples/personal-sync-plugin/plugin.ts';
import { cloudFixture } from './testing.mjs';

test('PCSYNC-01/11/15/25 independent public-SDK owner is discovered by actual Host and transfers bytes via Rust/D1/R2', async t => {
  const cloud = await cloudFixture(t), root = mkdtempSync(join(tmpdir(), 'molis-runtime-cloud-'));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice'), homes = ['a', 'b', 'c'].map(name => join(root, name));
  homes.forEach(home => ensureStorageSpace(home, space));
  const check = () => {};
  const releases = homes.map(home => bindPersonalSpaceAuthority(home, space.spaceId, check));
  const samples = homes.map(() => createPersonalNotesSample()), hosts = homes.map((home, i) => new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [samples[i].definition] } }));
  const catalogs=hosts.map((host,i)=>host.ensureWebCatalog(homes[i],openMolisWorkProjectCatalog));
  const readers=hosts.map((host,i)=>host.configurePersonalPlanning(homes[i],catalogs[i].withCatalog));
  await Promise.all(catalogs.map(catalog=>catalog.warm()));
  // A test fixture runs in each partition it is opened in (batch 109-3, no Home instance): the sample is the personal space's own, started
  // when that partition opens with its plugins, as a person's personal space does.
  const personal = await Promise.all(readers.map((withCatalog, i) => withCatalog({ homeDirectory: homes[i] },
    catalog => catalog.listPartitions().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID))));
  const references = personal.map(row => molisWorkHostProjectReference({ databasePath: row.database_path, projectId: row.project_id }));
  for (const [i, host] of hosts.entries()) await host.withProject(references[i], () => {}, { activatePlugins: true });
  const previous = { origin: process.env.MOLIS_WORK_SYNC_ORIGIN, local: process.env.MOLIS_WORK_SYNC_LOCAL };
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.example.test'; delete process.env.MOLIS_WORK_SYNC_LOCAL;
  t.after(async () => {
    try { for (const host of hosts) await host.close(); }
    finally {
      for (const release of releases) release();
      rmSync(root, { recursive: true, force: true });
      for (const [key, value] of [['MOLIS_WORK_SYNC_ORIGIN', previous.origin], ['MOLIS_WORK_SYNC_LOCAL', previous.local]]) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  t.mock.method(globalThis, 'fetch', cloud.transport);
  const lease = { userId: 'alice', applicationId: 'work', authOrigin: 'https://auth.example.test', signal: new AbortController().signal, assertCurrent: check, accessToken: async () => 'alice' };
  const clients = await Promise.all(homes.map((home, i) => createPersonalSync(home, space, lease, readers[i], check,
    authorize => discoverRuntimeSyncCollections(home, space.spaceId, hosts[i], readers[i], authorize),undefined,catalogs[i].read)));
  t.after(() => clients.forEach(client => client.close()));
  assert.equal(clients[0].status().collections.some(row => row.selection.plugin_uuid === samples[0].definition.manifest.plugin_uuid), false, 'construction does not activate or approve an independent collection');
  await clients[0].run(); await clients[1].run();
  const selection = clients[0].status().collections.find(row => row.selection.plugin_uuid === samples[0].definition.manifest.plugin_uuid).selection;
  assert.deepEqual(clients[0].policy().selections, []);
  const bytes = Buffer.alloc(700_001, 173); bytes[0] = 0; bytes[1] = 255;
  samples[0].edit('portable', { text: '完整笔记'.repeat(30_000), attachment: bytes.toString('base64') });
  await clients[0].save({ ...clients[0].policy(), selections: [selection] });
  await clients[0].run(); await clients[1].run();
  clients.forEach(client => assert.equal(client.status().error, null));
  assert.deepEqual(samples[1].read(), samples[0].read()); assert.ok((await cloud.bucket.list()).objects.length > 0);
  const namespace = syncNamespace(selection), key = JSON.stringify([PERSONAL_SPACE_PROJECT_ID, 'portable']);
  const before = (await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;
  await clients[0].run(); await clients[1].run();
  assert.equal((await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n, before, 'restoration and ACK do not echo');
  samples[0].edit('portable', { text: 'source edit', attachment: null }); samples[1].edit('portable', { text: 'target unique edit', attachment: null });
  await clients[0].run(); await clients[1].run();
  const comparison = clients[1].inspectConflict(namespace, key);
  assert.deepEqual(comparison.local,{sync_runtime:1,spaceId:space.spaceId,projectId:PERSONAL_SPACE_PROJECT_ID,value:{text:'target unique edit',attachment:null}});
  assert.deepEqual(comparison.remote,{sync_runtime:1,spaceId:space.spaceId,projectId:PERSONAL_SPACE_PROJECT_ID,value:{text:'source edit',attachment:null}});
  samples[1].edit('portable', { text: 'newer unique target edit', attachment: bytes.toString('base64') });
  await assert.rejects(() => clients[1].resolve(namespace, key, 'remote', comparison.revision, comparison.state), error => (error.details?.reason ?? error.code) === 'sync.comparison_changed');
  const current = clients[1].inspectConflict(namespace, key); await clients[1].resolve(namespace, key, 'remote', current.revision, current.state);
  assert.equal(samples[1].read().notes.portable.text, 'source edit');
  const retained = clients[1].recoveries(namespace)[0]; assert.deepEqual(clients[1].inspectRecovery(namespace, retained.id).local,current.local);
  const archived=await cloud.db.prepare("SELECT revision,value FROM sync_events WHERE namespace=? AND key=? AND action='archive'").bind(namespace,key).all();assert.equal(archived.results.length,1);
  const wire=JSON.parse(archived.results[0].value);assert.equal(wire.sync_runtime,1);assert.equal(wire.spaceId,space.spaceId);assert.equal(wire.projectId,PERSONAL_SPACE_PROJECT_ID);
  assert.ok(!archived.results[0].value.includes(bytes.toString('base64')),'R2 projection does not expand raw attachment bytes in D1');
  const downloaded=await(await cloud.call('/v1/changes?namespace='+encodeURIComponent(namespace)+'&after='+current.revision,'alice')).json();assert.ok(!downloaded.events.some(event=>event.revision===archived.results[0].revision),'cloud backup is not a new normal head');
  const platform = await hosts[1].withProject(references[1], runtime => runningPluginPlatform(runtime.store, PERSONAL_SPACE_PROJECT_ID, selection.plugin_uuid));
  platform.supervisor.revoke(selection.plugin_uuid); await clients[1].run();
  assert.deepEqual(clients[1].status().unavailable, [selection]);
  samples[0].edit('portable', null); await clients[0].run(); assert.equal(clients[0].status().error, null); assert.equal(clients[0].status().collections.find(row => syncNamespace(row.selection) === namespace).pending, 0);
  await platform.supervisor.enable(selection.plugin_uuid); await clients[1].run();
  assert.equal(clients[1].status().error, null); assert.deepEqual(clients[1].status().collections.find(row => syncNamespace(row.selection) === namespace).conflicts, []);
  assert.equal(samples[1].read().notes.portable, undefined, 'explicitly re-enabled installation receives a tombstone without auto-running work');
  assert.equal((await cloud.call('/v1/changes?namespace=' + encodeURIComponent(namespace) + '&after=0', 'bob')).status, 403);
  await clients[2].run();assert.equal(clients[2].status().error,null);assert.deepEqual(clients[2].recoveries(namespace),[],'a new device has no local resolution journal');
  assert.deepEqual(samples[2].read(),{notes:{}});
  const keys=await clients[2].history.keys(namespace);assert.deepEqual(keys.items.map(row=>row.key),[key]);
  const versions=await clients[2].history.versions(namespace,key);assert.ok(versions.items.some(row=>row.revision===archived.results[0].revision&&row.retained));
  const inspected=await clients[2].history.inspect(namespace,key,archived.results[0].revision);assert.deepEqual(inspected.value,current.local);
  assert.deepEqual(samples[2].read(),{notes:{}},'read-only inspection must not prepare or write owner data');
  assert.deepEqual(Buffer.from(inspected.value.value.attachment,'base64'),bytes);
  const restored=await clients[2].history.restore(namespace,key,inspected.revision,inspected.currentRevision,'third-device-history');assert.ok(restored.revision>inspected.currentRevision);
  assert.deepEqual(samples[2].read().notes.portable,current.local.value);assert.equal(clients[2].status().error,null,'normal dynamic discovery can refresh while a manual recovery runs');
  await clients[0].run();await clients[1].run();assert.deepEqual(samples[0].read(),samples[2].read());assert.deepEqual(samples[1].read(),samples[2].read());
  await assert.rejects(()=>clients[2].history.purge(namespace,key,inspected.revision,restored.revision,false),error=>(error.details?.reason??error.code)==='sync.confirm_purge');
  // Another version became current after the preview was opened. The same request can never succeed, so the page asks the person to look
  // again instead of trying again, and the current content stays as it is.
  const reviewAgain=error=>error.details?.reason==='sync.recovery_pending_changes'&&error.details?.status===409&&error.details?.server_code==='SYNC_CONFLICT'&&error.text_key==='workbench.sync-error.recovery-pending-changes';
  await assert.rejects(()=>clients[2].history.restore(namespace,key,inspected.revision,inspected.currentRevision,'stale-third-device'),reviewAgain);
  await assert.rejects(()=>clients[2].history.purge(namespace,key,inspected.revision,inspected.currentRevision,true),reviewAgain);
  assert.equal((await clients[2].history.inspect(namespace,key,inspected.revision)).currentRevision,restored.revision,'a refused cleanup keeps the version');assert.deepEqual(samples[2].read().notes.portable,current.local.value);
  await clients[2].history.purge(namespace,key,inspected.revision,restored.revision,true);
  await assert.rejects(()=>clients[2].history.inspect(namespace,key,inspected.revision),error=>error.details?.status===404&&error.details?.server_code==='SYNC_RECOVERY_MISSING');assert.deepEqual(samples[2].read().notes.portable,current.local.value,'purging a backup never deletes the restored head');
});
