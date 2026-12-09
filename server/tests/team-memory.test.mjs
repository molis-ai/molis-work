import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {discussionAuthority} from '../../apps/sync-worker/fixtures/team-im.mjs';

test('T6 team-memory requires an explicit publication, revalidates moderation, and sends body-free withdrawal to the other member', async t => {
  const origin = 'https://auth.example.test';
  const {state, teamAuth} = discussionAuthority();
  const worker = await openWorker((input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === '/api/v1/users/me') {
      return Response.json({data:{user:{userId:req.headers.get('Authorization').slice(7),issuer:origin},session:{applicationId:'work'}}});
    }
    return teamAuth.member(req, Response);
  }, origin, 'work', {teamAuth});
  t.after(worker.close);
  worker.sql.exec(readFileSync('server/migrations/0003_team_memory.sql', 'utf8'));
  state.grants['work.memory.manage'].MEMBER = 'NONE';
  const call = async (member, route, data, tenant='team1') => {
    const result = await worker.request('https://sync.test/v1/team-memory' + route, {
      method: data ? 'POST' : 'GET', headers:{Authorization:'Bearer ' + member, 'X-Molis-Team-Id':tenant},
      ...(data && {body:JSON.stringify({teamId:tenant, ...data})})
    });
    return {status:result.status, data:await result.json()};
  };
  const ok = async request => { const {status,data} = await request; assert.equal(status,200,JSON.stringify(data)); return data; };
  const refusal = async (request, status, error) => assert.deepEqual(await request, {status,data:{error}});
  const publish = {clientId:'one', text:'Review changes on Tuesday', confirmed:true};
  await refusal(call('bob','/publish',{...publish,confirmed:false}),400,'TEAM_PUBLICATION_UNCONFIRMED');
  await refusal(call('bob','/publish',{...publish,teamId:'other'}),409,'TEAM_SPACE_CHANGED');
  for (const key of ['appearance','prompt_overrides','blueprints','judgment_rules','person_settings','Shelf',
    'personalMemory','localDirectoryGrant','personalKey','externalSession']) {
    await refusal(call('bob','/publish',{...publish,[key]:{value:'private'}}),400,'INVALID_FIELDS');
    await refusal(call('bob','/publish',{...publish,text:'system.' + key + ':private'}),403,'TEAM_PERSONAL_ASSET');
    await refusal(call('bob','/publish',{...publish,text:JSON.stringify({[key]:{value:'private'}})}),403,'TEAM_PERSONAL_ASSET');
  }
  assert.deepEqual((await ok(call('alice',''))).entries, []);
  const {id} = await ok(call('bob','/publish',publish));
  assert.deepEqual(await ok(call('bob','/publish',publish)), {id});
  await refusal(call('bob','/publish',{...publish,text:'conflicting replay'}),409,'TEAM_PUBLICATION_CHANGED');
  const before = await ok(call('alice',''));
  assert.equal(before.entries.length,1);
  assert.equal(before.entries[0].publisherUserId,'bob');
  assert.equal(before.entries[0].text,publish.text);
  await refusal(call('alice','/retract',{id}),403,'TEAM_PUBLICATION_NOT_OWNED');
  const aliceEntry = await ok(call('alice','/publish',{...publish,clientId:'alice'}));
  for (const [route, data] of [['/edit',{...aliceEntry,text:'changed'}],['/unpublish',aliceEntry],['/review',aliceEntry]]) {
    await refusal(call('bob',route,data),403,'TEAM_POLICY_DENIED');
  }
  await ok(call('alice','/unpublish',aliceEntry));
  await ok(call('alice','/edit',{id,text:'Updated team decision'}));
  await ok(call('alice','/review',{id}));
  const reviewed = await ok(call('alice','?after=' + before.cursor));
  assert.equal(reviewed.entries[0].reviewedBy,'alice');
  assert.equal(reviewed.entries[0].text,'Updated team decision');
  assert.deepEqual(reviewed.removed,[aliceEntry.id]);
  state.grants['work.memory.manage'].OWNER='NONE';
  await refusal(call('alice','/edit',{id,text:'lost grant'}),403,'TEAM_POLICY_DENIED');
  state.active = false;
  await refusal(call('bob','/publish',{...publish,clientId:'new'}),409,'TEAM_SYNC_READ_ONLY');
  state.grants['work.sync.use'].MEMBER='NONE';
  await ok(call('bob','/retract',{id}));
  await ok(call('bob','/retract',{id}));
  const delta = await ok(call('alice','?after=' + reviewed.cursor));
  assert.deepEqual(delta.entries, []);
  assert.deepEqual(delta.removed, [id]);
  assert.deepEqual((await ok(call('alice',''))).entries, []);
  assert.equal(worker.sql.prepare('SELECT count(*) AS n FROM team_memory WHERE text IS NOT NULL OR reviewed_by IS NOT NULL').get().n,0);
  state.active=true; state.grants['work.sync.use'].MEMBER='ALL';
  await refusal(call('bob','/publish',publish),409,'TEAM_PUBLICATION_CHANGED');
  state.seat=false;
  await refusal(call('bob',''),403,'TEAM_SEAT_REVOKED');
});
