import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// QEA-26: Images public actions, cancellation/revocation and stored jobs after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionAudience, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { imagesActions as actions, imagesManifest, IMAGES_ACTION_PERMISSIONS, type ImageJob, IMAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-images";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { acquireStorageOwner, createFileSecretStore, openAssetBlobStore, peekSealedEntry, runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { pinImageAccountByCard } from "./fixtures/images-runtime.js";
import { httpsImageProvider } from "./fixtures/https-image-provider.js";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { publishingProject } from "./fixtures/published-object.js";
import { openTestHome } from "./fixtures/test-home.js";
const PNG="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";
async function fixture(t:test.TestContext,directory?:string) {
  const home=directory??await mkdtemp(join(tmpdir(),'images-actions-'));
  const hosts:MolisWorkLocalHost[]=[];
  const open=()=>{const host=new MolisWorkLocalHost({homeDirectory:home,membersWithoutCatalog:"every shipped plugin"});hosts.push(host);return host;};
  const host=open(), ref=molisWorkHostProjectReference({databasePath:join(home,'project.sqlite'),projectId:'a'});
  const bind=(host:MolisWorkLocalHost,projectId:string|null='a',permissions:readonly string[]=IMAGES_ACTION_PERMISSIONS)=>bindActionClient(projectId?host.actionClient(projectId === 'a' ? ref : molisWorkHostProjectReference({databasePath:join(home,`${projectId}.sqlite`),projectId:projectId})):host.homeActionClient(),()=>({actor_id:LOCAL_PERSON_ACTOR_ID,project_id:projectId,audience:'user', principal: { kind: "human", entry: "workbench" },permissions}));
  t.after(async()=>{await Promise.all(hosts.map(host=>host.close()));await rm(home,{recursive:true,force:true});});
  // The image services follow the person (batch 108): they are read and written from any partition Images is in, here project a.
  return {home,host,open,bind,client:bind(host),global:bind(host),home_client:bind(host,null)};
}
async function terminal(client:BoundActionClient,id:string):Promise<ImageJob>{
  const deadline=Date.now()+5000;
  while(true){const {job}=await client.invoke(actions.get,{id});if(job.status!=='running')return job;
    if(Date.now()>deadline)throw new Error('Image job did not finish');await new Promise(resolve=>setTimeout(resolve,10));}
}

test("S11 Images keeps more than twenty services, including choices beyond the first page", async t => {
  const { global: client } = await fixture(t);
  const saved = new Set<string>();
  for (let i = 0; i < 23; i++) {
    const { connection } = await client.invoke(actions.saveConnection,
      { name: `Service ${i}`, api_format: "openai-images", base_url: "https://images.example/v1", model: "fixture" });
    saved.add(connection.id);
  }
  const first = await client.invoke(actions.connections, { cursor: null, page_size: 8 });
  assert.equal(first.connections.length, 8);
  assert.ok(first.next_cursor);
  const boundary = first.connections.at(-1)!.id;
  await client.invoke(actions.deleteConnection, { id: boundary });
  const found = first.connections.map(row => row.id);
  let cursor: string | null = first.next_cursor;
  while (cursor !== null) {
    const page: typeof first = await client.invoke(actions.connections, { cursor, page_size: 8 });
    assert.ok(page.connections.length > 0 && page.connections.length <= 8);
    for (const row of page.connections) {
      assert.ok(!found.includes(row.id), "each service appears once");
      found.push(row.id);
    }
    cursor = page.next_cursor;
  }
  assert.deepEqual(new Set(found), saved);
  saved.delete(boundary);
  const choices = await client.invoke(actions.connections, {});
  assert.deepEqual(new Set(choices.connections.map(row => row.id)), saved, "the services.list role still sees every choice");
  await assert.rejects(client.invoke(actions.connections, { cursor: "bad cursor" }), { code: "images.invalid" });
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
  const {connection:saved}=await f.global.invoke(actions.saveConnection,{name:'Keyed images',api_format:'openai-images',base_url:`${origin}/v1`,model:'fixture-images'});
  assert.equal(saved.available,false,'a service with nothing bound is never usable (decision 98)');
  const account=withConnectorConnections(f.home,store=>store.createToken({serviceId:'model-api',displayName:'图片账号',token:'fixture-image-key'}));
  pinImageAccountByCard(f.home,saved,account.connection_id);
  const connection=(await f.global.invoke(actions.connections,{})).connections.find(row=>row.id===saved.id)!;
  assert.equal(connection.available,true);assert.equal(connection.has_key,true);
  await assert.rejects(f.bind(f.host,'a',['images:read']).invoke(actions.start,{request_id:'denied',connection_id:connection.id,prompt:'denied'}),{code:'actions.forbidden'});
  // A key is never an action input: one written there is dropped (W1-b), the connection is saved without it, and it is kept nowhere.
  const keyless=(await f.global.invoke(actions.saveConnection,{name:'bad',api_format:'openai-images',base_url:'https://example.com',model:'test',api_key:'not-accepted'} as never)).connection;
  assert.equal(keyless.has_key,false);assert.doesNotMatch(JSON.stringify(keyless),/not-accepted/);
  await f.global.invoke(actions.deleteConnection,{id:keyless.id});
  const input={request_id:'one-click',connection_id:connection.id,prompt:'验证原始图片'};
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
  await otherClient.invoke(actions.deleteConnection,{id:connection.id});assert.equal((await otherClient.invoke(actions.get,{id:job.id})).job.status,'succeeded');
  assert.deepEqual((await otherClient.invoke(actions.connections,{})).connections,[]);
  await other.close();const restarted=f.open(),restartedClient=f.bind(restarted);assert.deepEqual((await restartedClient.invoke(actions.image,{id:job.id,image_id:finished.images[0]!.id})),image);
  await restartedClient.invoke(actions.delete,{id:job.id});assert.deepEqual(await restartedClient.invoke(actions.list,{}),{items:[],next_cursor:null});
});

test('Images connection revocation rejects late results and cannot fall back to anonymous local requests',async t=>{
  const priorBackend=process.env.MOLIS_WORK_SECRET_BACKEND;process.env.MOLIS_WORK_SECRET_BACKEND='file';resetSecretStoreCache();
  t.after(()=>{if(priorBackend===undefined)delete process.env.MOLIS_WORK_SECRET_BACKEND;else process.env.MOLIS_WORK_SECRET_BACKEND=priorBackend;resetSecretStoreCache();});
  const f=await fixture(t),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let calls=0;
  t.after(()=>release.resolve());
  const {origin}=await httpsImageProvider(t,async(req,res)=>{for await(const _ of req){};calls++;assert.equal(req.headers.authorization,'Bearer fixture-image-token');entered.resolve();await release.promise;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{b64_json:PNG}]}));});
  const auth=withConnectorConnections(f.home,store=>store.createToken({serviceId:'model-api',displayName:'fixture',token:'fixture-image-token'}));
  const {connection}=await f.global.invoke(actions.saveConnection,{name:'Bound keyed',api_format:'openai-images',base_url:`${origin}/v1`,model:'fixture'});pinImageAccountByCard(f.home,connection,auth.connection_id);
  const {job}=await f.client.invoke(actions.start,{request_id:'revoke',connection_id:connection.id,prompt:'first'});await entered.promise;
  withConnectorConnections(f.home,store=>store.disconnect(auth.connection_id));release.resolve();
  // W5-01-IMGPORT-02: connection revocation cannot append even a failure business record.
  await new Promise(resolve=>setTimeout(resolve,300));
  const {job:ended}=await f.client.invoke(actions.get,{id:job.id});
  assert.equal(ended.status, "interrupted"); assert.ok(ended.finished_at); assert.deepEqual(ended.images, []);
  const db = new DatabaseSync(partitionLibraryFile(f.home, "a", IMAGES_PLUGIN_ID), { readOnly: true });
  try {
    assert.deepEqual({ ...db.prepare("SELECT status, images_json, error, finished_at FROM jobs WHERE id=?").get(job.id) },
      { status: "running", images_json: "[]", error: "", finished_at: null }, "the interrupted view performs no business write for the revoked caller");
  } finally { db.close(); }
  const listed=await f.global.invoke(actions.connections,{});assert.equal(listed.connections[0]!.available,false);assert.equal(listed.connections[0]!.auth_connection_id,auth.connection_id);
  await assert.rejects(f.client.invoke(actions.start,{request_id:'new',connection_id:connection.id,prompt:'second'}),{code:'images.key_required'});assert.equal(calls,1);
});

test('Images action cancellation and Host shutdown preserve terminal jobs without regenerating',async t=>{
  const f=await fixture(t);let calls=0;
  const {origin}=await httpsImageProvider(t,async(req,_res)=>{for await(const _ of req){};calls++;});
  const {connection}=await f.global.invoke(actions.saveConnection,{name:'Waiting',api_format:'openai-images',base_url:`${origin}/v1`,model:'fixture'});
  pinImageAccountByCard(f.home,connection,withConnectorConnections(f.home,store=>store.createToken({serviceId:'model-api',displayName:'图片账号',token:'fixture-image-key'})).connection_id);
  const first={request_id:'cancel',connection_id:connection.id,prompt:'first'},second={...first,request_id:'close'};
  const a=(await f.client.invoke(actions.start,first)).job,b=(await f.client.invoke(actions.start,second)).job;
  await assert.rejects(f.client.invoke(actions.delete,{id:a.id}),{code:'images.running'});
  assert.equal((await f.client.invoke(actions.cancel,{id:a.id})).job.status,'cancelled');
  await f.host.close();const before=calls,restarted=f.open(),client=f.bind(restarted);
  assert.equal((await client.invoke(actions.start,first)).job.status,'cancelled');assert.equal((await client.invoke(actions.start,second)).job.status,'interrupted');
  assert.equal((await client.invoke(actions.get,{id:b.id})).job.status,'interrupted');assert.equal(calls,before);
});

test('Images discovery never decrypts the chosen connection key, and generation sends it once unchanged', async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = 'file'; resetSecretStoreCache();
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const f = await fixture(t);
  const secrets = runWithMolisWorkHome(f.home, () => createFileSecretStore());
  // The provider is a real HTTPS server: image requests go through the runtime's own network path (including its DNS checks), not a fetch stub.
  const authorizations: string[] = [];
  const { origin } = await httpsImageProvider(t, async (req, res) => { for await (const _ of req) { /* drain */ } authorizations.push(String(req.headers.authorization ?? ''));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ b64_json: PNG }] })); });
  const account = withConnectorConnections(f.home, store => store.createToken({ serviceId: 'model-api', displayName: '图片账号', token: 'existing-fixture-image-key' }));
  const { connection } = await f.global.invoke(actions.saveConnection, { name: '已有服务', api_format: 'openai-images',
    base_url: `${origin}/v1`, model: 'existing-model' });
  pinImageAccountByCard(f.home, connection, account.connection_id);
  const sealed = () => runWithMolisWorkHome(f.home, () => peekSealedEntry(account.credential_ref!));
  const original = sealed(); assert.ok(original);
  // Finish the save's evidence writes before measuring discovery. They use their own keys from this store.
  f.host.observation?.layer.flush();
  let decryptStack = '';
  const get = t.mock.method(secrets, 'get', () => { const error = new Error('Discovery must not decrypt'); decryptStack = error.stack ?? ''; throw error; });
  const list = await f.global.invoke(actions.connections, {});
  assert.equal(get.mock.callCount(), 0, decryptStack);
  assert.equal(list.connections[0]!.id, connection.id); assert.equal(list.connections[0]!.available, true);
  assert.equal(list.connections[0]!.auth_connection_id, account.connection_id);
  assert.equal(sealed(), original);
  assert.doesNotMatch(JSON.stringify(list), /existing-fixture-image-key|credential_ref|api_key/);
  get.mock.restore();
  // ASC-16 ASC-20: disabling preserves the selected account and key, but refuses dispatch.
  withConnectorConnections(f.home, store => store.setEnabled(account.connection_id, false));
  const disabled = await f.global.invoke(actions.connections, {});
  assert.equal(disabled.connections[0]!.auth_connection_id, account.connection_id);
  assert.equal(disabled.connections[0]!.available, false);
  await assert.rejects(f.client.invoke(actions.start, { connection_id: connection.id, request_id: 'disabled-key', prompt: 'must not send' }), { code: 'images.key_required' });
  assert.deepEqual(authorizations, []);
  withConnectorConnections(f.home, store => store.setEnabled(account.connection_id, true));
  assert.equal(sealed(), original);
  const { job } = await f.client.invoke(actions.start, { connection_id: connection.id, request_id: 'chosen-key', prompt: 'chosen image' });
  const ended = await terminal(f.client, job.id);
  assert.equal(ended.status, 'succeeded', ended.error);
  assert.deepEqual(authorizations, ['Bearer existing-fixture-image-key'], 'the chosen credential reaches the provider once, unchanged');
  assert.equal(sealed(), original);
  withConnectorConnections(f.home, store => store.disconnect(account.connection_id));
  const revoked = await f.global.invoke(actions.connections, {});
  assert.equal(revoked.connections[0]!.available, false);
  assert.equal(revoked.connections[0]!.auth_connection_id, account.connection_id);
  withConnectorConnections(f.home, store => store.remove(account.connection_id));
  const removed = await f.global.invoke(actions.connections, {});
  assert.equal(removed.connections[0]!.auth_connection_id, account.connection_id, 'a removed account does not erase the consumer selection');
  assert.equal(removed.connections[0]!.available, false);
  await assert.rejects(f.client.invoke(actions.start, { connection_id: connection.id, request_id: 'removed-key', prompt: 'must not become anonymous' }), { code: 'images.key_required' });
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
  const {connection}=await f.global.invoke(actions.saveConnection,{name:'Busy images',api_format:'openai-images',base_url:`${origin}/v1`,model:'fixture-images'});
  pinImageAccountByCard(f.home,connection,withConnectorConnections(f.home,store=>store.createToken({serviceId:'model-api',displayName:'图片账号',token:'fixture-image-key'})).connection_id);
  const {job}=await f.client.invoke(actions.start,{request_id:'busy',connection_id:connection.id,prompt:'被占用时'});
  const finished=await terminal(f.client,job.id);
  assert.equal(finished.status,'succeeded');assert.equal(calls,1);
  assert.doesNotMatch(finished.error??'',/无法连接厂商|网络/);
});

/** Ruling 3 (ii): Images' service settings, as a person and as each other caller of `images.connections.save`, in a project with Images on. */
async function addressFixture(t:test.TestContext){
  const plugin=callerPlugin('imagescaller',Object.fromEntries(IMAGES_ACTION_PERMISSIONS.map(permission=>[permission,true])));
  const {host,createProject}=await openTestHome(t,{host:{pluginFixtures:{project:[plugin.definition]}},catalogPolicy:false});
  const {reference:ref}=await createProject('Image services',[builtinPluginUuid('images')]);
  const as=(audience:ActionAudience)=>bindActionClient(host.actionClient(ref),()=>({actor_id:LOCAL_PERSON_ACTOR_ID,project_id:ref.project_id,audience,principal:simulatedPrincipal(audience),permissions:IMAGES_ACTION_PERMISSIONS}));
  const pluginCall=await projectPluginCaller(host,ref,plugin,IMAGES_ACTION_PERMISSIONS);
  const asPlugin={invoke:<I,O>(definition:ActionDefinition<I,O>,input:I)=>host.actionClient(ref).invoke(pluginCall,definition,input) as Promise<O>};
  const person=as('user');
  const {connection:saved}=await person.invoke(actions.saveConnection,{name:'本人的服务',api_format:'openai-images',base_url:'https://images.example.com/v1',model:'m1'});
  const stored=async()=>(await person.invoke(actions.connections,{})).connections;
  return {as,asPlugin,person,saved,stored};
}

for(const audience of ['plugin','agent','mcp','workflow'] as const){
  test(`Ruling 3 (ii): a ${audience} caller changing a saved image service's address is refused and writes nothing`,async t=>{
    const f=await addressFixture(t),client=audience==='plugin'?f.asPlugin:f.as(audience);
    const before=await f.stored();
    // The services are the person's settings (S-person-settings-private): anyone but the person, or Images' own background, is refused
    // at the first read, before Images' own address rule (user decision 108) would be asked.
    await assert.rejects(client.invoke(actions.saveConnection,{id:f.saved.id,name:f.saved.name,api_format:'openai-images',base_url:'https://elsewhere.example.net/v1',model:'m1'}),
      {code:'actions.forbidden',text_key:'common.error.forbidden'},'only the person changes the address, on the settings page');
    assert.deepEqual(await f.stored(),before,'the stored service is untouched');
  });
}

test('Ruling 3 (ii): the person changes a saved image service\'s address on the settings page',async t=>{
  const f=await addressFixture(t);
  const {connection:moved}=await f.person.invoke(actions.saveConnection,{id:f.saved.id,name:'改了名字',api_format:'openai-images',base_url:'https://elsewhere.example.net/v1',model:'m1'});
  assert.equal(moved.base_url,'https://elsewhere.example.net/v1');
  assert.deepEqual((await f.stored()).map(row=>[row.name,row.base_url]),[['改了名字','https://elsewhere.example.net/v1']]);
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
  const { connection } = await personal.invoke(actions.saveConnection, {
    name: "Private service", api_format: "openai-images", base_url: origin + "/v1", model: "private-model",
  });
  const account = withConnectorConnections(home, store => store.createToken({ serviceId: "model-api", displayName: "图片账号", token: "fixture-image-key" }));
  pinImageAccountByCard(home, connection, account.connection_id);
  const prompt = "傍晚的雪山\n山腰有雾";
  const { job } = await personal.invoke(actions.start, { request_id: "private-request", connection_id: connection.id, prompt, size: "1024x1024" });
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
  for (const name of [connection.id, original.id, source.id, source.filename, original.model, prompt])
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
