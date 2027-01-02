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
  assert.equal(f.requests[1].body.procurement.attribution,'USER');
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM team_ai_results').get().n,1);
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
    pricingVersion:'v2026.12',usageSource:'OFFICIAL',attribution:'USER',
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
  assert.equal(f.requests[1].body.requestedUnits,REQUESTED);
  const ledger=f.sql.prepare('SELECT status,CAST(settled_credits AS TEXT) AS settled FROM ai_usage_ledger').get();
  assert.equal(ledger.status,'upstream_error');
  assert.equal(ledger.settled,REQUESTED);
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
    pricingVersion:'v2026.12',usageSource:'OFFICIAL',attribution:'USER',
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
