import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import http from 'node:http';
import {mkdtemp,readdir,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import { openTestSqlite } from '@molis-ai/molis-work-test-kit/sqlite';
import {createLocalImServer,type DiscussionAccount} from '../apps/local-host/dist/im-server.js';
import {installHostUiText} from '@molis-ai/molis-work-app-local-host';
import {authorizeLocalWebRequest, homeStores} from '@molis-ai/molis-work-app-local-host/testing';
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

/** The local mount behind the same request guard as the workbench. A browser is its cookies; `connect` is what a workbench page asks first. */
async function serveDiscussion(t:TestContext,account?:DiscussionAccount){
  const home=await mkdtemp(join(tmpdir(),'molis-im-operator-')),token='isolated-operator-test-token',mutations=new Map();
  const im=createLocalImServer(home,async id=>({id,title:id}),undefined,undefined,false,account);
  let origin='';
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url!,origin);
    if(!authorizeLocalWebRequest(req,res,url,token,mutations))return;
    if(!await im.handle(req,res,url,origin)){res.writeHead(404);res.end();}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  t.after(async()=>{im.stop();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));im.close();await rm(home,{recursive:true,force:true});});
  const browser=()=>{
    let cookie='';
    const send=async(path:string,init:RequestInit={})=>{
      const response=await fetch(origin+path,{...init,headers:{cookie,origin,'Content-Type':'application/json',...init.headers}});
      cookie=response.headers.get('set-cookie')?.split(';')[0]??cookie;
      return response;
    };
    const post=(path:string,body:unknown={},headers:Record<string,string>={})=>send(path,{method:'POST',body:JSON.stringify(body),headers});
    return {
      connect:async(project:string,credential=token)=>(await post(`/projects/${project}/api/im/connect`,{},{'x-molis-work-control-token':credential,'x-molis-work-idempotency-key':randomUUID()})).status,
      name:async(display_name:string)=>assert.equal((await post('/im/api/session',{display_name,client_id:randomUUID()})).status,200),
      member:async()=>(await (await send('/im/api/session')).json() as {member:{id:string;display_name:string}|null}).member,
      room:async(project:string)=>(await post(`/im/api/projects/${project}/room`)).status,
    };
  };
  const database=()=>{const storage=openTestSqlite(join(home,'server','server.sqlite'));t.after(()=>storage.close());return storage;};
  return {browser,database};
}

test('the person who owns this machine\'s discussions is the same member in any browser and in a project never opened before',async t=>{
  const {browser,database}=await serveDiscussion(t);
  const usual=browser();
  assert.equal(await usual.connect('first'),200);
  assert.equal(await usual.member(),null,'on a machine nobody has used yet, the person is asked for a name');
  await usual.name('Lee');
  assert.equal(await usual.connect('first'),200);
  const lee=await usual.member();
  assert.equal(lee?.display_name,'Lee');

  const other=browser();
  assert.equal(await other.connect('second',''),403,'without the control token nobody is recognised');
  assert.equal(await other.member(),null);
  assert.equal(await other.connect('second'),200);
  assert.deepEqual(await other.member(),lee,'another browser, or the desktop app, is not asked for a name again');
  for(const project of ['second','first'])assert.equal(await other.room(project),200,project+' opens');

  const db=database();
  db.prepare('UPDATE mw_sessions SET expires_at=0').run();
  assert.equal(await usual.connect('third'),200);
  assert.deepEqual(await usual.member(),lee,'nor after the old session ran out');
  for(const project of ['third','second','first'])assert.equal(await usual.room(project),200,project+' opens');
  assert.deepEqual(db.prepare('SELECT id,display_name FROM mw_members').all().map(row=>({...row as object})),[lee],'one person, one member');
});

test('someone invited is never taken for this machine\'s owner, and does not become a second one',async t=>{
  const {browser,database}=await serveDiscussion(t);
  // The colleague is the older member, and can reach the project: neither makes them the owner.
  const colleague=browser(),usual=browser();
  await colleague.member();await colleague.name('Kim');
  await usual.member();await usual.name('Lee');
  assert.equal(await usual.connect('first'),200);
  const kim=await colleague.member(),lee=await usual.member(),db=database();
  db.prepare("INSERT INTO mw_access VALUES ('first',?,'editor')").run(kim!.id);
  assert.equal(await colleague.connect('first'),200,'they keep what they were invited to');

  const fresh=browser();
  assert.equal(await fresh.connect('second'),200);
  assert.deepEqual(await fresh.member(),lee);
  assert.equal(await colleague.connect('third'),403);
  assert.equal((await colleague.member())?.id,kim!.id,'they stay who they are');
  assert.equal(db.prepare("SELECT 1 FROM mw_projects WHERE id='third'").get(),undefined,'nothing is registered in their name');
  assert.equal(await usual.connect('third'),200);
});

test('where one person already became two owners, opening a new project adds no third and changes neither',async t=>{
  const {browser,database}=await serveDiscussion(t);
  const one=browser();
  await one.member();await one.name('Lee');
  assert.equal(await one.connect('first'),200);
  const two=browser();
  await two.member();await two.name('Lee again');
  const lee=await one.member(),again=await two.member(),db=database();
  db.prepare("INSERT INTO mw_projects VALUES ('second','second',?,'{}')").run(again!.id);
  db.prepare("INSERT INTO mw_access VALUES ('second',?,'owner')").run(again!.id);

  const fresh=browser();
  assert.equal(await fresh.connect('third'),200);
  assert.deepEqual(await fresh.member(),lee,'the owner of the first project');
  assert.equal(await two.connect('fourth'),200,'each keeps opening projects as before');
  const owners=db.prepare('SELECT id,owner_id FROM mw_projects ORDER BY id').all().map(row=>({...row as object}));
  assert.deepEqual(owners,[{id:'first',owner_id:lee!.id},{id:'fourth',owner_id:again!.id},{id:'second',owner_id:again!.id},{id:'third',owner_id:lee!.id}]);
});

test('signed in, the person is never asked for a name: they go by their account, in any browser and whatever a browser was used for before',async t=>{
  const account:{name():string|undefined;own:boolean}={name:()=>'Lee',own:true};
  const {browser,database}=await serveDiscussion(t,account);
  const usual=browser();
  assert.equal(await usual.connect('first',''),403,'signing in does not stand in for the control token');
  assert.equal(await usual.member(),null);
  assert.equal(await usual.connect('first'),200);
  const lee=await usual.member();
  assert.equal(lee?.display_name,'Lee');
  assert.equal(await usual.room('first'),200);

  // Used for another name before, such as from an invitation: at this workbench it is the person signed in.
  const used=browser();
  await used.member();await used.name('Kim');
  assert.equal(await used.connect('first',''),403);
  assert.equal((await used.member())?.display_name,'Kim','without the control token nothing changes hands');
  assert.equal(await used.connect('first'),200);
  assert.deepEqual(await used.member(),lee);
  assert.equal(await used.room('first'),200);
  assert.equal(await used.connect('second'),200);
  assert.deepEqual(await used.member(),lee);

  account.name=()=>undefined;
  const late=browser();
  await late.member();await late.name('Kim');
  for(const project of ['first','third'])assert.equal(await late.connect(project),403,'once signed out, a browser keeps to whom it was used for');
  assert.equal((await late.member())?.display_name,'Kim');

  account.name=()=>'Lee Chen';
  assert.equal(await usual.connect('second'),200);
  assert.deepEqual(await usual.member(),{id:lee!.id,display_name:'Lee Chen'},'the account was renamed, and it is still the same member');
  assert.deepEqual(database().prepare('SELECT DISTINCT owner_id FROM mw_projects').all().map(row=>({...row as object})),[{owner_id:lee!.id}]);
});

test('signed in, one person who became two owners opens the projects of both from one browser, and nothing said is changed',async t=>{
  const signedIn={name:()=>'Lee',own:true};
  const {browser,database}=await serveDiscussion(t,signedIn);
  const usual=browser();
  assert.equal(await usual.connect('old'),200);
  const lee=await usual.member(),storage=database(),again=randomUUID();
  storage.prepare('INSERT INTO mw_members VALUES (?,?)').run(again,'Lee again');
  storage.prepare("INSERT INTO mw_projects VALUES ('new','new',?,'{}')").run(again);
  storage.prepare("INSERT INTO mw_access VALUES ('new',?,'owner')").run(again);
  for(const [project,id] of [['new',again],['old',lee!.id],['new',again]] as const){
    assert.equal(await usual.connect(project),200,project);
    assert.deepEqual(await usual.member(),{id,display_name:'Lee'},'the owner of '+project+', by the one name');
    assert.equal(await usual.room(project),200,project+' opens');
  }
  assert.deepEqual(storage.prepare('SELECT id,owner_id FROM mw_projects ORDER BY id').all().map(row=>({...row as object})),[{id:'new',owner_id:again},{id:'old',owner_id:lee!.id}]);
  assert.equal(await usual.connect('third'),200);
  assert.equal((await usual.member())?.id,again,'a project opened for the first time goes to whom they are now');
});

test('in the device\'s own space, which every account on it shares, whoever signs in opens the discussions and renames nobody',async t=>{
  const shared={name:()=>'Lee',own:false};
  const {browser}=await serveDiscussion(t,shared);
  // A name typed here before anyone opened a discussion is not whom the discussions are kept under.
  const usual=browser();
  await usual.member();await usual.name('Old name');
  assert.equal(await usual.connect('first'),200);
  const lee=await usual.member();
  assert.equal(lee?.display_name,'Lee');
  shared.name=()=>'Kim';
  const next=browser();
  for(const project of ['first','second']){
    assert.equal(await next.connect(project),200);
    assert.deepEqual(await next.member(),lee,'what Lee said there still goes by their name');
  }
});

test('a project deleted for good takes its whole discussion with it, and another project\'s stays as it was',async t=>{
  const f=await serveHomeRuntime(t),gone=(await f.project('要删除的项目')).project_id,kept=(await f.project('留下的项目')).project_id;
  const opened=await fetch(f.origin+'/im/api/session'),cookie=opened.headers.get('set-cookie')!.split(';')[0]!;
  const api=async(path:string,body?:object)=>{
    const response=await f.request('/im/api'+path,{headers:{cookie},...(body?{method:'POST',body:{client_id:randomUUID(),...body}}:{})});
    return {status:response.status,body:await response.json() as Record<string,any>};
  };
  const connect=async(project:string)=>(await f.request(`/projects/${project}/api/im/connect`,{method:'POST',body:{},headers:{cookie}})).status;
  await api('/session',{display_name:'Lee'});
  /** Everything a discussion can hold, said in words of its own. */
  const talk=async(project:string,word:string)=>{
    assert.equal(await connect(project),200);
    const room=(await api(`/projects/${project}/room`,{})).body.room.id as string,base=`/rooms/${room}`;
    const said=(await api(`${base}/messages`,{body:`${word} asked`,excerpts:[{text:`${word} taken`,source:{kind:'none'}}]})).body.message.id as string;
    const thread=(await api(`${base}/threads`,{title:`${word} topic`,source_message_id:said})).body.thread.id as string;
    const reply=(await api(`${base}/threads/${thread}/messages`,{body:`${word} answered`,quote_id:said})).body.message.id as string;
    await api(`${base}/threads/${thread}/share`,{message_id:reply});
    const first=(await api(`${base}/threads/${thread}/conclusions`,{body:`${word} settled`,open:false,source_ids:[reply]})).body.message.id as string;
    assert.equal((await api(`${base}/threads/${thread}/conclusions`,{body:`${word} settled again`,open:false,source_ids:[reply],revises_id:first})).status,200);
    // Once with nothing of the topic read yet, once in the topic: each receipt names it in a place of its own.
    for(const message_id of [said,first])assert.equal((await api(`${base}/read`,{message_id})).status,200);
    return {base,names:[project,room,thread,said,reply,first,word]};
  };
  const lost=await talk(gone,'Harbour'),held=await talk(kept,'Meadow');
  const database=()=>openTestSqlite(join(f.home,'server','server.sqlite'));
  const db=database();
  const owner=(db.prepare('SELECT owner_id FROM mw_projects WHERE id=?').get(gone) as {owner_id:string}).owner_id;
  db.prepare('INSERT INTO mw_codes(hash,kind,member_id,project_id,role,expires_at) VALUES (?,?,?,?,?,?)').run('invited','project',owner,gone,'editor',Date.now()+60_000);
  db.close();
  /** The tables with a row that names anything of a discussion: read from the database itself, so a table added later is looked at too. */
  const tracesOf=(names:readonly string[])=>{
    const db=database();
    try{
      const tables=(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[]).map(({name})=>name);
      assert.deepEqual(db.pragma('foreign_key_check'),[],'nothing is left pointing at what is gone');
      return Object.fromEntries(tables.map(table=>[table,db.prepare(`SELECT * FROM ${table}`).all().filter(row=>{const text=JSON.stringify(row);return names.some(name=>text.includes(name));}).length]).filter(([,rows])=>rows));
    }finally{db.close();}
  };
  const before=tracesOf(held.names),read=async()=>(await api(`${held.base}/conclusions`)).body,settled=await read();
  assert.deepEqual(Object.keys(tracesOf(lost.names)),['im_conclusion_sources','im_conclusions','im_message_excerpts','im_messages','im_read_positions','im_receipts','im_rooms','im_thread_context','im_threads','mw_access','mw_codes','mw_events','mw_projects']);

  const scope=await (await f.request(`/api/settings/projects/${gone}/delete-scope`)).json() as {owners:{owner_id:string;label:string}[]};
  assert.ok(scope.owners.find(({owner_id})=>owner_id==='discussion')?.label,'the person is told that the discussion goes');
  const deleted=await (await f.request(`/api/settings/projects/${gone}/delete`,{method:'POST',body:{delete_confirmed:true,idempotency_key:randomUUID()}})).json() as {deletion:{owner_steps:{owner_id:string;state:string}[]}};
  assert.equal(deleted.deletion.owner_steps.find(({owner_id})=>owner_id==='discussion')?.state,'complete');

  assert.deepEqual(tracesOf(lost.names),{});
  assert.deepEqual(tracesOf(held.names),before,'the other project keeps every row');
  assert.deepEqual(await read(),settled);
  // A window still open on it can neither read it nor write in it, and it does not come back.
  assert.equal((await api(`${lost.base}/messages`)).status,403);
  assert.equal((await api(`${lost.base}/messages`,{body:'too late'})).status,403);
  assert.equal(await connect(gone),403);
  assert.equal((await api(`/projects/${gone}/room`,{})).status,403);
  assert.deepEqual((await api('/rooms')).body.rooms.map(({project_id}:{project_id:string})=>project_id),[kept]);
  assert.deepEqual(tracesOf(lost.names),{});
  assert.equal((await api('/session')).body.member.display_name,'Lee','the person stays who they are');
});
