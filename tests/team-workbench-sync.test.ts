import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { ensureStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { discoverRuntimeSyncCollections, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-spaces.js";
import { bindDeskMember, deskIdentity } from "../apps/local-host/dist/team-workbench-files.js";
import { handleTeamWorkbench } from "../apps/local-host/dist/team-workbench-http.js";
import { publishWorkProducts, syncWorkbench } from "../apps/local-host/dist/team-workbench-sync.js";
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
    s.write(store=>store.insert("item",{id:"saved",title:"团队日程",kind:"event",category_id:"uncategorized",notes:"同步内容",
      start_date:"2026-12-24",end_date:"2026-12-24",start_time:null,end_time:null,time_zone:null,reminder_minutes:null,
      completed_at:null,revision:1,created_at:now,updated_at:now}));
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
    assert.deepEqual(sent.map(row=>row.kind).sort(),["document","slides","table","task","task"]);
    assert.equal(sent.find(row=>row.title==="团队日程")?.content,"同步内容");
    assert.equal(sent.find(row=>row.kind==="document")?.content,"已保存正文");
    for(const row of sent)assert.deepEqual(Object.keys(row).sort(),["action","content","item","kind","operationId","revision","title","trashed"]);
  }finally{await host.close();}
});

test("P1-9: deterministic 4xx save refusals roll back newly staged pending outbox entries so re-save and sync never deadlock", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "team-desk-4xx-")));
  const previousOrigin = process.env.MOLIS_WORK_SYNC_ORIGIN;
  const syncOrigin = "https://sync.example.test";
  process.env.MOLIS_WORK_SYNC_ORIGIN = syncOrigin;
  t.after(async () => {
    if (previousOrigin === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previousOrigin;
    await rm(home, { recursive: true, force: true });
  });
  const teamId = "team-4xx";
  const space = teamStorageSpace("https://auth.example.test", "work", teamId);
  ensureStorageSpace(home, space);
  const status: TeamSpaceStatus = {
    teamId, role: "MEMBER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
    limitBytes: 100000, usedBytes: 0, planCode: null, creditBalance: null,
    membershipId: "m-alice", workbenchEpoch: 0, projectEpoch: "1".repeat(64),
    projectTemplate: { revision: 0, plugins: [] }, projectAccess: [],
    abilities: { invokeAI: false, manageAI: false, createProject: false, deleteProject: false, restoreProject: false, purgeProject: false, manageProjectPlugins: false },
  };
  bindDeskMember(home, deskIdentity(status));
  t.after(bindTeamCatalogAuthority(home, { assertCurrent() {}, currentStatus: () => status, readStatus: async () => status }));
  const lease = {
    userId: "alice", authOrigin: "https://auth.example.test", applicationId: "work",
    signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return "token"; },
  };
  const authority = { lease, teamId, assertCurrent() {} };

  let upstreamMode: "ok" | "409" | "413" | "400" | "403" | "offline" = "ok";
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== syncOrigin) return nativeFetch(input, init);
    if (upstreamMode === "offline") throw new Error("offline");
    if (upstreamMode === "409") return Response.json({ error: "CONFLICT" }, { status: 409 });
    if (upstreamMode === "413") return Response.json({ error: "TOO_LARGE" }, { status: 413 });
    if (upstreamMode === "400") return Response.json({ error: "INVALID" }, { status: 400 });
    if (upstreamMode === "403") return Response.json({ error: "DENIED" }, { status: 403 });
    return Response.json({ accepted: true, member: status.membershipId });
  }) as typeof fetch);

  const server = createServer((req, res) => {
    void handleTeamWorkbench(req, res, new URL(req.url!, "http://127.0.0.1"), authority, home, () => status);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  const save = (fields: Record<string, unknown>) => nativeFetch(`${base}/api/team-workbench`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: "save", teamId, member: status.membershipId, workbenchEpoch: status.workbenchEpoch,
      kind: "document", title: "Draft", content: "body", revision: 0, ...fields,
    }),
  });
  const pendingRows = async () => {
    const res = await nativeFetch(`${base}/api/team-workbench?teamId=${teamId}&action=pending`);
    assert.equal(res.status, 200);
    return ((await res.json()) as { rows: Array<{ item: string; operationId: string }> }).rows;
  };

  // 1. Fresh save hitting 409 conflict rolls back pending/<item>.json so updated re-save succeeds.
  upstreamMode = "409";
  assert.equal((await save({ item: "doc-conflict", revision: 1, operationId: "op-1", content: "stale" })).status, 409);
  assert.deepEqual(await pendingRows(), []);
  upstreamMode = "ok";
  const resaved = await save({ item: "doc-conflict", revision: 2, operationId: "op-2", content: "fresh" });
  assert.equal(resaved.status, 200);
  assert.deepEqual(await resaved.json(), { accepted: true });

  // 2. Fresh save hitting 413 quota limit rolls back pending/<item>.json so shrunk re-save succeeds.
  upstreamMode = "413";
  assert.equal((await save({ item: "doc-large", revision: 0, operationId: "op-big", content: "x".repeat(5000) })).status, 413);
  assert.deepEqual(await pendingRows(), []);
  upstreamMode = "ok";
  const shrunk = await save({ item: "doc-large", revision: 0, operationId: "op-small", content: "short" });
  assert.equal(shrunk.status, 200);
  assert.deepEqual(await shrunk.json(), { accepted: true });

  // 3. Fresh saves hitting 400 or 403 also leave pending empty and never jam background syncWorkbench.
  for (const mode of ["400", "403"] as const) {
    upstreamMode = mode;
    assert.equal((await save({ item: `doc-${mode}`, revision: 0, operationId: `op-${mode}` })).status, Number(mode));
    assert.deepEqual(await pendingRows(), []);
  }
  upstreamMode = "ok";
  await syncWorkbench(home, space.spaceId, authority, new AbortController().signal);

  // 4. An offline-queued entry IS preserved when a later online retry hits 409, so save-as-copy with replaces succeeds.
  upstreamMode = "offline";
  const queued = await save({ item: "doc-offline", revision: 0, operationId: "op-off", content: "offline draft" });
  assert.equal(queued.status, 200);
  assert.deepEqual(await queued.json(), { pending: true });
  assert.deepEqual((await pendingRows()).map(row => row.item), ["doc-offline"]);
  upstreamMode = "409";
  assert.equal((await save({ item: "doc-offline", revision: 0, operationId: "op-off", content: "offline draft" })).status, 409);
  assert.deepEqual((await pendingRows()).map(row => row.item), ["doc-offline"]);
  upstreamMode = "ok";
  const copy = await save({
    item: "doc-offline-copy", revision: 0, operationId: "op-copy", content: "offline draft copy",
    replaces: { item: "doc-offline", operationId: "op-off" },
  });
  assert.equal(copy.status, 200);
  assert.deepEqual(await pendingRows(), []);

  // 5. P2-4①: An offline-queued attachment hitting 409 or 413 can be discarded cleanly via action:"discard",
  // while mismatched operationId and readOnly mode refuse deletion.
  const discard = (fields: Record<string, unknown>) => nativeFetch(`${base}/api/team-workbench`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: "discard", teamId, member: status.membershipId, workbenchEpoch: status.workbenchEpoch, ...fields,
    }),
  });
  for (const mode of ["409", "413"] as const) {
    upstreamMode = "offline";
    const queuedAtt = await save({ item: `att-${mode}`, kind: "attachment", revision: 0, operationId: `op-att-${mode}`, content: "raw" });
    assert.equal(queuedAtt.status, 200);
    assert.deepEqual(await queuedAtt.json(), { pending: true });
    upstreamMode = mode;
    assert.equal((await save({ item: `att-${mode}`, kind: "attachment", revision: 0, operationId: `op-att-${mode}`, content: "raw" })).status, Number(mode));
    assert.deepEqual((await pendingRows()).map(row => row.item), [`att-${mode}`]);

    // Wrong operationId leaves the pending attachment intact.
    assert.equal((await discard({ item: `att-${mode}`, operationId: "wrong-op" })).status, 200);
    assert.deepEqual((await pendingRows()).map(row => row.item), [`att-${mode}`]);

    // Read-only mode refuses discard with 409 (teamReadOnlyError) and preserves the pending attachment.
    (status as { readOnly: boolean }).readOnly = true;
    assert.equal((await discard({ item: `att-${mode}`, operationId: `op-att-${mode}` })).status, 409);
    assert.deepEqual((await pendingRows()).map(row => row.item), [`att-${mode}`]);
    (status as { readOnly: boolean }).readOnly = false;

    // Matching operationId removes the stuck pending attachment.
    const removed = await discard({ item: `att-${mode}`, operationId: `op-att-${mode}` });
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { discarded: true });
    assert.deepEqual(await pendingRows(), []);
  }
});
