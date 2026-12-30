import assert from 'node:assert/strict';
import test from 'node:test';
import {localManagedAI} from './fixtures/team-managed-ai.mjs';
import {realtimeUpstream} from './fixtures/realtime-auth.mjs';
import {cloudFixture} from './testing.mjs';

test('T6 Worker revalidates seat, AI invocation and identity independently of policy management before delivering a managed replay',async t => {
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
  allowPolicy = false;
  assert.equal((await send()).status,200);
  allowPolicy = true;
  state.allowAI = false;
  assert.equal((await send()).status,403);
  state.allowAI = true;
  // Restoring invocation cannot revive a request admitted before revocation.
  assert.equal((await send()).status,403);
  state.seats.delete('alice');
  assert.equal((await send()).status,403);
  assert.deepEqual(executions,['one','two']);
  assert.deepEqual(charged,[['holds','alice'],['settle','alice'],['holds','bob'],['settle','bob']]);
});

test('an observed removal makes inference in flight non-replayable even after immediate rejoining',async t=>{
  const {state,teamAuth}=realtimeUpstream();
  const {managedAI,charged,executions}=localManagedAI();
  const original=managedAI.inference;
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  managedAI.inference=async (request,Response)=>{
    const result=await original(request,Response);
    if(new URL(request.url).pathname==='/run'){ started.resolve(); await resume.promise; }
    return result;
  };
  const cloud=await cloudFixture(t,{teamAuth,managedAI});
  const headers={Authorization:'Bearer alice','X-Molis-Team-Id':'t'};
  const send=()=>cloud.transport('https://work.test/v1/team/ai/invoke',{method:'POST',headers,
    body:JSON.stringify({requestId:'retired',prompt:'held'})});
  const result=send();
  await started.promise;
  state.members.delete('alice');
  try {
    const status=await cloud.transport('https://work.test/v1/team/ai/access',{method:'POST',headers});
    assert.equal(status.status,403);
  } finally {state.members.add('alice');resume.resolve();}
  assert.equal((await result).status,403);
  assert.equal((await send()).status,403);
  assert.deepEqual(executions,['held']);
  assert.deepEqual(charged,[['holds','alice'],['settle','alice']]);
  assert.equal(await cloud.db.prepare('SELECT count(*) AS n FROM team_content_parts').first('n'),0);
});
