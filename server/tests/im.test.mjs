import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {discussionAuthority} from '../../apps/sync-worker/fixtures/team-im.mjs';

test('T5 catalog project discussion, moderation and copy admission use live tenant grants and seats',async t=>{
  const origin='https://auth.example.test', {state,teamAuth}=discussionAuthority();
  const worker=await openWorker((url,init)=>{
    const req=new Request(url,init);
    return new URL(req.url).pathname==='/api/v1/users/me'
      ? Response.json({data:{user:{userId:req.headers.get('Authorization').slice(7),issuer:origin},session:{applicationId:'work'}}})
      : teamAuth.member(req,Response);
  },origin,'work',{teamAuth});
  t.after(worker.close);
  worker.sql.exec(readFileSync('server/migrations/0002_im.sql', 'utf8'));
  const tenant='team1',space='space_'+createHash('sha256').update(JSON.stringify([origin,'work','TENANT',tenant])).digest('hex');
  const call=(path,body,user='bob',method=body===undefined?'GET':'POST')=>worker.request('https://sync.test'+path,{method,
    headers:{Authorization:'Bearer '+user,'X-Molis-Team-Id':tenant},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const ok=async p=>{const r=await p,b=await r.json();assert.equal(r.status,200,JSON.stringify(b));return b;};
  const error=async(p,status,code)=>{const r=await p;assert.deepEqual([r.status,await r.json()],[status,{error:code}]);};
  const selection={plugin_id:'io.molis.work.module.projects.v1',publisher_id:'molis',publisher_signature:'official-project-catalog-binding',collection_id:'projects',schema_version:1};
  await ok(call('/v1/policy',{spaceId:space,revision:0,selections:[selection]},'alice','PUT'));
  const pid='project-copy',namespace=JSON.stringify(Object.values(selection));
  await ok(call('/v1/changes',{namespace,policyRevision:1,mutation:{key:pid,operationId:'create',base:0,value:{format:1,spaceId:space,
    project:{id:pid,title:'Independent',created_at:'now',updated_at:'now'},plugins:[]}},attachments:[]}));
  const ensure=()=>call('/v1/im/rooms/ensure',{tenantId:tenant,projectId:pid});
  const {id}=await ok(ensure()),room='/v1/im/rooms/'+id+'/';
  const send=()=>call(room+'messages',{body:'Project facts',clientId:'one'});
  const {message}=await ok(send());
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
  assert.equal((await ok(call(room+'changes?afterSequence='+message.sequence))).messages[0].body,'…');
  await ok(call(room+'archive',{},'alice'));
  await error(call(room+'messages',{body:'archived',clientId:'no'},'alice'),403,'FORBIDDEN');
  state.grants['work.im.read'].MEMBER='NONE';
  await error(call(room+'changes?afterSequence=0'),403,'TEAM_POLICY_DENIED');
  state.grants['work.im.read'].MEMBER='ALL';
  const access=(bytes=1)=>call('/v1/team/copy-access',{bytes,plugins:true});
  assert.equal((await ok(access())).teamId,tenant);
  await error(access(100001),413,'SYNC_QUOTA_EXCEEDED');
  for(const grant of ['work.project.create','work.plugin.manage']){
    state.grants[grant].MEMBER='NONE';await error(access(),403,'TEAM_POLICY_DENIED');state.grants[grant].MEMBER='ALL';
  }
  state.active=false;await ok(call(room+'messages'));await ok(ensure());await error(access(),409,'TEAM_SYNC_READ_ONLY');
  state.seat=false;await error(call(room+'messages'),403,'TEAM_SEAT_REVOKED');
  state.roles.delete('bob');await error(call(room+'messages'),403,'TEAM_MEMBERSHIP_REVOKED');
});
