import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { fakeActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { MolisWorkLocalHost, molisWorkHostProjectReference, LocalProjectDatabase, openProjectVersionStores, restoreWorkAssets, readRestoredAssets } from "@molis-ai/molis-work-app-local-host";
import { installProducers } from "./fixtures/installed-producers.js";
import { openServerDatabase, Identity, ServerEvents, ContinuityService, CONTINUITY_BASE_ACTIONS, startServer, memberClientId } from "@molis-ai/molis-work-module-local-collab";
import type { ActionFactory } from "@molis-ai/molis-work-module-local-collab";
import { artifactContentDigest, canonicalArtifactJson } from "@molis-ai/molis-work-module-artifacts";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";

class Client {
  cookie="";
  constructor(readonly origin:()=>string) {}
  async request(path:string,input?:unknown,extra?:Record<string,string>) {
    const response=await fetch(this.origin()+path,{method:input===undefined?"GET":"POST",headers:{cookie:this.cookie,...(input===undefined?{}:{origin:this.origin(),"content-type":"application/json"}),...extra},body:input===undefined?undefined:JSON.stringify(input)});
    if(response.headers.has("set-cookie"))this.cookie=response.headers.get("set-cookie")!.split(";")[0]!;
    const value=await response.json();return {status:response.status,value};
  }
  async get(path:string) {const r=await this.request('/continuity/api'+path);assert.equal(r.status,200,JSON.stringify(r.value));return r.value;}
  async post(path:string,input:unknown) {const r=await this.request('/continuity/api'+path,input);assert.equal(r.status,200,JSON.stringify(r.value));return r.value;}
}

test("BLIND-25 real Artifact continuity survives pairing, two members, revocation, restart and asset relocation without Goals coupling", {timeout:120000}, async()=>{
  const directory=await mkdtemp(join(tmpdir(),'molis-continuity-'));
  let host=new MolisWorkLocalHost({homeDirectory:directory,membersWithoutCatalog:"every shipped plugin",completeText:null});
  const projectId='shared-project';
  const dbPath=join(directory,'project.sqlite');
  const db=new LocalProjectDatabase(dbPath);
  writeProjectRoot(db.db,projectId,new Date().toISOString());
  installProducers(db.db,{plugin_id:'3fcbfd13-5353-4ea8-8119-111e4bff3529',artifact_types:['io.test.document']});
  const {artifact} = openProjectVersionStores(db).artifacts.commands.registerVersion({...pinnedArtifact('操作说明'),project_id:projectId,artifact_id:'shared-artifact',version:2,actor_id:'desktop',artifact_type_id:'io.test.document',schema_version:1,
    producer:{plugin_id:'3fcbfd13-5353-4ea8-8119-111e4bff3529',binding_signature:'original'},content:{kind:'inline',payload:{content:'实际固定成果正文'}},metadata:{title:'操作说明',source_path:'/private/home/never-export'},scope:'team_project',team_share_authorized:true});
  db.close();
  const ref=molisWorkHostProjectReference({projectId,databasePath:dbPath});
  let hold:Promise<void>|null=null,entered:()=>void=()=>{};
  const invokedCapabilities: string[] = [];
  const factory:ActionFactory=({projectId,memberId,validate,signal})=>{
    const client=host.actionClient(ref);
    return {caller:{actor_id:memberClientId(memberId),project_id:projectId,audience:'user', principal: { kind: "human", entry: "workbench" },permissions:['artifacts:read'],allowed_actions:CONTINUITY_BASE_ACTIONS,validate_authority:validate,signal},client:fakeActionClient({discover:c=>client.discover(c),invoke:async(c,a,i)=>{
      invokedCapabilities.push(a.capability_id);
      if(hold && a.capability_id==='artifacts.read'){entered();await hold;}
      return client.invoke(c,a,i);
    }})};
  };
  let storage=openServerDatabase(join(directory,'server'));
  let identity=new Identity(storage.db),events=new ServerEvents(storage.db),service=new ContinuityService(storage.db,identity,events,factory);
  const owner=identity.createMember('桌面用户');
  const manyRefs=Array.from({length:101},()=>({version_uuid:crypto.randomUUID()}));
  service.registerProject({id:'catalog-only',title:'共享资料',item_ids:[],artifacts:manyRefs},owner.id);
  const catalog=storage.db.prepare('SELECT scope_json FROM mw_projects WHERE id=?').get('catalog-only');
  assert.deepEqual(JSON.parse(String(catalog?.scope_json)).artifacts,manyRefs);
  service.registerProject({id:projectId,title:'设备接续',item_ids:[],artifacts:[{version_uuid:artifact.version_uuid}]},owner.id);
  let running=await startServer({identity,events,continuity:service,port:0});
  const desktop=new Client(()=>running.origin),phone=new Client(()=>running.origin),member=new Client(()=>running.origin),viewer=new Client(()=>running.origin);
  const path=`/projects/${projectId}`;
  try {
    assert.equal((await desktop.get('/session')).member,null);
    const bootstrap=identity.code('bootstrap',owner.id).code;
    await desktop.post('/connect',{code:bootstrap,display_name:'桌面用户',device_label:'桌面'});
    const pair=await desktop.post('/pair',{});
    await phone.post('/connect',{code:pair.code,display_name:'同一用户',device_label:'手机'});
    assert.equal((await phone.get('/session')).member.id,owner.id);
    assert.equal((await member.request('/continuity/api/connect',{code:pair.code,display_name:'冒用',device_label:'第三台'})).status,401);
    const first=await phone.get(path);
    assert.deepEqual(first.items,[]);
    assert.equal(first.artifacts[0].version_uuid,artifact.version_uuid);
    assert.match(first.artifacts[0].content,/实际固定成果正文/);
    assert.doesNotMatch(JSON.stringify(first),/never-export|database_path/);
    await running.close();storage.close();await host.close();
    host=new MolisWorkLocalHost({homeDirectory:directory,membersWithoutCatalog:"every shipped plugin",completeText:null});
    storage=openServerDatabase(join(directory,'server'));identity=new Identity(storage.db);events=new ServerEvents(storage.db);service=new ContinuityService(storage.db,identity,events,factory);
    running=await startServer({identity,events,continuity:service,port:0});
    assert.match((await desktop.get(path)).artifacts[0].content,/实际固定成果正文/);
    const invitation=await desktop.post(path+'/invite',{role:'editor'});
    await member.post('/connect',{code:invitation.code,display_name:'第二位成员',device_label:'团队设备'});
    const shared=await member.get(path);assert.equal(shared.project.role,'editor');assert.equal(shared.members.length,2);
    const readInvite=await desktop.post(path+'/invite',{role:'viewer'});
    await viewer.post('/connect',{code:readInvite.code,display_name:'只读成员',device_label:'只读设备'});
    assert.equal((await viewer.get(path)).project.role,'viewer');
    const command={command_id:randomUUID(),project_id:projectId,item_id:'PRIVATE',cursor:0,summary:'说明',next_step:'',next_actor:''};
    assert.equal((await viewer.request('/continuity/api'+path+'/progress',command)).status,403);
    assert.equal((await member.request('/continuity/api'+path+'/invite',{role:'owner'})).status,400);
    assert.equal((await phone.request('/continuity/api'+path+'/progress',command)).status,403);
    assert.equal((await phone.request('/continuity/api'+path+'/progress',{...command,actor_id:'forged'})).status,400);
    assert.equal((await phone.request('/continuity/api/pair',{}, {origin:'https://evil.example'})).status,403);
    const deviceRows=await desktop.get('/session');const phoneId=deviceRows.devices.find((d:any)=>d.label==='手机').id;
    assert.equal((await member.request('/continuity/api/devices/revoke',{device_id:phoneId})).status,403);
    assert.equal((await phone.get('/session')).member.id,owner.id);
    const memberId=(await member.get('/session')).member.id;
    let release!:()=>void;hold=new Promise<void>(resolve=>release=resolve);
    const reached=new Promise<void>(resolve=>entered=resolve);
    const pending=member.request('/continuity/api'+path);
    await Promise.race([reached,new Promise((_,reject)=>setTimeout(()=>reject(new Error("read never reached hold")),10000))]);
    await desktop.post(path+'/revoke',{member_id:memberId});release();
    assert.equal((await pending).status,403);hold=null;
    assert.equal((await member.request('/continuity/api'+path)).status,403);
    await desktop.post('/devices/revoke',{device_id:phoneId});
    assert.equal((await phone.get('/session')).member,null);
    assert.equal((await phone.request('/continuity/api'+path)).status,401);
    const bundle=await desktop.get(path+'/assets');assert.doesNotMatch(JSON.stringify(bundle),/never-export|database_path/);
    assert.deepEqual(bundle.sections,[]);
    assert.equal(bundle.artifacts[0].version_uuid,artifact.version_uuid);
    assert.equal(bundle.artifacts[0].supersedes_version,null);
    assert.equal(Object.hasOwn(bundle.artifacts[0],"source_supersedes_version"),false);
    assert.equal(invokedCapabilities.every(id => id === "artifacts.read"), true, "continuity invokes only neutral artifacts.read");
    // D0002-04: exporting a shared version grants no authority to share it in a destination Home.
    await assert.rejects(()=>restoreWorkAssets(bundle,join(directory,'refused-team-device')),{code:'actions.forbidden'});
    assert.ok(!(await readdir(directory)).includes('refused-team-device'));
    // A separate, explicitly personal input exercises permitted local restore; production never rewrites a team's scope.
    const personalBundle={...bundle,artifacts:bundle.artifacts.map((asset:typeof bundle.artifacts[number])=>({...asset,scope:'personal'}))};
    const unadopted=await mkdtemp(join(directory,'unadopted-'));
    await writeFile(join(unadopted,'retained.txt'),'retained');
    await assert.rejects(()=>restoreWorkAssets(personalBundle,unadopted),{code:'memory.unavailable'});
    assert.deepEqual(await readdir(unadopted),['retained.txt'],'refused Home has no recovery identity or catalog writes');
    assert.equal(await readFile(join(unadopted,'retained.txt'),'utf8'),'retained');
    const restored=await restoreWorkAssets(personalBundle,join(directory,'new-device'));
    assert.equal(restored.restored,1);assert.ok(restored.warnings.some(w=>w.includes('3fcbfd13-5353-4ea8-8119-111e4bff3529')));
    const moved=await readRestoredAssets(join(directory,'new-device'),projectId);
    assert.equal(moved.artifacts[0]?.version_uuid,artifact.version_uuid);assert.equal(moved.artifacts[0]?.artifact_id,'shared-artifact');assert.equal(moved.artifacts[0]?.version,2);
    assert.deepEqual(moved.artifacts[0]?.payload,{content:'实际固定成果正文'});
    await restoreWorkAssets(personalBundle,join(directory,'new-device'));assert.equal((await readRestoredAssets(join(directory,'new-device'),projectId)).artifacts.length,1);
    const tampered=structuredClone(personalBundle);tampered.artifacts[0].content.payload={content:'tampered'};
    await assert.rejects(()=>restoreWorkAssets(tampered,join(directory,'bad-device')),{ code: "artifacts.artifact.hash_mismatch", kind: "invalid", text_key: "common.error.invalid" });
    const foreign=structuredClone(personalBundle);foreign.artifacts[0].content={kind:'reference',content_ref:'../../private-home',digest:'x',size_bytes:3,available:true};
    await assert.rejects(()=>restoreWorkAssets(foreign,join(directory,'bad-reference')),{ code: "assets.external_reference", kind: "invalid", text_key: "workbench.work-assets.error.external" });
  } finally {await running.close();storage.close();await host.close();await rm(directory,{recursive:true,force:true});}
});

test("BLIND-25 Continuity serves artifacts-only projects cleanly and refuses retired Goals progress lookups without invoking Goals actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-continuity-role-"));
  const storage = openServerDatabase(join(directory, "server"));
  const identity = new Identity(storage.db), events = new ServerEvents(storage.db);
  const longName = "名".repeat(41);
  const owner = identity.createMember(longName);
  assert.equal(owner.display_name, longName);
  assert.throws(() => identity.createMember("   "), { code: "im.invalid_input", status: 400, text_key: "workbench.local-collab.error.name-required" });
  const bootstrap = identity.code("bootstrap", owner.id).code;
  const session = identity.connect({ code: bootstrap, display_name: "Owner", device_label: "test" }, { headers: {} } as never, { setHeader() {} } as never, false);
  const invoked: string[] = [];

  const service = new ContinuityService(storage.db, identity, events, ({ projectId, memberId, validate, signal }) => ({
    caller: { actor_id: memberClientId(memberId), project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: memberClientId(memberId) }, permissions: [], validate_authority: validate, signal },
    client: fakeActionClient({
      discover: async () => [],
      invoke: async (_caller, action) => {
        invoked.push(action.capability_id);
        throw new Error(`unexpected action ${action.capability_id}`);
      },
    }),
  }));

  try {
    // 1. Artifacts-only project without Goals works cleanly.
    const title = "纯成果项目\n  ".repeat(45) + "最后一行";
    service.registerProject({ id: "no-goals", title, item_ids: [], artifacts: [] }, owner.id);
    assert.equal(service.projects(session).find(project => project.id === "no-goals")?.title, title);
    const emptyRead = await service.read(session, "no-goals");
    assert.deepEqual(emptyRead.items, []);
    const emptyAssets = await service.assets(session, "no-goals");
    assert.deepEqual(emptyAssets.sections, []);

    // 2. Requesting progress items returns explicit unavailable without issuing any Goals-specific action call.
    service.registerProject({ id: "with-items", title: "旧进展项", item_ids: ["M-1"], artifacts: [] }, owner.id);
    await assert.rejects(() => service.read(session, "with-items"), { code: "im.continuity.progress_unavailable" });
    await assert.rejects(() => service.progress(session, {
      command_id: randomUUID(), project_id: "with-items", item_id: "M-1", cursor: 0,
      summary: "尝试提交", next_step: "", next_actor: "",
    }), { code: "im.continuity.progress_unavailable" });
    assert.deepEqual(invoked, [], "no Goals-coupled states.read/progress.receipt/progress.record action is ever invoked");
  } finally {
    storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a version its plugin keeps itself is shared and exported with its content, and one whose content cannot be read is not shared", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-continuity-kept-"));
  const storage = openServerDatabase(join(directory, "server"));
  t.after(async () => { storage.close(); await rm(directory, { recursive: true, force: true }); });
  const identity = new Identity(storage.db), version_uuid = randomUUID(), body = { text: "插件自己保存的正文" };
  const owner = identity.createMember("桌面用户");
  const session = identity.connect({ code: identity.code("bootstrap", owner.id).code, display_name: "桌面用户", device_label: "桌面" },
    { headers: {} } as never, { setHeader() {} } as never, false);
  // What `artifacts.read` answers for such a version: the index row without content, the content only when it is asked for.
  const row = { version_uuid, artifact_id: "kept-line", version: 1, title: "方案", artifact_type_id: "io.test.document", schema_version: 1, owner_actor_id: "desktop",
    producer_plugin_id: "3fcbfd13-5353-4ea8-8119-111e4bff3529", producer_binding_signature: "original", content_kind: "reference", content_ref: version_uuid,
    content_digest: artifactContentDigest(canonicalArtifactJson(body)), size_bytes: Buffer.byteLength(canonicalArtifactJson(body)), payload: null, metadata: {}, scope: "personal", origin: { kind: "imported", file_name: "方案.md" },
    media_type: "application/json", availability: "available", lifecycle_state: "active", supersedes_version: null };
  let readable = true;
  const service = new ContinuityService(storage.db, identity, new ServerEvents(storage.db), ({ projectId, memberId, validate, signal }) => ({
    caller: { actor_id: memberClientId(memberId), project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: ["artifacts:read"], validate_authority: validate, signal },
    client: fakeActionClient({
      discover: async () => [],
      invoke: async (_caller, action, input) => {
        assert.equal(action.capability_id, "artifacts.read");
        const asked = input as { reference: { version_uuid: string }; with_content?: boolean };
        assert.deepEqual(asked.reference, { version_uuid });
        if (!readable) throw new ActionError("actions.subject_unavailable", "这一版暂时读不到");
        return { selected: asked.with_content ? { ...row, payload: body } : row } as never;
      },
    }),
  }));
  service.registerProject({ id: "kept", title: "自存成果", item_ids: [], artifacts: [{ version_uuid }] }, owner.id);
  assert.deepEqual(JSON.parse((await service.read(session, "kept")).artifacts[0]!.content), body);
  const bundle = await service.assets(session, "kept");
  assert.deepEqual(bundle.artifacts[0]?.content, { kind: "inline", payload: body });
  assert.equal(bundle.artifacts[0]?.version_uuid, version_uuid);
  assert.deepEqual(bundle.dependencies.map(item => item.credential_required), [false]);
  // The exported package holds the content itself, so another device restores the same version without the plugin that kept it.
  await restoreWorkAssets(bundle, join(directory, "restored"));
  const [restored] = (await readRestoredAssets(join(directory, "restored"), "kept")).artifacts;
  assert.deepEqual([restored?.version_uuid, restored?.payload, restored?.content_kind], [version_uuid, body, "inline"]);
  readable = false;
  await assert.rejects(() => service.read(session, "kept"), { code: "actions.subject_unavailable" });
  await assert.rejects(() => service.assets(session, "kept"), { code: "actions.subject_unavailable" });
});
