import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { PROJECTS_CONTRACT_ID } from '@molis-ai/molis-work-contracts/modules/projects';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_TEXT_KEYS, SYNC_RESPONSE_ERROR_TEXT_KEYS, syncErrorTextKey } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { parsePluginSyncDeclaration } from '@molis-ai/molis-work-plugin-sdk';
import { parseSpaceSyncPolicy, parseSyncRound, PersonalSync, syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { pagesSyncSelection } from './fixtures/personal-sync-coordinator.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import { LocalPersonalSync, serveSpaceSync } from '@molis-ai/molis-work-app-local-host/testing';
import { readWorkbenchText, runWithLocale, syncErrorKey } from '@molis-ai/molis-work-host-base';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { syncActionError, syncError as syncJournalError } from '@molis-ai/molis-work-sync-journal';
import { syncRoundResponse } from './fixtures/sync-round.js';
import { pageText } from './fixtures/page-text.js';

async function serve(t: TestContext, service: LocalPersonalSync | null, spaceId: string, local = false, expired = false, signedIn = false) {
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const locale = request.headers['accept-language'];
    assert.ok(locale === 'zh' || locale === 'en' || locale === 'ja');
    void runWithLocale(locale, () => serveSpaceSync({request, response, url, spaceId, local, expired: () => expired, signedIn: () => signedIn, service:async () => service}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

test('local sync offers the next step for this identity, expiry takes precedence and outages offer neither', async t => {
  for (const [local, expired, signedIn, action] of [
    [true, false, false, 'sign-in'], [true, false, true, 'switch-space'],
    [true, true, true, undefined], [false, true, true, undefined], [false, false, true, undefined],
  ] as const) {
    const origin = await serve(t, null, 'space', local, expired, signedIn);
    const response = await fetch(origin + '/api/sync', { headers: { 'accept-language': 'ja' } });
    assert.equal(response.status, 200);
    const status = await response.json() as { available: boolean; localAction?: string; expired?: boolean; reason: string };
    assert.equal(status.available, false);
    assert.ok(status.reason);
    assert.equal(status.localAction, action);
    assert.equal(status.expired, expired ? true : undefined);
  }
});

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
    fetch:async () => failure ? Response.json({error:failure}, {status:failure === 'SYNC_RATE_LIMITED' ? 429 : 503}) : syncRoundResponse(policy, 0),
  }, {home, check(){}, available:() => '', projectJournals:new Set()});
  t.after(() => service.close());
  await service.run();

  const origin = await serve(t, service, space.spaceId);
  const catalog = syncNamespace({plugin_uuid:PROJECTS_CONTRACT_ID, collection_id:'projects'});
  const other = syncNamespace({...selection, collection_id:'projects'});
  const row = {key:'Review  📝',revision:4,deletedAt:1,expiresAt:2};
  // A same-named plugin collection cannot turn an ordinary entry into a project or hide a cascade.
  t.mock.method(service,'trash',async()=>({items:[
    {...row,namespace:catalog,project:false}, {...row,namespace:other,project:true},
  ],permanentCleanup:true,more:false,next:null}));
  const trash = await fetch(origin+'/api/sync/trash',{headers:{'accept-language':'en'}});
  assert.equal(trash.status,200);
  assert.deepEqual(await trash.json(),{items:[
    {...row,namespace:catalog,project:true}, {...row,namespace:other,project:false},
  ],permanentCleanup:true,more:false,next:null});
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
  for (const [serverCode, reason, key] of [
    ['SYNC_READ_ONLY', 'sync.maintenance', 'workbench.sync-error.maintenance'],
    ['SYNC_INVALID_WRITE_MODE', 'sync.service_config_invalid', 'workbench.sync-error.service-config-invalid'],
    ['SYNC_INVALID_QUOTA', 'sync.service_config_invalid', 'workbench.sync-error.service-config-invalid'],
  ] as const) {
    failure = serverCode;
    await service.run();
    for (const language of ['en','zh','ja'] as const) {
      const response = await fetch(origin + '/api/sync', {headers:{'accept-language':language}});
      const status = await response.json();
      assert.deepEqual(status.problems, [{code:reason, details:{status:503, server_code:serverCode}}]);
      assert.equal(status.error, readWorkbenchText(key, language));
      assert.ok(!status.error.includes(serverCode));
    }
  }
  // An unrecognized owner error can contain private content, even in the request language.
  t.mock.method(service, 'restoreRecovery', async () => { throw new ActionError('fixture.sync_invalid', '私有插件诊断', { text_key: "" }); });
  t.mock.method(service, 'resolve', async () => {
    parsePluginSyncDeclaration({protocol_version:1, collections:[{id:'notes', title:'Notes', schema_version:1, requires:['missing']}]});
  });
  const payload = {namespace:syncNamespace(selection), key:'one', id:'one', choice:'remote', revision:1, state:'0'.repeat(64)};
  const send = (route: string, locale: string) => fetch(origin + '/api/sync/' + route, {
    method:'POST', headers:{'accept-language':locale}, body:JSON.stringify(payload),
  });
  failure = 'SYNC_RATE_LIMITED';
  await service.run();
  for (const locale of ['zh', 'en', 'ja'] as const) {
    const response = await fetch(origin + '/api/sync', {headers:{'accept-language':locale}});
    const status = await response.json();
    assert.deepEqual(status.problems, [{code:'sync.rate_limited', details:{status:429, server_code:failure}}]);
    assert.equal(status.error, readWorkbenchText('common.error.sync-rate-limited', locale));

    const restored = await send('restore-recovery', locale);
    assert.equal(restored.status, 409);
    const unknown = await restored.json();
    assert.equal(unknown.code, 'fixture.sync_invalid');
    assert.equal(unknown.error, readWorkbenchText('common.error.sync-unavailable', locale));
  }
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
  for (const language of ['zh', 'en', 'ja'] as const) {
    const words = pageText(language, 'pages')('pages.error.sync-key-scope');
    assert.ok(words.trim());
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

test('host-base, sync-journal, and sync-replication agree on the single sync text_key table', t => {
  const captureActionError = (fn: () => unknown): ActionError => {
    let caught: unknown;
    try { fn(); } catch (error) { caught = error; }
    assert.ok(caught instanceof ActionError, 'expected ActionError');
    return caught;
  };

  // Previously diverging codes across sync-replication (22 keys) now resolve to the exact workbench.sync-error.* key.
  const policyInvalid = captureActionError(() => parseSpaceSyncPolicy(null, 'space-a'));
  assert.equal(policyInvalid.details?.reason, 'sync.policy_invalid');
  assert.equal(policyInvalid.text_key, 'workbench.sync-error.policy-invalid');
  assert.equal(policyInvalid.text_key, syncErrorKey('sync.policy_invalid'));
  assert.equal(policyInvalid.text_key, syncErrorTextKey('sync.policy_invalid'));

  const roundInvalid = captureActionError(() => parseSyncRound(null, 'space-a'));
  assert.equal(roundInvalid.details?.reason, 'sync.round_invalid');
  assert.equal(roundInvalid.text_key, 'workbench.sync-error.round-invalid');
  assert.equal(roundInvalid.text_key, syncErrorKey('sync.round_invalid'));

  const quotaInvalid = captureActionError(() => parseSyncRound({
    policy: { spaceId: 'space-a', revision: 1, selections: [] },
    quota: null,
    heads: [],
  }, 'space-a'));
  assert.equal(quotaInvalid.details?.reason, 'sync.quota_response_invalid');
  assert.equal(quotaInvalid.text_key, 'workbench.sync-error.quota-response-invalid');
  assert.equal(quotaInvalid.text_key, syncErrorKey('sync.quota_response_invalid'));

  const home = mkdtempSync(join(tmpdir(), 'sync-dup-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space);
  const registration: SyncRegistration = {
    selection: pagesSyncSelection,
    title: 'Pages',
    async refresh() {},
    withReplica() { throw new Error('unused'); },
    async prepare() {},
  };
  const duplicate = captureActionError(() => new PersonalSync({
    home,
    spaceId: space.spaceId,
    endpoint: 'https://sync.example.test',
    authority: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'test' },
    registrations: [registration, registration],
  }));
  assert.equal(duplicate.details?.reason, 'sync.duplicate_collection');
  assert.equal(duplicate.text_key, 'workbench.sync-error.duplicate-collection');
  assert.equal(duplicate.text_key, syncErrorKey('sync.duplicate_collection'));

  // sync-journal `syncError` and `syncActionError` resolve from the same canonical table rather than generic common.error.* keys.
  for (const [kind, reason] of [
    ['invalid', 'sync.receipt_mismatch'],
    ['conflict', 'sync.concurrent_edits'],
    ['invalid', 'sync.policy_invalid'],
  ] as const) {
    const journalError = syncJournalError(kind, reason);
    assert.equal(journalError.text_key, syncErrorKey(reason));
    assert.equal(journalError.text_key, SYNC_ERROR_TEXT_KEYS[reason]);
  }
  for (const reason of [
    'sync.tracking_outside_plugin',
    'sync.sections_outside_plugin',
    'sync.declaration_outside_plugin',
    'sync.key_check_missing',
    'sync.reference_id_invalid',
    'sync.reference_result_invalid',
  ] as const) {
    const validationError = syncActionError('actions.input_invalid', reason);
    assert.equal(validationError.text_key, syncErrorKey(reason));
    assert.equal(validationError.text_key, SYNC_ERROR_TEXT_KEYS[reason]);
  }

  // Unknown plugin-owned reasons still fall back to the generic shared kind wording.
  assert.equal(syncJournalError('invalid', 'plugin.custom_reason').text_key, 'common.error.invalid');
  assert.equal(syncJournalError('scope', 'plugin.custom_scope').text_key, 'common.error.forbidden');

  // Collection-scoped overrides and response keys match across contracts and host-base.
  assert.equal(syncErrorKey('sync.collection_unknown', 'notes'), 'workbench.sync-error.collection-unknown-id');
  assert.equal(syncErrorKey('sync.dependency_cycle', 'notes'), 'workbench.sync-error.dependency-cycle-id');
  assert.equal(SYNC_RESPONSE_ERROR_TEXT_KEYS['account.login_required'], 'common.error.account-session-expired');
  for (const [code, textKey] of Object.entries(SYNC_RESPONSE_ERROR_TEXT_KEYS)) {
    if (code === 'account.login_required') continue;
    assert.equal(textKey, syncErrorKey(code), `response key mismatch for ${code}`);
  }
});
