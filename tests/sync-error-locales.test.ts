import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_TEXT_KEYS, SYNC_RESPONSE_ERROR_TEXT_KEYS, syncErrorTextKey } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { parsePluginSyncDeclaration } from '@molis-ai/molis-work-plugin-sdk';
import { parseSpaceSyncPolicy, parseSyncRound, PersonalSync, syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { pagesSyncSelection } from './fixtures/personal-sync-coordinator.js';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import { createPersonalCatalogRegistration, createPersonalEnablementRegistration, LocalPersonalSync, serveSpaceSync } from '@molis-ai/molis-work-app-local-host/testing';
import { runWithLocale, syncErrorKey } from '@molis-ai/molis-work-host-base';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { syncActionError, syncError as syncJournalError } from '@molis-ai/molis-work-sync-journal';
import { syncRoundResponse } from './fixtures/sync-round.js';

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
    parsePluginSyncDeclaration({protocol_version:1, collections:[{id:'notes', title:'Notes', schema_version:1, requires:['missing']}]});
  });
  const payload = {namespace:syncNamespace(selection), key:'one', id:'one', choice:'remote', revision:1, state:'0'.repeat(64)};
  const send = (route: string, locale: string) => fetch(origin + '/api/sync/' + route, {
    method:'POST', headers:{'accept-language':locale}, body:JSON.stringify(payload),
  });
  const restored = await send('restore-recovery', 'zh');
  assert.equal(restored.status, 409);
  const unknown = await restored.json();
  assert.equal(unknown.code, 'fixture.sync_invalid');
  assert.equal(unknown.error, '同步暂时不可用，本地更改已保留，请稍后重试。');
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
    ['zh', '这份同步记录不属于当前空间。'],
    ['en', 'This sync record belongs to another space.'],
    ['ja', 'この同期記録は現在のスペースに属していません。'],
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

// Merged from tests/sync-catalog-locales.test.ts: catalog refusal locales, catalog registration titles, and journal refusal words across zh/en/ja.
const catalogLocaleSpace = personalStorageSpace('https://auth.example.test', 'work', 'alice');

async function callSyncSettings(language: 'zh' | 'en' | 'ja', service: () => Promise<LocalPersonalSync>) {
  let status = 0, body = '';
  const response = { writeHead(code: number) { status = code; }, end(data: string) { body = data; } };
  await runWithLocale(language, () => serveSpaceSync({
    request: { method: 'GET' } as IncomingMessage,
    response: response as ServerResponse,
    url: new URL('http://localhost/api/sync'),
    spaceId: catalogLocaleSpace.spaceId,
    local: false,
    service,
  }));
  return { status, data: JSON.parse(body) };
}

test('the sync API presents catalog refusals in the request language', async () => {
  for (const [code, zh, en, ja] of [
    ['catalog.sync_enablement_invalid', '启用记录格式无效', 'enablement record is invalid', '有効化記録の形式'],
    ['catalog.sync_enablement_scope', '启用记录的标识无效', 'invalid ID', '記録の識別子'],
    ['catalog.sync_enablement_waiting', '等待项目列表同步', 'Waiting for the project list to sync', '一覧の同期を待っています'],
    ['catalog.sync_enablement_unavailable', '插件启用清单暂不可用', 'enabled plugin list is unavailable', 'プラグインの一覧を利用できません'],
    ['catalog.sync_catalog_unavailable', '暂时无法更新项目列表', 'project catalog is unavailable', 'プロジェクト一覧を利用できません'],
    ['catalog.sync_project_scope', '项目数据不属于当前个人空间。', 'The project data does not belong to this Personal Space.', 'プロジェクトのデータはこの個人スペースに属していません。'],
  ] as const) {
    for (const [lang, words] of [['zh', zh], ['en', en], ['ja', ja]] as const) {
      const { status, data } = await callSyncSettings(lang, async () => { throw new ActionError(code, 'private diagnostic', { text_key: '' }); });
      assert.equal(status, 409);
      assert.equal(data.code, code);
      assert.ok(data.error.includes(words), data.error);
    }
  }
});

test('the same catalog registrations are named in the language of each sync settings request', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-catalog-titles-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home, catalogLocaleSpace);
  await withMolisWorkProjectCatalog({ homeDirectory: home }, () => {});
  const registrations = [createPersonalCatalogRegistration, createPersonalEnablementRegistration].map(create =>
    create(home, catalogLocaleSpace.spaceId, 'alice', () => {}, withMolisWorkProjectCatalog));
  const service = new LocalPersonalSync(
    { home, spaceId: catalogLocaleSpace.spaceId, endpoint: 'https://sync.example.test', registrations, authority: { assertCurrent() {}, signal: new AbortController().signal, accessToken: async () => 'test' } },
    { home, check() {}, available: () => '', projectJournals: new Set() },
  );
  t.after(() => service.close());
  for (const [lang, project, plugins] of [['en', 'Project details', 'Enabled plugins by space'], ['ja', 'プロジェクト情報', '各スペースで有効なプラグイン'], ['zh', '项目信息', '各空间启用的插件']] as const) {
    const { status, data } = await callSyncSettings(lang, async () => service);
    assert.equal(status, 200);
    for (const [index, registration] of registrations.entries()) {
      const row = data.collections.find((r: { selection: { collection_id: string } }) => r.selection.collection_id === registration.selection.collection_id);
      assert.equal(row?.title, [project, plugins][index]);
    }
  }
});

test('journal refusals expose a stable code with its own words in every settings language', async () => {
  for (const [reason, zh, en, ja] of [
    ['invalid', '同步日志记录格式无效。', 'The sync journal record is invalid.', '同期履歴の記録形式が正しくありません。'],
    ['unsupported', '同步日志不支持此操作。', 'The sync journal does not support this operation.', '同期履歴はこの操作に対応していません。'],
    ['scope', '这条同步记录不属于当前位置。', 'This sync record belongs to a different location.', 'この同期記録は別の場所に属しています。'],
    ['conflict', '同步记录已变更，请重新查看后再试。', 'The sync record has changed. Review it and try again.', '同期記録が変更されました。内容を確認して再試行してください。'],
    ['dependencies', '正在等待关联记录同步。', 'Waiting for related records to sync.', '関連する記録の同期を待っています。'],
    ['busy', '同步记录正在更改，请稍后再试。', 'The sync record is being updated. Try again shortly.', '同期記録を更新中です。しばらくしてから再試行してください。'],
    ['limit', '同步记录过大，无法处理。', 'The sync record is too large to process.', '同期記録が大きすぎるため処理できません。'],
    ['unavailable', '同步日志暂不可用。', 'The sync journal is unavailable.', '現在、同期履歴を利用できません。'],
  ] as const) {
    const refusal = syncJournalError(reason, 'sync.apply_failed');
    assert.equal(refusal.code, 'sync_journal.sync_' + reason);
    assert.equal(refusal.details?.reason, 'sync.apply_failed');
    for (const [lang, words] of [['zh', zh], ['en', en], ['ja', ja]] as const) {
      const response = await callSyncSettings(lang, async () => { throw new ActionError(refusal.code, 'private diagnostic', { text_key: '' }); });
      assert.equal(response.status, 409);
      assert.equal(response.data.error, words);
    }
  }
});
