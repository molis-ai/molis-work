import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { fakeActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { MolisWorkLocalHost, restoreWorkAssets, readRestoredAssets } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, LocalProjectDatabase, openProjectVersionStores, openVersionBody, versionBodyJson, type VersionBodyRecord } from "@molis-ai/molis-work-app-local-host/testing";
import { installProducers } from "./fixtures/installed-producers.js";
import { createLocalCollabService, CONTINUITY_BASE_ACTIONS, startServer, memberClientId } from "@molis-ai/molis-work-module-local-collab";
import type { ActionFactory } from "@molis-ai/molis-work-module-local-collab";
import { ARTIFACTS_PLUGIN_ID, artifactContentDigest, canonicalArtifactJson, libraryBodyUuid } from "@molis-ai/molis-work-module-artifacts";
import { WORK_ASSET_BUNDLE_MAX_BYTES, WORK_ASSET_VERSION_MAX_BYTES, type ArtifactVersionRecord, type WorkAssetBundle } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";

/**
 * The asset reader of a Home a case restored into, with a permission service of its own: the person reads a version's body as the Host's readers
 * do, through the one asset reader (C-11), from the asset the row names.
 */
function bodies(t: TestContext, home: string) {
  const { database, close } = memoryPermissionDatabase();
  t.after(close);
  const permissions = createPermissionService({ database, invalidations: () => () => {}, callEnded: () => () => {},
    host: { enabled: () => true, pathFloor: () => undefined, holdsPermission: () => false } });
  const reader = { homeDirectory: home, permissions: () => permissions };
  const person = (project_id: string): ActionCallContext => ({ actor_id: "person", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifacts:read"] });
  return { json: (record: VersionBodyRecord) => versionBodyJson(reader, person(record.project_id), record),
    open: (record: VersionBodyRecord) => openVersionBody(reader, person(record.project_id), record) };
}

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

test("BLIND-25 real Artifact continuity survives pairing, two members, revocation, restart and asset relocation without Goals coupling", {timeout:120000}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'molis-continuity-'));
  let host=new MolisWorkLocalHost({homeDirectory:directory,membersWithoutCatalog:"every shipped plugin",completeText:null});
  const projectId='shared-project';
  const dbPath=join(directory,'project.sqlite');
  const db=new LocalProjectDatabase(dbPath);
  writeProjectRoot(db.db,projectId,new Date().toISOString());
  installProducers(db.db,{plugin_id:'3fcbfd13-5353-4ea8-8119-111e4bff3529',artifact_types:['io.test.document']});
  // A reference to the body the 成果库 keeps in the Host's Home (batch 111-3b), which the Host reads for continuity and the bundle.
  const {artifact} = await keepLibraryVersion(directory,openProjectVersionStores(db).artifacts,{...pinnedArtifact('操作说明'),project_id:projectId,artifact_id:'shared-artifact',version:2,actor_id:'desktop',artifact_type_id:'io.test.document',schema_version:1,
    producer:{plugin_id:'3fcbfd13-5353-4ea8-8119-111e4bff3529'},payload:{content:'实际固定成果正文'},metadata:{title:'操作说明',source_path:'/private/home/never-export'}});
  db.close();
  const ref=molisWorkHostProjectReference({projectId,databasePath:dbPath});
  let hold:Promise<void>|null=null,entered:()=>void=()=>{};
  const invokedCapabilities: string[] = [];
  // Every project the server shares here is this one local project, so the caller is always in it.
  const factory:ActionFactory=({memberId,validate,signal})=>{
    const client=host.actionClient(ref);
    return {caller:{actor_id:memberClientId(memberId),project_id:projectId,audience:'user', principal: { kind: "human", entry: "workbench" },permissions:['artifacts:read'],allowed_actions:CONTINUITY_BASE_ACTIONS,validate_authority:validate,signal},client:fakeActionClient({discover:async c=>{
      if(hold){entered();await hold;}
      return client.discover(c);
    },invoke:async(c,a,i)=>{
      invokedCapabilities.push(a.capability_id);
      return client.invoke(c,a,i);
    }})};
  };
  let collab=createLocalCollabService({directory:join(directory,'server'),actions:factory});
  let {identity,events,continuity:service}=collab;
  const owner=identity.createMember('桌面用户');
  const manyRefs=Array.from({length:101},()=>({version_uuid:crypto.randomUUID()}));
  service.registerProject({id:'catalog-only',title:'共享资料',item_ids:[],artifacts:manyRefs},owner.id);
  assert.deepEqual(service.scope('catalog-only').artifacts,manyRefs);
  service.registerProject({id:projectId,title:'设备接续',item_ids:[],artifacts:[{version_uuid:artifact.version_uuid}]},owner.id);
  // A project with nothing private selected is the one other members can be invited to.
  service.registerProject({id:'team-project',title:'一起讨论',item_ids:[],artifacts:[]},owner.id);
  let running=await startServer({identity,events,continuity:service,port:0});
  const desktop=new Client(()=>running.origin),phone=new Client(()=>running.origin),member=new Client(()=>running.origin),viewer=new Client(()=>running.origin);
  const path=`/projects/${projectId}`,team='/projects/team-project';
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
    await running.close();collab.close();await host.close();
    host=new MolisWorkLocalHost({homeDirectory:directory,membersWithoutCatalog:"every shipped plugin",completeText:null});
    collab=createLocalCollabService({directory:join(directory,'server'),actions:factory});({identity,events,continuity:service}=collab);
    running=await startServer({identity,events,continuity:service,port:0});
    assert.match((await desktop.get(path)).artifacts[0].content,/实际固定成果正文/);
    // Every fixed version is its owner's own: a project that selected one takes no other member, and answers none.
    const refused=await desktop.request('/continuity/api'+path+'/invite',{role:'editor'});
    assert.deepEqual([refused.status,refused.value.code],[403,'im.continuity.private_artifact']);
    const invitation=await desktop.post(team+'/invite',{role:'editor'});
    await member.post('/connect',{code:invitation.code,display_name:'第二位成员',device_label:'团队设备'});
    const shared=await member.get(team);assert.equal(shared.project.role,'editor');assert.equal(shared.members.length,2);
    const readInvite=await desktop.post(team+'/invite',{role:'viewer'});
    await viewer.post('/connect',{code:readInvite.code,display_name:'只读成员',device_label:'只读设备'});
    assert.equal((await viewer.get(team)).project.role,'viewer');
    service.registerProject({id:'team-project',title:'一起讨论',item_ids:[],artifacts:[{version_uuid:artifact.version_uuid}]},owner.id);
    for(const suffix of ['','/assets']){
      const late=await member.request('/continuity/api'+team+suffix);
      assert.deepEqual([late.status,late.value.code],[403,'im.continuity.private_artifact'],'a version selected after the member joined is not shown to them');
    }
    assert.match((await desktop.get(team)).artifacts[0].content,/实际固定成果正文/);
    service.registerProject({id:'team-project',title:'一起讨论',item_ids:[],artifacts:[]},owner.id);
    const command={command_id:randomUUID(),project_id:projectId,item_id:'PRIVATE',cursor:0,summary:'说明',next_step:'',next_actor:''};
    assert.equal((await viewer.request('/continuity/api'+team+'/progress',{...command,project_id:'team-project'})).status,403);
    assert.equal((await member.request('/continuity/api'+team+'/invite',{role:'owner'})).status,400);
    assert.equal((await phone.request('/continuity/api'+path+'/progress',command)).status,403);
    assert.equal((await phone.request('/continuity/api'+path+'/progress',{...command,actor_id:'forged'})).status,400);
    assert.equal((await phone.request('/continuity/api/pair',{}, {origin:'https://evil.example'})).status,403);
    const deviceRows=await desktop.get('/session');const phoneId=deviceRows.devices.find((d:any)=>d.label==='手机').id;
    assert.equal((await member.request('/continuity/api/devices/revoke',{device_id:phoneId})).status,403);
    assert.equal((await phone.get('/session')).member.id,owner.id);
    const memberId=(await member.get('/session')).member.id;
    let release!:()=>void;hold=new Promise<void>(resolve=>release=resolve);
    const reached=new Promise<void>(resolve=>entered=resolve);
    const pending=member.request('/continuity/api'+team);
    await Promise.race([reached,new Promise((_,reject)=>setTimeout(()=>reject(new Error("read never reached hold")),10000))]);
    await desktop.post(team+'/revoke',{member_id:memberId});release();
    assert.equal((await pending).status,403);hold=null;
    assert.equal((await member.request('/continuity/api'+team)).status,403);
    await desktop.post('/devices/revoke',{device_id:phoneId});
    assert.equal((await phone.get('/session')).member,null);
    assert.equal((await phone.request('/continuity/api'+path)).status,401);
    const bundle=await desktop.get(path+'/assets') as WorkAssetBundle;assert.doesNotMatch(JSON.stringify(bundle),/never-export|database_path/);
    assert.deepEqual([bundle.format,bundle.version],['molis-work-assets',2]);
    assert.deepEqual(bundle.sections,[]);
    assert.equal(bundle.artifacts[0]!.version_uuid,artifact.version_uuid);
    assert.deepEqual(bundle.artifacts[0]!.content,{kind:'json',payload:{content:'实际固定成果正文'}});
    assert.deepEqual([bundle.artifacts[0]!.content_digest,bundle.artifacts[0]!.size_bytes],[artifact.content_digest,artifact.size_bytes]);
    assert.equal(bundle.artifacts[0]!.supersedes_version,null);
    assert.equal(Object.hasOwn(bundle.artifacts[0]!,"source_supersedes_version"),false);
    assert.equal(invokedCapabilities.every(id => id === "artifacts.read"), true, "continuity invokes only neutral artifacts.read");
    // D0002-04: a bundle that claims its version is shared with a team grants no authority to share it in a destination Home.
    const teamBundle={...bundle,artifacts:bundle.artifacts.map(asset=>({...asset,scope:'team_project'}))};
    await assert.rejects(()=>restoreWorkAssets(teamBundle,join(directory,'refused-team-device')),{code:'actions.forbidden'});
    assert.ok(!(await readdir(directory)).includes('refused-team-device'));
    const unadopted=await mkdtemp(join(directory,'unadopted-'));
    await writeFile(join(unadopted,'retained.txt'),'retained');
    await assert.rejects(()=>restoreWorkAssets(bundle,unadopted),{code:'memory.unavailable'});
    assert.deepEqual(await readdir(unadopted),['retained.txt'],'refused Home has no recovery identity or catalog writes');
    assert.equal(await readFile(join(unadopted,'retained.txt'),'utf8'),'retained');
    const restored=await restoreWorkAssets(bundle,join(directory,'new-device'));
    assert.equal(restored.restored,1);
    assert.deepEqual(restored.warnings.map(w=>w.key),["workbench.work-assets.warning.producer-missing","workbench.work-assets.warning.history-not-migrated"]);
    assert.deepEqual(restored.warnings[0]!.args,{title:'操作说明',version:2},'a plugin that is not here is not named; its version is');
    const moved=await readRestoredAssets(join(directory,'new-device'),projectId);
    assert.equal(moved.artifacts[0]?.version_uuid,artifact.version_uuid);assert.equal(moved.artifacts[0]?.artifact_id,'shared-artifact');assert.equal(moved.artifacts[0]?.version,2);
    // The body is the 成果库's own in the new project, read as any library-kept body is.
    assert.deepEqual([moved.artifacts[0]?.content_kind,moved.artifacts[0]?.content_ref,moved.artifacts[0]?.content_digest],
      ['reference',libraryBodyUuid(restored.project_id,artifact.version_uuid),artifact.content_digest]);
    assert.deepEqual(await bodies(t,join(directory,'new-device')).json(moved.artifacts[0]!),{content:'实际固定成果正文'});
    await restoreWorkAssets(bundle,join(directory,'new-device'));assert.equal((await readRestoredAssets(join(directory,'new-device'),projectId)).artifacts.length,1);
    // A body that is not the one its digest records refuses the bundle before anything is created.
    const tampered=structuredClone(bundle) as unknown as {artifacts:Array<{content:{payload:unknown}}>};tampered.artifacts[0]!.content.payload={content:'tampered'};
    await assert.rejects(()=>restoreWorkAssets(tampered,join(directory,'bad-device')),{ code: "assets.content_mismatch", kind: "invalid", text_key: "workbench.work-assets.error.invalid" });
    assert.ok(!(await readdir(directory)).includes('bad-device'));
    // A body that names somewhere else instead of carrying itself is no content the bundle knows.
    const foreign=structuredClone(bundle) as unknown as {artifacts:Array<{content:unknown}>};foreign.artifacts[0]!.content={kind:'reference',content_ref:'../../private-home',digest:'x',size_bytes:3,available:true};
    await assert.rejects(()=>restoreWorkAssets(foreign,join(directory,'bad-reference')),{ code: "assets.invalid", kind: "invalid", text_key: "workbench.work-assets.error.invalid" });
    // There is one version of the format: any other is refused.
    await assert.rejects(()=>restoreWorkAssets({...bundle,version:1},join(directory,'old-format')),{ code: "assets.invalid", text_key: "workbench.work-assets.error.invalid" });
    assert.ok(!(await readdir(directory)).some(name=>name==='bad-reference'||name==='old-format'));
  } finally {await running.close();collab.close();await host.close();await rm(directory,{recursive:true,force:true});}
});

test("BLIND-25 Continuity serves artifacts-only projects cleanly and refuses retired Goals progress lookups without invoking Goals actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-continuity-role-"));
  const invoked: string[] = [];
  const collab = createLocalCollabService({
    directory: join(directory, "server"),
    actions: ({ projectId, memberId, validate, signal }) => ({
      caller: { actor_id: memberClientId(memberId), project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: memberClientId(memberId) }, permissions: [], validate_authority: validate, signal },
      client: fakeActionClient({
        discover: async () => [],
        invoke: async (_caller, action) => {
          invoked.push(action.capability_id);
          throw new Error(`unexpected action ${action.capability_id}`);
        },
      }),
    }),
  });
  const { identity, continuity: service } = collab;
  const longName = "名".repeat(41);
  const owner = identity.createMember(longName);
  assert.equal(owner.display_name, longName);
  assert.throws(() => identity.createMember("   "), { code: "im.invalid_input", status: 400, text_key: "workbench.local-collab.error.name-required" });
  const bootstrap = identity.code("bootstrap", owner.id).code;
  const session = identity.connect({ code: bootstrap, display_name: "Owner", device_label: "test" }, { headers: {} } as never, { setHeader() {} } as never, false);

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
    collab.close();
    await rm(directory, { recursive: true, force: true });
  }
});

const KEEPER = "3fcbfd13-5353-4ea8-8119-111e4bff3529";

/** What `artifacts.read` answers for a version its plugin keeps itself: the index row, without content until it is asked for. */
function keptRow(version_uuid: string, more: Partial<ArtifactVersionRecord>): ArtifactVersionRecord {
  return { version_uuid, project_id: "kept", artifact_id: `line-${version_uuid}`, version: 1, title: "方案", artifact_type_id: "io.test.document", schema_version: 1,
    owner_actor_id: "desktop", producer_plugin_id: KEEPER, content_kind: "reference", content_ref: version_uuid,
    content_digest: "", size_bytes: 0, payload: null, metadata: {}, scope: "personal", origin: { kind: "pinned", subject: { kind: "doc", id: "d-1" }, revision: "1" },
    media_type: "application/json", trace: [], availability: "available", lifecycle_state: "active", supersedes_version: null, unavailable_reason: null,
    created_by: "desktop", created_at: "2026-12-18T00:00:00.000Z", archived_at: null, archived_by: null, ...more };
}

/**
 * A collaboration server whose project shares `rows`, with an `artifacts.read` that answers each as the 成果库 does: the row, its JSON body when
 * content is asked for, and for a bundle (`bytes_up_to`) the bytes of a body that is not JSON, or how many bytes it holds back.
 */
function sharing(t: TestContext, directory: string, rows: ReadonlyArray<{ row: ArtifactVersionRecord; json?: unknown; bytes?: Uint8Array }>) {
  const asked: Array<{ with_content?: boolean; bytes_up_to?: number }> = [];
  const collab = createLocalCollabService({
    directory: join(directory, "server"),
    actions: ({ projectId, memberId, validate, signal }) => ({
      caller: { actor_id: memberClientId(memberId), project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
        permissions: ["artifacts:read"], validate_authority: validate, signal },
      client: fakeActionClient({
        discover: async () => [],
        invoke: async (_caller, action, input) => {
          assert.equal(action.capability_id, "artifacts.read");
          const read = input as { reference: { version_uuid: string }; with_content?: boolean; bytes_up_to?: number };
          asked.push({ with_content: read.with_content, bytes_up_to: read.bytes_up_to });
          const shared = rows.find(entry => entry.row.version_uuid === read.reference.version_uuid)!;
          if (read.bytes_up_to !== undefined && shared.row.size_bytes > read.bytes_up_to) return { selected: shared.row, withheld_bytes: shared.row.size_bytes } as never;
          const selected = read.with_content && shared.json !== undefined ? { ...shared.row, payload: shared.json } : shared.row;
          return { selected, ...read.bytes_up_to !== undefined && shared.bytes ? { content_base64: Buffer.from(shared.bytes).toString("base64") } : {} } as never;
        },
      }),
    }),
  });
  t.after(() => collab.close());
  const { identity, continuity: service } = collab, owner = identity.createMember("桌面用户");
  const session = identity.connect({ code: identity.code("bootstrap", owner.id).code, display_name: "桌面用户", device_label: "桌面" },
    { headers: {} } as never, { setHeader() {} } as never, false);
  service.registerProject({ id: "kept", title: "自存成果", item_ids: [], artifacts: rows.map(entry => ({ version_uuid: entry.row.version_uuid })) }, owner.id);
  return { service, session, asked };
}

/** A fake picture: bytes that are not JSON, as an owner keeps them. */
const PICTURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

test("a version its plugin keeps itself is shared and exported with its content, and one whose content cannot be read is not shared", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-continuity-kept-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const version_uuid = randomUUID(), body = { text: "插件自己保存的正文" };
  const row = keptRow(version_uuid, { content_digest: artifactContentDigest(canonicalArtifactJson(body)), size_bytes: Buffer.byteLength(canonicalArtifactJson(body)) });
  let readable = true;
  const { service, session, asked } = sharing(t, directory, [{ row, get json() { if (!readable) throw new ActionError("actions.subject_unavailable", "Version unreadable for now", { text_key: "workbench.artifacts.error.version-unavailable" }); return body; } }]);
  assert.deepEqual(JSON.parse((await service.read(session, "kept")).artifacts[0]!.content), body);
  const bundle = await service.assets(session, "kept");
  assert.deepEqual(bundle.artifacts[0]?.content, { kind: "json", payload: body });
  assert.deepEqual(asked.at(-1), { with_content: true, bytes_up_to: WORK_ASSET_VERSION_MAX_BYTES }, "a version may bring up to the per-version limit");
  assert.equal(bundle.artifacts[0]?.version_uuid, version_uuid);
  assert.deepEqual(bundle.dependencies.map(item => item.credential_required), [false]);
  // The exported package holds the content itself, so another device restores the same version without the plugin that kept it.
  const home = join(directory, "restored"), result = await restoreWorkAssets(bundle, home);
  const [restored] = (await readRestoredAssets(home, "kept")).artifacts;
  assert.deepEqual([restored?.version_uuid, restored?.content_kind, restored?.content_ref, restored?.producer_plugin_id],
    [version_uuid, "reference", libraryBodyUuid(result.project_id, version_uuid), KEEPER]);
  assert.deepEqual(await bodies(t, home).json(restored!), body);
  readable = false;
  await assert.rejects(() => service.read(session, "kept"), { code: "actions.subject_unavailable" });
  await assert.rejects(() => service.assets(session, "kept"), { code: "actions.subject_unavailable" });
});

test("an owner-kept picture is exported with its bytes and restores as the 成果库's own body of those bytes, readable, its producer kept though it is not installed there", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-continuity-picture-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const version_uuid = randomUUID();
  const row = keptRow(version_uuid, { title: "封面", media_type: "image/png", content_digest: sha256(PICTURE), size_bytes: PICTURE.byteLength });
  const { service, session } = sharing(t, directory, [{ row, bytes: PICTURE }]);
  const bundle = await service.assets(session, "kept");
  assert.deepEqual(bundle.artifacts[0]?.content, { kind: "bytes", data_base64: Buffer.from(PICTURE).toString("base64") });
  assert.deepEqual([bundle.artifacts[0]?.media_type, bundle.artifacts[0]?.content_digest], ["image/png", sha256(PICTURE)]);
  const home = join(directory, "restored"), result = await restoreWorkAssets(bundle, home);
  // The producer is not installed in the new project: the row and its bytes are kept, and the person is told.
  assert.deepEqual(result.warnings.map(warning => warning.key), ["workbench.work-assets.warning.producer-missing", "workbench.work-assets.warning.history-not-migrated"]);
  const [restored] = (await readRestoredAssets(home, "kept")).artifacts;
  assert.deepEqual([restored?.producer_plugin_id, restored?.media_type, restored?.content_digest, restored?.availability], [KEEPER, "image/png", sha256(PICTURE), "available"]);
  const kept = openAssetBlobStore(home).record(restored!.content_ref!);
  assert.deepEqual([kept?.owner, kept?.partition_id, kept?.object_id, kept?.media_type], [ARTIFACTS_PLUGIN_ID, result.project_id, restored?.artifact_id, "image/png"]);
  assert.equal(openAssetBlobStore(home).record(version_uuid), null, "nothing is kept under the producer's own version, as its store would keep it");
  const handle = bodies(t, home).open(restored!);
  assert.equal(handle.info.media_type, "image/png");
  assert.deepEqual(new Uint8Array(await handle.bytes()), PICTURE);
});

test("restoring the same bundle again is the same write: the same project, rows and bodies, nothing added", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-continuity-retry-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const json = { text: "再来一次" }, picture = keptRow(randomUUID(), { media_type: "image/png", content_digest: sha256(PICTURE), size_bytes: PICTURE.byteLength });
  const document = keptRow(randomUUID(), { content_digest: artifactContentDigest(canonicalArtifactJson(json)), size_bytes: Buffer.byteLength(canonicalArtifactJson(json)) });
  const { service, session } = sharing(t, directory, [{ row: picture, bytes: PICTURE }, { row: document, json }]);
  const bundle = await service.assets(session, "kept"), home = join(directory, "restored");
  const first = await restoreWorkAssets(bundle, home), before = await readRestoredAssets(home, "kept");
  const kept = () => before.artifacts.map(row => openAssetBlobStore(home).record(row.content_ref!));
  const assets = kept();
  const again = await restoreWorkAssets(bundle, home);
  assert.deepEqual([again.project_id, again.restored], [first.project_id, 2]);
  assert.deepEqual(await readRestoredAssets(home, "kept"), before);
  assert.deepEqual(kept(), assets, "the bodies are the ones kept the first time");
  assert.deepEqual(openAssetBlobStore(home).bytesByOwner().map(row => ({ ...row })), [{ partition_id: first.project_id, owner: ARTIFACTS_PLUGIN_ID, bytes: PICTURE.byteLength + document.size_bytes }]);
});

test("a version over the per-version limit, and one that no longer fits in the bundle, are exported without their body and say why; the restore keeps them unavailable and says which", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-continuity-limits-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const MiB = 1024 * 1024, json = { text: "放得下" };
  // The sizes are what the rows record; the 成果库 holds back what does not fit before reading a byte of it.
  const tooLarge = keptRow(randomUUID(), { title: "超大", media_type: "video/mp4", size_bytes: WORK_ASSET_VERSION_MAX_BYTES + 1, content_digest: sha256(PICTURE) });
  const fillers = [1, 2].map(n => keptRow(randomUUID(), { title: `大件 ${n}`, media_type: "image/png", size_bytes: 90 * MiB, content_digest: sha256(PICTURE) }));
  const full = keptRow(randomUUID(), { title: "放不下", media_type: "image/png", size_bytes: 90 * MiB, content_digest: sha256(PICTURE) });
  const small = keptRow(randomUUID(), { title: "小件", content_digest: artifactContentDigest(canonicalArtifactJson(json)), size_bytes: Buffer.byteLength(canonicalArtifactJson(json)) });
  const { service, session, asked } = sharing(t, directory, [{ row: tooLarge }, ...fillers.map(row => ({ row, bytes: PICTURE })), { row: full }, { row: small, json }]);
  const bundle = await service.assets(session, "kept");
  assert.deepEqual(bundle.artifacts.map(entry => entry.content.kind === "unavailable" ? entry.content.reason : entry.content.kind), ["too_large", "bytes", "bytes", "bundle_full", "json"]);
  assert.deepEqual(asked.map(read => read.bytes_up_to), [WORK_ASSET_VERSION_MAX_BYTES, WORK_ASSET_VERSION_MAX_BYTES, WORK_ASSET_VERSION_MAX_BYTES,
    WORK_ASSET_BUNDLE_MAX_BYTES - 180 * MiB, WORK_ASSET_BUNDLE_MAX_BYTES - 180 * MiB], "each read may bring what the bundle has left, up to the per-version limit");
  assert.deepEqual(bundle.dependencies.map(item => item.credential_required), [false, false, false, false, false], "a body left out for its size needs no source");
  // Restore what was left out with the one that fits; the left-out ones keep their rows, unavailable, and the person is told why.
  const home = join(directory, "restored");
  const result = await restoreWorkAssets({ ...bundle, artifacts: bundle.artifacts.filter(entry => entry.content.kind !== "bytes") }, home);
  assert.deepEqual(result.warnings.filter(warning => warning.key.startsWith("workbench.work-assets.warning.left-")), [
    { key: "workbench.work-assets.warning.left-too-large", args: { title: "超大", version: 1, limit: 96 } },
    { key: "workbench.work-assets.warning.left-bundle-full", args: { title: "放不下", version: 1, limit: 256 } }]);
  const rows = (await readRestoredAssets(home, "kept")).artifacts;
  assert.deepEqual(rows.map(row => [row.title, row.availability, row.content_ref?.startsWith("unavailable://")]).sort(),
    [["小件", "available", false], ["放不下", "unavailable", true], ["超大", "unavailable", true]]);
});
