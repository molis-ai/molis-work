import {accountPeer} from './fixtures/account-peer.js';
import {completeInstallationLogin} from './fixtures/installation-login.js';
import { hostInstaller } from "@molis-ai/molis-work-app-local-host";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, readFileSync, cpSync, copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type Server } from 'node:http';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import {
  ensureStorageSpace, personalStorageSpace, teamStorageSpace, bindDatabaseSpace, readDatabaseSpace, spaceAssetRef,
  openHomeSqliteDatabase, homeSqlitePath, openBaselineHomeSqlite, openExistingBaselineHomeSqlite,
} from '@molis-ai/molis-work-storage';
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { createMolisWorkWebServer } from '../apps/desktop/launchers/web/server.js';
import { LocalActionGatewayClient } from '@molis-ai/molis-work-app-local-host';
import { attachMolisWorkPtySocket } from '@molis-ai/molis-work-app-local-host/testing';
import { MolisWorkPtyHost } from '@molis-ai/molis-work-service-runtime-host';
import { listenerAttachments } from './fixtures/web-core-attachments.js';

test('terminal jobs receive the Host space, not a caller-selected Home', async t => {
  let received:Record<string,unknown>|undefined;
  t.mock.method(MolisWorkPtyHost.prototype,'spawn',(request: Parameters<MolisWorkPtyHost['spawn']>[0])=>{received=request as unknown as Record<string,unknown>;return {attached:false,started:true,replay:''};});
  const server=createServer();
  const host=attachMolisWorkPtySocket(listenerAttachments(server),'synthetic-control-token','/trusted/space');
  host.spawn({panelId:'test',command:'/bin/cat',args:[],cwd:tmpdir(),env:{MOLIS_WORK_HOME:'/wrong/space',CUSTOM:'retained'}});
  assert.deepEqual(received!.env,{MOLIS_WORK_HOME:'/trusted/space',CUSTOM:'retained'});
  await close(server);
});

test('storage ownership is immutable, and both personal and team space IDs are portable', () => {
  const home = mkdtempSync(join(tmpdir(), 'space-identity-'));
  try {
    const local = ensureStorageSpace(home);
    assert.equal(local.kind, 'local');assert.equal(local.ownerUserId, null);
    assert.deepEqual(ensureStorageSpace(home), local);
    const alice = personalStorageSpace('https://auth.example', 'work', 'alice');
    assert.deepEqual(personalStorageSpace('https://auth.example', 'work', 'alice'), alice);
    assert.notEqual(personalStorageSpace('https://auth.example', 'work', 'bob').spaceId, alice.spaceId);
    assert.notEqual(personalStorageSpace('https://other.example', 'work', 'alice').spaceId, alice.spaceId);
    assert.throws(() => ensureStorageSpace(home, alice), /SPACE_OWNERSHIP_MISMATCH/);
    const team = teamStorageSpace('https://auth.example', 'work', 'alice');
    assert.equal(team.ownerUserId, null);
    assert.notEqual(team.spaceId, alice.spaceId, 'a tenant and user with the same ID occupy different spaces');
    assert.notEqual(team.spaceId, teamStorageSpace('https://auth.example', 'other-app', 'alice').spaceId);
    assert.notEqual(team.spaceId, teamStorageSpace('https://other.example', 'work', 'alice').spaceId);
    assert.notEqual(team.spaceId, teamStorageSpace('https://auth.example', 'work', 'team-other').spaceId);
    assert.deepEqual(ensureStorageSpace(join(home, 'team'), team), team);
    assert.throws(() => ensureStorageSpace(join(home, 'team'), alice), /SPACE_OWNERSHIP_MISMATCH/);
    assert.throws(() => ensureStorageSpace(join(home, 'invalid-team'), {...team, spaceId:alice.spaceId}), /SPACE_METADATA_INVALID/);
    assert.equal(existsSync(join(home,'invalid-team')), false);
    assert.deepEqual(spaceAssetRef(alice, 'pages', 'page-1', 'project-1'), {
      spaceId:alice.spaceId, owner:'pages', assetId:'page-1', projectId:'project-1',
    });
  } finally { rmSync(home,{recursive:true,force:true}); }
});

test("a personal space must match its issuer, application and user before publication or use", t => {
  const root = mkdtempSync(join(tmpdir(), "space-identity-personal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const alice = personalStorageSpace("https://auth.example", "work", "alice");
  for (const changed of [{ ownerUserId: "bob" }, { applicationId: "other" }, { issuer: "https://other.example" }]) {
    const invalid = { ...alice, ...changed };
    const home = join(root, "unpublished");
    assert.throws(() => ensureStorageSpace(home, invalid), /SPACE_METADATA_INVALID/);
    assert.equal(existsSync(home), false);
    const bytes = JSON.stringify(invalid);
    const file = join(root, "storage-space.json");
    writeFileSync(file, bytes);
    assert.throws(() => ensureStorageSpace(root), /SPACE_METADATA_INVALID/);
    assert.equal(readFileSync(file, "utf8"), bytes);
  }
});

test("binding a database checks both stored identifiers without repairing a disagreement", t => {
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  const space = personalStorageSpace("https://auth.example", "work", "alice");
  const other = personalStorageSpace("https://auth.example", "work", "bob");
  bindDatabaseSpace(db, space);
  db.prepare("UPDATE molis_storage_space SET space_id = ? WHERE singleton = 1").run(other.spaceId);
  const stored = () => db.prepare("SELECT * FROM molis_storage_space").get();
  const original = stored();
  assert.throws(() => readDatabaseSpace(db), /SPACE_METADATA_INVALID/);
  assert.throws(() => bindDatabaseSpace(db, space), /SPACE_OWNERSHIP_MISMATCH/);
  assert.deepEqual(stored(), original);
});

test('binding legacy data preserves content and refuses to relabel databases', () => {
  const home = mkdtempSync(join(tmpdir(), 'space-legacy-'));
  const db = openTestSqlite(':memory:');
  try {
    db.exec("CREATE TABLE asset(id TEXT PRIMARY KEY, content TEXT); INSERT INTO asset VALUES ('old', 'keep me');");
    const space = ensureStorageSpace(home);
    bindDatabaseSpace(db, space);bindDatabaseSpace(db, space);
    assert.deepEqual(db.prepare('SELECT * FROM asset').all(), [{id:'old',content:'keep me'}]);
    assert.equal((db.prepare('SELECT count(*) AS count FROM molis_storage_space').get() as { count: number }).count, 1);
    assert.throws(() => bindDatabaseSpace(db, personalStorageSpace('https://auth.example','work','alice')), /SPACE_OWNERSHIP_MISMATCH/);
    assert.equal((db.prepare('SELECT space_id FROM molis_storage_space').get() as { space_id: string }).space_id, space.spaceId);
  } finally { db.close();rmSync(home,{recursive:true,force:true}); }
});

test('projects, Goal stores and plugin stores inherit the same space; copied plugin databases fail closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'space-stores-'));
  try {
    const spaces = [ensureStorageSpace(join(root,'local')), personalStorageSpace('https://auth.example','work','alice'), personalStorageSpace('https://auth.example','work','bob')];
    for (const [i,space] of spaces.entries()) {
      const home = join(root,String(i));ensureStorageSpace(home,space);
      const catalog = await openMolisWorkProjectCatalog({homeDirectory:home});
      try {
        const project = await catalog.createProject({display_name:'Same name',actor_id:'user'});
        assert.equal(project.spaceId,space.spaceId);
        assert.equal(catalog.getProject(project.project_id).spaceId,space.spaceId);
        const db = new LocalProjectDatabase(project.database_path);
        try {assert.equal((db.db.prepare('SELECT space_id FROM molis_storage_space').get() as { space_id: string }).space_id,space.spaceId);}
        finally {db.close();}
      } finally {catalog.close();}
      const plugin = openHomeSqliteDatabase(home,'todo');
      try {
        plugin.exec('CREATE TABLE test_asset (id TEXT, content TEXT)');
        plugin.prepare('INSERT INTO test_asset VALUES (?,?)').run('same-id','belongs-to-'+i);
        assert.equal((plugin.prepare('SELECT space_id FROM molis_storage_space').get() as { space_id: string }).space_id,space.spaceId);
      } finally {plugin.close();}
    }
    // Restoring a store into the wrong account must not silently reassign it.
    cpSync(join(root,'1','todo','todo.db'),join(root,'2','todo','todo.db'));
    assert.throws(() => openHomeSqliteDatabase(join(root,'2'),'todo'), /SPACE_OWNERSHIP_MISMATCH/);
  } finally {rmSync(root,{recursive:true,force:true});}
});

async function listen(server:Server):Promise<string> {
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');
  return `http://127.0.0.1:${address.port}`;
}
async function close(server:Server) {await new Promise<void>(resolve=>server.close(()=>resolve()));}

test('ASR-02/03 real Web routing isolates A/B, retains root data behind login, rejects stale clients and restores the same account', async () => {
  const home=mkdtempSync(join(tmpdir(),'space-web-'));
  let remote='', user='alice';
  const peer=accountPeer(()=>user),upstream=peer.server;
  remote=await listen(upstream);
  const names=['MOLIS_WORK_ACCOUNT_CONFIG', 'MOLIS_WORK_SECRET_BACKEND'];
  const previous=names.map(name=>process.env[name]);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG='';
  process.env.MOLIS_WORK_SECRET_BACKEND='file';
  const rootToken='synthetic-space-web-root-control-0123456789';
  const localCatalog=await openMolisWorkProjectCatalog({homeDirectory:home});
  const localProject=await localCatalog.createProject({display_name:'Local retained project',actor_id:'local'});localCatalog.close();
  // Opening the local project may change SQLite journal headers. Compare
  // schema, space binding and every logical row, including uncheckpointed WAL.
  const localSnapshot = () => {
    const db = openTestSqlite(localProject.database_path, {readonly:true, fileMustExist:true});
    try {
      const schema = db.prepare("SELECT name, type, sql FROM sqlite_master ORDER BY type, name").all() as { name: string; type: string; sql: string | null }[];
      const tables = schema.filter(row => row.type === "table").map(row => {
        const name = String(row.name).replaceAll('"', '""');
        return [name, db.prepare('SELECT * FROM "' + name + '"').all()];
      });
      return {space:readDatabaseSpace(db), schema, tables};
    } finally { db.close(); }
  };
  const localOriginal=localSnapshot();
  mkdirSync(join(home,'config'),{recursive:true});
  writeFileSync(join(home,'config','installation.json'),JSON.stringify({installer:'molis-work-home-install-v1',version:'account-owner-test',release_path:'releases/account-owner-test'}));
  const userHome=join(home,'synthetic-user');
  const runtimeIntegrationService=hostInstaller.runtimeIntegrations({homeDirectory:home,userHomeDirectory:userHome,pathEnvironment:''});
  const webServiceManager=hostInstaller.webService({homeDirectory:home,userHomeDirectory:userHome,platform:'linux'});
  const server=createMolisWorkWebServer({homeDirectory:home,controlToken:rootToken,runtimeIntegrationService,webServiceManager});
  const origin=await listen(server);let cookie='',token=rootToken,sequence=0;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(origin);
  const request=async(path:string,init:RequestInit={})=>{
    const response=await fetch(origin+path,{...init,headers:{Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':token,'x-molis-work-idempotency-key':'space-v2-'+(++sequence),...init.headers}});
    if(response.headers.get('set-cookie')?.startsWith('molis-work-session='))cookie=response.headers.get('set-cookie')!.split(';')[0];
    return response;
  };
  const post=(path:string,body:unknown={})=>request(path,{method:'POST',headers:{Origin:origin,'content-type':'application/json',
    'x-molis-work-control-token':token,'x-molis-work-idempotency-key':'space-test-'+(++sequence)},body:JSON.stringify(body)});
  const scopes=async()=>{const response=await request('/api/spaces');assert.equal(response.status,200);return response.json();};
  const installation=async(projectCount:number)=>{
    const diagnostic=await request('/api/settings/diagnostics');assert.equal(diagnostic.status,200);
    const facts=await diagnostic.json();assert.equal(facts.home_directory,home);assert.equal(facts.installation_state,'ready');
    assert.equal(facts.version,'account-owner-test');assert.equal(facts.release_directory,join(home,'releases','account-owner-test'));assert.equal(facts.project_count,projectCount);
    const runtimes=await request('/api/settings/runtimes');assert.equal(runtimes.status,200);
    const detected=await runtimes.json();assert.ok(detected.runtimes.length>0);assert.ok(detected.runtimes.every((runtime:{config_path:string})=>runtime.config_path.startsWith(userHome)));
    const service=await request('/api/settings/web-service');assert.equal(service.status,200);assert.equal((await service.json()).command[0],join(home,'bin','molis-work-web'));
  };
  const prepare=async(intent:'switch'|'logout')=>{
    const state=await(await request('/api/personal/status?page=space-main')).json();if(!state.identity)return '';
    const start=await post('/api/personal/prepare?action=start&page=space-main&intent='+intent);assert.equal(start.status,200);const {id}=await start.json();
    const ack=await post('/api/personal/prepare?action=ack&page=space-main&id='+id);assert.equal((await ack.json()).ready,true);return '&page=space-main&preparation='+id;
  };
  const login=async(name:string)=>{
    const prepared=await prepare('switch');user=name;const begun=await post('/api/personal/'+(prepared?'switch':'login')+'?returnTo=%2F'+prepared);assert.equal(begun.status,200);
    assert.equal((await completeInstallationLogin(request,(await begun.json()).loginUrl,name+'@example.test')).status,200);
    const state=await(await request('/api/personal/status')).json();token=readFileSync(join(home,"spaces",personalStorageSpace(remote,state.identity.applicationId,state.identity.userId).spaceId,"config/web-control-token"),"utf8").trim();
  };
  try {
    const verifySignedOut = async () => {
      for (const held of [{}, {'x-molis-work-control-token':rootToken}] as Record<string, string>[]) for (const route of ['/api/settings/projects', '/api/settings/diagnostics', '/api/spaces', '/projects/'+localProject.project_id+'/api/events']) {
        const refused = await fetch(origin+route, {headers:{Origin:origin,...held}});
        assert.equal(refused.status,401,route+': an installation nobody is signed in to never opens root business data or installation facts');
      }
      assert.equal((await fetch(origin+'/api/sync', {headers:{Origin:origin,'x-molis-work-control-token':rootToken}})).status, 403);
      for (const page of ['/', '/projects/'+localProject.project_id]) {
        const html = await(await request(page)).text();
        assert.match(html, /data-account-entry/, page);
        assert.doesNotMatch(html, /Local retained project|Alice private project/, page);
      }
    };
    await verifySignedOut();
    await login('alice');assert.equal((await scopes()).current.kind,'personal');
    assert.equal((await post('/api/personal/space?kind=team')).status,400);
    assert.equal((await post('/api/personal/space?kind=personal&userId=bob')).status,200);
    const a=(await scopes()).current;assert.equal(a.ownerUserId,'alice');assert.equal(a.kind,'personal');
    token=readFileSync(join(home,'spaces',a.spaceId,'config/web-control-token'),'utf8').trim();
    const aToken=token;
    assert.notEqual(token,rootToken);
    assert.notEqual((await request('/projects/'+localProject.project_id)).status,200);
    // ASR-09 A model and its connection belong to the signed-in account throughout A → B → A.
    const modelInput = { display_name: 'Account model', base_url: 'https://model.example.test/v1',
      api_format: 'openai-chat-completions', prompt_cache: 'off', enabled: true, models: [{ model_id: 'account-model', enabled: true }] };
    const modelPath = '/api/settings/models/account-test';
    const modelListed = async () => {
      const response = await request('/api/settings/models');
      assert.equal(response.status, 200);
      const {providers} = await response.json() as {providers: Array<{provider_id: string}>};
      return providers.some(provider => provider.provider_id === 'account-test');
    };
    const createdConnection = await post('/api/settings/connectors/connections', {
      service_id: 'model-api', display_name: 'Alice model connection', token: 'synthetic-account-connection',
    });
    assert.equal(createdConnection.status, 201);
    const {connection} = await createdConnection.json() as {connection: {connection_id: string}};
    const modelSave = {...modelInput, connection_id: connection.connection_id};
    assert.equal((await post(modelPath, modelSave)).status, 200);
    assert.equal(await modelListed(), true);
    const aHome=join(home,'spaces',a.spaceId);
    await installation(0);assert.equal(existsSync(join(aHome,'config','installation.json')),false,'installation metadata is not copied into the business Home');
    const servicePlan=await post('/api/settings/web-service/plan',{action:'start'});assert.equal(servicePlan.status,200);const {plan_id}=await servicePlan.json();
    const created=await post('/api/settings/projects',{display_name:'Alice private project',user_confirmed:true});
    assert.equal(created.status,201);const {project:aProject}=await created.json();
    const projectDb=openTestSqlite(join(aHome,'projects',aProject.project_id,'molis-work.db'),{readonly:true,fileMustExist:true});
    try { assert.deepEqual(readDatabaseSpace(projectDb),a); } finally { projectDb.close(); }
    assert.equal((await request('/projects/'+aProject.project_id)).status,200);
    changeMcpClientCredential(home, "runtime:space-test", "connect");
    const gateway=new LocalActionGatewayClient({url:origin,homeDirectory:aHome,credentialHomeDirectory:home,clientId:'runtime:space-test',projectId:aProject.project_id});
    const caller={actor_id:'runtime:space-test',project_id:aProject.project_id,audience:'mcp' as const, principal: { kind: "mcp_client" as const, client_id: 'runtime:space-test' },permissions:[]};
    assert.ok(Array.isArray(await gateway.discover(caller)),'active personal MCP routes to the same scoped Host');
    assert.doesNotMatch(await(await request('/')).text(),/Local retained project/);
    assert.equal((await request('/api/personal/not-an-api')).status,404);
    await login('bob');const b=(await scopes()).current;assert.equal(b.ownerUserId,'bob');assert.notEqual(b.spaceId,a.spaceId);
    await installation(0);
    assert.equal(await modelListed(), false);
    assert.equal((await post(modelPath, modelSave)).status, 400, "B cannot bind A's connection even with its exact id");
    assert.equal(await modelListed(), false, 'a rejected binding leaves no provider');
    const stalePlan=await request('/api/settings/web-service/confirm',{method:'POST',headers:{Origin:origin,'content-type':'application/json','x-molis-work-control-token':aToken,'x-molis-work-idempotency-key':'stale-installation-plan'},body:JSON.stringify({plan_id,decision:'declined'})});assert.equal(stalePlan.status,403);
    const declined=await post('/api/settings/web-service/confirm',{plan_id,decision:'declined'});assert.equal(declined.status,200);assert.equal((await declined.json()).status,'declined','the installation keeps one plan owner across account Homes');
    await assert.rejects(gateway.discover(caller),{code:'host.request_refused'},'old account MCP cannot reopen its Home after sign-out; unknown/closed Homes share the opaque control refusal');
    assert.equal((await request('/',{headers:{'x-molis-work-control-token':aToken}})).status,409);
    assert.notEqual((await request('/projects/'+aProject.project_id)).status,200);
    assert.doesNotMatch(await(await request('/')).text(),/Alice private project/);
    const bToken=token;
    await login('alice');assert.equal((await scopes()).current.spaceId,a.spaceId);
    await installation(1);assert.equal(existsSync(join(aHome,'config','installation.json')),false);
    await assert.rejects(gateway.discover(caller),{code:'host.request_refused'},'ASR-03 the original A client cannot adopt the new A credential');
    assert.equal(await modelListed(), true);
    assert.equal((await post(modelPath, modelSave)).status, 200, 'A can use its own connection again');
    const reconnected=new LocalActionGatewayClient({url:origin,homeDirectory:aHome,credentialHomeDirectory:home,clientId:'runtime:space-test',projectId:aProject.project_id});
    assert.ok(Array.isArray(await reconnected.discover(caller)),'an explicit new A connection reads the current personal credential');
    assert.equal((await request('/projects/'+aProject.project_id)).status,200);
    assert.equal((await request('/',{headers:{'x-molis-work-control-token':bToken}})).status,409);
    const prepared=await prepare('logout');assert.equal((await post('/api/personal/logout?'+prepared.slice(1))).status,200);token=rootToken;
    await verifySignedOut();
    const privateProject = await request('/projects/'+aProject.project_id);
    assert.doesNotMatch(await privateProject.text(), /Alice private project/);
    assert.match(await(await request('/', {headers:{'x-molis-work-control-token':aToken}})).text(), /data-account-entry/);
    assert.deepEqual(localSnapshot(),localOriginal,'root data is retained without moving or relabelling it');
    assert.doesNotMatch(readFileSync(join(aHome,'storage-space.json'),'utf8'),/synthetic-access|synthetic-refresh/);
  } finally {
    await close(server);await close(upstream);
    names.forEach((name,i)=>{if(previous[i]===undefined)delete process.env[name];else process.env[name]=previous[i];});
    rmSync(home,{recursive:true,force:true});
  }
});

test("S-project-space-preflight D0276: existing-only Home reads refuse foreign or missing ownership without reading business data or changing files", async t => {
  const root = mkdtempSync(join(tmpdir(), "molis-existing-space-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baseline = { version: 1, schema: "CREATE TABLE notes(id TEXT PRIMARY KEY);" };
  for (const damage of ["foreign", "database-binding", "home-binding"] as const) {
    await t.test(damage, () => {
      const source = join(root, damage, "source");
      const home = join(root, damage, "target");
      ensureStorageSpace(source, personalStorageSpace("https://auth.example", "work", "alice"));
      const writer = openBaselineHomeSqlite(source, "notes", baseline);
      writer.prepare("INSERT INTO notes VALUES (?)").run("private-content");
      writer.close();
      ensureStorageSpace(home, personalStorageSpace("https://auth.example", "work", damage === "foreign" ? "bob" : "alice"));
      const file = homeSqlitePath(home, "notes");
      mkdirSync(dirname(file));
      copyFileSync(homeSqlitePath(source, "notes"), file);
      if (damage === "database-binding") {
        const db = new DatabaseSync(file);
        try {
          db.exec("DROP TABLE molis_storage_space");
        } finally {
          db.close();
        }
      }
      if (damage === "home-binding") rmSync(join(home, "storage-space.json"));
      const bytes = readFileSync(file);
      const mode = statSync(file).mode;
      const entries = readdirSync(dirname(file));
      const homeEntries = readdirSync(home);
      const descriptor = existsSync(join(home, "storage-space.json")) ? readFileSync(join(home, "storage-space.json")) : null;
      let businessRead = false;
      assert.throws(() => {
        const reader = openExistingBaselineHomeSqlite(home, "notes", baseline)!;
        try {
          businessRead = true;
          reader.prepare("SELECT id FROM notes").all();
        } finally {
          reader.close();
        }
      }, error => error instanceof ActionError && error.code === "storage.space_ownership_mismatch" && error.kind === "forbidden");
      assert.equal(businessRead, false);
      assert.deepEqual(readFileSync(file), bytes);
      assert.equal(statSync(file).mode, mode);
      assert.deepEqual(readdirSync(dirname(file)), entries);
      assert.deepEqual(readdirSync(home), homeEntries);
      assert.deepEqual(existsSync(join(home, "storage-space.json")) ? readFileSync(join(home, "storage-space.json")) : null, descriptor);
    });
  }
});

test('an oversized descriptor cannot leave a newly created Home unusable', t => {
  const home = mkdtempSync(join(tmpdir(), 'space-publication-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.throws(() => ensureStorageSpace(home, personalStorageSpace('issuer', 'app', '人'.repeat(1400))), /SPACE_METADATA_INVALID/);
  const owner = personalStorageSpace('issuer', 'app', 'person');
  assert.deepEqual(ensureStorageSpace(home, owner), owner);
  assert.deepEqual(ensureStorageSpace(home), owner);
});
