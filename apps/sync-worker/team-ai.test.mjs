import assert from 'node:assert/strict';
import test from 'node:test';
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
  const charged = [],executions = [];
  const managedAI = {
    async billing(request, Response) {
      const key = request.headers.get('Idempotency-Key');
      if (!key || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
        return Response.json({error:{code:'INVALID_REQUEST'}}, {status:400});
      }
      const body = await request.json();
      const action = new URL(request.url).pathname.split('/').at(-1);
      assert.equal(request.headers.get('X-Molis-Internal-Secret'),'fixture-billing-secret');
      assert.equal(request.headers.get('Authorization'),null);
      charged.push([action,body.actorUserId]);
      return Response.json({data:{hold:{id:body.referenceId,referenceId:body.referenceId,reserved:action === 'holds' ? 2 : 0}}},
        {status:action === 'holds' ? 201 : 200});
    },
    async inference(request, Response) {
      if (new URL(request.url).pathname === '/quote') return Response.json({amount:2});
      const body = await request.json();
      executions.push(body.prompt);
      return Response.json({text:'answer '+body.prompt,segments:[{amount:2,occurredAt:Date.now()}]});
    },
  };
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
