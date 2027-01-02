import test from 'node:test';
import {teamAI} from '../src/team-ai/gateway.mjs';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {discussionAuthority} from '../../apps/sync-worker/fixtures/team-im.mjs';

async function fixture(t) {
  const origin='https://auth.example.test', {state,teamAuth}=discussionAuthority();
  for (const user of ['admin','new','other']) state.roles.set(user,user==='admin'?'ADMIN':'MEMBER');
  state.grants['work.ai.policy'].MEMBER='NONE';
  const tenant='team1',spaceId='space_'+createHash('sha256').update(JSON.stringify([origin,'work','TENANT',tenant])).digest('hex');
  const worker=await openWorker(async (url,init)=>{
    const req=new Request(url,init);
    const user=req.headers.get('Authorization').slice(7), path=new URL(req.url).pathname;
    if (path==='/api/v1/users/me') return Response.json({data:{user:{userId:user,issuer:origin},session:{applicationId:'work'}}});
    if (path.endsWith('/members')) {
      const items=[
        ...(state.extraMembers ?? []),
        ...[...state.roles].map(([userId,role])=>({userId,role,status:'ACTIVE',tenantId:tenant,membershipId:'m-'+userId,version:1})),
      ];
      if (state.pauseList) { const pause=state.pauseList; delete state.pauseList; await pause(); }
      return Response.json({data:{items,nextCursor:state.incomplete?'again':null}});
    }
    return teamAuth.member(req,Response);
  },origin,'work',{teamAuth});
  t.after(worker.close);
  const call=async (user,path,body,status=200,method=body?'POST':'GET')=>{
    const r=await worker.request('https://sync.test/v1/'+path,{method,headers:{Authorization:'Bearer '+user,'X-Molis-Team-Id':tenant},
      ...(body && {body:JSON.stringify(body)})});
    const result=await r.json();
    assert.equal(r.status,status,JSON.stringify({user,path,body,result}));
    return result;
  };
  const ns=['io.molis.work.module.projects.v1','projects'],namespace=JSON.stringify(ns);
  await call('alice','policy',{spaceId,revision:0,selections:[{plugin_uuid:ns[0],collection_id:ns[1],cascade_children:true},{plugin_uuid:'system.project-guidance',collection_id:'guidance'}]},200,'PUT');
  const time='2026-12-10T12:00:00.000Z';
  const write=(user,key,base=0,status=200,plugins=[],operationId=randomUUID())=>call(user,'changes',{namespace,policyRevision:1,attachments:[],mutation:{
    key,base,operationId,value:{spaceId,format:1,project:{id:key,title:key,created_at:time,updated_at:time},plugins}}},status);
  const check=(user,key,base=0,status=200,plugins=[],operationId=randomUUID())=>call(user,'changes/check',{namespace,policyRevision:1,attachments:[],mutation:{
    key,base,operationId,value:{spaceId,format:1,project:{id:key,title:key,created_at:time,updated_at:time},plugins}}},status);
  const {revision}=await write('bob','p');
  const show=(user,status)=>call(user,'team/projects?projectId=p',undefined,status);
  const inbox=user=>call(user,'team/projects');
  const change=(user,revision,action,options={},status)=>call(user,'team/projects',
    {projectId:'p',operationId:randomUUID(),revision,action,...options},status);
  const accept=async user=>{
    const [invitation]=(await inbox(user)).pending;
    await change(user,invitation.revision,'accept',{invitationId:invitation.id});
  };
  const invite=async (userId,role)=>{
    await change('bob',(await show('bob')).revision,'invite',{role,userId,membershipId:'m-'+userId});
  };
  return {worker,call,state,write,check,show,inbox,change,accept,invite,revision,sql:worker.sql,
    list:async user=>(await call(user,'changes?'+new URLSearchParams({namespace,after:'0'}))).events.map(e=>e.key)};
}

test('effective access follows current ownership and accepted project grants only',async t=>{
  const {call,state,write,show,invite,accept,list,change,revision}=await fixture(t);
  assert.equal((await show('bob')).responsible,true);
  assert.deepEqual(await list('alice'),['p']);
  assert.deepEqual(await list('admin'),[]);
  await show('admin',403);
  await write('alice','p',revision,403);
  await invite('new','viewer');
  assert.deepEqual(await list('new'),[]);
  await accept('new');
  assert.deepEqual(await list('new'),['p']);
  await write('new','p',revision,403);
  assert.equal((await call('new','team/status')).abilities.invokeAI,true);
  state.roles.set('alice','MEMBER');
  state.roles.set('admin','OWNER');
  assert.deepEqual(await list('alice'),[]);
  assert.deepEqual(await list('admin'),['p']);
  await change('bob',3,'remove',{userId:'new',membershipId:'m-new'});
  assert.deepEqual(await list('new'),[]);
});

test('departure with another manager permits only the owner to nominate, then the candidate must accept',async t=>{
  const {state,show,invite,accept,change,inbox,list,sql}=await fixture(t);
  await invite('other','manager');
  await accept('other');
  await change('bob',3,'assistant',{enabled:true});
  await change('alice',4,'takeover',{confirm:true},403);
  state.roles.delete('bob');
  state.incomplete=true;
  await show('alice',503);
  state.incomplete=false;
  assert.equal((await show('alice')).recover,true);
  await change('other',4,'takeover',{confirm:true},403);
  await change('admin',4,'takeover',{confirm:true},403);
  await change('alice',4,'designate',{userId:'new',membershipId:'m-new'});
  assert.deepEqual(await list('new'),[]);
  const [pending]=(await inbox('new')).pending;
  state.seat=false;
  await change('new',5,'accept',{invitationId:pending.id},403);
  state.seat=true;
  assert.deepEqual((await inbox('new')).pending,[]);
  await change('alice',(await show('alice')).revision,'designate',{userId:'new',membershipId:'m-new'});
  await accept('new');
  assert.equal((await show('new')).responsible,true);
  assert.equal((await show('new')).assistant,false);
  assert.equal((await show('alice')).manager,false);
  await change('alice',5,'takeover',{confirm:true},409);
  assert.deepEqual((await inbox('other')).notices.map(n=>n.action),['accept','designate','designate']);
  assert.equal(sql.prepare("SELECT count(*) n FROM team_project_audit WHERE action='takeover' AND result='success'").get().n,0);
});

test('candidate may decline, owner takeover is idempotent and supersedes the pending designation',async t=>{
  const {state,show,change,inbox}=await fixture(t);
  state.roles.delete('bob');
  const target={userId:'new',membershipId:'m-new'};
  await change('alice',1,'designate',target);
  await change('new',2,'decline',{invitationId:(await inbox('new')).pending[0].id});
  await change('alice',3,'designate',target);
  const options={confirm:true,operationId:randomUUID()};
  await change('alice',4,'takeover',options);
  await change('alice',4,'takeover',options);
  assert.deepEqual((await inbox('new')).pending,[]);
  assert.equal((await show('alice')).responsible,true);
  assert.equal((await inbox('alice')).notices.filter(n=>n.action==='takeover').length,1);
});

test('an in-flight nomination cannot outlive the initiating team owner',async t=>{
  const {state,change,inbox,show,sql}=await fixture(t);
  state.roles.delete('bob');
  await change('alice',1,'designate',{userId:'new',membershipId:'m-new'});
  const invitationId=(await inbox('new')).pending[0].id;
  const reading=Promise.withResolvers(), resume=Promise.withResolvers();
  state.pauseList=async()=>{reading.resolve();await resume.promise;};
  const attempt=change('new',2,'accept',{invitationId},409);
  await reading.promise;
  state.roles.set('alice','MEMBER');
  state.roles.set('admin','OWNER');
  resume.resolve();
  await attempt;
  const failure=JSON.parse(sql.prepare("SELECT detail FROM team_project_audit WHERE action='accept' AND result='conflict'").get().detail);
  assert.equal(failure.before.userId,'bob');
  assert.equal(failure.target,'new');
  assert.deepEqual((await inbox('new')).pending,[]);
  assert.equal((await show('admin')).recover,true);
  await change('admin',2,'takeover',{confirm:true});
});

test('private viewer inference rechecks project scope after immediate revoke and regrant',async t=>{
  const {worker,invite,accept,change,call}=await fixture(t);
  const request=()=>new Request('https://sync.test/v1/team/ai/invoke',{method:'POST',
    headers:{Authorization:'Bearer new','X-Molis-Team-Id':'team1','X-Molis-Project-Id':'p'},
    body:JSON.stringify({requestId:'one',prompt:'Explain the project to me'})});
  const authority=req=>worker.request(req.url,{method:req.method,headers:req.headers});
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  let calls=0;
  const routes=[];
  let proof,discard,replay;
  const send=()=>teamAI(request(),{TEAM_AI_INVOCATIONS:{idFromName:key=>key,get:()=>({async fetch(r){
    const route=r.method+' '+new URL(r.url).pathname;
    routes.push(route);
    if (route==='POST /discard') {
      discard=await r.json();
      assert.ok(replay);
      assert.deepEqual(discard,{proof});
      replay=null;
      return new Response(null,{status:204});
    }
    if (route!=='POST /invoke') throw new Error('Unexpected invocation request: '+route);
    proof=(await r.json()).actor.proof;
    calls++;started.resolve();await resume.promise;
    replay={text:'old answer'};
    return Response.json(replay);
  }})}},authority);
  const before=await call('new','round');
  assert.equal((await send()).status,403);
  assert.equal(calls,0);
  await invite('new','viewer');
  await accept('new');
  const granted=await call('new','round');
  const snapshot=await call('new','team/status');
  assert.notEqual(granted.projectScope,before.projectScope);
  const result=send();
  await started.promise;
  await change('bob',3,'remove',{userId:'new',membershipId:'m-new'});
  await invite('new','viewer');
  await accept('new');
  resume.resolve();
  assert.equal((await result).status,403);
  assert.deepEqual(routes,['POST /invoke','POST /discard']);
  assert.equal(proof.userId,'new');
  assert.deepEqual(proof.subject,['m-new',1,'p']);
  assert.deepEqual(discard,{proof});
  assert.equal(replay,null);
  assert.ok(!(await (await result).text()).includes('old answer'));
  assert.equal(calls,1);
  assert.notEqual((await call('new','round')).projectScope,granted.projectScope);
  const latest=await call('new','team/status');
  assert.ok(latest.projectAccess[0].epoch>snapshot.projectAccess[0].epoch);
  const stale=await worker.request('https://sync.test/v1/round',{method:'GET',headers:{Authorization:'Bearer new',
    'X-Molis-Team-Id':'team1','X-Molis-Project-Epoch':snapshot.projectEpoch}});
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).error,'TEAM_PROJECT_CHANGED');
});

test('only an approved template can be used by an ordinary member without a plugin management grant',async t=>{
  const {write,state,call,invite,accept,change}=await fixture(t);
  state.grants['work.plugin.manage'].MEMBER='NONE';
  const approved='94020ba8-1177-4976-a21a-f2ee58b702e2';
  const other='11111111-1111-4111-8111-111111111111';
  await invite('admin','manager');
  await accept('admin');
  await write('admin','p',1,200,[approved]);
  await change('bob',3,'template',{},403);
  await change('admin',3,'template');
  const {projectTemplate}=await call('new','team/status');
  assert.deepEqual(projectTemplate,{revision:1,plugins:[approved]});
  await write('new','other',0,403,[other]);
  await write('new','other',0,409);
  await write('new','other',0,200,projectTemplate.plugins);
  assert.equal((await call('new','team/status')).projectAccess[0].responsible,1);
});

test('normal handover promotes an existing viewer and invalidates previous assistant approval',async t=>{
  const {show,invite,accept,change,state,inbox}=await fixture(t);
  await invite('other','viewer');
  await accept('other');
  await change('bob',3,'assistant',{enabled:true});
  await change('bob',4,'transfer',{userId:'other',membershipId:'m-other'});
  await accept('other');
  state.roles.delete('bob');
  assert.equal((await show('other')).responsible,true);
  assert.equal((await show('other')).assistant,false);
  await change('alice',6,'takeover',{confirm:true},403);
  assert.deepEqual((await inbox('other')).notices.map(n=>n.action),['accept','transfer']);
});

test('removal cancels pending transfers even after re-invitation',async t=>{
  const {invite,accept,change,inbox,show}=await fixture(t);
  const target={userId:'new',membershipId:'m-new'};
  await invite('new','viewer');
  await accept('new');
  await change('bob',3,'transfer',target);
  const [{id}]=(await inbox('new')).pending;
  await change('bob',4,'remove',target);
  assert.deepEqual((await inbox('new')).pending,[]);
  await invite('new','viewer');
  await accept('new');
  await change('new',7,'accept',{invitationId:id},403);
  assert.equal((await show('new')).responsible,false);
});

test('neither an observed seat loss nor a replacement between visits revives project access',async t=>{
  const {state,invite,accept,list,call,show,change}=await fixture(t);
  await invite('new','manager');
  await accept('new');
  state.seat=false;
  await call('new','team/status',undefined,403);
  state.seat=true;
  assert.deepEqual(await list('new'),[]);
  await invite('new','editor');
  await accept('new');
  state.seatIds=new Map([['new','reassigned'],['bob','different-seat']]);
  assert.deepEqual(await list('new'),[]);
  assert.deepEqual(await list('bob'),[]);
  const owner=await show('alice');
  assert.equal(owner.recover,false);
  assert.equal(owner.reinstate,true);
  await change('alice',owner.revision,'takeover',{confirm:true},403);
  await change('alice',owner.revision,'reinstate',{confirm:true});
  assert.deepEqual(await list('bob'),[]);
  await accept('bob');
  assert.equal((await show('bob')).responsible,true);
});

test('private project summaries use only live authorized material and stop when the lead withdraws consent',async t=>{
  const {worker,invite,accept,change,call,state,sql}=await fixture(t);
  await invite('new','viewer');
  await accept('new');
  const {space}=sql.prepare("SELECT space FROM team_project_access WHERE project='p'").get();
  const namespace='["system.project-guidance","guidance"]';
  const entry={guidance_id:'g',project_id:'p',position:1,revision:1,active:1,kind:'context',content:'Published guidance',
    content_hash:'hash',source_refs_json:'[]',created_by:'bob',confirmation_summary:'ok',reason:'',created_at:'now',updated_by:'bob',updated_at:'now'};
  await call('bob','changes',{namespace,policyRevision:1,attachments:[],mutation:{key:'["p","project_guidance","p"]',base:0,operationId:randomUUID(),
    value:{space_id:space,project_id:'p',entries:[entry,{...entry,guidance_id:'h',active:0,content:'Retired guidance'}],revisions:[]}}});
  sql.prepare("INSERT INTO im_rooms(id,tenant_id,project_id,title,created_by,created_at,updated_at,catalog_space) VALUES('r','team1','p','Project','bob',1,1,?)").run(space);
  for (const [id,body,retracted] of [['msg','Current message',null],['old','Retracted message',2]]) {
    sql.prepare("INSERT INTO im_messages(id,room_id,author_user_id,author_display_name,body,client_id,created_at,retracted_at) VALUES(?,'r','bob','B',?,?,1,?)").run(id,body,id,retracted);
  }
  const seen=[];
  const invoke=async (source,beforeDelivery=async()=>{})=>{
    const req=new Request('https://sync.test/v1/team/ai/invoke',{method:'POST',
      headers:{Authorization:'Bearer new','X-Molis-Team-Id':'team1','X-Molis-Project-Id':'p','X-Molis-Project-Source':source},
      body:JSON.stringify({requestId:randomUUID(),prompt:'Summarize'})});
    const routes=[];
    let proof,discard,replay;
    const response=await teamAI(req,{TEAM_AI_INVOCATIONS:{idFromName:key=>key,get:()=>({async fetch(r){
      const route=r.method+' '+new URL(r.url).pathname;
      routes.push(route);
      if (route==='POST /discard') {
        discard=await r.json();
        assert.ok(replay);
        assert.deepEqual(discard,{proof});
        replay=null;
        return new Response(null,{status:204});
      }
      if (route!=='POST /invoke') throw new Error('Unexpected invocation request: '+route);
      const {actor,prompt}=await r.json();
      proof=actor.proof;
      seen.push(JSON.parse(prompt));
      await beforeDelivery();
      replay={text:'Private'};
      return Response.json(replay);
    }})}},r=>worker.request(r.url,{method:r.method,headers:r.headers}));
    if (response.ok) {
      assert.deepEqual(routes,['POST /invoke']);
    } else if (routes.length) {
      assert.deepEqual(routes,['POST /invoke','POST /discard']);
      assert.equal(proof.space,space);
      assert.equal(proof.userId,'new');
      assert.deepEqual(proof.subject,['m-new',1,'p']);
      assert.ok(proof.material);
      assert.deepEqual(discard,{proof});
      assert.equal(replay,null);
      assert.ok(!(await response.clone().text()).includes('Private'));
    }
    return response;
  };
  assert.equal((await invoke('guidance')).status,200);
  assert.deepEqual(seen[0].material,['Published guidance']);
  assert.equal((await invoke('discussion')).status,403);
  await change('bob',3,'assistant',{enabled:true});
  state.grants['work.im.read'].MEMBER='NONE';
  assert.equal((await invoke('discussion')).status,403);
  state.grants['work.im.read'].MEMBER='ALL';
  const live=await invoke('discussion',async()=>{
    sql.prepare("INSERT INTO im_messages(id,room_id,author_user_id,author_display_name,body,client_id,created_at) VALUES('new','r','bob','B','Added later','later',3)").run();
    await change('bob',4,'invite',{userId:'other',membershipId:'m-other',role:'viewer'});
  });
  assert.equal(live.status,200);
  const answer=await invoke('discussion',()=>change('bob',5,'assistant',{enabled:false}));
  assert.equal(answer.status,403);
  assert.deepEqual(seen.map(x=>x.material),[['Published guidance'],['Current message'],['Current message','Added later']]);
  await change('bob',6,'assistant',{enabled:true});
  state.unseated=new Set(['bob']);
  assert.equal((await invoke('discussion')).status,403);
  assert.equal(seen.length,3);
  assert.equal(sql.prepare('SELECT count(*) n FROM im_messages').get().n,3);
});

test('only the lead may remove managers and a stale handover reply retains its original audit fields',async t=>{
  const {change,state,invite,accept,inbox,show,sql}=await fixture(t);
  await invite('other','manager');
  await accept('other');
  await invite('admin','manager');
  await accept('admin');
  await invite('new','viewer');
  const offered=(await inbox('new')).pending[0];
  await change('other',6,'remove',{userId:'admin',membershipId:'m-admin',invitationId:offered.id},403);
  assert.equal((await show('admin')).manager,true);
  state.roles.delete('bob');
  await change('alice',6,'designate',{userId:'new',membershipId:'m-new'});
  const pending=(await inbox('new')).pending[0];
  await change('alice',7,'takeover',{confirm:true});
  await change('new',7,'accept',{invitationId:pending.id},403);
  const denied=JSON.parse(sql.prepare("SELECT detail FROM team_project_audit WHERE result='denied' AND actor='new'").get().detail);
  assert.deepEqual([denied.before.userId,denied.kind,denied.target],['bob','designate','new']);
});

test('pending offers depend on current issuer and recipient assignments, including first visit',async t=>{
  const {change,state,inbox,list,show,call}=await fixture(t);
  const who={userId:'new',membershipId:'m-new'};
  state.unseated=new Set(['new']);
  await change('bob',1,'invite',{...who,role:'viewer'},403);
  state.unseated.clear();
  await change('bob',1,'transfer',who);
  state.seat=false;
  await call('new','team/status',undefined,403);
  state.seat=true;
  assert.deepEqual((await inbox('new')).pending,[]);
  await change('bob',(await show('bob')).revision,'transfer',who);
  const offer=(await inbox('new')).pending[0];
  state.seatIds=new Map([['bob','changed-offline']]);
  await change('new',offer.revision,'accept',{invitationId:offer.id},403);
  assert.deepEqual(await list('new'),[]);
  assert.equal((await show('alice')).reinstate,true);
});

test('P2-2①: Auth member directory skips LEFT and REMOVED rows without failing /v1/team/projects',async t=>{
  const {state,show,inbox,change}=await fixture(t);
  const tenant='team1';
  state.extraMembers=[
    {userId:'departed',role:'MEMBER',status:'LEFT',tenantId:tenant,membershipId:'m-departed',version:1},
    {userId:'removed',role:'ADMIN',status:'REMOVED',tenantId:tenant,membershipId:'m-removed',version:2},
    // Historical LEFT row for a member who later rejoined with an ACTIVE row
    {userId:'new',role:'MEMBER',status:'LEFT',tenantId:tenant,membershipId:'m-new-old',version:1},
  ];
  const view=await show('bob');
  assert.equal(view.responsible,true);
  assert.ok(!view.directory.some(m=>m.userId==='departed' || m.userId==='removed'));
  assert.equal(view.directory.filter(m=>m.userId==='new').length,1);
  assert.equal(view.directory.find(m=>m.userId==='new')?.membershipId,'m-new');
  assert.deepEqual((await inbox('new')).pending,[]);
  await change('bob',view.revision,'invite',{role:'viewer',userId:'departed',membershipId:'m-departed'},403);
  // Unknown status still fails closed with 503
  state.extraMembers=[{userId:'corrupt',role:'MEMBER',status:'UNKNOWN',tenantId:tenant,membershipId:'m-corrupt',version:1}];
  await show('bob',503);
});

test('P2-2②: reinstate verifies the suspended lead holds a live Billing seat before creating an offer',async t=>{
  const {state,show,change,list,accept}=await fixture(t);
  // Seat change suspends bob's grant while bob remains active in Auth directory
  state.seatIds=new Map([['bob','replacement-seat']]);
  assert.deepEqual(await list('bob'),[]);
  const owner=await show('alice');
  assert.equal(owner.reinstate,true);
  // While bob has no live Billing seat, reinstate is refused with 403 TEAM_PROJECT_DENIED
  state.unseated=new Set(['bob']);
  const refused=await change('alice',owner.revision,'reinstate',{confirm:true},403);
  assert.equal(refused.error,'TEAM_PROJECT_DENIED');
  // Once bob receives a live seat, reinstate succeeds and bob can accept
  state.unseated.clear();
  await change('alice',owner.revision,'reinstate',{confirm:true});
  await accept('bob');
  assert.equal((await show('bob')).responsible,true);
});

test('P2-2④: /v1/changes/check aligns with /v1/changes on empty plugins against a non-empty team template',async t=>{
  const {write,check,state,call,invite,accept,change}=await fixture(t);
  state.grants['work.plugin.manage'].MEMBER='NONE';
  const approved='94020ba8-1177-4976-a21a-f2ee58b702e2';
  const other='11111111-1111-4111-8111-111111111111';
  // A project created with empty plugins before the template was configured can still replay idempotently afterwards
  const preTemplateOp=randomUUID();
  const pre=await write('new','pre-template',0,200,[],preTemplateOp);
  await invite('admin','manager');
  await accept('admin');
  await write('admin','p',1,200,[approved]);
  await change('admin',3,'template');
  const {projectTemplate}=await call('new','team/status');
  assert.deepEqual(projectTemplate,{revision:1,plugins:[approved]});
  // Member without work.plugin.manage: plugins: [] fails BOTH /v1/changes/check and /v1/changes with 409 TEAM_PROJECT_CONFLICT
  const checkedEmpty=await check('new','other',0,409,[]);
  assert.equal(checkedEmpty.error,'TEAM_PROJECT_CONFLICT');
  const writtenEmpty=await write('new','other',0,409,[]);
  assert.equal(writtenEmpty.error,'TEAM_PROJECT_CONFLICT');
  // Non-empty mismatch returns 403 TEAM_POLICY_DENIED on both
  assert.equal((await check('new','other',0,403,[other])).error,'TEAM_POLICY_DENIED');
  // Approved template succeeds on /v1/changes/check
  assert.deepEqual(await check('new','other',0,200,projectTemplate.plugins),{allowed:true});
  // Owner with work.plugin.manage is allowed plugins: [] on both /v1/changes/check and /v1/changes
  assert.deepEqual(await check('alice','owner-empty',0,200,[]),{allowed:true});
  await write('alice','owner-empty',0,200,[]);
  // Idempotent replay of pre-template creation still succeeds after template change
  const replay=await write('new','pre-template',0,200,[],preTemplateOp);
  assert.equal(replay.revision,pre.revision);
});

test('retained seats let a project lead revoke a grant without enabling other changes',async t=>{
  const {state,invite,accept,change,list,write}=await fixture(t);
  const target={userId:'new',membershipId:'m-new'};
  await invite('new','viewer');
  await accept('new');
  state.active=false;
  assert.deepEqual(await list('new'),['p']);
  await change('new',3,'remove',{userId:'bob',membershipId:'m-bob'},403);
  await change('bob',3,'change',{...target,role:'editor'},409);
  await change('bob',3,'invite',{userId:'other',membershipId:'m-other',role:'viewer'},409);
  await write('bob','another',0,409);
  await change('bob',3,'remove',target);
  assert.deepEqual(await list('new'),[]);
  state.active=true;
  assert.deepEqual(await list('new'),[]);
  assert.deepEqual(await list('bob'),['p']);
});
