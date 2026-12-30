import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {discussionAuthority} from '../../apps/sync-worker/fixtures/team-im.mjs';

test('T5 catalog project discussion and moderation use live tenant grants and seats',async t=>{
  const origin='https://auth.example.test', {state,teamAuth}=discussionAuthority();
  let waitForMembership, denyDetail = false;
  const worker=await openWorker(async (url,init)=>{
    const req=new Request(url,init);
    const path = new URL(req.url).pathname;
    const bearer = req.headers.get('Authorization');
    if (path === '/api/v1/users/me') return Response.json({data:{user:{userId:bearer.slice(7),issuer:origin},session:{applicationId:'work'}}});
    if (denyDetail && path === '/api/v1/tenants/team1') return Response.json({error:{code:'FORBIDDEN'}},{status:403});
    const answer = teamAuth.member(req,Response);
    if (path === '/api/v1/tenants/team1' && bearer === 'Bearer bob' && waitForMembership) {
      const wait = waitForMembership;
      waitForMembership = undefined;
      await wait();
    }
    return answer;
  },origin,'work',{teamAuth});
  t.after(worker.close);
  const tenant='team1',space='space_'+createHash('sha256').update(JSON.stringify([origin,'work','TENANT',tenant])).digest('hex');
  const call=(path,body,user='bob',method=body===undefined?'GET':'POST')=>worker.request('https://sync.test'+path,{method,
    headers:{Authorization:'Bearer '+user,'X-Molis-Team-Id':tenant},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const ok=async p=>{const r=await p,b=await r.json();assert.equal(r.status,200,JSON.stringify(b));return b;};
  const error=async(p,status,code)=>{const r=await p;assert.deepEqual([r.status,await r.json()],[status,{error:code}]);};
  const selection={plugin_uuid:'io.molis.work.module.projects.v1',collection_id:'projects'};
  await ok(call('/v1/policy',{spaceId:space,revision:0,selections:[selection]},'alice','PUT'));
  const pid='project-discussion',namespace=JSON.stringify([selection.plugin_uuid, selection.collection_id]);
  await ok(call('/v1/changes',{namespace,policyRevision:1,mutation:{key:pid,operationId:'create',base:0,value:{format:1,spaceId:space,
    project:{id:pid,title:'Independent',created_at:'2026-12-10T12:00:00.000Z',updated_at:'2026-12-10T12:00:00.000Z'},plugins:[]}},attachments:[]}));
  await ok(call('/v1/team/projects',{projectId:pid,operationId:'add-alice',action:'invite',revision:1,userId:'alice',membershipId:'m-alice',role:'manager'}));
  await ok(call('/v1/team/projects',{projectId:pid,operationId:'accept',action:'accept',invitationId:'add-alice',revision:2},'alice'));
  const ensure=()=>call('/v1/im/rooms/ensure',{tenantId:tenant,projectId:pid});
  const {id}=await ok(ensure()),room='/v1/im/rooms/'+id+'/';
  const send=()=>call(room+'messages',{body:'Project facts',clientId:'one'});
  const {message}=await ok(send());
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  waitForMembership = async () => { held.resolve(); await release.promise; };
  const delayed = call(room+'messages',{body:'must not appear after withdrawal',clientId:'delayed'});
  await held.promise;
  state.roles.delete('bob');
  try {
    await error(call(room+'changes?afterSequence=0'),403,'TEAM_MEMBERSHIP_REVOKED');
  } finally {
    release.resolve();
  }
  await error(delayed,403,'FORBIDDEN');
  assert.equal(worker.sql.prepare("SELECT count(*) AS count FROM im_messages WHERE client_id='delayed'").get().count,0);
  state.roles.set('bob','MEMBER');
  await t.test('a status refusal invalidates an earlier message even after immediate readmission', async () => {
    const paused = Promise.withResolvers(), resume = Promise.withResolvers();
    const before = await ok(call(room+'changes?afterSequence=0',undefined,'alice'));
    waitForMembership = async () => { paused.resolve(); await resume.promise; };
    const pending = call(room+'messages',{body:'not delivered',clientId:'older'});
    await paused.promise;
    state.roles.delete('bob');
    try {
      await error(call('/v1/team/status'),403,'TEAM_MEMBERSHIP_REVOKED');
    } finally {
      state.roles.set('bob','MEMBER');
      resume.resolve();
    }
    await error(pending,403,'FORBIDDEN');
    assert.equal(worker.sql.prepare("SELECT count(*) AS n FROM im_messages WHERE client_id='older'").get().n,0);
    assert.deepEqual(await ok(call(room+'changes?afterSequence=0',undefined,'alice')),before);
  });
  for (const batch of [false, true]) {
    await t.test('IM refusal also rolls back '+(batch ? 'a sync batch' : 'a sync write'), async () => {
      const paused = Promise.withResolvers(), resume = Promise.withResolvers();
      const key = batch ? 'batch' : 'single';
      const item = {namespace,policyRevision:1,mutation:{key,operationId:key,base:0,value:{format:1,spaceId:space,
        project:{id:key,title:'Test',created_at:'2026-12-10T12:00:00.000Z',updated_at:'2026-12-10T12:00:00.000Z'},plugins:[]}},attachments:[]};
      const counts = () => ['sync_events','sync_receipts','sync_heads'].map(table =>
        worker.sql.prepare('SELECT count(*) AS n FROM '+table).get().n);
      const initial = counts(), usage = await ok(call('/v1/quota'));
      waitForMembership = async () => { paused.resolve(); await resume.promise; };
      const pending = call('/v1/changes',batch ? {changes:[item]} : item);
      await paused.promise;
      state.roles.delete('bob');
      try {
        await error(call(room+'bootstrap'),403,'TEAM_MEMBERSHIP_REVOKED');
      } finally {
        state.roles.set('bob','MEMBER');
        resume.resolve();
      }
      await error(pending,403,'TEAM_ACCESS_CHANGED');
      assert.deepEqual(counts(),initial);
      assert.deepEqual(await ok(call('/v1/quota')),usage);
      assert.equal((await ok(call('/v1/changes',item))).accepted,true);
    });
  }
  for (const removed of [false,true]) {
    await t.test('personal IM refusal fences team sync only after confirmed absence: ' + removed, async () => {
      const paused = Promise.withResolvers(), resume = Promise.withResolvers();
      const key = removed ? 'departed' : 'retained';
      const mutation = {key,operationId:key,base:0,value:{format:1,spaceId:space,plugins:[],
        project:{id:key,title:'Test',created_at:'2026-12-10T12:00:00.000Z',updated_at:'2026-12-10T12:00:00.000Z'}}};
      waitForMembership = async () => { paused.resolve(); await resume.promise; };
      const pending = call('/v1/changes',{namespace,policyRevision:1,attachments:[],mutation});
      await paused.promise;
      if (removed) state.roles.delete('bob');
      denyDetail = true;
      try {
        await error(worker.request('https://sync.test/v1/im/shares?tenantId=team1',
          {method:'GET',headers:{Authorization:'Bearer bob'}}),403,'FORBIDDEN');
      } finally {
        denyDetail = false;
        state.roles.set('bob','MEMBER');
        resume.resolve();
      }
      if (removed) await error(pending,403,'TEAM_ACCESS_CHANGED');
      else assert.equal((await ok(pending)).accepted,true);
      const stored = worker.sql.prepare('SELECT COUNT(*) AS n FROM sync_events WHERE space=? AND key=?').get(space,key);
      assert.equal(stored.n,removed ? 0 : 1);
    });
  }
  state.grants['work.im.post'].MEMBER='SELF';
  await error(send(),403,'TEAM_POLICY_DENIED');
  await ok(call(room+'bootstrap'));
  state.active=false;
  await ok(call(room+'bootstrap'));
  await error(call(room+'messages',{body:'retained',clientId:'two'},'alice'),409,'TEAM_SYNC_READ_ONLY');
  state.active=true;
  const retract=user=>call(room+'retract',{messageId:message.id},user);
  await error(retract('bob'),403,'TEAM_POLICY_DENIED');
  await ok(retract('alice'));
  const afterRetract=(await ok(call(room+'changes?afterSequence='+message.sequence))).messages[0];
  assert.equal(afterRetract.body,'…');
  assert.equal(afterRetract.sequence,message.sequence);
  assert.equal(typeof afterRetract.retractedAt,'number');
  // Original sequence stays valid for read cursors after retraction.
  await ok(call(room+'read',{target:'main',sequence:message.sequence},'bob'));
  // Retracting an already-retracted message is idempotent and keeps the room head unchanged.
  const retractedHead=(await ok(call(room+'bootstrap',undefined,'alice'))).room.lastSequence;
  await ok(retract('alice'));
  assert.equal((await ok(call(room+'bootstrap',undefined,'alice'))).room.lastSequence,retractedHead);
  await ok(call(room+'archive',{},'alice'));
  await error(call(room+'messages',{body:'archived',clientId:'no'},'alice'),403,'FORBIDDEN');
  state.grants['work.im.read'].MEMBER='NONE';
  await error(call(room+'changes?afterSequence=0'),403,'TEAM_POLICY_DENIED');
  state.grants['work.im.read'].MEMBER='ALL';
  state.active=false;await ok(call(room+'messages'));await ok(ensure());
  state.seat=false;await error(call(room+'messages'),403,'TEAM_SEAT_REVOKED');
  state.roles.delete('bob');await error(call(room+'messages'),403,'TEAM_MEMBERSHIP_REVOKED');
  // Shared project room (catalog=false): disabled team OWNER can still open an existing room read-only.
  state.active=true;
  const shared=await ok(worker.request('https://sync.test/v1/im/shares',{method:'POST',
    headers:{Authorization:'Bearer alice'},body:JSON.stringify({tenantId:tenant,localProjectId:'local-ro',title:'Shared ReadOnly'})}));
  const sharedEnsure=user=>worker.request('https://sync.test/v1/im/rooms/ensure',{method:'POST',
    headers:{Authorization:'Bearer '+user},body:JSON.stringify({tenantId:tenant,projectId:shared.projectId})});
  const sharedRoom=await ok(sharedEnsure('alice'));
  state.active=false;
  assert.equal((await ok(sharedEnsure('alice'))).id,sharedRoom.id);
  await error(sharedEnsure('bob'),403,'FORBIDDEN');
});
