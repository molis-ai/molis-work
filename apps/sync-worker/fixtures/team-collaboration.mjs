import assert from 'node:assert/strict';
import { openTeamSocket } from './team-socket.mjs';

export async function verifyCollaboration(t, fixture, projectId, page) {
  const {cloud, team, credentials} = fixture;
  async function call(user, path, body, status = 200) {
    const response = await cloud.transport('https://sync.example.test' + path, {
      headers:{Authorization:credentials.get(user), 'X-Molis-Team-Id':team.teamId, 'Content-Type':'application/json'},
      ...(body && {method:'POST', body:JSON.stringify(body)}),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  await t.test('two signed-in members see the same project discussion', async () => {
    const project = {tenantId:team.teamId, projectId};
    const room = await call('alice', '/v1/im/rooms/ensure', project);
    assert.equal((await call('bob', '/v1/im/rooms/ensure', project)).id, room.id);
    const path = '/v1/im/rooms/' + room.id + '/messages';
    for (const user of ['bob','alice']) await call(user, path, {body:user + ' reviewed', clientId:user});
    const member = (await call('bob', path)).messages;
    assert.deepEqual(member, (await call('alice', path)).messages);
    assert.deepEqual(member.map(r => [r.authorUserId,r.body]).sort(), [['alice','alice reviewed'],['bob','bob reviewed']]);
  });
  await t.test('explicit publication can be reviewed by the owner and withdrawn by the publisher', async () => {
    const route = '/v1/team-memory';
    const entry = await call('bob', route + '/publish', {teamId:team.teamId, clientId:'meeting', text:'Shared decision', confirmed:true});
    assert.ok((await call('alice', route)).entries.some(row => row.id === entry.id && row.publisherUserId === 'bob'));
    await call('alice', route + '/review', {teamId:team.teamId, id:entry.id});
    await call('bob', route + '/retract', {teamId:team.teamId, id:entry.id});
    assert.deepEqual((await call('alice', route)).entries, []);
  });
  await t.test('independent signed-in humans count once on the copied project', async () => {
    const vote = {projectId, reviewId:'review', version:'a'.repeat(64), choice:'accept'};
    for (const [user,votes] of [['bob',1],['bob',1],['alice',2]]) {
      assert.deepEqual(await call(user, '/v1/team/approvals/vote', vote), {userId:user,votes});
    }
  });
  await t.test('managed edits debit the initiating member and failed generation releases the hold', async () => {
    const path = '/v1/team/ai/invoke';
    const answer = await call('bob', path, {requestId:'edit',prompt:'meeting'});
    assert.equal(answer.label, 'AI（bob发起）');
    await call('alice', path, {requestId:'failure',prompt:'unavailable'}, 503);
    assert.deepEqual(fixture.charged, [['holds','bob'],['settle','bob'],['holds','alice'],['release','alice']]);
    const {roomNamespace} = await import('../../local-host/dist/plugin-realtime.js');
    const channel = {channel:'room',room:roomNamespace(projectId, page.owner, page.id)};
    const open = user => openTeamSocket(t, cloud, credentials.get(user), team.teamId, channel);
    const author = await open('alice'), member = await open('bob');
    assert.equal((await author.take('ready')).participant.userId, 'alice');
    assert.equal((await member.take('ready')).participant.userId, 'bob');
    const selection = {anchor:{block:'intro',offset:0}, head:{block:'intro',offset:3}};
    author.send({type:'presence',value:selection});
    assert.deepEqual((await member.take('presence')).value, selection);
    member.send({type:'op', id:'ai-edit', ai:true, value:{title:answer.text}});
    const edit = await author.take('op');
    assert.deepEqual(edit, await member.take('op'));
    assert.equal(edit.participant.initiator, 'bob');
    assert.equal(edit.participant.kind, 'ai');
  });
}
