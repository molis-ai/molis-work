import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { ensureStorageSpace, personalStorageSpace, createLazyFileSecretStore } from '@molis-ai/molis-work-storage';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { prepareSyncTestHome, runtimePersonalSync } from '../../tests/fixtures/runtime-personal-sync.ts';
import { seedSessionIndex } from '../../tests/fixtures/personal-sync-platform-owners.mjs';
import { cloudFixture } from './testing.mjs';

test('A1 private data stays off the wire, D1 and R2 while a real project syncs', async t => {
  const cloud = await cloudFixture(t);
  const home = mkdtempSync(join(tmpdir(), 'sync-private-'));
  const previous = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.example.test';
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previous;
    rmSync(home, {recursive:true, force:true});
  });
  const authOrigin = 'https://auth.example.test';
  const space = personalStorageSpace(authOrigin, 'work', 'alice');
  ensureStorageSpace(home, space);
  prepareSyncTestHome(home);
  const project = await withMolisWorkProjectCatalog({homeDirectory:home}, async c => {
    const row = await c.createProject({display_name:'public-project-marker', actor_id:'alice'});
    for (const plugin_id of ['git','diff','inbox']) {
      if (!c.listProjectPlugins(row.project_id).includes(plugin_id)) await c.addProjectPlugin({project_id:row.project_id, plugin_id, actor_id:'alice'});
    }
    return row;
  });
  const secrets = createLazyFileSecretStore(home);
  const markers = ['model-key','oauth-refresh','session-body','session-index','debug-log'].map(s => 'qa-private-' + s);
  for (const [i, ref] of ['model','oauth'].entries()) {
    secrets.put(ref, markers[i]);
    assert.equal(secrets.get(ref), markers[i]);
  }
  const folder = join(home, 'external-sessions', 'sample');
  mkdirSync(folder, {recursive:true});
  writeFileSync(join(folder, 'transcript.jsonl'), JSON.stringify({text:markers[2]}));
  seedSessionIndex(home, project.project_id, markers[3], folder);
  mkdirSync(join(home,'logs'), {recursive:true});
  writeFileSync(join(home,'logs','sample.log'), markers[4]);
  const assertPrivate = value => {
    for (const marker of markers) {
      for (const spelling of [marker, Buffer.from(marker).toString('base64'), Buffer.from(marker).toString('hex')]) {
        assert.equal(value.includes(spelling), false, 'private marker in sync transport or storage');
      }
    }
  };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assertPrivate(String(url));
    assertPrivate(JSON.stringify([...new Headers(init?.headers)]));
    if (init?.body) {
      const data = Buffer.from(init.body).toString();
      assertPrivate(data);
      sent.push(data);
    }
    return cloud.transport(url, init);
  });
  const device = await runtimePersonalSync(home, space, () => {}, {accessToken:async () => 'alice', authOrigin});
  try {
    const {sync} = device;
    await sync.run();
    const selections = sync.status().collections.map(row => row.selection);
    assert.ok(selections.some(s => s.collection_id === 'projects'));
    await sync.save({...sync.policy(), selections});
    await sync.run();
    assert.equal(sync.status().error, null);
    assert.match(sent.join(''), /public-project-marker/);
    // D1 reserves _cf_METADATA for the engine and denies user SELECTs.
    const tables = await cloud.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_cf_METADATA'").all();
    const rows = [];
    for (const {name} of tables.results) {
      assert.match(name, /^[a-zA-Z0-9_]+$/);
      const result = await cloud.db.prepare('SELECT * FROM "' + name + '"').all();
      rows.push(JSON.stringify(result.results));
    }
    assert.match(rows.join(''), /public-project-marker/);
    assertPrivate(rows.join(''));
    for (const {key} of (await cloud.bucket.list()).objects) {
      assertPrivate(key);
      assertPrivate(Buffer.from(await (await cloud.bucket.get(key)).arrayBuffer()).toString());
    }
  } finally { await device.close(); }
});
