import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// QEA-26: Images public actions, cancellation/revocation and stored jobs after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionAudience, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { imagesActions as actions, imagesManifest, IMAGES_ACTION_PERMISSIONS, type ImageJob, IMAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-images";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { acquireStorageOwner, createFileSecretStore, openAssetBlobStore, peekSealedEntry, runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { type ImageServiceInput, prepareModelSettings, removeImageService, saveImageService } from "./fixtures/image-services.js";
import { httpsImageProvider } from "./fixtures/https-image-provider.js";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { publishingProject } from "./fixtures/published-object.js";
import { openTestHome } from "./fixtures/test-home.js";
const PNG="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";
async function fixture(t:test.TestContext,directory?:string) {
  const home=directory??await mkdtemp(join(tmpdir(),'images-actions-'));
  await prepareModelSettings(home);
  const hosts:MolisWorkLocalHost[]=[];
  const open=()=>{const host=new MolisWorkLocalHost({homeDirectory:home,membersWithoutCatalog:"every shipped plugin"});hosts.push(host);return host;};
  const host=open(), ref=molisWorkHostProjectReference({databasePath:join(home,'project.sqlite'),projectId:'a'});
  const bind=(host:MolisWorkLocalHost,projectId:string|null='a',permissions:readonly string[]=IMAGES_ACTION_PERMISSIONS)=>bindActionClient(projectId?host.actionClient(projectId === 'a' ? ref : molisWorkHostProjectReference({databasePath:join(home,`${projectId}.sqlite`),projectId:projectId})):host.homeActionClient(),()=>({actor_id:LOCAL_PERSON_ACTOR_ID,project_id:projectId,audience:'user', principal: { kind: "human", entry: "workbench" },permissions}));
  t.after(async()=>{await Promise.all(hosts.map(host=>host.close()));await rm(home,{recursive:true,force:true});});
  /** The person's image service at `origin`, saved in the model settings. */
  const service=(origin:string,more:Partial<ImageServiceInput>={})=>saveImageService(home,{provider_id:'fixture-images',name:'Keyed images',base_url:`${origin}/v1`,model:'fixture-images',key:'fixture-image-key',...more});
  return {home,host,open,bind,service,client:bind(host),home_client:bind(host,null)};
}
async function terminal(client:BoundActionClient,id:string):Promise<ImageJob>{
  const deadline=Date.now()+5000;
  while(true){const {job}=await client.invoke(actions.get,{id});if(job.status!=='running')return job;
    if(Date.now()>deadline)throw new Error('Image job did not finish');await new Promise(resolve=>setTimeout(resolve,10));}
}

test("S11 Images lists every image model the person saved, more than twenty services too", async t => {
  const f = await fixture(t), saved = new Set<string>();
  for (let i = 0; i < 23; i++) saved.add((await f.service("https://images.example", { provider_id: `service-${i}`, name: `Service ${i}`, key: null })).model.provider_id);
  const { models } = await f.client.invoke(actions.models, {});
  assert.deepEqual(new Set(models.map(row => row.provider_id)), saved);
  assert.equal(models.length, 23);
});

test('Images actions use real provider bytes, original jobs, retry identity and shared Host lifetime',async t=>{
  const f=await fixture(t);let calls=0;const observed:unknown[]=[];
  const {origin} = await httpsImageProvider(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req.setEncoding("utf8")) raw += chunk;
    calls++;
    observed.push(JSON.parse(raw));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }));
  });
  const catalog=await f.client.discover();for(const action of Object.values(actions))assert.ok(catalog.some(item=>item.capability_id===action.capability_id));assert.equal(calls,0);
  const {model}=await f.service(origin,{key:null});
  assert.equal((await f.client.invoke(actions.models,{})).models[0]!.available,false,'a service with no key is never usable (decision 98)');
  await f.service(origin);
  assert.equal((await f.client.invoke(actions.models,{})).models[0]!.available,true);
  await assert.rejects(f.bind(f.host,'a',['images:read']).invoke(actions.start,{request_id:'denied',model,prompt:'denied'}),{code:'actions.forbidden'});
  const input={request_id:'one-click',model,prompt:'验证原始图片'};
  // Batch 113 W1-f (#2563): an action only a project registered is, to a call in no project, not there at all.
  await assert.rejects(f.home_client.invoke(actions.start,input),{code:'actions.missing'},'Images runs only in partitions; a call without a project is refused');
  const {job}=await f.client.invoke(actions.start,input);
  assert.equal((await f.client.invoke(actions.start,input)).job.id,job.id);
  await assert.rejects(f.client.invoke(actions.start,{...input,prompt:'changed'}),{code:'images.request_conflict'});
  const finished=await terminal(f.client,job.id);assert.equal(finished.status,'succeeded');assert.equal(calls,1);
  assert.deepEqual(observed,[{model:'fixture-images',prompt:'验证原始图片'}]);
  const image=await f.client.invoke(actions.image,{id:job.id,image_id:finished.images[0]!.id});assert.equal(image.mime_type,'image/png');assert.deepEqual(Buffer.from(image.base64,'base64'),Buffer.from(PNG,'base64'));
  assert.deepEqual(await f.bind(f.host,'b').invoke(actions.list,{}),{items:[],next_cursor:null});
  await assert.rejects(f.bind(f.host,'b').invoke(actions.image,{id:job.id,image_id:finished.images[0]!.id}),{code:'images.not_found'});
  // RAC-105-A-18: the second Host is refused at Home acquisition, before an inference service can be constructed.
  const kept=await f.client.invoke(actions.list,{});
  assert.throws(() => f.open(), { code: 'storage.owner.busy' }, 'one Home cannot silently acquire a second Host owner');
  assert.deepEqual(await f.client.invoke(actions.list,{}),kept);assert.equal(calls,1);
  await f.host.close();
  const other=f.open(),otherClient=f.bind(other);assert.equal((await otherClient.invoke(actions.get,{id:job.id})).job.id,job.id);
  assert.equal((await otherClient.invoke(actions.start,input)).job.id,job.id);assert.equal(calls,1);
  await removeImageService(f.home,model.provider_id);assert.equal((await otherClient.invoke(actions.get,{id:job.id})).job.status,'succeeded');
  assert.deepEqual((await otherClient.invoke(actions.models,{})).models,[]);
  await other.close();const restarted=f.open(),restartedClient=f.bind(restarted);assert.deepEqual((await restartedClient.invoke(actions.image,{id:job.id,image_id:finished.images[0]!.id})),image);
  await restartedClient.invoke(actions.delete,{id:job.id});assert.deepEqual(await restartedClient.invoke(actions.list,{}),{items:[],next_cursor:null});
});

test('A key signed out while its picture is drawn rejects the late result and cannot fall back to anonymous local requests',async t=>{
  const priorBackend=process.env.MOLIS_WORK_SECRET_BACKEND;process.env.MOLIS_WORK_SECRET_BACKEND='file';resetSecretStoreCache();
  t.after(()=>{if(priorBackend===undefined)delete process.env.MOLIS_WORK_SECRET_BACKEND;else process.env.MOLIS_WORK_SECRET_BACKEND=priorBackend;resetSecretStoreCache();});
  const f=await fixture(t),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let calls=0;
  t.after(()=>release.resolve());
  const {origin}=await httpsImageProvider(t,async(req,res)=>{for await(const _ of req){};calls++;assert.equal(req.headers.authorization,'Bearer fixture-image-token');entered.resolve();await release.promise;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{b64_json:PNG}]}));});
  const {model,account}=await f.service(origin,{key:'fixture-image-token'});
  const {job}=await f.client.invoke(actions.start,{request_id:'revoke',model,prompt:'first'});await entered.promise;
  withConnectorConnections(f.home,store=>store.disconnect(account));release.resolve();
  // W5-01-IMGPORT-02: connection revocation cannot append even a failure business record.
  await new Promise(resolve=>setTimeout(resolve,300));
  const {job:ended}=await f.client.invoke(actions.get,{id:job.id});
  assert.equal(ended.status, "interrupted"); assert.ok(ended.finished_at); assert.deepEqual(ended.images, []);
  const db = new DatabaseSync(partitionLibraryFile(f.home, "a", IMAGES_PLUGIN_ID), { readOnly: true });
  try {
    assert.deepEqual({ ...db.prepare("SELECT status, images_json, error, finished_at FROM jobs WHERE id=?").get(job.id) },
      { status: "running", images_json: "[]", error: "", finished_at: null }, "the interrupted view performs no business write for the revoked caller");
  } finally { db.close(); }
  const [listed]=(await f.client.invoke(actions.models,{})).models;assert.equal(listed!.available,false);assert.equal(listed!.model_id,model.model_id);
  await assert.rejects(f.client.invoke(actions.start,{request_id:'new',model,prompt:'second'}),{code:'images.model_unavailable'});assert.equal(calls,1);
});

test('Images action cancellation and Host shutdown preserve terminal jobs without regenerating',async t=>{
  const f=await fixture(t);let calls=0;
  const {origin}=await httpsImageProvider(t,async(req,_res)=>{for await(const _ of req){};calls++;});
  const {model}=await f.service(origin);
  const first={request_id:'cancel',model,prompt:'first'},second={...first,request_id:'close'};
  const a=(await f.client.invoke(actions.start,first)).job,b=(await f.client.invoke(actions.start,second)).job;
  await assert.rejects(f.client.invoke(actions.delete,{id:a.id}),{code:'images.running'});
  assert.equal((await f.client.invoke(actions.cancel,{id:a.id})).job.status,'cancelled');
  await f.host.close();const before=calls,restarted=f.open(),client=f.bind(restarted);
  assert.equal((await client.invoke(actions.start,first)).job.status,'cancelled');assert.equal((await client.invoke(actions.start,second)).job.status,'interrupted');
  assert.equal((await client.invoke(actions.get,{id:b.id})).job.status,'interrupted');assert.equal(calls,before);
});

test('Listing the image models never decrypts a key, and generation sends it once unchanged', async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = 'file'; resetSecretStoreCache();
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const f = await fixture(t);
  const secrets = runWithMolisWorkHome(f.home, () => createFileSecretStore());
  // The provider is a real HTTPS server: image requests go through the runtime's own network path (including its DNS checks), not a fetch stub.
  const authorizations: string[] = [];
  const { origin } = await httpsImageProvider(t, async (req, res) => { for await (const _ of req) { /* drain */ } authorizations.push(String(req.headers.authorization ?? ''));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ b64_json: PNG }] })); });
  const { model, account } = await f.service(origin, { name: '已有服务', model: 'existing-model', key: 'existing-fixture-image-key' });
  const reference = withConnectorConnections(f.home, store => store.get(account)!.credential_ref!);
  const sealed = () => runWithMolisWorkHome(f.home, () => peekSealedEntry(reference));
  const listed = async () => (await f.client.invoke(actions.models, {})).models;
  const original = sealed(); assert.ok(original);
  // Finish the save's evidence writes before measuring discovery. They use their own keys from this store.
  f.host.observation?.layer.flush();
  let decryptStack = '';
  const get = t.mock.method(secrets, 'get', () => { const error = new Error('Discovery must not decrypt'); decryptStack = error.stack ?? ''; throw error; });
  const list = await listed();
  assert.equal(get.mock.callCount(), 0, decryptStack);
  assert.deepEqual([list[0]!.provider_id, list[0]!.available], [model.provider_id, true]);
  assert.equal(sealed(), original);
  assert.doesNotMatch(JSON.stringify(list), /existing-fixture-image-key|credential_ref|api_key|connection/);
  get.mock.restore();
  // ASC-16 ASC-20: disabling keeps the service and its key, but refuses dispatch.
  withConnectorConnections(f.home, store => store.setEnabled(account, false));
  assert.deepEqual((await listed()).map(row => [row.provider_id, row.available]), [[model.provider_id, false]]);
  await assert.rejects(f.client.invoke(actions.start, { model, request_id: 'disabled-key', prompt: 'must not send' }), { code: 'images.model_unavailable' });
  assert.deepEqual(authorizations, []);
  withConnectorConnections(f.home, store => store.setEnabled(account, true));
  assert.equal(sealed(), original);
  const { job } = await f.client.invoke(actions.start, { model, request_id: 'chosen-key', prompt: 'chosen image' });
  const ended = await terminal(f.client, job.id);
  assert.equal(ended.status, 'succeeded', ended.error);
  assert.deepEqual(authorizations, ['Bearer existing-fixture-image-key'], 'the chosen credential reaches the provider once, unchanged');
  assert.equal(sealed(), original);
  for (const end of ['disconnect', 'remove'] as const) {
    withConnectorConnections(f.home, store => store[end](account));
    assert.deepEqual((await listed()).map(row => [row.provider_id, row.available]), [[model.provider_id, false]], `${end}: the service stays listed`);
  }
  await assert.rejects(f.client.invoke(actions.start, { model, request_id: 'removed-key', prompt: 'must not become anonymous' }), { code: 'images.model_unavailable' });
  assert.equal(authorizations.length, 1, 'removing the account cannot turn the service into an unkeyed request');
});

test('RAC-105-A-18 Images refuses an occupied Home before business initialization and works after its owner releases',async t=>{
  const home=await mkdtemp(join(tmpdir(),'images-busy-home-')),owner=acquireStorageOwner(join(home,'agent-runtime'));
  let opened=false;
  t.after(async()=>{owner.release();if(!opened)await rm(home,{recursive:true,force:true});});
  let calls=0;
  const {origin}=await httpsImageProvider(t,async(req,res)=>{for await(const _ of req);calls++;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{b64_json:PNG}]}));});
  // This is the same genuine owner an offline operation or another Host holds, before the Images Host can start.
  const before=readdirSync(home).sort();
  assert.throws(()=>new MolisWorkLocalHost({homeDirectory:home}),{code:'storage.owner.busy'});
  assert.deepEqual(readdirSync(home).sort(),before,'the refused Host creates no business store');assert.equal(calls,0);
  owner.release();
  const f=await fixture(t,home);opened=true;
  const {model}=await f.service(origin);
  const {job}=await f.client.invoke(actions.start,{request_id:'busy',model,prompt:'被占用时'});
  const finished=await terminal(f.client,job.id);
  assert.equal(finished.status,'succeeded');assert.equal(calls,1);
  assert.doesNotMatch(finished.error??'',/无法连接厂商|网络/);
});

// S-person-settings-private: which image models the person has set up is theirs; every other caller works with them and is not told.
test("only the person's own page lists their image models: a plugin, an Agent, MCP and a workflow are refused, whatever they hold", async t => {
  const plugin = callerPlugin("imagescaller", Object.fromEntries(IMAGES_ACTION_PERMISSIONS.map(permission => [permission, true])));
  const { host, home, createProject } = await openTestHome(t, { host: { pluginFixtures: { project: [plugin.definition] } }, catalogPolicy: false });
  const { reference } = await createProject("Image services", [builtinPluginUuid("images")]);
  await saveImageService(home, { provider_id: "own", name: "本人的服务", base_url: "https://images.example.com/v1", model: "m1", key: null });
  const as = (audience: ActionAudience) => bindActionClient(host.actionClient(reference), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference.project_id, audience, principal: simulatedPrincipal(audience), permissions: IMAGES_ACTION_PERMISSIONS }));
  assert.deepEqual((await as("user").invoke(actions.models, {})).models.map(row => row.provider_name), ["本人的服务"]);
  const refused = { code: "actions.forbidden", text_key: "common.error.forbidden" };
  for (const audience of ["agent", "mcp", "workflow"] as const) await assert.rejects(as(audience).invoke(actions.models, {}), refused, audience);
  await assert.rejects(host.actionClient(reference).invoke(await projectPluginCaller(host, reference, plugin, IMAGES_ACTION_PERMISSIONS), actions.models, {}), refused, "plugin");
});

test("Images publishes a prompt and its original picture separately, with independent editable copies and no new generation", async t => {
  const { home, personal, project, publish, me } = await publishingProject(t, imagesManifest);
  let calls = 0;
  const { origin } = await httpsImageProvider(t, async (req, res) => {
    for await (const _ of req) {}
    calls++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }));
  });
  const { model } = await saveImageService(home, { name: "Private service", base_url: origin + "/v1", model: "private-model", key: "fixture-image-key" });
  const prompt = "傍晚的雪山\n山腰有雾";
  const { job } = await personal.invoke(actions.start, { request_id: "private-request", model, prompt, size: "1024x1024" });
  const original = await terminal(personal, job.id);
  assert.equal(original.status, "succeeded");
  const source = original.images[0]!;
  const recipe = await publish("image_job", original.id);
  const picture = await publish("generated_image", original.id + "/" + source.id);
  assert.equal(recipe.file.data, prompt + "\n\n1024x1024");
  assert.deepEqual([picture.file.media_type, picture.file.encoding, picture.file.data], ["image/png", "base64", PNG]);
  const blobs = openAssetBlobStore(home);
  assert.deepEqual(Buffer.from(blobs.bytesSync(picture.version_uuid)), Buffer.from(PNG, "base64"));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(blobs.bytesSync(recipe.version_uuid))),
    { title: "Image job", prompt, size: "1024x1024", aspect_ratio: "" });
  assert.deepEqual((await project.invoke(actions.list, {})).items, [], "opening a reference creates no local job");
  const opened = JSON.stringify(await me.invoke(publishingActions.open, picture.here));
  for (const name of [model.provider_id, original.id, source.id, source.filename, original.model, prompt])
    assert.ok(!opened.includes(JSON.stringify(name).slice(1, -1)));
  const draftId = await recipe.save(), pictureId = await picture.save();
  const get = async (id: string) => (await project.invoke(actions.get, { id })).job;
  const draft = await get(draftId), local = await get(pictureId);
  assert.deepEqual([draft.prompt, draft.size, draft.images, draft.connection_id, draft.status], [prompt, "1024x1024", [], "", "saved"]);
  assert.deepEqual([local.status, local.model, local.connection_id], ["saved", "", ""]);
  assert.notEqual(local.images[0]!.id, source.id);
  assert.notEqual(local.images[0]!.filename, source.filename);
  assert.notEqual(draft.request_id, original.request_id);
  assert.deepEqual((await project.invoke(actions.backgroundTasks, {})).tasks, []);
  await project.invoke(actions.editCopy, { id: draft.id, prompt: "日出的雪山" });
  await project.invoke(actions.editCopy, { id: local.id, prompt: "画册封面" });
  assert.deepEqual((await personal.invoke(actions.get, { id: original.id })).job, original);
  await me.invoke(publishingActions.withdraw, { version_uuid: picture.version_uuid });
  await assert.rejects(me.invoke(publishingActions.open, picture.here), { code: "placement.publish_withdrawn" });
  assert.equal((await get(draftId)).prompt, "日出的雪山");
  assert.equal((await get(pictureId)).prompt, "画册封面");
  assert.equal((await project.invoke(actions.image, { id: pictureId, image_id: local.images[0]!.id })).base64, PNG);
  assert.equal(calls, 1, "only the explicit generation called the provider");
});
