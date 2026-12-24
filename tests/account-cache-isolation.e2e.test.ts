import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ServerResponse} from 'node:http';
import {createDesktopWebHost} from '@molis-ai/molis-work-app-desktop';
import {type ChromeContext, type ChromeHarness} from '@molis-ai/molis-work-test-kit/browser';
import {accountPeer} from './fixtures/account-peer.js';
import {builtinPluginUuid} from './fixtures/builtin-plugin-uuids.ts';
import {completeInstallationLogin} from './fixtures/installation-login.js';
import {openGoalBrowser, sharedGoalChrome} from './fixtures/goal-browser.js';
import {pageConfirmAnswerer} from './fixtures/page-dialog-answers.js';

const sharedChrome = sharedGoalChrome();

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now()+15_000;
  while (!await check()) { assert.ok(Date.now()<end,'condition did not recover within 15 seconds'); await new Promise(resolve=>setTimeout(resolve,50)); }
}

test('WUA-32 WUA-35 logout clears account browser caches while preserving unrelated local data and single-window reconnect', {timeout:90_000}, async () => {
  const home=mkdtempSync(join(tmpdir(),'molis-account-cache-'));
  const previous=process.env.MOLIS_WORK_ACCOUNT_CONFIG,auth=accountPeer();
  await new Promise<void>(resolve=>auth.server.listen(0,'127.0.0.1',resolve));
  const server=createDesktopWebHost({ptyClientFilePath:()=>join(process.cwd(),'dist/web/pty-client.js')})({homeDirectory:home,controlToken:'synthetic-reconnect-owner-control'});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');
  const origin='http://127.0.0.1:'+address.port;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG=auth.configure(origin);
  let cookie='',browser: ChromeHarness | undefined,context: ChromeContext | undefined,opened=0,entries=0,cookieCleared=false;
  let stopNavigation: (() => void) | undefined, unlisten: (() => void) | undefined, stopReopen: (() => void) | undefined;
  let entryStarts=0;
  const loginResponses:string[]=[];
  const streams=new Map<string,ServerResponse>(),pageIds=new Set<string>();
  server.prependListener('request',(request,response)=>{
    const url=new URL(request.url??'/',origin);
    if(url.pathname==='/')entries++;
    if(url.pathname==='/api/personal/login'||url.pathname==='/api/account/auth/login/password')
      response.once('finish',()=>loginResponses.push(request.method+' '+url.pathname+' '+response.statusCode));
    if(url.pathname==='/api/personal/login'&&request.method==='POST'&&url.searchParams.get('entry')==='1')entryStarts++;
    if(url.pathname==='/api/personal/logout')response.once('finish',()=>{cookieCleared=String(response.getHeader('set-cookie')).includes('molis-work-session=;')&&String(response.getHeader('set-cookie')).includes('Max-Age=0');});
    if(url.pathname!=='/api/personal/events')return;
    const id=url.searchParams.get('page')!;opened++;pageIds.add(id);streams.set(id,response);
    response.once('close',()=>{if(streams.get(id)===response)streams.delete(id);});
  });
  const request=async(path:string,init:RequestInit={})=>{
    const response=await fetch(origin+path,{...init,headers:{Cookie:cookie,Origin:origin,'x-molis-work-control-token':'synthetic-reconnect-owner-control','x-molis-work-idempotency-key':crypto.randomUUID(),'content-type':'application/json',...init.headers}});
    const set=response.headers.get('set-cookie');if(set?.startsWith('molis-work-session='))cookie=set.split(';')[0]!;
    return response;
  };
  let stage='installation login';
  try {
    const login=await request('/api/personal/login?returnTo=%2F',{method:'POST',body:'{}'});assert.equal(login.status,200);
    const {loginUrl,loginAttempt}=await login.json();assert.equal((await completeInstallationLogin(request,loginUrl)).status,200);
    const status=await (await request('/api/personal/status?attempt='+loginAttempt)).json();assert.ok(status.identity);
    browser=(await sharedChrome.harness()) ?? undefined;assert.ok(browser,'Chrome is required for account cache isolation E2E');context=await browser.context();const page=await context.page();await page.command('Page.enable');await page.viewport(1440,900);
    const staleCookie=cookie,equals=cookie.indexOf('=');await page.command('Network.setCookie',{name:cookie.slice(0,equals),value:cookie.slice(equals+1),url:origin,httpOnly:true,sameSite:'Lax'});
    stage='enable the embedded Issues view';
    await page.command('Page.navigate',{url:origin+'/projects/personal/'});
    await page.wait("typeof molisWorkRequest === 'function'");
    const issuesUuid=builtinPluginUuid('issues');
    await page.evaluate(`(async()=>{
      const issuesUuid=${JSON.stringify(issuesUuid)};
      const {projects}=await molisWorkRequest('/api/settings/project-plugins');
      const project=projects.find(row=>row.project_id==='personal');
      if(!project.plugins.includes(issuesUuid)) await molisWorkRequest('/api/settings/projects/personal/plugins',
        {body:{plugin_id:issuesUuid,expected_revision:project.revision}});
    })()`);
    stage='open personal workspace';
    await page.command('Page.navigate',{url:origin+'/projects/personal/'});
    await page.wait("Boolean(document.querySelector('#mw-account-menu')) && document.querySelector('[data-personal-action=logout]')?.hidden===false");
    // Include a real embedded draft participant before testing the account transition.
    await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'plugin', view: '${issuesUuid}/capture' }, cancelable: true }))`);
    await page.wait("[...document.querySelectorAll('iframe')].some(f=>{try{return Boolean(f.contentWindow?.molisWorkAccountTransition)&&!f.contentDocument.body.hasAttribute('data-account-registering');}catch{return false;}})");
    assert.equal(streams.size,1,'the embedded carrier saves through its parent instead of opening an account stream');
    const clickLogout = async () => {
      if (await page.evaluate<boolean>("document.querySelector('#mw-account-menu').hidden")) {
        await page.click('[data-bar-you]');
      }
      await page.wait("!document.querySelector('#mw-account-menu').hidden && !document.querySelector('[data-personal-action=logout]').disabled");
      await page.click('[data-personal-action=logout]');
    };
    const originalPage=[...streams.keys()][0];assert.ok(originalPage);
    // WUA-32: a draft inventory already in flight must finish before clearing its physical cache.
    const racePage=await context.page();await racePage.command('Page.enable');
    await racePage.command('Page.navigate',{url:origin+'/projects/personal/'});
    await racePage.wait("Boolean(window.molisWorkAccountTransition) && !document.body.hasAttribute('data-account-registering')");
    const race=await racePage.evaluate<{waited:boolean;names:string[]}>(`(async()=>{
      const name='molis-plugin-page:inventory-race:drafts';
      await caches.open(name);
      const keys=caches.keys.bind(caches);
      let entered,release;
      const reached=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
      let first=true;
      caches.keys=async()=>{const names=await keys();if(first){first=false;entered();await gate;}return names;};
      const inventory=molisWorkAccountTransition.hasDrafts();
      await reached;
      let cleared=false;
      const cleanup=molisWorkAccountTransition.invalidate().then(()=>{cleared=true;});
      await new Promise(resolve=>setTimeout(resolve,50));
      const waited=!cleared;
      release();await inventory;await cleanup;
      caches.keys=keys;
      return {waited,names:await keys()};
    })()`);
    assert.equal(race.waited,true,'clear must drain the draft inventory before deleting its caches');
    assert.ok(!race.names.some(name=>name.endsWith('molis-plugin-page:inventory-race:drafts')),'inventory must not recreate a deleted empty cache');
    // An invalidated page stays locked until it is left: an owner that clears a locked node's inert is overridden, and resume does not unlock it.
    assert.equal(await racePage.evaluate<boolean>(`(()=>{window.lockedNode=[...document.body.children].find(node=>node instanceof HTMLElement&&node.inert&&!node.matches('.mw-account-popover, [data-account-transition-notice], script'));if(!window.lockedNode)return false;window.lockedNode.inert=false;molisWorkAccountTransition.resume();return true;})()`),true,'an invalidated page locks its content');
    assert.equal(await racePage.evaluate<boolean>('window.lockedNode.inert'),true,'an invalidated page stays locked when an owner clears inert');
    await browser.command('Target.closeTarget',{targetId:racePage.targetId});
    await until(()=>streams.size===1);
    const openedBeforeReconnect=opened,knownPages=pageIds.size;
    stage='reconnect stream';
    streams.get(originalPage)!.destroy();
    await until(()=>opened===openedBeforeReconnect+1&&streams.size===1);
    assert.equal(pageIds.size,knownPages,'reconnection retains the original page rather than creating a phantom participant');
    await page.evaluate(`{
      window.reconnectDraftSaved=false;
      const frame=[...document.querySelectorAll('iframe')].find(f=>{try{return Boolean(f.contentWindow?.molisWorkAccountTransition);}catch{return false;}});
      frame.contentWindow.molisWorkAccountTransition.page(frame.contentDocument.body,async()=>{throw new Error('synthetic unsaved draft');},()=>{},()=>{});
    }`);
    stage='logout with draft checks';
    await clickLogout();
    await page.wait("!document.querySelector('[data-personal-action=logout]').disabled && Boolean(document.querySelector('#mw-account-menu [role=alert]')?.textContent)");
    assert.ok((await (await request('/api/personal/status')).json()).identity,'an embedded draft save refusal prevents logout');
    await page.evaluate(`{
      const frame=[...document.querySelectorAll('iframe')].find(f=>{try{return Boolean(f.contentWindow?.molisWorkAccountTransition);}catch{return false;}});
      frame.contentWindow.molisWorkAccountTransition.page(frame.contentDocument.body,()=>new Promise(resolve=>{window.finishOldDraft=resolve;}),()=>{},()=>{});
    }`);
    stage='logout with draft checks';
    await clickLogout();
    await page.wait("Boolean(window.finishOldDraft) && molisWorkAccountTransition.preparing");
    await page.evaluate(`{
      const frame=[...document.querySelectorAll('iframe')].find(f=>{try{return Boolean(f.contentWindow?.molisWorkAccountTransition);}catch{return false;}});
      const root=frame.contentDocument.createElement('div');frame.contentDocument.body.append(root);
      frame.contentWindow.molisWorkAccountTransition.page(root,async()=>{},()=>{},()=>{});
    }`);
    await page.wait("!document.querySelector('[data-personal-action=logout]').disabled && !molisWorkAccountTransition.preparing");
    await page.evaluate("window.finishOldDraft()");
    assert.ok((await (await request('/api/personal/status')).json()).identity,'a nested participant change cancels the preparation and a late draft result cannot log out');
    const second=await context.page();await second.command('Page.enable');await second.viewport(1440,900);
    await second.command('Page.navigate',{url:origin+'/projects/personal/'});
    await second.wait("Boolean(window.molisWorkAccountTransition) && !document.body.hasAttribute('data-account-registering')");
    const cachePrefix = "'molis-account-cache:'+encodeURIComponent(document.querySelector('meta[name=molis-work-page-session]').content.split('.')[1])+':'";
    const previousPrefix = await second.evaluate<string>(cachePrefix);
    const storageEvents=await second.evaluate(`new Promise(resolve=>{
      const scope=document.querySelector('meta[name="molis-work-page-session"]').content.split('.')[1];
      const key='molis-review-feedback:storage-event',seen=[];
      const writer=document.createElement('iframe');document.body.append(writer);
      const listener=event=>{
        seen.push({key:event.key,trusted:event.isTrusted,value:event.newValue});
        if(event.key!==key)return;
        removeEventListener('storage',listener);writer.remove();resolve(seen);
      };
      addEventListener('storage',listener);
      writer.contentWindow.localStorage.setItem('molis-account-cache:another-lease:'+key,'other');
      writer.contentWindow.localStorage.setItem('molis-account-cache:'+encodeURIComponent(scope)+':'+key,'own');
    })`);
    assert.deepEqual(storageEvents,[{key:'molis-review-feedback:storage-event',trusted:true,value:'own'}],
      'WUA-32: native cache events expose only this account logical keys and retain their trusted marker');
    await second.evaluate(`sessionStorage.setItem('molis-review-feedback:/api/agent/reviews:second','account-A-second')`);
    await page.command('Page.bringToFront');
    // S-account-refresh / WUA-32: the same plugin selection can belong to two account scopes.
    const shellKey = 'molis-work-notebook-selection:board';
    const frameKey = `molis-plugin-page:home:${builtinPluginUuid("pages")}:board:selection`;
    const otherShellKey = 'molis-account-cache:another-lease:' + shellKey;
    const replyKey = 'mw.composer.draft:home:workbench:external-session:codex%3Asynthetic', readReply = `JSON.parse(localStorage.getItem(${JSON.stringify(replyKey)})??'null')?.text`;
    const readSelections = `[localStorage.getItem(${JSON.stringify(shellKey)}), sessionStorage.getItem(${JSON.stringify(frameKey)})]`;
    await page.evaluate(`(async()=>{
      localStorage.setItem('molis-work-plugin-records:board', JSON.stringify({secret:'account-A-only'}));
      localStorage.setItem(JSON.stringify(['molis-work-events', 'session-a', '/api/events']), 'epoch-a:7');
      sessionStorage.setItem('molis-review-feedback:/api/agent/reviews:synthetic', 'account-A-feedback');
      localStorage.setItem(${JSON.stringify(replyKey)}, JSON.stringify({text:'account-A-reply',at:1}));
      localStorage.setItem('molis.discussion.draft:personal:main', JSON.stringify({text:'account-A-discussion'}));
      localStorage.setItem(${JSON.stringify(shellKey)}, 'shell selection');
      sessionStorage.setItem(${JSON.stringify(frameKey)}, 'frame selection');
      localStorage.setItem('molis-work:theme', 'dark');
      localStorage.setItem('unrelated-test-data', 'preserve');
      localStorage.setItem(${JSON.stringify(otherShellKey)}, 'other-account-copy');
      await caches.open('molis-account-cache:another-lease:molis-plugin-page:test:drafts');
      sessionStorage.setItem('unrelated-test-data', 'preserve');
      const cache=await caches.open('molis-plugin-page:synthetic-account-A:drafts');
      await cache.put('/.molis-draft/synthetic',new Response('account-A-draft'));
      await caches.open('unrelated-test-cache');
      const openDb=(name)=>new Promise((res,rej)=>{const req=indexedDB.open(name,1);req.onsuccess=()=>{req.result.close();res();};req.onerror=()=>rej(req.error);});
      await openDb('molis-onboarding-uploads');
      await openDb('molis-account-cache:another-lease:molis-onboarding-uploads');
      await openDb('unrelated-test-idb');
    })()`);
    // The fact is also recorded outside the document, so successful logout navigation cannot erase the assertion.
    let saved=false,arrived=false;
    stopNavigation=browser.on('Page.frameNavigated',(params,session)=>{
      const frame=params.frame as {parentId?:string;url:string};
      if(session===page.sessionId&&!frame.parentId&&new URL(frame.url).origin===origin&&new URL(frame.url).pathname==='/'&&!new URL(frame.url).searchParams.has('accountLogin'))arrived=true;
    });
    await page.command('Runtime.addBinding',{name:'recordAccountDraftSaved'});
    unlisten=browser.on('Runtime.bindingCalled',(params,session)=>{if(session===page.sessionId&&params.name==='recordAccountDraftSaved')saved=true;});
    await page.evaluate(`{
      const frame=[...document.querySelectorAll('iframe')].find(f=>{try{return Boolean(f.contentWindow?.molisWorkAccountTransition);}catch{return false;}});
      frame.contentWindow.molisWorkAccountTransition.page(frame.contentDocument.body,async()=>{recordAccountDraftSaved('saved');},()=>new Promise(resolve=>setTimeout(()=>{localStorage.setItem('molis-work-plugin-records:board','late-account-A-write');resolve();},25)),()=>{});
    }`);
    await second.evaluate(`window.pageConfirmAnswer=()=>true;${pageConfirmAnswerer}`);
    await page.evaluate(`window.draftConfirmations=0;window.pageConfirmAnswer=()=>{window.draftConfirmations++;return false;};${pageConfirmAnswerer}`);
    stage='cancel logout preserves browser-only drafts';
    await clickLogout();
    await page.wait("window.draftConfirmations>0 && !molisWorkAccountTransition.preparing && !document.querySelector('[data-personal-action=logout]').disabled");
    assert.ok((await (await request('/api/personal/status')).json()).identity,'cancel preserves the current account');
    assert.deepEqual(await page.evaluate(readSelections), ['shell selection', 'frame selection'], 'cancelling keeps both plugin selections');
    assert.equal(await page.evaluate(`sessionStorage.getItem('molis-review-feedback:/api/agent/reviews:synthetic')`),'account-A-feedback');
    assert.equal(await page.evaluate(readReply),'account-A-reply','cancelling keeps the unsent reply');
    const draftPrefix = await page.evaluate<string>("'molis-account-cache:'+document.querySelector('meta[name=molis-work-page-session]').content.split('.')[3]+':'");
    assert.notEqual(draftPrefix, previousPrefix, 'the reply is kept by person and space, not by the page scope');
    assert.ok(await page.evaluate(`localStorage.getItem(${JSON.stringify(draftPrefix + replyKey)})!==null`));
    assert.ok(await page.evaluate(`localStorage.getItem(${JSON.stringify(draftPrefix + 'molis.discussion.draft:personal:main')})!==null`),'so is what is written in a discussion');
    assert.equal(await page.evaluate(`(async()=>{const cache=await caches.open('molis-plugin-page:synthetic-account-A:drafts');return await(await cache.match('/.molis-draft/synthetic')).text();})()`),'account-A-draft');
    await page.evaluate(`window.pageConfirmAnswer=()=>{window.draftConfirmations++;return true;};`);
    stage='confirmed logout discards browser-only drafts';
    await clickLogout();
    await until(async()=>!(await (await request('/api/personal/status')).json()).identity);
    await until(()=>saved);
    assert.equal(saved,true,'embedded draft flush finished before logout');
    stage='logout navigation';
    await until(()=>arrived);stopNavigation();
    await second.wait("document.body?.hasAttribute('data-local-workbench') && !document.body.inert && !document.querySelector('.account-dialog')");
    assert.equal(await page.evaluate('location.href'),await second.evaluate('location.href'),'both tabs return to the same local workbench without a cloud session');
    await page.wait("document.body?.hasAttribute('data-local-workbench') && !document.body.inert && !document.querySelector('.account-dialog')");
    // The new local page immediately saves its own arrival state. Check the retired account on disk, including both tabs.
    const devicePrefix = await page.evaluate<string>(cachePrefix);
    assert.notEqual(devicePrefix, previousPrefix);
    const retained=await page.evaluate<{local:string|null;sseCursor:string|null;session:string|null;caches:string[];idbs:string[];unrelated:string|null;other:string|null;accountKeys:string[]}>(`(async()=>({
      local:localStorage.getItem('molis-work-plugin-records:board'),
      sseCursor:localStorage.getItem(JSON.stringify(['molis-work-events', 'session-a', '/api/events'])),
      session:sessionStorage.getItem('molis-review-feedback:/api/agent/reviews:synthetic'),
      other:localStorage.getItem(${JSON.stringify(otherShellKey)}),accountKeys:[...Object.keys(localStorage),...Object.keys(sessionStorage)].filter(key=>key.startsWith('molis-account-cache:')&&!key.startsWith('molis-account-cache:another-lease:')&&!key.startsWith(${JSON.stringify(devicePrefix)})),caches:await caches.keys(),idbs:(await indexedDB.databases()).map(db=>db.name||''),unrelated:localStorage.getItem('unrelated-test-data')
    }))()`);
    assert.deepEqual(retained.accountKeys,[],'physical account cache must be deleted, not only hidden');
    assert.ok(!retained.caches.some(name=>name.startsWith('molis-account-cache:')&&!name.startsWith('molis-account-cache:another-lease:')),'physical draft cache must be deleted');
    assert.equal(retained.local,null,'old account record cache must be removed on logout');
    assert.equal(retained.sseCursor,null,'ui-02: old account SSE cursor must be removed on logout');
    assert.equal(retained.session,null,'old account feedback must be removed on logout');
    assert.ok(!await page.evaluate(`Object.keys(localStorage).some(key=>key.includes('mw.composer.draft:')||key.includes('molis.discussion.draft:'))`),'an unsent reply the person gave up on leaving is deleted, although the Host revokes the page before its sign-out returns');
    assert.ok(!retained.idbs.some(name=>name.startsWith('molis-account-cache:')&&!name.startsWith('molis-account-cache:another-lease:')),'ui-02: old account onboarding IndexedDB must be deleted on logout');
    assert.ok(!retained.idbs.includes('molis-onboarding-uploads'),'ui-02: unpartitioned onboarding IndexedDB must never be created');
    assert.ok(retained.idbs.includes('molis-account-cache:another-lease:molis-onboarding-uploads'),'ui-02: other account onboarding IndexedDB stays intact');
    assert.ok(retained.idbs.includes('unrelated-test-idb'),'ui-02: unrelated IndexedDB stays intact');
    assert.deepEqual(await page.evaluate(readSelections), [null, null], 'logout clears both plugin selections');
    assert.equal(await page.evaluate(`localStorage.getItem('molis-work:theme')`), 'dark', 'the device keeps its appearance');
    assert.ok(!retained.caches.includes('molis-plugin-page:synthetic-account-A:drafts'),'old account draft cache must be removed');
    assert.equal(retained.unrelated,'preserve');
    assert.equal(retained.other,'other-account-copy','old scope cleanup cannot delete a newer account scope');
    assert.ok(retained.caches.includes('molis-account-cache:another-lease:molis-plugin-page:test:drafts'));
    await until(async()=>await second.evaluate(`!Object.keys(sessionStorage).some(key=>key.startsWith(${JSON.stringify(previousPrefix)}))`));
    await until(()=>streams.size===0);

    assert.ok(retained.caches.includes('unrelated-test-cache'));
    assert.equal(cookieCleared,true,'revocation must not abort the response that clears the authenticated browser cookie');
    assert.equal(entryStarts,0,'neither signed-out tab reserves a login by displaying the form');
    assert.equal(await page.evaluate("new URL(location.href).searchParams.has('accountLogin')"),false);
    // Explicit attempts can still be cancelled before simulating an unrelated stale cookie.
    const pendingCookies=await page.command<{cookies:{name:string;value:string}[]}>('Network.getCookies',{urls:[origin]});
    cookie=pendingCookies.cookies.filter(c=>c.name==='molis-work-session').map(c=>c.name+'='+c.value).join('; ');
    const pending=await (await request('/api/personal/login',{method:'POST',body:'{}'})).json();
    assert.equal((await request('/api/personal/login-cancel?attempt='+pending.loginAttempt,{method:'POST',body:'{}'})).status,200);

    // A stale cookie from another tab or a previous Host process still must not make the sign-in entry reload forever.
    await page.command('Network.setCookie',{name:staleCookie.slice(0,equals),value:staleCookie.slice(equals+1),url:origin,httpOnly:true,sameSite:'Lax'});
    stage='stale cookie entry';
    const before=entries;
    let reopened=false;stopReopen=browser.on('Page.frameNavigated',(params,session)=>{const frame=params.frame as {parentId?:string;url:string};if(session===page.sessionId&&!frame.parentId&&new URL(frame.url).origin===origin&&new URL(frame.url).pathname==='/'&&!new URL(frame.url).searchParams.has('accountLogin'))reopened=true;});
    await page.command('Page.navigate',{url:origin+'/'});await until(()=>reopened);stopReopen();
    await page.wait("document.body?.hasAttribute('data-local-workbench') && !document.body.inert && !document.querySelector('.account-dialog')");
    await new Promise(resolve=>setTimeout(resolve,1000));
    assert.equal(entries,before+1,'LOCAL-02 a stale cookie returns to the local workbench in one navigation and remains stable');
    assert.equal(entryStarts,0,'reopening a form never takes the login slot');
    await page.click('[data-account-link]');
    await page.click('#mw-account-menu [data-personal-action=login]');
    await page.wait("Boolean(document.querySelector('dialog.account-dialog button[type=submit]:enabled'))");
    assert.equal(entryStarts,0,'opening the login dialog reserves no attempt');
    stage='login after 22 minutes idle';
    let returned=false;
    const stopReturn=browser.on('Page.frameNavigated',(params,session)=>{
      const frame=params.frame as {parentId?:string;url:string};
      if(session===page.sessionId&&!frame.parentId&&new URL(frame.url).origin===origin&&!new URL(frame.url).searchParams.has('accountEntry'))returned=true;
    });
    const clock=Date.now;
    try {
      Date.now=()=>clock()+22*60_000;
      await page.evaluate(`(() => {
        const form=document.querySelector('.account-dialog form');
        form.elements.address.value='alice@example.test';
        form.elements.remember.checked=true;
        form.elements.password.value='synthetic-disposable-password';
        form.requestSubmit();
      })()`);
      await until(()=>loginResponses.some(result=>result.startsWith('POST /api/account/auth/login/password ')));
      assert.equal(loginResponses.at(-1),'POST /api/account/auth/login/password 200',loginResponses.join(', '));
      await until(()=>returned);
      await page.wait("Boolean(document.querySelector('#mw-account-menu'))");
      // LOGIN-07 Only the explicitly remembered display identifier survives the navigation.
      assert.equal(await page.evaluate("localStorage.getItem('molis-work:remembered-identifier')"),'alice@example.test');
      assert.equal(await page.evaluate("JSON.stringify(localStorage).includes('synthetic-disposable-password')"),false);
      assert.equal(entryStarts,1,'the first submit begins exactly one fresh login after 22 idle minutes');
      assert.equal(await page.evaluate("document.querySelector('.account-message')?.textContent || ''"),'',loginResponses.join(', '));
      assert.equal(await page.evaluate("Boolean(document.querySelector('#mw-account-menu'))"),true);
    } finally { Date.now=clock;stopReturn(); }
    unlisten();
  } catch(error) {
    throw new Error('Account reconnect stage: '+stage,{cause:error});
  } finally {
    stopNavigation?.();unlisten?.();stopReopen?.();
    await context?.close();server.closeAllConnections();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    await new Promise<void>((resolve,reject)=>auth.server.close(error=>error?reject(error):resolve()));
    if(previous===undefined)delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;else process.env.MOLIS_WORK_ACCOUNT_CONFIG=previous;
    rmSync(home,{recursive:true,force:true});
  }
});

test('WUA-32 leaving past the deadline leaves a tombstone the next page clears; a deleted cache name is not reached again', {timeout:90_000}, async t => {
  const browser=await openGoalBrowser(t,undefined,undefined,undefined,undefined,undefined,{chrome:sharedChrome});if(!browser)return;
  const {command,sessionId,navigate,origin,projectId,evaluate,waitFor,openPage}=browser;
  const projectPage=origin+'/projects/'+projectId+'/';
  // A2: a put on a Cache whose name was deleted writes into the deleted cache; the name does not come back and nothing reads it.
  await navigate(()=>command('Page.navigate',{url:projectPage},sessionId));
  await waitFor("Boolean(window.molisWorkAccountTransition) && !document.body.hasAttribute('data-account-registering')");
  const reach=await evaluate<{keys:boolean;has:boolean;reopened:boolean;global:boolean}>(`(async()=>{
    const held=await caches.open('a2-deleted-name');await caches.delete('a2-deleted-name');
    await held.put('/a2-late',new Response('late write'));
    const keys=(await caches.keys()).includes('a2-deleted-name'),has=await caches.has('a2-deleted-name');
    const reopened=Boolean(await (await caches.open('a2-deleted-name')).match('/a2-late'));
    const global=Boolean(await caches.match('/a2-late'));
    await caches.delete('a2-deleted-name');
    return {keys,has,reopened,global};
  })()`);
  assert.deepEqual(reach,{keys:false,has:false,reopened:false,global:false},'a write on a deleted cache name is not reachable by its name');
  const other=await openPage();await other.command('Page.enable');
  await other.command('Page.navigate',{url:origin+'/health'});await other.wait("document.readyState==='complete'");
  assert.equal(await other.evaluate<boolean>(`(async()=>Boolean(await caches.match('/a2-late'))||(await caches.keys()).includes('a2-deleted-name'))()`),false,'another same-origin page does not see it either');
  // Delete while an open of the same name is in flight: recorded as observed (Chromium runs the two in call order).
  const order=await evaluate<{name:boolean;read:boolean}>(`(async()=>{
    const opening=caches.open('a2-open-race'),deleting=caches.delete('a2-open-race');
    const cache=await opening;await deleting;await cache.put('/a2-race',new Response('race'));
    const result={name:(await caches.keys()).includes('a2-open-race'),read:Boolean(await caches.match('/a2-race'))};
    await caches.delete('a2-open-race');return result;
  })()`);
  t.diagnostic('open then delete of one name: '+JSON.stringify(order));

  // The page's own draft write never settles (a stuck storage backend): leaving still goes on at the deadline, with the tombstone written.
  const {identifier:stuckPut}=await command<{identifier:string}>('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const put=Cache.prototype.put;let held=false;
    window.holdNextPut=()=>{held=true;};
    Cache.prototype.put=function(request,response){if(held){held=false;return new Promise(()=>{});}return put.call(this,request,response);};
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:projectPage},sessionId));
  await waitFor("Boolean(window.molisWorkAccountTransition) && !document.body.hasAttribute('data-account-registering')");
  await command('Page.removeScriptToEvaluateOnNewDocument',{identifier:stuckPut},sessionId);
  const scope=await evaluate<string>(`document.querySelector('meta[name="molis-work-page-session"]').content.split('.')[1]`);
  const own='molis-account-cache:'+encodeURIComponent(scope)+':';
  const {result:{value:left}}=await command<{result:{value:{elapsed:number;tombstone:unknown;storage:string[];stale:boolean}}}>('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(async()=>{
    // An orphan of a scope that left earlier, and a live scope (another lease or the local entry) that did not leave.
    localStorage.setItem('molis-account-cache:orphan-scope:molis-review-feedback:x','orphan');
    await caches.open('molis-account-cache:orphan-scope:molis-plugin-page:o:drafts');
    localStorage.setItem('molis-account-cache:live-scope:molis-review-feedback:x','live');
    await caches.open('molis-account-cache:live-scope:molis-plugin-page:l:drafts');
    localStorage.setItem('molis-account-retired-scopes',JSON.stringify(['orphan-scope']));
    await (await caches.open('molis-plugin-page:tombstone:drafts')).put('/.molis-draft/stale',new Response('left behind'));
    sessionStorage.setItem('molis-review-feedback:tombstone','account copy');
    localStorage.setItem('mw.composer.draft:home:workbench:external-session:unasked','not sent yet');
    localStorage.setItem('molis.discussion.draft:${projectId}:main',JSON.stringify({text:'not sent there either'}));
    localStorage.setItem('molis.discussion.draft:gone-project:main',JSON.stringify({text:'of a project deleted since'}));
    holdNextPut();void (await caches.open('molis-plugin-page:tombstone:drafts')).put('/.molis-draft/stuck',new Response('never lands'));
    const started=performance.now();
    await molisWorkAccountTransition.invalidate();
    return {elapsed:performance.now()-started,tombstone:JSON.parse(localStorage.getItem('molis-account-retired-scopes')),
      storage:[...Object.keys(localStorage),...Object.keys(sessionStorage)].filter(key=>key.startsWith(${JSON.stringify(own)})&&!key.includes('mw.composer.draft:')&&!key.includes('molis.discussion.draft:')),
      stale:(await caches.keys()).includes(${JSON.stringify(own)}+'molis-plugin-page:tombstone:drafts')};
  })()`},sessionId,30_000);
  assert.ok(left.elapsed>=9_000&&left.elapsed<20_000,'leaving waits for the stuck write no longer than the deadline: '+left.elapsed);
  assert.deepEqual(left.tombstone,['orphan-scope',scope],'the leaving scope is listed before any delete');
  assert.deepEqual(left.storage,[],'Storage copies are deleted at once');
  assert.equal(left.stale,true,'the cache still waits on the stuck write');

  // The next page reuses the same scope; its delete of the stale cache is held so the order is visible.
  const {identifier:heldDelete}=await command<{identifier:string}>('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const remove=caches.delete.bind(caches);let release;const gate=new Promise(resolve=>{release=resolve;});
    window.releaseDeletes=()=>release();
    caches.delete=name=>gate.then(()=>remove(name));
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:projectPage},sessionId));
  await waitFor("Boolean(window.molisWorkAccountTransition) && !document.body.hasAttribute('data-account-registering')");
  await command('Page.removeScriptToEvaluateOnNewDocument',{identifier:heldDelete},sessionId);
  assert.equal(await evaluate(`localStorage.getItem('mw.composer.draft:home:workbench:external-session:unasked')`),'not sent yet',
    'nobody was asked about the unsent reply, so it is there on the next page although the scope was cleared');
  await waitFor("localStorage.getItem('molis.discussion.draft:gone-project:main')===null");
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('molis.discussion.draft:${projectId}:main')).text`),'not sent there either','nor about what was written in the discussion; only a deleted project takes its own along');
  await evaluate(`['mw.composer.draft:home:workbench:external-session:unasked','molis.discussion.draft:${projectId}:main'].forEach(key=>localStorage.removeItem(key))`);
  const swept=await evaluate<{orphan:string|null;live:string|null;own:string[];drafts:boolean;landed:boolean}>(`(async()=>{
    const drafts=await molisWorkAccountTransition.hasDrafts();
    window.freshDraft=caches.open('molis-plugin-page:tombstone:drafts').then(cache=>cache.put('/.molis-draft/fresh',new Response('kept'))).then(()=>{window.freshLanded=true;});
    await new Promise(resolve=>setTimeout(resolve,200));
    return {orphan:localStorage.getItem('molis-account-cache:orphan-scope:molis-review-feedback:x'),live:localStorage.getItem('molis-account-cache:live-scope:molis-review-feedback:x'),
      own:Object.keys(sessionStorage).filter(key=>key===${JSON.stringify(own)}+'molis-review-feedback:tombstone'),drafts,landed:window.freshLanded===true};
  })()`);
  assert.equal(swept.orphan,null,'Storage of a listed scope is deleted before the page runs');
  assert.equal(swept.live,'live','a scope that did not leave is not touched');
  assert.deepEqual(swept.own,[],'the earlier page’s Storage copy under the reused scope is deleted before this page runs');
  assert.equal(swept.drafts,false,'the earlier page’s cache does not count as this page’s draft');
  assert.equal(swept.landed,false,'a draft of the reused scope does not land before the earlier copies are deleted');
  const after=await evaluate<{names:string[];fresh:string|null;tombstone:string|null;stale:boolean}>(`(async()=>{
    releaseDeletes();await window.freshDraft;
    while(localStorage.getItem('molis-account-retired-scopes'))await new Promise(resolve=>setTimeout(resolve,50));
    const cache=await caches.open('molis-plugin-page:tombstone:drafts');
    return {names:await caches.keys(),fresh:await (await cache.match('/.molis-draft/fresh'))?.text()??null,tombstone:localStorage.getItem('molis-account-retired-scopes'),
      stale:Boolean(await cache.match('/.molis-draft/stale'))};
  })()`);
  assert.equal(after.tombstone,null,'each listed scope leaves the tombstone once its caches are deleted');
  assert.ok(!after.names.some(name=>name.startsWith('molis-account-cache:orphan-scope:')),'the orphan scope’s caches are deleted');
  assert.ok(after.names.includes('molis-account-cache:live-scope:molis-plugin-page:l:drafts'),'the live scope’s cache is kept');
  assert.equal(after.fresh,'kept','a draft written after the cleanup is kept');
  assert.equal(after.stale,false,'the earlier page’s draft and its stuck write are gone');
  await command('Target.closeTarget',{targetId:other.targetId});
});

test('WUA-32 a tombstone that cannot be written does not hold back leaving: the write fence is up and the copies are deleted', {timeout:90_000}, async t => {
  const browser=await openGoalBrowser(t,undefined,undefined,undefined,undefined,undefined,{chrome:sharedChrome});if(!browser)return;
  const {command,sessionId,navigate,origin,projectId,evaluate,waitFor}=browser;
  // Storage is full or blocked for the tombstone only; set before the page's account cache takes Storage's own methods.
  const {identifier}=await command<{identifier:string}>('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){if(String(key)==='molis-account-retired-scopes')throw new DOMException('full','QuotaExceededError');return set.call(this,key,value);};
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/'},sessionId));
  await waitFor("Boolean(window.molisWorkAccountTransition) && !document.body.hasAttribute('data-account-registering')");
  await command('Page.removeScriptToEvaluateOnNewDocument',{identifier},sessionId);
  const scope=await evaluate<string>(`document.querySelector('meta[name="molis-work-page-session"]').content.split('.')[1]`);
  const own='molis-account-cache:'+encodeURIComponent(scope)+':';
  const left=await evaluate<{left:boolean;storage:string[];caches:string[];read:string|null;written:boolean;put:string;open:string;tombstone:string|null}>(`(async()=>{
    localStorage.setItem('molis-review-feedback:full','account copy');
    const drafts=await caches.open('molis-plugin-page:full:drafts');await drafts.put('/.molis-draft/a',new Response('typed'));
    const left=await molisWorkAccountTransition.invalidate().then(()=>true,()=>false);
    localStorage.setItem('molis-review-feedback:late','late write');
    const outcome=promise=>promise.then(()=>'settled',()=>'refused');
    return {left,storage:[...Object.keys(localStorage),...Object.keys(sessionStorage)].filter(key=>key.startsWith(${JSON.stringify(own)})),
      caches:(await caches.keys()).filter(name=>name.startsWith(${JSON.stringify(own)})),read:localStorage.getItem('molis-review-feedback:full'),
      written:Object.keys(localStorage).some(key=>key.endsWith('molis-review-feedback:late')),
      put:await outcome(drafts.put('/.molis-draft/b',new Response('after'))),open:await outcome(caches.open('molis-plugin-page:full:drafts')),
      tombstone:localStorage.getItem('molis-account-retired-scopes')};
  })()`);
  assert.deepEqual(left,{left:true,storage:[],caches:[],read:null,written:false,put:'refused',open:'refused',tombstone:null},
    'leaving completes, account copies are deleted, and later reads, writes, puts and opens are refused');
});
