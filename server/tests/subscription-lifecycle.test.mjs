import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { openWorker } from '../../scripts/bench-personal-sync/worker.mjs';

const DAY = 86_400_000;
const END = 1_800_000_000_000;
const origin = 'https://auth.example.test';
const tenant = 'team-a';
const userId = 'owner';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pages = { plugin_uuid: '94020ba8-1177-4976-a21a-f2ee58b702e2', collection_id: 'documents' };
const catalog = { plugin_uuid: 'io.molis.work.module.projects.v1', collection_id: 'projects', cascade_children: true };
const life = 'subscription/lifecycle';
const key = JSON.stringify(['p', JSON.stringify(['p', 'document', 'doc'])]);
const grants = Object.fromEntries([
  'project.create', 'project.delete', 'plugin.manage', 'approval.decide', 'memory.manage',
  'im.read', 'im.post', 'im.share.manage', 'sync.use', 'sync.restore', 'sync.purge', 'ai.invoke', 'ai.policy',
].map(k => ['work.' + k, { OWNER: 'ALL', ADMIN: 'ALL', MEMBER: 'ALL', SELF: 'NONE' }]));

async function ok(reply) {
  const response = await reply;
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return result;
}

async function fixture(t, { team = false, days = 30, disclosed = true } = {}) {
  const state = { now: END - 21 * DAY, end: END, role: 'OWNER', seat: true, actions: [] };
  const owner = team ? {kind: 'TENANT', id: tenant} : {kind: 'USER', id: userId};
  const spaceId = 'space_' + sha(JSON.stringify([origin, 'work', ...(team ? ['TENANT', tenant] : [userId])]));
  const selection = team ? catalog : pages;
  const namespace = JSON.stringify([selection.plugin_uuid, selection.collection_id]);
  const auth = async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === '/api/v1/users/me') {
      return Response.json({data: {user: {issuer: origin, userId}, session: {applicationId: 'work'}}});
    }
    return Response.json({data: {tenantId: tenant, status: 'ACTIVE', myRole: state.role,
      membershipVersion: 1, version: 1, membershipId: 'm-owner'}});
  };
  async function billing(req) {
    const { now, end, seat, future = false, fault } = state;
    const path = new URL(req.url).pathname;
    const active = now < end && !future;
    if (path === '/internal/v1/subscriptions/lifecycle') {
      const query = await req.json();
      const {action} = query;
      state.actions.push(action);
      assert.deepEqual(query.owner, owner);
      assert.equal(query.product, 'WORK');
      assert.equal(req.headers.get('X-Molis-Internal-Secret'), 'fixture-billing-secret');
      if (fault === 'unavailable') return new Response(null, {status: 503});
      if (action === 'CLAIM') {
        assert.equal(query.expectedEndedAt, end);
        if (fault === 'conflict') return new Response(null, {status: 409});
      }
      const protection = !disclosed && days > 90 ? end + days * DAY : null;
      const lease = action === 'CLAIM';
      return Response.json({data: {
        product: 'WORK', owner: fault === 'wrong-owner' ? {...owner, id: 'different'} : owner,
        now, active, hasFuture: future, paidThroughAt: end, endedAt: now >= end ? end : null,
        cleanupAt: Math.max(end + 90 * DAY, protection), protectedUntil: protection,
        cleanupDisclosed: disclosed, historyRetentionDays: String(days), claimId: lease ? query.claimId : null,
        claimUntil: lease ? now + (fault === 'stale' ? 1_000 : 60_000) : null,
      }});
    }
    const subject = {ownerId: owner.id, ownerKind: owner.kind, product: 'WORK'};
    if (path === '/internal/v1/work/seat') {
      return Response.json({data: {...subject, userId, seatId: seat ? 'seat-owner' : null}});
    }
    return Response.json({data: {...subject, planId: 'isolated', active, seatAssigned: active && seat,
      mySeatAssigned: seat, entitlements: active && seat
        ? {syncEnabled: true, storageLimitBytes: '1000000', historyRetentionDays: String(days)} : null}});
  }
  class Clock extends Date {
    static now() { return state.now; }
    constructor(...args) { super(...(args.length ? args : [state.now])); }
  }
  const cloud = await openWorker(auth, origin, 'work', {
    clock: Clock, billing, teamAuth: {billing, policy: () => Response.json({data: {
      scopeId: 'molis-work', policyVersion: 1, grants,
    }})},
    afterObject(operation) {
      if (operation === 'delete' && state.failR2) throw new Error('Object deletion unavailable');
    },
  });
  t.after(cloud.close);
  const {sql} = cloud;
  sql.function('unixepoch', () => Math.floor(state.now / 1000));
  function hit(path, body, method = body === undefined ? 'GET' : 'POST') {
    const bytes = Buffer.isBuffer(body);
    return cloud.request('https://sync.example.test/v1/' + path, {
      method, headers: {Authorization: 'Bearer owner', ...(team ? {'X-Molis-Team-Id': tenant} : {}),
        ...(!bytes ? {'Content-Type': 'application/json'} : {})},
      body: bytes ? body : JSON.stringify(body),
    });
  }
  await ok(hit('policy', {spaceId, revision: 0, selections: [selection]}, 'PUT'));
  const doc = team ? 'p' : key;
  async function save(base, text, attachments = []) {
    const now = new Clock().toISOString();
    const value = team ? {format: 1, spaceId, plugins: [],
      project: {id: doc, title: text, created_at: now, updated_at: now}} : text;
    return (await ok(hit('changes', {namespace, policyRevision: 1, attachments,
      mutation: {key: doc, base, value, operationId: randomUUID()}}))).revision;
  }
  const maintain = () => ok(hit('maintenance', {}));
  const read = () => ok(hit(life));
  const ack = async () => ok(hit(life + '/ack', {noticeId: (await read()).noticeId}));
  const inspect = revision => hit('history/version?' + new URLSearchParams({namespace, key: doc, revision}));
  const stored = revision => !!sql.prepare('SELECT 1 FROM sync_events WHERE revision=?').get(revision);
  return {state, sql, request: cloud.request, spaceId, namespace, hit, save, read, ack, maintain, inspect, stored};
}

test('pre-expiry ACK, stale notices and late first receipt never permit immediate removal', async t => {
  const f = await fixture(t);
  const revision = await f.save(0, 'kept');
  f.state.now = END - DAY;
  const notice = await f.read();
  assert.equal(notice.notice, 'expiring');
  assert.ok(notice.usedBytes > 0);
  await f.ack();
  f.state.now = END + 91 * DAY;
  await f.maintain();
  assert.equal(f.stored(revision), true);
  assert.equal((await f.hit(life + '/ack', {noticeId: notice.noticeId})).status, 409);
  const warning = await f.read();
  assert.equal(warning.notice, 'cleanup');
  assert.equal(warning.cleanupAt, END + 98 * DAY);
  await f.ack();
  f.state.now += 7 * DAY - 1000;
  await f.ack();
  await f.maintain();
  assert.equal(f.stored(revision), true);
  f.state.now += 1000;
  await f.maintain();
  assert.equal(f.stored(revision), false);
  assert.equal((await f.read()).state, 'cleared');
  assert.deepEqual(f.state.actions.slice(-4), ['CHECK', 'CLAIM', 'RELEASE', 'CHECK']);
});

for (const future of [false, true]) {
  test('restored or future paid period cancels the prior scheduled cleanup, future=' + future, async t => {
    const f = await fixture(t);
    const revision = await f.save(0, 'still available');
    f.state.now = END;
    assert.equal((await f.read()).notice, 'expired');
    await f.ack();
    f.state.now += 90 * DAY;
    f.state.end += 120 * DAY;
    f.state.future = future;
    await f.maintain();
    assert.equal(f.stored(revision), true);
    assert.equal(f.state.actions.includes('CLAIM'), false);
    assert.equal(f.sql.prepare('SELECT count(*) AS n FROM sync_lifecycle_notices').get().n, 0);
  });
}

for (const days of [180, 365]) {
  test('team catalog edit expiry and legacy whole-space promise, days=' + days, async t => {
    const f = await fixture(t, {team: true, days, disclosed: false});
    const prior = await f.save(0, 'old');
    f.state.now += DAY;
    const head = await f.save(prior, 'new');
    f.state.now = END;
    f.state.seat = false;
    f.state.role = 'MEMBER';
    assert.equal((await f.hit(life)).status, 403);
    f.state.role = 'ADMIN';
    assert.equal((await f.read()).cleanupAt, END + days * DAY);
    await f.ack();
    f.state.seat = true;
    f.state.role = 'OWNER';
    f.state.now += 90 * DAY;
    await f.maintain();
    assert.equal((await f.inspect(prior)).status, 200);
    f.state.now = END + (days - 20) * DAY - 1000;
    assert.equal((await f.inspect(prior)).status, 200);
    f.state.now += 1000;
    assert.notEqual((await f.inspect(prior)).status, 200);
    await f.maintain();
    assert.equal(f.stored(prior), false);
    assert.equal(f.stored(head), true);
    f.state.now = END + days * DAY;
    await f.maintain();
    assert.equal(f.stored(head), false);
  });
}

test('failed reads, changed owner, renewal race, clock skew, and atomic rollback keep the head and pins', async t => {
  const f = await fixture(t);
  const pinned = await f.save(0, 'pin');
  await ok(f.hit('history/pin', {key, namespace: f.namespace, policyRevision: 1, revision: pinned}));
  const head = await f.save(pinned, 'current');
  f.state.now = END;
  await f.ack();
  f.state.now += 90 * DAY;
  for (const fault of ['unavailable', 'wrong-owner', 'conflict', 'stale']) {
    f.state.fault = fault;
    await f.maintain();
    assert.equal(f.stored(head), true, fault);
    assert.equal(f.stored(pinned), true, fault);
  }
  assert.deepEqual(f.state.actions.slice(-6), ['CHECK', 'CLAIM', 'RELEASE', 'CHECK', 'CLAIM', 'RELEASE']);
  f.state.fault = null;
  f.sql.exec(`CREATE TRIGGER fail_once BEFORE DELETE ON sync_policy
    BEGIN SELECT RAISE(ABORT,'simulated interrupted write'); END`);
  await f.maintain();
  assert.equal(f.stored(head), true);
  assert.equal((await f.inspect(pinned)).status, 200);
  assert.equal((await f.read()).state, 'cleanup-due');
  f.sql.exec('DROP TRIGGER fail_once');
  await f.maintain();
  await f.maintain();
  assert.equal(f.stored(pinned), false);
  assert.equal(f.stored(head), false);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM sync_history_pins').get().n, 0);
  assert.equal(f.state.actions.filter(action => action === 'CLAIM').length, 4);
});

test('regular history expires with ten days left, a failed R2 delete retries and no deletion enters the device feed', async t => {
  const f = await fixture(t);
  const {namespace} = f;
  const prior = await f.save(0, 'prior');
  f.state.now += DAY;
  const bytes = Buffer.from('synced attachment');
  const digest = sha(bytes);
  const part = 'blobs/chunk?' + new URLSearchParams({namespace, digest, part: 0});
  await ok(f.hit('blobs/reserve', {namespace, digest, size: bytes.length}));
  await ok(f.hit(part, bytes, 'PUT'));
  await ok(f.hit('blobs/complete', {namespace, digest}));
  const head = await f.save(prior, 'cloud copy', [{digest, size: bytes.length}]);
  f.state.now = END;
  await f.ack();
  f.state.now += 10 * DAY - 1000;
  assert.equal((await f.inspect(prior)).status, 200);
  f.state.now += 1000;
  assert.equal((await f.inspect(prior)).status, 404);
  await f.maintain();
  assert.equal(f.stored(prior), false);
  assert.deepEqual(Buffer.from(await (await f.hit(part)).arrayBuffer()), bytes);
  f.state.now = END + 90 * DAY;
  f.state.failR2 = true;
  assert.equal((await f.maintain()).collected, 0);
  assert.equal(f.stored(head), false);
  assert.notEqual((await f.hit(part)).status, 200);
  assert.equal(f.sql.prepare('SELECT last_error FROM sync_gc_jobs').get().last_error, 'SYNC_GC_FAILED');
  f.state.failR2 = false;
  assert.equal((await f.maintain()).collected, 1);
  assert.equal((await f.read()).usedBytes, 0);
  const feed = after => f.hit('changes?' + new URLSearchParams({namespace, after}));
  assert.equal((await feed(head)).status, 403);
  f.state.end = END + 150 * DAY;
  await ok(f.hit('policy', {spaceId: f.spaceId, revision: 0, selections: [pages]}, 'PUT'));
  for (const cursor of [0, head]) assert.deepEqual((await ok(feed(cursor))).events, []);
  assert.ok(await f.save(0, 'local copy reselected') > head);
});

test('a disclosed team period expires at 90 days, isolated from personal and other tenant items', async t => {
  const f = await fixture(t, {team: true, days: 365});
  const prior = await f.save(0, 'old');
  const head = await f.save(prior, 'current');
  const scopes = [f.spaceId, 'space_personal', 'space_other_team'];
  for (const space of scopes) {
    f.sql.prepare("INSERT OR IGNORE INTO sync_quota VALUES(?,1000000)").run(space);
    f.sql.prepare("INSERT INTO team_memory VALUES(?,'memo','member','content',NULL,1)").run(space);
    f.sql.prepare("INSERT INTO team_approval_votes VALUES(?,'p','r','1','actor','yes')").run(space);
    f.sql.prepare("INSERT INTO team_desks(id,space,member,author,name,tenant) VALUES(?,?,'m','owner','desk','tenant')").run(space, space);
    f.sql.prepare("INSERT INTO team_desk_items(desk,item,revision,title,kind,content,updated) VALUES(?,'item',1,'title','text','body',1)").run(space);
  }
  f.state.now = END;
  await f.ack();
  f.state.now += 90 * DAY - 1000;
  await f.maintain();
  assert.equal(f.stored(prior), true);
  f.state.now += 1000;
  await f.maintain();
  assert.equal(f.stored(prior), false);
  assert.equal(f.stored(head), false);
  for (const table of ['team_memory', 'team_approval_votes', 'team_desks', 'sync_quota']) {
    const kept = f.sql.prepare('SELECT space FROM ' + table).all().map(row => row.space);
    assert.deepEqual(kept.sort(), scopes.slice(1).sort());
  }
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_desk_items').get().n, 2);
});

test('failed console checks and unauthorised receipts cannot schedule a later cleanup', async t => {
  const f = await fixture(t);
  const head = await f.save(0, 'not acknowledged');
  f.state.now = END;
  const post = (noticeId, secret = 'fixture-secret') => f.request('https://sync.example.test/internal/subscription/lifecycle', {
    method: 'POST', headers: {'X-Molis-Internal-Secret': secret, 'Content-Type': 'application/json'},
    body: JSON.stringify({ownerKind: 'USER', ownerId: userId, noticeId}),
  });
  const {noticeId} = await ok(post());
  assert.equal((await post(noticeId, 'wrong')).status, 403);
  assert.equal((await post('unrelated-notice')).status, 409);
  f.state.fault = 'unavailable';
  assert.equal((await post(noticeId)).status, 503);
  f.state.fault = null;
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM sync_lifecycle_notices').get().n, 0);
  f.state.now += 98 * DAY;
  await f.maintain();
  assert.equal(f.state.actions.includes('CLAIM'), false);
  assert.equal(f.stored(head), true);
});

test('retained seat reads an expired project, never personal blobs, and seat loss removes project access', async t => {
  const f = await fixture(t, {team: true, days: 180});
  const head = await f.save(0, 'readable project');
  const current = () => f.hit('changes?' + new URLSearchParams({namespace: f.namespace, key: 'p'}));
  const part = 'blobs/chunk?' + new URLSearchParams({namespace: f.namespace, digest: sha('sample'), part: 0});
  assert.equal((await f.hit(part)).status, 403);
  f.state.now = END + DAY;
  const event = (await ok(current())).event;
  assert.equal(event.revision, head);
  assert.equal(event.value.project.title, 'readable project');
  const blocked = await f.hit(part);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, 'TEAM_PERSONAL_ASSET');
  f.state.seat = false;
  assert.equal((await current()).status, 403);
  assert.equal((await f.read()).state, 'read-only');
});
