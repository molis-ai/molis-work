import assert from 'node:assert/strict';
import test from 'node:test';
import { PREINSTALLED_LIST } from '../local-host/dist/preinstalled-packages.js';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { syncOwnerPair } from '../../tests/fixtures/runtime-personal-sync.ts';
import { cloudFixture } from './testing.mjs';

// Check actual Host discovery against an independent inventory, not a second
// traversal of the same manifest. The server treats the owner body as opaque.
const platform = new Set([
  'io.molis.work.module.projects.v1/projects',
  'io.molis.work.module.projects.v1/partition-enablement',
  'system.artifacts/versions',
  'system.artifacts/process_items',
  'system.publishing/publications',
  'system.characters/records',
  'system.project-approvals/approvals',
  'system.project-guidance/guidance',
  'system.acceptance/acceptance',
  'system.appearance/appearance',
  'system.surfaces/surfaces',
  'system.home-layouts/home_layouts',
  'system.home-pieces/home_pieces',
  'system.prompt-overrides/prompt_overrides',
  'system.blueprints/blueprints',
  'system.judgment-rules/judgment_rules',
  'system.person-settings/person_settings',
  'system.assistant-identity/assistant_identity',
  'system.attention/attention',
]);
const plugins = [
  'system.shelf/copies',
  '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/project_goals',
  '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/molis_attention_entries',
  '94020ba8-1177-4976-a21a-f2ee58b702e2/documents',
  'e09bb1cc-e709-492a-a1f8-b27ed89514c8/todo_items',
  '180d8725-84a4-4575-b313-1b2bc156db5b/entries',
  '1057ecf4-58a6-4c70-9d49-8f55c16483f6/knowledge',
  '9be7b865-e8f0-45b5-9a69-56d79237ad94/saved_images',
  '1af96624-4c5a-46a1-a53e-e5e5c6fdb973/issues',
  '4bf2ba62-9fbf-4992-afb8-a439d8224336/conversation_tasks',
  '04e96c4f-993a-405f-8b01-d65d1b47ef51/capture_rules',
  '04e96c4f-993a-405f-8b01-d65d1b47ef51/source_descriptions',
  '04e96c4f-993a-405f-8b01-d65d1b47ef51/messages',
  '04e96c4f-993a-405f-8b01-d65d1b47ef51/molis_attention_entries',
  '1664eed4-14e6-4a1d-816d-0583cff24bab/ideas',
  '320281a5-951e-4d88-8059-982a0578e75e/forms',
  '2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets',
  'a1be8c16-c50b-45ea-9235-3bc9a4df9e89/presentations',
  '738c293f-f4f6-4752-9526-2580d65c2ae4/workflow_history',
  '4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions',
  'a2be2d9f-0fd8-4326-bf3a-fe0b50d0c1fe/risks',
  '1fcdcb0b-f1b8-4ae7-bed8-dc4925980bc8/briefs',
  // The fixed versions the platform keeps for each plugin that publishes results from its own partition library (batches 111-1, 111-2).
  '94020ba8-1177-4976-a21a-f2ee58b702e2/@fixed_versions',
  '04e96c4f-993a-405f-8b01-d65d1b47ef51/@fixed_versions',
  '320281a5-951e-4d88-8059-982a0578e75e/@fixed_versions',
  '2c190cf4-acdf-4090-b805-ddfbc6327da3/@fixed_versions',
  'a1be8c16-c50b-45ea-9235-3bc9a4df9e89/@fixed_versions',
  '4195638c-0ef3-4d89-9f95-e97baad5e8c8/@fixed_versions',
  '1fcdcb0b-f1b8-4ae7-bed8-dc4925980bc8/@fixed_versions',
  '1057ecf4-58a6-4c70-9d49-8f55c16483f6/@fixed_versions',
  '1664eed4-14e6-4a1d-816d-0583cff24bab/@fixed_versions',
  '180d8725-84a4-4575-b313-1b2bc156db5b/@fixed_versions',
  '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/@fixed_versions',
  '738c293f-f4f6-4752-9526-2580d65c2ae4/@fixed_versions',
  '9be7b865-e8f0-45b5-9a69-56d79237ad94/@fixed_versions',
  'a2be2d9f-0fd8-4326-bf3a-fe0b50d0c1fe/@fixed_versions',
  'e09bb1cc-e709-492a-a1f8-b27ed89514c8/@fixed_versions',
];

test('A1 / X-03 all personal Host collections support two cursors, CAS, branch recovery, trash and account isolation', async t => {
  const cloud = await cloudFixture(t, {rateLimit: 2000});
  const installed = PREINSTALLED_LIST.filter(entry => entry.manifest.sync?.collections.length)
    .map(entry => entry.manifest.plugin_uuid);
  const {source, target} = await syncOwnerPair(t, installed);
  const discover = async side => {
    await side.sync.refreshCatalog();
    assert.deepEqual(side.sync.policy().selections, []);
    return side.sync.status().collections;
  };
  const sourceRows = await discover(source), targetRows = await discover(target);
  const selections = sourceRows.map(row => row.selection);
  await t.test('both Hosts register the expected owners and collection groups', () => {
    const expected = [...platform, ...plugins].sort();
    for (const rows of [sourceRows,targetRows]) {
      const ids = rows.map(({selection}) => selection.plugin_uuid + '/' + selection.collection_id);
      assert.deepEqual(ids.sort(), expected);
      for (const {selection,group} of rows) {
        const identity = selection.plugin_uuid + '/' + selection.collection_id;
        assert.equal(group, platform.has(identity) ? 'platform' : 'plugin', identity);
      }
    }
    assert.deepEqual(targetRows.map(row=>syncNamespace(row.selection)).sort(), selections.map(syncNamespace).sort());
  });
  // An inventory failure must not suppress the independent transport reports below.
  for (const user of ['alice', 'bob']) {
    const policy = {spaceId: cloud.space(user), revision: 0, selections};
    assert.equal((await cloud.call('/v1/policy', user, policy, 'PUT')).status, 200);
  }
  for (const selection of selections) await t.test(selection.plugin_uuid + '/' + selection.collection_id, async () => {
    const namespace = syncNamespace(selection), key = 'same-key', common = {namespace, policyRevision: 1};
    const device = name => {
      let cursor = 0, serial = 0;
      const operation = () => name + '-' + selection.collection_id + '-' + (++serial);
      return {
        async pull(expected, user = 'alice') {
          const response = await cloud.call('/v1/changes?' + new URLSearchParams({namespace, after: String(cursor)}), user);
          const body = await response.json();
          assert.equal(response.status, 200, JSON.stringify(body));
          const {events} = body;
          assert.deepEqual(events.map(event => event.value), expected);
          for (const event of events) {
            assert.equal(event.key, key);
            assert.ok(event.revision > cursor);
            cursor = event.revision;
          }
        },
        async write(value, status = 200, path = '/v1/changes') {
          const mutation = {key, base: cursor, value, operationId: operation()};
          const response = await cloud.call(path, 'alice', {...common, mutation, attachments: []});
          const body = await response.json();
          assert.equal(response.status, status, JSON.stringify(body));
          return body.revision;
        },
        async restore(path, sourceRevision) {
          const response = await cloud.call('/v1/' + path + '/restore', 'alice',
            {...common, key, revision: cursor, sourceRevision, operationId: operation()});
          assert.equal(response.status, 200, await response.text());
        },
      };
    };
    const a = device('A'), b = device('B');
    const value = text => ({owner: selection.collection_id, text});
    const first = value('初稿'), back = value('B 修订'), winner = value('云端'), local = value('本机');
    await a.write('x'.repeat(512 * 1024), 413);
    await a.write(first);
    await b.pull([first]);
    await b.write(back);
    await a.pull([first, back]);
    await b.pull([back]);
    await a.write(winner);
    await b.write(local, 409);
    await b.pull([winner]);
    const branch = await b.write(local, 200, '/v1/history/archive');
    await b.restore('history', branch);
    await a.pull([winner, local]);
    await b.pull([local]);
    await b.write(null);
    await a.pull([null]);
    await a.restore('trash');
    await b.pull([null, local]);
    await device('other-account').pull([], 'bob');
  });
  const count = () => cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first();
  const before = await count();
  const disabled = {spaceId:cloud.space('alice'), revision:1, selections:[]};
  assert.equal((await cloud.call('/v1/policy', 'alice', disabled, 'PUT')).status, 200);
  for (const selection of selections) {
    const namespace = syncNamespace(selection);
    const mutation = {key:'blocked', operationId:'blocked-' + selection.collection_id, base:0, value:'disabled'};
    const reply = await cloud.call('/v1/changes', 'alice', {namespace, policyRevision:2, mutation, attachments:[]});
    // A read is rejected at selection lookup. A write races policy changes
    // inside the D1 transaction and reports the same CAS error as a stale base.
    assert.equal(reply.status, 409, selection.collection_id);
    assert.equal((await reply.json()).error, 'SYNC_CONFLICT');
    const read = await cloud.call('/v1/changes?' + new URLSearchParams({namespace, after:'0'}));
    assert.equal(read.status, 403);
    assert.equal((await read.json()).error, 'COLLECTION_DISABLED');
  }
  assert.deepEqual(await count(), before);
});
