import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { discoverRuntimeSyncCollections, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-spaces.js";
import { publishWorkProducts } from "../apps/local-host/dist/team-workbench-sync.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openJellyStore, openPagesStore, openTodoStore, openDatasetStore, openPptStore } from "./fixtures/plugin-sync-stores.js";

test("team owner projections send saved fields only and acknowledge the exact native revision",async t=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),"team-desk-native-")));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const space=teamStorageSpace("https://auth.example.test","work","one");
  ensureStorageSpace(home,space);
  const check=()=>{};
  const currentStatus=()=>({teamId:"one",role:"MEMBER",active:true,seatAssigned:true,syncEnabled:true,readOnly:false,
    limitBytes:100000,usedBytes:0,planCode:null,creditBalance:null,membershipId:"m",workbenchEpoch:0,
    projectEpoch:"1".repeat(64),projectTemplate:{revision:0,plugins:[]},projectAccess:[],
    abilities:{invokeAI:false,manageAI:false,createProject:false,deleteProject:false,restoreProject:false,purgeProject:false,manageProjectPlugins:false}} as const);
  t.after(bindTeamCatalogAuthority(home,{assertCurrent:check,currentStatus,readStatus:async()=>currentStatus()}));
  const desk=await withMolisWorkProjectCatalog({homeDirectory:home},async c=>{
    const desk=await c.ensurePersonalSpace("alice");
    for(const id of ["jelly","todo","ppt","dataset","pages"].map(builtinPluginUuid)){
      if(!c.listProjectPlugins(desk.project_id).includes(id))
        await c.addProjectPlugin({project_id:desk.project_id,plugin_id:id,actor_id:"alice"});
    }
    return desk;
  });
  const s=openJellyStore(home);
  try{
    const now=new Date().toISOString();
    s.write(store=>store.insert("note",{id:"saved",title:"团队记录",body:"同步内容",day:null,revision:1,
      created_at:now,updated_at:now,other_title:null,body_marks:[]}));
  }finally{s.close();}
  const pages=openPagesStore(home,desk.project_id);
  try{
    pages.create({title:"工作文档",body:{type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"已保存正文"}]}]}});
  }finally{pages.close();}
  const todo=openTodoStore(home,undefined,desk.project_id);
  try{todo.create({title:"待办"},{actor:"user",actorId:"alice"});}finally{todo.close();}
  for(const open of [openPptStore,openDatasetStore]){
    const store=open(home,desk.project_id);
    try{store.create({title:"报告"});}finally{store.close();}
  }
  const host=new MolisWorkLocalHost({homeDirectory:home,completeText:null});
  try{
    const access=host.ensureWebCatalog(home,openMolisWorkProjectCatalog);
    const catalog=host.configurePersonalPlanning(home,access.withCatalog);
    await access.warm();
    await host.withProject(molisWorkHostProjectReference({databasePath:desk.database_path,projectId:desk.project_id}),async()=>{},{activatePlugins:true});
    await assert.rejects(discoverRuntimeSyncCollections(home,space.spaceId,host,catalog,check),{code:"actions.forbidden"});
    const owners=await discoverRuntimeSyncCollections(home,space.spaceId,host,catalog,check,true);
    const sent:Record<string,unknown>[]=[];
    for(const owner of owners){
      await publishWorkProducts(home,space.spaceId,owner,check,async(_query,body)=>{
        assert.ok(body);
        sent.push(body);
        return {accepted:true};
      });
      await publishWorkProducts(home,space.spaceId,owner,check,async()=>assert.fail("sent twice"));
    }
    assert.deepEqual(sent.map(row=>row.kind).sort(),["document","note","slides","table","task"]);
    assert.equal(sent.find(row=>row.kind==="note")?.content,"同步内容");
    assert.equal(sent.find(row=>row.kind==="document")?.content,"已保存正文");
    for(const row of sent)assert.deepEqual(Object.keys(row).sort(),["action","content","item","kind","operationId","revision","title","trashed"]);
  }finally{await host.close();}
});
