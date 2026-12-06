import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {openGoalBrowser} from './fixtures/goal-browser.js';

type ConsentSelection = {collection_id:string};
type ConsentWrite = [path:string, body:{automatic?:boolean;selections?:ConsentSelection[]}];
type ConsentStatus = {policy:{selections:ConsentSelection[]}};

test('PCSYNC-02 new-device consent is accessible, retains errors and saves only an explicit choice',{timeout:90000},async t=>{
  const b=await openGoalBrowser(t,true);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const original=window.fetch.bind(window);let automatic=null;
    window.syncDeviceWrites=0;window.failSyncDevice=true;
    window.fetch=async(input,init)=>{
      const path=new URL(String(input),location.href).pathname;
      if(path==='/api/personal/status')return Response.json({configured:true,identity:{userId:'test-alice'},space:'account'});
      if(path==='/api/sync/device'){
        window.syncDeviceWrites++;
        if(window.failSyncDevice)return Response.json({error:'synthetic device failure'},{status:503});
        automatic=JSON.parse(init.body).automatic;
      }else if(path!=='/api/sync')return original(input,init);
      return Response.json({available:true,device:{automatic},policy:{spaceId:'fixture',revision:0,selections:[]},collections:[]});
    };
  }`},b.sessionId);
  await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/projects/'+b.projectId+'/'},b.sessionId));
  await b.waitFor("document.querySelector('[data-sync-consent]')?.open");
  assert.equal(await b.evaluate('window.syncDeviceWrites'),0,'opening the page is not consent');
  assert.equal(await b.evaluate("document.activeElement?.textContent"),'暂不启用');
  await mkdir('.impeccable/qa/review',{recursive:true});
  for(const [width,theme] of [[1440,'light'],[1024,'dark'],[390,'dark']] as const){
    await b.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false},b.sessionId);
    await b.evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}))`);
    assert.equal(await b.evaluate("(()=>{const r=document.querySelector('[data-sync-consent]').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()"),true);
    const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);
    await writeFile('.impeccable/qa/review/sync-consent-'+width+'.png',Buffer.from(shot.data,'base64'));
  }
  await b.click('[data-sync-consent] button');
  await b.waitFor("!document.querySelector('[data-sync-consent] [role=alert]').hidden");
  assert.equal(await b.evaluate("document.querySelector('[data-sync-consent]').open"),true);
  await b.evaluate('window.failSyncDevice=false');
  await b.command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},b.sessionId);
  await b.command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},b.sessionId);
  await b.waitFor("!document.querySelector('[data-sync-consent]')");
  // The next account check (here: the network coming back; focus checks at most once a minute) re-reads the device choice.
  await b.evaluate("dispatchEvent(new Event('online'))");
  await b.waitFor('window.syncDeviceWrites===2');
  assert.equal(await b.evaluate("!!document.querySelector('[data-sync-consent]')"),false);
});


test('SYNC-UX-01 consent saves dependency-closed recommendations before enabling, keeps existing policies, and honors opting out',{timeout:90000},async t=>{
  const b=await openGoalBrowser(t,true);if(!b)return;
  await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const original=window.fetch.bind(window);
    const mode=new URL(location.href).searchParams.get('fixture');
    const selection=id=>({plugin_id:'fixture',publisher_id:'fixture',publisher_signature:'fixed',collection_id:id,schema_version:1});
    const first=selection('first'),second=selection('second'),third=selection('third'),missing=selection('missing');
    const collection=(id,dependencies=[])=>({selection:id,dependencies});
    const collections=[collection(first),collection(second,[first]),collection(third,[second]),collection(selection('unavailable'),[missing])];
    let automatic=null,policy={spaceId:'fixture',revision:0,selections:[]};
    const concurrentPolicy={spaceId:'fixture',revision:1,selections:[first]};
    if(mode==='existing')policy=concurrentPolicy;
    window.syncWrites=[];
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.pathname==='/api/personal/status')return Response.json({configured:true,identity:{userId:'test-alice'},space:'account'});
      if(!['/api/sync','/api/sync/device','/api/sync/policy'].includes(url.pathname))return original(input,init);
      if(url.pathname==='/api/sync'&&url.searchParams.get('view')==='consent'&&new Headers(init.headers).has('x-molis-sync-space')&&mode==='changed')policy=concurrentPolicy;
      if(url.pathname!=='/api/sync'){
        if(new Headers(init.headers).get('x-molis-sync-space')!=='fixture')throw new Error('wrong space');
        const body=JSON.parse(init.body);
        window.syncWrites.push([url.pathname,body]);
        if(url.pathname==='/api/sync/policy'){
          if(mode==='raced')policy=concurrentPolicy;
          if(body.revision!==policy.revision)return Response.json({error:'policy conflict'},{status:409});
          policy={...body,revision:policy.revision+1};
        }else automatic=body.automatic;
      }
      return Response.json({available:true,device:{automatic},policy,collections});
    };
  }`},b.sessionId);
  for(const mode of ['new','existing','changed','unchecked','raced']){
    await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/projects/'+b.projectId+'/?fixture='+mode},b.sessionId));
    await b.waitFor("document.querySelector('[data-sync-consent]')?.open");
    const recommendation='[data-sync-recommendation]';
    assert.equal(await b.evaluate("document.querySelector('"+recommendation+"')?.checked===true"),mode!=='existing',mode);
    assert.deepEqual(await b.evaluate('window.syncWrites'),[]);
    if(mode==='unchecked')await b.click(recommendation);
    await b.click('[data-sync-consent] .mw-btn--primary');
    if(mode==='raced'){
      await b.waitFor("!document.querySelector('[data-sync-consent] [role=alert]').hidden");
      assert.deepEqual(await b.evaluate('window.syncWrites.map(([path])=>path)'),['/api/sync/policy']);
      await b.click('[data-sync-consent] .mw-btn--primary');
    }
    await b.waitFor("!document.querySelector('[data-sync-consent]')");
    const writes: ConsentWrite[] = await b.evaluate<ConsentWrite[]>('window.syncWrites');
    assert.deepEqual(writes.map(([path])=>path),mode==='new'||mode==='raced'?['/api/sync/policy','/api/sync/device']:['/api/sync/device'],mode);
    if(mode==='new')assert.deepEqual(writes[0]![1].selections?.map(row=>row.collection_id),['first','second','third']);
    assert.equal(writes.at(-1)?.[1].automatic,true);
    const status: ConsentStatus = await b.evaluate<ConsentStatus>("molisWorkRequest('/api/sync')");
    assert.deepEqual(status.policy.selections.map(row=>row.collection_id),mode==='new'?['first','second','third']:mode==='unchecked'?[]:['first']);
  }
});
