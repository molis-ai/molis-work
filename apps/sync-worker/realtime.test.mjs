import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {realtimeUpstream} from './fixtures/realtime-auth.mjs';
import test from 'node:test';
import {openTeamSocket} from './fixtures/team-socket.mjs';
import {cloudFixture} from './testing.mjs';

const origin = 'https://sync.example.test';
const open = (t, cloud, user, params = {channel:'room', room:'meeting'}) =>
  openTeamSocket(t, cloud, 'Bearer ' + user, 't', params);

test('TCO-RT-02 and TCO-RT-03: room admission, concurrent operations, replay, actor attribution and live withdrawal', async t => {
  const {state,teamAuth} = realtimeUpstream();
  const cloud = await cloudFixture(t, {teamAuth});
  assert.equal((await open(t, cloud, 'unauthenticated')).response.status, 401);
  state.seats.delete('bob');
  assert.equal((await open(t, cloud, 'bob')).response.status, 403);
  state.seats.add('bob');
  const alice = await open(t, cloud, 'alice'), bob = await open(t, cloud, 'bob');
  assert.equal((await alice.take('ready')).participant.userId, 'alice');
  await bob.take('ready');
  alice.send({type:'presence',value:{cursor:5,selection:[1,5]}});
  assert.deepEqual((await bob.take('presence')).value, {cursor:5,selection:[1,5]});
  const first = {type:'op',id:'left',value:'compressible edit '.repeat(256)};
  alice.send(first);
  bob.send({type:'op',id:'right',value:'b',ai:true,participant:{initiator:'eve'}});
  const log = [await alice.take('op'), await alice.take('op')];
  assert.deepEqual([await bob.take('op'), await bob.take('op')], log);
  assert.deepEqual(log.map(op => op.seq), [1,2]);
  assert.equal(log.find(op => op.id === 'left').value, first.value);
  const ai = log.find(op => op.id === 'right').participant;
  assert.deepEqual([ai.kind,ai.userId,ai.initiator], ['ai','bob','bob']);
  alice.send(first);
  assert.deepEqual(await alice.take('op'), log.find(op => op.id === 'left'));
  const replay = await open(t, cloud, 'alice', {channel:'room',room:'meeting',after:'1'});
  assert.deepEqual(await replay.take('op'), log[1]);
  await replay.take('ready');
  state.active = false;
  alice.send({type:'op',id:'no-write',value:'x'});
  assert.equal((await alice.take('error')).code, 'TEAM_SYNC_READ_ONLY');
  assert.equal((await alice.take('ready')).readOnly, true);
  state.active = true;
  state.seats.delete('bob');
  alice.send({type:'op',id:'still-allowed',value:'private'});
  assert.equal((await alice.take('op')).seq, 3);
  assert.equal((await bob.take('error')).code, 'TEAM_SEAT_REVOKED');
  assert.equal((await bob.take('close')).code, 4403);
  assert.ok(!bob.events.some(frame => frame.type === 'op' && frame.seq === 3));
  state.members.delete('alice');
  alice.send({type:'op',id:'withdrawn',value:'blocked immediately'});
  assert.equal((await alice.take('error')).code, 'TEAM_MEMBERSHIP_REVOKED');
  assert.equal((await alice.take('close')).code, 4403);
});

test('a successful authorized team write wakes an online reader with a payload-free hint', async t => {
  const {teamAuth} = realtimeUpstream({alice:'ADMIN'});
  const cloud = await cloudFixture(t, {teamAuth});
  const headers = {Authorization:'Bearer alice','X-Molis-Team-Id':'t','Content-Type':'application/json'};
  const spaceId = 'space_' + createHash('sha256').update(JSON.stringify(['https://auth.example.test','work','TENANT','t'])).digest('hex');
  const selection = {plugin_id:'io.molis.work.module.projects.v1',publisher_id:'molis',publisher_signature:'official-project-catalog-binding',collection_id:'projects',schema_version:1};
  const namespace = JSON.stringify(Object.values(selection));
  const policy = {spaceId,revision:0,selections:[selection]};
  const reader = await open(t, cloud, 'bob', {channel:'hints'});
  await reader.take('ready');
  assert.equal((await cloud.transport(origin + '/v1/policy',{method:'PUT',headers,body:JSON.stringify(policy)})).status, 200);
  await reader.take('change-hint');
  const project = {id:'shared',title:'Private project title',created_at:'now',updated_at:'now'};
  const write = {namespace,policyRevision:1,attachments:[],mutation:{key:'shared',operationId:'once',base:0,value:{format:1,spaceId,project,plugins:[]}}};
  assert.equal((await cloud.transport(origin + '/v1/changes',{method:'POST',headers,body:JSON.stringify(write)})).status, 200);
  assert.deepEqual(await reader.take('change-hint'), {type:'change-hint'});
  const pull = await cloud.transport(origin + '/v1/changes?' + new URLSearchParams({namespace,after:'0'}),
    {headers:{...headers,Authorization:'Bearer bob'}});
  assert.equal((await pull.json()).events[0].key, 'shared');
});
