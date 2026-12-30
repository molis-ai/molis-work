import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { discussionAuthority } from '../../apps/sync-worker/fixtures/team-im.mjs';
import { openWorker } from '../../scripts/bench-personal-sync/worker.mjs';

test('T6 independent human votes require current Auth policy and stay pinned to the project and review version', async t => {
  const origin = 'https://auth.example.test', { state, teamAuth } = discussionAuthority();
  state.roles.set('admin', 'ADMIN');
  const actor = token => token === 'alice-second-device' ? 'alice' : token;
  state.roles.set('alice-second-device', 'OWNER');
  const worker = await openWorker(async (url, init) => {
    const request = new Request(url, init);
    if (new URL(request.url).pathname !== '/api/v1/users/me') return teamAuth.member(request, Response);
    const token = request.headers.get('Authorization').slice(7);
    const data = { user: { userId: actor(token), issuer: origin }, session: {
      applicationId: 'work', clientId: 'workbench', loginSessionId: 'session-' + token,
    } };
    if (['ai', 'system', 'robot'].includes(token)) data.session.principal = { kind: token };
    if (token === 'delegate') data.delegatedBy = { userId: 'alice' };
    if (token === 'machine') delete data.session.loginSessionId;
    return Response.json({ data });
  }, origin, 'work', { teamAuth });
  t.after(worker.close);
  const tenant = 'team1', project = 'shared', space = 'space_' + createHash('sha256').update(JSON.stringify([origin, 'work', 'TENANT', tenant])).digest('hex');
  const call = (path, input, user = 'alice', method = 'POST') => worker.request('https://sync.test' + path, {
    method, headers: { Authorization: 'Bearer ' + user, 'X-Molis-Team-Id': tenant },
    ...(input && { body: JSON.stringify(input) }),
  });
  const ok = async (promise) => { const response = await promise, body = await response.json(); assert.equal(response.status, 200, JSON.stringify(body)); return body; };
  const refuses = async (promise, code) => { const response = await promise; assert.ok(!response.ok); assert.deepEqual(await response.json(), { error: code }); };
  const selection = { plugin_uuid: 'io.molis.work.module.projects.v1', collection_id: 'projects' };
  await ok(call('/v1/policy', { spaceId: space, revision: 0, selections: [selection] }, 'alice', 'PUT'));
  const policy = await ok(call('/v1/policy', null, 'bob', 'GET'));
  const denied = await call('/v1/policy', { spaceId: space, revision: 1, selections: [] }, 'bob', 'PUT');
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'TEAM_POLICY_DENIED' });
  assert.deepEqual(await ok(call('/v1/policy', null, 'bob', 'GET')), policy);
  assert.equal((await ok(call('/v1/policy', policy, 'admin', 'PUT'))).revision, 2);
  await ok(call('/v1/changes', { namespace: JSON.stringify([selection.plugin_uuid, selection.collection_id]), policyRevision: 2, mutation: {
    key: project, operationId: 'create', base: 0, value: { format: 1, spaceId: space, project: { id: project, title: project, created_at:'2026-12-10T12:00:00.000Z', updated_at:'2026-12-10T12:00:00.000Z' }, plugins: [] },
  }, attachments: [] }));
  let revision=1;
  for (const userId of ['admin','bob']) {
    await ok(call('/v1/team/projects',{projectId:project,operationId:userId,action:'invite',revision:revision++,userId,membershipId:'m-'+userId,role:'editor'}));
    await ok(call('/v1/team/projects',{projectId:project,operationId:'accept',action:'accept',invitationId:userId,revision:revision++},userId));
  }
  const first = { projectId: project, reviewId: 'review-1', version: 'a'.repeat(64), choice: 'accept' };
  const vote = (user, patch = {}) => call('/v1/team/approvals/vote', { ...first, ...patch }, user);
  assert.deepEqual(await Promise.all(['alice', 'alice-second-device'].map(id => ok(vote(id)))), [
    { userId: 'alice', votes: 1 }, { userId: 'alice', votes: 1 },
  ]);
  await refuses(vote('alice', { choice: 'return' }), 'TEAM_VOTE_CONFLICT');
  await refuses(vote('bob', { userId: 'alice' }), 'INVALID_FIELDS');
  for (const kind of ['ai', 'robot', 'system', 'machine', 'delegate']) {
    state.roles.set(kind, 'MEMBER');
    await refuses(vote(kind), 'TEAM_HUMAN_REQUIRED');
  }
  state.grants['work.approval.decide'].MEMBER = 'NONE';
  await refuses(vote('bob'), 'TEAM_POLICY_DENIED');
  assert.deepEqual(await ok(vote('admin')), { userId: 'admin', votes: 2 });
  await refuses(vote('admin', { choice: 'return' }), 'TEAM_VOTE_CONFLICT');
  state.grants['work.approval.decide'].MEMBER = 'ALL';
  assert.deepEqual(await ok(vote('bob')), { userId: 'bob', votes: 3 });
  assert.deepEqual(await ok(vote('bob', { futureNote: 'v2' })), { userId: 'bob', votes: 3 });
  assert.equal((await ok(vote('bob', { version: 'b'.repeat(64) }))).votes, 1);
  await refuses(vote('bob', { projectId: 'unknown' }), 'TEAM_PROJECT_DENIED');
  state.seat = false;
  await refuses(vote('bob'), 'TEAM_SEAT_REVOKED');
});
