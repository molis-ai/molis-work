import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';

export const plugin='94020ba8-1177-4976-a21a-f2ee58b702e2';
export const target={channel:'room',project:'shared',plugin,room:'meeting'};

export async function roomCatalog(transport) {
  const spaceId = 'space_' + createHash('sha256').update(JSON.stringify(['https://auth.example.test','work','TENANT','t'])).digest('hex');
  const headers = {Authorization:'Bearer bob','X-Molis-Team-Id':'t','Content-Type':'application/json'};
  const selection = {plugin_uuid:'io.molis.work.module.projects.v1',collection_id:'projects'};
  const namespace = JSON.stringify([selection.plugin_uuid, selection.collection_id]);
  async function call(path,method,body) {
    const response=await transport('https://sync.example.test/v1/'+path,{method,headers,body:JSON.stringify(body)});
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
  return update;
}
