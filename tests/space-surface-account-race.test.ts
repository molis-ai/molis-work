import assert from 'node:assert/strict';
import test from 'node:test';
import {basename,join} from 'node:path';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {get,IncomingMessage,ServerResponse} from 'node:http';
import {connect,Socket} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {personalStorageSpace, readStorageSpace, teamStorageSpace} from '@molis-ai/molis-work-storage';
import {accountRefreshFixture,accountProbeCore} from './fixtures/account-refresh.js';
import {createSingleHomeTestCore} from './fixtures/local-web-core.js';
import {agentDeclarationsFor, agentDefinitionsFor, openedAgentDefinitions} from '../apps/local-host/dist/agent-definitions/agent-definitions.js';
import {builtinRegistrations} from '../apps/local-host/dist/agent-definitions/builtin-agents.js';
import type {PersonalAccountLease} from '../apps/local-host/dist/personal-auth.js';
import type {PluginRealtimeRooms} from '../apps/local-host/dist/plugin-stage-data-http.js';

function memberStatus(teamId:string,readOnly=false,createProject=false) {
  return {teamId,role:'MEMBER',active:!readOnly,syncEnabled:!readOnly,readOnly,seatAssigned:true,usedBytes:0,limitBytes:1000,
    membershipId:'m-alice',workbenchEpoch: 0, projectEpoch:'1'.repeat(64),projectTemplate:{revision:0,plugins:[]},projectAccess:[],
    abilities:{invokeAI:false,manageAI:false,createProject,deleteProject:false,restoreProject:false,purgeProject:false,manageProjectPlugins:false}};
}

test('a team member with no project grants can open their private partition but not other project URLs', async t => {
  const f = await accountRefreshFixture(t, (_home,options) => createSingleHomeTestCore(options));
  const previousOrigin = process.env.MOLIS_WORK_SYNC_ORIGIN;
  const origin = 'https://sync.example.test', teamId = 'private-partition';
  process.env.MOLIS_WORK_SYNC_ORIGIN = origin;
  const fixtureFetch = fetch;
  t.mock.method(globalThis,'fetch',(async(input,init) => {
    const url = new URL(String(input));
    if (url.origin !== origin) return fixtureFetch(input,init);
    assert.equal(url.pathname,'/v1/team/status');
    return Response.json(memberStatus(teamId));
  }) as typeof fetch);
  try {
    await f.login('alice');
    const prepared = await f.prepare('switch');
    const selected = await f.request('/api/personal/space?kind=team&teamId='+teamId+prepared,'POST');
    assert.equal(selected.status,200);
    const personal = personalStorageSpace(f.authOrigin,'work','alice'), team = teamStorageSpace(f.authOrigin,'work',teamId);
    const directory = join(f.home,'teams',personal.spaceId,team.spaceId);
    const proof = {'x-molis-work-control-token':readFileSync(join(directory,'config','web-control-token'),'utf8').trim()};
    const navigate = async (path:string) => {
      const req = get(f.origin+path,{headers:{cookie:f.cookie,'sec-fetch-mode':'navigate','sec-fetch-dest':'document','sec-fetch-site':'same-origin'}});
      const [response] = await once(req,'response') as [IncomingMessage];
      response.resume();
      await once(response,'end');
      return response;
    };
    const ownPage = await navigate('/projects/personal/');
    assert.equal(ownPage.statusCode,200);
    assert.match(ownPage.headers['content-type'] ?? '',/^text\/html/);
    const personalApi = await f.request('/projects/personal/api/contextual/places','GET',proof);
    assert.equal(personalApi.status,200);
    assert.ok(Array.isArray((await personalApi.json()).places));
    const absent = await navigate('/projects/personal-other/');
    assert.equal(absent.statusCode,303);
    assert.equal(absent.headers.location,'/#page-not-found');
    const absentApi = await f.request('/projects/personal-other/api/contextual/places','GET',proof);
    assert.equal(absentApi.status,404);
    assert.equal((await absentApi.json()).code,'actions.missing');
    assert.equal((await navigate('/projects/personal%2Fother/')).statusCode,303);
    assert.equal((await navigate('/projects/%ZZ/')).statusCode,303);
  } finally {
    if (previousOrigin===undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN=previousOrigin;
    await f.close();
  }
});

test('T6/T7 the team Home enforces live Billing state and retires scoped sessions and Agent stores before regrant', async t => {
  const scopedLeases = new Map<string, PersonalAccountLease>();
  const f = await accountRefreshFixture(t, (home, options) => {
    if (options.cloudImLease) scopedLeases.set(home, options.cloudImLease);
    return createSingleHomeTestCore(options);
  });
  const previousOrigin = process.env.MOLIS_WORK_SYNC_ORIGIN;
  const origin = 'https://sync.example.test', teamId = 'team-home-retirement';
  process.env.MOLIS_WORK_SYNC_ORIGIN = origin;
  const projectAccess: import('@molis-ai/molis-work-contracts/platform/storage').TeamProjectAccess[] = [];
  let mode: 'unconfirmed' | 'active' | 'read-only' | 'revoked' = 'unconfirmed';
  const fixtureFetch = fetch;
  t.mock.method(globalThis, 'fetch', (async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== origin) return fixtureFetch(input, init);
    assert.equal(url.pathname, '/v1/team/status');
    assert.equal(new Headers(init?.headers).get('x-molis-team-id'), teamId);
    if (mode==='unconfirmed') return Response.json({error:'TEAM_SEAT_UNCONFIRMED'}, {status:503});
    if (mode==='revoked') return Response.json({error:'TEAM_SEAT_REVOKED'}, {status:403});
    const readOnly = mode==='read-only';
    return Response.json({...memberStatus(teamId,readOnly,true),projectAccess});
  }) as typeof fetch);
  try {
    await f.login('alice');
    const personal = personalStorageSpace(f.authOrigin,'work','alice'), team = teamStorageSpace(f.authOrigin,'work',teamId);
    const directory = join(f.home,'teams',personal.spaceId,team.spaceId);
    const teamSelection = async () => {
      const preparation = await f.prepare('switch');
      return f.request('/api/personal/space?kind=team&teamId='+teamId+preparation,'POST');
    };
    assert.equal((await teamSelection()).status,503);
    assert.equal(existsSync(directory),false,'an unconfirmed seat does not open a local team Home');
    mode='active';
    const selected = await teamSelection();
    assert.equal(selected.status,200,await selected.clone().text());
    assert.deepEqual(readStorageSpace(directory),team);
    const token = () => readFileSync(join(directory,'config','web-control-token'),'utf8').trim();
    const proof = () => ({'x-molis-work-control-token':token()});
    const oldProof = proof(), oldLease = scopedLeases.get(directory)!;
    const status = (headers = proof()) => f.request('/api/personal/status?page=account-refresh-page','GET',headers);
    assert.equal((await (await status()).json()).teamSpace,true);
    const definitions = agentDefinitionsFor(directory,builtinRegistrations);
    const declarations = agentDeclarationsFor(directory);
    assert.ok(definitions.prompts.views().length);
    assert.deepEqual(declarations.all(),[]);

    const created = await f.request('/api/settings/projects','POST',proof(),{display_name:'Writable team project'});
    assert.equal(created.status,201,await created.clone().text());
    const {project} = await created.json();
    // The server has accepted the new project. Renewal restores the creator's manager grant.
    projectAccess.push({projectId:project.project_id,role:'manager',explicitRole:'manager',responsible:1,deleted:0,epoch:0,revision:1});
    const projectDirectories = () => readdirSync(join(directory,'projects'), {withFileTypes:true})
      .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
    const before = projectDirectories();

    mode='read-only';
    // No intervening status request: the current Home still has its previous writable observation.
    const readOnly = await f.request('/api/settings/projects','POST',proof(),{display_name:'Forbidden during read-only',user_confirmed:true});
    assert.equal(readOnly.status,409);
    assert.equal((await readOnly.json()).code,'TEAM_SYNC_READ_ONLY');
    const renamePath = `/api/settings/projects/${encodeURIComponent(project.project_id)}/rename`;
    const rename = await f.request(renamePath,'POST',proof(),{display_name:'Forbidden rename'});
    assert.equal(rename.status,409);
    assert.equal((await rename.json()).code,'TEAM_SYNC_READ_ONLY');
    const listed = await f.request('/api/settings/projects','GET',proof());
    assert.equal(listed.status,200);
    assert.deepEqual((await listed.json()).projects.map((item: {display_name:string}) => item.display_name), ['Writable team project']);
    assert.deepEqual(projectDirectories(),before,'a refused creation never stages or promotes project files');

    assert.equal((await status()).status,200,'record the expired entitlement in the periodic surface state');
    mode='active';
    const writable = await f.request(renamePath,'POST',proof(),{display_name:'Writable after renewal'});
    assert.equal(writable.status,200,await writable.clone().text());
    assert.equal((await writable.json()).project.display_name,'Writable after renewal');
    const renewedCreate = await f.request('/api/settings/projects','POST',proof(),{display_name:'Created after renewal'});
    assert.equal(renewedCreate.status,201,await renewedCreate.clone().text());

    mode='revoked';
    assert.equal((await (await status()).json()).teamSpace,false);
    assert.ok(oldLease.signal.aborted,'the old scoped session is retired even though Auth is still signed in');
    assert.throws(oldLease.assertCurrent, {code:'space.changed'});
    assert.equal(openedAgentDefinitions(directory),undefined);
    assert.throws(()=>definitions.prompts.views(),/not open/u);
    assert.throws(()=>declarations.all(),/not open/u);
    assert.equal(existsSync(directory),false,"revocation removes the retired replica before regrant");
    assert.equal((await f.request('/api/settings/projects','GET',oldProof)).status,409);

    mode='active';
    projectAccess.length=0;
    assert.equal((await teamSelection()).status,200);
    const newProof = proof();
    assert.notDeepEqual(newProof,oldProof,'regrant uses a new scope credential');
    assert.equal((await f.request('/api/settings/projects','GET',oldProof)).status,409);
    assert.equal((await f.request('/api/settings/projects','GET',newProof)).status,200);
    const reopened = agentDefinitionsFor(directory,builtinRegistrations);
    assert.notEqual(reopened,definitions);
    assert.ok(reopened.prompts.views().length);
    assert.notEqual(agentDeclarationsFor(directory),declarations);

    assert.equal((await status(newProof)).status,200);
    const start = await f.request('/api/personal/prepare?action=start&page=account-refresh-page&intent=logout','POST',newProof);
    assert.equal(start.status,200);
    const {id} = await start.json();
    const ack = await f.request('/api/personal/prepare?action=ack&page=account-refresh-page&id='+id,'POST',newProof);
    assert.equal((await ack.json()).ready,true);
    const logout = await f.request('/api/personal/logout?page=account-refresh-page&preparation='+id,'POST',newProof);
    assert.equal(logout.status,200);
    const result = await logout.json();
    assert.equal(result.signedOut,true);
    assert.equal(result.remoteRevoked,true);
    assert.ok(scopedLeases.get(directory)?.signal.aborted);
    assert.equal(openedAgentDefinitions(directory),undefined);
    assert.equal((await f.status()).identity,null);
  } finally {
    if(previousOrigin===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN=previousOrigin;
    await f.close();
  }
});

test('T7 a revoked room immediately verifies current authority even during an older team status read', {timeout:10000}, async t => {
  const upstream = new WebSocketServer({host:'127.0.0.1',port:0});
  await once(upstream,'listening');
  const address=upstream.address();
  assert.ok(address&&typeof address==='object');
  const origin='http://127.0.0.1:'+address.port, teamId='team-room-revocation';
  const previousOrigin=process.env.MOLIS_WORK_SYNC_ORIGIN, previousLocal=process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_ORIGIN=origin;
  process.env.MOLIS_WORK_SYNC_LOCAL='1';
  let room:PluginRealtimeRooms|undefined, owner:PersonalAccountLease|undefined;
  const f=await accountRefreshFixture(t,(home,options)=>{
    if(options.teamRealtime){room=options.teamRealtime;owner=options.cloudImLease;}
    return accountProbeCore(home);
  });
  const fixtureFetch=fetch;
  const active=memberStatus(teamId);
  const started=Promise.withResolvers<void>(), stale=Promise.withResolvers<Response>();
  let next:'active'|'previous read'|'revoked'='active', rechecked=0;
  t.mock.method(globalThis,'fetch',(async(input,init)=>{
    const url=new URL(String(input));
    if(url.origin!==origin)return fixtureFetch(input,init);
    assert.equal(url.pathname,'/v1/team/status');
    assert.equal(new Headers(init?.headers).get('x-molis-team-id'),teamId);
    if(next==='previous read'){started.resolve();return stale.promise;}
    if(next==='revoked'){rechecked++;return Response.json({error:'TEAM_MEMBERSHIP_REVOKED'},{status:403});}
    return Response.json(active);
  }) as typeof fetch);
  try {
    await f.login('alice');
    const prepare=await f.prepare('switch');
    const selected=await f.request('/api/personal/space?kind=team&teamId='+teamId+prepare,'POST');
    assert.equal(selected.status,200,await selected.clone().text());
    assert.ok(room&&owner);
    const personal=personalStorageSpace(f.authOrigin,'work','alice'), team=teamStorageSpace(f.authOrigin,'work',teamId);
    const directory=join(f.home,'teams',personal.spaceId,team.spaceId);
    const proof={'x-molis-work-control-token':readFileSync(join(directory,'config','web-control-token'),'utf8').trim()};
    const opened=once(upstream,'connection',{signal:AbortSignal.timeout(3000)});
    const response=new ServerResponse(new IncomingMessage(new Socket()));
    const serving=room.open({origin_page:'page',project_id:'project',plugin_id:'plugin',signal:owner.signal,
      assertCurrent:owner.assertCurrent,beforeEffect:async()=>owner!.assertCurrent()},'stream','doc',0,response);
    const [socket]=await opened;
    next='previous read';
    const pending=f.request('/api/personal/status?page=account-refresh-page','GET',proof);
    await started.promise;
    next='revoked';
    const retired=once(owner.signal,'abort',{signal:AbortSignal.timeout(3000)});
    socket.send('{"type":"error","code":"TEAM_MEMBERSHIP_REVOKED"}');
    socket.close(4403);
    await serving;
    assert.equal(rechecked,0,'the older in-flight authority read is still pending');
    stale.resolve(Response.json(active));
    await pending;
    await retired;
    assert.equal(rechecked,1,'the room triggered one fresh current-status request');
    for(let retries=0;existsSync(directory)&&retries<50;retries++)await delay(20);
    assert.equal(existsSync(directory),false,'the existing team revocation chain removed the replica');
    assert.equal((await(await f.request('/api/personal/status')).json()).identity?.userId,'alice');
  } finally {
    stale.resolve(Response.json(active));
    for(const socket of upstream.clients)socket.terminate();
    upstream.close();
    await f.close();
    if(previousOrigin===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previousOrigin;
    if(previousLocal===undefined)delete process.env.MOLIS_WORK_SYNC_LOCAL;else process.env.MOLIS_WORK_SYNC_LOCAL=previousLocal;
  }
});

// Audit 2026-12-21, F2: Node takes its own `error` listener off a socket it hands over for an upgrade. While the listener waits for the account,
// a page that reloads or closes resets the connection, and a reset nobody listens for ends the whole Host process.
test('F2 an upgrade reset while the account space is changing ends only that connection', {timeout:20000}, async t => {
  const origin='https://sync.example.test', teamId='team-upgrade-wait', previousOrigin=process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN=origin;
  const closing=Promise.withResolvers<void>(), released=Promise.withResolvers<void>();
  let opened=0, handedOver=0;
  const f=await accountRefreshFixture(t,home=>{
    const core=accountProbeCore(home);
    core.handleUpgrade=(_request,socket)=>{handedOver++;socket.destroy();return true;};
    if(++opened===1)core.close=async()=>{closing.resolve();await released.promise;};
    return core;
  });
  const fixtureFetch=fetch;
  t.mock.method(globalThis,'fetch',(async(input,init)=>new URL(String(input)).origin===origin
    ? Response.json(memberStatus(teamId))
    : fixtureFetch(input,init)) as typeof fetch);
  const address=f.server.address();
  assert.ok(address&&typeof address==='object');
  const upgrade=()=>{
    const socket=connect(address.port,'127.0.0.1');
    socket.on('error',()=>{});
    socket.write('GET /pty HTTP/1.1\r\nHost: 127.0.0.1:'+address.port+'\r\nOrigin: '+f.origin+'\r\nCookie: '+f.cookie
      +'\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    return socket;
  };
  try {
    await f.login('alice');
    const preparation=await f.prepare('switch');
    const switching=f.request('/api/personal/space?kind=team&teamId='+teamId+preparation,'POST');
    await closing.promise;
    const arrived=once(f.server,'upgrade');
    const client=upgrade();
    const [,waiting]=await arrived as [IncomingMessage,Socket];
    const ended=new Promise<void>(resolve=>waiting.once('close',()=>resolve()));
    client.resetAndDestroy();
    await ended;
    released.resolve();
    assert.equal((await switching).status,200);
    assert.equal(handedOver,0,'a connection that is gone is not handed to the space');
    const next=upgrade();
    await once(next,'close');
    assert.equal(handedOver,1,'the Host still takes the next upgrade to the space that opened');
  } finally {
    released.resolve();
    await f.close();
    if(previousOrigin===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previousOrigin;
  }
});

test('ASR-01/02/03/08 account handoff keeps the public listener and waits for every old resource',async t=>{
 let release!:()=>void,closed!:()=>void;const disposed=new Promise<void>(resolve=>{release=resolve;});const oldClosed=new Promise<void>(resolve=>{closed=resolve;});
 const opened:string[]=[];
 const f=await accountRefreshFixture(t,home=>{
  const name=basename(home);opened.push(name);const core=accountProbeCore(home);
  if(opened.length===1)core.close=async()=>{closed();await disposed;};return core;
 });
 try{
  assert.deepEqual(opened,[],'no business core opens before navigation');assert.match(await(await f.request('/?accountEntry=1')).text(),/data-account-entry/);
  const alice=personalStorageSpace(f.authOrigin,'work','alice').spaceId,bob=personalStorageSpace(f.authOrigin,'work','bob').spaceId;
  const firstA=await f.login('alice');const firstToken=f.control;assert.equal(firstA.ready,true);assert.deepEqual(opened,[alice]);
  const listener=f.server.address(),oldCookie=f.cookie;
  const state=await f.begin('bob'),pending=f.complete(state);await oldClosed;
  assert.deepEqual(opened,[alice],'B cannot open while A resources are releasing');
  const old=await fetch(f.origin+'/api/personal/status',{headers:{Cookie:oldCookie}});assert.equal((await old.json()).identity,null);
  // WUA-29: old-page auto-entry cannot overwrite B while A's resources are still retiring.
  const premature=await fetch(f.origin+'/api/personal/login',{method:'POST',headers:{Origin:f.origin,'content-type':'application/json','x-molis-work-control-token':f.rootToken,'x-molis-work-idempotency-key':'handoff-auto-entry'},body:'{}'});
  assert.equal(premature.status,409,'installation login remains reserved through Home readiness');
  // P1-2 / WUA-29: an entry rendered during handoff can send its automatic POST after completion.
  const entry=await fetch(f.origin+'/',{headers:{Cookie:oldCookie,'sec-fetch-site':'same-origin','sec-fetch-dest':'document'}});
  const entryCookie=entry.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const entryProof=(await entry.text()).match(/name="molis-work-page-session" content="([^"]+)"/)?.[1];assert.ok(entryProof);
  release();assert.equal((await pending).status,200);assert.equal((await f.status()).ready,true);assert.deepEqual(opened,[alice,bob]);
  const late=await fetch(f.origin+'/api/personal/login',{method:'POST',headers:{Cookie:oldCookie+'; '+entryCookie,Origin:f.origin,'sec-fetch-site':'same-origin','content-type':'application/json','x-molis-work-page-session':entryProof,'x-molis-work-idempotency-key':'late-entry-after-login'},body:'{}'});
  assert.equal(late.status,403,'a pre-completion entry cannot create a login after the successor is installed');
  assert.equal(late.headers.get('set-cookie'),null,'late entry never overwrites the successful account cookie');
  assert.equal((await f.status()).loginPending,false,'the successor is not blocked by a hidden login');
  const fresh=await fetch(f.origin+'/',{headers:{Cookie:oldCookie+'; '+entryCookie,'sec-fetch-site':'same-origin','sec-fetch-dest':'document'}});
  const freshCookie=fresh.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const freshProof=(await fresh.text()).match(/name="molis-work-page-session" content="([^"]+)"/)?.[1];assert.ok(freshProof);assert.notEqual(freshProof,entryProof);
  const start=await fetch(f.origin+'/api/personal/login',{method:'POST',headers:{Cookie:oldCookie+'; '+freshCookie,Origin:f.origin,'sec-fetch-site':'same-origin','content-type':'application/json','x-molis-work-page-session':freshProof,'x-molis-work-idempotency-key':'fresh-entry-after-login'},body:'{}'});
  assert.equal(start.status,200,'a refreshed stale-cookie entry still permits explicit reauthentication');
  const {loginAttempt}=await start.json(),pendingCookie=start.headers.get('set-cookie')!.split(';')[0];
  const cancel=await fetch(f.origin+'/api/personal/login-cancel?attempt='+loginAttempt,{method:'POST',headers:{Cookie:pendingCookie+'; '+freshCookie,Origin:f.origin,'sec-fetch-site':'same-origin','content-type':'application/json','x-molis-work-page-session':freshProof,'x-molis-work-idempotency-key':'fresh-entry-cancel'},body:'{}'});assert.equal(cancel.status,200);


  assert.deepEqual(f.server.address(),listener,'public listener is not restarted');
  const nextA=await f.login('alice');assert.equal(nextA.ready,true);assert.deepEqual(opened,[alice,bob,alice]);
  assert.notEqual(nextA.viewScope,firstA.viewScope,'ASR-03 old A control credentials cannot revive');
  const currentToken=readFileSync(join(f.home,'spaces',alice,'config','web-control-token'),'utf8').trim();assert.equal(currentToken,f.control);
  const oldRead=await fetch(f.origin+'/api/probe',{headers:{Cookie:f.cookie,'x-molis-work-control-token':firstToken}});assert.equal(oldRead.status,409);
  const gateway=(credential:string)=>fetch(f.origin+'/api/internal/action-service',{method:'POST',headers:{Origin:f.origin,'content-type':'application/json','x-molis-work-home-id':createHash('sha256').update(join(f.home,'spaces',alice)).digest('hex'),'x-molis-work-control-token':credential},body:'{}'});
  assert.equal((await gateway(firstToken)).status,403,'old gateway connection credentials are refused after A returns');
  assert.equal((await gateway(currentToken)).status,200,'an explicit new connection can read the current credential');
  assert.equal((await(await fetch(f.origin+'/api/personal/status',{headers:{Cookie:oldCookie}})).json()).identity,null,'old A cannot revive when A logs in again');
  assert.equal((await f.logout()).status,200);assert.equal((await f.status()).identity,null);
  const cores=opened.length;
  assert.equal((await f.request('/probe')).status,200,'logged out navigation receives the login shell');
  assert.match(await(await f.request('/probe')).text(),/data-account-entry/);
  assert.match(await(await fetch(f.origin+'/probe')).text(),/data-account-entry/);
  for(const headers of [{'x-molis-work-control-token':f.rootToken},{Cookie:oldCookie,'x-molis-work-control-token':currentToken}] as Record<string,string>[])
   assert.equal((await fetch(f.origin+'/api/probe',{headers})).status,401,'nobody signed in: no credential reaches a space');
  assert.equal(opened.length,cores,'nor opens one');
 }finally{release();await f.close();}
});

test('ASR-05/08 failed old-owner disposal keeps both old authorization and new business closed until explicit retry',async t=>{
 const opened:string[]=[];let closes=0;
 const f=await accountRefreshFixture(t,home=>{
  opened.push(basename(home));const core=accountProbeCore(home);
  if(opened.length===1)core.close=async()=>{if(++closes===1)throw new Error('synthetic disposal failure');};
  return core;
 });
 try{
  await f.login('alice');const oldCookie=f.cookie,state=await f.begin('bob');assert.equal((await f.complete(state)).status,503);
  assert.equal(opened.length,1);const failed=await f.status();assert.equal(failed.ready,false);assert.ok(failed.error);
  assert.equal((await(await fetch(f.origin+'/api/personal/status',{headers:{Cookie:oldCookie}})).json()).identity,null);
  assert.equal((await f.request('/api/personal/space?kind=personal','POST')).status,200);assert.equal((await f.status()).ready,true);assert.equal(opened.length,2);
 }finally{await f.close();}
});

test('ASR-02 a new browser can prove current A, cannot replace A with B, and cannot interrupt an active account operation',async t=>{
 const opened:string[]=[];const f=await accountRefreshFixture(t,home=>{opened.push(basename(home));return accountProbeCore(home);});
 let cookie='',seq=0,browserNonce='';
 const browser=async(path:string,post=false,body:unknown={},extra:Record<string,string>={})=>{
  const response=await fetch(f.origin+path,{method:post?'POST':'GET',redirect:'manual',headers:{Cookie:cookie,Origin:f.origin,'content-type':'application/json','x-molis-work-control-token':f.rootToken,'x-molis-work-idempotency-key':'new-browser-'+(++seq),...extra},...(post?{body:JSON.stringify(body)}:{})});
  if(response.status===200&&path==='/api/personal/login')browserNonce=new URL((await response.clone().json()).loginUrl).searchParams.get('accountLogin')!;
  const set=response.headers.get('set-cookie');if(set?.startsWith('molis-work-session='))cookie=set.split(';')[0]!;return response;
 };
 const completeBrowser=async(email:string)=>{
   const headers={'x-molis-account-login':browserNonce};
   const created=await browser('/api/account/auth/transactions',true,{purpose:'LOGIN',method:'EMAIL_PASSWORD'},headers);
   if(created.status!==200)return created;const {data:t}=await created.json();
   const path='/api/account/auth/transactions/'+t.handle+'/submit';
   const verified=await browser(path,true,{step:'PASSWORD_LOGIN',email,password:'synthetic-fixture-password'},headers);
   if(verified.status!==200)return verified;
   return browser(path,true,{step:'COMPLETE'},headers);
 };
 try{
  const a=await f.login('alice'),originalCookie=f.cookie;
  f.setAuthUser('bob');assert.equal((await browser('/api/personal/login',true)).status,200);
  const unproved=await(await browser('/api/personal/status')).json();assert.equal(unproved.identity,null,'a pending browser login has no account authority');assert.equal(unproved.viewToken,undefined,'the pending browser must never receive any Host control credential');assert.notEqual(unproved.viewScope,a.viewScope);
  assert.equal((await browser('/api/personal/logout',true)).status,401,'an unproved browser cannot sign out installation A');
  assert.equal((await f.status()).identity.userId,'alice','refusing the pending browser logout preserves A');
  assert.equal((await completeBrowser('bob@example.test')).status,403,'B cannot replace installed A through an unauthenticated browser');
  assert.equal((await f.status()).identity.userId,'alice');assert.equal((await f.status()).accountGeneration,a.accountGeneration);assert.equal(opened.length,1);
  cookie='';f.setAuthUser('alice');assert.equal((await browser('/api/personal/login',true)).status,200);
  assert.equal((await completeBrowser('alice@example.test')).status,200);
  assert.equal((await(await browser('/api/personal/status')).json()).identity.userId,'alice');
  assert.equal((await f.status()).accountGeneration,a.accountGeneration);assert.equal(f.cookie,originalCookie,'proving A does not rotate an existing page credential');
  const pending=await f.begin('bob');cookie='';assert.equal((await browser('/api/personal/login',true)).status,409,'a new browser cannot replace a prepared login transaction');
  assert.equal((await f.complete(pending)).status,200);assert.equal((await f.status()).identity.userId,'bob');
 }finally{await f.close();}
});


test('ASR-06 active account dispatch retains the synchronous core request-guard fast path',async t=>{
 const order:string[]=[];
 const f=await accountRefreshFixture(t,home=>{const core=accountProbeCore(home),answer=core.handleRequest;core.handleRequest=(request,response)=>{if(request.url==='/probe')order.push('core');answer(request,response);};return core;});
 f.server.on('request',request=>{if(request.url==='/probe')order.push('outer-return');});
 try{
  await f.login('alice');await f.request('/probe');assert.deepEqual(order,['core','outer-return'],'no await precedes cached core body guards');
  await f.logout();order.length=0;assert.match(await(await f.request('/probe')).text(),/data-account-entry/);assert.deepEqual(order,['outer-return'],'revoked account never reaches old core');
 }finally{await f.close();}
});

for(const phase of ['token','identity'] as const)for(const action of ['cancel','leave'] as const)test(`ASR-04/05 ${action} while replacement ${phase} waits keeps A and rejects the late B result`,async t=>{
 const opened:string[]=[];const f=await accountRefreshFixture(t,home=>{opened.push(basename(home));return accountProbeCore(home);});
 let release!:()=>void,reached!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;}),waiting=new Promise<void>(resolve=>{reached=resolve;});
 try{
  const before=await f.login('alice');
  f.authWaits[phase]=async user=>{if(user==='bob'){reached();await gate;}};
  const state=await f.begin('bob'),pending=f.complete(state);await waiting;
  const waitingStatus=await f.status();assert.equal(waitingStatus.loginPending,true,"exchange remains pending after the one-use callback state is consumed");
  const preparation=waitingStatus.preparation;assert.ok(preparation);
  const stopped=await f.request('/api/personal/prepare?action='+action+'&page=account-refresh-page&id='+preparation.id,'POST');assert.equal(stopped.status,200);assert.equal((await (await f.request('/api/personal/status')).json()).loginPending,false,'cancel invalidates the original in-flight attempt before its response arrives');
  release();assert.equal((await pending).status,499,'a late authorization cannot commit after the page barrier is cancelled');
  // Observe the installation without re-registering the document that just left.
  const observed=await f.request('/api/personal/status');assert.equal(observed.status,200);
  const after=await observed.json();assert.equal(after.identity.userId,'alice');assert.equal(after.accountGeneration,before.accountGeneration);assert.equal(after.ready,true);assert.equal(after.preparation,null);assert.equal(after.loginPending,false);assert.equal(opened.length,1);
 }finally{release();await f.close();}
});


test('ASR-04 losing a page event stream retains its draft participant until explicit page departure',async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore),controller=new AbortController();let ended!:()=>void;
 const closed=new Promise<void>(resolve=>{ended=resolve;});
 f.server.on('request',(request,response)=>{if(request.url?.startsWith('/api/personal/events?page=other-page&'))response.once('close',ended);});
 try{
  await f.login('alice');const {pageBinding}=await (await f.request('/api/personal/status?page=other-page')).json();
  const stream=await fetch(f.origin+'/api/personal/events?page=other-page&binding='+encodeURIComponent(pageBinding),{signal:controller.signal,headers:{Cookie:f.cookie,Origin:f.origin,'x-molis-work-control-token':f.control}});assert.equal(stream.status,200);
  const reader=stream.body!.getReader();await reader.read();const readerClosed=reader.closed.catch(()=>{});controller.abort();await readerClosed;await closed;
  const start=await f.request('/api/personal/prepare?action=start&page=account-refresh-page&intent=switch','POST');assert.equal(start.status,200);const {id}=await start.json();
  const ack=await f.request('/api/personal/prepare?action=ack&page=account-refresh-page&id='+id,'POST');assert.equal(ack.status,200);assert.equal((await ack.json()).ready,false,'a disconnected live page still owes its own saved-draft acknowledgement');
  const refused=await f.request('/api/personal/switch?page=account-refresh-page&preparation='+id,'POST');assert.ok(refused.status>=400);assert.equal((await f.status()).identity.userId,'alice');
 }finally{controller.abort();await f.close();}
});


test('ASR-05 cancelling the original popup attempt is owner-bound, idempotent and allows a fresh login',async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);
 try{
  const start=await f.request('/api/personal/login','POST');assert.equal(start.status,200);const {loginAttempt}=await start.json(),oldState=f.loginState,oldCookie=f.cookie;
  assert.equal((await f.status()).loginPending,true);
  const stolen=await fetch(f.origin+'/api/personal/login-cancel?attempt='+loginAttempt,{method:'POST',headers:{Origin:f.origin,'x-molis-work-control-token':f.rootToken,'x-molis-work-idempotency-key':'unowned-popup-cancel'},body:'{}'});assert.equal(stolen.status,401);
  assert.equal((await f.request('/api/personal/login-cancel?attempt=wrong','POST')).status,409);assert.equal((await f.status()).loginPending,true);
  const cancelled=await f.request('/api/personal/login-cancel?attempt='+loginAttempt,'POST');assert.equal(cancelled.status,200);assert.equal((await f.status()).loginPending,false);
  assert.equal((await f.request('/api/personal/login-cancel?attempt='+loginAttempt,'POST')).status,200,'repeating this page cancellation is harmless');
  assert.equal((await f.complete(oldState)).status,403,'the cancelled callback cannot sign in late');
  const next=await f.request('/api/personal/login','POST');assert.equal(next.status,200);const nextState=f.loginState;
  assert.equal((await fetch(f.origin+'/api/personal/login-cancel?attempt='+loginAttempt,{method:'POST',headers:{Cookie:oldCookie,Origin:f.origin,'x-molis-work-control-token':f.rootToken,'x-molis-work-idempotency-key':'old-popup-cancel-new'},body:'{}'})).status,409);
  assert.equal((await f.complete(nextState)).status,200);assert.equal((await f.status()).identity.userId,'alice');
 }finally{await f.close();}
});

test('ASR-05 an expired unconsumed popup attempt does not permanently block the next login',async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);let now=Date.now();t.mock.method(Date,'now',()=>now);
 try{
  const first=await f.request('/api/personal/login','POST');assert.equal(first.status,200);const oldState=f.loginState;
  now+=11*60*1000;
  const second=await f.request('/api/personal/login','POST');assert.equal(second.status,200,'the original Auth owner expires the consumed waiting slot');const state=f.loginState;assert.notEqual(state,oldState);
  assert.equal((await f.complete(oldState)).status,403);assert.equal((await f.complete(state)).status,200);assert.equal((await f.status()).identity.userId,'alice');
 }finally{await f.close();}
});


test('ASR-05 cancelling the first token exchange permits a new login before the old exchange settles',async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);let release!:()=>void,reached!:()=>void,calls=0;
 const gate=new Promise<void>(resolve=>{release=resolve;}),waiting=new Promise<void>(resolve=>{reached=resolve;});
 f.authWaits.token=async()=>{if(++calls===1){reached();await gate;}};
 try{
  const first=await f.request('/api/personal/login','POST');assert.equal(first.status,200);const {loginAttempt}=await first.json(),old=f.complete(f.loginState);await waiting;
  assert.equal((await f.status()).loginPending,true);
  assert.equal((await f.request('/api/personal/login-cancel?attempt='+loginAttempt,'POST')).status,200);
  assert.equal((await f.status()).loginPending,false);
  const next=await f.request('/api/personal/login','POST');assert.equal(next.status,200,'the consumed old callback cannot hold the login slot after cancellation');const state=f.loginState;
  release();assert.equal((await old).status,499,'the old late exchange cannot authenticate or cancel the new attempt');
  assert.equal((await f.status()).loginPending,true,'old failure cleanup must not cancel the replacement pending owner');
  assert.equal((await f.complete(state)).status,200);assert.equal((await f.status()).identity.userId,'alice');
 }finally{release();await f.close();}
});


test('WUA-35 event reconnect refuses missing, forged and departed page bindings without registering a new participant', async t => {
 const f=await accountRefreshFixture(t,accountProbeCore);
 try {
  await f.login('alice');
  for (const Cookie of ['', 'molis-work-session=expired']) {
   const refused=await f.request('/api/personal/events?page=old&binding=old','GET',{Cookie});
   assert.equal(refused.status,200);assert.match(await refused.text(), /"type":"revoked"/u,'expired or absent cookies must stop reconnecting instead of looping on 401');
  }
  const {pageBinding}=await (await f.request('/api/personal/status?page=departing')).json();
  await f.request('/api/personal/prepare?action=leave&page=departing','POST');
  for(const suffix of ['page=unknown','page=account-refresh-page&binding=forged','page=departing&binding='+pageBinding]){
   const response=await f.request('/api/personal/events?'+suffix);
   assert.equal(response.status,200);
   assert.match(await response.text(), /"type":"revoked"/u);
  }
  assert.equal((await f.logout()).status,200,'refused connections do not create phantom participants');
 } finally { await f.close(); }
});


test('unified-account v2 regression 10: installation page survives old Home revocation but its proof never authorizes business or another login',async t=>{
 const f=await accountRefreshFixture(t,home=>accountProbeCore(home));
 try{
  await f.login('alice');const nonce=await f.begin('bob');
  const page=await fetch(f.origin+'/?accountLogin='+nonce,{headers:{Cookie:f.cookie}});
  assert.equal(page.status,200);const html=await page.text();assert.ok(!html.includes(f.rootToken));
  const proof=/<meta name="molis-work-page-session" content="([^"]+)"/.exec(html)?.[1];assert.ok(proof);
  let cookie=[f.cookie,...page.headers.getSetCookie().map(value=>value.split(';')[0])].join('; ');
  const request=(path:string,body?:unknown,headers:Record<string,string>={})=>fetch(f.origin+path,{
   method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:f.origin,'content-type':'application/json',
    'x-molis-work-page-session':proof,'x-molis-account-login':nonce,'x-molis-work-idempotency-key':crypto.randomUUID(),...headers},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  const input={purpose:'LOGIN',method:'EMAIL_PASSWORD'};
  for(const headers of [{'x-molis-account-login':'another-attempt'},{Cookie:f.cookie}] as Record<string,string>[]){
   assert.equal((await request('/api/account/auth/transactions',input,headers)).status,403);
  }
  assert.equal((await request('/api/spaces')).status,409,'business stays frozen during account preparation');
  const created=await request('/api/account/auth/transactions',input);assert.equal(created.status,200);
  const {data:transaction}=await created.json(),path='/api/account/auth/transactions/'+transaction.handle+'/submit';
  assert.equal((await request(path,{step:'PASSWORD_LOGIN',email:'bob@example.test',password:'synthetic-fixture-password'})).status,200);
  const completed=await request(path,{step:'COMPLETE'});assert.equal(completed.status,200,await completed.clone().text());
  assert.equal((await completed.json()).data.account.user.userId,'bob','retiring A must not abort the successful response');
  const nextCookie=completed.headers.getSetCookie().find(value=>value.startsWith('molis-work-session='));assert.ok(nextCookie);
  cookie=[nextCookie.split(';')[0],...page.headers.getSetCookie().map(value=>value.split(';')[0])].join('; ');
  assert.equal((await request('/api/spaces')).status,403,'the same login proof cannot acquire the new business Home');
  assert.equal((await request('/api/account/auth/transactions',input)).status,403,'a completed login nonce must not start another login or bypass preparation');
  assert.equal((await request('/api/account/activity',{eventId:crypto.randomUUID(),kind:'OPEN'})).status,403,'a completed login window is not an account-write entry');
  assert.equal((await (await request('/api/account/session')).json()).data.user.userId,'bob','completed login reads still report the adopted account');
 }finally{await f.close();}
});

test('WUA-30 pending account navigation returns recoverable HTML, while business APIs remain refused',async t=>{
 const f=await accountRefreshFixture(t,home=>accountProbeCore(home));
 try{
  await f.login('alice');const prepared=await f.prepare('logout'),id=new URLSearchParams(prepared).get('preparation');assert.ok(id);
  const page=await f.request('/');assert.equal(page.status,409);assert.match(page.headers.get('content-type')??'',/text\/html/);assert.equal(page.headers.get('refresh'),'1');assert.match(await page.text(),/data-account-entry/);
  const api=await f.request('/api/probe');assert.equal(api.status,409);assert.match(api.headers.get('content-type')??'',/application\/json/);
  assert.equal((await f.request('/api/personal/prepare?action=cancel&page=account-refresh-page&id='+id,'POST')).status,200);
  const resumed=await f.request('/');assert.equal(resumed.status,200,await resumed.text());
  const before=f.control;await f.login('alice');assert.notEqual(f.control,before,'same-user replacement retires the old business lease');assert.equal((await f.status()).preparation,null);assert.equal((await f.request('/')).status,200);
 }finally{await f.close();}
});

// C-01 S-account-refresh: the space server reads a control token in three places of its own (the internal gateway to an open personal
// Home, the token that guards an account path, and a stale page's read), and compares it in constant time in each (`secretMatches`).
// A token one character off, none at all, or the right one sent twice (a header sent twice arrives as "token, token") is refused there.
test('C-01 S-account-refresh a wrong, missing or doubled control token is refused at the personal gateway, on an account path and on a page read',async t=>{
 const f=await accountRefreshFixture(t,home=>accountProbeCore(home));
 try{
  assert.equal((await f.login('alice')).ready,true);
  const alice=personalStorageSpace(f.authOrigin,'work','alice').spaceId,current=f.control,root=f.rootToken;
  const offByOne=(token:string)=>token.slice(0,-1)+(token.endsWith('A')?'B':'A');
  const headers=(base:Record<string,string>,token:string|undefined,times=1)=>{const all=new Headers(base);for(let i=0;token!==undefined&&i<times;i++)all.append('x-molis-work-control-token',token);return all;};
  const refused=async(response:Response,status:number,code:string,label:string)=>{assert.deepEqual([response.status,(await response.json()).code],[status,code],label);};
  // The internal gateway to Alice's Home: only her current token reaches it.
  const homeId=createHash('sha256').update(join(f.home,'spaces',alice)).digest('hex');
  const gateway=(token?:string,times=1)=>fetch(f.origin+'/api/internal/action-service',{method:'POST',body:'{}',
   headers:headers({Origin:f.origin,'content-type':'application/json','x-molis-work-home-id':homeId},token,times)});
  assert.equal((await gateway(current)).status,200,'the current token reaches the Home');
  for(const [label,response] of [['one character off',await gateway(offByOne(current))],['missing',await gateway()],['sent twice',await gateway(current,2)]] as const){
   await refused(response,403,'host.request_refused',`gateway: ${label}`);
  }
  // An account path: the root token is the account's own; anything else is held to the space's token and refused.
  const cancel=(token?:string,times=1)=>fetch(f.origin+'/api/personal/login-cancel?attempt=none',{method:'POST',body:'{}',
   headers:headers({Origin:f.origin,'content-type':'application/json','x-molis-work-idempotency-key':'token-check-'+randomUUID()},token,times)});
  // The root token passes the guard; the cancel itself answers that this caller holds no such attempt (as in ASR-05 above).
  assert.equal((await cancel(root)).status,401,'the root token reaches the cancel');
  for(const [label,response] of [['one character off',await cancel(offByOne(root))],['missing',await cancel()],['sent twice',await cancel(root,2)]] as const){
   await refused(response,403,'host.request_refused',`account path: ${label}`);
  }
  // A page's read: a token that is not the current space's is a stale page, told so before anything reaches the Home. No token at all is
  // not a stale page; the Home's own guard decides it (the probe Home here has none, so it answers).
  const read=(token?:string,times=1)=>fetch(f.origin+'/api/probe',{headers:headers({Cookie:f.cookie},token,times)});
  assert.equal((await read(current)).status,200,'the current token reads');
  for(const [label,response] of [['one character off',await read(offByOne(current))],['the root token',await read(root)],['sent twice',await read(current,2)]] as const){
   await refused(response,409,'space.changed',`page read: ${label}`);
  }
  assert.equal((await read()).status,200,'no token is left to the Home');
 }finally{await f.close();}
});

test('WUA-29 idle forms have no login owner, a reloaded form gets its own attempt back, and nobody else does',async t=>{
 const f=await accountRefreshFixture(t,accountProbeCore);
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 try{
  const page=await fetch(f.origin+'/?accountEntry=1');
  const proof=/<meta name="molis-work-page-session" content="([^"]+)"/.exec(await page.text())?.[1];assert.ok(proof);
  const cookies=page.headers.getSetCookie().map(value=>value.split(';')[0]);
  const post=async(path:string,nonce?:string,body:unknown={},held=cookies,token=proof)=>{
    const response=await fetch(f.origin+path,{method:'POST',body:JSON.stringify(body),headers:{
      Origin:f.origin,Cookie:held.join('; '),'content-type':'application/json',
      'x-molis-work-page-session':token,'x-molis-work-idempotency-key':randomUUID(),
      ...(nonce?{'x-molis-account-login':nonce}:{})}});
    for(const item of response.headers.getSetCookie())if(item.startsWith('molis-work-session='))held.push(item.split(';')[0]!);
    return response;
  };
  const start='/api/personal/login?entry=1';
  now+=22*60_000;
  const first=await post(start);assert.equal(first.status,200);
  const begun=await first.json(),nonce=new URL(begun.loginUrl).searchParams.get('accountLogin')!;
  // The page that began it was reloaded, or opened again in another tab: the same browser goes on with the same attempt.
  const reloaded=await post(start);assert.equal(reloaded.status,200);assert.deepEqual(await reloaded.json(),begun);
  assert.equal((await post(start,'forged')).status,409);
  const other=await fetch(f.origin+'/?accountEntry=1'),otherProof=/<meta name="molis-work-page-session" content="([^"]+)"/.exec(await other.text())![1]!;
  const otherCookies=other.headers.getSetCookie().map(value=>value.split(';')[0]!);
  const foreign=await post(start,undefined,{},otherCookies,otherProof);
  assert.equal(foreign.status,409,'another browser neither takes nor ends it');
  assert.equal(foreign.headers.getSetCookie().some(value=>value.startsWith('molis-work-session=')),false);
  const retry=await post(start,nonce);assert.equal(retry.status,200);
  const current=new URL((await retry.json()).loginUrl).searchParams.get('accountLogin')!;
  assert.notEqual(current,nonce);
  assert.equal((await post('/api/account/auth/login/password',nonce)).status,403);
  now+=11*60_000;
  const expired=await post('/api/account/auth/login/code',current);
  assert.equal(expired.status,403);assert.equal((await expired.json()).code,'TRANSACTION_EXPIRED');
  const fresh=await post(start,current);assert.equal(fresh.status,200);
  assert.notEqual(new URL((await fresh.json()).loginUrl).searchParams.get('accountLogin'),current);
 }finally{await f.close();}
});
test('team workbench is scoped to the selected seat, and a pending conflict can be saved as a separate copy',async t=>{
  const f=await accountRefreshFixture(t, (_home,options)=>createSingleHomeTestCore(options));
  const old=process.env.MOLIS_WORK_SYNC_ORIGIN;
  const origin='https://sync.example.test',teamId='team-desk';
  const fixtureFetch=fetch, received:Record<string,unknown>[]=[];
  let offline=false, conflict=false;
  process.env.MOLIS_WORK_SYNC_ORIGIN=origin;
  t.mock.method(globalThis,'fetch',(async(input,init)=>{
    const url=new URL(String(input));
    if(url.origin!==origin) return fixtureFetch(input,init);
    if(url.pathname==='/v1/team/status')return Response.json(memberStatus(teamId));
    if(url.pathname!=='/v1/team/workbench')return Response.json({}, {status:503});
    if(offline)throw new Error('offline');
    if(init?.method==='POST'){
      const row=JSON.parse(String(init.body));received.push(row);
      if(conflict)return Response.json({}, {status:409});
      return Response.json({accepted:true});
    }
    return Response.json({member:'m-alice',rows:[]});
  }) as typeof fetch);
  try{
    await f.login('alice');
    const prepared=await f.prepare('switch');
    assert.equal((await f.request('/api/personal/space?kind=team&teamId='+teamId+prepared,'POST')).status,200);
    const page=await fetch(f.origin+'/projects/personal/',{headers:{Cookie:f.cookie,'sec-fetch-mode':'navigate','sec-fetch-site':'same-origin','sec-fetch-dest':'document'}});
    const html=await page.text();
    assert.ok(html.includes('data-my-workbench') && html.includes('data-workbench-space="team"'));
    const token=/<meta name="molis-work-page-session" content="([^"]+)"/.exec(html)?.[1];
    assert.ok(token);
    const cookies=page.headers.getSetCookie().map(value=>value.split(';')[0]);
    const headers=()=>({Origin:f.origin,Cookie:[f.cookie,...cookies].join('; '),'content-type':'application/json',
      'x-molis-work-page-session':token,'x-molis-work-idempotency-key':randomUUID()});
    const post=(row:unknown)=>fetch(f.origin+'/api/team-workbench',{method:'POST',headers:headers(),body:JSON.stringify(row)});
    const get=(action:string)=>fetch(f.origin+'/api/team-workbench?teamId='+teamId+'&action='+action,{headers:headers()});
    const data={action:'save',teamId,member:'m-alice',workbenchEpoch:0,kind:'document',item:'original',title:'Draft',content:'first draft',revision:0,operationId:'save-1'};
    assert.equal((await get('list&desk=another')).status,403);
    assert.equal((await post({...data,workbenchEpoch:2})).status,403);
    assert.equal((await post({...data,teamId:'other'})).status,403);
    assert.equal((await post({...data,member:'old'})).status,403);
    assert.equal(received.length,0);
    offline=true;
    const pending=await post({...data,conversation:'not saved'});
    assert.equal(pending.status,200,await pending.clone().text());
    assert.equal((await pending.json()).pending,true);
    assert.equal((await post({...data,content:'different'})).status,409);
    const queue=await (await get('pending')).json();
    assert.equal(queue.rows[0].content,data.content);
    assert.equal(queue.rows[0].conversation,undefined);
    offline=false;conflict=true;
    assert.equal((await post(data)).status,409);
    conflict=false;
    const copy={...data,item:'copy',operationId:'save-2',replaces:{item:data.item,operationId:data.operationId}};
    assert.equal((await post(copy)).status,200);
    assert.equal(received.at(-1)?.replaces,undefined);
    assert.deepEqual((await (await get('pending')).json()).rows,[]);
    offline=true;
    assert.equal((await (await get('read&item=copy')).json()).rows[0].content,data.content);
  } finally {
    if(old===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=old;
    await f.close();
  }
});
