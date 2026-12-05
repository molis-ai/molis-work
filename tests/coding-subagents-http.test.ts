import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";

test('Coding child controls bind original run, keep acceptance separate, reject stale and foreign requests',async()=>{
  const home=mkdtempSync(join(tmpdir(),'coding-child-http-')),dbPath=join(home,'board.db');seedDemoBoard(dbPath);let store=new LocalProjectDatabase(dbPath);
  const sessions=codingSessions(home, DEMO_PROJECT_ID);await sessions.create(noEffect, {project_id:DEMO_PROJECT_ID,session_id:'app',title:'App',runtime_id:'prologue',at:new Date().toISOString()});await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID,'app','sdk',new Date().toISOString());
  let state='running',cancels=0;
  const agentHost={async invoke<I,O>(definition:{capability_id:string},args:I):Promise<O>{
      const input=args as any[];
      if(input[0]?.session_id!=='sdk'||input[1]?.run_id!=='parent')throw new Error('not original parent');
      if(definition.capability_id===agent.listSubagents.capability_id)return [{subagent_id:'child',parent_run:input[1],role_id:'coding-reader',task:'read',state,result:'candidate',workspace_path:home}] as O;
      // Who stops it is the caller the host knows, never a field of the input (R8 rule 4).
      if(definition.capability_id===agent.commandSubagent.capability_id){
        assert.equal(input[2],'child');assert.equal(input.length,4);
        if(input[3].child_run.run_id==='old-child-run')return {state:'not-applied',reason:'The original run changed'} as O;
        if(input[3].request_id==='unknown-stop')return {state:'unknown'} as O;
        assert.deepEqual(input[3],{kind:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}});cancels++;return {state:'applied',run:input[3].child_run} as O;
      }
      throw new Error('Unexpected capability');
    }};
  const host=()=>withFakeAgentHost({store,...openProjectVersionStores(store),homeDirectory:home,projectId:DEMO_PROJECT_ID,actions:pluginActions(store,DEMO_PROJECT_ID),actorId:'web-user',escapeHtml:(v:unknown)=>String(v),translate:(v:string)=>v,
    agentHost});
  const server=createServer((req,res)=>{void handleProjectPluginHttp(req,res,new URL(req.url!,'http://localhost'),host()).catch(error=>{res.writeHead(500);res.end(String(error));});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');
  const post=async(body:any,child='child',run='parent')=>{const res=await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app/runs/${run}/subagents/${child}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:res.status,body:await res.json()};};
  try{
    assert.equal((await post({action:'accepted',expected_revision:0})).status,400);
    assert.equal((await post({action:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}},'foreign')).status,400);assert.equal((await post({action:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}},'child','other')).status,400);assert.equal(cancels,0);
    assert.equal((await post({action:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}})).status,200);assert.equal(cancels,1);
    // SAI-08/14: the existing timeline and result controls use HTTP success to show "requested".
    for(const action of ['stop','retry','extend-budget']){
      const refused=await post({action,request_id:'stale-'+action,child_run:{session_id:'child-session',run_id:'old-child-run'}});
      assert.equal(refused.status,400,'the original control reports refusal before the browser shows success');
    }
    const unknown=await post({action:'stop',request_id:'unknown-stop',child_run:{session_id:'child-session',run_id:'child-run'}});
    assert.equal(unknown.status,400);
    assert.notDeepEqual(unknown.body,(await post({action:'stop',request_id:'stale-stop',child_run:{session_id:'child-session',run_id:'old-child-run'}})).body);
    assert.equal(cancels,1);
    state='completed';assert.equal((await post({action:'needs-work',expected_revision:0,notes:''})).status,400);
    assert.equal((await post({action:'needs-work',expected_revision:0,notes:'缺少文件依据'})).status,200);
    assert.equal((await post({action:'accepted',expected_revision:0})).status,400);
    await releaseProjectPlugins(store,DEMO_PROJECT_ID);store.close();store=new LocalProjectDatabase(dbPath);
    assert.equal((await post({action:'accepted',expected_revision:0})).status,400,'revision and verdict persist after reopen');
    assert.equal((await post({action:'accepted',expected_revision:1,notes:'已独立核对'})).status,200);
    assert.equal(state,'completed','verdict does not modify execution state');assert.equal(cancels,1,'verdict does not execute or stop again');
    state='reconcile-required';assert.equal((await post({action:'accepted',expected_revision:2})).status,400);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await releaseProjectPlugins(store,DEMO_PROJECT_ID);store.close();rmSync(home,{recursive:true,force:true});}
});
