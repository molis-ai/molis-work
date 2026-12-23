import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import {mkdtemp,readdir,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import { openTestSqlite } from '@molis-ai/molis-work-test-kit/sqlite';
import {createLocalImServer} from '../apps/local-host/dist/im-server.js';
import {authorizeLocalWebRequest, homeStores, installHostUiText} from '@molis-ai/molis-work-app-local-host';
import {PERSONAL_SPACE_PROJECT_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {serveHomeRuntime} from './fixtures/home-runtime.js';

installHostUiText();

test('local project connection requires operator token and catalog identity without granting existing projects to another session',async()=>{
  const home=await mkdtemp(join(tmpdir(),'molis-im-project-'));
  const token='isolated-project-connection-test-token';
  const title='名'.repeat(201);
  let im=createLocalImServer(home,async id=>id==='actual-project'?{id,title}:null);
  const mutations=new Map();let origin='';
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url!,origin);
    if(!authorizeLocalWebRequest(req,res,url,token,mutations))return;
    if(!await im.handle(req,res,url,origin)){res.writeHead(404);res.end();}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const person=async(name:string)=>{
    const session=await fetch(origin+'/im/api/session');const cookie=session.headers.get('set-cookie')!.split(';')[0]!;
    await fetch(origin+'/im/api/session',{method:'POST',headers:{cookie,origin,'Content-Type':'application/json'},body:JSON.stringify({display_name:name,client_id:randomUUID()})});return cookie;
  };
  const connect=async(cookie:string,project:string,credential?:string)=>fetch(origin+`/projects/${project}/api/im/connect`,{method:'POST',headers:{cookie,origin,'Content-Type':'application/json','x-molis-work-control-token':credential??'','x-molis-work-idempotency-key':randomUUID()},body:'{}'});
  try{
    const alice=await person('Alice'),bob=await person('Bob');
    assert.equal((await connect(alice,'actual-project')).status,403);
    assert.equal((await connect(alice,'forged-project',token)).status,403);
    assert.equal((await connect(alice,'actual-project',token)).status,200);
    assert.equal((await connect(alice,'actual-project',token)).status,200);
    assert.equal((await connect(bob,'actual-project',token)).status,403);
    const openRoom=(cookie:string)=>fetch(origin+'/im/api/projects/actual-project/room',{method:'POST',headers:{cookie,origin,'Content-Type':'application/json'},body:'{}'});
    const roomResponse=await openRoom(alice);
    assert.equal(roomResponse.status,200);const {room}=await roomResponse.json() as {room:{id:string;title:string;project_id:string;member_count:number}};
    assert.equal(room.title,title);
    assert.equal(room.project_id,'actual-project');assert.equal(room.member_count,1);
    assert.equal((await fetch(origin+'/im/api/rooms/'+room.id,{headers:{cookie:bob}})).status,403);
    const member=await (await fetch(origin+'/im/api/session',{headers:{cookie:alice}})).json() as {member:{id:string}};
    const requestId=randomUUID(),body='话'.repeat(12_001);
    const send=(cookie:string)=>fetch(origin+'/im/api/rooms/'+room.id+'/messages',{method:'POST',headers:{cookie,origin,'Content-Type':'application/json'},body:JSON.stringify({client_id:requestId,body})});
    assert.equal((await send(alice)).status,200);
    // Persisted project authority survives the local host restarting; no in-memory identity map.
    im.stop();im.close();im=createLocalImServer(home,async id=>id==='actual-project'?{id,title:'Actual project'}:null);
    assert.equal((await connect('','actual-project')).status,403);
    assert.equal((await connect('','forged-project',token)).status,403);
    const recovered=await connect('','actual-project',token);
    assert.equal(recovered.status,200);
    const restoredCookie=recovered.headers.get('set-cookie')!.split(';')[0]!;
    assert.deepEqual(await (await fetch(origin+'/im/api/session',{headers:{cookie:restoredCookie}})).json(),member);
    const reopened=await (await openRoom(restoredCookie)).json() as {room:typeof room};
    assert.equal(reopened.room.id,room.id);
    assert.equal(reopened.room.title,'Actual project');
    assert.equal((await send(restoredCookie)).status,200);
    const messages=await (await fetch(origin+'/im/api/rooms/'+room.id+'/messages',{headers:{cookie:restoredCookie}})).json() as {messages:{body:string}[]};
    assert.equal(messages.messages[0]!.body,body);
    assert.equal(messages.messages.length,1,'an uncertain submission must not duplicate after session recovery');
    const storage=openTestSqlite(join(home,'server','server.sqlite'));
    storage.prepare('UPDATE mw_sessions SET expires_at=0 WHERE member_id=?').run(member.member.id);storage.close();
    const expired=await connect(restoredCookie,'actual-project',token);
    assert.equal(expired.status,200);
    const nextCookie=expired.headers.get('set-cookie')!.split(';')[0]!;
    assert.deepEqual(await (await fetch(origin+'/im/api/session',{headers:{cookie:nextCookie}})).json(),member);
    const sameName=await person('Alice');
    assert.equal((await connect(sameName,'actual-project',token)).status,403,'display name does not authorize recovery');
    assert.equal((await fetch(origin+'/im/api/projects/actual-project/room',{method:'POST',headers:{cookie:sameName,origin,'Content-Type':'application/json'},body:'{}'})).status,403);
    // W5-13-11: a catalog that cannot be read is the service's failure (500), not a project the caller may not join (403);
    // a project it does not have stays a 403, and the next connection is served.
    im.stop();im.close();im=createLocalImServer(home,async id=>{if(id==='broken-project')throw Object.assign(new Error('database disk image is malformed'),{code:'ERR_SQLITE_CORRUPT'});return id==='actual-project'?{id,title:'Actual project'}:null;});
    const broken=await connect(nextCookie,'broken-project',token);
    assert.equal(broken.status,500);
    const failure = await broken.json() as { code: string; text_key: string };
    assert.equal(failure.code, 'im.server.catalog_unavailable');
    assert.equal(failure.text_key, 'common.error.internal');
    assert.equal((await connect(nextCookie,'forged-project',token)).status,403);
    assert.equal((await connect(nextCookie,'actual-project',token)).status,200);

  }finally{im.stop();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));im.close();await rm(home,{recursive:true,force:true});}
});

// Home data registration (docs/system/HOME-DATA.md, 3.4): the discussion tab's database is user content, so whatever the
// local mount writes into a Home must sit under a directory that `uninstall --purge-user-data` covers.
test('the local discussion mount writes only server/server.sqlite into a Home, and that directory is purge-covered',async()=>{
  const home=await mkdtemp(join(tmpdir(),'molis-im-registration-'));
  const im=createLocalImServer(home);
  let origin='';
  const server=http.createServer(async(req,res)=>{
    if(!await im.handle(req,res,new URL(req.url!,origin),origin)){res.writeHead(404);res.end();}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  try{
    assert.equal((await fetch(origin+'/im/api/session')).status,200);
    assert.equal((await stat(join(home,'server','server.sqlite'))).isFile(),true);
    const created=await readdir(home);
    assert.deepEqual(created,['server']);
    for(const directory of created)assert.ok(homeStores().get(directory),`${directory}/ is written by the discussion mount but not registered for uninstall --purge-user-data`);
  }finally{im.stop();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));im.close();await rm(home,{recursive:true,force:true});}
});

// UPP-31 R21 (batch 108): the personal space keeps the right panel's discussion. On the real Host it is the same IM as a project's: the
// person connects with the Host's credential, the space's room is a group whose only member is them, and what they post is kept once.
// No "talking to yourself" special case: another session is refused as it is in a project.
test('UPP-31 R21 the personal space\'s right-panel discussion is a group of one on the real Host: connect, open the room, post, read back',async t=>{
  const {origin,token}=await serveHomeRuntime(t);
  const session=async(name:string)=>{
    const opened=await fetch(origin+'/im/api/session');const cookie=opened.headers.get('set-cookie')!.split(';')[0]!;
    await fetch(origin+'/im/api/session',{method:'POST',headers:{cookie,origin,'Content-Type':'application/json'},body:JSON.stringify({display_name:name,client_id:randomUUID()})});return cookie;
  };
  const connect=(cookie:string,credential?:string)=>fetch(origin+`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/im/connect`,{method:'POST',headers:{cookie,origin,'Content-Type':'application/json','x-molis-work-control-token':credential??'','x-molis-work-idempotency-key':randomUUID()},body:'{}'});
  const me=await session('Me'),other=await session('Other');
  assert.equal((await connect(me)).status,403,'without the Host\'s credential nobody joins');
  assert.equal((await connect(me,token)).status,200);
  const opened=await fetch(origin+`/im/api/projects/${PERSONAL_SPACE_PROJECT_ID}/room`,{method:'POST',headers:{cookie:me,origin,'Content-Type':'application/json'},body:'{}'});
  assert.equal(opened.status,200);
  const {room}=await opened.json() as {room:{id:string;project_id:string;member_count:number}};
  assert.equal(room.project_id,PERSONAL_SPACE_PROJECT_ID);
  assert.equal(room.member_count,1,'its only member is the person');
  const post=(cookie:string,clientId:string,body:string)=>fetch(origin+'/im/api/rooms/'+room.id+'/messages',{method:'POST',headers:{cookie,origin,'Content-Type':'application/json'},body:JSON.stringify({client_id:clientId,body})});
  const once=randomUUID();
  assert.equal((await post(me,once,'记一下：周五前回邮件')).status,200);
  assert.equal((await post(me,once,'记一下：周五前回邮件')).status,200,'the same submission again is the same message');
  const read=await (await fetch(origin+'/im/api/rooms/'+room.id+'/messages',{headers:{cookie:me}})).json() as {messages:{body:string}[]};
  assert.deepEqual(read.messages.map(message=>message.body),['记一下：周五前回邮件']);
  assert.equal((await fetch(origin+'/im/api/rooms/'+room.id,{headers:{cookie:other}})).status,403,'another session does not read it');
  assert.equal((await post(other,randomUUID(),'插话')).status,403,'nor post in it');
  assert.equal((await connect(other,token)).status,403,'nor take the person\'s place with the credential');
});
