import assert from 'node:assert/strict';
import test from 'node:test';
import {openD1} from '../../scripts/bench-personal-sync/d1.mjs';
import {TeamAIInvocation} from '../src/team-ai/invocation.mjs';
import {teamAI} from '../src/team-ai/gateway.mjs';

const actor = {teamId:'t',userId:'alice',displayName:'Alice Chen'};
const ok = value => Response.json(value);
const assertDecimalAmount = value => {
  assert.equal(typeof value,'string');
  assert.match(value,/^(?:0|[1-9][0-9]*)$/u);
  return BigInt(value);
};
function fixture(t = null, {managed = true} = {}) {
  const {db,sql}=openD1();
  const proof={space:'s',userId:'alice',versions:{membership:0,write:0}};
  const kv = new Map(), requests = [], receipts = new Map();
  let wake, alarmTime;
  const entered = new Promise(resolve => { wake = resolve; });
  const state = {runs:0, accesses:0, reserve:'8', actual:'3', denied:false, captureAmounts:false};
  const storage = {get:async key => structuredClone(kv.get(key)),put:async (key,value) => kv.set(key,structuredClone(value)),
    delete:async key => kv.delete(key),setAlarm:async time => { alarmTime = time; }};
  const authority = async request => {
    state.accesses++;
    assert.equal(request.headers.get('Authorization'),'Bearer alice');
    assert.equal(new URL(request.url).pathname,'/internal/team/ai/access');
    if (state.accesses === state.unauthorizedAt) return Response.json({error:'UNAUTHORIZED'}, {status:401});
    return state.denied ? Response.json({error:'TEAM_POLICY_DENIED'}, {status:403}) : ok({...actor,proof});
  };
  const ctx = {storage,waitUntil() {},exports:{RealtimeAuthority:{fetch:authority}}};
  const env = {
    DB:db,
    BILLING_INTERNAL_SECRET:'billing-test',
    BillingInternal:{async fetch(req) {
      const action = new URL(req.url).pathname.split('/').at(-1);
      const key = req.headers.get('Idempotency-Key');
      if (!key || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
        return Response.json({error:{code:'INVALID_REQUEST'}}, {status:400});
      }
      const body = await req.json();
      requests.push({key,action,body});
      assert.equal(req.redirect,'manual');
      assert.equal(req.method,'POST');
      assert.equal(req.headers.get('X-Molis-Internal-Secret'),'billing-test');
      assert.equal(req.headers.get('Authorization'),null);
      assert.equal(body.product,'WORK');
      assert.deepEqual(body.owner,{kind:'TENANT',id:'t'});
      assert.equal(body.actorUserId,'alice');
      assert.ok(body.occurredAt <= Date.now());
      const usage = ['callingService','actorUserId','product','owner','referenceId','occurredAt'];
      const extra = action === 'holds' ? ['amount','expiresAt'] : action === 'settle' ? ['segments'] : [];
      assert.deepEqual(Object.keys(body).sort(),[...usage,...extra].sort());
      assert.equal(req.headers.get('X-Request-Id'),body.referenceId);
      if (receipts.has(key)) {
        const previous = receipts.get(key);
        assert.deepEqual(previous.body,body);
        return Response.json(previous.value,{status:previous.status});
      }
      if (state.insufficient === action) return Response.json({settledSegments:[{amount:'1'}],failedSegment:1},{status:402});
      if (action === 'holds') {
        assertDecimalAmount(body.amount);
        if (state.captureAmounts) state.reserve = body.amount;
        else assert.equal(body.amount,state.reserve);
      }
      if (action === 'settle') {
        assertDecimalAmount(body.segments[0].amount);
        if (state.captureAmounts) state.actual = body.segments[0].amount;
        else assert.equal(body.segments[0].amount,state.actual);
      }
      const reserved = action === 'holds' ? state.reserve
        : action === 'settle' ? (BigInt(state.reserve) - BigInt(state.actual)).toString()
          : '0';
      const value = {data:{hold:{id:'hold',referenceId:body.referenceId,reserved}}}, status = action === 'holds' ? 201 : 200;
      receipts.set(key,{value,status,body});
      if (state.lose === action) { state.lose = null; throw Error('simulated lost response'); }
      return Response.json(value,{status});
    }},
    ...(managed ? {
      ManagedInference:{async fetch(req) {
        assert.equal(req.headers.get('Authorization'),null);
        assert.equal(req.headers.get('X-Molis-Internal-Secret'),null);
        if (new URL(req.url).pathname === '/quote') { state.quoteInput = await req.json(); return ok({amount:state.reserve}); }
        state.runs++;
        state.runInput = await req.json();
        wake();
        if (state.pause) {
          if (req.signal.aborted) throw Error('aborted');
          await new Promise(resolve => req.signal.addEventListener('abort',resolve,{once:true}));
          throw Error('aborted');
        }
        if (state.modelFailure) return new Response(null,{status:503});
        return ok({text:state.text ?? 'answer',configuredModel:'test-model',segments:[{occurredAt:Date.now(),amount:state.actual}]});
      }},
    } : {DEEPSEEK_API_KEY:'sk-test'}),
  };
  let object = new TeamAIInvocation(ctx,env);
  env.TEAM_AI_INVOCATIONS = {idFromName:key => key, get:() => object};
  const send = (body = {requestId:'one',prompt:'p'}, path = 'invoke') => teamAI(
    new Request('https://example.test/v1/team/ai/' + path,{method:'POST',
      headers:{Authorization:'Bearer alice','X-Molis-Team-Id':'t'},body:JSON.stringify(body)}),env,authority);
  return {send,state,requests,entered,db,sql,billing:env.BillingInternal,kv,
    alarm:() => { alarmTime = undefined; return object.alarm(); }, alarmTime:() => alarmTime,
    restart:() => { object = new TeamAIInvocation(ctx,env); }};
}

test('T6 Billing holds reject the historical slash key and enforce the 1–128 ASCII boundary', async () => {
  const f = fixture();
  assert.equal((await f.send()).status,200);
  const {body} = f.requests.find(request => request.action === 'holds');
  const hold = key => {
    const headers = {'Content-Type':'application/json','X-Molis-Internal-Secret':'billing-test','X-Request-Id':body.referenceId};
    if (key !== null) headers['Idempotency-Key'] = key;
    return f.billing.fetch(new Request('https://billing.internal/internal/v1/credits/holds', {
      method:'POST',redirect:'manual',headers,body:JSON.stringify(body),
    }));
  };
  for (const key of [`${body.referenceId}/holds`,null,'','a'.repeat(129),'a:b','a b','é']) {
    const response = await hold(key);
    assert.equal(response.status,400);
    assert.equal((await response.json()).error.code,'INVALID_REQUEST');
  }
  for (const key of ['a','Az09._-','Z'.repeat(128)]) assert.equal((await hold(key)).status,201);
});

test('T6 concurrently replayed managed calls reserve once and release the unused portion',async () => {
  const f = fixture();
  const input = {requestId:'one',prompt:'question',system:'instruction',maxOutputTokens:300};
  const answers = await Promise.all([f.send(input), f.send(input)]);
  const reply = {requestId:'one',text:'answer',teamId:'t',actorUserId:'alice',label:'AI（Alice Chen发起）',configuredModel:'test-model'};
  for (const response of answers) { assert.equal(response.status,200); assert.deepEqual(await response.json(),reply); }
  assert.deepEqual(f.state.quoteInput,{prompt:'question',system:'instruction',maxOutputTokens:300});
  assert.deepEqual(f.state.runInput,f.state.quoteInput);
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r => r.action),['holds','settle','release']);
  for (const {key} of f.requests) assert.match(key,/^[A-Za-z0-9._-]{1,128}$/);
  assert.equal(new Set(f.requests.map(r => r.key)).size,3);
  assert.equal((await f.send({...input,system:'changed'})).status,409);
  f.state.denied = true;
  assert.equal((await f.send(input)).status,403);
});

test('T6 unknown Billing responses recover with stable bodies and operation-specific keys after restart', async t => {
  for (const action of ['holds','settle','release']) await t.test(action,async () => {
    const f = fixture();
    f.state.lose = action;
    assert.equal((await f.send()).status,503);
    f.restart();
    assert.equal((await f.send()).status,200);
    assert.equal(f.state.runs,1);
    const attempts = f.requests.filter(r => r.action === action);
    assert.equal(attempts.length,2);
    assert.deepEqual(attempts[0],attempts[1]);
  });
});

test('T6 alarm cleans up an ambiguous reserve; partial 402 never resubmits settled usage',async () => {
  const orphan = fixture();
  orphan.state.lose = 'holds';
  assert.equal((await orphan.send()).status,503);
  orphan.restart();
  await orphan.alarm();
  assert.equal((await orphan.send()).status,503);
  assert.deepEqual(orphan.requests.map(r => r.action),['holds','holds','release']);
  assert.equal(orphan.state.runs,0);
  const f = fixture();
  f.state.insufficient = 'settle';
  assert.equal((await f.send()).status,402);
  assert.equal((await f.send()).status,402);
  assert.deepEqual(f.requests.map(r => r.action),['holds','settle','release']);
});

test('T6 failure, cancellation, insufficient credit and untrusted fields cannot run or charge twice',async () => {
  const failed = fixture();
  failed.state.modelFailure = true;
  assert.equal((await failed.send()).status,503);
  assert.equal((await failed.send()).status,503);
  assert.deepEqual(failed.requests.map(r => r.action),['holds','release']);
  const funds = fixture();
  funds.state.insufficient = 'holds';
  assert.equal((await funds.send()).status,402);
  assert.equal(funds.state.runs,0);
  const cancel = fixture();
  cancel.state.pause = true;
  const pending = cancel.send();
  await cancel.entered;
  await Promise.all([cancel.send({requestId:'one'},'cancel').then(res => assert.equal(res.status,200)),
    pending.then(res => assert.equal(res.status,409))]);
  assert.deepEqual(cancel.requests.map(r => r.action),['holds','release']);
  for (const key of ['actorUserId','displayName','apiKey','tools','remoteDeviceId','amount','segments']) {
    assert.equal((await cancel.send({requestId:'two',prompt:'safe',[key]:'x'})).status,400);
  }
});

test('T6 renewed admission reuses the original hold and runs or charges once', async () => {
  for (const unauthorizedAt of [2, 3]) {
    const f = fixture();
    f.state.unauthorizedAt = unauthorizedAt;
    assert.equal((await f.send()).status,401);
    assert.equal(f.state.runs,unauthorizedAt === 2 ? 0 : 1);
    assert.equal((await f.send()).status,200);
    assert.equal(f.state.runs,1);
    assert.deepEqual(f.requests.map(r => r.action),['holds','settle','release']);
  }
});

test('T6 completed responses expire after 24 hours without permitting the same request to bill again', async t => {
  const start = Date.now();
  const ttl = 24 * 60 * 60 * 1000;
  t.mock.timers.enable({apis:['Date'],now:start});
  const f = fixture();
  f.state.text = 'x'.repeat(262143)+'🌏中文';
  assert.equal((await f.send()).status,200);
  assert.equal(f.alarmTime(),start + ttl);
  t.mock.timers.tick(ttl - 1);
  f.restart();
  await f.alarm();
  assert.equal(f.alarmTime(),start + ttl);
  assert.equal((await (await f.send()).json()).text,f.state.text);
  assert.deepEqual([...f.kv.keys()],['op']);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,2);
  t.mock.timers.tick(1);
  await f.alarm();
  await f.alarm();
  assert.deepEqual([...f.kv], [['op',{phase:'expired'}]]);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  f.restart();
  assert.equal((await f.send({requestId:'one'},'cancel')).status,200);
  const expired = await f.send();
  assert.equal(expired.status,410);
  assert.deepEqual(await expired.json(),{error:'TEAM_AI_RESULT_EXPIRED'});
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r => r.action),['holds','settle','release']);
});

test('a revocation at the result transaction rolls back every chunk and leaves only a failed receipt',async t=>{
  const f=fixture();
  t.after(()=>f.sql.close());
  f.state.text='文'.repeat(200000);
  const batch=f.db.batch.bind(f.db);
  f.db.batch=async statements=>{
    if(statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      f.sql.prepare('INSERT INTO team_revocations VALUES(?,?,?,1)').run('s','alice','membership');
    }
    return batch(statements);
  };
  assert.equal((await f.send()).status,403);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  f.restart();
  assert.equal((await f.send()).status,403);
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','release']);
});

test('T7 non-ManagedInference team path consumes decimal string quote and segment amounts', async t => {
  const f = fixture(t, {managed:false});
  f.state.captureAmounts = true;
  const realFetch = globalThis.fetch;
  const deepseekCalls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://api.deepseek.com')) {
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      deepseekCalls.push({url, headers, body});
      return Response.json({
        id: 'ds-team-local-1',
        choices: [{message:{role:'assistant', content:'answer'}}],
        usage: {prompt_tokens:1000, prompt_cache_hit_tokens:0, prompt_cache_miss_tokens:1000, completion_tokens:100},
      });
    }
    return realFetch(input, init);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const response = await f.send();
  assert.equal(response.status, 200, await response.clone().text());
  const payload = await response.json();
  assert.equal(payload.text, 'answer');
  assert.equal(payload.configuredModel, 'molis/deepseek-flash');
  assert.equal(deepseekCalls.length, 1);
  assert.equal(deepseekCalls[0].headers.get('Authorization'), 'Bearer sk-test');
  assert.equal(deepseekCalls[0].body.model, 'deepseek-flash');
  assert.equal(deepseekCalls[0].body.max_tokens, 16384);
  assert.deepEqual(f.requests.map(request => request.action), ['holds','settle','release']);
  const holdAmount = f.requests.find(request => request.action === 'holds').body.amount;
  const segmentAmount = f.requests.find(request => request.action === 'settle').body.segments[0].amount;
  assertDecimalAmount(holdAmount);
  assert.ok(BigInt(holdAmount) > 0n);
  assert.equal(segmentAmount, '3220000');
  assert.equal(f.state.reserve, holdAmount);
  assert.equal(f.state.actual, segmentAmount);
  assert.equal((await f.send()).status, 200);
  assert.equal(deepseekCalls.length, 1);
});

test('T7 team AI rejects numeric ManagedInference amounts instead of treating them as credits', async () => {
  const quote = fixture();
  quote.state.reserve = 8;
  assert.equal((await quote.send()).status, 503);
  assert.equal(quote.requests.length, 0);
  const segment = fixture();
  segment.state.actual = 3;
  assert.equal((await segment.send()).status, 503);
  assert.deepEqual(segment.requests.map(request => request.action), ['holds','release']);
});
