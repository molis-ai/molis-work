import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {openD1} from '../../scripts/bench-personal-sync/d1.mjs';
import {TeamAIInvocation} from '../src/team-ai/invocation.mjs';
import {containsSensitiveTeamAiKey, isSensitiveTeamAiKey, teamAI} from '../src/team-ai/gateway.mjs';

const actor = {teamId:'t',userId:'alice',displayName:'Alice Chen'};
const ok = value => Response.json(value);
const assertDecimalAmount = value => {
  assert.equal(typeof value,'string');
  assert.match(value,/^(?:0|[1-9][0-9]*)$/u);
  return BigInt(value);
};
function fixture(t = null, {managed = true, streaks = new Map(), userId = 'alice'} = {}) {
  const {db,sql}=openD1();
  const proof={space:'s',userId,versions:{membership:0,write:0}};
  const kv = new Map(), requests = [], receipts = new Map();
  let wake, alarmTime;
  const entered = new Promise(resolve => { wake = resolve; });
  const state = {runs:0, accesses:0, reserve:'1000000000', denied:false,
    usage:{prompt_tokens:1000,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:1000,completion_tokens:100}};
  const storage = {get:async key => structuredClone(kv.get(key)),put:async (key,value) => kv.set(key,structuredClone(value)),
    delete:async key => kv.delete(key),setAlarm:async time => { alarmTime = time; }};
  const authority = async request => {
    state.accesses++;
    assert.equal(request.headers.get('Authorization'),'Bearer '+userId);
    assert.equal(new URL(request.url).pathname,'/internal/team/ai/access');
    if (state.unanswered?.(state)) return Response.json({error:'SYNC_RATE_LIMITED'}, {status:state.unansweredStatus ?? 429});
    if (state.accesses === state.unauthorizedAt) return Response.json({error:'UNAUTHORIZED'}, {status:401});
    return state.denied ? Response.json({error:'TEAM_POLICY_DENIED'}, {status:403})
      : ok({...actor,userId,proof:state.proof ?? proof});
  };
  const ctx = {storage,waitUntil() {},exports:{RealtimeAuthority:{fetch:authority}}};
  const env = {
    DB:db,
    BILLING_INTERNAL_SECRET:'billing-test',
    BillingInternal:{async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      const action = path.split('/').at(-1);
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
      assert.equal(body.actorUserId,userId);
      assert.ok(body.occurredAt <= Date.now());
      const usage = ['callingService','actorUserId','product','owner','referenceId','occurredAt'];
      const extra = action === 'holds' ? ['amount','expiresAt','task']
        : action === 'settle' ? ['mode','requestedUnits','procurement']
          : action === 'renew' ? [] : null;
      if (extra) assert.deepEqual(Object.keys(body).sort(),[...usage,...extra].sort());
      assert.equal(req.headers.get('X-Request-Id'),body.referenceId);
      if (receipts.has(key)) {
        const previous = receipts.get(key);
        assert.deepEqual(previous.body,body);
        return Response.json(previous.value,{status:previous.status});
      }
      if (state.insufficient === action) {
        return Response.json({error:{code:'INSUFFICIENT_CREDITS'}},{status:402});
      }
      const scope = JSON.stringify([body.owner.kind,body.owner.id,body.actorUserId]);
      const count = streaks.get(scope) ?? 0;
      let value, status;
      if (action === 'holds') {
        assertDecimalAmount(body.amount);
        if (state.captureAmounts) state.reserve = body.amount;
        else assert.equal(body.amount,state.reserve);
        const expiresAt = Number.isSafeInteger(body.expiresAt) ? body.expiresAt : body.occurredAt + 180000;
        value = {data:{abusePolicy:count >= 3 ? 'FORCE_NON_STREAM_AND_CAP_INPUT' : state.abusePolicy,hold:{id:'hold',referenceId:body.referenceId,reserved:state.reserve,
          expiresAt,renewCount:0,settled:'0',released:'0'}}};
        status = 201;
      } else if (action === 'renew') {
        const holdId = decodeURIComponent(path.split('/').at(-2));
        assert.equal(holdId,'hold');
        const sequence = Number(key.split('.').at(-1));
        assert.ok(Number.isSafeInteger(sequence) && sequence >= 1 && sequence <= 15);
        value = {data:{hold:{id:'hold',referenceId:body.referenceId,reserved:state.reserve,
          expiresAt:body.occurredAt + 180000,renewCount:sequence,settled:'0',released:'0'}}};
        status = 200;
      } else if (action === 'settle') {
        const holdId = decodeURIComponent(path.split('/').at(-2));
        assert.equal(holdId,'hold');
        assert.equal(body.mode,'CAP_TO_HOLD');
        assertDecimalAmount(body.requestedUnits);
        assert.ok(body.procurement && typeof body.procurement === 'object');
        const fact = body.procurement;
        if (fact.terminationReason === 'USER_ABORT' && fact.usageSource !== 'OFFICIAL' && fact.attribution !== 'PLATFORM_FAULT') {
          streaks.set(scope,count + 1);
        }
        const requested = BigInt(body.requestedUnits), reserved = BigInt(state.reserve);
        const billed = requested < reserved ? requested : reserved;
        const released = reserved - billed;
        if (state.captureAmounts) state.actual = body.requestedUnits;
        value = {data:{hold:{id:'hold',referenceId:body.referenceId,reserved:'0',
          settled:billed.toString(),released:released.toString()},
          procurement:body.procurement,reconciled:false}};
        status = 200;
      } else {
        return Response.json({error:{code:'NOT_FOUND'}},{status:404});
      }
      receipts.set(key,{value,status,body});
      if (state.lose === action) { state.lose = null; throw Error('simulated lost response'); }
      return Response.json(value,{status});
    }},
    ...(managed ? {
      ManagedInference:{async fetch(req) {
        assert.equal(req.headers.get('Authorization'),null);
        assert.equal(req.headers.get('X-Molis-Internal-Secret'),null);
        if (new URL(req.url).pathname === '/quote') {
          state.quoteInput = await req.json();
          return ok({amount:state.reserve, pricingVersion:'v2026.12', model:'molis/deepseek-flash'});
        }
        state.runs++;
        state.runInput = await req.json();
        wake();
        if (state.pause) {
          if (req.signal.aborted) throw Error('aborted');
          await new Promise(resolve => req.signal.addEventListener('abort',resolve,{once:true}));
          throw Error('aborted');
        }
        if (state.modelFailure) return new Response(null,{status:503});
        return ok({text:state.text ?? 'answer', truncated:state.truncated, configuredModel:'test-model',
          upstreamRequestId:'up-1', usage:state.usage});
      }},
    } : {DEEPSEEK_API_KEY:'sk-test'}),
  };
  let object = new TeamAIInvocation(ctx,env);
  env.TEAM_AI_INVOCATIONS = {idFromName:key => key, get:() => object};
  const send = (body = {requestId:'one',prompt:'p'}, path = 'invoke') => teamAI(
    new Request('https://example.test/v1/team/ai/' + path,{method:'POST',
      headers:{Authorization:'Bearer '+userId,'X-Molis-Team-Id':'t'},body:JSON.stringify(body)}),env,authority);
  return {send,state,requests,entered,db,sql,billing:env.BillingInternal,kv,env,
    object:() => object,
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

test('T6 concurrently replayed managed calls reserve once and settle CAP_TO_HOLD once',async () => {
  const f = fixture();
  const input = {requestId:'one',prompt:'question',system:'instruction',maxOutputTokens:300};
  const answers = await Promise.all([f.send(input), f.send(input)]);
  const reply = {requestId:'one',text:'answer',teamId:'t',actorUserId:'alice',label:'AI（Alice Chen发起）',configuredModel:'test-model'};
  for (const response of answers) { assert.equal(response.status,200); assert.deepEqual(await response.json(),reply); }
  assert.deepEqual(f.state.quoteInput,{prompt:'question',system:'instruction',maxOutputTokens:300,promptId:'general.chat'});
  assert.deepEqual(f.state.runInput,f.state.quoteInput);
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r => r.action),['holds','settle']);
  for (const {key} of f.requests) assert.match(key,/^[A-Za-z0-9._-]{1,128}$/);
  assert.equal(new Set(f.requests.map(r => r.key)).size,2);
  const settle = f.requests[1].body;
  assert.equal(settle.mode,'CAP_TO_HOLD');
  assert.equal(settle.requestedUnits,'3220000');
  assert.equal(settle.procurement.usageSource,'OFFICIAL');
  assert.equal(settle.procurement.attribution,'USER');
  assert.equal(settle.procurement.costMicroCny,'2800');
  assert.equal(settle.procurement.inputMissTokens,'1000');
  assert.equal(settle.procurement.outputTokens,'100');
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_usage_ledger').get().n,1);
  assert.equal((await f.send({...input,system:'changed'})).status,409);
  f.state.denied = true;
  assert.equal((await f.send(input)).status,403);
});

test('T6 unknown Billing responses recover with stable bodies and operation-specific keys after restart', async t => {
  for (const action of ['holds','settle']) await t.test(action,async () => {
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

test('T6 alarm recovers an ambiguous reserve zero-fee; settle refusal never resubmits a different body',async () => {
  const orphan = fixture();
  orphan.state.lose = 'holds';
  assert.equal((await orphan.send()).status,503);
  orphan.restart();
  await orphan.alarm();
  assert.equal((await orphan.send()).status,503);
  assert.deepEqual(orphan.requests.map(r => r.action),['holds','holds','settle']);
  assert.equal(orphan.requests[2].body.mode,'CAP_TO_HOLD');
  assert.equal(orphan.requests[2].body.requestedUnits,'0');
  assert.equal(orphan.requests[2].body.procurement.attribution,'PLATFORM_FAULT');
  assert.equal(orphan.requests[2].body.procurement.terminationReason,'UNKNOWN');
  assert.equal(orphan.requests[2].body.procurement.usageSource,'ZERO');
  assert.equal(orphan.state.runs,0);
  assert.equal(orphan.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  const f = fixture();
  f.state.insufficient = 'settle';
  assert.equal((await f.send()).status,402);
  assert.equal((await f.send()).status,402);
  assert.deepEqual(f.requests.map(r => r.action),['holds','settle']);
  const settleFailure = f.sql.prepare('SELECT status,error_code FROM ai_usage_ledger').get();
  assert.equal(settleFailure.status,'settle_failed');
  assert.equal(settleFailure.error_code,'SETTLE_INSUFFICIENT_CREDITS');
  await f.alarm();
  assert.deepEqual(f.requests.map(r => r.action),['holds','settle']);
});

test('T6 failure, cancellation, insufficient credit and untrusted fields cannot run or charge twice',async () => {
  const failed = fixture();
  failed.state.modelFailure = true;
  assert.equal((await failed.send()).status,503);
  assert.equal((await failed.send()).status,503);
  assert.equal(failed.state.runs,1);
  assert.deepEqual(failed.requests.map(r => r.action),['holds','settle']);
  assert.equal(failed.requests[1].body.procurement.terminationReason,'UPSTREAM_ERROR');
  assert.equal(failed.requests[1].body.requestedUnits,'0');
  assert.equal(failed.requests[1].body.procurement.attribution,'ZERO_COST');
  assert.equal(failed.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  const funds = fixture();
  funds.state.insufficient = 'holds';
  assert.equal((await funds.send()).status,402);
  assert.deepEqual(funds.requests.map(r => r.body.owner), [{kind:'TENANT', id:'t'}]);
  assert.equal(funds.state.runs,0);
  const cancel = fixture();
  cancel.state.pause = true;
  const pending = cancel.send();
  await cancel.entered;
  await Promise.all([cancel.send({requestId:'one'},'cancel').then(res => assert.equal(res.status,200)),
    pending.then(res => assert.equal(res.status,409))]);
  assert.deepEqual(cancel.requests.map(r => r.action),['holds','settle']);
  assert.equal(cancel.requests[1].body.procurement.terminationReason,'USER_ABORT');
  assert.equal(cancel.requests[1].body.requestedUnits,'0');
  assert.equal(cancel.requests[1].body.procurement.attribution,'ZERO_COST');
  assert.equal(cancel.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(cancel.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  for (const key of ['actorUserId','displayName','apiKey','tools','remoteDeviceId','amount','segments',
    'secrets','tokens','cookies','authTokens','userSecrets','passcodes','proofs','jwt','sshKey','signingKey']) {
    assert.equal((await cancel.send({requestId:'two',prompt:'safe',[key]:'x'})).status,400);
  }
  assert.equal((await cancel.send({requestId:'three',taskId:'task_1'},'cancel')).status,400);
  assert.equal((await cancel.send({requestId:'four',promptId:'assistant.work-title'},'cancel')).status,400);
  assert.equal((await cancel.send({requestId:'five',prompt:'safe',taskId:'bad task!'})).status,400);
  assert.equal((await cancel.send({requestId:'six',prompt:'safe',promptId:7})).status,400);
  const extra = fixture();
  assert.equal((await extra.send({requestId:'three',prompt:'safe',futureHint:'v2'})).status,200);
  assert.equal('futureHint' in extra.state.runInput,false);
  assert.equal('futureHint' in extra.state.quoteInput,false);
});

test('C-02 gateway sensitive-key mirror stays aligned with sensitive-keys.json fixture, accepts DAGs, and bounds recursion', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/sensitive-keys.json', import.meta.url), 'utf8'));
  for (const key of fixture.credential_sensitive) {
    assert.equal(isSensitiveTeamAiKey(key), true, `credential_sensitive must match gateway: ${key}`);
  }
  for (const key of fixture.allowed) {
    assert.equal(isSensitiveTeamAiKey(key), false, `allowed must not match gateway: ${key}`);
  }
  const shared = {futureFlag: true, note: 'benign'};
  assert.equal(containsSensitiveTeamAiKey([shared, shared]), false);
  let diamond = {note: 'leaf'};
  for (let i = 0; i < 40; i++) diamond = [diamond, diamond];
  assert.equal(containsSensitiveTeamAiKey(diamond), false);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(containsSensitiveTeamAiKey(cyclic), true);
  let okNested = 'leaf';
  for (let i = 0; i < fixture.max_depth; i++) okNested = {future: okNested};
  assert.equal(containsSensitiveTeamAiKey(okNested), false);
  assert.equal(containsSensitiveTeamAiKey({future: okNested}), true);
});

test('T6 renewed admission reuses the original hold and runs or charges once', async () => {
  for (const unauthorizedAt of [2, 3]) {
    const f = fixture();
    f.state.unauthorizedAt = unauthorizedAt;
    assert.equal((await f.send()).status,401);
    assert.equal(f.state.runs,unauthorizedAt === 2 ? 0 : 1);
    assert.equal((await f.send()).status,200);
    assert.equal(f.state.runs,1);
    assert.deepEqual(f.requests.map(r => r.action),['holds','settle']);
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
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  f.restart();
  assert.equal((await f.send({requestId:'one'},'cancel')).status,200);
  const expired = await f.send();
  assert.equal(expired.status,410);
  assert.deepEqual(await expired.json(),{error:'TEAM_AI_RESULT_EXPIRED'});
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r => r.action),['holds','settle']);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_usage_ledger').get().n,1);
});

test('a revocation at the result transaction rolls back every chunk and settles the independent receipt',async t=>{
  const f=fixture();
  t.after(()=>f.sql.close());
  f.state.text='文'.repeat(200000);
  const batch=f.db.batch.bind(f.db);
  f.db.batch=async statements=>{
    if(statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','membership');
    }
    return batch(statements);
  };
  assert.equal((await f.send()).status,403);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  const receiptRows = f.sql.prepare('SELECT reference_id,usage_source,attribution,requested_units FROM ai_billing_receipts').all();
  assert.equal(receiptRows.length,1);
  assert.equal(receiptRows[0].attribution,'USER');
  assert.equal(BigInt(receiptRows[0].requested_units),3220000n);
  const ledgerRows = f.sql.prepare('SELECT status,attribution,settled_credits FROM ai_usage_ledger').all();
  assert.equal(ledgerRows.length,1);
  assert.equal(ledgerRows[0].status,'forbidden');
  assert.equal(BigInt(ledgerRows[0].settled_credits),3220000n);
  f.restart();
  assert.equal((await f.send()).status,403);
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
});

test('T7 non-ManagedInference team path shares metering and CAP_TO_HOLD with decimal string amounts', async t => {
  const f = fixture(t, {managed:false});
  f.state.captureAmounts = true;
  const deepseekCalls = [];
  f.env.fetchImpl = async (input, init) => {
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
    throw new Error('unexpected external request');
  };
  const response = await f.send();
  assert.equal(response.status, 200, await response.clone().text());
  const payload = await response.json();
  assert.equal(payload.text, 'answer');
  assert.equal(payload.configuredModel, 'molis/deepseek-flash');
  assert.equal(deepseekCalls.length, 1);
  assert.equal(deepseekCalls[0].headers.get('Authorization'), 'Bearer sk-test');
  assert.equal(deepseekCalls[0].body.model, 'deepseek-flash');
  assert.equal(deepseekCalls[0].body.max_tokens, 16384);
  assert.deepEqual(f.requests.map(request => request.action), ['holds','settle']);
  const holdAmount = f.requests.find(request => request.action === 'holds').body.amount;
  const settle = f.requests.find(request => request.action === 'settle').body;
  assertDecimalAmount(holdAmount);
  assert.ok(BigInt(holdAmount) > 0n);
  assert.equal(settle.mode,'CAP_TO_HOLD');
  assert.equal(settle.requestedUnits, '3220000');
  assert.equal(settle.procurement.usageSource,'OFFICIAL');
  assert.equal(settle.procurement.costMicroCny,'2800');
  assert.equal(settle.procurement.inputMissTokens,'1000');
  assert.equal(settle.procurement.outputTokens,'100');
  assert.equal(f.state.reserve, holdAmount);
  assert.equal((await f.send()).status, 200);
  assert.equal(deepseekCalls.length, 1);
  assert.equal(f.requests.length, 2);
});

test('T7 team AI rejects numeric ManagedInference quote amounts and caps overrun at the hold', async () => {
  const quote = fixture();
  quote.state.reserve = 8;
  assert.equal((await quote.send()).status, 503);
  assert.equal(quote.requests.length, 0);
  const settle = fixture();
  settle.state.reserve = '1';
  assert.equal((await settle.send()).status, 200);
  const body = settle.requests.find(r => r.action === 'settle').body;
  const requested = BigInt(body.requestedUnits);
  const reserved = BigInt(settle.state.reserve);
  assert.equal(requested, 3220000n);
  assert.equal(body.procurement.attribution, requested > reserved ? 'HOLD_OVERRUN' : 'USER');
});

test('team AI accepts optional taskId and promptId and caps light tasks at 4096', async () => {
  const f = fixture();
  const response = await f.send({requestId:'light',prompt:'title',taskId:'task-1',promptId:'assistant.work-title'});
  assert.equal(response.status,200);
  assert.deepEqual(f.requests.find(r => r.action === 'holds').body.task,
    {taskId:'task-1', taskType:'CHAT', callType:'TITLE'});
  assert.equal(f.state.quoteInput.taskId,'task-1');
  assert.equal(f.state.quoteInput.promptId,'assistant.work-title');
  const receipt = f.sql.prepare('SELECT task_id,prompt_id,CAST(estimated_output_tokens AS TEXT) AS estimated_output_tokens FROM ai_billing_receipts').get();
  assert.equal(receipt.task_id,'task-1');
  assert.equal(receipt.prompt_id,'assistant.work-title');
  assert.equal(receipt.estimated_output_tokens,'4096');
  const ledger = f.sql.prepare('SELECT task_id,prompt_id FROM ai_usage_ledger').get();
  assert.equal(ledger.task_id,'task-1');
  assert.equal(ledger.prompt_id,'assistant.work-title');
  const general = fixture();
  const unknown = await general.send({requestId:'unknown',prompt:'p',promptId:'unknown.prompt'});
  assert.equal(unknown.status,200);
  assert.equal(general.sql.prepare('SELECT prompt_id FROM ai_billing_receipts').get().prompt_id,'general.chat');
});

test('an access check that cannot be made after the answer keeps the paid answer for the replay', async t => {
  for (const status of [429, 503]) await t.test(String(status), async () => {
    const f = fixture();
    f.state.unansweredStatus = status;
    f.state.unanswered = state => state.runs === 1 && !state.answering;
    const withheld = await f.send();
    assert.equal(withheld.status, status);
    assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n, 1);
    f.state.answering = true;
    const replay = await f.send();
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).text, 'answer');
    assert.equal(f.state.runs, 1);
    assert.deepEqual(f.requests.map(request => request.action), ['holds','settle']);
    assert.equal(f.sql.prepare('SELECT status FROM ai_usage_ledger').get().status, 'succeeded');
  });
  await t.test('a refusal still discards it', async () => {
    const f = fixture();
    f.state.unansweredStatus = 503;
    f.state.unanswered = state => state.runs === 1 && !state.answering;
    assert.equal((await f.send()).status, 503);
    f.state.answering = f.state.denied = true;
    assert.equal((await f.send()).status, 403);
  });
});

test('an answer cut at the output limit says so, and a blank failure preserves official usage', async t => {
  const f = fixture();
  f.state.truncated = true;
  const cut = await f.send();
  assert.equal(cut.status, 200);
  assert.deepEqual([(await cut.json()).truncated, (await (await f.send()).json()).truncated], [true, true]);
  const whole = fixture();
  assert.equal('truncated' in await (await whole.send()).json(), false);

  const usage = {prompt_tokens:1000, prompt_cache_hit_tokens:0, prompt_cache_miss_tokens:1000, completion_tokens:100};
  const direct = message => {
    const d = fixture(null, {managed:false});
    d.state.captureAmounts = true;
    d.env.fetchImpl = async () => Response.json({id:'x', choices:[{message, finish_reason:'length'}], usage});
    return d;
  };
  assert.equal((await (await direct({content:'half an ans'}).send()).json()).truncated, true);
  const blank = direct({content:'', reasoning_content:'thinking'});
  assert.equal((await blank.send()).status, 503);
  const settlement = blank.requests.find(request => request.action === 'settle').body;
  assert.equal(settlement.requestedUnits, '3220000');
  assert.equal(settlement.procurement.terminationReason, 'UPSTREAM_ERROR');
  assert.equal(settlement.procurement.attribution, 'USER');
});

test('team managed inference respects the hold input cap before dispatch', async () => {
  const f = fixture();
  f.state.abusePolicy = 'FORCE_NON_STREAM_AND_CAP_INPUT';
  const response = await f.send({requestId:'limited', prompt:'x'.repeat(50_000)});
  assert.equal(response.status, 413);
  assert.equal(f.state.runs, 0);
  assert.deepEqual(f.requests.map(r => r.action), ['holds','settle']);
  assert.equal(f.requests[1].body.procurement.terminationReason, 'UNKNOWN');
  assert.equal(f.requests[1].body.requestedUnits, '0');
});

test('three dispatched team cancellations cap only the initiating member', async () => {
  const streaks = new Map();
  for (let i = 0; i < 3; i++) {
    const f = fixture(null,{streaks});
    f.state.pause = true;
    const requestId = 'stop_' + i;
    const pending = f.send({requestId,prompt:'hello'});
    await f.entered;
    assert.equal((await f.send({requestId},'cancel')).status,200);
    assert.equal((await pending).status,409);
    const fact = f.requests.at(-1).body.procurement;
    assert.equal(fact.terminationReason,'USER_ABORT');
    assert.equal(fact.attribution,'ZERO_COST');
    assert.equal(fact.faultReason,null);
    assert.equal(f.sql.prepare('SELECT status FROM ai_usage_ledger').get().status,'cancelled');
  }
  const large = {requestId:'large',prompt:'x'.repeat(50_000)};
  const limited = fixture(null,{streaks});
  assert.equal((await limited.send(large)).status,413);
  assert.equal(limited.state.runs,0);
  const other = fixture(null,{streaks,userId:'bob'});
  assert.equal((await other.send(large)).status,200);
  assert.equal(other.state.runs,1);
});
