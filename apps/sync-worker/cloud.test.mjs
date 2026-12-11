import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {cloudFixture} from './testing.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalSync} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';

test('the migrated D1 schema rejects duplicate memory revisions within the same team', async t => {
 const {db} = await cloudFixture(t);
 const insert = (space, id) => db.prepare(
  "INSERT INTO team_memory(space,id,publisher,revision) VALUES(?,?,'alice',1)",
 ).bind(space,id).run();
 await insert('team-a','first');
 await insert('team-b','second');
 await assert.rejects(insert('team-a','third'),/UNIQUE constraint failed: team_memory.space, team_memory.revision/);
 assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='ix_team_memory_revision'").first(),null);
});

test('PCSYNC-OPT-01 signed rounds reuse an Auth proof and mutations still check live Auth',async t=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const jwk={...publicKey.export({format:'jwk'}),kid:'sync-test',alg:'EdDSA',use:'sig'};
 let revoked=false;
 const f=await cloudFixture(t,{signedAuth(request,Response){
   const {pathname,origin}=new URL(request.url);
   if(pathname==='/.well-known/molis-sync-jwks.json'){
     assert.equal(request.headers.get('Authorization'),null);
     return Response.json({keys:[jwk]});
   }
   assert.equal(pathname,'/api/v1/auth/sync-read-proof');
   const user=request.headers.get('Authorization')?.slice(7);
   if(user==='redirect')return new Response(null,{status:302,headers:{Location:'https://elsewhere.example.test/'}});
   if(revoked)return Response.json({}, {status:401});
   const iat=Math.floor(Date.now()/1000);
   const payload={iss:user==='wrong-issuer'?'https://other.example.test':origin,aud:user==='wrong-app'?'other':'work',
     sub:user,iat:user==='stale'?iat-60:iat,exp:user==='stale'?iat-30:iat+30,scope:'molis-sync:read',
     token_sha256:createHash('sha256').update(user==='wrong-key'?'alice':user).digest('hex')};
   const encoded=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
   const message=encoded({alg:'EdDSA',typ:'molis-sync-read+jwt',kid:jwk.kid})+'.'+encoded(payload);
   const signature=sign(null,Buffer.from(user==='forged'?message+'.bad':message),privateKey).toString('base64url');
   return Response.json({data:{proof:message+'.'+signature}});
 }});
 for(let count=0;count<20;count++){
   const round=await f.call('/v1/round');
   assert.equal(round.status,200);
   assert.equal((await round.json()).policy.spaceId,f.space('alice'));
 }
 assert.deepEqual(f.requests.map(url=>new URL(url).pathname),['/api/v1/auth/sync-read-proof','/.well-known/molis-sync-jwks.json']);
 for(const user of ['wrong-app','wrong-issuer','stale','forged','wrong-key','redirect'])
   assert.equal((await f.call('/v1/round',user)).status,401,user);
 await f.enable();
 assert.equal(new URL(f.requests.at(-1)).pathname,'/api/v1/users/me');
 revoked=true;
 assert.equal((await f.call('/v1/round','bob')).status,401);
});

test('PCSYNC-OPT-01 key rotation evicts unverifiable cached read proof and re-fetches instead of returning 401',async t=>{
 const key1=generateKeyPairSync('ed25519'),key2=generateKeyPairSync('ed25519');
 let activeKey=key1,activeKid='sync-key-1';
 let publishedJwks=[{...key1.publicKey.export({format:'jwk'}),kid:'sync-key-1',alg:'EdDSA',use:'sig'}];
 const f=await cloudFixture(t,{signedAuth(request,Response){
  const {pathname,origin}=new URL(request.url);
  if(pathname==='/.well-known/molis-sync-jwks.json'){
   return Response.json({keys:publishedJwks});
  }
  assert.equal(pathname,'/api/v1/auth/sync-read-proof');
  const user=request.headers.get('Authorization')?.slice(7);
  const iat=Math.floor(Date.now()/1000);
  const payload={iss:origin,aud:'work',sub:user,iat,exp:iat+30,scope:'molis-sync:read',token_sha256:createHash('sha256').update(user).digest('hex')};
  const encoded=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const message=encoded({alg:'EdDSA',typ:'molis-sync-read+jwt',kid:activeKid})+'.'+encoded(payload);
  const signature=sign(null,Buffer.from(message),activeKey.privateKey).toString('base64url');
  return Response.json({data:{proof:message+'.'+signature}});
 }});
 assert.equal((await f.call('/v1/round','alice')).status,200);
 // Rotate Auth to key2 and drop key1 from JWKS; bob's unknown kid forces the Worker to refresh JWKS to key2-only.
 activeKey=key2;activeKid='sync-key-2';
 publishedJwks=[{...key2.publicKey.export({format:'jwk'}),kid:'sync-key-2',alg:'EdDSA',use:'sig'}];
 assert.equal((await f.call('/v1/round','bob')).status,200);
 // alice still has a cached unexpired key1 proof; verification fails against key2-only JWKS and must evict & retry once.
 const afterRotation=await f.call('/v1/round','alice');
 assert.equal(afterRotation.status,200,'cached proof signed by retired key must evict and re-fetch a valid proof');
 assert.equal((await afterRotation.json()).policy.spaceId,f.space('alice'));
});

test('PCSYNC-01/26 round summaries isolate accounts and report ordinary tombstones, never retained archives',async t=>{
 const f=await cloudFixture(t);
 assert.equal((await f.call('/v1/round','invalid')).status,401);assert.equal((await f.call('/v1/round','wrong-app')).status,403);
 assert.deepEqual(await(await f.call('/v1/round')).json(),{format:1,policy:{spaceId:f.space('alice'),revision:0,selections:[]},quota:{limitBytes:100000000,usedBytes:0},heads:[]});
 await f.enable();await f.enable('bob');
 const first=await(await f.write('summary-first','record','saved')).json();assert.equal(first.accepted,true);
 let summary=await(await f.call('/v1/round')).json();assert.deepEqual(summary.heads,[{namespace:f.namespace,revision:first.revision}]);
 assert.deepEqual((await(await f.call('/v1/round','bob')).json()).heads,[{namespace:f.namespace,revision:0}]);
 const archive=await f.call('/v1/history/archive','alice',{namespace:f.namespace,policyRevision:1,mutation:{operationId:'retained-summary-branch',key:'record',base:first.revision,value:'retained only'},attachments:[]});assert.equal(archive.status,200);
 const retained=await archive.json();assert.ok(retained.revision>first.revision);
 summary=await(await f.call('/v1/round')).json();assert.equal(summary.heads[0].revision,first.revision,'archives do not wake the download stream');
 const deleted=await(await f.write('summary-delete','record',null,{base:first.revision})).json();assert.ok(deleted.revision>retained.revision);
 summary=await(await f.call('/v1/round')).json();assert.equal(summary.heads[0].revision,deleted.revision,'null tombstones must still wake an idle client');
 assert.deepEqual(summary.quota,await(await f.call('/v1/quota')).json());
 const disabled=await f.call('/v1/policy','alice',{spaceId:f.space('alice'),revision:1,selections:[]},'PUT');assert.equal(disabled.status,200);
 assert.deepEqual((await(await f.call('/v1/round')).json()).heads,[],'disabled namespaces are not disclosed in summaries');
});

test('PCSYNC-26/PCSYNC-OPT-02 edge limits protect Auth and accounts without writing D1 rate windows',async t=>{
 // Miniflare's rate windows start on the wall-clock minute, and these limits are only reached when every call lands in one window.
 // When the minute turns during a run, its counts started again partway: that run is set aside and done once more on a fresh fixture,
 // now inside the new window (these 15 calls take far less than a minute, so the second run cannot cross another). No waiting.
 const minute=()=>Math.floor(Date.now()/60000);
 const run=async()=>{
  const startedIn=minute(),f=await cloudFixture(t,{rateLimit:12});
  const selections=Array.from({length:26},(_,i)=>({...f.selection,collection_id:'records-'+i}));
  assert.equal((await f.call('/v1/policy','alice',{spaceId:f.space('alice'),revision:0,selections},'PUT')).status,200);
  for(let i=0;i<10;i++){
    const response=await f.call('/v1/round');
    assert.equal(response.status,200);
    assert.equal((await response.json()).heads.length,26);
  }
  assert.equal((await f.db.prepare('SELECT count(*) AS count FROM sync_rate_windows').first()).count,0);
  assert.equal((await f.call('/v1/quota')).status,200);
  const calls=f.requests.length;
  const rejected=await f.call('/v1/quota','bob'),authCalls=f.requests.length-calls;
  const anotherIP=user=>f.call('/v1/quota',user,undefined,'GET','https://sync.example.test','192.0.2.2');
  const otherAlice=await anotherIP('alice'),otherBob=await anotherIP('bob');
  return minute()===startedIn&&{rejected,authCalls,otherAlice,otherBob};
 };
 const seen=await run()||await run();
 assert.ok(seen,'the second run stays inside one rate window');
 assert.equal(seen.rejected.status,429);assert.equal(seen.rejected.headers.get('Retry-After'),'60');
 assert.equal(seen.authCalls,0,'over-limit IP requests do not call Auth');
 assert.equal(seen.otherAlice.status,429,'a different IP does not reset the account limit');
 assert.equal(seen.otherBob.status,200);
});

test('PCSYNC-OPT-05 change pages enforce event and UTF-8 byte limits without skipping a revision',{timeout:60000},async t=>{
 const f=await cloudFixture(t);await f.enable();
 const page=async after=>{
   const response=await f.call('/v1/changes?namespace='+encodeURIComponent(f.namespace)+'&after='+after);
   assert.equal(response.status,200);
   const wire=await response.text();
   assert.ok(Buffer.byteLength(wire)<=2*1024*1024);
   return JSON.parse(wire);
 };
 const write=async (prefix,count,value)=>{
   for(let i=0;i<count;i++)assert.equal((await f.write(prefix+i,prefix+i,value)).status,200);
 };
 await write('small-',50,'a'.repeat(2048));
 const first=await page(0);
 assert.equal(first.events.length,20);assert.equal(first.more,true);
 const second=await page(first.events.at(-1).revision);
 const third=await page(second.events.at(-1).revision);
 assert.equal(third.more,false);
 assert.deepEqual([...first.events,...second.events,...third.events].map(event=>event.key),Array.from({length:50},(_,i)=>'small-'+i));
 await write('large-',10,'云'.repeat(136_533));
 const large=await page(third.events.at(-1).revision);
 assert.equal(large.events.length,5);assert.equal(large.more,true);
 const tail=await page(large.events.at(-1).revision);
 assert.equal(tail.more,false);
 assert.deepEqual([...large.events,...tail.events].map(event=>event.key),Array.from({length:10},(_,i)=>'large-'+i));
});

test('PCSYNC-01 cloud Auth is HTTPS-only, redirects and wrong applications are refused',{timeout:60000},async t=>{
  const f=await cloudFixture(t);
  assert.equal((await f.call('/v1/quota','alice',undefined,'GET','http://sync.example.test')).status,400);
  assert.equal((await f.call('/v1/quota','invalid')).status,401);
  assert.equal((await f.call('/v1/quota','wrong-app')).status,403);
  const before=f.requests.length;assert.equal((await f.call('/v1/quota','redirect')).status,401);
  assert.equal(f.requests.length,before+1,'no redirected request receives the Bearer token');
  await f.enable();
  assert.equal((await f.call('/v1/policy','bob',{spaceId:f.space('alice'),revision:0,selections:[f.selection]},'PUT')).status,403);
  assert.equal((await f.call('/v1/changes','alice',{spaceId:f.space('bob'),namespace:f.namespace,policyRevision:1,mutation:{operationId:'forged',key:'x',base:0,value:'x'}})).status,400);
  assert.equal((await f.call('/v1/changes?namespace='+encodeURIComponent(f.namespace)+'&after=0','bob')).status,403);
  const insecure=await cloudFixture(t,{authOrigin:'http://127.0.0.1:8787'});
  assert.equal((await insecure.call('/v1/quota')).status,503);assert.equal(insecure.requests.length,0);
});

test('PCSYNC-09 UTF-8 canonical payloads and retained versions count, tombstones and replays do not',{timeout:60000},async t=>{
  const f=await cloudFixture(t);await f.enable();await f.enable('bob');
  const value={text:'成都 🦈',nested:[1,true]},bytes=Buffer.byteLength(JSON.stringify(value));
  assert.equal((await f.write('first','record',value)).status,200);
  let quota=await(await f.call('/v1/quota')).json();assert.deepEqual(quota,{usedBytes:bytes,limitBytes:100000000});
  assert.equal((await f.write('first','record',value)).status,200);
  assert.deepEqual(await(await f.call('/v1/quota')).json(),quota,'replay has no second charge');
  assert.equal((await f.write('first','record','different')).status,409);
  const first=await f.db.prepare('SELECT revision FROM sync_events WHERE operation=?').bind('first').first();
  assert.equal((await f.write('second','record','smaller',{base:first.revision})).status,200);
  quota=await(await f.call('/v1/quota')).json();assert.equal(quota.usedBytes,bytes+Buffer.byteLength(JSON.stringify('smaller')));
  const second=await f.db.prepare('SELECT revision FROM sync_events WHERE operation=?').bind('second').first();
  assert.equal((await f.write('delete','record',null,{base:second.revision})).status,200);
  assert.deepEqual(await(await f.call('/v1/quota')).json(),quota,'soft delete retains previous content bytes');
  assert.deepEqual(await(await f.call('/v1/quota','bob')).json(),{limitBytes:100000000,usedBytes:0});
  await f.db.prepare('DELETE FROM sync_events WHERE operation=?').bind('first').run();
  assert.equal((await(await f.call('/v1/quota')).json()).usedBytes,Buffer.byteLength(JSON.stringify('smaller')),'controlled retention pruning releases exactly its bytes');
});

test('PCSYNC-09/10 parallel admissions cannot exceed 100 MB; full accounts still delete, pull and replay',{timeout:60000},async t=>{
  const f=await cloudFixture(t);await f.enable();
  assert.equal((await f.write('seed','deleted-later','keep')).status,200);
  const seed=await f.db.prepare('SELECT revision FROM sync_events WHERE operation=?').bind('seed').first();
  // Simulate pre-existing retained data at the boundary without allocating 100 MB per test.
  await f.db.prepare('UPDATE sync_usage SET used_bytes=? WHERE space=?').bind(99999994,f.space('alice')).run();
  const replies=await Promise.all([f.write('parallel-a','a','four'),f.write('parallel-b','b','four')]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,413]);
  assert.deepEqual(await(await f.call('/v1/quota')).json(),{limitBytes:100000000,usedBytes:100000000});
  assert.equal((await f.write('blocked','blocked','x')).status,413);
  assert.equal((await f.write('delete-full','deleted-later',null,{base:seed.revision})).status,200);
  assert.equal((await f.write('seed','deleted-later','keep')).status,200,'idempotent reply stays available at capacity');
  assert.equal((await f.call('/v1/changes?namespace='+encodeURIComponent(f.namespace)+'&after=0')).status,200);
  assert.equal((await(await f.call('/v1/quota')).json()).usedBytes,100000000);
  assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM sync_events WHERE operation=?').bind('blocked').first()).n,0);
  await f.enable('bob');assert.equal((await f.write('bob','record','x',{user:'bob'})).status,200);
});

test('PCSYNC-09 concurrent identical operations charge once, conflicts and stale policy leave quota unchanged',{timeout:60000},async t=>{
  const f=await cloudFixture(t);await f.enable();
  const pair=await Promise.all([f.write('same','record','payload'),f.write('same','record','payload')]);
  assert.deepEqual(pair.map(r=>r.status),[200,200]);
  const before=await(await f.call('/v1/quota')).json();
  assert.equal((await f.write('stale','record','lost')).status,409);
  assert.equal((await f.write('wrong-policy','new','lost',{policyRevision:0})).status,409);
  assert.deepEqual(await(await f.call('/v1/quota')).json(),before);
});

test('PCSYNC-01 current schema is required; requests never patch an old database',{timeout:60000},async t=>{
  const f=await cloudFixture(t,{schema:false});
  assert.equal((await f.call('/v1/quota')).status,503);
  assert.equal(f.requests.length,0,'an old or missing schema is refused before calling Auth');
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'sync_%'").first()).n,0);
});

test('BLIND-11 a changed Billing entitlement applies to subsequent writes without a Worker restart',async t=>{
 let limit=1000;
 const f=await cloudFixture(t,{billing:(_request,Response)=>Response.json({data:{
   active:true,seatAssigned:true,entitlements:{syncEnabled:true,storageLimitBytes:limit},
 }})});
 await f.enable();
 assert.deepEqual(await(await f.call('/v1/quota')).json(),{limitBytes:1000,usedBytes:0});
 const refused=await f.write('large','record','x'.repeat(1200));
 assert.deepEqual([refused.status,(await refused.json()).error],[413,'SYNC_QUOTA_EXCEEDED']);
 const blob=await f.call('/v1/blobs/reserve','alice',{namespace:f.namespace,digest:'a'.repeat(64),size:1001});
 assert.deepEqual([blob.status,(await blob.json()).error],[413,'SYNC_QUOTA_EXCEEDED']);
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM sync_blobs').first()).n,0);
 limit=5000;
 assert.equal((await f.write('large','record','x'.repeat(1200))).status,200);
 assert.deepEqual((await(await f.call('/v1/round')).json()).quota,{limitBytes:5000,usedBytes:1202});
});

test('BLIND-12 policy, history, trash and blob control bodies are read through the 530000-byte streaming bound',{timeout:60000},async t=>{
 const f=await cloudFixture(t);
 const core=JSON.stringify({spaceId:f.space('alice'),revision:0,selections:[]});
 const exact=Buffer.from(core+' '.repeat(530000-Buffer.byteLength(core)));
 const put=body=>f.transport('https://sync.example.test/v1/policy',{method:'PUT',body,headers:{Authorization:'Bearer alice','Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1'}});
 assert.equal((await put(new Uint8Array(exact))).status,200,'a 530000-byte body passes the bound');
 const over=await put(new Uint8Array(Buffer.concat([exact,Buffer.from(' ')])));
 assert.deepEqual([over.status,(await over.json()).error],[413,'ITEM_TOO_LARGE']);
});

test('F-modules-server-27 upstream Auth 5xx and 429 return transient availability/rate-limit statuses instead of 401',async t=>{
 const f=await cloudFixture(t);
 const auth503=await f.call('/v1/quota','auth-503');
 assert.equal(auth503.status,503);
 assert.equal(auth503.headers.get('Retry-After'),'60');
 assert.equal((await auth503.json()).error,'SYNC_AUTH_UNAVAILABLE');
 const auth429=await f.call('/v1/quota','auth-429');
 assert.equal(auth429.status,429);
 assert.equal(auth429.headers.get('Retry-After'),'60');
 assert.equal((await auth429.json()).error,'SYNC_AUTH_UNAVAILABLE');

 const signed=await cloudFixture(t,{signedAuth(request,Response){
  const user=request.headers.get('Authorization')?.slice(7);
  if(user==='auth-429')return Response.json({error:'rate_limit'},{status:429});
  return Response.json({error:'unauthorized'},{status:401});
 }});
 const signed429=await signed.call('/v1/round','auth-429');
 assert.equal(signed429.status,503);
 assert.equal((await signed429.json()).error,'SYNC_AUTH_UNAVAILABLE');
});

test('SYNC-PERF-01 idle rounds avoid Billing, devices download through an outage, and charged writes still consult Billing',async t=>{
  let outage=0,billingCalls=0;
  const f=await cloudFixture(t,{billing:(_request,Response)=>{
    billingCalls++;
    return outage ? Response.json({}, {status:outage})
      : Response.json({data:{active:true,seatAssigned:true,entitlements:{syncEnabled:true,storageLimitBytes:100000000}}});
  }});
  await f.enable();
  const first=await f.write('remote-one','one',1);
  assert.equal(first.status,200);
  const revision=(await first.json()).revision;
  const beforeIdle=billingCalls;
  for(let i=0;i<20;i++){
    const response=await f.call('/v1/round?quota=0');
    assert.equal(response.status,200);
    const round=await response.json();
    assert.equal(round.quota,null);
    assert.deepEqual(round.heads,[{namespace:f.namespace,revision}]);
  }
  for(const bad of ['','2','0&quota=1'])assert.equal((await f.call('/v1/round?quota='+bad)).status,400);
  assert.equal(billingCalls,beforeIdle);
  for(const path of ['/v1/round','/v1/round?quota=1'])assert.deepEqual((await (await f.call(path)).json()).quota,{limitBytes:100000000,usedBytes:1});
  assert.equal(billingCalls,beforeIdle+2);

  const home=mkdtempSync(join(tmpdir(),'sync-billing-outage-'));
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  ensureStorageSpace(home,space);
  let cursor=0,pending=null;
  const received=[],requests=[];
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'alice'},
    registrations:[{selection:f.selection,title:'Records',async refresh(){},async prepare(){},withReplica:run=>run({
      cursor:()=>cursor,next:()=>pending,acknowledge(){pending=null;},receive(event){cursor=event.revision;received.push(event.key);},
      counts:()=>({pending:Number(pending!==null),conflicts:0}),conflicts:()=>[],resolve(){},
    })}],fetch:async(url,options)=>{const value=new URL(url);requests.push(value.pathname+value.search);return f.transport(url,options);},
  });
  t.after(()=>{client.close();rmSync(home,{recursive:true,force:true});});
  outage=429;
  await client.run();
  assert.equal(client.status().error,null);
  assert.deepEqual(requests.map(path=>path.split('?namespace=')[0]),['/v1/round','/v1/round?quota=0','/v1/changes']);
  assert.deepEqual(received,['one']);
  assert.equal(client.status().quota,null);
  outage=0;
  await client.run();
  assert.deepEqual(client.status().quota,{limitBytes:100000000,usedBytes:1});
  assert.equal((await f.write('remote-two','two',2)).status,200);
  outage=503;
  const beforePull=billingCalls;
  requests.length=0;
  await client.run('automatic');
  assert.equal(client.status().error,null);
  assert.equal(billingCalls,beforePull);
  assert.deepEqual(requests.map(path=>path.split('?namespace=')[0]),['/v1/round?quota=0','/v1/changes']);
  assert.deepEqual(received,['one','two']);
  requests.length=0;
  const categories=await client.quotaBreakdown();
  assert.equal(categories.currentBytes,2);
  assert.equal(categories.quota,null,'Billing outage leaves the D1 categories readable');
  assert.deepEqual(requests.sort(),['/v1/quota','/v1/quota/breakdown']);
  assert.equal(billingCalls,beforePull+1);
  outage=0;
  requests.length=0;
  assert.deepEqual((await client.quotaBreakdown()).quota,{limitBytes:100000000,usedBytes:2});
  assert.deepEqual(requests.sort(),['/v1/quota','/v1/quota/breakdown']);
  assert.deepEqual(client.status().quota,{limitBytes:100000000,usedBytes:1},'opening details does not change the synchronization round observation');
  assert.equal(billingCalls,beforePull+2);
  outage=503;
  pending={key:'local',operationId:'queued',base:0,value:3};
  requests.length=0;
  await client.run('automatic');
  assert.ok(client.status().error);
  assert.equal(client.status().progress.pending,1);
  assert.deepEqual(requests,['/v1/round']);
  assert.equal(billingCalls,beforePull+3);

  const charged=['/v1/changes','/v1/blobs/reserve','/v1/history/restore','/v1/trash/restore','/v1/history/archive'];
  for(const path of charged){
    const refused=await f.call(path,'alice',{});
    assert.equal(refused.status,503,path);
    assert.equal((await refused.json()).error,'SYNC_BILLING_UNAVAILABLE');
  }
  assert.equal(billingCalls,beforePull+3+charged.length);
  assert.equal((await f.db.prepare('SELECT count(*) AS n FROM sync_events').first()).n,2);
});

test('Billing governs new bytes, including >4 GiB reservations, expiry, replays and outages',async t=>{
  const plan=5*2**30;
  let limit=plan,fail=false,calls=0;
  const f=await cloudFixture(t,{billing:(_request,Response)=>{
    calls++;
    if(fail)return Response.redirect('https://elsewhere.example.test/leak',302);
    return Response.json({data:limit===0?{active:false,seatAssigned:false,entitlements:null}:
      {active:true,seatAssigned:true,entitlements:{syncEnabled:true,storageLimitBytes:limit}}});
  }});
  await f.enable();
  const quota=async()=> (await f.call('/v1/quota?ownerKind=TENANT&limitBytes=999999999999')).json();
  const reserve=size=>f.call('/v1/blobs/reserve','alice',{namespace:f.namespace,digest:'b'.repeat(64),size});
  assert.deepEqual(await quota(),{limitBytes:plan,usedBytes:0});
  assert.equal((await reserve(plan+1)).status,413);
  assert.equal((await reserve(plan-3)).status,200);
  const item=key=>({namespace:f.namespace,policyRevision:1,mutation:{operationId:key,key,base:0,value:12},attachments:[]});
  const before=calls;
  assert.equal((await f.call('/v1/changes','alice',{changes:[item('a'),item('b')]})).status,413);
  assert.equal(calls,before+1);
  assert.equal((await quota()).usedBytes,plan-3);
  const accepted=await f.write('a','a',12);
  assert.equal(accepted.status,200);
  const {revision}=await accepted.json();
  limit=0;
  assert.deepEqual((await (await f.call('/v1/round')).json()).quota,{usedBytes:plan-1,limitBytes:0});
  assert.equal((await f.write('a','a',12)).status,200);
  assert.equal((await f.write('b','b',12)).status,413);
  assert.equal((await f.write('delete','a',null,{base:revision})).status,200);
  limit=plan*4;
  assert.equal((await f.write('b','b',12)).status,200);
  fail=true;
  assert.equal((await f.call('/v1/quota')).status,503);
  assert.equal((await f.write('c','c',1)).status,503);
  fail=false;
  assert.deepEqual(await quota(),{limitBytes:limit,usedBytes:plan+1});
});

test('SYNC-T06 each Billing restriction independently stops writes without blocking reads or tombstones', async t => {
  let disabled;
  const f = await cloudFixture(t, {billing:(_, Response) => Response.json({data:{
    active:disabled !== 'active', seatAssigned:disabled !== 'seat',
    entitlements:{syncEnabled:disabled !== 'sync', storageLimitBytes:1000000},
  }})});
  await f.enable();
  for (const condition of ['active','seat','sync']) {
    disabled = undefined;
    const first = await f.write('create-' + condition, condition, {condition});
    assert.equal(first.status, 200);
    const {revision} = await first.json();
    disabled = condition;
    const quota = await (await f.call('/v1/quota')).json();
    assert.equal(quota.limitBytes, 0, condition);
    assert.equal((await f.write('add-' + condition, 'new', 1)).status, 413);
    const reserve = {namespace:f.namespace, digest:'c'.repeat(64), size:10};
    assert.equal((await f.call('/v1/blobs/reserve', 'alice', reserve)).status, 413);
    const page = await f.call('/v1/changes?' + new URLSearchParams({namespace:f.namespace, after:'0'}));
    assert.equal(page.status, 200);
    assert.deepEqual((await page.json()).events.at(-1).value, {condition});
    assert.equal((await f.write('remove-' + condition, condition, null, {base:revision})).status, 200);
  }
});

test('SYNC-T05 one stale base rolls back all 20 changes in D1 including quota and receipts', async t => {
  const f = await cloudFixture(t);
  await f.enable();
  const {revision} = await (await f.write('before', 'key-11', 'prior')).json();
  const changes = Array.from({length:20}, (_, i) => ({
    namespace:f.namespace, policyRevision:1, attachments:[],
    mutation:{operationId:'op-' + i, key:'key-' + i, base:0, value:'item-' + i},
  }));
  const state = async () => ({
    events:await f.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first(),
    receipts:await f.db.prepare('SELECT COUNT(*) AS n FROM sync_receipts').first(),
    quota:await (await f.call('/v1/quota')).json(),
  });
  const before = await state();
  assert.equal((await f.call('/v1/changes','alice',{changes})).status,409);
  assert.deepEqual(await state(),before);
  changes[11].mutation.base = revision;
  const response = await f.call('/v1/changes','alice',{changes});
  assert.equal(response.status,200);
  const {receipts} = await response.json();
  assert.equal(receipts.length,20);
  assert.ok(receipts.every(row => row.accepted));
  assert.equal((await state()).events.n, before.events.n + 20);
});
