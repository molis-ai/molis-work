import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalPersonalSync, runWithLocale, serveSpaceSync } from '@molis-ai/molis-work-app-local-host';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { syncRoundResponse } from './fixtures/sync-round.js';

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

  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const locale = request.headers['accept-language'];
    assert.ok(locale === 'zh' || locale === 'en' || locale === 'ja');
    void runWithLocale(locale, () => serveSpaceSync({request, response, url, local:false, service:async () => service}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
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
      ['en', /Local originals and queued changes are safe/],
      ['zh', /本机原件和待同步内容已保留/],
      ['ja', /端末の原本と同期待ちは保持されています/],
    ] as const) {
      const response = await fetch(origin + '/api/sync', {headers:{'accept-language':language}});
      const status = await response.json();
      assert.deepEqual(status.problems, [{code:reason, details:{status:503, server_code:serverCode}}]);
      assert.match(status.error, retained);
      assert.ok(!status.error.includes(serverCode));
    }
  }
});
