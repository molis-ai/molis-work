import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {discussionAuthority} from './fixtures/team-im.mjs';
import {cloudFixture} from './testing.mjs';

test('project discussions authenticate each operation and atomically replay sends across Homes', async t => {
  const roles = new Map([['alice', 'OWNER'], ['bob', 'MEMBER']]);
  let disabled = false;
  const tenant = 'team1';
  const f = await cloudFixture(t, { imAuth(req, Response) {
    const user = req.headers.get('Authorization')?.slice(7);
    const url = new URL(req.url);
    const team = {tenantId:tenant,myRole:roles.get(user),status:disabled?'DISABLED':'ACTIVE'};
    if(url.pathname === '/api/v1/users/me')return Response.json({data:{user:{userId:user,displayName:user.toUpperCase(),issuer:url.origin},session:{applicationId:'work'}}});
    if(url.pathname === '/api/v1/tenants')return Response.json({data:{items:roles.has(user)?[team]:[],nextCursor:null}});
    if(url.pathname !== '/api/v1/tenants/team1' || !roles.has(user))return Response.json({error:{code:'FORBIDDEN'}},{status:403});
    return disabled?Response.json({error:{code:'TENANT_DISABLED'}},{status:403}):Response.json({data:team});
  }});
  const share=await f.call('/v1/im/shares','alice',{tenantId:tenant,localProjectId:'p',title:'Team'});
  assert.equal(share.status,200);
  const {projectId}=await share.json();
  const visible=await f.call('/v1/im/shares?tenantId='+tenant,'bob');
  assert.equal((await visible.json()).projects[0].projectId,projectId);
  const ensure = (user, project=projectId, tenantId=tenant) => f.call('/v1/im/rooms/ensure',user,{tenantId,projectId:project});
  const [a,b]=await Promise.all([ensure('alice'),ensure('bob')]);
  assert.equal(a.status,200); assert.deepEqual(await b.json(),await a.clone().json());
  const {id}=await a.json(), base='/v1/im/rooms/'+id+'/';
  assert.equal((await ensure('bob','private')).status,403);
  assert.equal((await ensure('bob','p','other')).status,403);
  assert.equal((await f.call(base+'bootstrap','outsider')).status,403);
  async function ok(path,user,body){
    const result=await f.call(base+path,user,body);
    assert.equal(result.status,200,await result.clone().text());
    return result.json();
  }
  for(let i=0;i<5;i++) {
    const input={clientId:'send'+i,body:'hello '+i};
    const first=await ok('messages','alice',input);
    assert.deepEqual(await ok('messages','alice',input),first);
  }
  const thread={clientId:'topic',title:'讨论'.repeat(101),body:'opening\n'+'讨论します🧩'.repeat(2700),sourceMessageId:(await ok('messages','bob')).messages[0].id};
  const [one,two]=await Promise.all([ok('threads','alice',thread),ok('threads','alice',thread)]);
  assert.deepEqual(one,two);
  assert.equal(one.message.body,thread.body);
  const bad=await f.call(base+'threads','alice',{clientId:'invalid',title:'no orphan',body:'forbidden quote',quoteId:'missing'});
  assert.equal(bad.status,400,await bad.clone().text());
  const boot=await ok('bootstrap','bob');
  assert.equal(boot.threads[0].title,thread.title);
  assert.equal(boot.threads.length,1); assert.equal(boot.messages.length,5);
  let cursor=0;
  const all=[];
  while(cursor<boot.room.lastSequence) {
    const page=await ok('changes?afterSequence='+cursor+'&limit=2','bob');
    assert.ok(page.afterSequence>cursor);
    cursor=page.afterSequence; all.push(...page.messages);
  }
  assert.equal(all.length,6); assert.equal(all[0].authorDisplayName,'ALICE');
  const empty=await f.transport('https://sync.example.test'+base+'changes?afterSequence='+cursor,{headers:{Authorization:'Bearer bob','If-None-Match':'"s'+cursor+'"'}});
  assert.equal(empty.status,304);
  assert.equal((await ok('search?q=hello','bob')).messages.length,5);
  for(const msg of [all[4],all[0]])assert.equal((await ok('read','bob',{target:'main',sequence:msg.sequence})).sequence,all[4].sequence);
  for(const sql of ['SELECT id FROM im_rooms WHERE tenant_id=? AND project_id=?','SELECT sequence FROM im_messages WHERE room_id=? AND sequence>? ORDER BY sequence LIMIT 50','SELECT sequence FROM im_messages WHERE room_id=? AND thread_id IS NULL AND sequence<? ORDER BY sequence DESC LIMIT 50']){
    const plan=(await f.db.prepare('EXPLAIN QUERY PLAN '+sql).bind(id,0).all()).results.map(row=>row.detail).join('\n');
    t.diagnostic(plan); assert.match(plan,/SEARCH.*INDEX/); assert.doesNotMatch(plan,/SCAN|TEMP B-TREE/);
  }
  assert.equal((await f.call('/v1/im/shares/revoke','bob',{tenantId:tenant,projectId})).status,403);
  disabled=true;
  assert.equal((await f.call(base+'bootstrap','bob')).status,403);
  await ok('bootstrap','alice');
  assert.equal((await f.call(base+'messages','alice',{clientId:'no',body:'no'})).status,403);
  disabled=false; roles.delete('bob');
  assert.equal((await f.call(base+'bootstrap','bob')).status,403);
  assert.equal((await f.call(base+'messages','bob',{clientId:'no',body:'no'})).status,403);
  assert.equal((await f.call('/v1/im/shares/revoke','alice',{tenantId:tenant,projectId})).status,204);
  assert.equal((await f.call(base+'bootstrap','alice')).status,403);
  assert.equal(await f.db.prepare('SELECT COUNT(*) n FROM im_messages').first('n'),6);
});

test('T4 a catalog discussion can be opened with read permission, and only a writer can create it', async t => {
  const {state,teamAuth} = discussionAuthority();
  const cloud = await cloudFixture(t, {teamAuth});
  const tenantId = 'team1';
  const spaceId = 'space_' + createHash('sha256').update(JSON.stringify(['https://auth.example.test','work','TENANT',tenantId])).digest('hex');
  const selection = {plugin_uuid:'io.molis.work.module.projects.v1',collection_id:'projects'};
  const projectId = 'shared';
  const post = (path,user,body,method='POST') => cloud.transport('https://sync.example.test' + path, {method,
    headers:{Authorization:'Bearer ' + user,'X-Molis-Team-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('/v1/policy','alice',{spaceId,revision:0,selections:[selection]},'PUT')).status,200);
  assert.equal((await post('/v1/changes','alice',{namespace:JSON.stringify([selection.plugin_uuid,selection.collection_id]),policyRevision:1,
    attachments:[],mutation:{key:projectId,operationId:'create',base:0,value:{format:1,spaceId,
      project:{id:projectId,title:'Shared',created_at:'2026-12-10T12:00:00.000Z',updated_at:'2026-12-10T12:00:00.000Z'},plugins:[]}}})).status,200);
  const ensure = user => post('/v1/im/rooms/ensure',user,{tenantId,projectId});
  const count = () => cloud.db.prepare('SELECT COUNT(*) AS n FROM im_rooms').first('n');
  // Membership alone cannot open a project. Accept an editor invitation before isolating the IM grant.
  const outside = await ensure('bob');
  assert.deepEqual([outside.status,await outside.json()],[403,{error:'TEAM_PROJECT_DENIED'}]);
  assert.equal(await count(),0);
  const invite = await post('/v1/team/projects','alice',{projectId,operationId:'add-bob',action:'invite',
    revision:1,userId:'bob',membershipId:'m-bob',role:'editor'});
  assert.equal(invite.status,200,await invite.text());
  const accept = await post('/v1/team/projects','bob',{projectId,operationId:'join',action:'accept',
    revision:2,invitationId:'add-bob'});
  assert.equal(accept.status,200,await accept.text());

  state.grants['work.im.post'].MEMBER = 'NONE';
  const denied = await ensure('bob');
  assert.deepEqual([denied.status,await denied.json()],[403,{error:'TEAM_POLICY_DENIED'}]);
  assert.equal(await count(),0);

  const created = await ensure('alice');
  assert.equal(created.status,200);
  const room = await created.json();
  const opened = await ensure('bob');
  assert.equal(opened.status,200);
  assert.deepEqual(await opened.json(),room);
  assert.equal(await count(),1);
});

test('BLIND-12 discussion writes are bounded at 2 MiB before buffering and refuse with a stable code', async t => {
  const f = await cloudFixture(t, { imAuth(req, Response) {
    const user = req.headers.get('Authorization')?.slice(7);
    if (new URL(req.url).pathname === '/api/v1/users/me') return Response.json({data:{user:{userId:user,displayName:user,issuer:new URL(req.url).origin},session:{applicationId:'work'}}});
    return Response.json({error:{code:'FORBIDDEN'}},{status:403});
  }});
  const core = JSON.stringify({clientId:'large', body:'x'});
  const exact = Buffer.from(core + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(core)));
  const post = body => f.transport('https://sync.example.test/v1/im/rooms/unknown/messages', {method:'POST', body,
    headers:{Authorization:'Bearer alice','Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1'}});
  const within = await post(new Uint8Array(exact));
  assert.notEqual(within.status, 413, 'a 2 MiB body passes the bound and reaches room access');
  const over = await post(new Uint8Array(Buffer.concat([exact, Buffer.from(' ')])));
  assert.deepEqual([over.status, (await over.json()).error], [413, 'ITEM_TOO_LARGE']);
});

test('S-team-discussion a write Auth admitted stores nothing once its author left the team or the share was withdrawn before it committed', async t => {
  const roles = new Map([['alice', 'OWNER'], ['bob', 'MEMBER']]);
  const tenant = 'team1';
  // One tenant read of bob's is answered as Auth sees it then, and delivered only once the test releases it.
  let held;
  const f = await cloudFixture(t, { async imAuth(req, Response) {
    const user = req.headers.get('Authorization')?.slice(7);
    const url = new URL(req.url);
    if(url.pathname === '/api/v1/users/me')return Response.json({data:{user:{userId:user,displayName:user,issuer:url.origin},session:{applicationId:'work'}}});
    const answer = url.pathname === '/api/v1/tenants/' + tenant && roles.has(user)
      ? Response.json({data:{tenantId:tenant,myRole:roles.get(user),status:'ACTIVE'}})
      : Response.json({error:{code:'FORBIDDEN'}},{status:403});
    if(held?.user === user && url.pathname === '/api/v1/tenants/' + tenant) {
      const hold = held;
      held = undefined;
      hold.answered.resolve();
      await hold.release.promise;
    }
    return answer;
  }});
  const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise, resolve}; };
  async function json(path, user, body, status = 200) {
    const res = await f.call(path, user, body);
    assert.equal(res.status, status, await res.clone().text());
    return status === 204 ? null : res.json();
  }
  const {projectId} = await json('/v1/im/shares', 'alice', {tenantId:tenant, localProjectId:'p', title:'Team'});
  const later = (await json('/v1/im/shares', 'alice', {tenantId:tenant, localProjectId:'q', title:'Later'})).projectId;
  const own = (await json('/v1/im/shares', 'bob', {tenantId:tenant, localProjectId:'b', title:'Bob'})).projectId;
  const room = (await json('/v1/im/rooms/ensure', 'alice', {tenantId:tenant, projectId})).id;
  const base = '/v1/im/rooms/' + room + '/';
  const first = (await json(base + 'messages', 'alice', {clientId:'first', body:'hello'})).message;
  const tables = ['im_rooms', 'im_threads', 'im_messages', 'im_read_positions', 'im_project_shares'];
  const stored = async (names = tables) => Promise.all(names.map(name => f.db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all().then(set => set.results)));
  // Bob's write gets Auth's "member" answer; before that answer reaches the Worker, `withdraw` takes his access away.
  async function admittedThenWithdrawn(path, body, withdraw) {
    const answered = deferred(), release = deferred();
    held = {user:'bob', answered, release};
    const pending = f.call(path, 'bob', body);
    await answered.promise;
    await withdraw();
    release.resolve();
    return pending;
  }
  // Bob leaves the team; Auth refuses his next request (here a read from another device), and the Worker learns it there.
  const leave = async () => {
    roles.delete('bob');
    assert.equal((await f.call('/v1/im/shares?tenantId=' + tenant, 'bob')).status, 403);
  };
  const writes = [
    [base + 'messages', {clientId:'late', body:'late'}],
    [base + 'threads', {clientId:'late-topic', title:'Late', body:'late', sourceMessageId:first.id}],
    [base + 'read', {target:'main', sequence:first.sequence}],
    ['/v1/im/rooms/ensure', {tenantId:tenant, projectId:later}],
    ['/v1/im/shares', {tenantId:tenant, localProjectId:'late', title:'Late'}],
    ['/v1/im/shares/revoke', {tenantId:tenant, projectId:own}],
  ];
  for(const [path, body] of writes) {
    const before = await stored();
    const refused = await admittedThenWithdrawn(path, body, leave);
    assert.equal(refused.status, 403, path + ': ' + await refused.text());
    assert.deepEqual(await stored(), before, path + ' stored nothing after bob left');
    // Back in the team, the same write commits: the refusal above came from the membership condition alone.
    roles.set('bob', 'MEMBER');
    const done = await f.call(path, 'bob', body);
    assert.ok(done.status === 200 || done.status === 204, path + ': ' + await done.text());
    assert.notDeepEqual(await stored(), before, path + ' commits for a member');
  }
  const discussion = ['im_threads', 'im_messages', 'im_read_positions'];
  const before = await stored(discussion);
  const refused = await admittedThenWithdrawn(base + 'messages', {clientId:'unshared', body:'late'}, () => json('/v1/im/shares/revoke', 'alice', {tenantId:tenant, projectId}, 204));
  assert.equal(refused.status, 403);
  assert.deepEqual(await stored(discussion), before, 'a withdrawn share stores nothing');
});
