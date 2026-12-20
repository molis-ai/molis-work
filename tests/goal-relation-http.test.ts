import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from 'node:assert/strict';
import test from 'node:test';
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { openGoalBrowser } from './fixtures/goal-browser.js';
import { boardSnapshot, goalApplicationFor, seedBoard } from "./fixtures/goal-application.js";

test('Relation HTTP validates direction/type/project scope and replays writes without duplicate history',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,"user",seedBoard,null,undefined,undefined,{projectPlugins:["goals"]});if(!b)return;
  const projectId=b.projectId!;
  const app=goalApplicationFor(b.store, projectId);
  for(const [goal_id,title] of [['CORE','核心执行目标'],['PLATFORM','平台能力目标']] as const){
    app.goalEvents.createIntent({project_id:projectId,goal_id,title,outcome:'验证关系 HTTP 边界',actor_id:'relation-http-test',actor_kind:'user',idempotency_key:`seed-${goal_id}`});
  }
  const other=await createProject(b.web, '其他隔离项目');
  await addProjectPlugin(b.web, other.project_id, builtinPluginUuid('goals'));
  const prefix=`/projects/${projectId}`;
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+prefix+'/'},b.sessionId));
  // The page names the act in the body (a retry replays by that key) and spends a fresh Host one-time key per attempt.
  const post=(path:string,body:unknown,key:string)=>b.evaluate<{status:number,body:any}>(`(async()=>{const r=await fetch(${JSON.stringify(path)},{method:'POST',headers:{...globalThis.molisWorkControlHeaders(),'x-molis-work-idempotency-key':crypto.randomUUID()},body:JSON.stringify({...${JSON.stringify(body)},idempotency_key:${JSON.stringify(key)}})});return {status:r.status,body:await r.json()}})()`);
  const payload={direction:'incoming',target_goal_id:'PLATFORM',type:'extends',reason:'独立关系HTTP验收'};
  const count=boardSnapshot(b.store, projectId).relations.length;
  for(const invalid of [{...payload,type:'unknown'},{...payload,direction:'unknown'}])assert.equal((await post(prefix+'/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/relations',invalid,'invalid-payload')).status,400);
  const wrongProject=await post(`/projects/${other.project_id}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/relations`,payload,'wrong-project');
  assert.deepEqual([wrongProject.status,wrongProject.body.code],[404,'goals.not_found']);
  assert.equal(boardSnapshot(b.store, projectId).relations.length,count);
  const unauthorized=await b.evaluate<number>(`fetch('${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/relations',{method:'POST',body:'{}'}).then(r=>r.status)`);
  assert.equal(unauthorized,403);
  const first=await post(prefix+'/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/relations',payload,'create-relation');
  assert.equal(first.status,200,JSON.stringify(first.body));
  const retry=await post(prefix+'/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/CORE/relations',payload,'create-relation');
  assert.equal(retry.body.replayed,true,JSON.stringify(retry));assert.equal(retry.body.relation_id,first.body.relation_id);
  assert.equal(boardSnapshot(b.store, projectId).relations.length,count+1);
  const path=prefix+'/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/relations/'+first.body.relation_id+'/deactivate';
  const deactivated=await post(path,{reason:'验收完毕解除'},'remove-relation');assert.equal(deactivated.status,200);
  assert.equal((await post(path,{reason:'验收完毕解除'},'remove-relation')).body.replayed,true);
  assert.equal(boardSnapshot(b.store, projectId).relations.find(r=>r.relation_id===first.body.relation_id)?.state,'inactive');
  const history=goalApplicationFor(b.store, projectId).goalsStore.readEventsDescending(projectId).filter(e=>e.object_id===first.body.relation_id);
  assert.equal(history.filter(e=>e.type===`${GOALS_PLUGIN_ID}:relation.added`).length,1);assert.equal(history.filter(e=>e.type===`${GOALS_PLUGIN_ID}:relation.deactivated`).length,1);
});
