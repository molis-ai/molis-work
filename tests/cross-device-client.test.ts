import assert from 'node:assert/strict';
import test from 'node:test';
import { fillMessage } from '@molis-ai/molis-work-plugin-sdk';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const source=readFileSync(new URL('../modules/local-collab/public/client.js',import.meta.url),'utf8');
const projection={project:{id:'a',title:'Private project',role:'owner'},items:[{item_id:'goal',title:'Private goal',summary:'Confidential progress',status:'open',can_record:true}],artifacts:[],members:[]};
const response=(body:unknown,status=200)=>({ok:status===200,status,json:async()=>body});
async function client(lang='en',search=''){
  const elements=new Map<string,any>();
  const localStorage:any={};
  Object.defineProperties(localStorage,{
    getItem:{value:(key:string)=>localStorage[key]??null},
    setItem:{value:(key:string,value:string)=>{localStorage[key]=value;}},
    removeItem:{value:(key:string)=>{delete localStorage[key];}},
  });
  const streams:any[]=[];
  class Events {
    listeners=new Map<string,()=>unknown>();closed=false;
    constructor(){streams.push(this);}
    close(){this.closed=true;}
    addEventListener(name:string,listener:()=>unknown){this.listeners.set(name,listener);}
    fire(name:string){return this.listeners.get(name)?.();}
  }
  const element=(id:string)=>{if(!elements.has(id))elements.set(id,{hidden:true,textContent:'',innerHTML:'',replaceChildren(){this.textContent='';this.innerHTML='';}});return elements.get(id);};
  const projects=['a','b'].map(project=>({
    dataset:{project},attributes:new Map<string,string>(),
    setAttribute(name:string,value:string){this.attributes.set(name,value);},
    removeAttribute(name:string){this.attributes.delete(name);},
  }));
  element('projects').querySelectorAll=()=>projects;
  const packRaw=readFileSync(new URL('../apps/workbench/resources/locales/'+lang+'.json',import.meta.url),'utf8');
  const pack=JSON.parse(packRaw) as {messages:Record<string,string>};
  element('continuity-words').textContent=packRaw;
  const listeners=new Map<string,(event:any)=>Promise<void>>();
  const windowListeners=new Map<string,Array<()=>Promise<void>|void>>();
  let fetcher: (...args:any[])=>unknown=async()=>response({member:null});
  const context=createContext({fillMessage,document:{documentElement:{lang,dataset:{intl:lang}},getElementById:element,addEventListener:listeners.set.bind(listeners),activeElement:null,createElement:(tag:string)=>({tag,textContent:''})},window:{addEventListener(name:string,fn:()=>Promise<void>|void){windowListeners.set(name,[...(windowListeners.get(name)??[]),fn]);}},location:{search},URLSearchParams,EventSource:Events,localStorage,structuredClone,fetch:(...args:any[])=>fetcher(...args)});
  runInContext(source,context);await new Promise(resolve=>setImmediate(resolve));
  if(!search)runInContext("session={member:{id:'member',display_name:'Member'},projects:[{id:'a',title:'Project'}],devices:[]}",context);
  return {context,element,projects,localStorage,streams,words:pack.messages,listeners,windowListeners,fetch(fn:typeof fetcher){fetcher=fn;},run:(code:string)=>runInContext(code,context)};
}

for(const lang of ['zh','en','ja']){
  test(`continuity refusals use ${lang} words, never server or browser diagnostics`,async()=>{
    const c=await client(lang);
    const raw='Internal diagnostic /private/project';
    const login=()=>c.listeners.get('submit')!({preventDefault(){},target:{id:'login-form',querySelector:()=>null}});
    // Unkeyed server error strings never leak raw diagnostics: they fall back to status-class common.error.* words.
    for(const [code,status,key] of [
      ['im.identity.code_invalid',401,'common.error.forbidden'],
      ['im.invalid_input',400,'common.error.invalid'],
      ['im.server.too_large',413,'common.error.too-large'],
      ['im.server.rate_limited',429,'common.error.rate-limited'],
      ['im.unknown',429,'common.error.rate-limited'],
      ['constructor',400,'common.error.invalid'],
      ['im.unknown',500,'common.error.unavailable'],
      [undefined,429,'common.error.rate-limited'],
    ] as const){
      c.fetch(()=>response({code,error:raw},status));
      await login();
      assert.equal(c.element('notice').textContent,c.words[key],String(code));
      assert.ok(!c.element('notice').textContent.includes(raw));
    }
    // Keyed server refusals surface the server-localized text, recovery hint, and call_id without leaking raw paths.
    c.fetch(()=>response({code:'im.identity.code_invalid',text_key:'workbench.local-collab.error.code-expired',error:c.words['workbench.local-collab.error.code-expired'],recovery:'reconnect',call_id:'abcdef123456'},401));
    await login();
    assert.ok(c.element('notice').textContent.includes(c.words['workbench.local-collab.error.code-expired']));
    assert.ok(c.element('notice').textContent.includes(c.words['common.recovery.reconnect']));
    assert.ok(c.element('notice').textContent.includes('abcdef12'));
    c.fetch(()=>response({code:'im.identity.unauthenticated',text_key:'workbench.local-collab.error.device-required',error:c.words['workbench.local-collab.error.device-required']},401));
    await c.listeners.get('click')!({target:{closest:()=>({id:'pair',dataset:{}})}});
    assert.equal(c.element('notice').textContent,c.words['workbench.local-collab.error.device-required']);
    c.fetch(()=>response({code:'im.continuity.progress_unavailable',text_key:'workbench.local-collab.error.progress-unavailable',error:c.words['workbench.local-collab.error.progress-unavailable']},503));
    await c.run("loadProject('a')");
    assert.equal(c.element('notice').textContent,c.words['workbench.local-collab.error.progress-unavailable']);
    c.fetch(()=>{throw new TypeError(raw);});
    await c.run('start()');
    assert.equal(c.element('notice').textContent,c.words['common.error.unavailable']);
  });

  test(`continuity shows the ${lang} availability and actual package omissions even if the download is canceled`,async()=>{
    const c=await client(lang);
    const artifact={title:'Shared',version:7,plugin_id:'not-for-display',availability:'unavailable',content:''};
    c.fetch(()=>response({...projection,items:[],artifacts:[artifact]}));
    await c.run("loadProject('a')");
    assert.equal(c.element('scope').hidden,false);
    assert.equal(c.element('items').innerHTML,'');
    const preview=c.element('artifacts').innerHTML;
    assert.ok(preview.includes(c.words['workbench.local-collab.continuity.plugin-required'])&&!preview.includes(artifact.plugin_id));
    const omitted={...artifact,content:{kind:'unavailable',reason:'too_large'}};
    c.fetch(()=>response({artifacts:[omitted,{...artifact,content:{kind:'json'}}]}));
    const lines:string[]=[];
    c.element('notice').replaceChildren=(...children:{textContent:string}[])=>lines.push(...children.map(child=>child.textContent));
    let requested=false;
    Object.assign(c.context,{Blob,URL});
    c.context.document.createElement=(tag:string)=>tag==='a'?{click:()=>{requested=true;}}:{textContent:''};
    await c.listeners.get('click')!({target:{closest:()=>({id:'export',dataset:{}})}});
    assert.ok(requested);
    assert.deepEqual(lines,[c.words['workbench.local-collab.continuity.export-saved'],c.words['workbench.local-collab.continuity.export-scope'],fillMessage(c.words['workbench.local-collab.continuity.export-too-large'],{title:'Shared',version:7})]);
  });

  test(`continuity preview uses the ${lang} sample member throughout`,async()=>{
    const c=await client(lang,'?preview');
    assert.equal(c.element('scope').hidden,true);
    assert.ok(c.element('items').innerHTML.includes(c.words['workbench.local-collab.continuity.sync-hint']));
    const member=c.words['workbench.local-collab.continuity.demo-member'];
    assert.equal(c.element('identity').textContent,member);
    assert.ok(c.element('members').innerHTML.includes(member));
    assert.ok(c.element('items').innerHTML.includes(fillMessage(c.words['workbench.local-collab.continuity.next-line'],{actor:member,step:c.words['workbench.local-collab.continuity.demo-next']})));
  });
}

test('a non-JSON access refusal still clears private content and drafts',async()=>{
  const c=await client();
  c.fetch(()=>response(projection));await c.run("loadProject('a')");
  c.run("savePending([{command_id:'draft',project_id:'a'}])");
  c.fetch(()=>({ok:false,status:403,json:async()=>{throw new SyntaxError('Internal diagnostic');}}));
  await c.run("loadProject('a')");
  assert.equal(c.element('notice').textContent,c.words['workbench.local-collab.continuity.access-expired']);
  assert.equal(c.element('items').innerHTML,'');
  assert.equal(c.localStorage['molis-continuity:member'],undefined);
});

test('a refused update explains the cause and keeps the draft until access is revoked',async()=>{
  const c=await client();
  c.fetch(()=>response(projection));await c.run("loadProject('a')");
  c.run("savePending([{command_id:'draft',project_id:'a',item_id:'goal',summary:'Unsent'}])");
  c.fetch(()=>response({code:'im.server.too_large',error:'Internal diagnostic'},413));
  await c.run('send(pending()[0])');
  assert.equal(c.element('notice').textContent,c.words['common.error.too-large']);
  assert.equal(c.run('pending()[0].summary'),'Unsent');
  // One item not shared with this person is not a revoked membership: the draft and the session stay.
  c.fetch(()=>response({code:'im.continuity.item_denied',text_key:'workbench.local-collab.error.item-denied',error:c.words['workbench.local-collab.error.item-denied']},403));
  await c.run('send(pending()[0])');
  assert.equal(c.element('notice').textContent,c.words['workbench.local-collab.error.item-denied']);
  assert.equal(c.run('pending()[0].summary'),'Unsent');
  c.fetch(()=>response({code:'im.identity.forbidden',error:'Internal diagnostic'},403));
  await c.run('send(pending()[0])');
  assert.equal(c.element('notice').textContent,c.words['workbench.local-collab.continuity.revoked-update']);
  assert.equal(c.localStorage['molis-continuity:member'],undefined);
});

test('P3-03: unconfirmed drafts offer check-latest instead of blind retry and online never auto-replays them',async()=>{
  const c=await client('en');
  const requests:string[]=[];
  c.fetch((url:string)=>{requests.push(url);return response(projection);});
  await c.run("loadProject('a')");
  c.run("savePending([{command_id:'draft',project_id:'a',item_id:'goal',summary:'Unsent',conflict:false}])");
  c.run('render()');
  assert.ok(c.element('items').innerHTML.includes('data-check-latest'));
  assert.ok(!c.element('items').innerHTML.includes('data-retry="draft"'));
  requests.length=0;
  c.fetch((url:string)=>{requests.push(url);return response({member:{id:'member',display_name:'Member'},projects:[{id:'a',title:'Project'}],devices:[]});});
  for(const fn of c.windowListeners.get('online')??[]) await fn();
  assert.ok(!requests.some(url=>url.includes('/progress')),'online event must never auto-replay unconfirmed updates');
});

test('late project and save responses cannot restore private content after logout or access revocation',async()=>{
  const c=await client();
  let finish!:(value:unknown)=>void;c.fetch(()=>new Promise(resolve=>finish=resolve));
  const loading=c.run("loadProject('a')");c.run('clearPrivate()');finish(response(projection));await loading;
  assert.equal(c.element('workspace').hidden,true);assert.equal(c.element('items').innerHTML,'');
  c.run("session={member:{id:'member',display_name:'Member'}};savePending([{command_id:'command',project_id:'a'}])");
  const saving=c.run("send({command_id:'command',project_id:'a'})");c.run('clearPrivate()');finish(response({saved:true}));await saving;
  assert.equal(c.element('workspace').hidden,true);assert.equal(c.localStorage['molis-continuity:member'],undefined);
});

test('project switching ignores an earlier response while applying the current response',async()=>{
  const c=await client(),replies=new Map<string,(value:unknown)=>void>();
  c.fetch((url:string)=>new Promise(resolve=>replies.set(url,resolve)));
  const a=c.run("loadProject('a')"),b=c.run("loadProject('b')");
  replies.get('/continuity/api/projects/b')!(response({...projection,project:{...projection.project,id:'b',title:'Current project'}}));await b;
  replies.get('/continuity/api/projects/a')!(response(projection));await a;
  assert.deepEqual(c.projects.map(button=>button.attributes.get('aria-current')),[undefined,'page']);
  assert.equal(c.element('project-title').textContent,'Current project');assert.equal(c.element('workspace').hidden,false);
});

test('SSE reconnect denial clears private state; an ordinary network failure retains the draft',async()=>{
  const c=await client();c.fetch(async()=>response(projection));await c.run("loadProject('a');");
  c.run("savePending([{command_id:'draft',project_id:'a',summary:'Unsent'}])");
  c.fetch(async()=>{throw Error('offline');});await c.streams[0].fire('error');
  assert.equal(c.element('workspace').hidden,false);assert.match(c.localStorage['molis-continuity:member'],/Unsent/);
  c.fetch(async()=>response({error:'Access revoked'},403));await c.streams[0].fire('error');
  assert.equal(c.element('workspace').hidden,true);assert.equal(c.element('items').innerHTML,'');assert.equal(c.localStorage['molis-continuity:member'],undefined);assert.equal(c.streams[0].closed,true);
});
