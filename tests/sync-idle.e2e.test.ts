import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {openGoalBrowser} from './fixtures/goal-browser.js';
import {seedBoard} from './fixtures/goal-application.js';

test('SYNC-PERF-02 foreground settings and workbench do not poll for a minute while idle',{timeout:120000},async t=>{
  const settings=await openGoalBrowser(t,'empty',seedBoard);
  const workbench=await openGoalBrowser(t,'user',seedBoard);
  if(!settings||!workbench)return;
  for(const b of [settings,workbench]){
    await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      window.syncReads=[];
      const original=fetch.bind(window);
      window.fetch=async(input,init)=>{
        const url=new URL(String(input),location.href);
        if(!url.pathname.startsWith('/api/sync'))return original(input,init);
        window.syncReads.push(url.pathname+url.search);
        return Response.json({available:true,running:false,device:{automatic:true},policy:{spaceId:'idle',revision:1,selections:[]},collections:[],unavailable:[],progress:{selected:0,complete:false}});
      };
    })()`},b.sessionId);
    const url=b.origin+(b===settings?'/settings/sync':'/projects/'+b.projectId);
    await b.navigate(()=>b.command('Page.navigate',{url},b.sessionId));
    await b.waitFor(b===settings?"window.syncReads.includes('/api/sync')":"window.syncReads.includes('/api/sync?view=indicator')");
  }
  await wait(900);
  for(const b of [settings,workbench])await b.evaluate('window.syncReads.length=0');
  await wait(60000);
  for(const b of [settings,workbench]){
    assert.equal(await b.evaluate('document.hidden'),false);
    assert.deepEqual(await b.evaluate('window.syncReads'),[]);
  }
});
