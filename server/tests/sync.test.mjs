import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import { openWorker } from '../../scripts/bench-personal-sync/worker.mjs';

const origin = 'https://auth.example.test';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const selection = { plugin_id: 'test', publisher_id: 'publisher', publisher_signature: 'sig', collection_id: 'files', schema_version: 1 };
const namespace = JSON.stringify(Object.values(selection));
const space = user => 'space_' + hash(JSON.stringify([origin, 'work', user]));
const item = (key, value = key) => ({namespace, policyRevision: 1, mutation: {operationId: key, key, base: 0, value}, attachments: []});

async function fixture(t, options = {}, proofService) {
  const cloud = await openWorker(async (input, init) => {
    const req = new Request(input, init);
    const user = req.headers.get('Authorization')?.slice(7);
    if (new URL(req.url).pathname !== '/api/v1/users/me') return proofService(req, user);
    return Response.json({data: {user: {issuer: origin, userId: user}, session: {applicationId: 'work'}}});
  }, origin, 'work', options);
  t.after(cloud.close);
  const call = async (path, body, {user = 'alice', method = body === undefined ? 'GET' : 'POST', headers, raw} = {}) =>
    cloud.request('https://sync.example.test' + path, {method, headers: {authorization: 'Bearer ' + user, ...headers},
      body: raw ?? (body instanceof Uint8Array || body === undefined ? body : JSON.stringify(body))});
  for (const user of ['alice', 'bob']) {
    const res = await call('/v1/policy', {spaceId: space(user), revision: 0, selections: [selection]}, {user, method: 'PUT'});
    assert.equal(res.status, 200, await res.text());
  }
  return {call, calls: cloud.calls, sql: cloud.sql};
}

async function expectError(response, status, code) {
  const res = await response;
  const body = await res.json();
  assert.deepEqual([res.status, body.error], [status, code]);
}

test('indexed plans on the T1 multi-space fixture', () => {
  execFileSync(process.execPath, ['scripts/bench-personal-sync/plans.mjs', '--assert-indexed']);
});

test('ordered atomic batches, replay, rollback, isolation and UTF-8 body bounds', async t => {
  const {call} = await fixture(t);
  const write = (changes, options) => call('/v1/changes', {changes}, options);
  const first = item('first');
  const single = await (await call('/v1/changes', first)).json();
  assert.equal(single.accepted, true);
  const members = [first, ...Array.from({length: 18}, (_, i) => item('new-' + i)), first];
  const batch = await (await write(members)).json();
  assert.equal(batch.receipts.length, 20);
  assert.deepEqual(batch.receipts[0], single);
  assert.deepEqual(batch.receipts.at(-1), single);
  for (let i = 1; i < 19; i++) assert.ok(batch.receipts[i].revision > batch.receipts[i - 1].revision);
  assert.deepEqual(await (await write(members)).json(), batch);
  const bob = await (await write([first, first], {user: 'bob'})).json();
  assert.deepEqual(bob.receipts[0], bob.receipts[1]);
  assert.notEqual(bob.receipts[0].revision, single.revision);
  const quota = () => call('/v1/quota').then(res => res.json());
  const before = await quota();
  await expectError(write([item('rollback'), item('first', 'mismatch')]), 409, 'IDEMPOTENCY_CONFLICT');
  await expectError(write([item('rollback'), {...item('bad'), policyRevision: 0}]), 409, 'SYNC_CONFLICT');
  await expectError(write([item('rollback'), {...item('bad'), space: space('bob')}]), 400, 'INVALID_FIELDS');
  assert.deepEqual(await quota(), before);
  await expectError(write([]), 400, 'INVALID_CHANGE_BATCH');
  await expectError(write([...members, first]), 413, 'CHANGE_BATCH_TOO_LARGE');
  await expectError(write([first], {headers: {'x-molis-sync-after': '-1'}}), 400, 'INVALID_CURSOR');
  await expectError(write([first], {headers: {'x-molis-sync-after': '9007199254740992'}}), 400, 'INVALID_CURSOR');
  const core = JSON.stringify({changes: [item('界')]});
  const exact = core + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(core));
  assert.equal((await call('/v1/changes', {}, {raw: exact})).status, 200);
  await expectError(call('/v1/changes', {}, {raw: exact + ' '}), 413, 'ITEM_TOO_LARGE');
  await expectError(call('/v1/changes', {}, {raw: JSON.stringify(first).padEnd(530001)}), 413, 'ITEM_TOO_LARGE');
});

test('SYNC-PERF-03 a same-namespace batch returns its ordered receipts and the guarded read page from the requested cursor', async t => {
  const {call} = await fixture(t);
  const selections = [selection, {...selection, collection_id: 'other'}];
  const update = await call('/v1/policy', {spaceId: space('alice'), revision: 1, selections}, {method: 'PUT'});
  assert.equal(update.status, 200);
  const make = key => ({...item(key), policyRevision: 2});
  const members = Array.from({length: 20}, (_, i) => make(`batch-${i}`));
  const other = {...make('mixed'), namespace: JSON.stringify(Object.values(selections[1]))};
  const headers = {'x-molis-sync-after': '0'};
  await expectError(call('/v1/changes', {changes: [members[0], other]}, {headers}), 400, 'INVALID_CURSOR');
  const readPage = (after, user = 'alice') => call('/v1/changes?' + new URLSearchParams({namespace, after}), undefined, {user}).then(response => response.json());
  assert.deepEqual(await readPage('0'), {events: [], more: false});
  const request = (after, user) => call('/v1/changes', {changes: members}, {user, headers: {'x-molis-sync-after': String(after)}});
  const accepted = await request(0);
  assert.equal(accepted.status, 200);
  const result = await accepted.json();
  assert.equal(result.receipts.length, 20);
  assert.equal(result.followup.after, 0);
  assert.deepEqual(result.followup.page, await readPage('0'));
  assert.deepEqual(result.followup.page.events.map(event => event.revision), result.receipts.map(receipt => receipt.revision));
  assert.deepEqual(result.followup.quota, await (await call('/v1/quota')).json());
  assert.deepEqual(await readPage('0', 'bob'), {events: [], more: false});
  const fromFirst = result.receipts[0].revision;
  const replay = await (await request(fromFirst)).json();
  assert.deepEqual(replay.receipts, result.receipts);
  assert.equal(replay.followup.after, fromFirst);
  assert.deepEqual(replay.followup.page, await readPage(String(fromFirst)));
  assert.equal((await call('/v1/policy', {spaceId: space('alice'), revision: 2, selections: [selections[1]]}, {method: 'PUT'})).status, 200);
  assert.deepEqual(await (await request(0)).json(), {receipts: result.receipts});
});

test('signed reads reuse verified identities until expiry, isolate spaces, and batch D1 around R2', async t => {
  const pair = generateKeyPairSync('ed25519');
  const jwk = {...pair.publicKey.export({format: 'jwk'}), kid: 'test', alg: 'EdDSA', use: 'sig'};
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  let now = Date.now(), verifies = 0, issues = 0, revoked = false, withdrawAt;
  class Clock extends Date { static now() { return now; } }
  const subtle = {
    importKey: (...args) => webcrypto.subtle.importKey(...args),
    verify: (...args) => { verifies++; return webcrypto.subtle.verify(...args); },
  };
  const {call, calls} = await fixture(t, {signed: true, clock: Clock, subtle, afterObject(op, db) {
    if (op === withdrawAt) db.prepare("UPDATE sync_policy SET namespaces='[]' WHERE space=?").run(space('alice'));
  }}, (req, user) => {
    if (new URL(req.url).pathname === '/.well-known/molis-sync-jwks.json') return Response.json({keys: [jwk]});
    assert.equal(new URL(req.url).pathname, '/api/v1/auth/sync-read-proof');
    issues++;
    if (revoked) return new Response(null, {status: 401});
    const iat = Math.floor(now / 1000);
    const payload = {iss: origin, aud: 'work', sub: user, iat, exp: iat + 30, scope: 'molis-sync:read', token_sha256: hash(user)};
    const msg = encode({alg: 'EdDSA', typ: 'molis-sync-read+jwt', kid: 'test'}) + '.' + encode(payload);
    return Response.json({data: {proof: msg + '.' + sign(null, Buffer.from(msg), pair.privateKey).toString('base64url')}});
  });
  const bytes = Buffer.from('private attachment'), digest = hash(bytes);
  const path = '/v1/blobs/', query = '?' + new URLSearchParams({namespace, digest, part: 0});
  const ops = () => calls.at(-1).operations;
  async function success(path, body, options) {
    const res = await call(path, body, options);
    if (res.status !== 200) assert.fail(await res.text());
    return res;
  }
  await success('/v1/quota'); // warm schema and Alice's proof
  assert.deepEqual([verifies, issues], [1, 1]);
  // Writes reuse the isolate's cached baseline check: no per-write schema read.
  await success(path + 'reserve', {namespace, digest, size: bytes.length});
  assert.deepEqual(ops(), ['batch']);
  await success(path + 'chunk' + query, bytes, {method: 'PUT'});
  assert.deepEqual(ops(), ['batch', 'put', 'batch']);
  await success(path + 'chunk' + query, bytes, {method: 'PUT'});
  assert.deepEqual(ops(), ['batch']);
  await success(path + 'complete', {namespace, digest});
  assert.deepEqual(ops(), ['batch', 'head', 'batch']);
  await success(path + 'status' + query);
  assert.deepEqual(ops(), ['batch']);
  const res = await success(path + 'chunk' + query);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
  assert.deepEqual(ops(), ['batch', 'get', 'batch']);
  assert.deepEqual([verifies, issues], [1, 1]);
  assert.equal((await (await call('/v1/quota', undefined, {user: 'bob'})).json()).usedBytes, 0);
  for (const route of ['status', 'chunk'])
    await expectError(call(path + route + query, undefined, {user: 'bob'}), 404, 'SYNC_BLOB_MISSING');
  assert.deepEqual([verifies, issues], [2, 2]);
  withdrawAt = 'get';
  await expectError(call(path + 'chunk' + query), 403, 'COLLECTION_DISABLED');
  assert.deepEqual(ops(), ['batch', 'get', 'batch']);
  revoked = true;
  now = (Math.floor(now / 1000) + 30) * 1000;
  await expectError(call('/v1/quota'), 401, 'UNAUTHORIZED');
  assert.deepEqual([verifies, issues], [2, 3]);
});

test('trigger-maintained references, shared quota categories and account-scoped sweep', async t => {
  const {call, sql} = await fixture(t);
  const digest = hash('occupied'), ref = {digest, size: 8};
  for (const user of ['alice', 'bob']) {
    sql.prepare("INSERT INTO sync_blobs(admission_limit,space,digest,size,ready) VALUES (5368709120,?,?,8,1)").run(space(user), digest);
    const write = async m => {
      const res = await call('/v1/changes', m, {user});
      assert.equal(res.status, 200);
      return (await res.json()).revision;
    };
    const a = await write({...item('current'), attachments: [ref]});
    await write({...item('live'), attachments: [ref]});
    await write({ ...item('replace'), mutation: {operationId: 'replace', key: 'current', base: a, value: 'next'} });
    const breakdown = await (await call('/v1/quota/breakdown', undefined, {user})).json();
    assert.equal(breakdown.historyBytes, Buffer.byteLength(JSON.stringify('current')));
    assert.equal(breakdown.currentBytes, 8 + Buffer.byteLength(JSON.stringify('live')) + Buffer.byteLength(JSON.stringify('next')));
    assert.equal(sql.prepare('SELECT count(*) AS n FROM sync_event_blobs WHERE space=? AND digest=?').get(space(user), digest).n, 2);
    sql.prepare('DELETE FROM sync_events WHERE revision=?').run(a);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM sync_event_blobs WHERE revision=?').get(a).n, 0);
    const expires = sql.prepare("SELECT expires_at FROM sync_receipts WHERE space=? AND operation='current'").get(space(user)).expires_at;
    assert.ok(expires > Date.now() + 29 * 86400000);
    sql.prepare("UPDATE sync_receipts SET expires_at=0 WHERE space=? AND operation='current'").run(space(user));
    sql.prepare("INSERT INTO sync_gc_jobs(space,digest,generation,state) VALUES (?,?,'old','done')").run(space(user), digest);
  }
  const res = await call('/v1/maintenance', {});
  assert.equal(res.status, 200, await res.text());
  for (const [user, count] of [['alice', 0], ['bob', 1]]) {
    assert.equal(sql.prepare("SELECT count(*) AS n FROM sync_receipts WHERE space=? AND expires_at=0").get(space(user)).n, count);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM sync_gc_jobs WHERE space=?").get(space(user)).n, count);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM sync_receipts WHERE space=? AND expires_at IS NULL").get(space(user)).n, 2);
  }
});
