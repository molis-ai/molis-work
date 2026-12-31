import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {discussionAuthority} from '../../apps/sync-worker/fixtures/team-im.mjs';
import {sweepDesks} from '../src/sync/workbench.js';

async function fixture(t,limit=100000) {
  const origin='https://auth.example.test';
  const {state,teamAuth}=discussionAuthority({storageLimitBytes:limit});
  state.roles.set('admin','ADMIN');state.roles.set('chen','MEMBER');
  const worker=await openWorker(async(url,init)=>{
    const req=new Request(url,init);
    const user=req.headers.get('Authorization').slice(7),path=new URL(req.url).pathname;
    if(path==='/api/v1/users/me')return Response.json({data:{user:{userId:user,issuer:origin},session:{applicationId:'work'}}});
    if(path.endsWith('/members')){
      if(state.fail)return Response.json({}, {status:503});
      if(state.extraMembers){
        const items=[...state.extraMembers,...[...state.roles].map(([userId,role])=>({userId,role,status:'ACTIVE',tenantId:'team1',membershipId:'m-'+userId,version:1}))];
        return Response.json({data:{items,nextCursor:null}});
      }
    }
    return teamAuth.member(req,Response);
  },origin,'work',{teamAuth});
  t.after(worker.close);
  const request=async(user,params,status=200)=>{
    const write=typeof params!=='string';
    const r=await worker.request(params==='status'?'https://sync.test/v1/team/status':'https://sync.test/v1/team/workbench'+(write?'':'?action='+params),
      {method:write?'POST':'GET',headers:{Authorization:'Bearer '+user,'X-Molis-Team-Id':'team1'},
      ...(write?{body:JSON.stringify({workbenchEpoch:0,member:'m-'+user,operationId:randomUUID(),...params})}:{})});
    const result=await r.json();
    assert.equal(r.status,status,JSON.stringify({user,params,result}));
    return result;
  };
  const record={action:'save',item:'plan',revision:0,kind:'document',title:'年度计划',content:'first draft'};
  const seed=async()=>{
    await request('bob',record);
    await request('bob',{...record,item:'note',kind:'note',title:'笔记',content:'other'});
    return (await request('alice','index')).desks[0].id;
  };
  return {state,request,record,seed,sql:worker.sql,db:worker.db};
}

test('separate desks, guarded reads, private history, idempotent retry and two-device conflict',async t=>{
  const {request,record,seed}=await fixture(t);
  const desk=await seed();
  assert.equal((await request('chen','list')).rows.length,0);
  await request('chen',record);
  for(const who of ['admin','chen']){
    assert.deepEqual((await request(who,'index')).desks,[]);
    await request(who,'read&desk='+desk+'&item=plan',403);
    await request(who,'history&desk='+desk,403);
  }
  await request('alice',{...record,desk},400);
  await request('bob',{...record,member:'m-chen'},403);
  await request('bob',{...record,kind:'conversation'},400);
  const change={...record,revision:1,content:'changed',operationId:randomUUID()};
  await request('bob',change);
  await request('bob',change);
  await request('bob',{...change,content:'stale'},409);
  await request('bob',{...change,operationId:randomUUID()},409);
  assert.equal((await request('alice','read&desk='+desk+'&item=plan')).rows[0].content,'changed');
  assert.deepEqual((await request('bob','history')).rows.map(r=>r.action),['read']);
  assert.equal((await request('chen','read&item=plan')).rows[0].content,'first draft');
  await request('alice','list&desk='+desk);
  assert.deepEqual((await request('bob','history')).rows.map(r=>r.action),['list','read']);
});

test('owner automatically holds departed assets, assignment copies only the accepted item',async t=>{
  const {request,state,seed,sql}=await fixture(t);
  const desk=await seed();
  state.unseated=new Set(['bob']);
  assert.equal((await request('alice','index')).desks[0].archived,null);
  state.roles.delete('bob');
  state.fail=true;await request('alice','index',503);state.fail=false;
  assert.equal((await request('alice','status')).custodyPending,undefined);
  assert.ok(sql.prepare('SELECT archived FROM team_desks WHERE id=?').get(desk).archived);
  assert.equal((await request('alice','list&desk='+desk)).rows.length,2);
  for(let i=0;i<2;i++){
    const index=await request('alice','index');
    assert.ok(index.desks[0].archived);
    assert.equal(index.notices.filter(n=>n.action==='archive').length,1);
  }
  const op={action:'offer',desk,item:'plan',revision:1,recipient:'chen',recipientMember:'m-chen'};
  await request('admin',op,403);
  await request('alice',op);
  const offer=(await request('chen','index')).pending[0];
  assert.equal(offer.item,undefined);
  await request('chen','read&desk='+desk+'&item=plan',403);
  await request('admin',{action:'accept',offer:offer.id},403);
  const accept={action:'accept',offer:offer.id,operationId:randomUUID()};
  await request('chen',accept);await request('chen',accept);
  const items=(await request('chen','list')).rows;
  assert.equal(items.length,1);
  assert.equal(items[0].source,'bob');
  const copy=items[0].item;
  await request('chen',{action:'save',item:copy,kind:'document',title:'工作版',content:'working copy',revision:1});
  assert.equal((await request('alice','read&desk='+desk+'&item=plan')).rows[0].content,'first draft');
  await request('alice',{action:'claim',desk,item:'note',revision:1});
  assert.equal((await request('alice','list')).rows.length,1);
  assert.deepEqual((await request('admin','index')).notices,[]);
});

test('owner rotation and seat changes invalidate outstanding offers',async t=>{
  const {request,state,seed}=await fixture(t);
  const desk=await seed();state.roles.delete('bob');
  await request('alice','index');
  const op={action:'offer',desk,item:'plan',revision:1,recipient:'chen',recipientMember:'m-chen'};
  await request('alice',op);
  const pending=async()=>(await request('chen','index')).pending[0].id;
  const first=await pending();
  state.roles.set('admin','OWNER');state.roles.set('alice','MEMBER');
  await request('alice','read&desk='+desk+'&item=plan',403);
  await request('chen',{action:'accept',offer:first},403);
  const next=await request('admin','index');
  assert.equal(next.desks[0].id,desk);
  assert.deepEqual(next.notices.map(row=>row.action),['custody']);
  await request('admin',op);
  const second=await pending();
  state.seatIds=new Map([['admin','new-seat']]);
  await request('chen',{action:'accept',offer:second},403);
  assert.equal((await request('chen','list')).rows.length,0);
});

test('work product bytes count toward team quota',async t=>{
  const {request,record}=await fixture(t,50);
  await request('bob',record);
  await request('bob',{...record,revision:1,content:'x'.repeat(100)},413);
  assert.equal((await request('bob','read&item=plan')).rows[0].content,record.content);
});

test('a failed read or audit never yields content or a successful read event',async t=>{
  const {seed,sql,request}=await fixture(t);
  const desk=await seed();
  await request('alice','read&desk='+desk+'&item=missing',403);
  assert.deepEqual((await request('bob','history')).rows,[]);
  sql.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON team_desk_events WHEN NEW.action='read' BEGIN SELECT RAISE(ABORT,'failed'); END");
  const res=await request('alice','read&desk='+desk+'&item=plan',503);
  assert.equal(res.rows,undefined);
  assert.deepEqual((await request('bob','history')).rows,[]);
});

test('reinstatement cannot replay an offline operation from the previous seat',async t=>{
  const {request,record,state}=await fixture(t);
  const {workbenchEpoch}=await request('bob','status');
  state.seatIds=new Map([['bob','other-seat']]);
  await request('bob',{...record,workbenchEpoch},403);
  const fresh=await request('bob','status');
  assert.notEqual(fresh.workbenchEpoch,workbenchEpoch);
  assert.equal((await request('bob','list')).rows.length,0);
  await request('bob',{...record,workbenchEpoch:fresh.workbenchEpoch});
});

test('scheduled membership checks archive once with every owner device offline and preserve data on incomplete checks',async t=>{
  const {db,sql,state,seed,request}=await fixture(t);
  const desk=await seed();
  const stored=()=>sql.prepare('SELECT archived FROM team_desks WHERE id=?').get(desk).archived;
  const run=(answer)=>sweepDesks({DB:db,AUTH_ORIGIN:'https://auth.example.test',AUTH_INTERNAL_SECRET:'fixture',
    AuthInternal:{fetch:async req=>{
      assert.equal(new URL(req.url).pathname,'/internal/v1/tenants/members/verify');
      assert.deepEqual(await req.json(),{tenantId:'team1',userIds:['bob']});
      return Response.json({data:{tenantId:'team1',tenantStatus:'ACTIVE',...answer}});
    }}});
  await assert.rejects(run({activeMembers:null}),/Desk reconciliation pending/);
  await assert.rejects(run({activeMembers:[],tenantStatus:'DISABLED'}),/Desk reconciliation pending/);
  await run({activeMembers:[{userId:'bob',membershipId:'m-bob',role:'MEMBER'}]});
  assert.equal(stored(),null);
  state.roles.delete('bob');
  await run({activeMembers:[]});await run({activeMembers:[]});
  assert.ok(stored());
  assert.equal(sql.prepare("SELECT count(*) AS n FROM team_desk_events WHERE action='archive'").get().n,1);
  for(let i=0;i<2;i++){
    const index=await request('alice','index');
    assert.equal(index.desks[0].id,desk);
    assert.deepEqual(index.notices.map(row=>row.action),['archive']);
  }
});

test('P2-2①: Auth member directory with LEFT and REMOVED rows does not break /v1/team/workbench',async t=>{
  const {request,state,seed}=await fixture(t);
  const desk=await seed();
  state.roles.delete('bob');
  state.extraMembers=[
    {userId:'bob',role:'MEMBER',status:'LEFT',tenantId:'team1',membershipId:'m-bob',version:2},
    {userId:'old-admin',role:'ADMIN',status:'REMOVED',tenantId:'team1',membershipId:'m-old-admin',version:3},
  ];
  const index=await request('alice','index');
  assert.equal(index.desks[0].id,desk);
  assert.ok(index.desks[0].archived);
  assert.ok(!index.recipients.some(r=>r.userId==='bob' || r.userId==='old-admin'));
});
