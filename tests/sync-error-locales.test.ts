import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { expandPluginSyncSelection } from '@molis-ai/molis-work-plugin-sdk';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { pagesSyncSelection } from './fixtures/personal-sync-coordinator.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import { LocalPersonalSync, serveSpaceSync } from '@molis-ai/molis-work-app-local-host';
import { runWithLocale } from '@molis-ai/molis-work-host-base';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { syncRoundResponse } from './fixtures/sync-round.js';

async function serve(t: TestContext, service: LocalPersonalSync, spaceId: string) {
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const locale = request.headers['accept-language'];
    assert.ok(locale === 'zh' || locale === 'en' || locale === 'ja');
    void runWithLocale(locale, () => serveSpaceSync({request, response, url, spaceId, local:false, service:async () => service}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

test('the sync Host translates a saved round and a live refusal in each request language', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-words-'));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space);
  const selection = {plugin_uuid:'b3aeb17c-7ece-4619-958f-9323bd6d1dec', collection_id:'private_collection_id'};
  const policy = {spaceId:space.spaceId, revision:1, selections:[selection]};
  let failure: string | undefined;
  const service = new LocalPersonalSync({
    home, spaceId:space.spaceId, endpoint:'https://sync.example.test', registrations:[],
    authority:{signal:new AbortController().signal, assertCurrent(){}, accessToken:async () => 'test'},
    fetch:async () => failure ? Response.json({error:failure}, {status:503}) : syncRoundResponse(policy, 0),
  }, {home, check(){}, available:() => '', projectJournals:new Set()});
  t.after(() => service.close());
  await service.run();

  const origin = await serve(t, service, space.spaceId);
  for (const [language, unavailable, disabled] of [
    ['zh', /1 个已选同步集合/, /已关闭或不存在/],
    ['en', /collections unavailable: 1/i, /disabled or missing/],
    ['ja', /コレクションが 1 件/, /無効になっているか/],
  ] as const) {
    const headers = {'accept-language':language};
    for (const path of ['/api/sync', '/api/sync?view=indicator']) {
      const response = await fetch(origin + path, {headers});
      assert.equal(response.status, 200);
      const status = await response.json();
      assert.deepEqual(status.problems, [{code:'sync.selections_unavailable', details:{count:1}}]);
      assert.match(status.error, unavailable);
      assert.doesNotMatch(status.error, /private_collection_id|sync\./);
    }
    const response = await fetch(origin + '/api/sync/conflicts?namespace=private_collection_id', {headers});
    assert.equal(response.status, 409);
    const refusal = await response.json();
    assert.equal(refusal.code, 'sync_replication.sync_scope');
    assert.equal(refusal.details.reason, 'sync.collection_disabled');
    assert.match(refusal.error, disabled);
    assert.doesNotMatch(refusal.error, /private_collection_id|sync\./);
  }
  for (const [serverCode, reason] of [
    ['SYNC_READ_ONLY', 'sync.maintenance'], ['SYNC_INVALID_WRITE_MODE', 'sync.service_config_invalid'],
  ]) {
    failure = serverCode;
    await service.run();
    for (const [language, retained] of [
      ['en', reason === 'sync.maintenance' ? /Local originals and queued changes are safe/ : /Local originals and queued changes are preserved/],
      ['zh', /本机原件和待同步内容已保留/],
      ['ja', reason === 'sync.maintenance' ? /端末の原本と同期待ちは保持されています/ : /端末の原本と同期待ちの変更は保持されています/],
    ] as const) {
      const response = await fetch(origin + '/api/sync', {headers:{'accept-language':language}});
      const status = await response.json();
      assert.deepEqual(status.problems, [{code:reason, details:{status:503, server_code:serverCode}}]);
      assert.match(status.error, retained);
      assert.ok(!status.error.includes(serverCode));
    }
  }
  // An unrecognized owner error can contain private content, even in the request language.
  t.mock.method(service, 'restoreRecovery', async () => { throw new ActionError('fixture.sync_invalid', '私有插件诊断', { text_key: "" }); });
  t.mock.method(service, 'resolve', async () => {
    expandPluginSyncSelection({protocol_version:1, collections:[{id:'notes', title:'Notes', schema_version:1, requires:[]}]}, ['missing']);
  });
  const payload = {namespace:syncNamespace(selection), key:'one', id:'one', choice:'remote', revision:1, state:'0'.repeat(64)};
  const send = (route: string, locale: string) => fetch(origin + '/api/sync/' + route, {
    method:'POST', headers:{'accept-language':locale}, body:JSON.stringify(payload),
  });
  const restored = await send('restore-recovery', 'zh');
  assert.equal(restored.status, 409);
  const unknown = await restored.json();
  assert.equal(unknown.code, 'fixture.sync_invalid');
  assert.equal(unknown.error, '同步暂时不可用，本地改动都保留着，稍后再试即可。');
  const resolved = await send('resolve', 'en');
  assert.equal(resolved.status, 409);
  const declaration = await resolved.json();
  assert.equal(declaration.details.reason, 'sync.collection_unknown');
  assert.equal(declaration.details.collection_id, 'missing');
  assert.equal(declaration.error, 'Unknown sync collection: missing.');
});

test('Pages names a refused sync item in the status, indicator and retry response in the request language', async t => {
  const request = globalThis.fetch;
  const { target, space } = await syncOwnerPair(t, [pagesSyncSelection.plugin_uuid]);
  const service = target.sync, project = target.project().project_id;
  const namespace = syncNamespace(pagesSyncSelection);
  await service.save({spaceId:space.spaceId, revision:0, selections:[pagesSyncSelection]});
  const key = JSON.stringify([project, JSON.stringify(['other-project', 'document', 'one'])]);
  // Route the event to this partition. Pages itself must reject its inner document ID.
  await fetch('http://127.0.0.1:8788/v1/changes', {method:'POST',
    body:JSON.stringify({namespace, mutation:{operationId:'foreign-page', key, base:0, value:null}})});
  await service.run();
  const origin = await serve(t, service, space.spaceId);
  const reason = 'pages.error.sync_key_scope';
  for (const [language, words] of [
    ['zh', '文档同步标识不属于这个位置'],
    ['en', 'The document’s sync ID belongs to another location.'],
    ['ja', 'この文書の同期識別子は別の場所に属しています。'],
  ] as const) {
    const headers = {'accept-language':language};
    const status = await (await request(origin + '/api/sync', {headers})).json();
    const item = status.collections.find((row: {selection: typeof pagesSyncSelection}) =>
      syncNamespace(row.selection) === namespace).failures[0];
    assert.equal(item.key, key);
    assert.equal(item.reason_code, reason);
    assert.equal(item.reason, words);
    const indicator = await (await request(origin + '/api/sync?view=indicator', {headers})).json();
    assert.ok(indicator.error.includes(words));
    const retry = await request(origin + '/api/sync/retry-item', {method:'POST', headers,
      body:JSON.stringify({namespace, key, direction:'download'})});
    assert.equal(retry.status, 409);
    const refusal = await retry.json();
    assert.equal(refusal.details.reason, reason);
    assert.equal(refusal.error, words);
  }
});
