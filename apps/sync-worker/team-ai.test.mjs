import assert from 'node:assert/strict';
import test from 'node:test';
import {localManagedAI} from './fixtures/team-managed-ai.mjs';
import {realtimeUpstream} from './fixtures/realtime-auth.mjs';
import {cloudFixture} from './testing.mjs';

test('T6 Worker revalidates seat, both AI grants and identity before delivering a managed replay',async t => {
  const {state,teamAuth} = realtimeUpstream();
  let allowPolicy = true;
  const originalPolicy = teamAuth.policy;
  teamAuth.policy = async (req,Response) => {
    const result = await originalPolicy(req,Response).json();
    if (!allowPolicy) result.data.grants['work.ai.policy'].MEMBER = 'NONE';
    return Response.json(result);
  };
  const {charged, executions, managedAI} = localManagedAI();
  const cloud = await cloudFixture(t,{teamAuth,managedAI});
  const send = (user='alice',prompt='one',path='/v1/team/ai/invoke') => cloud.transport('https://work.test'+path,{
    method:'POST',headers:{Authorization:'Bearer '+user,'X-Molis-Team-Id':'t','Content-Type':'application/json'},
    body:JSON.stringify({requestId:'same',prompt}),
  });
  for (const [user,prompt] of [['alice','one'],['bob','two'],['alice','one']]) {
    const response = await send(user,prompt);
    const data = await response.json();
    assert.equal(response.status,200,JSON.stringify(data));
    assert.deepEqual(data,{teamId:'t',requestId:'same',actorUserId:user,label:`AI（${user}发起）`,text:'answer '+prompt});
  }
  assert.equal((await send('alice','forged','/internal/team/ai/access')).status,404);
  state.allowAI = false;
  assert.equal((await send()).status,403);
  state.allowAI = true;
  allowPolicy = false;
  assert.equal((await send()).status,403);
  allowPolicy = true;
  state.seats.delete('alice');
  assert.equal((await send()).status,403);
  assert.deepEqual(executions,['one','two']);
  assert.deepEqual(charged,[['holds','alice'],['settle','alice'],['holds','bob'],['settle','bob']]);
});
