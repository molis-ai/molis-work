import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openD1} from '../../scripts/bench-personal-sync/d1.mjs';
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
      if(state.directory)return Response.json(state.directory(new URL(req.url).searchParams.get('cursor')));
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

const member=(userId,role='MEMBER')=>({userId,role,tenantId:'team1',status:'ACTIVE',membershipId:'m-'+userId,version:1});
const page=(items,nextCursor=null)=>({requestId:randomUUID(),data:{items,nextCursor}});

test('online custody leaves every desk unchanged on incomplete or inconsistent directories',async t=>{
  const owner=member('alice','OWNER'),bob=member('bob'),chen=member('chen');
  const invalid={
    'blank membership':()=>page([owner,{...bob,membershipId:'  '}]),
    'padded user':()=>page([owner,{...bob,userId:'bob '}]),
    'negative version':()=>page([owner,{...chen,version:-1}]),
    'another author’s membership':()=>page([owner,{...chen,membershipId:bob.membershipId}]),
    'another author’s membership in history':()=>page([owner,{...chen,membershipId:bob.membershipId,status:'LEFT'}]),
    'cross-page duplicate membership':cursor=>cursor?page([{...chen,membershipId:owner.membershipId}]):page([owner],'more'),
    'history conflicts with active identity':()=>page([owner,{...owner,userId:'former',status:'LEFT'}]),
    'unexpected top-level cursor':()=>({...page([owner]),nextCursor:'more'}),
    'unexpected error':()=>({...page([owner]),error:{code:'AUTH_UNAVAILABLE'}}),
    'invalid request ID':()=>({...page([owner]),requestId:{}}),
    'member with error':()=>page([owner,{...chen,error:{code:'AUTH_UNAVAILABLE'}}]),
    'invalid display name':()=>page([{...owner,displayName:{}}]),
    'invalid email':()=>page([{...owner,email:[]}]),
    'incomplete last page':cursor=>cursor?{data:{items:[chen],nextCursor:null,hasMore:true}}:page([owner],'more'),
    'blank cursor':cursor=>cursor?page([chen]):page([owner],' '),
    'repeated cursor':cursor=>cursor?page([],'more'):page([owner],'more'),
  };
  for(const [name,directory] of Object.entries(invalid))await t.test(name,async t=>{
    const {request,state,seed,sql}=await fixture(t);
    const desk=await seed();
    state.directory=directory;
    const status=await request('alice','status');
    const stored=sql.prepare('SELECT archived,custodian FROM team_desks WHERE id=?').get(desk);
    assert.equal(stored.archived,null);
    assert.equal(stored.custodian,null);
    assert.equal(status.custodyPending,true);
    await request('alice','index',503);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM team_desk_events WHERE action='archive'").get().n,0);
  });
});

test('online custody checks historical IDs even when the second read alone contradicts the desk',async t=>{
  const {request,state,seed,sql}=await fixture(t);
  const desk=await seed();
  const owner=member('alice','OWNER');
  let reads=0;
  state.directory=()=>++reads===1?page([owner]):page([owner,{...member('bob'),userId:'chen',status:'REMOVED'}]);
  const status=await request('alice','status');
  assert.equal(reads,2);
  assert.equal(sql.prepare('SELECT archived FROM team_desks WHERE id=?').get(desk).archived,null);
  assert.equal(status.custodyPending,true);
});

test('online custody rejects reuse of a membership from a desk already held by this owner',async t=>{
  const {request,state,seed,sql,record}=await fixture(t);
  const desk=await seed();
  await request('chen',record);
  state.roles.delete('chen');
  const index=await request('alice','index');
  assert.ok(index.desks.find(row=>row.id!==desk).archived);
  state.directory=()=>page([member('alice','OWNER'),{...member('bob'),membershipId:'m-chen'}]);
  const status=await request('alice','status');
  assert.equal(sql.prepare('SELECT archived FROM team_desks WHERE id=?').get(desk).archived,null);
  assert.equal(status.custodyPending,true);
  await request('alice','index',503);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM team_desk_events WHERE action='archive'").get().n,1);
});

test('online custody follows long cursors, rechecks before writing and distinguishes rejoined members',async t=>{
  const {request,state,seed,sql}=await fixture(t);
  const desk=await seed();
  const owner=member('alice','OWNER'),bob=member('bob'),cursor='x'.repeat(512);
  const seen=[];
  state.directory=after=>{
    seen.push(after);
    return after?page([bob]):page([owner],cursor);
  };
  assert.equal((await request('alice','index')).desks[0].archived,null);
  assert.deepEqual(seen,[null,cursor]);
  let reads=0;
  state.directory=()=>++reads===1?page([owner]):{...page([owner]),error:{code:'AUTH_UNAVAILABLE'}};
  assert.equal((await request('alice','status')).custodyPending,true);
  assert.equal(sql.prepare('SELECT archived FROM team_desks WHERE id=?').get(desk).archived,null);
  const rejoined={...bob,membershipId:'bob:new',version:3,displayName:'Bob',email:null};
  state.directory=after=>after?page([rejoined]):page([owner,{...bob,status:'LEFT',version:2}],cursor);
  for(let i=0;i<2;i++){
    const index=await request('alice','index');
    assert.ok(index.desks[0].archived);
    assert.equal(index.recipients.find(row=>row.userId==='bob').membershipId,rejoined.membershipId);
  }
  assert.equal(sql.prepare("SELECT count(*) AS n FROM team_desk_events WHERE action='archive'").get().n,1);
});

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

function scheduledFixture(t) {
  const {sql,db}=openD1();
  t.after(()=>sql.close());
  const add=sql.prepare('INSERT INTO team_desks(id,space,tenant,author,member,name) VALUES(?,?,?,?,?,?)');
  add.run('a','one','team1','bob','m-bob','Bob');
  add.run('b','one','team1','chen','m-chen','Chen');
  const run=reply=>sweepDesks({DB:db,AUTH_ORIGIN:'https://auth.example.test',AUTH_INTERNAL_SECRET:'fixture',
    AuthInternal:{fetch:async req=>Response.json(reply(await req.json()))}});
  const archived=()=>sql.prepare('SELECT id FROM team_desks WHERE archived IS NOT NULL ORDER BY id').all().map(r=>r.id);
  const events=()=>sql.prepare('SELECT desk FROM team_desk_events ORDER BY id').all().map(r=>r.desk);
  return {sql,add,run,archived,events};
}

test('scheduled checks reject the whole space on contradictory or incomplete Auth results',async t=>{
  const bob={userId:'bob',membershipId:'m-bob',role:'MEMBER'};
  const chen={userId:'chen',membershipId:'m-chen',role:'ADMIN'};
  const data={tenantId:'team1',tenantStatus:'ACTIVE',activeMembers:[]};
  const roster=(...activeMembers)=>({data:{...data,activeMembers}});
  const invalid={
    'empty membership':roster({...bob,membershipId:''}),
    'blank membership':roster({...bob,membershipId:' \t '}),
    'padded membership':roster({...bob,membershipId:'m-bob '}),
    'leading punctuation':roster({...bob,membershipId:'-bad'}),
    'overlong membership':roster({...bob,membershipId:'x'.repeat(161)}),
    'duplicate membership':roster({...bob,membershipId:'shared'},{...chen,membershipId:'shared'}),
    'another author’s membership':roster({...chen,membershipId:bob.membershipId}),
    'duplicate user':roster(bob,{...bob,membershipId:'new-bob'}),
    'unrequested user':roster({...bob,userId:'outsider'}),
    'two active owners':roster({...bob,role:'OWNER',membershipId:'new-bob'},{...chen,role:'OWNER'}),
    'contradictory last row':roster({...bob,membershipId:'new-bob'},{...chen,status:'LEFT'}),
    'wrong tenant':{data:{...data,tenantId:'team2'}},
    'top-level cursor':{data,nextCursor:'next'},
    'top-level error':{data,error:{code:'AUTH_UNAVAILABLE'}},
    'top-level hasMore':{data,hasMore:true},
    'nested cursor':{data:{...data,nextCursor:'next'}},
    'nested error':{data:{...data,error:{code:'AUTH_UNAVAILABLE'}}},
    'nested hasMore':{data:{...data,hasMore:true}},
  };
  for(const [name,reply] of Object.entries(invalid)) await t.test(name,async t=>{
    const {sql,run,archived,events}=scheduledFixture(t);
    const error=await run(()=>reply).catch(e=>e);
    assert.deepEqual(archived(),[]);
    assert.deepEqual(events(),[]);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM team_desks WHERE checked>0 AND custodian IS NULL').get().n,2);
    assert.equal(error?.message,'Desk reconciliation pending');
  });
});

test('scheduled checks isolate spaces and archive only superseded memberships on rejoin',async t=>{
  const {add,run,archived,events}=scheduledFixture(t);
  add.run('c','two','team2','bob','m-other','Bob');
  add.run('d','one','team1','bob','m-new','Bob');
  const requests=[];
  await assert.rejects(run(request=>{
    requests.push(request);
    const {tenantId}=request;
    const data={tenantId,tenantStatus:'ACTIVE',activeMembers:[]};
    return tenantId==='team1'?{data,error:{code:'AUTH_UNAVAILABLE'}}:{data};
  }),/Desk reconciliation pending/);
  assert.deepEqual(requests,[{tenantId:'team1',userIds:['bob','chen']},{tenantId:'team2',userIds:['bob']}]);
  assert.deepEqual(archived(),['c']);
  assert.deepEqual(events(),['c']);
  const activeMembers=[{userId:'bob',membershipId:'m-new',role:'OWNER'},{userId:'chen',membershipId:'m-chen',role:'MEMBER'}];
  for(let i=0;i<2;i++) await run(()=>({data:{tenantId:'team1',tenantStatus:'ACTIVE',activeMembers}}));
  assert.deepEqual(archived(),['a','c']);
  assert.deepEqual(events(),['c','a']);
});

test('scheduled checks roll back the entire space if the last archive event fails',async t=>{
  const {sql,run,archived,events}=scheduledFixture(t);
  const empty=()=>({data:{tenantId:'team1',tenantStatus:'ACTIVE',activeMembers:[]}});
  sql.exec("CREATE TRIGGER fail_last BEFORE INSERT ON team_desk_events WHEN NEW.desk='b' BEGIN SELECT RAISE(ABORT,'failed'); END");
  await assert.rejects(run(empty),/Desk reconciliation pending/);
  assert.deepEqual(archived(),[]);
  assert.deepEqual(events(),[]);
  sql.exec('DROP TRIGGER fail_last');
  await run(empty);
  await run(empty);
  assert.deepEqual(archived(),['a','b']);
  assert.deepEqual(events(),['a','b']);
});

test('scheduled checks accept Auth membership IDs at both length limits',async t=>{
  const {run,archived,events}=scheduledFixture(t);
  const activeMembers=[{userId:'bob',membershipId:'0',role:'OWNER'},
    {userId:'chen',membershipId:'A:._-'+'x'.repeat(155),role:'MEMBER'}];
  await run(()=>({data:{tenantId:'team1',tenantStatus:'ACTIVE',activeMembers}}));
  assert.deepEqual(archived(),['a','b']);
  assert.deepEqual(events(),['a','b']);
});

for(const prior of ['archived','outside the first 40']) {
  test('scheduled checks reject a different author’s membership from a desk '+prior,async t=>{
    const {sql,add,run,archived,events}=scheduledFixture(t);
    add.run('z','one','team1','other','m-other','Other');
    if(prior==='archived') sql.exec("UPDATE team_desks SET archived=1 WHERE id='z'");
    else for(let i=0;i<38;i++) add.run('c'+i,'one','team1','u'+i,'m'+i,'Other');
    const before=archived();
    const activeMembers=[{userId:'bob',membershipId:'m-other',role:'MEMBER'}];
    const error=await run(()=>({data:{tenantId:'team1',tenantStatus:'ACTIVE',activeMembers}})).catch(e=>e);
    assert.deepEqual(archived(),before);
    assert.deepEqual(events(),[]);
    assert.equal(error?.message,'Desk reconciliation pending');
    assert.equal(sql.prepare("SELECT checked FROM team_desks WHERE id='z'").get().checked,0);
  });
}
