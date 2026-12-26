import { packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {accountPeer} from './fixtures/account-peer.js';
import {completeInstallationLogin} from './fixtures/installation-login.js';
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type Server, type ServerResponse } from 'node:http';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,existsSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createDesktopWebHost} from '@molis-ai/molis-work-app-desktop';
import {createMcpResidentStarter,LocalActionGatewayClient} from '@molis-ai/molis-work-app-local-host';
import {ACTION_GATEWAY_PATH,cliAccountUncertain,connectResidentAccount,initializeProjectDatabase,NATIVE_SESSION_FILE,NATIVE_SESSION_HEADER} from '@molis-ai/molis-work-app-local-host/testing';
import {cliEntryProbe} from './fixtures/cli-entry-probe.js';

const listen=async(server:Server)=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const a=server.address();assert.ok(a&&typeof a==='object');return 'http://127.0.0.1:'+a.port;};
const close=(server:Server)=>new Promise<void>(resolve=>server.close(()=>resolve()));
const run=promisify(execFile);

// ASR-02/03/06: shipped process entrypoints attach through the installation's existing native proof, never a disk account selector.
test('ASR-02/03/06 shipped stdio and CLI explicitly connect current A/B/A while old process credentials remain refused',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'account-process-')));
 let user='alice';
 const peer=accountPeer(()=>user),auth=peer.server;
 await listen(auth);
 const env={MOLIS_WORK_ACCOUNT_CONFIG:'',MOLIS_WORK_SECRET_BACKEND:'file'};
 const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
 const server=createDesktopWebHost({ptyClientFilePath:()=>'/unused-for-process-test'})({homeDirectory:home}),origin=await listen(server);
 process.env.MOLIS_WORK_ACCOUNT_CONFIG=peer.configure(origin);
 const rootToken=readFileSync(join(home,'config','web-control-token'),'utf8').trim(),proof=readFileSync(join(home,NATIVE_SESSION_FILE),'utf8');
 let cookie='',token=rootToken,sequence=0;
 const request=async(path:string,body?:unknown,extra:Record<string,string>={})=>{
  const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':token,'x-molis-work-idempotency-key':'process-'+(++sequence),...extra},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual'});
  const set=response.headers.get('set-cookie');if(set?.startsWith('molis-work-session='))cookie=set.split(';')[0]!;return response;
 };
 const json=async(path:string,body?:unknown)=>{const response=await request(path,body),value=await response.json();assert.ok(response.status<400,JSON.stringify({path,status:response.status,value}));return value;};
 const login=async(name:string)=>{
  const current=await json('/api/personal/status?page=process-page');let prepared='';
  if(current.identity){const start=await json('/api/personal/prepare?action=start&page=process-page&intent=switch',{});assert.equal((await json('/api/personal/prepare?action=ack&page=process-page&id='+start.id,{})).ready,true);prepared='&page=process-page&preparation='+start.id;}
  user=name;const begun=await json('/api/personal/'+(current.identity?'switch':'login')+'?returnTo=%2F'+prepared,{});assert.equal((await completeInstallationLogin((path,init)=>request(path,JSON.parse(String(init?.body)),Object.fromEntries(new Headers(init?.headers))),begun.loginUrl,name+'@example.test')).status,200);token=readFileSync(join(home,'spaces',(await json('/api/spaces')).current.spaceId,'config/web-control-token'),'utf8').trim();
 };
 changeMcpClientCredential(home,"runtime:codex","connect");changeMcpClientCredential(home,"runtime:account-process-test","connect");
 const peers:Client[]=[];
 const processEnv=()=>({...Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined)),MOLIS_WORK_HOME:home,MOLIS_WORK_RUNTIME_ID:'codex',MOLIS_WORK_WEB_URL:origin,CODEX_THREAD_ID:'account-process-context'});
 const stdio=async()=>{
  const client=new Client({name:'account-process-test',version:'1'}),transport=new StdioClientTransport({command:process.execPath,args:['--import','tsx',fileURLToPath(new URL('../apps/desktop/launchers/mcp/server.ts',import.meta.url))],env:processEnv(),stderr:'pipe'});
  let stderr='';transport.stderr?.on('data',chunk=>{stderr+=String(chunk);});peers.push(client);await client.connect(transport).catch(error=>{throw new Error(String(error)+' '+stderr);});return client;
 };
 const projects=async(client:Client)=>{const result=await client.callTool({name:'molis_work_v1_context_list_projects',arguments:{}});assert.notEqual(result.isError,true,JSON.stringify(result));const text=(result.content as Array<{type:string;text?:string}>).find(part=>part.type==='text')?.text;assert.ok(text);return JSON.parse(text).projects as Array<{project_id:string;display_name:string}>;};
 const cli=(args:string[])=>run(process.execPath,['--import','tsx',fileURLToPath(new URL('../apps/desktop/launchers/cli/main.ts',import.meta.url)),...args],{env:processEnv()});
 const snapshot=async(project:{project_id:string;database_path:string})=>{
  const error=await cli(['v1',...cliEntryProbe(project.database_path,project.project_id)]).then(()=>null,(cause:unknown)=>cause);
  assert.ok(error&&typeof error==='object'&&'stderr'in error,'CLI probe ends at the platform review lookup');
  const stderr=String((error as {stderr?:unknown}).stderr);
  assert.match(stderr,/找不到|actions\.missing/,stderr);
  assert.doesNotMatch(stderr,/不属于当前安装账号|没有登记这个项目|回退匿名业务|数据库不存在|请先登录/,stderr);
 };
 const starter=createMcpResidentStarter();
 try{
  await assert.rejects(cli(['demo','create','--confirm','--json']),(error:unknown)=>error instanceof Error&&'code'in error&&error.code===1&&'stderr'in error&&String(error.stderr).trim().length>0,'an unlogged default installation never falls back to anonymous demo writes');
  assert.equal(existsSync(join(home,'projects','catalog.db')),false,'login-only installation has no root business catalog');
  mkdirSync(home+'-external',{recursive:true});
  const external=join(home+'-external','project.db');
  await initializeProjectDatabase(external,'external');
  await snapshot({project_id:'external',database_path:external});
  const unlogged=await fetch(origin+ACTION_GATEWAY_PATH,{method:'POST',headers:{Origin:origin,[NATIVE_SESSION_HEADER]:proof,'x-molis-work-control-token':rootToken,'x-molis-work-idempotency-key':'unlogged-native-connect','x-molis-work-operation':'account.connect'},body:JSON.stringify({operation:'account.connect'})});assert.equal(unlogged.status,401);
  await login('alice');
  for(const native of [undefined,'forged-native-proof']){
   const refused=await fetch(origin+ACTION_GATEWAY_PATH,{method:'POST',headers:{Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':rootToken,'x-molis-work-idempotency-key':'no-native-'+(++sequence),'x-molis-work-operation':'account.connect',...(native?{[NATIVE_SESSION_HEADER]:native}:{})},body:JSON.stringify({operation:'account.connect'})});
   assert.equal(refused.status,403,'a browser root CSRF token and current cookie do not grant OS account switching authority');assert.doesNotMatch(await refused.text(),/homeDirectory|controlToken/);
  }
  const foreign=await fetch(origin+ACTION_GATEWAY_PATH,{method:'POST',headers:{Origin:'https://foreign.invalid',[NATIVE_SESSION_HEADER]:proof,'x-molis-work-control-token':rootToken,'x-molis-work-idempotency-key':'foreign-native-origin','x-molis-work-operation':'account.connect'},body:JSON.stringify({operation:'account.connect'})});assert.equal(foreign.status,403);
  const a=(await json('/api/settings/projects',{display_name:'Alice process project',user_confirmed:true})).project;await request('/projects/'+a.project_id);
  const attached=await connectResidentAccount(home,origin,cliAccountUncertain);assert.equal(attached.controlToken,token);assert.ok(attached.homeDirectory.startsWith(join(home,'spaces')));
  await starter.ensure(attached.homeDirectory,origin,new AbortController().signal);
  const caller={actor_id:'runtime:account-process-test',project_id:null,audience:'mcp' as const, principal: { kind: "mcp_client" as const, client_id: 'runtime:account-process-test' },permissions:[]};
  const oldGateway=new LocalActionGatewayClient({url:origin,homeDirectory:attached.homeDirectory,credentialHomeDirectory:home,clientId:caller.actor_id,projectId:null});await oldGateway.discover(caller);
  const oldA=await stdio();assert.ok((await projects(oldA)).some(project=>project.project_id===a.project_id));await snapshot(a);
  // QRF-08/09 S-84: keep the personal Home and credential a CLI received from the resident installation.
  const packageFile = join(home, 'signed-package.json');
  const bundle = codeBundle(packageAuthor());
  writeFileSync(packageFile, JSON.stringify(bundle));
  const homeId = createHash('sha256').update(attached.homeDirectory).digest('hex');
  const previousInstall = () => fetch(origin + ACTION_GATEWAY_PATH, { method: 'POST',
   headers: { Origin: origin, 'content-type': 'application/json', 'x-molis-work-home-id': homeId,
    'x-molis-work-control-token': attached.controlToken, 'x-molis-work-idempotency-key': randomUUID(), 'x-molis-work-operation': 'plugin.install' },
   body: JSON.stringify({ operation: 'plugin.install', home_id: homeId, project_id: a.project_id, bundle }) });
  assert.equal((await previousInstall()).status, 200, 'the original attachment can preview its own package');
  await login('bob');const b=(await json('/api/settings/projects',{display_name:'Bob process project',user_confirmed:true})).project;await request('/projects/'+b.project_id);
  assert.equal((await oldA.callTool({name:'molis_work_v1_context_list_projects',arguments:{}})).isError,true);
  assert.equal((await previousInstall()).status, 403, 'after switching, the original installation attachment can no longer preview');
  await assert.rejects(cli(['plugin', 'install', packageFile, a.project_id]),
   (error: unknown) => error instanceof Error && 'stderr' in error
    && JSON.parse(String(error.stderr).trim().split('\n').at(-1)!).code === 'actions.scope_mismatch',
   'a fresh CLI attaches to B and cannot install in the real project owned by A');
  const currentB=await stdio(),bProjects=await projects(currentB);assert.ok(bProjects.some(project=>project.project_id===b.project_id));assert.ok(!bProjects.some(project=>project.project_id===a.project_id));
  await assert.rejects(snapshot(a), { code: "ERR_ASSERTION" });await snapshot(b);
  await login('alice');
  assert.equal((await previousInstall()).status, 403, 'returning to the same Home does not renew its retired CLI attachment');
  await assert.rejects(oldGateway.discover(caller),{code:'host.request_refused'},'the old direct client never rereads the renewed A token');
  assert.equal((await oldA.callTool({name:'molis_work_v1_context_list_projects',arguments:{}})).isError,true,'the old shipped process cannot reattach when A returns');
  assert.equal((await currentB.callTool({name:'molis_work_v1_context_list_projects',arguments:{}})).isError,true);
  const currentA=await stdio(),aProjects=await projects(currentA);assert.ok(aProjects.some(project=>project.project_id===a.project_id));assert.ok(!aProjects.some(project=>project.project_id===b.project_id));await snapshot(a);
  await close(auth);const offline=await json('/api/personal/status');assert.equal(offline.offline,true);assert.equal(offline.identity.userId,'alice');
  const offlineA=await stdio();assert.ok((await projects(offlineA)).some(project=>project.project_id===a.project_id));await snapshot(a);
  for(const missing of [[NATIVE_SESSION_FILE],['config/web-control-token'],[NATIVE_SESSION_FILE,'config/web-control-token']]){
   for(const file of missing)unlinkSync(join(home,file));
   try{await assert.rejects(snapshot(a),assert.AssertionError,'a missing installation credential must not select anonymous business');await assert.rejects(cli(['demo','create','--confirm','--json']),{code:1,stderr:/未知命令：demo/});assert.equal(existsSync(join(home,'projects','catalog.db')),false);}
   finally{writeFileSync(join(home,NATIVE_SESSION_FILE),proof,{mode:0o600});writeFileSync(join(home,'config','web-control-token'),rootToken+'\n',{mode:0o600});}
  }
 }finally{
  starter.close();for(const peer of peers)await peer.close();await close(server);if(auth.listening)await close(auth);for(const[key,value]of Object.entries(before))if(value===undefined)delete process.env[key];else process.env[key]=value;rmSync(home,{recursive:true,force:true});rmSync(home+"-external",{recursive:true,force:true});
 }
});

test('a new process waits up to ten seconds for a workbench that listens but is busy, and is refused at once when none listens',{timeout:60_000},async t=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'account-busy-'))),token='busy-workbench-control-token-0123456789',account={homeDirectory:join(home,'spaces','one'),controlToken:'personal-space-control-token-0123456789'};
 mkdirSync(join(home,'config'),{recursive:true});writeFileSync(join(home,'config','web-control-token'),token+'\n',{mode:0o600});
 mkdirSync(join(home,NATIVE_SESSION_FILE,'..'),{recursive:true});writeFileSync(join(home,NATIVE_SESSION_FILE),'n'.repeat(43)+'\n',{mode:0o600});
 let asked=Promise.withResolvers<() => void>(),connects=0;
 const send=(response:ServerResponse,body:string,headers:Record<string,string>={})=>{response.writeHead(200,{'content-type':'application/json','content-length':String(Buffer.byteLength(body)),...headers});response.end(body);};
 // It is asked, and says nothing until the test lets it.
 const server=createServer((request,response)=>{
  const url=new URL(request.url!,'http://127.0.0.1');
  if(url.pathname!=='/health'){connects++;send(response,JSON.stringify(account));return;}
  const body=JSON.stringify({status:'ok',desktop_tui:true});
  asked.resolve(()=>send(response,body,{'x-molis-work-proof':createHmac('sha256',token).update(url.searchParams.get('challenge')+'\n'+body).digest('base64url')}));
 });
 const origin=await listen(server);
 t.after(async()=>{server.closeAllConnections();if(server.listening)await close(server);rmSync(home,{recursive:true,force:true});});
 t.mock.timers.enable({apis:['setTimeout']});
 const refused={code:'actions.service_unavailable',text_key:'workbench.mcp-access.error.sign-in'};

 const late=connectResidentAccount(home,origin,cliAccountUncertain),answer=await asked.promise;
 t.mock.timers.tick(9_999);answer();
 assert.deepEqual(await late,{...account,installation:true});assert.equal(connects,1);

 asked=Promise.withResolvers();
 const silent=assert.rejects(connectResidentAccount(home,origin,cliAccountUncertain),refused);await asked.promise;
 t.mock.timers.tick(10_000);await silent;
 assert.equal(connects,1,'a workbench that never answered is sent no credential');

 server.closeAllConnections();await close(server);
 // The clock stands still here: this refusal waits for nothing.
 await assert.rejects(connectResidentAccount(home,origin,cliAccountUncertain),refused);
});
