import assert from 'node:assert/strict';
import test from 'node:test';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {discussionAuthority} from '../../apps/sync-worker/fixtures/team-im.mjs';

test('T6 team-memory requires an explicit publication, revalidates moderation, and sends body-free withdrawal to the other member', async t => {
  const origin = 'https://auth.example.test';
  const {state, teamAuth} = discussionAuthority();
  const worker = await openWorker(async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === '/api/v1/users/me') {
      return Response.json({data:{user:{userId:req.headers.get('Authorization').slice(7),issuer:origin},session:{applicationId:'work'}}});
    }
    return teamAuth.member(req, Response);
  }, origin, 'work', {teamAuth});
  t.after(worker.close);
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
    'personalMemory','personal_memory','localDirectoryGrant','personalKey','externalSession','attachments',
    'accessToken','apiKey','userId','secrets','tokens','cookies','authTokens','userSecrets','passcodes',
    'proofs','jwt','sshKey','signingKey']) {
    await refusal(call('bob','/publish',{...publish,[key]:{value:'private'}}),400,'INVALID_FIELDS');
  }
  await refusal(call('bob','/publish',{...publish,extra:{client_secret:'nope'}}),400,'INVALID_FIELDS');
  await refusal(call('bob','/publish',{...publish,text:'   '}),400,'INVALID_FIELD');
  // 3C #5: ordinary prefix, path, whitespace, and JSON text are no longer falsely rejected;
  // ordinary forward-compatible unknown fields are tolerated.
  for (const [suffix, text, extra] of [
    ['prefix', 'system.personalMemory:private', {}],
    ['path', '/Users/alice/notes/summary.md', {}],
    ['json', JSON.stringify({appearance:{value:'private'}}), {}],
    ['space', '  Keep leading and trailing whitespace  ', {futureFlag:'v2'}],
  ]) {
    const sample = await ok(call('bob','/publish',{...publish,clientId:'plain-' + suffix,text,...extra}));
    const listed = (await ok(call('alice',''))).entries.find(entry => entry.id === sample.id);
    assert.equal(listed?.text, text);
    await ok(call('bob','/retract',sample));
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
  await refusal(call('bob','/publish',publish),409,'TEAM_PUBLICATION_CHANGED');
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
  state.grants['work.memory.manage'].OWNER='ALL';
  await refusal(call('bob','/publish',publish),409,'TEAM_PUBLICATION_CHANGED');
  const publications = await Promise.all(Array.from({length:104}, (_, i) =>
    ok(call('bob','/publish',{...publish,clientId:'concurrent-' + i}))));
  const removed = publications.at(-1);
  await Promise.all([
    ok(call('bob','/retract',removed)),
    ...publications.slice(0, 4).map(entry => ok(call('alice','/review',entry))),
  ]);
  const firstPage = await ok(call('alice','?after=' + delta.cursor));
  assert.equal(firstPage.hasMore,true);
  const secondPage = await ok(call('alice','?after=' + firstPage.cursor));
  assert.equal(secondPage.hasMore,false);
  const entries = [...firstPage.entries,...secondPage.entries];
  assert.deepEqual(new Set(entries.map(entry => entry.id)),new Set(publications.slice(0, -1).map(entry => entry.id)));
  assert.equal(entries.length,103);
  const revisions = entries.map(entry => entry.revision);
  assert.ok(revisions.every((revision, i) => revision > (revisions[i - 1] ?? delta.cursor)));
  assert.deepEqual([...firstPage.removed,...secondPage.removed],[removed.id]);
  const scope = worker.sql.prepare('SELECT space, revision FROM team_memory WHERE id=?').get(removed.id);
  assert.throws(() => worker.sql.prepare(
    "INSERT INTO team_memory(space,id,publisher,revision) VALUES(?, 'collision', 'bob', ?)",
  ).run(scope.space,scope.revision), /UNIQUE constraint failed/);
  state.seat=false;
  await refusal(call('bob',''),403,'TEAM_SEAT_REVOKED');
});
