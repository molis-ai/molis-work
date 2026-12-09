import assert from 'node:assert/strict';
import test from 'node:test';
import {discussionAuthority} from './fixtures/team-im.mjs';
import {cloudFixture} from './testing.mjs';

test('project discussions authenticate each operation and atomically replay sends across Homes', async t => {
  const {state,teamAuth}=discussionAuthority();
  const tenant='team1';
  const f=await cloudFixture(t,{teamAuth,imAuth(req,Response){
    const user=req.headers.get('Authorization')?.slice(7);
    return Response.json({data:{user:{userId:user,displayName:user.toUpperCase(),issuer:new URL(req.url).origin},session:{applicationId:'work'}}});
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
  const thread={clientId:'topic',title:'Discussion',body:'opening',sourceMessageId:(await ok('messages','bob')).messages[0].id};
  const [one,two]=await Promise.all([ok('threads','alice',thread),ok('threads','alice',thread)]);
  assert.deepEqual(one,two);
  const bad=await f.call(base+'threads','alice',{clientId:'invalid',title:'no orphan',body:'forbidden quote',quoteId:'missing'});
  assert.equal(bad.status,400,await bad.clone().text());
  const boot=await ok('bootstrap','bob');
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
  state.grants['work.im.post'].MEMBER='NONE';
  assert.equal((await f.call(base+'messages','bob',{clientId:'denied',body:'no'})).status,403);
  await ok('bootstrap','bob');
  state.grants['work.im.read'].MEMBER='NONE';
  assert.equal((await f.call(base+'messages','bob')).status,403);
  state.grants['work.im.read'].MEMBER='ALL';
  state.seat=false;
  assert.equal((await (await f.call(base+'changes?afterSequence=0','bob')).json()).error,'TEAM_SEAT_REVOKED');
  state.seat=true;state.active=false;
  await ok('bootstrap','bob');
  assert.equal((await (await f.call(base+'messages','alice',{clientId:'ro',body:'no'})).json()).error,'TEAM_SYNC_READ_ONLY');
  state.active=true;state.disabled=true;
  assert.equal((await f.call(base+'bootstrap','bob')).status,403);
  assert.equal((await f.call(base+'bootstrap','alice')).status,403);
  assert.equal((await f.call(base+'messages','alice',{clientId:'no',body:'no'})).status,403);
  state.disabled=false; state.roles.delete('bob');
  assert.equal((await f.call(base+'bootstrap','bob')).status,403);
  assert.equal((await f.call(base+'messages','bob',{clientId:'no',body:'no'})).status,403);
  assert.equal((await f.call('/v1/im/shares/revoke','alice',{tenantId:tenant,projectId})).status,204);
  assert.equal((await f.call(base+'bootstrap','alice')).status,403);
  assert.equal(await f.db.prepare('SELECT COUNT(*) n FROM im_messages').first('n'),6);
});

test('BLIND-12 discussion writes are bounded at 2 MiB before buffering and refuse with a stable code', async t => {
  const f = await cloudFixture(t, { drainUpload:true, imAuth(req, Response) {
    const user = req.headers.get('Authorization')?.slice(7);
    if (new URL(req.url).pathname === '/api/v1/users/me') return Response.json({data:{user:{userId:user,displayName:user,issuer:new URL(req.url).origin},session:{applicationId:'work'}}});
    return Response.json({error:{code:'FORBIDDEN'}},{status:403});
  }});
  const core = JSON.stringify({clientId:'large', body:'x'});
  const exact = Buffer.from(core + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(core)));
  const post = body => f.transport('https://sync.example.test/v1/im/rooms/unknown/messages', {method:'POST', body,
    headers:{Authorization:'Bearer alice','Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1'}});
  const within = await post(new Uint8Array(exact));
  assert.deepEqual([within.status, (await within.json()).error], [403, 'FORBIDDEN'], '2 MiB reaches room access');
  const over = await post(new Uint8Array(Buffer.concat([exact, Buffer.from(' ')])));
  assert.deepEqual([over.status, (await over.json()).error], [413, 'ITEM_TOO_LARGE']);
});
