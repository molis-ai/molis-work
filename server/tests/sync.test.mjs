import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import { openWorker } from '../../scripts/bench-personal-sync/worker.mjs';

const origin = 'https://auth.example.test';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const selection = { plugin_uuid: 'test', collection_id: 'files'};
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
  const {mutation: _missingMutation, ...incomplete} = item('bad');
  await expectError(write([item('rollback'), incomplete]), 400, 'INVALID_FIELDS');
  assert.deepEqual(await quota(), before);
  // Postel tolerant read (P1-09 / native-01): extra unknown keys (including ignored body `space`) are accepted in caller's own authenticated space.
  const tolerant = await (await write([{...item('postel-extra'), futureField: 'v2', space: space('bob')}])).json();
  assert.equal(tolerant.receipts.length, 1);
  assert.equal(tolerant.receipts[0].accepted, true);
  const bobChanges = await (await call(`/v1/changes?namespace=${encodeURIComponent(namespace)}&after=0`, undefined, {user: 'bob'})).json();
  assert.equal(bobChanges.events.some(e => e.key === 'postel-extra'), false);
  await expectError(write([]), 400, 'INVALID_CHANGE_BATCH');
  await expectError(write([...members, first]), 413, 'CHANGE_BATCH_TOO_LARGE');
  await expectError(write([first], {headers: {'x-molis-sync-after': '0'}}), 400, 'INVALID_CURSOR');
  const core = JSON.stringify({changes: [item('界')]});
  const exact = core + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(core));
  assert.equal((await call('/v1/changes', {}, {raw: exact})).status, 200);
  await expectError(call('/v1/changes', {}, {raw: exact + ' '}), 413, 'ITEM_TOO_LARGE');
  await expectError(call('/v1/changes', {}, {raw: JSON.stringify(first).padEnd(530001)}), 413, 'ITEM_TOO_LARGE');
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
    // Direct seeding bypasses the Worker, which otherwise publishes the configured capacity.
    sql.prepare('INSERT INTO sync_quota VALUES (?,100000000)').run(space(user));
    sql.prepare("INSERT INTO sync_blobs(space,digest,size,ready) VALUES (?,?,8,1)").run(space(user), digest);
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

test('BL-mr21-personal-purge-finalize: real Rust Worker exposes server_purged_at on changes/current/round and personal sync pull finalizes expired recycled projects', async t => {
  const { existsSync, mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const { ensureStorageSpace, personalStorageSpace } = await import('@molis-ai/molis-work-storage');
  const { openMolisWorkProjectCatalog } = await import('@molis-ai/molis-work-app-desktop');
  const { ProjectDeletionService, createPersonalSync, createWebCatalogAccess, projectCatalogSyncSelection } = await import('@molis-ai/molis-work-app-local-host/testing');
  const { syncNamespace } = await import('@molis-ai/molis-work-module-sync-replication');

  const cloud = await openWorker(async (input, init) => {
    const req = new Request(input, init);
    const user = req.headers.get('Authorization')?.slice(7);
    if (!['alice', 'bob'].includes(user)) return Response.json({ error: 'invalid' }, { status: 401 });
    return Response.json({ data: { user: { issuer: origin, userId: user }, session: { applicationId: 'work' } } });
  }, origin, 'work');
  t.after(cloud.close);

  const root = mkdtempSync(join(tmpdir(), 'molis-purge-finalize-worker-'));
  const previous = { origin: process.env.MOLIS_WORK_SYNC_ORIGIN, local: process.env.MOLIS_WORK_SYNC_LOCAL };
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.example.test';
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    for (const [k, v] of [['MOLIS_WORK_SYNC_ORIGIN', previous.origin], ['MOLIS_WORK_SYNC_LOCAL', previous.local]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const requestedPaths = [];
  t.mock.method(globalThis, 'fetch', (input, init) => {
    const url = new URL(String(input));
    requestedPaths.push(url.pathname + url.search);
    return cloud.request(String(input), init ?? {});
  });

  const aliceSpace = personalStorageSpace(origin, 'work', 'alice');
  const homes = ['device-a', 'device-b', 'device-c'].map(name => {
    const home = join(root, name);
    ensureStorageSpace(home, aliceSpace);
    return home;
  });
  const check = () => {};
  const lease = {
    userId: 'alice',
    applicationId: 'work',
    authOrigin: origin,
    signal: new AbortController().signal,
    assertCurrent: check,
    accessToken: async () => 'alice',
  };
  const devices = await Promise.all(homes.map(async home => {
    const access = createWebCatalogAccess(home, openMolisWorkProjectCatalog);
    await access.warm();
    const deletion = new ProjectDeletionService(access.withCatalog, {
      isPanelAlive: () => false,
      isProjectBusy: () => false,
      async releaseProject() {},
    });
    const sync = await createPersonalSync(home, aliceSpace, lease, access.withCatalog, check, undefined, deletion, access.read);
    assert.ok(sync);
    return { home, access, deletion, sync };
  }));
  t.after(async () => {
    for (const dev of devices) {
      dev.sync.close();
      await dev.access.close();
    }
  });

  const [devA, devB, devC] = devices;
  const catalogNs = syncNamespace(projectCatalogSyncSelection);

  const expiring = await devA.access.withCatalog({ homeDirectory: devA.home }, c =>
    c.createProject({ display_name: '待过期清理项目', actor_id: 'alice' }));
  const activeSibling = await devA.access.withCatalog({ homeDirectory: devA.home }, c =>
    c.createProject({ display_name: '保留中的活动项目', actor_id: 'alice' }));

  await devA.sync.save({ ...devA.sync.policy(), selections: [projectCatalogSyncSelection] });
  await devA.sync.run();
  await devB.sync.run();
  await devC.sync.run();
  for (const dev of devices) assert.equal(dev.sync.status().error, null);

  // Recycle `expiring` on Device A; sync Device A and Device B (both now hold recycled=1 and cursor >= tombstone.revision).
  // Leave Device C offline so Device C pulls the already-purged tombstone directly via GET /v1/changes?after=....
  await devA.deletion.changeRecycled(devA.home, {
    project_id: expiring.project_id,
    recycled: true,
    actor_id: 'alice',
    operation_id: 'recycle-expiring',
  }, check);
  await devA.sync.run();
  await devB.sync.run();
  assert.equal(devA.sync.status().error, null);
  assert.equal(devB.sync.status().error, null);

  // Before 30-day expiry: no purgedCount on /v1/round, no server_purged_at on /v1/changes or /v1/changes?key=.
  const roundBefore = await (await cloud.request('https://sync.example.test/v1/round', { headers: { authorization: 'Bearer alice' } })).json();
  assert.equal(roundBefore.heads[0].purgedCount, undefined);
  const currentBefore = await (await cloud.request(
    'https://sync.example.test/v1/changes?' + new URLSearchParams({ namespace: catalogNs, key: expiring.project_id }),
    { headers: { authorization: 'Bearer alice' } },
  )).json();
  assert.equal(currentBefore.event.value, null);
  assert.equal(currentBefore.event.server_purged_at, undefined);

  // Idle round before expiry makes only one /v1/round call and does NOT finalize the recycled project.
  const callsBeforeIdle = requestedPaths.length;
  await devA.sync.run();
  assert.deepEqual(requestedPaths.slice(callsBeforeIdle), ['/v1/round']);
  await devA.access.withCatalog({ homeDirectory: devA.home }, c => {
    assert.equal(c.recycle.isRecycled(expiring.project_id), true);
  });

  // Age tombstone past 30 days on server and run /v1/maintenance.
  cloud.sql.prepare('UPDATE sync_heads SET deleted_at=unixepoch()*1000-? WHERE space=? AND namespace=? AND key=?')
    .run(31 * 86400000, aliceSpace.spaceId, catalogNs, expiring.project_id);
  const maint = await cloud.request('https://sync.example.test/v1/maintenance', {
    method: 'POST',
    headers: { authorization: 'Bearer alice', 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(maint.status, 200);

  // Server now exposes purgedCount=1 on /v1/round and server_purged_at on both /v1/changes?after= and /v1/changes?key=.
  const roundAfter = await (await cloud.request('https://sync.example.test/v1/round', { headers: { authorization: 'Bearer alice' } })).json();
  assert.equal(roundAfter.heads[0].purgedCount, 1);
  const pageAfter = await (await cloud.request(
    'https://sync.example.test/v1/changes?' + new URLSearchParams({ namespace: catalogNs, after: '0' }),
    { headers: { authorization: 'Bearer alice' } },
  )).json();
  const purgedPageEvent = pageAfter.events.find(e => e.key === expiring.project_id && e.value === null);
  assert.ok(purgedPageEvent && Number.isSafeInteger(purgedPageEvent.server_purged_at) && purgedPageEvent.server_purged_at > 0);
  const currentAfter = await (await cloud.request(
    'https://sync.example.test/v1/changes?' + new URLSearchParams({ namespace: catalogNs, key: expiring.project_id }),
    { headers: { authorization: 'Bearer alice' } },
  )).json();
  assert.equal(currentAfter.event.server_purged_at, purgedPageEvent.server_purged_at);
  const activeCurrent = await (await cloud.request(
    'https://sync.example.test/v1/changes?' + new URLSearchParams({ namespace: catalogNs, key: activeSibling.project_id }),
    { headers: { authorization: 'Bearer alice' } },
  )).json();
  assert.equal(activeCurrent.event.server_purged_at, undefined);
  // Cross-account isolation on personal /v1/changes?key=.
  const bobRead = await cloud.request(
    'https://sync.example.test/v1/changes?' + new URLSearchParams({ namespace: catalogNs, key: expiring.project_id }),
    { headers: { authorization: 'Bearer bob' } },
  );
  assert.equal(bobRead.status, 403);

  // Device A (already recycled at cursor >= tombstone), Device B (already recycled), and Device C (offline before tombstone) all finalize cleanly.
  const devPaths = await Promise.all(devices.map(dev =>
    dev.access.withCatalog({ homeDirectory: dev.home }, c => c.recycle.isRecycled(expiring.project_id)
      ? c.recycle.inspect(expiring.project_id).database_path
      : c.getProject(expiring.project_id).database_path)));
  for (const [index, dev] of devices.entries()) {
    await dev.sync.run();
    assert.equal(dev.sync.status().error, null, `device ${index} finalized cleanly`);
    assert.equal(existsSync(devPaths[index]), false, `device ${index} deleted project directory`);
    await dev.access.withCatalog({ homeDirectory: dev.home }, c => {
      assert.equal(c.recycle.isRecycled(expiring.project_id), false);
      assert.equal(c.listProjects().some(p => p.project_id === expiring.project_id), false);
      assert.equal(c.getProject(activeSibling.project_id).display_name, '保留中的活动项目');
      const deletions = c.listProjectDeletions();
      assert.equal(deletions.length, 1);
      assert.equal(deletions[0].project_id, expiring.project_id);
      assert.equal(deletions[0].actor_id, 'alice');
      assert.equal(deletions[0].cleanup_state, 'complete');
    });
    const db = new DatabaseSync(join(dev.home, 'projects', 'catalog.db'), { readOnly: true });
    try {
      const restored = db.prepare("SELECT COUNT(*) AS n FROM project_events WHERE project_id=? AND type='project.restored'").get(expiring.project_id);
      assert.equal(restored.n, 0, `device ${index} never emitted project.restored`);
      const echo = db.prepare('SELECT COUNT(*) AS n FROM project_catalog_replica_changes WHERE key=?').get(expiring.project_id);
      assert.equal(echo.n, 0, `device ${index} never queued a catalog sync echo`);
    } finally {
      db.close();
    }
  }

  // Subsequent idle round on settled Device A uses only 1 /v1/round request and writes no duplicate receipts.
  const callsAfterSettled = requestedPaths.length;
  await devA.sync.run();
  assert.equal(devA.sync.status().error, null);
  assert.deepEqual(requestedPaths.slice(callsAfterSettled), ['/v1/round']);
});

test('a replacement starts its own deadline and restore checks the time inside the transaction', async t => {
  const {openD1} = await import('../../scripts/bench-personal-sync/d1.mjs');
  const {readFileSync} = await import('node:fs');
  const {sql} = openD1();
  t.after(() => sql.close());
  const start = 1800000000, day = 86400;
  let seconds = start;
  sql.function('unixepoch', () => seconds);
  const insert = sql.prepare(readFileSync(new URL('../src/sync/insert_event.sql', import.meta.url), 'utf8'));
  const view = sql.prepare('SELECT value,deadline,pinned FROM sync_visible_versions WHERE revision=?');
  const pages = '["94020ba8-1177-4976-a21a-f2ee58b702e2","documents"]';
  const ppt = '["a1be8c16-c50b-45ea-9235-3bc9a4df9e89","presentations"]';
  const library = '["system.artifacts","versions"]';
  sql.prepare('INSERT INTO sync_policy VALUES (?,1,?,?,?)').run('s','{}',JSON.stringify([pages,ppt,library]),'[]');
  sql.exec("INSERT INTO sync_quota VALUES ('s',1000000)");
  let operation = 0;
  const write = (ns,key,base,days,source=null,value='"draft"') => {
    const id = String(++operation);
    const values = ['s',ns,id,key,base,value,'[]',1,id,source?'restore':'write',source,days];
    return insert.get(Object.fromEntries(values.map((v,i)=>['?'+(i+1),v]))).revision;
  };
  for (const ns of [pages,ppt]) for (const days of [30,90]) {
    for (const elapsed of [15*day,31*day,91*day,days*day-1,days*day]) {
      const key = JSON.stringify(['p',JSON.stringify(['p',ns===pages?'document':'presentation',String(operation)])]);
      seconds = start - 60*day;
      const old = write(ns,key,0,days);
      seconds = start;
      const head = write(ns,key,old,days);
      assert.equal(view.get(old).deadline, (start+days*day)*1000);
      seconds += elapsed;
      if (elapsed<days*day) {
        assert.ok(view.get(old));
        assert.ok(write(ns,key,head,47,old)>head);
        assert.equal(view.get(head).deadline,(seconds+47*day)*1000);
      } else {
        assert.equal(view.get(old),undefined);
        assert.throws(()=>write(ns,key,head,90,old), /SYNC_RECOVERY_MISSING/);
        assert.ok(view.get(head));
        assert.ok(sql.prepare('SELECT 1 FROM sync_events WHERE revision=?').get(old));
      }
    }
  }
  seconds=start;
  const key='["p","artifact","a"]';
  const fixed=write(library,key,0,0);
  sql.prepare('INSERT INTO sync_history_pins(space,namespace,key,revision) VALUES (?,?,?,?)').run('s',library,key,fixed);
  write(library,key,fixed,0);
  seconds+=91*day;
  assert.equal(view.get(fixed).pinned,1);
  assert.equal(view.get(fixed).value,'"draft"');
  assert.equal(view.get(fixed).deadline,null);
});

test('change pages skip expired drafts before pagination and retain pins, heads and trash', async t => {
  let days='30', seconds=1800000000;
  const {call,sql}=await fixture(t,{billing:()=>Response.json({data:{active:true,seatAssigned:true,
    entitlements:{syncEnabled:true,storageLimitBytes:'5368709120',historyRetentionDays:days}}})});
  sql.function('unixepoch',()=>seconds);
  const plugin_uuid='94020ba8-1177-4976-a21a-f2ee58b702e2', collection_id='documents';
  const namespace=JSON.stringify([plugin_uuid,collection_id]);
  assert.equal((await call('/v1/policy',{spaceId:space('alice'),revision:1,selections:[{plugin_uuid,collection_id}]},{method:'PUT'})).status,200);
  const change=(id,base=0,value='first')=>({namespace,policyRevision:2,attachments:[],
    mutation:{key:JSON.stringify(['p',JSON.stringify(['p','document',String(id)])]),operationId:id+'-'+base,base,value}});
  const batch=async changes=>{
    const res=await call('/v1/changes',{changes});
    assert.equal(res.status,200);
    return (await res.json()).receipts.map(r=>r.revision);
  };
  const initial=await batch(Array.from({length:20},(_,i)=>change(i)));
  const pin={namespace,key:change(0).mutation.key,revision:initial[0],policyRevision:2};
  assert.equal((await call('/v1/history/pin',pin)).status,200);
  const heads=await batch(initial.map((base,i)=>change(i,base,'second')));
  days='90';
  const [later]=await batch([change(21)]);
  const [revision]=await batch([change(21,later,'third')]);
  seconds+=29*86400;
  const [deleted]=await batch([change(21,revision,null)]);
  seconds+=86400;
  const pull=async after=>(await call('/v1/changes?'+new URLSearchParams({namespace,after}))).json();
  const first=await pull(0);
  assert.equal(first.more,true);
  assert.deepEqual(first.events.map(e=>e.revision),[initial[0],...heads.slice(0,19)]);
  const next=await pull(first.events.at(-1).revision);
  assert.equal(next.more,false);
  assert.deepEqual(next.events.map(e=>e.revision),[heads[19],later,revision,deleted]);
  assert.equal(next.events.at(-1).value,null);
  assert.deepEqual((await pull(initial[1])).events.map(e=>e.revision),heads);
});
