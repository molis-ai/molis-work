import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BUILTIN_PLUGIN_CATALOG} from '@molis-ai/molis-work-app-workbench';
import {PersonalSync,syncNamespace,type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace} from '@molis-ai/molis-work-storage';
import {openGoalBrowser} from './fixtures/goal-browser.js';
import {seedBoard} from './fixtures/goal-application.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {syncOwnerPair} from './fixtures/runtime-personal-sync.js';
import {syncRoundResponse} from './fixtures/sync-round.js';

test('T6 HTTP status and cursor pages after Runtime value authorization changes', {timeout:60000}, async () => {
  const {stdout} = await promisify(execFile)(process.execPath, ['tests/fixtures/sync-visibility-poll.mjs'], {env:{...process.env,MOLIS_TEST_SYNC_HTTP:'1'}});
  const result = JSON.parse(stdout);
  assert.deepEqual(result.opens, [0,0]);
  assert.deepEqual(result.counts, [220,165]);
  assert.deepEqual(result.pagesAfterRevocation, [100,65]);
});

test('T6 settings keeps an expanded history across a shared SSE notification and rejects a late partition page', {timeout:60000}, async t => {
  const browser = await openGoalBrowser(t, 'empty', seedBoard);
  if (!browser) return;
  await browser.command('Page.addScriptToEvaluateOnNewDocument', {source: `(() => {
    const original = window.fetch.bind(window);
    const selection = {plugin_id:'system.test',publisher_id:'molis',publisher_signature:'demo',collection_id:'items',schema_version:1};
    const item = key => ({key,reason:key});
    window.statusReads = 0; window.pageQueries = [];window.wakes=[];
    let seq=0;
    const stream=new ReadableStream({start(controller){
      window.syncHint=()=>{
        const [epoch,start]=(document.querySelector('meta[name="molis-work-event-cursor"]')?.content||'test:0').split(':');
        seq=Math.max(seq,Number(start))+1;
        controller.enqueue(new TextEncoder().encode('id: '+epoch+':'+seq+'\\nevent: sync.status\\ndata: '+JSON.stringify({kind:'sync.status',partition_id:null,seq})+'\\n\\n'));
      };
    }});
    window.fetch = async (input, init) => {
      const url = new URL(String(input), location.href);
      if(url.pathname==='/api/events')return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
      if(url.pathname==='/api/sync/wake'){window.wakes.push(JSON.parse(init.body).reason);return Response.json({available:true});}
      if (url.pathname === '/api/sync' && !url.search) {
        window.statusReads++;
        return Response.json({available:true,device:{automatic:false},policy:{spaceId:'demo',revision:1,selections:[selection]},progress:{selected:1},unavailable:[],
          collections:[{selection,title:'Records',pending:window.statusReads,decisionCount:101,waitingCount:0,conflicts:[item('first')],failures:[],
            partitions:[{id:'a',title:'A'},{id:'b',title:'B'}],nextConflict:{key:'first',waiting:false,snapshot:'snap'}}]});
      }
      if (url.pathname !== '/api/sync/conflicts') return original(input, init);
      const query = Object.fromEntries(url.searchParams);
      window.pageQueries.push(query);
      if (query.partition === 'a') await new Promise(resolve => window.releaseFirst = resolve);
      return Response.json({conflicts:[item(query.after ? 'last' : query.partition)],nextConflict:query.after ? null : {key:query.partition,waiting:false,snapshot:'version'}});
    };
  })()`}, browser.sessionId);
  await browser.navigate(() => browser.command('Page.navigate', {url:browser.origin+'/settings/sync'}, browser.sessionId));
  await browser.waitFor("!!document.querySelector('[data-sync-conflicts] select')");
  await browser.evaluate("window.input=document.querySelector('[data-collection]');document.querySelector('[data-sync-history] details').open=true;window.initialReads=window.statusReads");
  await browser.evaluate("window.begin=performance.now();window.syncHint()");
  await browser.waitFor('window.statusReads>window.initialReads');
  assert.ok(await browser.evaluate<boolean>("performance.now()-window.begin<500"),'SYNC-PERF-02 shared SSE drives a prompt status read');
  await browser.evaluate("for(let n=0;n<10;n++)window.dispatchEvent(new Event('focus'))");
  await browser.waitFor('window.wakes.length===1');
  assert.deepEqual(await browser.evaluate('window.wakes'),['focus']);
  assert.equal(await browser.evaluate("window.input===document.querySelector('[data-collection]') && document.querySelector('[data-sync-history] details').open"), true);
  await browser.evaluate("const s=document.querySelector('[data-sync-conflicts] select');s.value='a';s.dispatchEvent(new Event('change'));s.value='b';s.dispatchEvent(new Event('change'))");
  await browser.waitFor("document.querySelector('[data-sync-conflicts] code')?.textContent==='b'");
  await browser.evaluate("window.releaseFirst();new Promise(resolve => requestAnimationFrame(resolve))");
  assert.equal(await browser.evaluate("document.querySelector('[data-sync-conflicts] code')?.textContent"), 'b');
  await browser.evaluate(`(() => {
    const label = globalThis.t.text('workbench.settings-sync.load-more');
    const matches = [...document.querySelectorAll('[data-sync-conflicts] button')].filter(button => button.textContent.trim() === label);
    if (matches.length !== 1) throw new Error('Expected one conflict pagination button');
    matches[0].click();
  })()`);
  await browser.waitFor("document.querySelectorAll('[data-sync-conflicts] code').length===2");
  assert.deepEqual(await browser.evaluate("Array.from(document.querySelectorAll('[data-sync-conflicts] code'),el=>el.textContent)"), ['b','last']);
  const queries = await browser.evaluate<Record<string,string>[]>("window.pageQueries");
  assert.deepEqual(queries.map(({namespace,...query}) => query), [{partition:'a'},{partition:'b'},{partition:'b',after:'b',waiting:'false',snapshot:'version'}]);
});

test('PCSYNC-27 sync progress distinguishes unfinished work from a past successful connection',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window),selection={plugin_id:'36c0caec-8f06-4e7a-b6a8-e3842d06334e',publisher_id:'example',publisher_signature:'fixed',collection_id:'notes',schema_version:1};
    window.syncProgress={selected:1,pending:2,conflicts:1,waiting:1,failures:1,unavailable:1,complete:false};
    window.fetch=async(url,init)=>{
      if(new URL(String(url),location.href).pathname!=='/api/sync')return original(url,init);
      if(window.failSyncStatus)return Response.json({error:'synthetic status unavailable'},{status:503});
      return Response.json({available:true,device_label:'测试Mac',device:{automatic:false},policy:{spaceId:window.syncSpace||'progress-space',revision:1,selections:[selection]},running:false,error:null,lastSuccess:'2026-10-19T00:00:00.000Z',progress:window.syncProgress,collections:[{selection,title:'文档与文件夹',pending:2,decisionCount:0,waitingCount:0,conflicts:[],failures:[]}],unavailable:[]});
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
  await b.waitFor("document.querySelector('[data-sync-status]')?.textContent.includes('不可用集合 1')");
  assert.match(await b.evaluate<string>("document.querySelector('[data-sync-identity]').textContent"), /progress-space.*测试Mac/);
  const text=await b.evaluate<string>("document.querySelector('[data-sync-status]').textContent");
  for(const label of ['同步还没完成','待上传 2','冲突 1','等待关联资产 1','需要处理的资产 1','不可用集合 1','上次完成'])assert.ok(text.includes(label),label);
  assert.equal(await b.evaluate("document.querySelector('[data-sync-status]').dataset.syncComplete"),'false');
  await mkdir('.impeccable/qa/review',{recursive:true});
  for(const width of [1440,1024,390])for(const theme of ['light','dark']){
    await b.command('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false},b.sessionId);
    await b.evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}));document.querySelector('[data-sync-settings]').scrollIntoView({block:'start'})`);
    await b.waitFor(`document.documentElement.dataset.resolvedTheme===${JSON.stringify(theme)}`);
    assert.equal(await b.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
    const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);await writeFile('.impeccable/qa/review/sync-progress-'+width+'-'+theme+'.png',Buffer.from(shot.data,'base64'));
  }
  await b.evaluate("window.syncRow=document.querySelector('[data-sync-fields] input');document.querySelector('[data-sync-history] details').open=true;document.querySelector('[data-sync-reload]').click()");
  await b.waitFor("!document.querySelector('[data-sync-reload]').disabled");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-fields] input')===window.syncRow && document.querySelector('[data-sync-history] details').open"),true);
  await b.evaluate("window.syncSpace='other-space';window.syncProgress={selected:1,pending:0,conflicts:0,waiting:0,failures:0,unavailable:0,complete:true}");
  await b.click('[data-sync-reload]');await b.waitFor("document.querySelector('[data-sync-status]').dataset.syncComplete==='true'");
  assert.ok((await b.evaluate<string>("document.querySelector('[data-sync-status]').textContent")).includes('所选内容已同步至上次检查'));
  assert.match(await b.evaluate<string>("document.querySelector('[data-sync-identity]').textContent"), /other-space.*测试Mac/);
  await b.evaluate('window.failSyncStatus=true');await b.click('[data-sync-reload]');
  await b.waitFor("!document.querySelector('[data-sync-error]').hidden");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-status]').dataset.syncComplete"),'false','a failed status refresh must remove the old completed claim');
  assert.equal(await b.evaluate("document.querySelector('[data-sync-status]').textContent"),'同步暂时不可用');
});

test('sync settings: local space stays off and narrow layout remains usable',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
  await b.waitFor("document.querySelector('[data-sync-status]')?.textContent.includes('本地空间')");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-form]').hidden"),true);
  assert.equal(await b.evaluate("document.querySelector('[data-sync-tools]').hidden"),true,'local space exposes no cloud trash controls');
  await mkdir('.impeccable/qa/review',{recursive:true});
  for(const width of [1440,390]){
    await b.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false},b.sessionId);
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'),true);
    const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);
    await writeFile('.impeccable/qa/review/personal-sync-'+width+'.png',Buffer.from(shot.data,'base64'));
  }
});

test('sync settings: failed save retains selection and retry saves it',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window);
    const selection={plugin_id:'94020ba8-1177-4976-a21a-f2ee58b702e2',publisher_id:'molis',publisher_signature:'official-pages-binding',collection_id:'documents',schema_version:1};
    let policy={spaceId:'synthetic-only',revision:0,selections:[]},automatic=false;
    window.fetch=async(url,init)=>{
      if(!new URL(String(url),location.href).pathname.startsWith('/api/sync'))return original(url,init);
      if(String(url).endsWith('/run'))window.syncRuns=(window.syncRuns||0)+1;
      if(String(url).endsWith('/policy')){
        if(window.failSyncSave)return Response.json({error:'synthetic save failure'},{status:503});
        policy={...JSON.parse(init.body),revision:policy.revision+1};window.savedSyncPolicy=policy;
      }
      if(String(url).endsWith('/device'))automatic=JSON.parse(init.body).automatic;
      const extra=[['goals','project_goals','目标、关系与工作记录'],['artifacts','versions','成果及固定版本'],['form','forms','问卷与答卷'],['dataset','datasets','数据表与保存版本'],['ppt','presentations','演示稿'],['lingguang','ideas','灵光与对话']].map(([id,collection_id,title])=>({selection:{plugin_id:'io.molis.work.'+id,publisher_id:'molis',publisher_signature:'official-'+id+'-binding',collection_id,schema_version:1},title,pending:0,decisionCount:0,waitingCount:0,conflicts:[]}));
      return Response.json({available:true,device:{automatic},policy,running:false,error:null,lastSuccess:null,progress:{selected:policy.selections.length,pending:0,conflicts:0,waiting:0,failures:0,unavailable:0,complete:false},collections:[{selection,title:'文档与文件夹',pending:0,decisionCount:0,waitingCount:0,conflicts:[]},...extra],unavailable:[]});
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
  await b.waitFor("document.querySelector('[data-sync-fields] input')");
  assert.equal(await b.evaluate("document.querySelectorAll('[data-sync-fields] input').length"),7);
  assert.equal(await b.evaluate("document.querySelector('[data-sync-fields]').textContent.includes('目标、关系与工作记录')"),true);
  await b.click('[data-sync-fields] input');
  await b.click('[data-sync-automatic]');
  await b.waitFor("!document.querySelector('[data-sync-automatic]').disabled");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-fields] input').checked"),true,'PCSYNC-03 device choice keeps unsaved collection selections');
  // D0350: unsaved choices must neither start the old server policy nor be discarded.
  await b.click('[data-sync-run]');
  assert.equal(await b.evaluate('window.syncRuns||0'),0);
  assert.equal(await b.evaluate("document.querySelector('[data-sync-fields] input').checked"),true);
  assert.match(await b.evaluate<string>("document.querySelector('[data-sync-error]').textContent"),/请先保存/);
  await b.evaluate('window.failSyncSave=true');
  await b.click('[data-sync-form] button[type=submit]');
  await b.waitFor("!document.querySelector('[data-sync-error]').hidden");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-fields] input').checked"),true);
  await b.evaluate('window.failSyncSave=false');
  await b.click('[data-sync-retry]');
  await b.waitFor('window.savedSyncPolicy?.selections.length===1');
  assert.equal(await b.evaluate("document.querySelector('[data-sync-error]').hidden"),true);
  await b.click('[data-sync-run]');await b.waitFor('window.syncRuns===1');
  await mkdir('.impeccable/qa/review',{recursive:true});
  for(const [width,theme] of [[1440,'light'],[390,'dark']] as const){
    await b.command('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false},b.sessionId);
    await b.evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}));document.querySelector('[data-sync-settings]').scrollIntoView({block:'start'})`);
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'),true);
    const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);
    await writeFile('.impeccable/qa/review/plugin-sync-'+width+'.png',Buffer.from(shot.data,'base64'));
  }
});

test('SYNC-UX-01 settings selects transitive dependencies, clears dependents, and saves the resulting scope',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window);
    const selection=id=>({plugin_id:'fixture',publisher_id:'fixture',publisher_signature:'fixed',collection_id:id,schema_version:1});
    const collection=(id,title,group,dependencies=[])=>({selection:id,title,group,dependencies,pending:0,decisionCount:0,waitingCount:0,conflicts:[],failures:[]});
    const projects=selection('projects'),approvals=selection('approvals'),requirements=selection('requirements');
    const collections=[collection(projects,'项目','platform'),collection(approvals,'项目审批','platform',[projects]),
      collection(requirements,'要求与认可','platform',[approvals]),collection(selection('notes'),'笔记','plugin'),
      collection(selection('unavailable'),'暂不可用','plugin',[selection('missing')])];
    let policy={spaceId:'fixture',revision:0,selections:[]};
    window.fetch=async(url,init)=>{
      const path=new URL(String(url),location.href).pathname;
      if(!['/api/sync','/api/sync/policy'].includes(path))return original(url,init);
      if(path==='/api/sync/policy'){
        policy={...JSON.parse(init.body),revision:1};
        window.scope=policy.selections.map(row=>row.collection_id);
      }
      return Response.json({available:true,device:{automatic:false},policy,collections,unavailable:[],progress:{selected:policy.selections.length}});
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
  await b.waitFor("document.querySelectorAll('[data-collection]').length===5");
  const checked=()=>b.evaluate<string[]>("Array.from(document.querySelectorAll('[data-collection]:checked'),row=>row.dataset.collection)");
  const notice=()=>b.evaluate<string>("document.querySelector('[data-sync-selection-notice]').textContent");
  await b.click('[data-collection="2"]');
  assert.deepEqual(await checked(),['0','1','2']);
  assert.match(await notice(),/项目.*项目审批/);
  await b.click('[data-collection="0"]');
  assert.deepEqual(await checked(),[]);
  assert.match(await notice(),/项目审批.*要求与认可/);
  await b.click('[data-sync-selection="all"]');
  assert.deepEqual(await checked(),['0','1','2','3']);
  await b.click('[data-sync-selection="none"]');
  assert.deepEqual(await checked(),[]);
  await b.click('[data-sync-selection="core"]');
  assert.deepEqual(await checked(),['0','1','2']);
  await b.click('[data-sync-form] button[type=submit]');
  await b.waitFor('window.scope?.length===3');
  assert.deepEqual(await b.evaluate('window.scope'),['projects','approvals','requirements']);
});

test('SYNC-PERF-01 quota details display the newest observation from the current space',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window);
    window.quotaSpace='before';window.quotaRequests=[];
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.pathname==='/api/sync')return Response.json({available:true,device:{automatic:false},
        policy:{spaceId:window.quotaSpace,revision:0,selections:[]},quota:{usedBytes:0,limitBytes:100000000},
        progress:{selected:0},collections:[],unavailable:[]});
      if(url.pathname!=='/api/sync/quota')return original(input,init);
      const space=new Headers(init.headers).get('x-molis-sync-space');
      const limit=await new Promise(resolve=>window.quotaRequests.push({space,resolve}));
      return Response.json({currentBytes:2000000,trashBytes:0,historyBytes:0,reservedAttachmentBytes:0,
        quota:{usedBytes:2000000,limitBytes:limit}});
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
  await b.waitFor("document.querySelector('[data-sync-quota]')?.textContent.includes('0.00 / 100 MB')");
  const details='[data-sync-quota-details] summary';
  const display="document.querySelector('[data-sync-quota]').textContent";
  const rows="document.querySelector('[data-sync-quota-rows]').textContent";
  await b.click(details);
  await b.waitFor('window.quotaRequests.length===1');
  await b.click(details);
  await b.click(details);
  await b.waitFor('window.quotaRequests.length===2');
  await b.evaluate('window.quotaRequests[1].resolve(240000000)');
  await b.waitFor(display+".includes('2.00 / 240 MB')");
  await b.evaluate('window.quotaRequests[0].resolve(120000000);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  assert.match(await b.evaluate<string>(display),/2.00 \/ 240 MB/);
  await b.click('[data-sync-reload]');
  await b.waitFor("!document.querySelector('[data-sync-reload]').disabled");
  assert.match(await b.evaluate<string>(display),/2.00 \/ 240 MB/,'a status refresh with the old observation must not overwrite the total');
  await b.click(details);
  await b.click(details);
  await b.waitFor('window.quotaRequests.length===3');
  await b.evaluate("window.quotaSpace='after'");
  await b.click('[data-sync-reload]');
  await b.waitFor("document.querySelector('[data-sync-identity]').textContent.includes('after')");
  await b.click(details);
  await b.waitFor('window.quotaRequests.length===4');
  await b.evaluate('window.quotaRequests[3].resolve(90000000)');
  await b.waitFor(display+".includes('2.00 / 90 MB')");
  await b.evaluate('window.quotaRequests[2].resolve(360000000);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  assert.deepEqual(await b.evaluate('window.quotaRequests.map(request=>request.space)'),['before','before','before','after']);
  assert.match(await b.evaluate<string>(display),/2.00 \/ 90 MB/);
  assert.match(await b.evaluate<string>(rows),/2.00 MB/);
});

test('waiting linked assets offers retry, not destructive conflict choices',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window);let waiting=true;
    const selection={plugin_id:'94020ba8-1177-4976-a21a-f2ee58b702e2',publisher_id:'molis',publisher_signature:'official-pages-binding',collection_id:'documents',schema_version:1};
    window.fetch=async(url,init)=>{
      if(!new URL(String(url),location.href).pathname.startsWith('/api/sync'))return original(url,init);
      if(String(url).endsWith('/run'))waiting=false;
      return Response.json({available:true,device:{automatic:false},policy:{spaceId:'synthetic-only',revision:1,selections:[selection]},running:false,error:null,lastSuccess:null,progress:{selected:1,pending:0,conflicts:0,waiting:waiting?1:0,failures:0,unavailable:0,complete:false},collections:[{selection,title:'文档与文件夹',pending:0,decisionCount:0,waitingCount:waiting?1:0,conflicts:waiting?[{key:'["project","document","page"]',reason:'关联成果版本尚未到达',waiting:true}]:[]}],unavailable:[]});
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
  await b.waitFor("document.querySelector('[data-sync-conflicts] h2')?.textContent.startsWith('文档与文件夹 · 对象 ')");
  assert.equal(await b.evaluate("[...document.querySelectorAll('[data-sync-conflicts] button')].map(b=>b.textContent).join(',')"),'重试同步');
  await mkdir('.impeccable/qa/review',{recursive:true});
  for(const [width,theme] of [[1440,'light'],[390,'dark']] as const){
    await b.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false},b.sessionId);
    await b.evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}))`);
    await b.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    assert.equal(await b.evaluate('document.documentElement.scrollWidth <= innerWidth'),true);
    const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);
    await writeFile('.impeccable/qa/review/linked-sync-'+width+'.png',Buffer.from(shot.data,'base64'));
  }
  await b.click('[data-sync-conflicts] button');await b.waitFor("document.querySelector('[data-sync-conflicts]').children.length===0");
});

test('PCSYNC-14/16/18, PCSYNC-OPT-18 and SCKP-03 sync comparison, transfer progress, item retry, retained recovery and confirmed trash controls',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=fetch.bind(window),selection={plugin_id:'36c0caec-8f06-4e7a-b6a8-e3842d06334e',publisher_id:'example',publisher_signature:'test',collection_id:'notes',schema_version:1};let conflict=true,failed=true,trash=true;
    const image=color=>{const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;const context=canvas.getContext('2d');context.fillStyle=color;context.fillRect(0,0,1,1);const data=canvas.toDataURL().split(',')[1];return{id:'image1',mime_type:'image/png',byte_length:atob(data).length,data_base64:data};};
    const state=()=>({available:true,device:{automatic:false},policy:{spaceId:'test-space',revision:1,selections:[selection]},quota:{usedBytes:1250000,limitBytes:100000000},running:false,error:null,lastSuccess:null,progress:{selected:1,pending:0,conflicts:conflict?1:0,waiting:0,failures:failed?1:0,unavailable:0,complete:false},collections:[{selection,title:'文档与文件夹',pending:0,decisionCount:conflict?1:0,waitingCount:0,conflicts:conflict?[{key:'asset',reason:'两台设备修改了同一项',waiting:false}]:[],failures:failed?[{key:'broken',direction:'upload',reason:'源内容需要修复',revision:0}]:[]}],unavailable:[]});
    window.syncResolutionRequests=0;
    window.fetch=async(input,init={})=>{const url=new URL(String(input),location.href),path=url.pathname;if(!path.startsWith('/api/sync'))return original(input,init);
      if(path==='/api/sync/conflict')return Response.json({key:'asset',revision:7,state:'a'.repeat(64),location:'/projects/source/?openPlugin=pages&openItem=asset',local:{title:'本机正文',markdown:'same\\nlocal only',images:[image('red')]},remote:{title:'云端正文',markdown:'same\\ncloud only',images:[image('blue')]}});
      if(path==='/api/sync/resolve'){
        window.syncResolutionRequests++;
        window.syncDecision=JSON.parse(init.body);
        window.syncSpaceHeader=init.headers['x-molis-sync-space'];
        window.syncConflictTransfer={done:3,total:10};
        await new Promise(resolve=>window.finishSyncConflict=resolve);
        window.syncConflictTransfer=null;
        conflict=false;
      }
      if(url.searchParams.get('view')==='indicator')return Response.json({...state(),running:!!window.syncConflictTransfer,transfer:window.syncConflictTransfer});
      if(path==='/api/sync/retry-item')failed=false;
      if(path==='/api/sync/recoveries')return Response.json({items:[{id:'1',key:'asset',choice:'remote',revision:8}]});
      if(path==='/api/sync/recovery')return Response.json({id:'1',key:'asset',revision:8,local:{title:'保留的正文'},remote:{title:'采用的正文'}});
      if(path==='/api/sync/restore-recovery')window.syncRecovery=JSON.parse(init.body);
      if(path==='/api/sync/trash')return Response.json({items:trash?[{namespace:JSON.stringify([selection.plugin_id,selection.publisher_id,selection.publisher_signature,selection.collection_id,1]),key:'deleted',revision:11,expiresAt:Date.now()+86400000}]:[],more:false,next:null,permanentCleanup:window.allowSyncPurge===true});
      if(path==='/api/sync/quota')return Response.json({currentBytes:500000,trashBytes:250000,historyBytes:500000,reservedAttachmentBytes:0,quota:{usedBytes:1250000,limitBytes:150000000}});
      if(path==='/api/sync/purge-trash'){window.syncPurge=JSON.parse(init.body);trash=false;}
      return Response.json(state());
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));await b.waitFor("document.querySelector('[data-sync-quota]')?.textContent.includes('1.25 / 100 MB')");
  await b.click('[data-sync-conflicts] section:first-child button');await b.waitFor("document.querySelector('[data-sync-dialog][open] pre')?.textContent.includes('本机正文')");
  await b.waitFor("document.querySelector('[data-sync-dialog][open] table')?.textContent.includes('标题')");assert.equal(await b.evaluate("document.querySelector('[data-sync-dialog][open] a')?.getAttribute('href')"),'/projects/source/?openPlugin=pages&openItem=asset');
  assert.equal(await b.evaluate("document.querySelector('[data-sync-dialog][open] del')?.textContent.trim()"),'− local only');
  assert.equal(await b.evaluate("document.querySelector('[data-sync-dialog][open] ins')?.textContent.trim()"),'+ cloud only');
  await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open] table img')].filter(img=>img.complete&&img.naturalWidth===1).length===2");
  await mkdir('.impeccable/qa/review',{recursive:true});
  for(const width of [1440,390]){await b.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false},b.sessionId);const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);await writeFile('.impeccable/qa/review/personal-sync-compare-'+width+'.png',Buffer.from(shot.data,'base64'));}
  await b.click('[data-sync-dialog][open] footer button:nth-child(2)');
  const progress="document.querySelector('[data-sync-dialog][open] [data-sync-conflict-progress]')";
  await b.waitFor(progress+"?.textContent.includes('30%')");
  assert.equal(await b.evaluate(progress+".hidden"),false);
  assert.equal(await b.evaluate('window.syncDecision.choice'),'remote');
  assert.equal(await b.evaluate('window.syncDecision.revision'),7);
  assert.equal(await b.evaluate('window.syncDecision.state'),'a'.repeat(64));
  assert.equal(await b.evaluate('window.syncSpaceHeader'),'test-space');
  await b.evaluate("window.syncConflictTransfer.done=7;for(const stream of window.molisShellStreams.values())for(const reader of stream.readers)reader.frame({kind:'sync.status',seq:1,partition_id:null})");
  await b.waitFor(progress+"?.textContent.includes('70%')");
  assert.equal(await b.evaluate('window.syncResolutionRequests'),1);
  await b.evaluate('window.finishSyncConflict()');
  await b.waitFor("!document.querySelector('[data-sync-dialog][open]')");await b.click('[data-sync-conflicts] button');await b.waitFor("!document.querySelector('[data-sync-conflicts]').children.length");
  await b.click('[data-sync-history] summary');await b.evaluate("[...document.querySelectorAll('[data-sync-history] button')].find(button=>button.textContent==='本机保留版本').click()");await b.waitFor("document.querySelector('[data-sync-dialog][open] .mw-form__body button')");
  await b.evaluate("document.querySelector('[data-sync-dialog][open] .mw-form__body button').click()");await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open] pre')].some(pre=>pre.textContent.includes('保留的正文'))");
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open]')].at(-1).querySelector('footer button').click()");await b.waitFor('window.syncRecovery?.revision===8');
  await b.evaluate("document.querySelectorAll('[data-sync-dialog][open]').forEach(dialog=>dialog.close())");await b.click('[data-sync-trash]');await b.waitFor("document.querySelector('[data-sync-dialog][open] .mw-form__body')?.textContent.includes('deleted')");
  assert.equal(await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] button')].some(button=>button.textContent==='永久删除')"),false);
  assert.equal(await b.evaluate("document.querySelector('[data-sync-dialog][open]').textContent.includes('永久清理暂未开放')"),true);
  for(const [width,theme] of [[1440,'light'],[1024,'dark'],[390,'light']] as const){await b.command('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false},b.sessionId);await b.evaluate("localStorage.setItem('molis-work:theme',"+JSON.stringify(theme)+");dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:"+JSON.stringify(theme)+"}))");assert.equal(await b.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);}
  assert.equal(await b.evaluate('window.syncPurge===undefined'),true,'PTR-01 the UI cannot request permanent cleanup');
  await b.evaluate("document.querySelectorAll('[data-sync-dialog][open]').forEach(dialog=>dialog.close());window.allowSyncPurge=true");
  await b.click('[data-sync-quota-details] summary');
  await b.waitFor("document.querySelector('[data-sync-quota-rows]').textContent.includes('0.25 MB')");
  assert.match(await b.evaluate<string>("document.querySelector('[data-sync-quota]').textContent"),/1.25 \/ 150 MB/);
  await b.click('[data-sync-trash]');
  await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open] button')].some(button=>button.textContent==='永久删除')");
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] button')].find(button=>button.textContent==='永久删除').click()");
  assert.equal(await b.evaluate('window.syncPurge===undefined'),true,'PCSYNC-OPT-12 opening confirmation performs no deletion');
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] button')].find(button=>button.textContent==='确认永久删除').click()");
  await b.waitFor("window.syncPurge?.confirm===true&&window.syncPurge.revision===11&&window.syncPurge.key==='deleted'");
});

test('PCSYNC-16 cloud history is discoverable without local history, paginated and restored with one retry identity',{timeout:90000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window),selection={plugin_id:'5079f23d-b962-4eb2-bc95-a97949994d1c',publisher_id:'example',publisher_signature:'test',collection_id:'records',schema_version:1};
    let keyReads=0,current=8;window.historyRestores=[];window.historyPurges=[];
    const state=()=>({available:true,device:{automatic:false},policy:{spaceId:'history-space',revision:1,selections:[selection]},running:false,error:null,lastSuccess:null,progress:{selected:1,pending:0,conflicts:0,waiting:0,failures:0,unavailable:0,complete:false},collections:[{selection,title:'文档与文件夹',pending:0,decisionCount:0,waitingCount:0,conflicts:[],failures:[]}],unavailable:[]});
    window.fetch=async(input,init={})=>{const url=new URL(String(input),location.href),path=url.pathname;if(!path.startsWith('/api/sync'))return original(input,init);
      if(path==='/api/sync/history/keys'){
        keyReads++;if(keyReads===1)return Response.json({error:'synthetic history read failure'},{status:503});
        return Response.json({items:[{key:url.searchParams.has('after')?'long-'+('x'.repeat(300)):'asset',title:url.searchParams.has('after')?undefined:'本机标题',currentRevision:current,versions:1,retainedAt:1000}],more:!url.searchParams.has('after'),next:'asset'});
      }
      if(path==='/api/sync/recoveries')return Response.json({items:[]});
      if(path==='/api/sync/history')return Response.json({items:[{revision:7,createdAt:1000,current:false,retained:true,action:'archive'}],more:false,next:null,currentRevision:current});
      if(path==='/api/sync/history/version')return Response.json({key:'asset',revision:7,createdAt:1000,currentRevision:current,retained:true,local:{title:'本机原版'},value:{title:'云端保留正文',literal:'<img src=x onerror=window.historyInjected=true>'}});
      if(path==='/api/sync/history/restore'){window.historyRestores.push(JSON.parse(init.body));if(window.historyRestores.length===1)return Response.json({error:'synthetic restore failure'},{status:503});current=9;}
      if(path==='/api/sync/history/purge')window.historyPurges.push(JSON.parse(init.body));
      return Response.json(state());
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));await b.waitFor("document.querySelector('[data-sync-history] summary')");
  await b.click('[data-sync-history] summary');await b.evaluate("[...document.querySelectorAll('[data-sync-history] button')].find(button=>button.textContent==='云端保留版本').click()");
  await b.waitFor("document.querySelector('[data-sync-history-problem]')?.textContent.includes('synthetic history read failure')");
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] button')].find(button=>button.textContent==='重试').click()");
  await b.waitFor("document.querySelector('[data-sync-dialog][open] code')?.textContent==='asset'");
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] button')].find(button=>button.textContent==='加载更多').click()");await b.waitFor("document.querySelectorAll('[data-sync-dialog][open] code').length===2");
  await mkdir('.impeccable/qa/review',{recursive:true});
  for(const width of [1440,1024,390])for(const theme of ['light','dark']){
    await b.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false},b.sessionId);
    await b.evaluate("localStorage.setItem('molis-work:theme',"+JSON.stringify(theme)+");dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:"+JSON.stringify(theme)+"}))");
    assert.equal(await b.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
    assert.equal(await b.evaluate("(()=>{const r=document.querySelector('[data-sync-dialog][open]').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()"),true);
    assert.equal(await b.evaluate("(()=>{const dialog=document.querySelector('[data-sync-dialog][open]'),outer=dialog.getBoundingClientRect();return [...dialog.querySelectorAll('button')].every(button=>{const r=button.getBoundingClientRect();return r.left>=outer.left&&r.right<=outer.right&&r.top>=outer.top&&r.bottom<=outer.bottom})})()"),true,'long identifiers must never push visible actions outside the modal');
    const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);await writeFile('.impeccable/qa/review/cloud-history-'+width+'-'+theme+'.png',Buffer.from(shot.data,'base64'));
  }
  await b.click('[data-sync-dialog][open] .sync-row button');await b.waitFor("document.querySelectorAll('[data-sync-dialog][open]').length===2");
  await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open]')].at(-1)?.querySelector('.mw-form__body .sync-row button')");
  await b.click('[data-sync-dialog][open]:last-of-type .sync-row button');await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open] pre')].some(pre=>pre.textContent.includes('云端保留正文'))");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-dialog][open] summary')?.textContent"),'本机标题');
  assert.equal(await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] table')].some(table=>table.textContent.includes('本机原版')&&table.textContent.includes('云端保留正文'))"),true);
  assert.equal(await b.evaluate('window.historyInjected===undefined'),true);
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open]')].at(-1).querySelector('footer button').click()");await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open] [role=alert]')].some(p=>p.textContent.includes('synthetic restore failure'))");
  assert.equal(await b.evaluate("document.querySelectorAll('[data-sync-dialog][open]').length"),3,'failed restore keeps the inspected preview');
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open]')].at(-1).querySelector('footer button').click()");await b.waitFor("window.historyRestores.length===2&&!document.querySelector('[data-sync-dialog][open]')");
  assert.deepEqual(await b.evaluate('window.historyRestores[0]'),await b.evaluate('window.historyRestores[1]'));assert.equal(await b.evaluate('window.historyRestores[0].revision'),8);assert.equal(await b.evaluate('window.historyRestores[0].sourceRevision'),7);
  await b.evaluate("[...document.querySelectorAll('[data-sync-history] button')].find(button=>button.textContent==='云端保留版本').click()");await b.waitFor("document.querySelector('[data-sync-dialog][open] code')?.textContent==='asset'");
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] button')].find(button=>button.textContent==='查看版本').click()");await b.waitFor("document.querySelectorAll('[data-sync-dialog][open]').length===2");
  await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open]')].at(-1)?.querySelector('.mw-form__body .sync-row button')");
  await b.click('[data-sync-dialog][open]:last-of-type .sync-row button');await b.waitFor("document.querySelectorAll('[data-sync-dialog][open]').length===3");
  assert.equal(await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] button')].some(button=>button.textContent==='删除云端版本')"),false);
  assert.equal(await b.evaluate('window.historyPurges.length'),0,'PTR-01 retained cloud versions cannot be purged by the trial UI');
});

test('PCSYNC-20 personal project recycle UI binds confirmation to the observed state and reuses its operation identity',{timeout:60000},async t=>{
 const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
 await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=fetch.bind(window);window.recycleCalls=[];window.fetch=async(input,init={})=>{const path=new URL(String(input),location.href).pathname;
 if(path==='/api/sync')return Response.json({available:true,policy:{spaceId:'personal-test',revision:1,selections:[]},device:{automatic:false},collections:[],unavailable:[],progress:{selected:0,pending:0,conflicts:0,waiting:0,failures:0,unavailable:0,complete:false}});
 if(path==='/api/settings/projects/recycle')return Response.json({items:[{project_id:'p',display_name:'Project original',recycled:false,state:'a'.repeat(64),canChange:true}]});
 if(path==='/api/settings/projects/p/recycle'){window.recycleCalls.push(JSON.parse(init.body));if(window.recycleCalls.length===1)return Response.json({error:'retry this operation'},{status:503});return Response.json({recycled:true});}
 return original(input,init);};})();`},b.sessionId);
 await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));await b.waitFor("document.querySelector('[data-sync-projects]')?.hidden===false");
 await b.click('[data-sync-projects]');await b.waitFor("[...document.querySelectorAll('dialog[open] h3')].some(el=>el.textContent==='Project original')");
 await b.evaluate("[...document.querySelectorAll('dialog[open] button')].find(el=>el.textContent==='移入回收站').click()");await b.waitFor("document.querySelectorAll('dialog[open]').length===2");assert.equal(await b.evaluate('window.recycleCalls.length'),0);
 await b.evaluate("[...document.querySelectorAll('dialog[open]')].at(-1).querySelector('footer button').click()");await b.waitFor('window.recycleCalls.length===1');
 await b.waitFor("[...document.querySelectorAll('dialog[open]')].at(-1).querySelector('[role=alert]')?.textContent.includes('retry this operation')");
 await b.evaluate("[...document.querySelectorAll('dialog[open]')].at(-1).querySelector('footer button').click()");await b.waitFor('window.recycleCalls.length===2');
 const calls=await b.evaluate<Array<{operation_id:string;expected_state:string;confirmed:boolean}>>('window.recycleCalls');assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0]!.expected_state,'a'.repeat(64));assert.equal(calls[0]!.confirmed,true);
});

test('PCSYNC-27 resident indicator reports conflict and offline states without showing a completed claim',{timeout:60000},async t=>{
 const b=await openGoalBrowser(t,'user',seedBoard);if(!b)return;
 await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=fetch.bind(window);window.fetch=async(input,init)=>new URL(String(input),location.href).pathname==='/api/sync'?Response.json({available:true,running:false,lastSuccess:null,error:null,progress:{selected:1,pending:0,conflicts:1,waiting:0,failures:0,unavailable:0,complete:false}}):original(input,init);})();`},b.sessionId);
 await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/projects/'+b.projectId},b.sessionId));
 await b.waitFor("document.querySelector('.bar-account-sync[data-sync-indicator]')?.dataset.syncPhase==='conflict'&&document.querySelector('a[data-sync-indicator]')?.dataset.syncPhase==='conflict'");
 assert.equal(await b.evaluate("document.querySelector('a[data-sync-indicator]').getAttribute('href')"),'/settings/sync');
 await b.evaluate("dispatchEvent(new Event('offline'))");
 await b.waitFor("document.querySelector('.bar-account-sync[data-sync-indicator]')?.dataset.syncPhase==='offline'&&document.querySelector('a[data-sync-indicator]')?.dataset.syncPhase==='offline'");
 assert.equal(await b.evaluate("[...document.querySelectorAll('[data-sync-indicator]')].some(el=>el.textContent.includes('已同步'))"),false);
});
test('PCSYNC-OPT-18 grouped collections, transfer progress, and portable project copy discloses what stays in the original',{timeout:60000},async t=>{
  const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch.bind(window);
    const platformSel={plugin_id:'io.molis.work.module.projects',publisher_id:'molis',publisher_signature:'official-projects-binding',collection_id:'projects',schema_version:1};
    const pluginSel={plugin_id:'94020ba8-1177-4976-a21a-f2ee58b702e2',publisher_id:'molis',publisher_signature:'official-pages-binding',collection_id:'documents',schema_version:1};
    window.copyExecCalls=[];
    window.copyAvailable=true;
    window.fetch=async(url,init={})=>{
      const path=new URL(String(url),location.href).pathname;
      if(!path.startsWith('/api/sync'))return original(url,init);
      if(path==='/api/sync/copy/projects')return Response.json({projects:[{project_id:'p1',display_name:'Local Alpha'},{project_id:'p2',display_name:'Local Beta'}]});
      if(path==='/api/sync/copy/preview')return Response.json({projects:[{project_id:'p1',display_name:'Local Alpha',content:[{title:'Design documents',objectCount:3,savedBytes:330,attachmentBytes:500}]},{project_id:'p2',display_name:'Local Beta',content:[]}],quota:{availableBytes:100,exceedsAvailable:true},estimatedBytes:830,missingOwners:[],unsupportedPlugins:['Offline Tool'],preview:{blockers:[],assetCount:2,savedBytes:330,fingerprint:'f'.repeat(64)}});
      if(path==='/api/sync/copy/execute'){window.copyExecCalls.push(JSON.parse(init.body));return Response.json({status:'local_ready_pending_sync',unsupportedPlugins:['Offline Tool']});}
      return Response.json({
        available:true,copyAvailable:window.copyAvailable,device:{automatic:true},policy:{spaceId:'opt18-space',revision:1,selections:[platformSel,pluginSel]},
        running:true,continuing:true,transfer:{done:2500000,total:10000000},error:null,lastSuccess:null,
        progress:{selected:2,pending:1,conflicts:0,waiting:0,failures:0,unavailable:0,complete:false},
        collections:[{selection:platformSel,title:'项目目录',group:'platform',pending:0,decisionCount:0,waitingCount:0,conflicts:[],failures:[]},{selection:pluginSel,title:'文档与文件夹',group:'plugin',pending:1,decisionCount:0,waitingCount:0,conflicts:[],failures:[]}],
        unavailable:[],
      });
    };
  })();`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
  await b.waitFor("document.querySelector('[data-sync-status]')?.textContent.includes('正在分批继续同步… · 2.5/10 MB')");
  const fieldsText=await b.evaluate<string>("document.querySelector('[data-sync-fields]').textContent");
  assert.ok(fieldsText.includes('平台与项目'),fieldsText);
  assert.ok(fieldsText.includes('插件内容'),fieldsText);
  assert.equal(await b.evaluate("document.querySelector('[data-sync-copy-local]').textContent"),'从本地复制项目');
  const boundary=await b.evaluate<string>("document.querySelector('[data-sync-local-boundary]').textContent");
  for(const detail of ['目录读写授权','模型密钥','外部会话缓存','个人记忆','自建技能'])assert.ok(boundary.includes(detail));
  await b.click('[data-sync-copy-local]');
  await b.waitFor("document.querySelectorAll('[data-sync-dialog][open] input[type=checkbox]').length===2");
  await b.evaluate("document.querySelectorAll('[data-sync-dialog][open] input[type=checkbox]').forEach(el=>el.click())");
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] footer button')].find(el=>el.textContent==='预览复制内容').click()");
  await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open] p')].some(el=>el.textContent.includes('2 个项目')&&el.textContent.includes('830 字节'))");
  for(const [width,theme] of [[1440,'light'],[1024,'dark'],[390,'light']] as const){
    await b.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false},b.sessionId);
    await b.evaluate("localStorage.setItem('molis-work:theme',"+JSON.stringify(theme)+");dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:"+JSON.stringify(theme)+"}))");
    assert.equal(await b.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
  }
  const summary=await b.evaluate<string>("document.querySelector('[data-sync-dialog][open]').textContent");
  for(const text of ['Design documents','3 项','500 字节','空间可能不足','本机目录授权','Offline Tool'])assert.ok(summary.includes(text),summary);
  assert.equal(await b.evaluate('window.copyExecCalls.length'),0,'preview must not execute copy before confirmation');
  await b.evaluate("[...document.querySelectorAll('[data-sync-dialog][open] footer button')].find(el=>el.textContent==='确认复制').click()");
  await b.waitFor('window.copyExecCalls.length===1');
  await b.waitFor("[...document.querySelectorAll('[data-sync-dialog][open]')].some(el=>el.textContent.includes('已复制到这台设备')&&el.textContent.includes('工作终端')&&el.textContent.includes('Offline Tool'))");
  const exec=await b.evaluate<{projectIds:string[];fingerprint:string;operationId:string}>('window.copyExecCalls[0]');
  assert.deepEqual(exec.projectIds,['p1','p2']);
  assert.equal(exec.fingerprint,'f'.repeat(64));
  assert.ok(exec.operationId.length>10);
  await b.evaluate("document.querySelector('[data-sync-dialog][open]').close();window.copyAvailable=false");
  await b.click('[data-sync-reload]');
  await b.waitFor("document.querySelector('[data-sync-copy-local]').hidden");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-copy-local]').checkVisibility()"),false);
});

test('SYNC-T07 SYNC-UX-03 paged conflict resolution confirms exact versions, skips races and never chooses waiting items',{timeout:60000},async t=>{
 const b=await openGoalBrowser(t,'empty',seedBoard);if(!b)return;
 await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
   const original=window.fetch.bind(window),selection={plugin_id:'5079f23d-b962-4eb2-bc95-a97949994d1c',publisher_id:'example',publisher_signature:'test',collection_id:'records',schema_version:1};
   window.batchWrites=[];window.batchReads=[];
   window.fetch=async(input,init={})=>{
     const url=new URL(String(input),location.href),path=url.pathname;
     if(!path.startsWith('/api/sync'))return original(input,init);
     if(path==='/api/sync/conflicts')return Response.json({conflicts:[{key:'two',reason:'changed'},{key:'wait',waiting:true,reason:'dependency'}]});
     if(path==='/api/sync/conflict'){const key=url.searchParams.get('key');window.batchReads.push(key);return Response.json({key,revision:window.batchWrites.length?8:7,state:key==='one'?'a'.repeat(64):'b'.repeat(64)});}
     if(path==='/api/sync/resolve'){const value=JSON.parse(init.body);window.batchWrites.push(value);if(window.batchUnavailable)return Response.json({available:false});if(value.key==='one')return Response.json({error:'stale'},{status:409});}
     return Response.json({available:true,device:{automatic:false},policy:{spaceId:'batch',revision:1,selections:[selection]},running:false,error:null,lastSuccess:null,progress:{selected:1,pending:0,conflicts:2,waiting:1,failures:0,unavailable:0,complete:false},collections:[{selection,title:'简报',pending:0,decisionCount:2,waitingCount:1,conflicts:[{key:'one',reason:'sync.singleton-created'}],nextConflict:{key:'one',waiting:false,snapshot:'v'},failures:[]}],unavailable:[]});
   };
 })();`},b.sessionId);
 await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/settings/sync'},b.sessionId));
 await b.waitFor("document.querySelector('[data-sync-conflicts]')?.textContent.includes('两台设备各自新建')");
 await b.evaluate("[...document.querySelectorAll('[data-sync-conflicts] button')].find(x=>x.textContent==='本集合全部使用云端').click()");
 await b.waitFor("document.querySelector('[data-sync-dialog][open]')?.textContent.includes('2 个冲突')");
 assert.deepEqual(await b.evaluate('window.batchReads'),['one','two']);
 assert.equal(await b.evaluate('window.batchWrites.length'),0);
 await b.click('[data-sync-dialog][open] footer button');
 await b.waitFor("document.querySelector('[data-sync-dialog][open]')?.textContent.includes('已处理 1 项，跳过 1 项')");
 assert.deepEqual(await b.evaluate('window.batchWrites.map(({key,choice,state,revision})=>[key,choice,state,revision])'),[['one','remote','a'.repeat(64),7],['two','remote','b'.repeat(64),7]]);
 await b.evaluate("document.querySelector('[data-sync-dialog][open]').close();window.batchWrites=[];window.batchReads=[];[...document.querySelectorAll('[data-sync-conflicts] button')].find(x=>x.textContent==='本集合全部保留本机').click()");
 await b.waitFor("document.querySelector('[data-sync-dialog][open]')?.textContent.includes('2 个冲突')");
 assert.deepEqual(await b.evaluate('window.batchReads'),['one','two']);
 assert.equal(await b.evaluate('window.batchWrites.length'),0);
 await b.click('[data-sync-dialog][open] footer button');
 await b.waitFor("document.querySelector('[data-sync-dialog][open]')?.textContent.includes('已处理 1 项，跳过 1 项')");
 assert.deepEqual(await b.evaluate('window.batchWrites.map(({key,choice,state,revision})=>[key,choice,state,revision])'),[['one','local','a'.repeat(64),7],['two','local','b'.repeat(64),7]]);
 await b.evaluate("document.querySelector('[data-sync-dialog][open]').close();window.batchWrites=[];window.batchUnavailable=true;[...document.querySelectorAll('[data-sync-conflicts] button')].find(x=>x.textContent==='本集合全部保留本机').click()");
 await b.waitFor("document.querySelector('[data-sync-dialog][open]')?.textContent.includes('2 个冲突')");
 await b.click('[data-sync-dialog][open] footer button');
 await b.waitFor("document.querySelector('[data-sync-dialog][open] [role=alert]')?.textContent.includes('列表已变化')");
 assert.equal(await b.evaluate('window.batchWrites.length'),1);
});

test('SYNC-T07 active collections show authorized titles and both versions in browser history and trash', {timeout:120000}, async t => {
  const browser = await openGoalBrowser(t, 'empty', seedBoard);
  if (!browser) return;

  const plugins = BUILTIN_PLUGIN_CATALOG.filter(entry => entry.project_runtime && entry.manifest.sync).map(entry => entry.project_plugin_id);
  const {source, space} = await syncOwnerPair(t, plugins);
  await source.sync.refreshCatalog();
  const collections = source.sync.status().collections;
  t.mock.restoreAll();
  assert.equal(collections.length, 34, 'the current Host inventory includes the project, 13 platform and 20 plugin collections');

  const home = await mkdtemp(join(tmpdir(), 'personal-history-browser-'));
  ensureStorageSpace(home, space);
  const now = Date.now(), projectId = source.project().project_id;
  const namedRecords = new Map([
    ['documents', 'record'], ['todo_items', 'item'], ['entries', 'record'], ['issues', 'record'],
    ['conversation_tasks', 'task'], ['capture_rules', 'rule'], ['ideas', 'record'], ['forms', 'record'],
    ['datasets', 'record'], ['presentations', 'record'], ['workflow_history', 'record'], ['risks', 'item'], ['briefs', 'brief'],
  ]);
  const projectBundles = new Set(['projects', 'process_items', 'attention', 'project_goals', 'source_descriptions', 'messages', 'sessions']);
  // These scopes carry preferences, aggregate libraries or long-term records without a per-object title field.
  const unnamed = new Set(['approvals', 'guidance', 'acceptance', 'appearance', 'surfaces', 'person_settings', 'copies', 'knowledge']);
  const payload = (collectionId: string, title: string, body: string) => {
    const named = namedRecords.get(collectionId);
    const project = {id:projectId, title:'项目容器'};
    let value: object;
    if (named) {
      const name = collectionId === 'capture_rules' ? {name:title} : {title};
      value = {format:1, project, [named]:name, children:{}, body};
    } else if (projectBundles.has(collectionId)) value = {format:1, project:{id:projectId, title}, facts:{}, body};
    else if (collectionId === 'versions') value = {project, artifact:{identity:{artifact_id:'asset'}, versions:[{version:1,title}]}, body};
    else if (collectionId === 'prompt_overrides') value = {overrides:[{title}], body};
    else if (collectionId === 'blueprints') return {space_id:space.spaceId, data:{locale:'zh',blueprint:{title:{literal:title},body}}};
    else if (collectionId === 'saved_images') value = {project:{id:projectId,title}, record:{prompt:body}, body};
    else if (collectionId === 'records' || collectionId === 'judgment_rules') value = {name:title, body};
    else {
      assert.ok(unnamed.has(collectionId), 'classify the newly discovered collection ' + collectionId);
      value = {body};
    }
    return {sync_runtime:1, spaceId:space.spaceId, projectId, value};
  };
  const rows = collections.map(({selection, title, group}, i) => {
    const id = selection.collection_id, namespace = syncNamespace(selection), key = 'history-' + id, trashKey = 'trash-' + id;
    const currentTitle = title + '本机', historyTitle = title + '旧版', trashTitle = title + '已删除';
    const local = payload(id, currentTitle, '共同内容\n当前-' + id);
    const history = payload(id, historyTitle, '共同内容\n保留-' + id);
    const trash = payload(id, trashTitle, '已删除-' + id);
    return {id, key, trashKey, namespace, selection, title, group, currentTitle, historyTitle, trashTitle, local, history, trash,
      named:!unnamed.has(id), historyRevision:10 + i, currentRevision:100 + i, trashRevision:200 + i};
  });
  const selections = rows.map(row => row.selection);
  const policy = {spaceId:space.spaceId, revision:1, selections};
  const registrations = rows.map((row):SyncRegistration => ({
    selection:row.selection, title:row.title, refresh:async () => {}, prepare:async () => assert.fail('history cannot prepare a write'),
    withReplica:run => run({
      inspectCurrent:key => key === row.key ? row.local : null, next:() => null, acknowledge() { assert.fail('history cannot acknowledge'); },
      receive() { assert.fail('history cannot receive'); }, cursor:() => 0, counts:() => ({pending:0,conflicts:0}), conflicts:() => [],
      resolve() { assert.fail('history cannot resolve'); },
    }),
  }));
  const byNamespace = new Map(rows.map(row => [row.namespace, row]));
  const trashPages = [[...rows].reverse().slice(0,20), [...rows].reverse().slice(20)];
  const client = new PersonalSync({home, spaceId:space.spaceId, endpoint:'https://sync.example.test', registrations,
    authority:{signal:new AbortController().signal, assertCurrent() {}, accessToken:async () => 'synthetic-only'},
    fetch:async (input, init) => {
      const url = new URL(String(input)), path = url.pathname;
      if (path === '/v1/policy') {
        assert.equal(init?.method, 'PUT');
        return Response.json(policy);
      }
      if (path === '/v1/round') return syncRoundResponse(policy, 0);
      assert.equal(init?.method, 'GET');
      if (path === '/v1/trash') {
        const index = Number(url.searchParams.has('before'));
        const items = trashPages[index]!.map(row => ({namespace:row.namespace, key:row.trashKey, revision:row.trashRevision,
          titleRevision:row.historyRevision, title:'Untrusted title', expiresAt:now + 86400000}));
        return Response.json({items, more:index === 0, next:items.at(-1)?.revision});
      }
      const row = byNamespace.get(url.searchParams.get('namespace') ?? '');
      assert.ok(row);
      if (path === '/v1/history/keys') return Response.json({items:[
        {key:row.key, title:'Untrusted title', currentRevision:row.currentRevision, versions:1, retainedAt:now},
      ], more:false, next:null});
      if (path === '/v1/history') return Response.json({items:[
        {revision:row.historyRevision, createdAt:now, action:'archive', retained:true, current:false},
      ], more:false, next:null, currentRevision:row.currentRevision});
      assert.equal(path, '/v1/history/version');
      assert.equal(url.searchParams.get('revision'), String(row.historyRevision));
      const key = url.searchParams.get('key'), deleted = key === row.trashKey;
      assert.ok(deleted || key === row.key);
      return Response.json({event:{key, operationId:'stored-' + row.id, revision:row.historyRevision, base:0, value:deleted ? row.trash : row.history},
        createdAt:now, currentRevision:deleted ? row.trashRevision : row.currentRevision, retained:true});
    },
  });
  t.after(async () => { client.close(); await rm(home, {recursive:true, force:true}); });
  await client.save({...policy, revision:0});
  const history = Object.fromEntries(await Promise.all(rows.map(async row => [row.namespace, {
    keys:await client.history.keys(row.namespace),
    versions:await client.history.versions(row.namespace, row.key),
    version:await client.history.inspect(row.namespace, row.key, row.historyRevision),
  }])));
  const firstTrash = await client.trash();
  const lastTrash = await client.trash(trashPages[0]!.at(-1)!.trashRevision);
  const state = {available:true, device:{automatic:false}, policy, unavailable:[],
    progress:{selected:rows.length, pending:0, conflicts:0, waiting:0, failures:0, unavailable:0, complete:false},
    collections:rows.map(({selection,title,group}) => ({selection,title,group,pending:0,decisionCount:0,waitingCount:0,conflicts:[],failures:[]})),
  };
  await browser.command('Page.addScriptToEvaluateOnNewDocument', {source:`(() => {
    const original = fetch.bind(window);
    const history = ${JSON.stringify(history)}, state = ${JSON.stringify(state)};
    const trash = [${JSON.stringify(firstTrash)}, ${JSON.stringify(lastTrash)}];
    window.fetch = async (input, init) => {
      const {pathname,searchParams} = new URL(String(input), location.href);
      if (!pathname.startsWith('/api/sync')) return original(input, init);
      if (pathname === '/api/sync/trash') return Response.json(trash[Number(searchParams.has('before'))]);
      if (pathname === '/api/sync/restore-trash') {
        window.restoredTrash = JSON.parse(init.body);
        return Response.json(state);
      }
      const selected = history[searchParams.get('namespace')];
      if (pathname === '/api/sync/history/keys') return Response.json(selected.keys);
      if (pathname === '/api/sync/history') return Response.json(selected.versions);
      if (pathname === '/api/sync/history/version') return Response.json(selected.version);
      return Response.json(state);
    };
  })()`}, browser.sessionId);
  await browser.navigate(() => browser.command('Page.navigate', {url:browser.origin + '/settings/sync'}, browser.sessionId));
  const retained = '[data-sync-history] details', currentDialog = "[...document.querySelectorAll('[data-sync-dialog][open]')].at(-1)";
  const titleAndId = `(() => { const dialog = ${currentDialog}; const row = dialog?.querySelector('.mw-form__body details'); return row && {
    summary:row.querySelector('summary').textContent,id:row.querySelector('code').textContent,folded:!row.open}; })()`;
  await browser.waitFor(`document.querySelectorAll('${retained} > .sync-row').length === ${rows.length}`);
  await browser.click(retained + ' summary');

  for (const [index,row] of rows.entries()) {
    await browser.evaluate(`document.querySelectorAll('${retained} > .sync-row')[${index}].querySelector('button').click()`);
    await browser.waitFor(`(${titleAndId})?.id === ${JSON.stringify(row.key)}`);
    const list = await browser.evaluate<{summary:string;id:string;folded:boolean}>(titleAndId);
    assert.equal(list.folded, true, row.id);
    if (row.named) assert.equal(list.summary, row.currentTitle, row.id);
    else assert.match(list.summary, /^对象 /, row.id);
    await browser.evaluate(`(${currentDialog}).querySelector('.mw-form__body .sync-row button').click()`);
    await browser.waitFor(`document.querySelectorAll('[data-sync-dialog][open]').length === 2 && !!(${currentDialog}).querySelector('.mw-form__body .sync-row button')`);
    await browser.evaluate(`(${currentDialog}).querySelector('.mw-form__body .sync-row button').click()`);
    await browser.waitFor(`!!(${currentDialog})?.querySelector('table')`);
    const details = await browser.evaluate<{heading:string;local:string;old:string;removed:string;added:string}>(`(() => {
      const dialog = ${currentDialog};
      return {heading:dialog.querySelector('summary').textContent,local:dialog.querySelector('table th:nth-child(2)').textContent,
        old:dialog.querySelector('table th:nth-child(3)').textContent,
        removed:[...dialog.querySelectorAll('table del')].map(line=>line.textContent.trim()).find(text=>text===${JSON.stringify('− 当前-'+row.id)}),
        added:[...dialog.querySelectorAll('table ins')].map(line=>line.textContent.trim()).find(text=>text===${JSON.stringify('+ 保留-'+row.id)})};
    })()`);
    assert.deepEqual(details, {heading:row.named ? row.historyTitle : list.summary,local:'本机版本',old:'历史版本',
      removed:'− 当前-' + row.id,added:'+ 保留-' + row.id}, row.id);
    await browser.evaluate("document.querySelectorAll('[data-sync-dialog][open]').forEach(dialog => dialog.close())");
  }

  await browser.click('[data-sync-trash]');
  await browser.waitFor(`(${currentDialog})?.querySelectorAll('.mw-form__body section').length === 20`);
  await browser.evaluate(`[...(${currentDialog}).querySelectorAll('button')].find(button => button.textContent === '加载更多').click()`);
  await browser.waitFor(`(${currentDialog})?.querySelectorAll('.mw-form__body section').length === ${rows.length}`);
  const trash = await browser.evaluate<{title:string;key:string;folded:boolean}[]>(`[...(${currentDialog}).querySelectorAll('section details')].map(row => ({
    title:row.querySelector('summary').textContent,key:row.querySelector('code').textContent,folded:!row.open,
  }))`);
  for (const row of rows) {
    const entry = trash.find(item => item.key === row.trashKey);
    assert.ok(entry?.folded, row.id);
    if (row.named) assert.equal(entry.title, row.trashTitle, row.id);
    else assert.match(entry.title, /^对象 /, row.id);
  }
  const first = rows.at(-1)!;
  await browser.evaluate(`(${currentDialog}).querySelector('section button').click()`);
  await browser.waitFor("window.restoredTrash?.operationId && !document.querySelector('[data-sync-dialog][open] section code')?.textContent.includes(" + JSON.stringify(first.trashKey) + ")");
  assert.deepEqual(await browser.evaluate('(({namespace,key,revision}) => ({namespace,key,revision}))(window.restoredTrash)'),
    {namespace:first.namespace, key:first.trashKey, revision:first.trashRevision});
});
