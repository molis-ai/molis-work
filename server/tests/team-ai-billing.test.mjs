import assert from 'node:assert/strict';
import test from 'node:test';
import {openD1} from '../../scripts/bench-personal-sync/d1.mjs';
import {deriveAttemptId} from '../src/ai-gateway/identity.mjs';
import {writeBillingReceipt} from '../src/ai-gateway/receipts.mjs';
import {TeamAIInvocation} from '../src/team-ai/invocation.mjs';
import {teamAI} from '../src/team-ai/gateway.mjs';

const actor = {teamId:'t',userId:'alice',displayName:'Alice Chen'};
const ok = value => Response.json(value);
const RESERVED = '5000000';
const REQUESTED = '3220000';
const RELEASED = '1780000';
const proof = {space:'s',userId:'alice',versions:{membership:0,write:0}};

function ledgerRow(f){
  return f.sql.prepare(`SELECT status,error_code,attribution,usage_source,
    CAST(held_credits AS TEXT) AS held,CAST(settled_credits AS TEXT) AS settled,
    CAST(released_credits AS TEXT) AS released FROM ai_usage_ledger`).get();
}

function fixture() {
  const {db,sql}=openD1();
  const kv=new Map(), requests=[], receipts=new Map(), events=[];
  let wake, alarmTime;
  const entered=new Promise(resolve=>{wake=resolve;});
  const state={runs:0,accesses:0,reserve:RESERVED,proof,fail:{},transportFail:{},denied:false,malformedHold:false,
    usage:{prompt_tokens:1000,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:1000,completion_tokens:100}};
  const storage={get:async key=>structuredClone(kv.get(key)),put:async (key,value)=>kv.set(key,structuredClone(value)),
    delete:async key=>kv.delete(key),setAlarm:async time=>{alarmTime=time;}};
  const authority=async request=>{
    state.accesses++;
    assert.equal(new URL(request.url).pathname,'/internal/team/ai/access');
    if(state.denialCode) return Response.json({error:state.denialCode},{status:403});
    if(state.denied) return Response.json({error:{code:'TEAM_POLICY_DENIED'}},{status:403});
    return ok({...actor,proof:state.proof});
  };
  const ctx={storage,waitUntil(){},exports:{RealtimeAuthority:{fetch:authority}}};
  const env={
    DB:db,
    BILLING_INTERNAL_SECRET:'billing-test',
    BillingInternal:{async fetch(req){
      const path=new URL(req.url).pathname;
      const action=path.split('/').at(-1);
      const key=req.headers.get('Idempotency-Key');
      if(!key || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) return Response.json({error:{code:'INVALID_REQUEST'}},{status:400});
      const body=await req.json();
      requests.push({key,action,body});
      assert.equal(req.headers.get('X-Molis-Internal-Secret'),'billing-test');
      assert.equal(body.owner.kind,'TENANT');
      assert.equal(body.owner.id,'t');
      assert.equal(body.actorUserId,'alice');
      if(state.fail[action]){
        const failure=state.fail[action];
        return Response.json({error:{code:failure.code}},{status:failure.status});
      }
      if(state.transportFail[action]){
        delete state.transportFail[action];
        throw Error('simulated transport failure');
      }
      if(state.malformedHold&&action==='holds'){
        state.malformedHold=false;
        return Response.json({data:{hold:{id:'hold'}}},{status:201});
      }
      if(receipts.has(key)){
        const previous=receipts.get(key);
        assert.deepEqual(previous.body,body);
        return Response.json(previous.value,{status:previous.status});
      }
      let value,status;
      if(action==='holds'){
        if(state.available && (state.rejectAgain || BigInt(body.amount)>BigInt(state.available))){
          return Response.json({data:{available:state.available},error:{code:'INSUFFICIENT_CREDITS'}},{status:402});
        }
        if(state.available) state.reserve=body.amount;
        assert.equal(body.amount,state.reserve);
        value={data:{hold:{id:'hold',referenceId:body.referenceId,reserved:state.reserve,
          expiresAt:body.expiresAt ?? body.occurredAt+180000,renewCount:0,settled:'0',released:'0'}}};
        status=201;
      } else if(action==='renew'){
        const sequence=Number(key.split('.').at(-1));
        assert.ok(Number.isSafeInteger(sequence)&&sequence>=1&&sequence<=15);
        value={data:{hold:{id:'hold',referenceId:body.referenceId,reserved:state.reserve,
          expiresAt:body.occurredAt+180000,renewCount:sequence,settled:'0',released:'0'}}};
        status=200;
      } else if(action==='settle'){
        assert.equal(body.mode,'CAP_TO_HOLD');
        assert.equal(typeof body.requestedUnits,'string');
        assert.ok(body.procurement&&typeof body.procurement==='object');
        const requested=BigInt(body.requestedUnits),reserved=BigInt(state.reserve);
        const billed=requested<reserved?requested:reserved,released=reserved-billed;
        events.push(['settle',body.requestedUnits]);
        value={data:{hold:{id:'hold',referenceId:body.referenceId,reserved:'0',
          settled:billed.toString(),released:released.toString()},procurement:body.procurement,reconciled:false}};
        status=200;
      } else return Response.json({error:{code:'NOT_FOUND'}},{status:404});
      receipts.set(key,{value,status,body});
      if(state.lose===action){state.lose=null;throw Error('simulated lost response');}
      return Response.json(value,{status});
    }},
    ManagedInference:{async fetch(req){
      if(new URL(req.url).pathname==='/quote'){
        state.quoteInput=await req.json();
        return ok({amount:state.reserve,pricingVersion:'v2026.12',model:'molis/deepseek-flash'});
      }
      state.runs++;
      state.runInput=await req.json();
      wake();
      if(state.waitForCancel) {
        await new Promise(resolve=>req.signal.addEventListener('abort',resolve,{once:true}));
        req.signal.throwIfAborted();
      }
      if(state.gate) await state.gate.promise;
      return ok({text:state.text ?? 'answer',configuredModel:'test-model',
        upstreamRequestId:'up-1',usage:state.usage});
    }},
  };
  let object=new TeamAIInvocation(ctx,env);
  env.TEAM_AI_INVOCATIONS={idFromName:key=>key,get:()=>object};
  const send=(body={requestId:'one',prompt:'p'},path='invoke',{signal}={})=>teamAI(
    new Request('https://example.test/v1/team/ai/'+path,{method:'POST',signal,
      headers:{Authorization:'Bearer alice','X-Molis-Team-Id':'t'},body:JSON.stringify(body)}),env,authority);
  return {send,state,requests,receipts,events,entered,db,sql,env,kv,
    object:()=>object,
    alarm:async()=>{alarmTime=undefined;await object.alarm();},alarmTime:()=>alarmTime,
    restart:()=>{object=new TeamAIInvocation(ctx,env);}};
}

test('team call persists the body-free voucher before content and settles CAP_TO_HOLD from it',async()=>{
  const f=fixture();
  const batch=f.db.batch.bind(f.db);
  f.db.batch=async statements=>{
    if(statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1,
        'voucher must exist before the content transaction');
      assert.equal(f.events.length,0,'settlement must follow content commit');
      f.events.push(['content',statements.length]);
    }
    return batch(statements);
  };
  const response=await f.send();
  assert.equal(response.status,200);
  assert.deepEqual(f.events.map(event=>event[0]),['content','settle']);
  const receipt=f.sql.prepare(`SELECT
    reference_id,usage_source,attribution,
    CAST(estimated_input_tokens AS TEXT) AS estimated_input_tokens,
    CAST(estimated_output_tokens AS TEXT) AS estimated_output_tokens,
    CAST(input_hit_tokens AS TEXT) AS input_hit_tokens,
    CAST(input_miss_tokens AS TEXT) AS input_miss_tokens,
    CAST(output_tokens AS TEXT) AS output_tokens,
    CAST(reserved_units AS TEXT) AS reserved_units,CAST(requested_units AS TEXT) AS requested_units,
    CAST(billed_units AS TEXT) AS billed_units,CAST(released_units AS TEXT) AS released_units,
    CAST(cost_micro_cny AS TEXT) AS cost_micro_cny
    FROM ai_billing_receipts`).get();
  assert.match(receipt.reference_id,/^ref_att_[0-9a-f]{32}$/u);
  assert.notEqual(receipt.reference_id,'one');
  assert.equal(receipt.usage_source,'OFFICIAL');
  assert.equal(receipt.attribution,'USER');
  assert.equal(receipt.reserved_units,RESERVED);
  assert.equal(receipt.requested_units,REQUESTED);
  assert.equal(receipt.billed_units,REQUESTED);
  assert.equal(receipt.released_units,RELEASED);
  assert.equal(receipt.cost_micro_cny,'2800');
  assert.equal(receipt.input_miss_tokens,'1000');
  assert.equal(receipt.output_tokens,'100');
  const ledger=f.sql.prepare(`SELECT status,attribution,CAST(held_credits AS TEXT) AS held,
    CAST(settled_credits AS TEXT) AS settled,CAST(released_credits AS TEXT) AS released
    FROM ai_usage_ledger`).get();
  assert.equal(ledger.status,'succeeded');
  assert.equal(ledger.attribution,'USER');
  assert.equal(ledger.held,RESERVED);
  assert.equal(ledger.settled,REQUESTED);
  assert.equal(ledger.released,RELEASED);
  assert.equal(f.requests.map(r=>r.action).join(','),'holds,settle');
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  assert.equal(f.requests[1].body.procurement.terminationReason,'NORMAL_COMPLETE');
  assert.equal(f.sql.prepare('SELECT termination_reason FROM ai_billing_receipts').get().termination_reason,'NORMAL_COMPLETE');
  assert.equal(f.sql.prepare('SELECT termination_reason FROM ai_usage_ledger').get().termination_reason,'NORMAL_COMPLETE');
  assert.equal(f.requests[1].body.procurement.attribution,'USER');
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,1);
});

test('dispatched cancellation before usage releases the full hold and records a user abort',async()=>{
  const f=fixture();
  f.state.waitForCancel=true;
  const pending=f.send();
  await f.entered;
  const stop=f.send({requestId:'one'},'cancel');
  assert.equal((await stop).status,200);
  assert.equal((await pending).status,409);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  const fact=f.requests[1].body.procurement;
  assert.equal(fact.terminationReason,'USER_ABORT');
  assert.equal(fact.attribution,'ZERO_COST');
  assert.equal(fact.faultReason,null);
  const row=ledgerRow(f);
  assert.equal(row.status,'cancelled');
  assert.equal(row.settled,'0');
  assert.equal(row.released,RESERVED);
});

test('cancelling after metering keeps the voucher charge and still writes no content or chunks',async()=>{
  const f=fixture();
  const controller=new AbortController();
  const prepare=f.env.DB.prepare.bind(f.env.DB);
  let aborted=false;
  f.env.DB.prepare=sql=>{
    const statement=prepare(sql);
    if(!aborted&&sql.includes('INSERT OR IGNORE INTO ai_billing_receipts')){
      return {bind:(...args)=>{
        const bound=statement.bind(...args);
        return {run:async()=>{
          const result=await bound.run();
          aborted=true;
          controller.abort();
          return result;
        }};
      }};
    }
    return statement;
  };
  const response=await f.send({requestId:'one',prompt:'p'},'invoke',{signal:controller.signal});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'TEAM_AI_CANCELLED');
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  const receipt=f.sql.prepare('SELECT usage_source,attribution FROM ai_billing_receipts').get();
  assert.equal(receipt.attribution,'USER');
  assert.equal(receipt.usage_source,'OFFICIAL');
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const ledger=f.sql.prepare('SELECT status,CAST(settled_credits AS TEXT) AS settled FROM ai_usage_ledger').get();
  assert.equal(ledger.status,'cancelled');
  assert.equal(ledger.settled,REQUESTED);
});

test('restart recovery with no voucher settles PLATFORM_FAULT zero-fee without re-calling the model',async()=>{
  const f=fixture();
  const now=Date.now();
  const identity={ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',requestId:'one'};
  const attemptId=await deriveAttemptId(identity);
  f.kv.set('op',{
    phase:'running',requestId:'one',referenceId:'one',attemptId,
    ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',owner:{kind:'TENANT',id:'t'},spaceKind:'team',
    envName:'unknown',proof,taskId:null,promptId:'general.chat',
    logicalModel:'molis/deepseek-flash',upstreamModel:'deepseek-flash',provider:'deepseek',pricingVersion:'v2026.12',
    estimatedInputTokens:'100',estimatedOutputTokens:'16384',effectiveMaxOutput:16384,
    holdAmount:RESERVED,holdReserved:RESERVED,holdId:'hold',
    startedAt:now-1000,occurredAt:now-1000,createdAt:now-1000,lastActivityAt:now-1000,renewSeq:0,
    failure:null,statusHint:null,errorCodeHint:null,
  });
  f.restart();
  assert.equal((await f.send()).status,503);
  assert.equal(f.state.runs,0);
  assert.deepEqual(f.requests.map(r=>r.action),['settle']);
  assert.equal(f.requests[0].body.requestedUnits,'0');
  assert.equal(f.requests[0].body.procurement.attribution,'PLATFORM_FAULT');
  assert.equal(f.requests[0].body.procurement.terminationReason,'UNKNOWN');
  assert.equal(f.requests[0].body.procurement.usageSource,'ZERO');
  const receipt=f.sql.prepare(`SELECT usage_source,attribution,CAST(requested_units AS TEXT) AS requested,
    CAST(released_units AS TEXT) AS released FROM ai_billing_receipts`).get();
  assert.equal(receipt.attribution,'PLATFORM_FAULT');
  assert.equal(receipt.usage_source,'ZERO');
  assert.equal(receipt.requested,'0');
  assert.equal(receipt.released,RESERVED);
  const ledger=f.sql.prepare(`SELECT status,error_code,attribution,CAST(settled_credits AS TEXT) AS settled,
    CAST(released_credits AS TEXT) AS released FROM ai_usage_ledger`).get();
  assert.equal(ledger.status,'upstream_error');
  assert.equal(ledger.attribution,'PLATFORM_FAULT');
  assert.equal(ledger.settled,'0');
  assert.equal(ledger.released,RESERVED);
  assert.equal((await f.send()).status,503);
  assert.deepEqual(f.requests.map(r=>r.action),['settle']);
  assert.equal(f.state.runs,0);
});

test('restart recovery with a voucher settles once and can return retained content without re-dispatch',async()=>{
  const f=fixture();
  const now=Date.now();
  const identity={ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',requestId:'one'};
  const attemptId=await deriveAttemptId(identity);
  const receipt=await writeBillingReceipt(f.db,{
    attemptId,requestId:'one',referenceId:'one',holdId:'hold',env:'unknown',
    ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',spaceKind:'team',taskId:null,promptId:'general.chat',
    provider:'deepseek',model:'molis/deepseek-flash',upstreamModel:'deepseek-flash',upstreamRequestId:'up-1',
    pricingVersion:'v2026.12',terminationReason:'NORMAL_COMPLETE',usageSource:'OFFICIAL',attribution:'USER',
    estimatedInputTokens:'100',estimatedOutputTokens:'16384',
    inputHitTokens:'0',inputMissTokens:'1000',outputTokens:'100',
    reservedUnits:RESERVED,requestedUnits:REQUESTED,billedUnits:REQUESTED,releasedUnits:RELEASED,
    costMicroCny:'2800',holdOverrunMicroCny:'0',abortRiskMicroCny:'0',
    faultReason:null,ttftMs:5,occurredAt:now-1000,now,
  });
  assert.equal(receipt.attribution,'USER');
  f.sql.prepare('INSERT INTO team_ai_results(reference,parts,model) VALUES(?,?,?)').run('one',1,'test-model');
  f.sql.prepare('INSERT INTO team_content_parts(payload,part,bytes) VALUES(?,?,?)')
    .run('one',0,new TextEncoder().encode('recovered answer'));
  f.kv.set('op',{
    phase:'running',requestId:'one',referenceId:'one',attemptId,
    ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',owner:{kind:'TENANT',id:'t'},spaceKind:'team',
    envName:'unknown',proof,taskId:null,promptId:'general.chat',
    logicalModel:'molis/deepseek-flash',upstreamModel:'deepseek-flash',provider:'deepseek',pricingVersion:'v2026.12',
    estimatedInputTokens:'100',estimatedOutputTokens:'16384',effectiveMaxOutput:16384,
    holdAmount:RESERVED,holdReserved:RESERVED,holdId:'hold',
    startedAt:now-1000,occurredAt:now-1000,createdAt:now-1000,lastActivityAt:now-1000,renewSeq:0,
    failure:null,statusHint:null,errorCodeHint:null,
  });
  f.restart();
  const response=await f.send();
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.text,'recovered answer');
  assert.equal(data.configuredModel,'test-model');
  assert.equal(f.state.runs,0);
  assert.deepEqual(f.requests.map(r=>r.action),['settle']);
  assert.equal(f.requests[0].body.requestedUnits,REQUESTED);
  assert.equal(f.requests[0].body.procurement.attribution,'USER');
  const ledger=f.sql.prepare(`SELECT status,CAST(settled_credits AS TEXT) AS settled,
    CAST(released_credits AS TEXT) AS released FROM ai_usage_ledger`).get();
  assert.equal(ledger.status,'succeeded');
  assert.equal(ledger.settled,REQUESTED);
  assert.equal(ledger.released,RELEASED);
  assert.equal((await f.send()).status,200);
  assert.equal(f.requests.length,1);
  assert.equal(f.state.runs,0);
});

test('cancelling while the content transaction is committing leaves no content and settles the voucher',async()=>{
  const f=fixture();
  const controller=new AbortController();
  const batch=f.db.batch.bind(f.db);
  f.db.batch=async statements=>{
    if(statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))&&!controller.signal.aborted){
      controller.abort();
    }
    return batch(statements);
  };
  const response=await f.send({requestId:'one',prompt:'p'},'invoke',{signal:controller.signal});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'TEAM_AI_CANCELLED');
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
});

test('revoked content cannot be recovered by duplicate calls, expiry or immediate rejoining',async()=>{
  const f=fixture();
  // Folded from server/tests/team-ai.test.mjs: multi-chunk UTF-8 payload, ledger forbidden status, and restart replay check.
  f.state.text='文'.repeat(200000);
  const batch=f.db.batch.bind(f.db);
  f.db.batch=async statements=>{
    if(statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','membership');
    }
    return batch(statements);
  };
  assert.equal((await f.send()).status,403);
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const receiptRows=f.sql.prepare('SELECT reference_id,usage_source,attribution,requested_units FROM ai_billing_receipts').all();
  assert.equal(receiptRows.length,1);
  assert.equal(receiptRows[0].attribution,'USER');
  assert.equal(BigInt(receiptRows[0].requested_units),BigInt(REQUESTED));
  const ledgerRows=f.sql.prepare('SELECT status,attribution,settled_credits FROM ai_usage_ledger').all();
  assert.equal(ledgerRows.length,1);
  assert.equal(ledgerRows[0].status,'forbidden');
  assert.equal(BigInt(ledgerRows[0].settled_credits),BigInt(REQUESTED));
  f.restart();
  assert.equal((await f.send()).status,403);
  assert.equal(f.requests.length,2);
  assert.equal(f.state.runs,1);
  f.state.proof={space:'s',userId:'alice',versions:{membership:1,write:0}};
  const rejoined=await f.send();
  assert.equal(rejoined.status,403);
  assert.deepEqual(await rejoined.json(),{error:'TEAM_ACCESS_CHANGED'});
  assert.equal(f.requests.length,2);
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  await f.object().expire(f.kv.get('op'));
  const expired=await f.send();
  assert.equal(expired.status,410);
  assert.deepEqual(await expired.json(),{error:'TEAM_AI_RESULT_EXPIRED'});
  assert.equal(f.requests.length,2);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
});

test('team hold renews through 60s sequence keys, replays lost renewals and alerts at the 900s cap without killing the call',async()=>{
  const f=fixture();
  const gate=Promise.withResolvers();
  f.state.gate=gate;
  f.state.text='renewed answer';
  const pending=f.send({requestId:'renew',prompt:'p'});
  await f.entered;
  const state=f.kv.get('op');
  assert.equal(state.phase,'running');
  const reference=state.referenceId;
  const now=Date.now();
  state.createdAt=now-60_000;
  await f.object().keepAliveTick(state);
  assert.equal(f.kv.get('op').renewSeq,1);
  assert.deepEqual(f.requests.filter(r=>r.action==='renew').map(r=>r.key),[reference+'.renew.1']);
  assert.equal(f.requests.find(r=>r.action==='renew').body.referenceId,reference);
  assert.deepEqual(Object.keys(f.requests.find(r=>r.action==='renew').body).sort(),
    ['actorUserId','callingService','occurredAt','owner','product','referenceId']);

  f.state.lose='renew';
  Object.assign(state,{renewSeq:1,createdAt:now-120_000});
  await f.object().keepAliveTick(state);
  assert.equal(f.kv.get('op').renewSeq,1);
  assert.ok(f.kv.get('op').renewPending,'pending renewal is persisted for exact replay');
  const lost=f.requests.filter(r=>r.action==='renew');
  assert.equal(lost.length,2);
  assert.equal(lost[1].key,reference+'.renew.2');
  await f.object().keepAliveTick(state);
  assert.equal(f.kv.get('op').renewSeq,2);
  assert.equal(f.kv.get('op').renewPending,undefined);
  const attempts=f.requests.filter(r=>r.action==='renew');
  assert.equal(attempts.length,3);
  assert.deepEqual(attempts[1],attempts[2]);

  const logs=[];
  const originalLog=console.log;
  console.log=(...args)=>logs.push(args.join(' '));
  try{
    Object.assign(state,{renewSeq:15,createdAt:now-10});
    await f.object().keepAliveTick(state);
  } finally { console.log=originalLog; }
  assert.equal(f.kv.get('op').renewSeq,15);
  assert.equal(f.requests.filter(r=>r.action==='renew').length,3);
  assert.equal(f.kv.get('op').holdLimitAlerted,true);
  assert.ok(logs.some(line=>line.includes('ai.gateway.hold.renewal_limit')),'alert is logged at the renewal cap');
  gate.resolve();
  const response=await pending;
  assert.equal(response.status,200);
  assert.equal((await response.json()).text,'renewed answer');
  assert.deepEqual(f.requests.filter(r=>r.action==='settle').map(r=>r.body.requestedUnits),[REQUESTED]);
});

test('a content commit failure after metering still settles the voucher once without leaking content',async()=>{
  const f=fixture();
  const originalBatch=f.db.batch.bind(f.db);
  let failed=false;
  f.db.batch=async statements=>{
    if(!failed&&statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      failed=true;
      throw new Error('simulated content commit failure');
    }
    return originalBatch(statements);
  };
  const response=await f.send();
  assert.equal(response.status,503);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,'0');
  const fact=f.requests[1].body.procurement;
  assert.deepEqual([fact.terminationReason,fact.attribution,fact.costMicroCny,fact.meteringStatus],
    ['PLATFORM_FAULT','PLATFORM_FAULT','2800','CONFIRMED']);
  assert.equal(ledgerRow(f).released,RESERVED);
  const ledger=f.sql.prepare('SELECT status,CAST(settled_credits AS TEXT) AS settled FROM ai_usage_ledger').get();
  assert.equal(ledger.status,'upstream_error');
  assert.equal(ledger.settled,'0');
  assert.equal((await f.send()).status,503);
  assert.equal(f.requests.length,2);
  assert.equal(f.state.runs,1);
});

test('cancel after content commit before settlement rolls back content and settles the voucher once',async()=>{
  const f=fixture();
  const controller=new AbortController();
  const batch=f.db.batch.bind(f.db);
  let committed=false;
  f.db.batch=async statements=>{
    const result=await batch(statements);
    if(!committed&&statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      committed=true;
      assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,1);
      controller.abort();
    }
    return result;
  };
  const response=await f.send({requestId:'one',prompt:'p'},'invoke',{signal:controller.signal});
  assert.equal(committed,true);
  assert.equal(response.status,409);
  assert.deepEqual(await response.json(),{error:'TEAM_AI_CANCELLED'});
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  const receipt=f.sql.prepare(`SELECT usage_source,attribution,CAST(requested_units AS TEXT) AS requested
    FROM ai_billing_receipts`).get();
  assert.equal(receipt.usage_source,'OFFICIAL');
  assert.equal(receipt.attribution,'USER');
  assert.equal(receipt.requested,REQUESTED);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'cancelled');
  assert.equal(ledger.attribution,'USER');
  assert.equal(ledger.held,RESERVED);
  assert.equal(ledger.settled,REQUESTED);
  assert.equal(ledger.released,RELEASED);
  assert.equal((await f.send()).status,409);
  assert.equal(f.requests.length,2);
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  await f.object().expire(f.kv.get('op'));
  assert.equal((await f.send()).status,410);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
});

test('revocation observed after content commit rolls back content and cannot be restored by replay or rejoin',async()=>{
  const f=fixture();
  const batch=f.db.batch.bind(f.db);
  let revoked=false;
  f.db.batch=async statements=>{
    const result=await batch(statements);
    if(!revoked&&statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      revoked=true;
      assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,1);
      f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','membership');
    }
    return result;
  };
  const response=await f.send();
  assert.equal(revoked,true);
  assert.equal(response.status,403);
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  const receipt=f.sql.prepare(`SELECT usage_source,attribution,CAST(requested_units AS TEXT) AS requested
    FROM ai_billing_receipts`).get();
  assert.equal(receipt.usage_source,'OFFICIAL');
  assert.equal(receipt.attribution,'USER');
  assert.equal(receipt.requested,REQUESTED);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'forbidden');
  assert.equal(ledger.attribution,'USER');
  assert.equal(ledger.held,RESERVED);
  assert.equal(ledger.settled,REQUESTED);
  assert.equal(ledger.released,RELEASED);
  assert.equal((await f.send()).status,403);
  assert.equal(f.requests.length,2);
  assert.equal(f.state.runs,1);
  f.state.proof={space:'s',userId:'alice',versions:{membership:1,write:0}};
  const rejoined=await f.send();
  assert.equal(rejoined.status,403);
  assert.deepEqual(await rejoined.json(),{error:'TEAM_ACCESS_CHANGED'});
  assert.equal(f.requests.length,2);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  await f.object().expire(f.kv.get('op'));
  assert.equal((await f.send()).status,410);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
});

test('authority denial after content commit rolls back content and keeps the single settlement',async()=>{
  const f=fixture();
  const batch=f.db.batch.bind(f.db);
  let denied=false;
  f.db.batch=async statements=>{
    const result=await batch(statements);
    if(!denied&&statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))){
      denied=true;
      f.state.denied=true;
    }
    return result;
  };
  const response=await f.send();
  assert.equal(denied,true);
  assert.equal(response.status,403);
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'forbidden');
  assert.equal(ledger.settled,REQUESTED);
  assert.equal((await f.send()).status,403);
  assert.equal(f.requests.length,2);
  assert.equal(f.state.runs,1);
});

test('cancellation observed during settlement rolls back content and keeps the single CAP_TO_HOLD closure',async()=>{
  const f=fixture();
  const controller=new AbortController();
  const original=f.env.BillingInternal.fetch;
  let gated=false;
  f.env.BillingInternal.fetch=async req=>{
    const response=await original(req);
    if(!gated&&new URL(req.url).pathname.endsWith('/settle')){
      gated=true;
      controller.abort();
    }
    return response;
  };
  const response=await f.send({requestId:'one',prompt:'p'},'invoke',{signal:controller.signal});
  assert.equal(gated,true);
  assert.equal(response.status,409);
  assert.deepEqual(await response.json(),{error:'TEAM_AI_CANCELLED'});
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'cancelled');
  assert.equal(ledger.settled,REQUESTED);
  assert.equal((await f.send()).status,409);
  assert.equal(f.requests.length,2);
});

test('revocation observed during settlement rolls back content and keeps the single CAP_TO_HOLD closure',async()=>{
  const f=fixture();
  const original=f.env.BillingInternal.fetch;
  let revoked=false;
  f.env.BillingInternal.fetch=async req=>{
    const response=await original(req);
    if(!revoked&&new URL(req.url).pathname.endsWith('/settle')){
      revoked=true;
      f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','membership');
    }
    return response;
  };
  const response=await f.send();
  assert.equal(revoked,true);
  assert.equal(response.status,403);
  assert.equal(f.state.runs,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'forbidden');
  assert.equal(ledger.settled,REQUESTED);
  assert.equal((await f.send()).status,403);
  assert.equal(f.requests.length,2);
});

test('malformed 201 hold payload stays on the original hold key and never opens a second hold',async()=>{
  const f=fixture();
  f.state.malformedHold=true;
  assert.equal((await f.send()).status,503);
  assert.equal(f.kv.get('op').phase,'reserve');
  const attempts=f.requests.filter(r=>r.action==='holds');
  assert.equal(attempts.length,1);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,0);
  f.restart();
  await f.alarm();
  const replay=f.requests.filter(r=>r.action==='holds');
  assert.equal(replay.length,2);
  assert.deepEqual(replay[1],replay[0]);
  assert.equal(f.state.runs,0);
  const receipt=f.sql.prepare(`SELECT usage_source,attribution FROM ai_billing_receipts`).get();
  assert.equal(receipt.usage_source,'ZERO');
  assert.equal(receipt.attribution,'PLATFORM_FAULT');
  const settle=f.requests.find(r=>r.action==='settle');
  assert.equal(settle.body.mode,'CAP_TO_HOLD');
  assert.equal(settle.body.requestedUnits,'0');
  assert.equal(settle.body.procurement.attribution,'PLATFORM_FAULT');
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'upstream_error');
  assert.equal(ledger.attribution,'PLATFORM_FAULT');
  assert.equal(ledger.settled,'0');
  assert.equal(ledger.released,RESERVED);
  assert.equal(f.kv.get('op').phase,'done');
});

test('deterministic reserve 400 and 409 record zero-fee terminal ledgers and stop hold replay',async t=>{
  for(const [status,code] of [[400,'INVALID_REQUEST'],[409,'VERSION_CONFLICT']]) await t.test(`direct ${status}`,async()=>{
    const f=fixture();
    f.state.fail.holds={status,code};
    const response=await f.send();
    assert.equal(response.status,status);
    assert.deepEqual(await response.json(),{error:code});
    assert.equal(f.state.runs,0);
    assert.deepEqual(f.requests.map(r=>r.action),['holds']);
    const ledger=ledgerRow(f);
    assert.equal(ledger.status,'upstream_error');
    assert.equal(ledger.error_code,code);
    assert.equal(ledger.attribution,'ZERO_COST');
    assert.equal(ledger.usage_source,'ZERO');
    assert.equal(ledger.held,'0');
    assert.equal(ledger.settled,'0');
    assert.equal(ledger.released,'0');
    assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,0);
    assert.equal(f.kv.get('op').phase,'done');
    f.restart();
    await f.alarm();
    await f.alarm();
    assert.deepEqual(f.requests.map(r=>r.action),['holds']);
    assert.equal((await f.send()).status,status);
    assert.equal(f.requests.length,1);
  });
  for(const [status,code] of [[400,'INVALID_REQUEST'],[409,'IDEMPOTENCY_CONFLICT']]) await t.test(`alarm replay ${status}`,async()=>{
    const f=fixture();
    f.state.transportFail.holds=true;
    assert.equal((await f.send()).status,503);
    assert.deepEqual(f.requests.map(r=>r.action),['holds']);
    f.state.fail.holds={status,code};
    f.restart();
    await f.alarm();
    const attempts=f.requests.filter(r=>r.action==='holds');
    assert.equal(attempts.length,2);
    assert.deepEqual(attempts[1],attempts[0]);
    const ledger=ledgerRow(f);
    assert.equal(ledger.status,'upstream_error');
    assert.equal(ledger.error_code,code);
    assert.equal(ledger.attribution,'ZERO_COST');
    assert.equal(ledger.usage_source,'ZERO');
    assert.equal(ledger.held,'0');
    assert.equal(ledger.settled,'0');
    assert.equal(ledger.released,'0');
    assert.equal(f.kv.get('op').phase,'done');
    await f.alarm();
    assert.equal(f.requests.filter(r=>r.action==='holds').length,2);
    assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,0);
  });
});

test('deterministic settle 400 402 403 409 record settle_failed terminal ledgers and stop settle replay',async t=>{
  for(const [status,code] of [[400,'INVALID_REQUEST'],[402,'SETTLE_INSUFFICIENT_CREDITS'],[403,'FORBIDDEN'],[409,'IDEMPOTENCY_CONFLICT']]) await t.test(`direct ${status}`,async()=>{
    const f=fixture();
    f.state.fail.settle={status,code};
    const response=await f.send();
    assert.equal(response.status,status);
    assert.deepEqual(await response.json(),{error:code});
    assert.equal(f.state.runs,1);
    assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
    assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
    assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
    const ledger=ledgerRow(f);
    assert.equal(ledger.status,'settle_failed');
    assert.equal(ledger.error_code,code);
    assert.equal(ledger.attribution,'USER');
    assert.equal(ledger.usage_source,'OFFICIAL');
    assert.equal(ledger.held,RESERVED);
    assert.equal(ledger.settled,REQUESTED);
    assert.equal(ledger.released,RELEASED);
    assert.equal(f.kv.get('op').phase,'done');
    f.restart();
    await f.alarm();
    assert.equal(f.requests.filter(r=>r.action==='settle').length,1);
    assert.equal((await f.send()).status,status);
    assert.equal(f.requests.filter(r=>r.action==='settle').length,1);
  });
  for(const [status,code] of [[400,'INVALID_REQUEST'],[402,'SETTLE_INSUFFICIENT_CREDITS'],[403,'FORBIDDEN'],[409,'VERSION_CONFLICT']]) await t.test(`alarm replay ${status}`,async()=>{
    const f=fixture();
    f.state.transportFail.settle=true;
    assert.equal((await f.send()).status,503);
    assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
    assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
    f.state.fail.settle={status,code};
    f.restart();
    await f.alarm();
    assert.equal(f.requests.filter(r=>r.action==='settle').length,2);
    const ledger=ledgerRow(f);
    assert.equal(ledger.status,'settle_failed');
    assert.equal(ledger.error_code,code);
    assert.equal(ledger.settled,REQUESTED);
    assert.equal(ledger.released,RELEASED);
    assert.equal(f.kv.get('op').phase,'done');
    await f.alarm();
    assert.equal(f.requests.filter(r=>r.action==='settle').length,2);
    assert.equal((await f.send()).status,status);
    assert.equal(f.requests.filter(r=>r.action==='settle').length,2);
  });
});

test('alarm recovery deletes content revoked after commit before crash and settles the voucher as forbidden',async()=>{
  const f=fixture();
  const now=Date.now();
  const identity={ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',requestId:'one'};
  const attemptId=await deriveAttemptId(identity);
  const receipt=await writeBillingReceipt(f.db,{
    attemptId,requestId:'one',referenceId:'one',holdId:'hold',env:'unknown',
    ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',spaceKind:'team',taskId:null,promptId:'general.chat',
    provider:'deepseek',model:'molis/deepseek-flash',upstreamModel:'deepseek-flash',upstreamRequestId:'up-1',
    pricingVersion:'v2026.12',terminationReason:'NORMAL_COMPLETE',usageSource:'OFFICIAL',attribution:'USER',
    estimatedInputTokens:'100',estimatedOutputTokens:'16384',
    inputHitTokens:'0',inputMissTokens:'1000',outputTokens:'100',
    reservedUnits:RESERVED,requestedUnits:REQUESTED,billedUnits:REQUESTED,releasedUnits:RELEASED,
    costMicroCny:'2800',holdOverrunMicroCny:'0',abortRiskMicroCny:'0',
    faultReason:null,ttftMs:5,occurredAt:now-1000,now,
  });
  assert.equal(receipt.attribution,'USER');
  f.sql.prepare('INSERT INTO team_ai_results(reference,parts,model) VALUES(?,?,?)').run('one',1,'test-model');
  f.sql.prepare('INSERT INTO team_content_parts(payload,part,bytes) VALUES(?,?,?)')
    .run('one',0,new TextEncoder().encode('revoked answer'));
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,1);
  // Revocation lands after the body commit but before postCommitAccess, then the process crashes.
  f.sql.prepare('INSERT INTO team_revocations(space,user_id,scope,version) VALUES(?,?,?,1)').run('s','alice','membership');
  f.kv.set('op',{
    phase:'running',requestId:'one',referenceId:'one',attemptId,
    ownerKind:'TENANT',ownerId:'t',actorUserId:'alice',owner:{kind:'TENANT',id:'t'},spaceKind:'team',
    envName:'unknown',proof,taskId:null,promptId:'general.chat',
    logicalModel:'molis/deepseek-flash',upstreamModel:'deepseek-flash',provider:'deepseek',pricingVersion:'v2026.12',
    estimatedInputTokens:'100',estimatedOutputTokens:'16384',effectiveMaxOutput:16384,
    holdAmount:RESERVED,holdReserved:RESERVED,holdId:'hold',
    startedAt:now-1000,occurredAt:now-1000,createdAt:now-1000,lastActivityAt:now-1000,renewSeq:0,
    failure:null,statusHint:null,errorCodeHint:null,
  });
  f.restart();
  await f.alarm();
  assert.equal(f.state.runs,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,1);
  assert.deepEqual(f.requests.map(r=>r.action),['settle']);
  assert.equal(f.requests[0].body.requestedUnits,REQUESTED);
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'forbidden');
  assert.equal(ledger.error_code,'TEAM_ACCESS_CHANGED');
  assert.equal(ledger.attribution,'USER');
  assert.equal(ledger.usage_source,'OFFICIAL');
  assert.equal(ledger.held,RESERVED);
  assert.equal(ledger.settled,REQUESTED);
  assert.equal(ledger.released,RELEASED);
  assert.equal(f.kv.get('op').phase,'done');
  assert.deepEqual(f.kv.get('op').failure,{status:403,code:'TEAM_ACCESS_CHANGED'});
  const replay=await f.send();
  assert.equal(replay.status,403);
  assert.deepEqual(await replay.json(),{error:'TEAM_ACCESS_CHANGED'});
  assert.equal(f.requests.length,1);
  assert.equal(f.state.runs,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_content_parts').get().n,0);
});

test('transient ledger failure while recording hold refusal keeps reserve and alarm retries to terminal',async()=>{
  const f=fixture();
  f.state.fail.holds={status:400,code:'INVALID_REQUEST'};
  const originalPrepare=f.env.DB.prepare.bind(f.env.DB);
  let failures=1;
  f.env.DB.prepare=sql=>{
    const statement=originalPrepare(sql);
    if(failures>0&&sql.includes('INSERT OR IGNORE INTO ai_usage_ledger')){
      return {bind:()=>({run:async()=>{
        failures--;
        throw new Error('simulated transient D1 failure');
      }})};
    }
    return statement;
  };
  const first=await f.send();
  assert.equal(first.status,503);
  assert.equal(f.state.runs,0);
  assert.deepEqual(f.requests.map(r=>r.action),['holds']);
  assert.equal(f.kv.get('op').phase,'reserve');
  assert.equal(f.kv.get('op').failure,null);
  assert.ok(Number.isSafeInteger(f.alarmTime()),'alarm remains scheduled while reserve retries');
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_usage_ledger').get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_billing_receipts').get().n,0);
  f.restart();
  await f.alarm();
  const ledger=ledgerRow(f);
  assert.equal(ledger.status,'upstream_error');
  assert.equal(ledger.error_code,'INVALID_REQUEST');
  assert.equal(ledger.attribution,'ZERO_COST');
  assert.equal(ledger.usage_source,'ZERO');
  assert.equal(ledger.held,'0');
  assert.equal(ledger.settled,'0');
  assert.equal(ledger.released,'0');
  assert.deepEqual(f.requests.map(r=>r.action),['holds','holds']);
  assert.equal(f.kv.get('op').phase,'done');
  await f.alarm();
  assert.equal(f.requests.length,2);
});

test('team summary reduces only output and retries a single hold',async()=>{
  for(const [available,rejectAgain,count] of [['10000000',false,2],['1',false,1],['10000000',true,2]]){
    const f=fixture();
    Object.assign(f.state,{reserve:'50000000',available,rejectAgain});
    const body={requestId:'budget',prompt:'完整输入'.repeat(200),system:'system',maxOutputTokens:4096};
    const response=await f.send(body);
    const success=count===2&&!rejectAgain;
    assert.equal(response.status,success?200:402);
    const holds=f.requests.filter(r=>r.action==='holds');
    assert.equal(holds.length,count);
    if(count===2) assert.equal(holds[1].key,holds[0].body.referenceId+'.reduced');
    assert.equal(f.state.runs,success?1:0);
    assert.equal(f.requests.filter(r=>r.action==='settle').length,success?1:0);
    if(success){
      assert.equal(f.state.runInput.prompt,body.prompt);
      assert.equal(f.state.runInput.system,body.system);
      assert.ok(f.state.runInput.maxOutputTokens>=512&&f.state.runInput.maxOutputTokens<4096);
      assert.equal(ledgerRow(f).settled,REQUESTED);
    } else assert.equal(f.receipts.size,0);
  }
});

test('lost reduced hold is recovered with the persisted amount and key',async()=>{
  const f=fixture();
  Object.assign(f.state,{reserve:'50000000',available:'10000000',lose:'holds'});
  assert.equal((await f.send()).status,503);
  const saved=f.kv.get('op');
  assert.ok(saved.holdRequest.key.endsWith('.reduced'));
  assert.equal(saved.holdRequest.body.amount,saved.holdAmount);
  assert.ok(saved.effectiveMaxOutput<4096);
  f.restart();
  await f.alarm();
  const holds=f.requests.filter(r=>r.action==='holds');
  assert.equal(holds.length,3);
  assert.deepEqual(holds[1],holds[2]);
  assert.equal(f.state.runs,0);
  assert.equal(ledgerRow(f).settled,'0');
});

for (const change of ['seat', 'project', 'regrant']) {
  test('final admission invalidates only the completed summary on '+change, async()=>{
    const f=fixture();
    const other={requestId:'other',prompt:'other'};
    assert.equal((await f.send(other)).status,200);
    const reference=f.kv.get('op').reference;
    f.kv.clear(); // A distinct request has its own object storage but shares D1.
    f.env.TEAM_AI_INVOCATIONS.get=()=>({
      async fetch(request) {
        const response=await f.object().fetch(request);
        if(response.ok && new URL(request.url).pathname==='/invoke'){
          assert.equal(f.kv.get('op').phase,'done');
          if(change==='regrant') f.state.proof={...proof,versions:{...proof.versions,membership:1}};
          else f.state.denialCode=change==='seat'?'TEAM_AI_SEAT_REQUIRED':'TEAM_PROJECT_DENIED';
        }
        return response;
      },
    });
    const result=await f.send({requestId:'late-'+change,prompt:'private'});
    assert.equal(result.status,403);
    assert.doesNotMatch(await result.text(),/answer/u);
    for(const table of ['team_ai_results','team_content_parts']){
      assert.equal(f.sql.prepare('SELECT count(*) AS n FROM '+table).get().n,1);
    }
    assert.equal(f.sql.prepare('SELECT reference FROM team_ai_results').get().reference,reference);
    f.state.denialCode=null;
    f.restart();
    assert.equal((await f.send({requestId:'late-'+change,prompt:'private'})).status,403);
    assert.equal(f.state.runs,2);
    const row=f.sql.prepare('SELECT CAST(settled_credits AS TEXT) AS settled, CAST(released_credits AS TEXT) AS released FROM ai_usage_ledger WHERE request_id=?').get('late-'+change);
    assert.equal(row.settled,REQUESTED);
    assert.equal(row.released,RELEASED);
    assert.deepEqual(f.requests.filter(r=>r.action==='settle').map(r=>r.body.requestedUnits),[REQUESTED,REQUESTED]);
  });
}

for (const managed of [true,false]) {
  for (const late of ['success','failure']) {
    test('cancel hung 200 body independently, managed=' + managed + ', late=' + late, {timeout:3000}, async t => {
      const f=fixture();
      const reading=Promise.withResolvers();
      let upstream, transport, calls=0;
      function hang(signal) {
        calls++;
        transport=signal;
        return new Response(new ReadableStream({
          start(controller){ upstream=controller; },
          pull(){ reading.resolve(); },
        },{highWaterMark:0}));
      }
      if(managed){
        const original=f.env.ManagedInference.fetch;
        f.env.ManagedInference.fetch=req=>new URL(req.url).pathname==='/quote' ? original(req) : hang(req.signal);
      } else {
        const {internalQuote}=await import('../src/ai-gateway/router.mjs');
        f.state.reserve=(await internalQuote(f.env,{prompt:'p'})).amount;
        delete f.env.ManagedInference;
        f.env.DEEPSEEK_API_KEY='test';
        f.env.fetchImpl=async (_,init)=>hang(init.signal);
      }
      const pending=f.send();
      await Promise.race([reading.promise,pending.then(r=>assert.fail('invoke ended before body read: '+r.status))]);
      assert.equal(f.kv.get('op').phase,'running');
      assert.deepEqual(f.requests.map(r=>r.action),['holds']);
      const replay=f.send();
      const stop=f.send({requestId:'one'},'cancel');
      assert.deepEqual((await Promise.all([stop,pending,replay])).map(r=>r.status),[200,409,409]);
      assert.equal(transport.aborted,true);
      assert.equal(f.kv.get('op').phase,'done');
      assert.equal(f.kv.get('op').terminationReason,'USER_ABORT');
      assert.equal(ledgerRow(f).status,'cancelled');
      assert.equal(ledgerRow(f).released,f.requests[0].body.amount);
      assert.equal(f.requests[1].body.procurement.terminationReason,'USER_ABORT');
      assert.equal(f.requests[1].body.procurement.usageSource,'ZERO');
      assert.equal(f.requests[1].body.requestedUnits,'0');
      if(late==='success'){
        const value=managed ? {text:'late'} : {choices:[{message:{content:'late'}}]};
        upstream.enqueue(new TextEncoder().encode(JSON.stringify({...value,usage:f.state.usage})));
        upstream.close();
      } else upstream.error(Error('late failure'));
      await new Promise(resolve=>setImmediate(resolve));
      f.restart();
      await f.alarm();
      assert.equal((await f.send()).status,409);
      assert.equal(calls,1);
      assert.equal(f.sql.prepare('SELECT termination_reason FROM ai_billing_receipts').get().termination_reason,'USER_ABORT');
      assert.equal(f.sql.prepare('SELECT termination_reason FROM ai_usage_ledger').get().termination_reason,'USER_ABORT');
      assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
      assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
      assert.equal(f.sql.prepare('SELECT count(*) AS n FROM ai_usage_ledger').get().n,1);
    });
  }
}

for (const managed of [false,true]) for (const mode of ['headers','body','control','cancel','cancelLost','reverse','only']) {
  test('team transport order '+mode+' managed='+managed,{timeout:4000},async t=>{
    const f=fixture();
    const client=new AbortController();
    const seen=Promise.withResolvers();
    const resume=Promise.withResolvers();
    const stopping=mode==='reverse'||mode==='only';
    const lost=mode==='cancelLost';
    if(lost) f.state.lose='settle';
    let calls=0, hits=0, transport;
    const {createServer}=await import('node:http');
    let peer;
    const server=createServer((req,res)=>{
      hits++;
      peer=res;
      if(stopping){
        seen.resolve();
        return;
      }
      res.writeHead(mode==='body'?200:503);
      res.write('{"text":');
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{
      resume.resolve();
      server.close();
      server.closeAllConnections();
    });
    const native=globalThis.fetch;
    function issue(signal){
      calls++;
      transport=signal;
      const pending=native('http://127.0.0.1:'+server.address().port,{signal});
      pending.then(response=>{
        assert.equal(signal.aborted,false);
        if(mode==='body'){
          const method=managed?'json':'text';
          const read=response[method].bind(response);
          response[method]=()=>{
            const body=read();
            body.catch(error=>{
              assert.equal(signal.aborted,false);
              t.diagnostic(method+' rejected '+error.message);
              client.abort();
            });
            peer.destroy();
            return body;
          };
        } else if(mode==='headers'){
          queueMicrotask(()=>client.abort());
        } else if(mode==='cancel'||lost){
          const dispose=response.body.cancel.bind(response.body);
          response.body.cancel=async ()=>{
            await dispose();
            seen.resolve(signal);
            await resume.promise;
          };
        } else peer.end();
      },error=>{ assert.ok(stopping); assert.equal(error, signal.reason); });
      return pending;
    }
    if(managed){
      const quote=f.env.ManagedInference.fetch;
      f.env.ManagedInference.fetch=req=>req.url.endsWith('/quote')?quote(req):issue(req.signal);
    } else {
      const {internalQuote}=await import('../src/ai-gateway/router.mjs');
      f.state.reserve=(await internalQuote(f.env,{prompt:'p'})).amount;
      delete f.env.ManagedInference;
      f.env.DEEPSEEK_API_KEY='test';
      f.env.fetchImpl=(url,init)=>{
        assert.ok(url.endsWith('/chat/completions'));
        assert.equal(JSON.parse(init.body).stream,false);
        return issue(init.signal);
      };
    }
    const pending=f.send(undefined,'invoke',{signal:client.signal});
    if(stopping){
      await Promise.race([seen.promise,pending.then(()=>assert.fail('ended before dispatch'))]);
      assert.equal(transport.aborted,false);
      client.abort();
      assert.equal(transport.aborted,true);
      if(mode==='reverse') peer.destroy();
    }
    if(mode==='cancel'||lost){
      const signal=await Promise.race([seen.promise,pending.then(()=>assert.fail('ended before disposal'))]);
      assert.equal(signal.aborted,false);
      assert.equal(f.kv.get('op').phase,'running');
      assert.equal((await f.send({requestId:'one'},'cancel')).status,200);
      assert.equal(signal.aborted,true);
      resume.resolve();
    }
    const response=await pending;
    const expected=stopping?'USER_ABORT':'UPSTREAM_ERROR';
    const status=stopping?409:503;
    t.diagnostic(JSON.stringify({status:response.status,reason:f.kv.get('op').terminationReason,calls}));
    f.restart();
    await f.alarm();
    assert.equal((await f.send()).status,status);
    assert.equal(response.status,status);
    assert.equal(hits,1);
    assert.equal(transport.aborted,mode!=='control');
    assert.equal(calls,1);
    assert.deepEqual(f.requests.map(r=>r.action),lost?['holds','settle','settle']:['holds','settle']);
    if(lost) assert.deepEqual(f.requests[2],f.requests[1]);
    assert.equal(ledgerRow(f).status,stopping?'cancelled':'upstream_error');
    assert.equal(f.events.length,1);
    assert.equal(f.requests[1].body.procurement.terminationReason,expected);
    assert.equal(f.requests[1].body.requestedUnits,'0');
    assert.equal(ledgerRow(f).released,f.state.reserve);
    for(const table of ['ai_billing_receipts','ai_usage_ledger']){
      assert.deepEqual(f.sql.prepare('SELECT termination_reason FROM '+table).all().map(r=>r.termination_reason),[expected]);
    }
  });
}

test('managed failure with confirmed input preserves the charge across lost settlement and restart', async () => {
  const f=fixture();
  f.state.text='';
  f.state.usage={prompt_tokens:100, prompt_cache_hit_tokens:0, completion_tokens:0};
  f.state.lose='settle';
  assert.equal((await f.send()).status,503);
  f.restart();
  await f.alarm();
  assert.equal((await f.send()).status,503);
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle','settle']);
  assert.deepEqual(f.requests[1],f.requests[2]);
  assert.equal(f.events.length,1);
  const row=ledgerRow(f);
  assert.deepEqual([row.status,row.attribution,row.usage_source,row.settled,row.released],
    ['upstream_error','USER','OFFICIAL','230000','4770000']);
  assert.equal(f.requests[1].body.procurement.terminationReason,'UPSTREAM_ERROR');
  assert.equal(f.requests[1].body.procurement.meteringStatus,'CONFIRMED');
  for (const table of ['ai_billing_receipts','ai_usage_ledger']) {
    const evidence=f.sql.prepare('SELECT metering_status,usage_evidence FROM '+table).get();
    assert.deepEqual({...evidence},{metering_status:'CONFIRMED',usage_evidence:'VVVV'});
  }
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,0);
});

for (const managed of [false,true]) {
  test('HTTP 503 with a partial input receipt charges only confirmed spend, managed='+managed,async()=>{
    const f=fixture();
    const failure=()=>Response.json({usage:{prompt_tokens:100,prompt_cache_hit_tokens:0}},{status:503});
    if(managed){
      const quote=f.env.ManagedInference.fetch;
      f.env.ManagedInference.fetch=req=>req.url.endsWith('/quote')?quote(req):failure();
    }else{
      const {internalQuote}=await import('../src/ai-gateway/router.mjs');
      f.state.reserve=(await internalQuote(f.env,{prompt:'p'})).amount;
      delete f.env.ManagedInference;
      f.env.DEEPSEEK_API_KEY='test';
      f.env.fetchImpl=failure;
    }
    f.state.lose='settle';
    assert.equal((await f.send()).status,503);
    f.restart();
    await f.alarm();
    const replay=await f.send();
    assert.equal(replay.status,503);
    assert.deepEqual(await replay.json(),{error:'UPSTREAM_CHARGED'});
    assert.deepEqual(f.requests.map(r=>r.action),['holds','settle','settle']);
    assert.deepEqual(f.requests[1],f.requests[2]);
    const fact=f.requests[1].body.procurement;
    assert.deepEqual([fact.terminationReason,fact.meteringStatus,fact.usageEvidence,fact.attribution],
      ['UPSTREAM_ERROR','PARTIAL','VVVM','USER']);
    assert.equal(ledgerRow(f).settled,'230000');
    assert.equal(f.events.length,1);
  });
}

test('restart between team content failure and settlement retains procurement at platform expense', async()=>{
  const f=fixture();
  const batch=f.db.batch.bind(f.db);
  const store=f.object().store;
  const put=store.put.bind(store);
  let failed=false;
  f.db.batch=async statements=>{
    if (statements.some(s=>s.query.startsWith('INSERT INTO team_ai_results'))) {
      failed=true;
      throw new Error('content commit failed');
    }
    return batch(statements);
  };
  store.put=async(key,value)=>{
    if(failed && value.phase==='settle') throw new Error('interrupted before saving settlement');
    return put(key,value);
  };
  assert.equal((await f.send()).status,503);
  assert.equal(f.kv.get('op').phase,'running');
  assert.equal(f.requests.length,1);
  store.put=put;
  f.restart();
  await f.alarm();
  assert.equal((await f.send()).status,503);
  assert.equal(f.state.runs,1);
  assert.deepEqual(f.requests.map(r=>r.action),['holds','settle']);
  const fact=f.requests[1].body.procurement;
  assert.deepEqual([fact.terminationReason,fact.attribution,fact.costMicroCny],
    ['PLATFORM_FAULT','PLATFORM_FAULT','2800']);
  assert.deepEqual([ledgerRow(f).settled,ledgerRow(f).released],['0',RESERVED]);
});

for (const managed of [false,true]) {
  test('verified output survives lost settlement without another model call, managed='+managed, async t=>{
    const f=fixture();
    t.after(()=>f.sql.close());
    f.state.lose='settle';
    let runs=0;
    if (managed) {
      const original=f.env.ManagedInference.fetch;
      f.env.ManagedInference.fetch=async req=>{
        if (new URL(req.url).pathname==='/quote') return original(req);
        runs++;
        return ok({text:'你好',configuredModel:'molis/deepseek-flash'});
      };
    } else {
      const {internalQuote}=await import('../src/ai-gateway/router.mjs');
      f.state.reserve=(await internalQuote(f.env,{prompt:'p'})).amount;
      delete f.env.ManagedInference;
      f.env.DEEPSEEK_API_KEY='offline';
      f.env.fetchImpl=async ()=>{
        runs++;
        return ok({choices:[{message:{content:'你好',reasoning_content:'思考'}}]});
      };
    }
    await f.send();
    f.restart();
    await f.alarm();
    assert.equal(runs,1);
    const settled=f.requests.filter(r=>r.action==='settle');
    assert.equal(settled.length,2);
    assert.deepEqual(settled[0],settled[1]);
    const p=settled[0].body.procurement;
    assert.deepEqual([p.usageSource,p.usageEvidence,p.outputTokens,p.modelVersion],
      ['FALLBACK_ESTIMATE','MMMT',managed?'1':'2','DeepSeek-V4.1-Flash-1214']);
    assert.equal(ledgerRow(f).settled,managed?'9200':'18400');
  });
}

for (const managed of [false,true]) {
  for (const status of [200,503]) {
    test('failed model response keeps received thinking and tool arguments, status='+status+', managed='+managed, async t=>{
      const f=fixture();
      t.after(()=>f.sql.close());
      let runs=0;
      const failure=()=>{
        runs++;
        const message={reasoning_content:'思考',tool_calls:[{function:{arguments:'{"city":"北京"}'}}]};
        return Response.json({
          ...(managed ? {configuredModel:'molis/deepseek-flash',...message} : {choices:[{message}]}),
          usage:{prompt_tokens:0},
        },{status});
      };
      if(managed) {
        const original=f.env.ManagedInference.fetch;
        f.env.ManagedInference.fetch=req=>req.url.endsWith('/quote')?original(req):failure();
      } else {
        const {internalQuote}=await import('../src/ai-gateway/router.mjs');
        f.state.reserve=(await internalQuote(f.env,{prompt:'p'})).amount;
        delete f.env.ManagedInference;
        f.env.DEEPSEEK_API_KEY='offline';
        f.env.fetchImpl=failure;
      }
      f.state.lose='settle';
      assert.equal((await f.send()).status,503);
      f.restart();
      await f.alarm();
      assert.deepEqual(await (await f.send()).json(),{error:'UPSTREAM_CHARGED'});
      assert.equal(runs,1);
      assert.deepEqual(f.requests[1],f.requests[2]);
      const p=f.requests[1].body.procurement;
      assert.deepEqual([p.terminationReason,p.usageEvidence,p.outputTokens,p.modelVersion],
        ['UPSTREAM_ERROR','VMMT','6','DeepSeek-V4.1-Flash-1214']);
      assert.equal(ledgerRow(f).settled,'55200');
      assert.doesNotMatch(JSON.stringify([f.kv.get('op'),f.requests]),/思考|北京/u);
    });
  }
}

test('team settlement uses the observed result time even when content commit crosses an upgrade', async t => {
  const f = fixture();
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  f.state.gate = Promise.withResolvers();
  const batch = f.db.batch.bind(f.db);
  f.db.batch = async statements => {
    if (statements.some(s => s.query.startsWith('INSERT INTO team_ai_results'))) now = start + 11000;
    return batch(statements);
  };
  const pending = f.send();
  await f.entered;
  now = start + 5000;
  f.state.gate.resolve();
  assert.equal((await pending).status, 200);
  assert.equal(now, start + 11000);
  const [hold, settle] = f.requests;
  assert.equal(hold.body.occurredAt, start);
  assert.equal(settle.body.occurredAt, start + 5000);
  assert.equal(settle.body.procurement.occurredAt, start + 5000);
  assert.equal(f.sql.prepare('SELECT occurred_at FROM ai_billing_receipts').get().occurred_at, start + 5000);
  assert.equal(f.state.runs, 1);
});
