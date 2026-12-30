import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';

export const plugin='94020ba8-1177-4976-a21a-f2ee58b702e2';
export const target={channel:'room',project:'shared',plugin,room:'meeting'};

export async function roomCatalog(transport) {
  const spaceId = 'space_' + createHash('sha256').update(JSON.stringify(['https://auth.example.test','work','TENANT','t'])).digest('hex');
  const headers = {Authorization:'Bearer bob','X-Molis-Team-Id':'t','Content-Type':'application/json'};
  const selection = {plugin_uuid:'io.molis.work.module.projects.v1',collection_id:'projects'};
  const namespace = JSON.stringify([selection.plugin_uuid, selection.collection_id]);
  async function call(path,method,body,user='bob') {
    const response=await transport('https://sync.example.test/v1/'+path,{method,headers:{...headers,Authorization:'Bearer '+user},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    return result;
  }
  await call('policy','PUT',{spaceId,revision:0,selections:[selection]});
  const heads=new Map();
  async function update(key,plugins=[plugin],title=key) {
    const time='2026-12-10T12:00:00.000Z';
    const value=plugins===null ? null : {format:1,spaceId,plugins,project:{id:key,title,created_at:time,updated_at:time}};
    const mutation={key,base:heads.get(key)??0,operationId:randomUUID(),value};
    const {revision}=await call('changes','POST',{namespace,policyRevision:1,attachments:[],mutation});
    heads.set(key,revision);
  }
  await update(target.project);
  await inviteEditor(transport,target.project,"bob","alice");
  return update;
}

export async function inviteEditor(transport,projectId,actor,userId){
  const invitationId=randomUUID();
  const call=async(user,body)=>{
    const r=await transport("https://sync.example.test/v1/team/projects",{method:"POST",headers:{Authorization:"Bearer "+user,"X-Molis-Team-Id":"t","Content-Type":"application/json"},body:JSON.stringify({projectId,...body})});
    assert.equal(r.status,200,JSON.stringify(await r.json()));
  };
  await call(actor,{operationId:invitationId,revision:1,
    action:'invite',userId,membershipId:'member-'+userId,role:'editor'});
  await call(userId,{operationId:randomUUID(),revision:2,action:'accept',invitationId});
}

// Reassigning a seat does not restore the old lead grant. The owner and
// returning lead must approve it before these tests resume their room work.
export async function reinstateLead(transport) {
  async function call(user,body) {
    const url='https://sync.example.test/v1/team/projects'+(body?'':'?projectId=shared');
    const reply=await transport(url,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+user,
      'X-Molis-Team-Id':'t','Content-Type':'application/json'},body:body && JSON.stringify({projectId:'shared',...body})});
    const result=await reply.json();
    assert.equal(reply.status,200,JSON.stringify(result));
    return result;
  }
  const {revision,reinstate}=await call('owner');
  assert.equal(reinstate,true);
  const invitationId=randomUUID();
  await call('owner',{revision,operationId:invitationId,confirm:true,action:'reinstate'});
  await call('bob',{revision:revision+1,operationId:randomUUID(),action:'accept',invitationId});
}
